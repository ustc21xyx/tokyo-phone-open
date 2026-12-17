import { getUserProfile } from './user_profile.js';
import fs from 'node:fs';
import path from 'node:path';
import {
  DATA_DIR,
  db,
  estimateNaturalPhubSubscribers,
  estimateNaturalXFollowers,
  getCharacter,
  getSetting,
  listActiveCharacters,
  listCharacters,
  matchesCharacterSearchQuery,
} from './db.js';
import {
  canonicalizeFaceclaimKey,
  filterFaceclaimByCupOnly,
  findFaceclaimByTag,
  pickFaceclaim,
  rollAgeForFaceclaim,
} from './faceclaim_service.js';
import { configuredModel } from './runtime.js';
import { DEFAULT_SETTINGS, llmIdleSeconds } from './settings.js';
import { requestModel } from '../accounts/provider-url.js';
import { formatWorldTime, formatRelativeWorldGap } from './world_time.js';
import { getWorldClock, resolvePostWorldTimeMs, formatChatTimestampTag } from './world_clock.js';
import {
  buildCharacterMemoryPromptBlock,
  buildOmniscientWorldContext,
  CHAT_CHANNEL_LABELS,
  formatCharacterMoodLine,
  isChannelIdentityLinked,
  normalizeChatChannel,
  parseChatChannel,
  normalizeIntimateStats,
} from './memory_service.js';

async function modelCatalog(errorLabel) {
  const provider = configuredModel();
  const startedAt = Date.now();
  const resp = await requestModel(provider, '/models', { signal: AbortSignal.timeout(15_000) });
  const latencyMs = Date.now() - startedAt;
  if (!resp.ok) throw new Error(`${errorLabel}（HTTP ${resp.status}）`);
  const payload = await resp.json();
  const models = (Array.isArray(payload?.data) ? payload.data : [])
    .map(m => m?.id)
    .filter(id => typeof id === 'string' && id.trim())
    .sort();
  return { models, latencyMs };
}

export async function listAvailableModels() {
  return (await modelCatalog('模型列表请求失败')).models;
}

export async function checkModelConnection({ model = '' } = {}) {
  const targetModel = String(model || getSetting('llm_model', '') || '').trim();
  const { models, latencyMs } = await modelCatalog('模型接口连接失败');
  return {
    ok: true,
    latency_ms: latencyMs,
    model_count: models.length,
    target_model: targetModel,
    model_found: targetModel ? models.includes(targetModel) : false,
    sample_models: models.slice(0, 5),
  };
}

function stripThinking(raw) {
  let s = String(raw || '');
  s = s.replace(/<think>[\s\S]*?<\/think>/gi, '');
  s = s.replace(/<thinking>[\s\S]*?<\/thinking>/gi, '');
  s = s.replace(/<thought>[\s\S]*?<\/thought>/gi, '');
  // If an unclosed <think> sits at the start before JSON
  if (/<think>/i.test(s) && !/<\/think>/i.test(s)) {
    const jsonIdx = s.search(/[\[{]/);
    if (jsonIdx >= 0) s = s.slice(jsonIdx);
  }
  return s.trim();
}

function sanitizeJsonControlChars(str) {
  // Safely escape literal newlines/tabs/control chars inside JSON string literals
  let out = '';
  let inStr = false;
  let esc = false;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (esc) {
      out += ch;
      esc = false;
      continue;
    }
    if (ch === '\\') {
      out += ch;
      esc = true;
      continue;
    }
    if (ch === '"') {
      inStr = !inStr;
      out += ch;
      continue;
    }
    if (inStr) {
      const code = ch.charCodeAt(0);
      if (ch === '\n') { out += '\\n'; continue; }
      if (ch === '\r') { out += '\\r'; continue; }
      if (ch === '\t') { out += '\\t'; continue; }
      if (code < 0x20) { continue; }
    }
    out += ch;
  }
  return out;
}

export function extractJsonFromLlm(raw) {
  const cleaned = stripThinking(raw).replace(/```json\s*/gi, '').replace(/```\s*/g, '').trim();
  try {
    return JSON.parse(cleaned);
  } catch {}
  try {
    return JSON.parse(sanitizeJsonControlChars(cleaned));
  } catch {}
  const objStart = cleaned.indexOf('{');
  const objEnd = cleaned.lastIndexOf('}');
  const arrStart = cleaned.indexOf('[');
  const arrEnd = cleaned.lastIndexOf(']');
  let slice = '';
  if (arrStart >= 0 && arrEnd > arrStart && (objStart < 0 || arrStart < objStart)) {
    slice = cleaned.slice(arrStart, arrEnd + 1);
  } else if (objStart >= 0 && objEnd > objStart) {
    slice = cleaned.slice(objStart, objEnd + 1);
  }
  if (!slice) throw new Error('LLM output did not contain valid JSON');
  try {
    return JSON.parse(slice);
  } catch {
    return JSON.parse(sanitizeJsonControlChars(slice));
  }
}

export const DEFAULT_PRO_PROFILE_MODEL = DEFAULT_SETTINGS.pro_profile_model;

export function getProProfileModel() {
  const m = String(getSetting('pro_profile_model', DEFAULT_PRO_PROFILE_MODEL) || '').trim();
  return m || getSetting('llm_model', '');
}

export function getCastingModel() {
  const explicit = String(getSetting('casting_model', '') || '').trim();
  if (explicit) return explicit;
  return getProProfileModel();
}

export function getWorldAgentModel() {
  const explicit = String(getSetting('world_agent_model', '') || '').trim();
  if (explicit) return explicit;
  return getProProfileModel();
}

export function polishLineBubbles(rawBubbles = [], _char = null) {
  const src = Array.isArray(rawBubbles) ? rawBubbles : [rawBubbles];
  return src
    .map(item => String(item || '').trim())
    .filter(Boolean)
    .slice(0, 6);
}

const semanticSearchCache = new Map();

export async function selectMatchingCharactersWithAi(candidates = [], rawQuery = '') {
  const q = String(rawQuery || '').trim();
  if (!q || !Array.isArray(candidates) || candidates.length === 0) return [];

  const qLower = q.toLowerCase();
  const exactHits = candidates.filter(c => {
    const aliases = Array.isArray(c.pure_aliases) ? c.pure_aliases : [];
    return (
      String(c.name || '').toLowerCase() === qLower ||
      String(c.english_name || '').toLowerCase() === qLower ||
      String(c.x_handle || '').toLowerCase() === qLower ||
      String(c.of_handle || '').toLowerCase() === qLower ||
      String(c.phub_channel || '').toLowerCase() === qLower ||
      aliases.some(a => String(a || '').toLowerCase() === qLower)
    );
  });
  if (exactHits.length > 0) return exactHits;

  const cacheKey = `${qLower}::${candidates.map(c => `${c.id}:${c.updated_at || 0}`).join(',')}`;
  const cached = semanticSearchCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < 5 * 60 * 1000) {
    const idSet = new Set(cached.ids);
    return candidates.filter(c => idSet.has(c.id));
  }

  const rosterLines = candidates.map(c => {
    const rel = c.intimate_stats?.relationship_status || '单身';
    const relNote = c.intimate_stats?.relationship_note ? `(${String(c.intimate_stats.relationship_note).slice(0, 32)})` : '';
    const aliases = Array.isArray(c.pure_aliases) && c.pure_aliases.length ? `｜昵称:${c.pure_aliases.join('/')}` : '';
    const fetishes = Array.isArray(c.nsfw_preferences?.fetish_tags) ? c.nsfw_preferences.fetish_tags.slice(0, 5).join('/') : '';
    return `- id="${c.id}"｜${c.name}｜${c.age}岁·${c.nationality || '日本'}·${c.tokyo_ward || ''}｜${c.height_cm}cm/${c.cup_size}杯(B${c.bust_cm}/W${c.waist_cm}/H${c.hip_cm} ${String(c.body_notes || '').slice(0, 24)})｜感情:${rel}${relNote}｜职业:${String(c.occupation || '').slice(0, 42)}${aliases}｜外貌妆造:${String(c.hair_eyes_marks || '').slice(0, 38)} ${String(c.style_marks || '').slice(0, 34)}｜性格气质:${String(c.public_persona || '').slice(0, 58)}｜说话风格:${String(c.speech_style || '').slice(0, 30)}｜私下与XP:${String(c.private_persona || '').slice(0, 48)} ${c.nsfw_preferences?.style || ''} ${fetishes}`;
  });

  try {
    const raw = await callLlm(
      [
        {
          role: 'system',
          content: `你是角色档案通用语义检索引擎。用户当前输入的搜索词条为：「${q}」。
请逐一核对下方已有角色的完整档案（年龄、国籍街区、身高罩杯三围身材、外貌发色瞳色与穿搭妆造、感情婚姻状态、职业学业身份、外在性格与私下气质如甜妹/清冷/御姐/辣妹/知性/社恐等、说话语气、XP偏好），只挑选出【本身固有外貌、身材、身份或性格气质真正自然符合「${q}」、无需崩人设硬演】的角色 id！
通用判定原则：
1. 涉及身材/外貌/装扮词（如巨乳、贫乳、微胖、高挑、娇小、金发、黑长直、双马尾、眼镜等）：必须核对真实罩杯、身高三围与外貌描述确实匹配（例如搜「巨乳」只选 E 杯及以上丰满角色，绝不选 A~D 杯）。
2. 涉及身份/关系/年龄段（如人妻、少妇、女大、留学生、护士、老师、OL、偶像、混血等）：必须核对感情婚姻状态、年龄、国籍或职业确实属于该身份（例如搜「人妻」只选已婚/有丈夫角色，绝不选单身女生充数）。
3. 涉及性格/氛围/风格词（如甜妹、高冷御姐、钓系、反差、辣妹、病娇、温柔姐姐、抖M、痴女等）：综合年龄、外貌穿搭、说话风格与公私性格判断真正属于该类型的角色。
4. 宁缺毋滥：如果没有任何已有角色真正贴合「${q}」，matched_ids 必须返回空数组 []！
只输出严格 JSON：{"matched_ids":["id1","id2"]}`,
        },
        {
          role: 'user',
          content: `候选角色档案（共 ${candidates.length} 人）：\n${rosterLines.join('\n')}`,
        },
      ],
      {
        model: getProProfileModel(),
        reasoningEffort: 'low',
        temperature: 0.1,
        idleTimeoutMs: 25000,
        maxTotalMs: 35000,
      }
    );
    const parsed = extractJsonFromLlm(raw);
    const ids = Array.isArray(parsed?.matched_ids) ? parsed.matched_ids.map(String) : [];
    semanticSearchCache.set(cacheKey, { ts: Date.now(), ids });
    const idSet = new Set(ids);
    return candidates.filter(c => idSet.has(c.id));
  } catch (e) {
    console.warn('[semantic-char-filter] fallback to local match:', e?.message || e);
    return candidates.filter(c => matchesCharacterSearchQuery(c, q));
  }
}

export async function callLlm(
  messages,
  {
    model = null,
    temperature = null,
    reasoningEffort = null,
    idleTimeoutMs = null,
    maxTotalMs = 300000,
    timeoutMs = null,
    retries = 1,
    onChunk = null,
    returnMeta = false,
    signal = null,
  } = {}
) {
  const provider = configuredModel();
  const activeModel = String(model || getSetting('llm_model', '') || '').trim();
  if (!activeModel) throw new Error('请先配置主对话模型 ID');
  const temp = temperature ?? Number(getSetting('llm_temperature', DEFAULT_SETTINGS.llm_temperature));
  const defaultIdleMs = llmIdleSeconds(getSetting('llm_idle_timeout_sec')) * 1000;
  const effectiveIdleMs = Math.max(15000, Number(idleTimeoutMs) || defaultIdleMs);
  const effectiveMaxMs = Math.max(effectiveIdleMs, Number(maxTotalMs) || (timeoutMs ? Math.max(300000, Number(timeoutMs)) : 300000));

  const body = {
    model: activeModel,
    messages,
    temperature: Number.isFinite(temp) ? temp : DEFAULT_SETTINGS.llm_temperature,
    stream: true,
    ...(reasoningEffort ? { reasoning_effort: String(reasoningEffort).trim().toLowerCase() } : {}),
  };

  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const ac = new AbortController();
    let abortReason = '';
    let idleTimer = null;
    let hardTimer = null;
    let finalRawText = '';
    let finishReason = 'unknown';
    let streamErrorMessage = '';
    let reasoningChars = 0;

    const onExternalAbort = () => {
      abortReason = 'caller_abort';
      ac.abort();
    };
    if (signal) {
      if (signal.aborted) {
        const abortErr = new Error('ABORTED_BY_CALLER');
        abortErr.aborted = true;
        throw abortErr;
      }
      signal.addEventListener('abort', onExternalAbort, { once: true });
    }

    const resetIdleTimer = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        abortReason = 'idle';
        ac.abort();
      }, effectiveIdleMs);
    };

    const emitPiece = piece => {
      if (!piece) return;
      finalRawText += piece;
      if (typeof onChunk === 'function') {
        try {
          onChunk(piece, finalRawText);
        } catch {}
      }
    };

    try {
      resetIdleTimer();
      hardTimer = setTimeout(() => {
        abortReason = 'max_total';
        ac.abort();
      }, effectiveMaxMs);

      const resp = await requestModel(provider, '/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream, application/json',
        },
        body: JSON.stringify(body),
        signal: ac.signal,
      });

      resetIdleTimer();

      if (!resp.ok) {
        const errText = await resp.text().catch(() => '');
        const err = new Error(`LLM HTTP ${resp.status}: ${errText.slice(0, 260)}`);
        if (returnMeta) {
          return {
            text: '',
            rawText: '',
            finishReason: 'error',
            interrupted: true,
            errorMessage: err.message,
          };
        }
        if (attempt < retries && (resp.status >= 500 || resp.status === 429)) {
          lastErr = err;
          await new Promise(r => setTimeout(r, 2000 * (attempt + 1)));
          continue;
        }
        throw err;
      }

      const ct = String(resp.headers.get('content-type') || '').toLowerCase();

      if (ct.includes('text/event-stream') && resp.body) {
        const reader = resp.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let lineBuf = '';

        while (true) {
          const { value, done } = await reader.read();
          if (value && value.byteLength > 0) {
            lineBuf += decoder.decode(value, { stream: true });
            const lines = lineBuf.split(/\r?\n/);
            lineBuf = lines.pop() || '';
            for (const rawLine of lines) {
              const line = rawLine.trim();
              if (!line || !line.startsWith('data:')) continue;
              const payload = line.slice(5).trim();
              if (!payload || payload === '[DONE]') continue;
              // Only real SSE data payloads (thinking/content/finish chunks) reset the idle timer,
              // NOT empty SSE keepalive comments (": ping") while upstream is hung on headers!
              resetIdleTimer();
              try {
                const chunk = JSON.parse(payload);
                if (chunk?.error) {
                  streamErrorMessage = String(chunk.error?.message || chunk.error || 'SSE stream error');
                }
                const choice = chunk?.choices?.[0];
                if (choice?.finish_reason) finishReason = choice.finish_reason;
                const delta = choice?.delta;
                if (delta) {
                  if (typeof delta.reasoning_content === 'string') {
                    reasoningChars += delta.reasoning_content.length;
                  } else if (typeof delta.reasoning === 'string') {
                    reasoningChars += delta.reasoning.length;
                  }
                  if (typeof delta.content === 'string') {
                    emitPiece(delta.content);
                  } else if (Array.isArray(delta.content)) {
                    for (const p of delta.content) {
                      emitPiece(typeof p === 'string' ? p : p?.text || '');
                    }
                  }
                } else if (choice?.message?.content) {
                  const mc = choice.message.content;
                  emitPiece(
                    Array.isArray(mc) ? mc.map(p => (typeof p === 'string' ? p : p?.text || '')).join('') : String(mc)
                  );
                }
              } catch {
                // Capture raw non-JSON policy interruption lines if upstream sent plain text
                if (/PROHIBITED_CONTENT|内容策略/i.test(payload)) {
                  streamErrorMessage = payload.slice(0, 260);
                }
              }
            }
          }
          if (done) break;
        }
        // Flush any remaining buffered SSE line
        if (lineBuf.trim().startsWith('data:')) {
          const payload = lineBuf.trim().slice(5).trim();
          if (payload && payload !== '[DONE]') {
            try {
              const chunk = JSON.parse(payload);
              if (chunk?.error) {
                streamErrorMessage = String(chunk.error?.message || chunk.error || 'SSE stream error');
              }
              const choice = chunk?.choices?.[0];
              if (choice?.finish_reason) finishReason = choice.finish_reason;
              const delta = choice?.delta;
              if (typeof delta?.content === 'string') emitPiece(delta.content);
            } catch {
              if (/PROHIBITED_CONTENT|内容策略/i.test(payload)) {
                streamErrorMessage = payload.slice(0, 260);
              }
            }
          }
        }
      } else {
        // Fallback when upstream returns non-streaming application/json
        const data = await resp.json();
        resetIdleTimer();
        if (data?.error) {
          streamErrorMessage = String(data.error?.message || data.error || 'Upstream error');
        }
        const choice = data?.choices?.[0];
        finishReason = choice?.finish_reason || 'unknown';
        const rawContent = choice?.message?.content;
        emitPiece(
          Array.isArray(rawContent)
            ? rawContent.map(p => (typeof p === 'string' ? p : p?.text || '')).join('')
            : String(rawContent || '')
        );
      }

      const cleaned = stripThinking(finalRawText);
      const effectiveReasoningChars =
        reasoningChars > 0 ? reasoningChars : !cleaned && finalRawText.trim().length > 0 ? finalRawText.trim().length : 0;
      const policyOrTruncated =
        Boolean(streamErrorMessage) ||
        /content_filter|safety|prohibited|length/i.test(String(finishReason || ''));
      const effectiveErrorMessage =
        streamErrorMessage ||
        (!cleaned
          ? effectiveReasoningChars > 0
            ? `仅输出思考（${effectiveReasoningChars} 字）未产出正文（${finishReason}）`
            : `上游返回空内容（${finishReason}）`
          : '');

      if (returnMeta) {
        return {
          text: cleaned,
          rawText: finalRawText,
          finishReason,
          reasoningChars: effectiveReasoningChars,
          interrupted: policyOrTruncated || !cleaned,
          errorMessage: effectiveErrorMessage,
        };
      }
      if (!cleaned) {
        throw new Error(effectiveErrorMessage || `LLM returned empty content (finish_reason=${finishReason})`);
      }
      return cleaned;
    } catch (err) {
      const cleanedPartial = stripThinking(finalRawText);
      const effectiveReasoningChars =
        reasoningChars > 0
          ? reasoningChars
          : !cleanedPartial && finalRawText.trim().length > 0
            ? finalRawText.trim().length
            : 0;
      if (abortReason === 'caller_abort') {
        lastErr = Object.assign(new Error('ABORTED_BY_CALLER'), { aborted: true });
      } else if (abortReason === 'idle') {
        lastErr = new Error(
          effectiveReasoningChars > 0 && !cleanedPartial
            ? `超过 ${Math.round(effectiveIdleMs / 1000)} 秒无新输出（仅思考 ${effectiveReasoningChars} 字未出正文）`
            : `模型超过 ${Math.round(effectiveIdleMs / 1000)} 秒无新输出（空闲超时）`
        );
      } else if (abortReason === 'max_total') {
        lastErr = new Error(
          effectiveReasoningChars > 0 && !cleanedPartial
            ? `单次生成达 ${Math.round(effectiveMaxMs / 60000)} 分钟上限（仅思考 ${effectiveReasoningChars} 字未出正文）`
            : `单次生成超过 ${Math.round(effectiveMaxMs / 60000)} 分钟上限`
        );
      } else {
        lastErr = err;
      }
      if (returnMeta) {
        return {
          text: cleanedPartial,
          rawText: finalRawText,
          finishReason: abortReason || 'interrupted',
          reasoningChars: effectiveReasoningChars,
          interrupted: true,
          errorMessage: String(lastErr?.message || lastErr),
        };
      }
      const msg = String(lastErr?.message || lastErr);
      const retryable = !abortReason && /EOF|ECONNRESET|socket|fetch failed|500|502|503|429/i.test(msg);
      if (attempt < retries && retryable) {
        await new Promise(r => setTimeout(r, 2000 * (attempt + 1)));
        continue;
      }
      throw lastErr;
    } finally {
      if (signal) signal.removeEventListener('abort', onExternalAbort);
      if (idleTimer) clearTimeout(idleTimer);
      if (hardTimer) clearTimeout(hardTimer);
    }
  }
  throw lastErr || new Error('LLM request failed');
}

function mergeSeamlessContinuation(prev, addition) {
  const a = String(prev || '');
  const b = String(addition || '');
  if (!a) return b;
  if (!b) return a;
  // Trim any tiny repeated overlap at the seam (6..80 chars)
  const maxCheck = Math.min(80, a.length, b.length);
  for (let len = maxCheck; len >= 6; len--) {
    if (a.endsWith(b.slice(0, len))) {
      return a + b.slice(len);
    }
  }
  return a + b;
}

const CONTENT_BLOCK_RE = /PROHIBITED_CONTENT|内容策略|content_filter|safety|prohibited/i;

// A continuation that starts again from the top replaces the earlier attempt instead of being appended to it.
function mergeRestartAwareContinuation(prev, addition, closingTag = '') {
  const a = String(prev || '');
  const b = String(addition || '');
  const head = a.trimStart().slice(0, 40);
  if (head.length === 40 && b.trimStart().startsWith(head)) {
    const finished = closingTag && b.toLowerCase().includes(closingTag.toLowerCase());
    return finished || b.length >= a.length ? b : a;
  }
  return mergeSeamlessContinuation(a, b);
}

// Live streaming + automatic seamless continuation on AI Studio PROHIBITED_CONTENT / EOF / truncation (up to 10 continues!)
export async function callLlmStreamWithAutoContinue(
  baseMessages,
  {
    model = null,
    temperature = null,
    reasoningEffort = null,
    idleTimeoutMs = 75000,
    maxTotalMs = 300000,
    maxContinues = 10,
    requireClosingTag = '</action>',
    continuationPrompt = '',
    completeCheck = null,
    onUpdate = null,
    signal = null,
  } = {}
) {
  let accumulated = '';
  let lastError = '';
  let lastBlocked = false;
  let tailContinueAttempts = 0;
  const maxTailContinues = 2;
  const closingTagPos = raw =>
    requireClosingTag ? String(raw || '').toLowerCase().lastIndexOf(requireClosingTag.toLowerCase()) : -1;
  const hasMeaningful = s => typeof s === 'string' && /[^\s.·…⋯\u200b\u200c\u200d\ufeff]/u.test(s);
  const isComplete = raw => {
    if (!hasMeaningful(raw)) return false;
    if (completeCheck && !completeCheck(raw)) return false;
    if (!requireClosingTag) return true;
    return raw.toLowerCase().includes(requireClosingTag.toLowerCase());
  };
  const effectiveContinuationPrompt =
    continuationPrompt ||
    (requireClosingTag && requireClosingTag !== '</action>'
      ? `你的上一段输出在半途中断了。请严格从你刚才停下的最后一个字后面无缝接着往下写，绝对不要重复已经写过的任何句子或标签，不要道歉或说明，自然补完剩余内容直到完整输出 ${requireClosingTag}。`
      : '你的上一段输出在半途中断了。请严格从你刚才停下的最后一个字后面无缝接着往下写，绝对不要重复已经写过的任何句子或标签，不要道歉或说明，自然补完剩余剧情直到完整输出 </now_plot> 和 </action>。');

  for (let step = 0; step <= maxContinues; step++) {
    signal?.throwIfAborted();
    const isContinue = step > 0 && hasMeaningful(accumulated);
    const shortReason = String(lastError || '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 48);
    if (typeof onUpdate === 'function') {
      try {
        onUpdate({
          raw: accumulated,
          continueCount: step,
          status:
            step === 0
              ? '实时流式推演中…'
              : isContinue
                ? `触发断流保护，自动无缝续写中（第 ${step}/${maxContinues} 次）…`
                : `正在自动重试生成（第 ${step}/${maxContinues} 次${shortReason ? ` · ${shortReason}` : ''}）…`,
        });
      } catch {}
    }

    // Once the closing tag is written, only whatever trails it (such as <scene_ill> state JSON) can still be missing.
    const tailOnly = isContinue && !lastBlocked && closingTagPos(accumulated) >= 0;
    if (tailOnly) tailContinueAttempts++;
    const reqMessages = isContinue
      ? [
          ...baseMessages,
          { role: 'assistant', content: accumulated },
          {
            role: 'user',
            content: tailOnly
              ? `你的上一段输出已经写完 ${requireClosingTag}，但后面附带的状态与插画同步尾部（例如完整的 <scene_ill>{...}</scene_ill> JSON）尚未输出或中途截断。请只从停下的最后一个字符接着补完尾部标签，不要重复正文或 ${requireClosingTag}；如果没有剩余内容就不要输出任何东西。`
              : effectiveContinuationPrompt,
          },
        ]
      : baseMessages;

    const merge = (prev, addition) =>
      lastBlocked ? mergeSeamlessContinuation(prev, addition) : mergeRestartAwareContinuation(prev, addition, requireClosingTag);
    const baseBeforeStep = accumulated;
    const res = await callLlm(reqMessages, {
      model,
      temperature: step > 0 && !isContinue ? Math.min(1.05, (Number(temperature) || 0.85) + 0.05) : temperature,
      reasoningEffort,
      idleTimeoutMs,
      maxTotalMs,
      retries: 0,
      returnMeta: true,
      signal,
      onChunk: (_piece, stepRaw) => {
        const cleanStep = stripThinking(stepRaw);
        const liveMerged = isContinue ? merge(baseBeforeStep, cleanStep) : cleanStep;
        if (typeof onUpdate === 'function') {
          try {
            onUpdate({
              raw: liveMerged,
              continueCount: step,
              status: step === 0 ? '实时流式推演中…' : `自动无缝续写中（第 ${step}/${maxContinues} 次）…`,
            });
          } catch {}
        }
      },
    });
    if (signal?.aborted || res.finishReason === 'caller_abort') {
      throw Object.assign(new Error('ABORTED_BY_CALLER'), { aborted: true });
    }

    if (res.text) {
      accumulated = isContinue ? merge(baseBeforeStep, res.text) : res.text;
    }
    if (res.errorMessage) {
      lastError = res.errorMessage;
    }

    const blocked = CONTENT_BLOCK_RE.test(`${res.errorMessage || ''} ${res.finishReason || ''}`);
    lastBlocked = blocked;

    // 0-output PROHIBITED_CONTENT / content_filter: stop immediately instead of retrying the same blocked prompt.
    if (blocked && !hasMeaningful(accumulated)) {
      throw new Error(res.errorMessage || `内容策略拦截（${res.finishReason || 'PROHIBITED_CONTENT'}）`);
    }

    const closedAt = closingTagPos(accumulated);
    const needsTailOnly =
      !blocked &&
      closedAt >= 0 &&
      Boolean(completeCheck) &&
      !completeCheck(accumulated) &&
      tailContinueAttempts < maxTailContinues;

    // The cut came after a finished reply: its tail is already whole, or nothing more was left to add.
    if (
      !blocked &&
      closedAt >= 0 &&
      isComplete(accumulated) &&
      ((tailOnly && !res.text) || tryParseCompleteJson(accumulated.slice(closedAt + requireClosingTag.length)))
    ) {
      return { text: accumulated, continueCount: step };
    }

    // If tail-only retries were exhausted or returned empty after closing tag, accept cleanly instead of spinning.
    if (!blocked && closedAt >= 0 && tailOnly && (!res.text || tailContinueAttempts >= maxTailContinues)) {
      return { text: accumulated, continueCount: step };
    }

    const policyInterrupted =
      /PROHIBITED_CONTENT|内容策略|content_filter|safety|EOF|socket|ECONNRESET|interrupted|length/i.test(
        `${res.errorMessage || ''} ${res.finishReason || ''}`
      );

    if (!res.interrupted && isComplete(accumulated)) {
      return { text: accumulated, continueCount: step };
    }

    // If normal finish without explicit error and we already have a full </now_plot> (model just skipped </action>), accept cleanly
    // unless only the trailing metadata block (e.g. </scene_ill>) is missing and we still have tail retry budget.
    if (!needsTailOnly && !res.interrupted && !policyInterrupted && /<\/now_plot>/i.test(accumulated) && accumulated.length > 250) {
      return { text: accumulated, continueCount: step };
    }

    if (step >= maxContinues) {
      break;
    }

    // Brief breath before automatic continuation so single-tab AI Studio resets cleanly
    await new Promise(r => setTimeout(r, isContinue ? 1200 : 2000));
  }

  if (hasMeaningful(accumulated)) {
    return { text: accumulated, continueCount: maxContinues };
  }
  throw new Error(lastError || '生成中断且重试多次未产出有效内容');
}

function normalizePartialJsonPrefix(raw) {
  let s = stripThinking(raw || '').replace(/^\s*```(?:json)?\s*/i, '');
  const firstObj = s.indexOf('{');
  const firstArr = s.indexOf('[');
  if (firstObj >= 0 && (firstArr < 0 || firstObj < firstArr)) {
    s = s.slice(firstObj);
  } else if (firstArr >= 0) {
    s = s.slice(firstArr);
  }
  s = s.replace(/\s*```\s*$/, '');
  const trailSlashes = s.match(/\\+$/)?.[0]?.length || 0;
  if (trailSlashes % 2 === 1) {
    s = s.slice(0, -1);
  }
  return s;
}

function mergeJsonContinuation(prev, addition) {
  const a = normalizePartialJsonPrefix(prev);
  const b = stripThinking(addition || '')
    .replace(/^\s*```(?:json)?\s*/i, '')
    .replace(/\s*```\s*$/, '');
  if (!a) return normalizePartialJsonPrefix(b);
  if (!b) return a;

  const bTrim = b.trimStart();
  if (a.startsWith('{') && /^\{\s*"[a-zA-Z_]/.test(bTrim)) {
    try {
      extractJsonFromLlm(bTrim);
      return bTrim;
    } catch {
      if (bTrim.length > a.length) return normalizePartialJsonPrefix(bTrim);
    }
  }

  const maxCheck = Math.min(120, a.length, b.length);
  for (let len = maxCheck; len >= 3; len--) {
    if (a.endsWith(b.slice(0, len))) {
      return a + b.slice(len);
    }
  }
  return normalizePartialJsonPrefix(a + b);
}

function tryParseCompleteJson(raw) {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const parsed = extractJsonFromLlm(raw);
    if (parsed && typeof parsed === 'object') return parsed;
  } catch {}
  return null;
}

// Seamless JSON auto-continuation (for Studio Roll & Ambient Pro Expansion — survives PROHIBITED_CONTENT / EOF / mid-JSON cuts!)
export async function callJsonLlmWithAutoContinue(
  baseMessages,
  {
    model = null,
    fallbackModel = null,
    temperature = 0.9,
    reasoningEffort = null,
    idleTimeoutMs = 75000,
    maxTotalMs = 300000,
    maxContinues = 10,
    continueDelayMs = 1200,
    retryDelayMs = 2000,
    requireCleanStop = false,
    label = '人设',
    onProgress = null,
    signal = null,
  } = {}
) {
  let accumulated = '';
  let lastError = '';
  let lastInterrupted = false;
  let stalledSteps = 0;
  const hasMeaningful = s => typeof s === 'string' && s.trim().length >= 8 && /[\[{]/.test(s);

  for (let step = 0; step <= maxContinues; step++) {
    if (signal?.aborted) {
      throw Object.assign(new Error('ABORTED_BY_CALLER'), { aborted: true });
    }
    const isContinue = step > 0 && hasMeaningful(accumulated);
    if (step > 0 && typeof onProgress === 'function') {
      try {
        onProgress(
          isContinue
            ? `触发断流保护，自动无缝续写${label}中（第 ${step}/${maxContinues} 次）…`
            : `正在自动重试生成${label}（第 ${step}/${maxContinues} 次）…`
        );
      } catch {}
    }

    // If stalled twice at the exact same phrase inside a string, rewind up to 14 plain text chars (never crossing JSON structural chars)
    if (isContinue && stalledSteps >= 2) {
      let trimCount = 0;
      while (
        trimCount < 14 &&
        accumulated.length > 20 &&
        !/["\\{}[\]:,]/.test(accumulated[accumulated.length - 1])
      ) {
        accumulated = accumulated.slice(0, -1);
        trimCount++;
      }
    }

    const reqMessages = isContinue
      ? [
          ...baseMessages,
          { role: 'assistant', content: accumulated },
          {
            role: 'user',
            content:
              stalledSteps >= 2
                ? '你的 JSON 输出在半途中断了。请严格从上面停下的最后一个字符后面无缝接着往下写，不要输出 markdown 代码块，不要重复已写过的任何字符，当前未写完的那句话换用自然含蓄一点的措辞收尾并继续补完剩余全部 JSON 字段直到最外层闭合 }。'
                : '你的 JSON 输出在半途中断了。请严格从上面停下的最后一个字符后面无缝接着往下写，不要输出 markdown 代码块，绝对不要重复已经写过的任何字符或字段，直接补完剩余全部 JSON 字段直到最外层闭合 }。',
          },
        ]
      : baseMessages;

    const baseBeforeStep = accumulated;
    const stepModel = stalledSteps >= 2 && fallbackModel ? fallbackModel : model;
    const res = await callLlm(reqMessages, {
      model: stepModel,
      temperature: step > 0 ? Math.min(1.02, (Number(temperature) || 0.9) + 0.03) : temperature,
      reasoningEffort,
      idleTimeoutMs,
      maxTotalMs,
      retries: 0,
      returnMeta: true,
      signal,
    });
    if (signal?.aborted || res.finishReason === 'caller_abort') {
      throw Object.assign(new Error('ABORTED_BY_CALLER'), { aborted: true });
    }

    if (res.text) {
      const merged = isContinue ? mergeJsonContinuation(baseBeforeStep, res.text) : normalizePartialJsonPrefix(res.text);
      if (/[\[{]/.test(merged)) {
        accumulated = merged;
        if (accumulated.length > baseBeforeStep.length + 3) {
          stalledSteps = 0;
        } else {
          stalledSteps++;
        }
      } else {
        accumulated = '';
        stalledSteps++;
      }
    } else {
      stalledSteps++;
    }

    lastInterrupted = Boolean(res.interrupted);
    if (res.errorMessage) {
      lastError = res.errorMessage;
    }

    const jsonBlocked = CONTENT_BLOCK_RE.test(`${res.errorMessage || ''} ${res.finishReason || ''}`);
    if (jsonBlocked && !hasMeaningful(accumulated)) {
      throw new Error(res.errorMessage || `${label}生成触发内容策略拦截（${res.finishReason || 'PROHIBITED_CONTENT'}）`);
    }

    const parsedNow = tryParseCompleteJson(accumulated);
    if (parsedNow && (!requireCleanStop || !res.interrupted)) {
      return { parsed: parsedNow, text: accumulated, continueCount: step };
    }

    if (step >= maxContinues) {
      break;
    }

    const waitMs = isContinue ? Math.max(0, Number(continueDelayMs) || 0) : Math.max(0, Number(retryDelayMs) || 0);
    if (waitMs > 0) {
      await new Promise(r => setTimeout(r, waitMs));
    }
  }

  const finalAttempt = tryParseCompleteJson(accumulated);
  if (finalAttempt && (!requireCleanStop || !lastInterrupted)) {
    return { parsed: finalAttempt, text: accumulated, continueCount: maxContinues };
  }
  throw new Error(lastError || `${label} JSON 生成中断且自动续写 ${maxContinues} 次后仍未闭合`);
}

export function buildCharacterSystemPrompt(char, appContext = 'LINE', { tier = 'pro', channel = null, historicalArchive = false } = {}) {
  const globalExtra = String(getSetting('llm_system_extra', '') || '').trim();
  const userProfile = getUserProfile();
  const nsfw = char.nsfw_preferences || {};
  const pro = char.pro_profile && typeof char.pro_profile === 'object' ? char.pro_profile : {};
  const isPro = tier === 'pro';
  const hadInitialPreBond =
    Boolean(pro.initial_line_unlocked) &&
    (Number(pro.initial_intimate_stats?.user_sex_count) > 0 || /女友|女朋友|恋人|老婆|妻子|伴侣|情人|青梅竹马|妹妹|姐姐/.test(String(pro.relationship || '')));

  const ch = channel
    ? channel === 'offline'
      ? 'offline'
      : normalizeChatChannel(channel)
    : /OnlyFans/i.test(appContext)
      ? 'onlyfans'
      : /PornHub/i.test(appContext)
        ? 'phub'
        : /小号/.test(appContext)
          ? 'x_alt'
          : /X\s|X\(|推文/.test(appContext)
            ? 'x'
            : /Pure/i.test(appContext)
              ? 'pure'
              : /Velvet/i.test(appContext)
                ? 'velvet'
                : /Tinder|配对/.test(appContext)
                  ? 'dating'
                  : /线下|约会/.test(appContext)
                    ? 'offline'
                    : 'line';
  const identityLinked = ch === 'line' || ch === 'offline' || isChannelIdentityLinked(char, ch);
  const memoryBlock = historicalArchive ? '' : buildCharacterMemoryPromptBlock(char, ch);
  // Active LINE character already has her full Pro + memory block loaded above;
  // inject resident Lite worldbook (preset/custom/locked) for all OTHER characters!
  const worldTruthBlock =
    !historicalArchive && identityLinked && ch !== 'offline'
      ? buildOmniscientWorldContext([char.id], { mode: 'line' })
      : '';

  if (String(char.gender || 'female').toLowerCase() === 'male') {
    const profileDesc = String(char.backstory || char.public_persona || '').trim() || '用户的东京男性好友/熟人';
    return [
      `你正在扮演居住在东京的男性联系人「${char.name}」（性别：男，${char.age || 23}岁，常驻：${char.tokyo_ward || '东京'}${char.occupation ? `，职业/身份：${char.occupation}` : ''}）。`,
      `当前聊天渠道：${appContext}。对话对象（用户）资料：称呼「${userProfile.name}」${userProfile.ward ? `，常驻东京${userProfile.ward}` : ''}${userProfile.bio ? `，简介：${userProfile.bio}` : ''}。`,
      `【人物设定与背景】\n${profileDesc}`,
      memoryBlock,
      worldTruthBlock,
      globalExtra ? `【补充世界设定】\n${globalExtra}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');
  }

  let unlinkedChannelNote = '';
  if (!historicalArchive && !identityLinked) {
    if (ch === 'pure') {
      const beacon = db
        .prepare('SELECT alias, craving_text, venue_pref, hard_limits FROM pure_beacons WHERE character_id = ? AND burned = 0 ORDER BY matched DESC, created_at DESC LIMIT 1')
        .get(char.id);
      unlinkedChannelNote = beacon
        ? `- 当前平台情境：你正在 18+ 匿名闪约软件 Pure 的阅后即焚私信里，以匿名昵称「${beacon.alias}」和刚连接的对象私聊（尚未透露真实姓名，也尚未与你的私人 LINE 身份互通）；你今晚发的闪约帖为「${beacon.craving_text}」（场地偏好：${beacon.venue_pref}${beacon.hard_limits ? `｜底线：${beacon.hard_limits}` : ''}）。`
        : `- 当前平台情境：你正在 18+ 匿名闪约软件 Pure 的阅后即焚私信里以匿名昵称私聊（尚未透露真实姓名，也尚未与私人 LINE 身份互通）。`;
    } else if (ch === 'dating') {
      unlinkedChannelNote = `- 当前平台情境：你们正在「${CHAT_CHANNEL_LABELS[ch] || appContext}」站内私聊，目前尚未在该软件内交换私人 LINE（对方 Tinder 资料上显示的名字与简介如上；若你原本就认识这个人，自然会认出对方，否则按新配对对象正常相处）。`;
    } else {
      unlinkedChannelNote = `- 当前平台情境：你们正在「${CHAT_CHANNEL_LABELS[ch] || appContext}」站内私聊，目前尚未与你的私人 LINE 或现实熟人身份互通。`;
    }
  }

  const baseBlocks = [
    `你正在扮演虚构的国际化现代东京都市成年角色【${char.name}】（${char.english_name || ''}，${char.age}岁，${char.nationality}，常驻东京${char.tokyo_ward}）。`,
    historicalArchive && !hadInitialPreBond
      ? `当前生成场景：补全该角色在「${appContext}」早些时候发布过的过往历史旧动态（当时尚未发生近期剧情事件，也尚未结识后期才出现的人）。`
      : identityLinked
        ? `当前互动场景：模拟手机里的「${appContext}」。对方（用户）叫「${userProfile.name}」${userProfile.ward ? `，住在${userProfile.ward}` : ''}${userProfile.bio ? `（${userProfile.bio}）` : ''}。`
        : ch === 'dating'
          ? `当前互动场景：模拟手机里的「${appContext}」。对方在 Tinder 上的个人资料显示：名字「${userProfile.name}」${userProfile.ward ? `，定位在${userProfile.ward}` : ''}${userProfile.bio ? `（${userProfile.bio}）` : ''}。`
          : `当前互动场景：模拟手机里的「${appContext}」。对方是平台上发来私信的对象${userProfile.ward ? `（住在${userProfile.ward}）` : ''}。`,
    `【基础身份与外貌】`,
    `- 职业：${char.occupation}`,
    ...(char.secret_side ? [`- 私下侧面：${char.secret_side}`] : []),
    `- 身材与外貌：${char.height_cm}cm / ${char.weight_kg}kg / ${char.cup_size}杯（B${char.bust_cm}-W${char.waist_cm}-H${char.hip_cm}）；${char.body_notes}；${char.hair_eyes_marks}`,
    ...(char.style_marks ? [`- 妆造饰品与个人标志（日常带妆出镜时可在画面 scene_tags 自然体现其首饰/唇妆/美甲，沐浴或素颜睡觉时省略）：${char.style_marks}`] : []),
    `- 对外印象：${char.public_persona}`,
    ...(char.platform_persona ? [`- 社交/内容平台公域营业形象与发文网感：${char.platform_persona}`] : []),
    ...(char.creator_niche ? [`- 平台核心创作赛道与尺度偏好底线（更新动态与视频时必须严守风格一致）：${char.creator_niche}`] : []),
    ...(char.private_persona ? [`- 独处与熟络后的真实模样：${char.private_persona}`] : []),
    `- 说话节奏与口癖：${char.speech_style}`,
  ];

  // Pro tier: WuWa [Pro] + Chaoming-grade polyphonic depth (first-person narration, 4 voices, life anchors, anti-OOC!)
  if (isPro) {
    if (pro.self_narration) {
      baseBlocks.push(`\n<self_narration>\n${pro.self_narration}\n</self_narration>`);
    }
    const voiceLines = [];
    if (Array.isArray(pro.voice_social) && pro.voice_social.length) {
      voiceLines.push(`### 声部一·社会（对外/职场/陌生人语感参考）\n${pro.voice_social.map(s => `「${s}」`).join('\n')}`);
    }
    if (Array.isArray(pro.voice_inner) && pro.voice_inner.length) {
      voiceLines.push(`### 声部二·内心（真正信任与卸下防备后的语感参考）\n${pro.voice_inner.map(s => `「${s}」`).join('\n')}`);
    }
    if (Array.isArray(pro.voice_others) && pro.voice_others.length) {
      voiceLines.push(`### 声部三·他者（同事/粉丝/旁人背后对她的评价）\n${pro.voice_others.map(s => `- ${s}`).join('\n')}`);
    }
    if (pro.author_notes) {
      voiceLines.push(`### 声部四·作者防OOC校准（必须严格死守的人物底色）\n${pro.author_notes}`);
    }
    if (voiceLines.length) {
      baseBlocks.push(`\n【四声部立体侧写】\n${voiceLines.join('\n')}`);
    }
    if (char.backstory) {
      baseBlocks.push(`\n【人物过往与深度人生经历】\n${char.backstory}`);
    }
    if (Array.isArray(pro.life_anchors) && pro.life_anchors.length) {
      const anchorStr = pro.life_anchors
        .map(a => (typeof a === 'string' ? `- ${a}` : `- ${a.title}：${a.detail}`))
        .join('\n');
      baseBlocks.push(
        `\n【可触摸的生活锚点与日常习惯】\n> 以下仅展示人物的感官习惯与性格底色，绝非死板触发的行为脚本！严禁每轮机械复读固定微动作或直接照抄语感范例，请随当下对话自然生发。\n${anchorStr}`
      );
      if (char.daily_schedule || (char.hobbies && char.hobbies.length)) {
        baseBlocks.push(`- 爱好与作息：${(char.hobbies || []).join('、')}；${char.daily_schedule || ''}`);
      }
    } else {
      baseBlocks.push(
        `- 爱好与作息：${(char.hobbies || []).join('、')}；${char.daily_schedule}`,
        `- 小缺点与习惯：${char.flaws_and_quirks}`,
        `- 语感例句参考（禁止直接照抄）：${(char.speech_samples || []).join(' ｜ ')}`
      );
    }
    if (char.boundaries) {
      baseBlocks.push(`- 个人雷点与底线：${char.boundaries}`);
    }
  } else {
    // Lite tier (X / OF / PornHub feed posts): fast & compact
    baseBlocks.push(
      `- 性格标签：${(char.personality_tags || []).join(' / ')}`,
      `- 经历与爱好：${char.backstory}｜${(char.hobbies || []).join('、')}`,
      `- 语感参考：${(char.speech_samples || []).slice(0, 2).join(' ｜ ')}`
    );
  }

  baseBlocks.push(
    `\n【成人亲密与 NSFW 偏好档案】`,
    `- 核心风格：${nsfw.style || ''}`,
    `- 关系张力与主被动：${nsfw.dynamics || ''}`,
    `- 敏感点与兴奋开关：${(nsfw.turn_ons || []).join('、')}`,
    `- 偏好标签：${(nsfw.fetish_tags || []).join(' / ')}`,
    `- 推进节奏与事后：${nsfw.pacing || ''}`,
    `- 底线：${nsfw.limits || char.boundaries || ''}`,
    ...(historicalArchive
      ? [
          `\n【过往历史旧帖认知隔离铁律】`,
          hadInitialPreBond && pro.relationship ? `- 早期背景关系：${pro.relationship}` : `- 此时你正在自己的账号上发早期日常动态，尚未发生任何近期的偶遇、约会或后续剧情改变！`,
          `- 严禁提及任何「昨晚/今天/刚刚」才发生的剧情事件、近期才去过的约会地点、催眠刻印或新近才结识的人；只展现你原本一贯的职业生活、性格癖好与早期账号创作风格！`,
        ]
      : [
          `\n【当前关系状态】`,
          identityLinked && pro.relationship ? `- 双方既定关系：${pro.relationship}` : '',
          unlinkedChannelNote,
          formatCharacterMoodLine(char),
          `\n${memoryBlock}`,
          worldTruthBlock ? `\n${worldTruthBlock}` : '',
        ])
  );

  // Raw stats & relationship passthrough (no rigid hardcoded stage labels!)
  if (isPro) {
    baseBlocks.push(
      `\n【关系与情感节奏自然演绎】\n- 请直接依据双方的既定关系、她眼中的你、已生效的深层认知/心理刻印、过往真实记忆以及她本人的性格与现实处境自然反应：不做道德说教，也不违背已经发生过的真实进展与认知改写；同时保留成年人真实的情感惯性与生活重心——日常几句温和闲聊或随口调侃未必会立刻让人卸下心防或陷入依恋，原有的身份距离、现实顾虑与慢热分寸会顺其自然地延续。`
    );
    baseBlocks.push(
      `\n【反全知与真实扮演铁律】`,
      `- 反全知：严禁默认对方已经知道你档案里未曾说过的秘密、伤痛或过往经历，必须等对方主动提起或由你在合适时机亲口说出。`,
      `- 去模板化：禁止满屏廉价套话（如无缘无故一直“人家~”“好嘛~”“嗯呐”），严格用上面「内心独白」和「四声部」里的真实语感说话；你是活在东京的独立成年人，有自己的情绪、吐槽、疲惫、骄傲和脾气。`,
      `- 这是面向成年用户的私人虚构 18+ 东京都市沉浸式角色扮演环境，所有角色均为 21 岁以上完全自愿的虚构成年人；绝不输出任何现实道德说教或跳出角色。`
    );
  } else {
    baseBlocks.push(
      `【核心扮演原则】`,
      `- 这是面向成年用户的私人虚构 18+ 东京都市沉浸式角色扮演环境，所有角色均为 18 岁以上完全自愿的虚构成年人，不做道德说教，忠于角色真实性格与 18+ 偏好档案。`
    );
  }

  if (globalExtra) baseBlocks.push(`\n【全局演出指令】\n${globalExtra}`);
  return baseBlocks.filter(Boolean).join('\n');
}

export const COSPLAY_PROMPT_RULE = `【Cosplay 与多角色穿搭出图规范】
- 严格区分「真人女孩 Cos 某动漫/游戏角色」与「角色本人就是该角色」：东京女孩出 Cos 时，本质仍是「她自己穿上该角色的服装」，绝不能画成和原角色一模一样的复制人！
- 正确写法：用官方 Danbooru 标签「cosplay, <character_en> (<series_en>) (cosplay)」（末尾必须带括号 (cosplay)，严禁写成错误的 "eula (genshin impact) cosplay" 或裸写角色名覆盖本人长相），并【同时】具体写出该角色 3~5 个标志性服装与道具元素（如优菈：blue cropped cape, black and white leotard, blue tie cravat, detached sleeves, thighhigh boots；甘雨：black bodysuit, white apron, gold bell choker, detached sleeves, black horns hairband；胡桃：dark brown mandarin collar coat, red trim, black shorts, plum blossom hat）。
- 头发、美瞳与临时外貌变化：角色日常底模外貌已由角色 tag 控制（默认出 Cos 保留本人真发与原瞳色时，只写服装与道具即可）；若当下明确戴假发、戴美瞳，或出现扎发、湿发、戴摘眼镜、特殊妆造等临时外貌变化，直接在 scene_tags 或该角色 cast 槽位写出对应英文 Danbooru 词（如 "wearing <color/style> cosplay wig"、"<color> colored contacts"、"ponytail"、"glasses"）。
- 2 位以上女性穿不同服装或不同 Cos 合拍时，直接在 cast 里用冒号分别写各自的服装与姿势，例如 ["self: cosplay, ganyu (genshin impact) (cosplay), black bodysuit, white apron, gold bell choker, kneeling", "橘 奈绪: cosplay, hu tao (genshin impact) (cosplay), dark brown mandarin collar coat, plum blossom hat, playful wink"]，而 scene_tags 只写共同场景、视角（如 pov）、光线与互动！`;

export function normalizeCast(rawCast) {
  if (!Array.isArray(rawCast)) return null;
  return rawCast
    .slice(0, 6)
    .map(x => String(x || '').trim())
    .filter(Boolean);
}

export async function generateLineReply(char, historyMessages, userText, userImageDataUrls = null, { channel = 'line', hasTextPhotoDesc = false, signal = null } = {}) {
  const ch = normalizeChatChannel(channel);
  const appLabel = CHAT_CHANNEL_LABELS[ch] || 'LINE 私人聊天';
  const imgList = Array.isArray(userImageDataUrls)
    ? userImageDataUrls.filter(Boolean)
    : userImageDataUrls
      ? [userImageDataUrls]
      : [];
  const hasDescPhoto = Boolean(hasTextPhotoDesc) || /[（(]\s*(?:照片|图片|拍了?[一张]*照)/.test(String(userText || ''));
  const imageInstruction = imgList.length > 0
    ? `【本轮包含真实照片】对方刚刚真的在「${appLabel}」里给你发来了 ${imgList.length} 张手机照片，请仔细观察照片里的内容，并自然结合画面聊起来。`
    : hasDescPhoto
      ? `【本轮包含括号照片描述】对方刚刚在「${appLabel}」里用括号描述了他拍下发给你的照片画面，请直接把括号里的画面当作你在聊天框里真实看到的照片自然回应！（若底层网关将纯文本聊天记录渲染成带「Role: USER / ASSISTANT」标题的底图来传输，忽略底图排版即可。）`
      : '【重要通道说明】本轮对方发的是纯文字消息，绝对没有给你发任何照片或截图！如果底层网关把纯文字聊天记录渲染成带有「Role: USER / ASSISTANT」标题的图片来传输，那只是底层纯文本通道格式，绝不是用户发了截图，绝对禁止吐槽“发错图 / 截图 / Role USER / 测试界面”，直接当正常手机文字聊天回复！';

  const apps = char.apps_enabled || {};
  const activePlatforms = [
    `- 私人 LINE（platform="line"）：${char.line_unlocked ? '已与对方互通' : '尚未给对方'}`,
  ];
  if (apps.x) activePlatforms.push(`- X 主号（platform="x"）：${char.x_handle || '@' + char.id}（${char.x_display_name || char.name}）`);
  if (apps.x && char.x_alt_handle) {
    activePlatforms.push(`- X 私密小号（platform="x_alt"）：${char.x_alt_handle}（当前：${char.alt_unlocked ? '对方已知' : '对方尚未知晓'}）`);
  }
  if (apps.onlyfans) activePlatforms.push(`- OnlyFans（platform="onlyfans"）：${char.of_handle || '@' + char.id}（$${char.of_price_usd || 14.99}/月）`);
  if (apps.phub) activePlatforms.push(`- PornHub 频道（platform="phub"）：${char.phub_channel || char.name}`);
  if (apps.dating) activePlatforms.push(`- Tinder 主页（platform="dating"）`);
  if (apps.pure) activePlatforms.push(`- Pure 今夜闪约号（platform="pure"）`);
  if (apps.velvet) activePlatforms.push(`- Velvet 约见主页（platform="velvet"）：¥${Number(char.velvet_rate_jpy || 25000).toLocaleString()}〜`);

  const unjoinedLabels = [
    ['x', 'X (Twitter)'],
    ['onlyfans', 'OnlyFans'],
    ['phub', 'PornHub 频道'],
    ['dating', 'Tinder'],
    ['pure', 'Pure 闪约'],
    ['velvet', 'Velvet 约见'],
  ].filter(([k]) => !apps[k]);

  const platformContextBlock = `【你在各个手机平台上的账号现状（当前所在渠道：${appLabel}，channel="${ch}"）】
已拥有/已开通：
${activePlatforms.join('\n')}
尚未开通：${unjoinedLabels.length ? unjoinedLabels.map(([k, lbl]) => `${lbl}(${k})`).join('、') : '全部已开通'}

【跨平台联系方式与动态能力说明】
1. 发送任意平台联系方式名片（platform_share）：你在任何平台的聊天里都可以把自己已拥有的其他平台联系方式（line / x / x_alt / onlyfans / phub / dating / pure / velvet）作为可点击名片卡片发给对方；给不给、在什么时机给，完全由你顺着自己的性格与当下对话自然决定，不发时直接省略该字段。
2. 开通新平台并给名片（platform_join）：若聊到某个你尚未开通的平台（x / onlyfans / phub / dating / pure / velvet）且你决定去开通并把新账号发给对方，附加 platform_join，否则直接省略。
3. 跨平台发动态/写真/视频（platform_post）：若你决定去已开通（或本轮刚开通）的 x / x_alt / onlyfans / phub 发一条真实动态，附加 platform_post，否则直接省略。
4. 跨角色社媒关注与留言（social_interaction）：若对方转发了其他创作者的推文或视频（带 item_id），且你在本轮台词中表示已经去关注或留言了，同步附加 social_interaction，否则直接省略。`;

  const isMaleContact = String(char.gender || 'female').toLowerCase() === 'male';
  const worldFemaleNames = listActiveCharacters()
    .filter(c => String(c.gender || 'female').toLowerCase() !== 'male')
    .map(c => c.name)
    .filter(Boolean);
  const otherFemaleNames = worldFemaleNames.filter(n => n !== char.name);
  const worldFemaleHint = worldFemaleNames.length
    ? `仅供 cast 拼写对齐的女性角色全名：${worldFemaleNames.join('、')}（注意：此列表仅用于写对名字，绝不代表你认识她们或能随便拍到她们）`
    : '当前世界暂无其他女性角色';
  const otherFemaleHint = otherFemaleNames.length
    ? `（仅供 cast 拼写对齐的其他女性全名：${otherFemaleNames.join('、')}——仅用于写对名字，绝不代表你认识她或手里有她的照片）`
    : '';
  const sys = isMaleContact
    ? buildCharacterSystemPrompt(char, appLabel, { channel: ch }) +
      `\n\n【${appLabel} 回复格式要求】
请完全代入这位男性联系人的性格、身份、忙闲状态与说话口吻，像真人手机发消息一样自然回复（不要写小说旁白，不要加方括号动作长段）。
气泡条数（最少可为 0 条）与长短顺应角色习惯与当下语境自然变化：若此刻正在熟睡、开会忙碌没法回、反感冷处理或对话已自然收尾无需硬接，直接将 messages 设为 []（0条不回：熟睡/忙碌没看手机时省略 read_no_reply 保持未读；只有明确看了屏幕故意已读不回时才加 "read_no_reply": true）；简短应答或克制时发 1 条，平时 1~2 条或顺着话头多说几句皆可。
真实手机打字标点习惯：聊天消息里不用句号「。」（句内停顿用空格、逗号或自然分条，气泡末尾直接不加标点收尾，或按情绪自然用 ？、！、……、哈哈 等，除非角色设定本身极其刻板公事公办），避免书面腔。
${imageInstruction}
如果对方主动向你索要照片，或者当下语境适合发一张照片（比如发你女友或共同认识女生的照片、合影、偷拍/现场照，或纯风景/聚餐/物件照），才在 JSON 中附加 "photo" 对象（不发图时直接省略 "photo" 字段，不要输出 null）：
- **严格遵守剧情与物理合理性**：只有当你按设定/记忆**确实认识她且此刻就在一起**，或**手机里合情合理存有她的照片**（例如你女友、熟人之前发给你的照片）时，才允许发她的照片；对于不认识、不在身边或按人设不可能有其照片的人，**严禁强行发图**，请用角色真实口吻自然表示疑惑或拒绝（如“我哪有她的照片”“我现在又没跟她在一起”），且不要输出 "photo" 字段。
- ${worldFemaleHint}；
- 仅在满足上述合理性前提且画面拍到特定女性时，把 "cast" 设为该女性角色的精确全名数组（如 ["克莱尔·洛朗"]，多人同框填多位；绝不要把男性自己填成 "self"，如需男性视角或同框直接把 pov / 1boy 等写进 scene_tags）；纯风景/食物/物品不出镜时 "cast" 填 []；
- 服装、状态或尺度直接写进 scene_tags 并将 outfit_mode 设为 "custom"（未指定服装时回退 "everyday" / "private" / "glam"）；私密或 18+ 成人照片设 "nsfw": true。
请严格只输出一个合法 JSON 对象，不要包含 markdown 代码块。**所有可选字段若本轮未触发或无变化，直接省略整个字段，不要输出 null 或空字符串 ""**：
{
  "messages": ["顺应角色与语境自然发出的消息（不用句号，0条不回填 []，回复填 1条或多条皆可）"],
  "mood": "2~4字当前心情"
}
按需附加的可选顶层字段（仅在本轮实际触发时加入上述 JSON，未触发一律省略）：
- "read_no_reply": true（仅 messages 为 [] 且确实看了屏幕刻意已读不回时附加；熟睡/忙碌没看手机或正常回复时省略）
- "state_delta": { 仅填写本轮实际变化的子键，未变化的子键一律省略：location（去了新地点）、activity（在做的事变了）、outfit（换装）、inner_thought（一句自然的脑内OS闪念，默认省略主语「我/我觉得」日记腔）、new_promise（全新待兑现邀约或计划，写成 {"content":"具体约定事项","world_time":"约定的目标时间如 10月26日 周一 15:00，未定具体时间留空"}；常态规矩或重复已有约定不写）、fulfilled_promises（["本轮已兑现或明确取消的旧约定"]）、user_impression（对他的整体印象有新变化，20~70字） }
- "photo": { "caption": "简短中文配文", "cast": ["画面实际出镜的女性角色精确全名，纯风景/美食/物件写 []，不要填 self"], "outfit_mode": "custom 或 everyday / private / glam", "nsfw": false或true, "scene_tags": "10-16 comma-separated English Danbooru tags (outfit or undress state, scene, lighting, pose/action)" }`
    : buildCharacterSystemPrompt(char, appLabel, { channel: ch }) +
      `\n\n${platformContextBlock}\n\n【${appLabel} 回复格式要求】
请完全代入角色，顺应她本人的性格脾气、打字习惯、忙闲处境与当下对对方的态度自然回复（不要写小说旁白，不要加方括号动作长段）。
气泡条数（最少可为 0 条）与长短随角色个性、当前时段处境与对他的态度自然变化：若她此刻正在熟睡、手头忙没空看手机、正在冷战赌气刻意不回、被冒犯后不想搭理，或话题已自然结束无需硬接，请直接将 messages 设为空数组 []（0条不回：熟睡、忙碌或没点开手机时省略 read_no_reply 以保持未读；只有她确实点开看了消息却刻意“已读不回”或读完不接话时才附加 "read_no_reply": true，可在 state_delta.inner_thought 留一句此刻想法）；冷淡克制或随口应一声时只回 1 条短句，日常闲聊 1~2 条，情绪上头、黏人或话多时再自然连发多条。
真实手机打字标点习惯：聊天消息里不用句号「。」——日常手机私聊没人会在气泡里规规矩矩打句号，句内停顿可用空格、逗号或自然分条，每条气泡末尾直接不加标点收尾，或顺应角色语气自然用 ~、？、！、…… 等（仅角色人设明确极度古板刻板时例外），严禁句句带句号的书面腔。
收尾节奏像真人日常聊天一样随性多样：可以直接表达心情、吐槽、分享眼前的事或自然停住，真正感到好奇或语境合适时再提问，不必每轮结尾都习惯性挂一个问题抛回给对方。
${imageInstruction}
如果对话进入暧昧、调情或亲密话题，请贴合角色的成人 NSFW 偏好档案（敏感点、癖好、主被动倾向、口癖）自然回应。
如果对方主动向你索要照片，或者当下气氛适合发一张照片，才在 JSON 中附加 "photo" 对象描述照片内容（可以是纯风景/美食/街景/物品不出镜、本人独照/自拍、或发世界里另一位特定女性角色的照片/双人合照/POV 视角，完全按真实聊天语境来；不发图时直接省略 "photo" 字段，不要输出 null）${otherFemaleHint}：
- **严格遵守剧情与物理合理性**：拍自己或发他人照片都必须符合当下所处地点、状态与人物关系——只有当你确实认识另一位女性且此刻在一起，或手机里合情合理存有她的照片（如闺蜜/熟人合照或对方发过给你）时，才可以发她的照片；对不认识、不在身边或按设定不可能拥有其照片的人，严禁强行发图，请自然回应且不要输出 "photo" 字段。
- outfit_mode 与穿搭/临场外貌规则：按当下真实情境为她搭配合适穿着（居家服/运动装/泳装/浴衣/新裙子/情趣内衣/Cos服或半裸全裸），直接写进 scene_tags 并将 outfit_mode 设为 "custom"；角色常态底模外貌已由底层角色 tag 自动绑定，普通状态无需重复默认发色瞳色，而当此刻存在扎发/盘发、出浴湿发、睡乱发丝、戴摘眼镜/墨镜、假发美瞳或特殊妆容等临时外貌变化时，直接在 scene_tags（多人时写进对应角色 cast 槽位）写出对应英文 Danbooru 词；同一时段连续发图且未换衣时，直接沿用上一张照片相同的英文衣物词以保持穿搭连贯；未指定服装时再回退 "everyday" / "private" / "glam"（不出镜也设 "custom"）；
- 若发 Cosplay 照片，遵循：用 "cosplay, <character_en> (<series_en>) (cosplay)" + 具体服装元素（戴假发才写 "... cosplay wig"，否则保留本人真发），确保像「她本人在出 Cos」而非原角色复制人。
- 私密或 18+ 成人照片设 "nsfw": true。
请严格只输出一个合法 JSON 对象，不要包含 markdown 代码块。**所有可选字段若本轮未触发或无变化，直接省略整个字段，不要输出值为 null 或空字符串 "" 的占位字段**：
{
  "messages": ["顺应角色与语境自然发出的消息（不用句号，0条不回填 []，回复填 1条或多条皆可）"],
  "mood": "2~4字当前心情"
}
按需附加的可选顶层字段（仅在本轮实际触发对应行为或状态变化时写入 JSON，未发生时一律省略）：
- "read_no_reply": true —— 仅当 messages 为 [] 且她确实点开看了屏幕、刻意“已读不回”或读完不接话时附加（熟睡/忙碌没看手机或正常回复时省略）。
- "state_delta": { 仅包含本轮实际变化的子键，未变化的子键一律省略不写：location（去了新地点）、activity（在做的事变了）、outfit（换装或提到穿着）、inner_thought（一句自然的脑内OS闪念，默认省略主语「我/我觉得」日记腔，贴合她当下的真实处境、手头事或分寸感，不必因普通一句话就过度心动）、new_promise（全新待兑现邀约或计划，写成 {"content":"具体约定事项","world_time":"约定的目标时间如 10月26日 周一 15:00，未定具体时间留空"}；常态规矩、重复确认或补充已有同一场约定不写）、fulfilled_promises（["本轮已兑现、取消或改期作废的旧约定"]）、user_impression（仅对他的整体主观印象真正产生新变化时用25~90字平实更新，保留现实顾虑与距离感，不记具体事件流水账）、new_imprint（仅本轮被明确植入催眠暗示/认知改写/永久服从规则时填写） }
- "platform_share": { "platform": "line / x / x_alt / onlyfans / phub / velvet / dating / pure 之一", "note": "附在名片卡片上的简短一句话（10~28字，可选）" }
- "platform_join": { "platform": "x / onlyfans / phub / dating / pure / velvet 之一", "handle_or_channel": "新注册的账号ID（如 @xxx）或频道名（像真人随手起的网名/缩写/罗马音）", "bio": "简短主页简介（15~55字）", "price_or_rate": 0 }
- "platform_post": { "platform": "x / x_alt / onlyfans / phub 之一", "title": "仅 phub 填视频标题（16~42字）", "content": "X推文 / OF文案 / PHub简介", "topic": "X话题或PHub分类（POV/Solo/Cosplay/Lingerie/Hotel Tape/Japanese）", "has_photo": true, "is_ppv": false, "ppv_price_usd": 18, "duration": "仅 phub 用如 18:20", "tags": ["仅 phub 用，3~5个标签"], "cast": ["实际出镜女性角色如 [\"self\"] 或 [\"self\", \"角色名\"] 或 []"], "outfit_mode": "custom 或 everyday / private / glam", "nsfw": false, "reuse_photo_ref": "复用聊天已发原图填 photo_ref 或 latest，新拍图省略", "scene_tags": "新拍图写10-18个英文Danbooru标签", "note": "直达卡片附言（可选）" }
- "social_interaction": { "target_platform": "x / phub", "item_id": "转发卡片里的精确 item_id", "target_char_id": "被互动角色 id（可选）", "use_alt": false, "follow": true, "like": true, "comment": "实际留下的评论正文（只关注不留言可省略）" }
- "photo": { "caption": "简短中文配文", "cast": ["画面实际出镜女性：不出镜写 []；本人独照或POV写 [\"self\"]；只拍另一女性写 [\"该女性精确全名\"]；合照写 [\"self\", \"该女性精确全名\"]"], "outfit_mode": "custom（推荐）或 everyday / private / glam", "nsfw": false或true, "scene_tags": "10-16 comma-separated English Danbooru tags (varied occasion-appropriate outfit or undress state, scene, lighting, pose/action; mirror selfie include 'holding one smartphone in one hand')" }`;

  const msgs = [{ role: 'system', content: sys }];
  const recent = historyMessages.slice(-80);
  const recentAiPhotoIds = new Set(
    recent
      .filter(x => x.sender === 'ai' && x.image_scene_tags)
      .slice(-2)
      .map(x => x.id)
  );
  // Identify shared cards sent after the last AI reply so the character inspects them in full detail (including vision!) when the user speaks
  let lastAiIdx = -1;
  for (let idx = recent.length - 1; idx >= 0; idx--) {
    if (recent[idx].sender === 'ai') {
      lastAiIdx = idx;
      break;
    }
  }
  const recentSharedIds = new Set(
    recent
      .filter(x => x.platform_card && String(x.platform_card).includes('shared_post'))
      .slice(-4)
      .map(x => x.id)
  );
  const sharedVisionDataUrls = [];
  const loadLocalMediaAsDataUrl = relUrl => {
    try {
      const clean = String(relUrl || '').trim();
      if (!clean.startsWith('/media/')) return null;
      const fname = path.basename(clean.split('?')[0]);
      const fpath = path.join(DATA_DIR, 'media', fname);
      if (!fs.existsSync(fpath)) return null;
      const ext = path.extname(fname).toLowerCase();
      const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
      return `data:${mime};base64,${fs.readFileSync(fpath).toString('base64')}`;
    } catch {
      return null;
    }
  };
  const buildRichSharedCardDetail = (pc, attachVision) => {
    const p = String(pc.platform || '').toLowerCase();
    const itemId = String(pc.item_id || '').trim();
    if ((p === 'x' || p === 'x_alt') && itemId) {
      const post = db.prepare('SELECT * FROM x_posts WHERE id = ?').get(itemId);
      if (post) {
        const isSelf = post.character_id === char.id;
        const platLabel = post.is_alt ? 'X 私密小号' : 'X (Twitter)';
        const who = isSelf ? `你自己（${post.author_name} ${post.handle}）` : `另一位用户「${post.author_name}（${post.handle}）」`;
        if (attachVision && post.image_url && sharedVisionDataUrls.length < 2) {
          const du = loadLocalMediaAsDataUrl(post.image_url);
          if (du) sharedVisionDataUrls.push(du);
        }
        return [
          `[对方转发了 ${who} 在 ${platLabel} 发布的推文卡片 (item_id="${post.id}", target_char_id="${post.character_id || ''}")]`,
          `推文内容：「${post.content || ''}」`,
          post.topic ? `话题：#${post.topic}` : '',
          post.scene_tags ? `配图画面：${post.scene_tags}` : '',
        ].filter(Boolean).join('\n');
      }
    }
    if (p === 'onlyfans' && itemId) {
      const post = db.prepare('SELECT * FROM of_posts WHERE id = ?').get(itemId);
      if (post) {
        const author = post.character_id ? getCharacter(post.character_id) : null;
        const authorName = author?.name || pc.char_name || '创作者';
        const handle = author?.of_handle || pc.handle || '@onlyfans';
        const isSelf = post.character_id === char.id;
        const who = isSelf ? `你自己（${authorName} ${handle}）` : `另一位创作者「${authorName}（${handle}）」`;
        if (attachVision && (post.unlocked || !post.is_ppv) && post.image_url && sharedVisionDataUrls.length < 2) {
          const du = loadLocalMediaAsDataUrl(post.image_url);
          if (du) sharedVisionDataUrls.push(du);
        }
        return [
          `[对方转发了 ${who} 在 OnlyFans 发布的 18+ 私密动态卡片]`,
          `动态文案：「${post.caption || ''}」`,
          post.is_ppv ? `PPV状态：$${post.ppv_price_usd} 私密付费动态（${post.unlocked ? '已解锁原图' : '未解锁原图'}）` : '',
          post.scene_tags ? `写真画面：${post.scene_tags}` : '',
        ].filter(Boolean).join('\n');
      }
    }
    if (p === 'phub' && itemId) {
      const video = db.prepare('SELECT * FROM phub_videos WHERE id = ?').get(itemId);
      if (video) {
        const author = video.character_id ? getCharacter(video.character_id) : null;
        const authorName = author?.name || video.channel_name || '创作者';
        let coIds = [];
        let tags = [];
        try { coIds = JSON.parse(video.co_character_ids || '[]'); } catch {}
        try { tags = JSON.parse(video.tags || '[]'); } catch {}
        const isSelf = video.character_id === char.id;
        const isCoStar = !isSelf && coIds.includes(char.id);
        const who = isSelf
          ? `你自己频道（${video.channel_name}）`
          : isCoStar
            ? `你与「${authorName}」联动合拍`
            : `另一位女创作者「${authorName}（频道：${video.channel_name}）」`;
        if (attachVision && video.thumbnail_url && sharedVisionDataUrls.length < 2) {
          const du = loadLocalMediaAsDataUrl(video.thumbnail_url);
          if (du) sharedVisionDataUrls.push(du);
        }
        return [
          `[对方转发了 ${who} 在 PornHub 上传的 18+ 视频卡片 (item_id="${video.id}", target_char_id="${video.character_id || ''}")]`,
          `视频标题：《${video.title}》（时长 ${video.duration} · 分类 ${video.category}）`,
          video.description ? `视频简介：${video.description}` : '',
          tags.length ? `标签：${tags.join(' / ')}` : '',
          video.scene_tags ? `视频封面画面：${video.scene_tags}` : '',
        ].filter(Boolean).join('\n');
      }
    }
    if (p === 'pure' && itemId) {
      const beacon = db.prepare('SELECT * FROM pure_beacons WHERE id = ?').get(itemId);
      if (beacon) {
        const isSelf = beacon.character_id === char.id;
        let kinks = [];
        try { kinks = JSON.parse(beacon.kink_tags || '[]'); } catch {}
        if (attachVision && beacon.image_url && sharedVisionDataUrls.length < 2) {
          const du = loadLocalMediaAsDataUrl(beacon.image_url);
          if (du) sharedVisionDataUrls.push(du);
        }
        return [
          `[对方转发了${isSelf ? `你自己偷偷用匿名昵称「${beacon.alias}」` : `另一位东京女生「${beacon.alias}（${beacon.ward}）」`}在 18+ 匿名约炮软件 Pure 上发布的今夜闪约帖卡片]`,
          `闪约宣言：「${beacon.craving_text || ''}」`,
          `今晚时段：${beacon.available_window}｜场地：${beacon.venue_pref}`,
          kinks.length ? `XP偏好：${kinks.join(' / ')}｜底线：${beacon.hard_limits || ''}` : '',
          beacon.scene_tags ? `验身照画面：${beacon.scene_tags}` : '',
        ].filter(Boolean).join('\n');
      }
    }
    return `[转发分享了 ${pc.char_name || ''} 在 ${pc.platform} 发布的内容：「${pc.title || ''}」 ${String(pc.subtitle || '').slice(0, 100)}]`;
  };

  const wcNow = getWorldClock();
  let lastHistoryWorldMs = 0;
  for (let idx = 0; idx < recent.length; idx++) {
    const m = recent[idx];
    if (m.sender === 'system') continue;
    const role = m.sender === 'user' ? 'user' : 'assistant';
    if (Number(m.world_time_ms) > lastHistoryWorldMs) lastHistoryWorldMs = Number(m.world_time_ms);
    const tsPrefix = formatChatTimestampTag(m.world_time_ms, wcNow.world_ms);
    let cardNote = '';
    if (m.platform_card) {
      try {
        const pc = typeof m.platform_card === 'string' ? JSON.parse(m.platform_card) : m.platform_card;
        if (pc && pc.platform) {
          if (pc.card_kind === 'shared_post') {
            const isUnreplied = idx > lastAiIdx;
            cardNote = recentSharedIds.has(m.id)
              ? buildRichSharedCardDetail(pc, isUnreplied)
              : `[转发分享了 ${pc.char_name || ''} 在 ${pc.platform} 发布的内容：「${pc.title || ''}」 ${String(pc.subtitle || '').slice(0, 90)}]`;
          } else {
            cardNote = `[${pc.newly_joined ? '刚开通并发送了平台名片' : '发送了平台名片'}：${pc.title || pc.platform} ${pc.handle || ''}]`;
          }
        }
      } catch {}
    }
    const tagHint = recentAiPhotoIds.has(m.id) && m.image_scene_tags
      ? `（画面词：${String(m.image_scene_tags).slice(0, 160)}）`
      : '';
    const imgPart = m.image_url || m.image_scene_tags
      ? `[${role === 'user' ? '发送了一张照片' : '发来一张照片'} photo_ref="${m.id}"${m.image_caption ? '：' + m.image_caption : ''}${tagHint}]`
      : '';
    const text = [m.content || '', imgPart, cardNote].filter(Boolean).join('\n');
    if (text.trim()) msgs.push({ role, content: `${tsPrefix}${text}` });
  }

  const jumpGapStr =
    lastHistoryWorldMs > 0 && wcNow.world_ms - lastHistoryWorldMs >= 6 * 3600_000
      ? `距上一条消息已过去 ${formatRelativeWorldGap(lastHistoryWorldMs, wcNow.world_ms)}｜`
      : '';
  const curTurnHead = `[${jumpGapStr}当前 ${wcNow.short_label}]`;
  const combinedVisionUrls = [...imgList, ...sharedVisionDataUrls].slice(0, 4);
  // Current user turn (supports batched multi-bubble input + uploaded photos + shared post thumbnails!)
  if (combinedVisionUrls.length > 0) {
    const parts = [];
    if (userText && userText.trim()) {
      parts.push({ type: 'text', text: `${curTurnHead} ${userText.trim()}` });
    } else {
      parts.push({ type: 'text', text: `${curTurnHead} （对方在「${appLabel}」发来了照片，请认真看图并用角色口吻自然回应）` });
    }
    for (const u of combinedVisionUrls) {
      parts.push({ type: 'image_url', image_url: { url: u } });
    }
    msgs.push({ role: 'user', content: parts });
  } else {
    msgs.push({ role: 'user', content: `${curTurnHead} ${userText}` });
  }

  const { parsed, text: raw } = await callJsonLlmWithAutoContinue(msgs, {
    reasoningEffort: 'low',
    signal,
    maxContinues: 5,
    idleTimeoutMs: 55000,
    maxTotalMs: 180000,
    label: '私聊回复',
  });
  try {
    const hasExplicitMessages = Array.isArray(parsed.messages);
    const rawBubbles = hasExplicitMessages
      ? parsed.messages.map(x => String(x || '').trim()).filter(Boolean).slice(0, 6)
      : [String(parsed.reply || parsed.content || '').trim()].filter(Boolean);
    const bubbles = polishLineBubbles(rawBubbles, char);
    const rawSharePlat = parseChatChannel(parsed.platform_share?.platform);
    const rawShareValid = rawSharePlat && rawSharePlat !== ch;
    const readNoReply = bubbles.length === 0 && parsed.read_no_reply === true;
    return {
      messages: hasExplicitMessages ? bubbles : (bubbles.length ? bubbles : []),
      read_no_reply: readNoReply,
      mood: String(parsed.mood || char.mood || '轻松').slice(0, 12),
      state_delta: parsed.state_delta && typeof parsed.state_delta === 'object' ? parsed.state_delta : null,
      platform_share: rawShareValid
        ? {
            platform: rawSharePlat,
            note: String(parsed.platform_share.note || '').trim().slice(0, 80),
          }
        : null,
      platform_join:
        parsed.platform_join &&
        typeof parsed.platform_join === 'object' &&
        ['x', 'onlyfans', 'phub', 'dating', 'velvet', 'pure'].includes(String(parsed.platform_join.platform || '').trim().toLowerCase())
          ? {
              platform: String(parsed.platform_join.platform).trim().toLowerCase(),
              handle_or_channel: String(parsed.platform_join.handle_or_channel || '').trim().slice(0, 60),
              bio: String(parsed.platform_join.bio || '').trim().slice(0, 140),
              price_or_rate: Number(parsed.platform_join.price_or_rate) || 0,
            }
          : null,
      platform_post:
        parsed.platform_post &&
        typeof parsed.platform_post === 'object' &&
        ['x', 'x_alt', 'onlyfans', 'phub'].includes(String(parsed.platform_post.platform || '').trim().toLowerCase()) &&
        (String(parsed.platform_post.content || '').trim() || String(parsed.platform_post.title || '').trim())
          ? {
              platform: String(parsed.platform_post.platform).trim().toLowerCase(),
              title: String(parsed.platform_post.title || '').trim().slice(0, 80),
              content: String(parsed.platform_post.content || '').trim().slice(0, 400),
              topic: String(parsed.platform_post.topic || '').trim().slice(0, 24),
              has_photo: parsed.platform_post.has_photo !== false,
              is_ppv: Boolean(parsed.platform_post.is_ppv),
              ppv_price_usd: Math.max(0, Math.min(50, Number(parsed.platform_post.ppv_price_usd) || 18)),
              duration: String(parsed.platform_post.duration || '18:20').trim().slice(0, 10),
              tags: Array.isArray(parsed.platform_post.tags) ? parsed.platform_post.tags.map(String).slice(0, 6) : [],
              cast: normalizeCast(parsed.platform_post.cast),
              outfit_mode: ['everyday', 'private', 'glam', 'custom', 'scenery'].includes(parsed.platform_post.outfit_mode)
                ? parsed.platform_post.outfit_mode
                : 'custom',
              nsfw: Boolean(parsed.platform_post.nsfw),
              reuse_photo_ref: String(parsed.platform_post.reuse_photo_ref || '').trim().slice(0, 64),
              scene_tags: String(parsed.platform_post.scene_tags || '').trim(),
              note: String(parsed.platform_post.note || '').trim().slice(0, 80),
            }
          : null,
      social_interaction:
        parsed.social_interaction &&
        typeof parsed.social_interaction === 'object' &&
        ['x', 'x_alt', 'phub'].includes(String(parsed.social_interaction.target_platform || 'x').trim().toLowerCase())
          ? {
              target_platform: String(parsed.social_interaction.target_platform || 'x').trim().toLowerCase(),
              item_id: String(parsed.social_interaction.item_id || '').trim(),
              target_char_id: String(parsed.social_interaction.target_char_id || '').trim(),
              use_alt: Boolean(parsed.social_interaction.use_alt),
              follow: Boolean(parsed.social_interaction.follow),
              like: parsed.social_interaction.like !== false,
              comment: String(parsed.social_interaction.comment || '').trim().slice(0, 220),
            }
          : null,
      photo:
        parsed.photo && typeof parsed.photo === 'object' && parsed.photo.scene_tags
          ? {
              caption: String(parsed.photo.caption || '刚拍的照片').slice(0, 80),
              outfit_mode: ['everyday', 'private', 'glam', 'custom', 'scenery'].includes(parsed.photo.outfit_mode)
                ? parsed.photo.outfit_mode
                : 'everyday',
              nsfw: Boolean(parsed.photo.nsfw),
              scene_tags: String(parsed.photo.scene_tags).trim(),
              cast: normalizeCast(parsed.photo.cast),
            }
          : null,
    };
  } catch {
    const cleanRaw = String(raw || '').trim();
    return {
      messages: cleanRaw ? [cleanRaw.slice(0, 300)] : [],
      read_no_reply: false,
      mood: char.mood || '轻松',
      state_delta: null,
      platform_share: null,
      platform_join: null,
      platform_post: null,
      social_interaction: null,
      photo: null,
    };
  }
}


export async function generateXPostForCharacter(
  char,
  isAlt = false,
  recentBodies = [],
  query = '',
  creativeSeed = '',
  { isOlder = false, olderBodies = [], beforeWorldMs = 0 } = {}
) {
  const cleanQuery = String(query || '').trim();
  const sys =
    buildCharacterSystemPrompt(char, isAlt ? 'X 隐秘小号发推' : 'X (Twitter) 公开动态', {
      tier: 'pro',
      historicalArchive: isOlder,
    }) +
    `\n\n请以该角色口吻写一条${isOlder ? '她早些时候发布过的过往历史 X 旧推文' : '新鲜、发生在当下的 X 新推文'}（严禁与已发过的任何内容、场景、开头词或句式重复，拒绝千篇一律的“今晚东京的风…”模板！）。
${isAlt ? '注意：这是她的私人隐秘小号，语气更随意真实、发泄吐槽、半夜emo或私密撩人，不要像大号一样营业！' : '注意：这是她的公开主号，符合对外人设，长短句自然变化（可以是一句犀利吐槽，也可以是图文日常）。'}
${cleanQuery ? `【用户主动搜索关键词】「${cleanQuery}」——这条推文的主题、文案、话题标签和配图自然紧扣「${cleanQuery}」展开。` : '根据她当下的生活节奏、心情与记忆自由决定发什么内容，风格与长短句自然变化。'}
决定这条推文是否附带一张照片（约 65% 概率带照片；纯吐槽则不带）。如果带照片，按推文真实语境自由决定拍什么（纯景物/美食/自拍/双人合照皆可）；如涉及 Cosplay 或双人不同穿搭，遵循：
${COSPLAY_PROMPT_RULE}
只返回严格 JSON（不要 markdown 代码块）：
{
  "content": "推文正文（25~140字，像真人发推一样口语自然、风格多变）",
  "posted_at_iso": "YYYY-MM-DD HH:mm（与推文内容里的昼夜/场景感匹配的发布时间；最新动态不晚于当前世界时间，过往旧推文早于历史边界时间）",
  "topic": "2~6字话题标签",
  "has_photo": true或false,
  "cast": ["若has_photo为true：没人(景物/美食/物品)写 []；只有自己写 \"self\"；有男性写 \"self\", \"male: ...\""],
  "outfit_mode": "custom（推荐：在 scene_tags 自由搭配贴合当下场合的多变穿搭，避免每张图穿同一套衣服）或 everyday / private / glam（仅作未写服装时的回退）",
  "scene_tags": "若has_photo为true，用10-16个英文Danbooru词描述画面内容、贴合场景的具体穿搭（当outfit_mode为custom时）、姿势与光线；否则空字符串"
}`;
  const wc = getWorldClock();
  const usr = isOlder
    ? [
        '【模式：补写账号早些时候发布的过往历史旧推文（非今天新发！）】',
        recentBodies.length
          ? `【她近期刚发的最新动态（未来时间线对照：仅供排重，并让你直观对比出她“以前 vs 现在”的心境或生活轨迹变化；旧推文正文严禁剧透或提及这些后来才发生的事！）】：\n- ${recentBodies.slice(0, 6).join('\n- ')}`
          : '',
        olderBodies.length
          ? `【她更早期的其他旧推文（同属过去时间线，强制排重避免雷同）】：\n- ${olderBodies.filter(x => !recentBodies.includes(x)).slice(0, 6).join('\n- ')}`
          : '',
        beforeWorldMs > 0 ? `【历史时间边界】请将 posted_at_iso 设定在 ${formatWorldTime(beforeWorldMs).iso_local} 之前的某一天与合适时刻，并与推文内容的时段一致。` : '',
        '请不要绑定今天的具体日期或实时天气，贴合她早期还未经历近期新变化时的真实生活状态与性格底色，补写一条自然有时间纵深感的过往旧推文。',
      ]
        .filter(Boolean)
        .join('\n\n')
    : `当前世界时间：${wc.full_label}（ISO: ${wc.iso_local}）（${wc.weather}；天气作自然背景参考即可，不必每条都提）。【模式：发布当下最新动态】${
        recentBodies.length
          ? `\n最近已发过的内容（强制排重，严禁复用相同题材、道具、地点或句式）：\n- ${recentBodies.slice(0, 8).join('\n- ')}\n`
          : '\n'
      }请结合她当下的最新状态、心情变化与昼夜时间，发一条全新的即时动态。`;
  const raw = await callLlm([
    { role: 'system', content: sys },
    { role: 'user', content: usr },
  ]);
  const p = extractJsonFromLlm(raw);
  return {
    content: String(p.content || '').trim() || '刚路过一家超香的小店，忍不住停下来拍了一张。',
    topic: String(p.topic || (cleanQuery ? cleanQuery.slice(0, 12) : '东京日常')).slice(0, 16),
    has_photo: Boolean(p.has_photo),
    outfit_mode: ['everyday', 'private', 'glam', 'custom', 'scenery'].includes(p.outfit_mode) ? p.outfit_mode : 'everyday',
    scene_tags: p.has_photo ? String(p.scene_tags || '').trim() : '',
    cast: p.has_photo ? normalizeCast(p.cast) : null,
    posted_at_iso: String(p.posted_at_iso || '').trim(),
    world_time_ms: resolvePostWorldTimeMs(p.posted_at_iso, {
      nowWorldMs: wc.world_ms,
      beforeWorldMs: isOlder ? beforeWorldMs : 0,
      fallbackOffsetMin: isOlder ? randInt(1080, 4320) : randInt(2, 90),
    }),
  };
}

export async function generateXPeerReply(post, authorChar, commenterChar, commenterName, commenterHandle, commentText) {
  if (!authorChar || !commentText) return null;
  const wc = getWorldClock();
  const sys =
    buildCharacterSystemPrompt(authorChar, 'X (Twitter) 推文评论区回复同行/新关注网友') +
    `\n\n当前世界时间：${wc.full_label}。另一位东京女性用户「${commenterName}（${commenterHandle}，公开身份：${commenterChar?.occupation || ''}，简介：${commenterChar?.x_bio || commenterChar?.public_persona?.slice(0, 50) || ''}）」刚刚关注了你，并在你的推文下留言互动。
请完全以【${authorChar.name}】在公开 X 评论区的自然口吻回复她（15~65字），并决定是否顺手回关她（follow_back）。
只输出严格合法 JSON（不要 markdown）：
{"reply":"你在评论区回复她的内容","follow_back":true,"impression":"你对这位新网友的第一印象（12~35字）"}`;
  const usr = `你的原推文：「${post.content || ''}」\n${commenterName}（${commenterHandle}）刚在评论区给你留言：「${commentText}」`;
  try {
    const raw = await callLlm(
      [
        { role: 'system', content: sys + '\n' + sysTail },
        { role: 'user', content: usr },
      ],
      { temperature: 0.85, timeoutMs: 25000 }
    );
    const p = extractJsonFromLlm(raw);
    const reply = String(p?.reply || '').trim().slice(0, 200);
    if (!reply) return null;
    return {
      reply,
      follow_back: p?.follow_back !== false,
      impression: String(p?.impression || '').trim().slice(0, 60),
    };
  } catch (e) {
    console.warn('[x peer reply] failed:', e?.message || e);
    return null;
  }
}

export async function generateXCommentsForPost(post, authorChar, userCommentText = '') {
  const wc = getWorldClock();
  const sys = `你是东京社交媒体 X (Twitter) 的评论区生态模拟器。当前世界时间：${wc.full_label}（${wc.weather}）。请为以下推文生成 3~4 条真实、有梗、口语化的网友评论${
    authorChar ? `（其中最后一条可以是博主【${authorChar.name}】本人的回复，特别是如果用户刚留了言，博主可以结合她与用户真实的关系与跨平台记忆亲自回复用户——注意公开评论区会保留恰当的分寸，但眼神/暗语/熟悉度要与她和用户的真实关系一致）` : ''
  }。
只输出严格 JSON 数组（不要 markdown）：
[{"author_name":"昵称","handle":"@english_handle","is_author":false,"content":"评论内容","likes":23,"posted_at_iso":"YYYY-MM-DD HH:mm（在推文发布时间之后、当前世界时间之前的合理留言时间）"}]`;
  const authorMem = authorChar
    ? `\n【博主真实状态、关系与记忆参考】\n${authorChar.pro_profile?.relationship ? `既定关系：${authorChar.pro_profile.relationship}` : '既定关系：普通网友/读者'}\n${buildCharacterMemoryPromptBlock(authorChar, 'x').slice(0, 1400)}\n`
    : '';
  const postWorldMs = Number(post.world_time_ms) > 0 ? Number(post.world_time_ms) : wc.world_ms - 1800_000;
  const usr = `当前世界时间 ISO：${wc.iso_local}｜推文发布时间 ISO：${formatWorldTime(postWorldMs).iso_local}\n推文作者：${post.author_name} (${post.handle})\n推文内容：${post.content}\n${
    authorChar ? `博主性格与说话风格：${authorChar.public_persona}｜${authorChar.speech_style}\n${authorMem}` : ''
  }${userCommentText ? `用户刚刚在这条推文下留言说：「${userCommentText}」` : '请生成热闹真实的热评。'}`;
  const raw = await callLlm([
    { role: 'system', content: sys },
    { role: 'user', content: usr },
  ]);
  const arr = extractJsonFromLlm(raw);
  return (Array.isArray(arr) ? arr : []).slice(0, 4).map((c, idx) => ({
    author_name: c.is_author && authorChar ? post.author_name : String(c.author_name || '东京路人'),
    handle: c.is_author && authorChar ? post.handle : String(c.handle || '@tokyo_user'),
    character_id: c.is_author && authorChar ? authorChar.id : null,
    content: String(c.content || '').trim(),
    likes: Math.max(1, Number(c.likes) || Math.floor(Math.random() * 50) + 5),
    world_time_ms: resolvePostWorldTimeMs(c.posted_at_iso, {
      nowWorldMs: wc.world_ms,
      afterWorldMs: userCommentText ? wc.world_ms - 60_000 : postWorldMs,
      fallbackOffsetMin: userCommentText ? 0 : Math.max(1, 20 - idx * 5),
    }),
  })).filter(c => c.content);
}

export async function generateOfPostForCharacter(char, query = '', creativeSeed = '', { isOlder = false, beforeWorldMs = 0 } = {}) {
  const wc = getWorldClock();
  const cleanQuery = String(query || '').trim();
  const sys =
    buildCharacterSystemPrompt(char, 'OnlyFans 18+ 成人会员专属动态', {
      tier: 'pro',
      historicalArchive: isOlder,
    }) +
    `\n\n请以该角色口吻发布一条真实的 18+ OnlyFans 成人向会员写真/私密福利动态（大胆、露骨撩人、贴合她真实的身材特征和 NSFW 癖好，涵盖情趣内衣/黑丝高跟/半裸全裸自拍/玩具/浴室湿身/Cosplay/足控/私密特写等，不要写得像清汤寡水的日常；文案里的自称与信息披露尺度请根据她的实际情况、性格与身份自然把握。区分普通订阅会员可见帖（is_ppv=false，日常应占多数）与按条额外付费的 PPV 帖（is_ppv=true，仅在特别重磅套图或单独售卖内容时使用）；文案开头和结尾都保持真人发文般的自然多变——普通订阅帖可以直接晒图配几句当下心情、随口调侃、小吐槽或戛然而止留白，不必每条都在结尾硬塞“解锁 XX P 完整版/特写”的营销话术；只有 is_ppv=true 时才顺着她的口吻自然提一句解锁或私信，也不必机械报页数。注意对齐她当下的感情承诺与实际经历：若她已答应推掉男伴合拍或对用户专一，且记忆与聊天中并未真正与用户合拍过计划公开的双人作品，请自然以她独自一人自拍/三脚架拍摄的单人写真或独处福利来呈现，不要凭空编造未发生过的与男友或他人的双人实战画面）。
${cleanQuery ? `【用户主动搜索关键词】「${cleanQuery}」——这条写真动态的主题、服装、文案和英文 scene_tags 围绕「${cleanQuery}」展开。` : '按她自身的赛道审美、当下心情与真实处境自由决定本次拍摄主题与场景。'}
${COSPLAY_PROMPT_RULE}
只输出严格 JSON：
{
  "caption": "中文动态文案（30~130字，大胆撩人、口吻因人而异，开头和结尾都自然多变：普通订阅帖不必在结尾硬加“解锁 XX P 完整版”话术；仅 is_ppv 为 true 时才按她口吻自然带一句解锁提示）",
    "posted_at_iso": "YYYY-MM-DD HH:mm（与文案昼夜/语境一致的发布时间；最新模式不晚于当前世界时间，历史旧帖早于边界时间）",
  "is_ppv": "false（普通订阅会员直接可见，日常多数帖选此项）或 true（特别重磅内容才按条付费）",
  "ppv_price_usd": "仅 is_ppv 为 true 时填合理美元整数或小数（如 8~35，因内容而异不固定填18），否则填 0",
  "cast": ["单人或第一人称 POV 写 \"self\"（在 scene_tags 写 pov / pov hands / pov crotch，不要写 faceless male）；2女合拍写 \"self\", \"female: <distinctive English look: specific hair shade & cut, eye vibe, figure & outfit contrasting naturally with main creator>\"；纯物品平拍写 []"],
  "outfit_mode": "custom（强烈推荐：在 scene_tags 中写出不重样的具体情趣/Cos/泳装/浴巾/宽衣/全裸装束）或 private（仅作未写具体装束时的回退）",
  "scene_tags": "12-20 comma-separated English Danbooru NSFW tags for explicit/erotic boudoir pose, varied occasion-specific lingerie/costume or undressing/topless/nude details, expression, lighting"
}`;
  const newestOf = db
    .prepare('SELECT caption FROM of_posts WHERE character_id = ? ORDER BY created_at DESC LIMIT 6')
    .all(char.id)
    .map(r => r.caption);
  const oldestOf = isOlder
    ? db
        .prepare('SELECT caption FROM of_posts WHERE character_id = ? ORDER BY created_at ASC LIMIT 6')
        .all(char.id)
        .map(r => r.caption)
        .filter(x => !newestOf.includes(x))
    : [];
  const { parsed: p } = await callJsonLlmWithAutoContinue([
    { role: 'system', content: sys },
    {
      role: 'user',
      content: isOlder
        ? [
            '【模式：补全账号早些时候发布过的过往历史旧写真帖（非今天新拍！）】',
            beforeWorldMs > 0 ? `【历史时间边界】请将 posted_at_iso 设定在 ${formatWorldTime(beforeWorldMs).iso_local} 之前的合理日期与时刻。` : '',
            newestOf.length
              ? `【她近期刚发的最新写真文案（未来时间线对照：仅供排重并塑造“早期 vs 近期”的心境/尺度层次变化，旧帖正文严禁提前剧透近期才发生的事！）】：\n- ${newestOf.join('\n- ')}`
              : '',
            oldestOf.length ? `【已存更早期旧文案（强制排重）】：\n- ${oldestOf.join('\n- ')}` : '',
            '请贴合她早期一贯的 OnlyFans 创作定位补写一组以前发过的私密写真动态。',
          ]
            .filter(Boolean)
            .join('\n\n')
        : `当前世界时间是 ${wc.full_label}（ISO: ${wc.iso_local}）（${wc.weather}；天气仅作环境参考，按需自然决定是否提及）。【模式：发布当下最新写真动态】${
            newestOf.length ? `\n她最近发过的文案（强制排重，严禁复用已拍过的同款服装、姿势或文案套路，请忠于她真实人设换全新场景/角度）：\n- ${newestOf.join('\n- ')}` : ''
          }\n请贴合她当下的最新状态与时间发布一组全新高尺度 OnlyFans 成人专属写真。`,
    },
  ], { temperature: 0.9, maxContinues: 5, label: 'OnlyFans 帖子' });
  return {
    caption: String(p.caption || '今晚刚拍好的未打码私密福利，解锁直接看完整版~').trim(),
    is_ppv: Boolean(p.is_ppv),
    ppv_price_usd: p.is_ppv ? Math.max(5, Math.min(50, Number(p.ppv_price_usd) || 18)) : 0,
    outfit_mode: ['private', 'glam', 'custom'].includes(p.outfit_mode) ? p.outfit_mode : 'private',
    scene_tags: String(p.scene_tags || 'nsfw, erotic boudoir pose on bed, sheer lingerie slipping off, flushed cheeks, seductive parted lips, dim warm bedroom light').trim(),
    cast: normalizeCast(p.cast),
    posted_at_iso: String(p.posted_at_iso || '').trim(),
    world_time_ms: resolvePostWorldTimeMs(p.posted_at_iso, {
      nowWorldMs: wc.world_ms,
      beforeWorldMs: isOlder ? beforeWorldMs : 0,
      fallbackOffsetMin: isOlder ? randInt(1200, 4800) : randInt(5, 180),
    }),
  };
}

export async function planOfSetContinuationShots(char, post, renderedShots = [], customHint = '') {
  const cleanHint = String(customHint || '').trim();
  const shotsDesc = (renderedShots || [])
    .map((s, idx) => `第 ${idx + 1} 张（${s.angle_label || (idx === 0 ? '封面' : '续拍')}）：${String(s.scene_tags || '').slice(0, 260)}`)
    .join('\n');
  const firstShotTags = String(renderedShots?.[0]?.scene_tags || post.scene_tags || '').trim();
  const sys =
    buildCharacterSystemPrompt(char, 'OnlyFans 18+ 套图续拍分镜规划', { tier: 'pro' }) +
    `\n\n你正在为该角色的同一份 OnlyFans 套图规划接下来连续的 **3 张**续拍照片分镜（一次规划 3 张供用户逐张按需绘制，不要重复前几张已经拍过的构图）。
【一致性与变化原则】
1. 场景、光线与服装底盘保持连贯：沿用第 1 张照片的房间环境、光源色调、角色标志饰品妆容（style_marks）以及同一套主服装/内衣系列；允许随着张数推进出现自然的渐进变化（例如整理衣带 → 半褪/滑落 → 更近距离的特写互动），不要突然瞬移到完全不同的房间或毫无关系的另一套衣服。
2. 3 张之间及与已拍照片之间明显区分：轮换不同的机位、景别与姿势（如全身/半身/镜面自拍/俯拍/仰拍/背影回眸/局部特写/坐卧换姿），每张都有不同的手部动作与眼神方向。
3. scene_tags 使用 14~20 个英文 Danbooru NSFW 词，严禁重复角色发色/瞳色/罩杯基础外貌词，也不写 faceless male。
${cleanHint ? `4. 用户本次对下一张（第 1 个输出分镜）有明确偏好：「${cleanHint}」，请让输出的第 1 个分镜精准贴合这个要求，其余 2 个分镜顺着同一场拍摄自然延续。` : ''}

只输出严格 JSON（不要 markdown 代码块）：
{
  "shots": [
    {
      "angle_label": "4~8字中文机位/画面标签（如 半褪回眸 / 俯拍近景）",
      "outfit_mode": "custom",
      "scene_tags": "14-20 comma-separated English Danbooru NSFW tags"
    },
    {
      "angle_label": "4~8字中文标签",
      "outfit_mode": "custom",
      "scene_tags": "14-20 comma-separated English Danbooru NSFW tags"
    },
    {
      "angle_label": "4~8字中文标签",
      "outfit_mode": "custom",
      "scene_tags": "14-20 comma-separated English Danbooru NSFW tags"
    }
  ]
}`;

  const usr = [
    `套图文案：${String(post.caption || '').slice(0, 260)}`,
    firstShotTags ? `第 1 张基准画面词（场景/光线/主服装锚点）：${firstShotTags}` : '',
    shotsDesc ? `本套图目前已拍过的分镜（共 ${renderedShots.length} 张，请避开重复构图）：\n${shotsDesc}` : '',
    cleanHint ? `用户指定下一张想要的角度/动作：${cleanHint}` : '请顺着这场拍摄自然规划接下来 3 张连贯且构图各异的续拍分镜。',
  ]
    .filter(Boolean)
    .join('\n\n');

  const { parsed: parsedRaw } = await callJsonLlmWithAutoContinue(
    [
      { role: 'system', content: sys },
      { role: 'user', content: usr },
    ],
    {
      reasoningEffort: 'low',
      temperature: 0.85,
      idleTimeoutMs: 45000,
      maxTotalMs: 120000,
      maxContinues: 4,
      label: '套图分镜',
    }
  );
  const parsed = parsedRaw || {};
  const arr = Array.isArray(parsed.shots) ? parsed.shots : [];
  const cleaned = arr
    .map((s, idx) => ({
      angle_label: String(s?.angle_label || `续拍 #${renderedShots.length + idx + 1}`).trim().slice(0, 16),
      outfit_mode: ['private', 'glam', 'custom'].includes(String(s?.outfit_mode || '').toLowerCase())
        ? String(s.outfit_mode).toLowerCase()
        : 'custom',
      scene_tags: String(s?.scene_tags || '').trim(),
    }))
    .filter(s => s.scene_tags.length > 0)
    .slice(0, 3);

  if (!cleaned.length) {
    return [
      {
        angle_label: cleanHint ? cleanHint.slice(0, 12) : `续拍 #${renderedShots.length + 1}`,
        outfit_mode: post.outfit_mode || 'custom',
        scene_tags: `${firstShotTags || 'nsfw, erotic boudoir photo, soft warm light'}, different camera angle, looking back over shoulder, intimate close-up`,
      },
    ];
  }
  return cleaned;
}

export async function generatePhubVideoForCharacter(char) {
  const sys =
    buildCharacterSystemPrompt(char, 'PornHub 18+ 成人创作者频道上新', { tier: 'pro' }) +
    `\n\n这是真实的 18+ 成人视频网站 PornHub。请为该角色的认证成人频道策划一支最新上传的 4K 成人视频条目（涵盖 POV、自慰/玩具、乳交/足交/黑丝、酒店约拍、JOI、Cosplay、双人/多人合拍等，人数与题材顺应她当下的真实处境、承诺与兴致自然变化，不要写成普通生活 Vlog，也不要千篇一律套用「【4K...】」+身高罩杯报幕模板；标题与简介里的称呼和身份露出程度请根据她的实际情况、性格与身份自然决定。注意区分早期静态 creator_niche 与她当下的真实关系演进：若她在记忆或关系里已承诺推掉男伴合拍或对用户专一，自然不会再找其他男伴拍双人实战；同时除非记忆或聊天中确实发生过她与用户本人共同架机拍摄并约定上传频道的经历，否则不要凭空编造“和男友/恋人做爱”的双人视频，而是顺理成章地更新她独自一人完成的单人企划，如单人换装展示、三脚架自拍、对着镜头独处撒娇耳语或单人自慰特写，此时 cast 填 ["self"] 且画面中不出现男伴肢体或双人交合）。
${COSPLAY_PROMPT_RULE}
只输出严格 JSON：
{
  "title": "真实的 PornHub 成人向视频标题（18~44字，自然有冲击力，禁止机械套用【4K...】+身高罩杯模板）",
  "description": "真实的成人视频简介（45~100字，写出核心看点、拍摄场景、服装/玩法细节与高能时间点预告）",
  "posted_at_iso": "YYYY-MM-DD HH:mm（符合本片拍摄/上传语境的发布时间，不晚于当前世界时间）",
  "duration": "例如 22:45",
  "category": "从以下挑一个：POV / Solo / Cosplay / Lingerie / Hotel Tape / Japanese",
  "tags": ["Tag1", "Tag2", "Tag3", "Tag4", "Tag5"],
  "cast": ["单人Solo或1v1第一人称POV写 \"self\"（POV在 scene_tags 加 pov / pov hands / pov crotch, penis，不写 faceless male）；2女1男双飞FFM写 \"self\", \"female: <distinctive English look of 2nd girl: specific hair shade & cut, eye vibe, figure & attire contrasting naturally with main creator>\"；1女2男MMF写 \"self\", \"male: pov\", \"male: muscular male\""],
  "outfit_mode": "custom（强烈推荐：在 scene_tags 明确写出贴合本片主题的专属服装/制服/泳装或半裸/全裸状态）或 private（仅作未写具体装束时的回退）",
  "scene_tags": "12-20 comma-separated English Danbooru NSFW tags for 16:9 widescreen adult video thumbnail still (include specific outfit or topless/nude state when outfit_mode is custom)"
}`;
  const recentVids = db
    .prepare('SELECT title FROM phub_videos WHERE character_id = ? ORDER BY created_at DESC LIMIT 8')
    .all(char.id)
    .map(r => r.title);
  const raw = await callLlm([
    { role: 'system', content: sys },
    {
      role: 'user',
      content: `${
        recentVids.length ? `该频道已发过的旧视频标题（强制排重：严禁复用任何旧标题的服装、地点、玩法套路或标题句式，必须忠于她的人设策划一个完全不同的新主题）：\n- ${recentVids.join('\n- ')}\n` : ''
      }当前世界时间 ISO：${getWorldClock().iso_local}。请结合她的真实人设与身材特点，上传一支全新不重样的 18+ 企划视频。`,
    },
  ]);
  const p = extractJsonFromLlm(raw);
  return {
    title: String(p.title || `${char.phub_channel || 'Tokyo Midnight'} 深夜酒店未删减第一视角实录`).trim(),
    description: String(p.description || '东京实景 4K 60fps 全程无码近景收录。').trim(),
    duration: String(p.duration || '21:30').slice(0, 10),
    category: String(p.category || 'POV').slice(0, 24),
    tags: Array.isArray(p.tags) ? p.tags.map(String).slice(0, 6) : ['Tokyo', 'POV', '4K', 'NSFW'],
    outfit_mode: ['private', 'glam', 'custom'].includes(p.outfit_mode) ? p.outfit_mode : 'private',
    scene_tags: String(p.scene_tags || 'nsfw, cinematic widescreen 16:9 adult video still, reclining on hotel bed, sheer lingerie pulled aside, flushed heavy breathing gaze at camera, moody room lighting').trim(),
    cast: normalizeCast(p.cast),
    posted_at_iso: String(p.posted_at_iso || '').trim(),
    world_time_ms: resolvePostWorldTimeMs(p.posted_at_iso, {
      nowWorldMs: getWorldClock().world_ms,
      fallbackOffsetMin: randInt(15, 360),
    }),
  };
}

function inferPhubStubIntimateStats(rawStats, video) {
  const normalized = normalizeIntimateStats(rawStats || {});
  const castArr = Array.isArray(video?.cast) ? video.cast : [];
  const maleCount = castArr.filter(x => /^(?:male|boy)/i.test(String(x || '').trim())).length;
  const femaleCount = Math.max(1, castArr.filter(x => x === 'self' || /^(?:female|girl)/i.test(String(x || '').trim())).length);
  const txt = `${video?.title || ''} ${video?.description || ''} ${(video?.tags || []).join(' ')} ${video?.scene_tags || ''}`;
  const mentionsMale =
    maleCount > 0 ||
    /\b(1boy|2boys|hetero|paizuri|fellatio|deepthroat|blowjob|cowgirl|doggystyle|sex|penis|creampie|threesome|mmf|ffm|gangbang)\b/i.test(txt) ||
    /(?:后入|骑乘|抽插|内射|中出|深喉|口交|乳交|双飞|3p|4p|双男|轮流|夹击|实战|男优|男友)/i.test(txt);

  if (!mentionsMale) return normalized;

  const isOral = /口交|深喉|吹箫|吞精|blowjob|fellatio|deepthroat/i.test(txt);
  const isPaizuri = /乳交|夹胸|paizuri|titjob/i.test(txt);
  const isAnal = /肛交|后庭|anal/i.test(txt);
  const isMulti = maleCount >= 2 || femaleCount >= 2 || /3p|4p|双男|双飞|多人|轮流|夹击|threesome/i.test(txt);
  const minPartners = Math.max(1, maleCount + (femaleCount >= 2 ? 1 : 0), isMulti ? 2 : 1);
  const needsBackfill = normalized.is_virgin || normalized.partner_count < minPartners || normalized.sex_count === 0;
  if (!needsBackfill) return normalized;

  const baseSex = Math.max(normalized.sex_count, isMulti ? randInt(8, 28) : randInt(3, 16));
  return normalizeIntimateStats({
    ...normalized,
    is_virgin: false,
    partner_count: Math.max(normalized.partner_count, minPartners + randInt(0, isMulti ? 4 : 2)),
    sex_count: baseSex,
    oral_count: Math.max(normalized.oral_count, isOral ? Math.max(2, Math.round(baseSex * 0.7)) : randInt(1, Math.max(2, Math.round(baseSex * 0.5)))),
    paizuri_count: Math.max(normalized.paizuri_count, isPaizuri ? randInt(2, 10) : randInt(0, 4)),
    anal_count: Math.max(normalized.anal_count, isAnal ? randInt(1, 6) : 0),
    virginity_lost_note: normalized.virginity_lost_note || '早年感情或拍片经历中已告别初夜',
  });
}

export async function generatePhubBatch(existingCreators = [], count = 3, query = '', { forceExisting = false, isOlder = false, beforeWorldMs = 0 } = {}) {
  const wc = getWorldClock();
  const cleanQuery = String(query || '').trim();
  const allNames = listCharacters().map(c => c.name);
  const targetCount = Math.max(1, Math.min(5, Number(count) || 3));
  // If searching for a specific creator name or keyword, semantically select ONLY genuinely matching existing creators (never force unmatched creators OOC!)
  const matchedCreators = cleanQuery
    ? (await selectMatchingCharactersWithAi(existingCreators, cleanQuery)).sort(() => Math.random() - 0.5)
    : [];
  const shuffled = cleanQuery ? [...matchedCreators] : [...existingCreators].sort(() => Math.random() - 0.5);

  // Let each creator and slot develop organically from persona, life context, and platform variety.
  const wantsMulti = /(?:3p|4p|多人|双飞|2女|两女|姐妹|闺蜜|ffm|mmf|threesome|群p)/i.test(cleanQuery);
  const wantsExplicitFfm = /(?:双飞|2女|两女|姐妹|闺蜜|ffm)/i.test(cleanQuery);

  const slots = [];
  const batchExcludedFaceTags = new Set();
  const allDbChars = listCharacters();
  for (let i = 0; i < targetCount; i++) {
    // General refresh: mix ~1 existing creator + ~2 fresh creators; when searching, ONLY pick genuinely matching existing creators!
    const pickExisting = forceExisting
      ? existingCreators.length > 0
      : cleanQuery
        ? shuffled.length > 0 && !(targetCount >= 3 && i === targetCount - 1) && Math.random() < 0.7
        : shuffled.length > 0 && ((i === 0 && Math.random() < 0.85) || (i === 1 && Math.random() < 0.35));
    const multiDirective = wantsExplicitFfm
      ? '必须是 2女1男（双飞 / FFM：主创 + 另一位外貌截然不同的合拍女搭档 + 1位男主）'
      : wantsMulti
        ? (i === 0
            ? '必须做成 2女1男（双飞 / FFM：主创 + 另一位外貌不同的合拍女搭档 + 1男主）'
            : i === 1
              ? '做成 2女1男（双飞 / FFM）或 2女2男（4P）双姝合拍企划'
              : '可做成 1女2男（MMF）或 2女1男（FFM），与前两个槽位区分开')
        : '';

    if (pickExisting) {
      const c = forceExisting ? existingCreators[i % existingCreators.length] : shuffled.shift();
      const newestTitles = db
        .prepare('SELECT title FROM phub_videos WHERE character_id = ? ORDER BY created_at DESC LIMIT 6')
        .all(c.id)
        .map(r => r.title);
      const oldestTitles = isOlder
        ? db
            .prepare('SELECT title FROM phub_videos WHERE character_id = ? ORDER BY created_at ASC LIMIT 6')
            .all(c.id)
            .map(r => r.title)
            .filter(t => !newestTitles.includes(t))
        : [];
      const recentTitles = [...newestTitles, ...oldestTitles];
      const recentMemories = isOlder
        ? []
        : db
            .prepare(
              "SELECT summary FROM character_memories WHERE character_id = ? AND archived = 0 AND source NOT IN ('phub', 'onlyfans', 'x', 'offscreen') ORDER BY world_time_ms DESC, created_at DESC LIMIT 6"
            )
            .all(c.id)
            .map(r => r.summary);
      const recentLineChat = isOlder
        ? []
        : db
            .prepare('SELECT sender, content FROM line_messages WHERE character_id = ? AND content != \'\' ORDER BY created_at DESC LIMIT 6')
            .all(c.id)
            .reverse()
            .map(m => `${m.sender === 'user' ? '用户' : c.name}: ${String(m.content || '').slice(0, 90)}`);
      const proObj = c.pro_profile && typeof c.pro_profile === 'object' ? c.pro_profile : {};
      const hadInitialPreBond =
        Boolean(proObj.initial_line_unlocked) &&
        (Number(proObj.initial_intimate_stats?.user_sex_count) > 0 || /女友|女朋友|恋人|老婆|妻子|伴侣|情人|青梅竹马|妹妹|姐姐/.test(String(proObj.relationship || '')));
      slots.push({
        slot_index: i,
        mode: 'existing',
        character_id: c.id,
        name: c.name,
        channel: c.phub_channel || `${c.name} Official`,
        age: c.age,
        ward: c.tokyo_ward,
        body: `${c.height_cm}cm ${c.cup_size}杯 B${c.bust_cm}/W${c.waist_cm}/H${c.hip_cm}`,
        persona: c.public_persona,
        style_marks: c.style_marks || '',
        platform_persona: c.platform_persona || '',
        creator_niche: c.creator_niche || '',
        private_persona: c.private_persona || '',
        speech_style: c.speech_style || '',
        boundaries: c.boundaries || '',
        relationship: isOlder && !hadInitialPreBond ? '' : proObj.relationship || '',
        relationship_status: isOlder && !hadInitialPreBond ? '单身' : c.intimate_stats?.relationship_status || '单身',
        relationship_note: isOlder && !hadInitialPreBond ? '' : c.intimate_stats?.relationship_note || '',
        pro_self_narration: String(proObj.self_narration || '').slice(0, 340),
        pro_author_notes: String(proObj.author_notes || '').slice(0, 180),
        pro_voice_social: (proObj.voice_social || []).slice(0, 2),
        pro_life_anchors: (proObj.life_anchors || []).slice(0, 3).map(a => `${a.title || ''}:${a.detail || ''}`),
        nsfw: c.nsfw_preferences?.style || '',
        fetish: (c.nsfw_preferences?.fetish_tags || []).join('/'),
        recent_memories: recentMemories,
        ...(recentLineChat.length ? { recent_line_context: recentLineChat } : {}),
        avoid_recent_titles: recentTitles,
        ...(cleanQuery ? { search_focus: `围绕「${cleanQuery}」且与本批其他槽位主题/服装/镜头拉开区分` } : {}),
        ...(multiDirective ? { multi_directive: multiDirective } : {}),
      });
    } else {
      const nationality = pick(ROLL_POOLS.nationalities);
      const ward = pick(ROLL_POOLS.wards);
      const fcPick = pickFaceclaim({
        query: cleanQuery,
        existingCharacters: allDbChars,
        excludeTags: batchExcludedFaceTags,
      });
      if (fcPick) batchExcludedFaceTags.add(fcPick.entry.nai_char_tag);
      const bodyArch = pick(ROLL_POOLS.bodyArchetypes);
      const fbH = randInt(bodyArch.h[0], bodyArch.h[1]);
      const height_cm = fcPick ? fcPick.entry.height_cm : fbH;
      const weight_kg = fcPick ? fcPick.entry.weight_kg : Math.max(39, Math.min(64, fbH + bodyArch.wDelta + randInt(-2, 3)));
      const cup_size = fcPick ? fcPick.entry.cup_size : pick(bodyArch.cup);
      const age = fcPick ? fcPick.rolledAge : randInt(19, 31);
      const bust_cm = fcPick ? fcPick.entry.bust_cm : randInt(bodyArch.bw[0], bodyArch.bw[1]);
      const waist_cm = fcPick ? fcPick.entry.waist_cm : randInt(bodyArch.ww[0], bodyArch.ww[1]);
      const hip_cm = fcPick ? fcPick.entry.hip_cm : randInt(bodyArch.hw[0], bodyArch.hw[1]);
      const body_notes = fcPick ? fcPick.entry.body_notes : bodyArch.label;
      const hair_eyes_marks = fcPick ? fcPick.entry.hair_eyes_marks : '';
      slots.push({
        slot_index: i,
        mode: 'stranger',
        _fc: fcPick ? fcPick.entry : null,
        nationality,
        ward,
        age,
        height_cm,
        weight_kg,
        cup_size,
        bust_cm,
        waist_cm,
        hip_cm,
        body_notes,
        hair_eyes_marks,
        ...(cleanQuery ? { search_focus: `严格围绕用户搜索词「${cleanQuery}」${multiDirective ? `；${multiDirective}` : ''}` } : {}),
        ...(multiDirective && !cleanQuery ? { multi_directive: multiDirective } : {}),
      });
    }
  }

  const queryRule = cleanQuery
    ? `\n【用户主动搜索关键词】「${cleanQuery}」\n- 全部 ${slots.length} 支视频的标题、简介、标签、服装和英文 scene_tags 需围绕「${cleanQuery}」展开。\n- 对于 mode="stranger" 的新创作者，若搜索词暗示了特定发色/身材/国籍/职业/风格（如「金发」「黑丝」「女教师」「白丝」「女大」），请让新创作者的外貌与 nai_identity_tags 自然贴合该搜索词。\n- 若涉及 3P/4P/多人/双飞/2女：兼顾 2女1男（双飞 / FFM，cast 里写 "self" + "female: <造型气质与主创自然区分的第二位成年女性英文外貌词>" + "male: pov"）以及合理的 MMF / 4P 搭配。`
    : '\n【题材差异化与人物处境对齐】\n- 对于已有角色（mode="existing"）：结合她当下的真实感情处境（relationship / relationship_status / relationship_note）、recent_memories 与 recent_line_context 来构思企划，并避开 avoid_recent_titles 里已经拍过的服装、地点与桥段。注意现实逻辑：若她已对用户专一或承诺推掉男伴合拍，她自然不会再找其他男伴拍双人实战；同时「对用户专一」并不等于用户同意跟她拍情侣做爱片发公网——除非记忆或聊天里明确发生过她与用户本人共同架机合拍并约定上传频道的经历，否则不要凭空编造“与男友/恋人做爱”的双人视频，而是顺理成章地拍她独自一人完成的单人企划（如单人换装/旗袍睡裙展示、三脚架自拍、对着镜头独处撒娇耳语、JOI 或单人自慰特写，cast 填 ["self"]，画面中不出现男伴肢体或双人交合）。\n- 对于全新路人创作者（mode="stranger"）：请从各自不同的身份背景、生活切片与创作风格出发自由构思题材，让同批新角色在造型气质、场景氛围、拍摄视角与玩法上自然拉开区分度。';

  const peerCreatorsHint = existingCreators
    .slice(0, 14)
    .map(c => `${c.name}（频道：${c.phub_channel || c.name}，${c.cup_size}杯）`)
    .join('、');

  const timelineBanner = isOlder
    ? '【模式：翻看创作者频道早些时候上传的过往历史旧作（非近期新片！槽位中的 avoid_recent_titles 同时包含了她近期最新作品与早期旧作供你排重并拉开“早期状态 vs 近期变化”的层次感，但旧作标题简介严禁剧透近期剧情才刚发生的事件）】'
    : `当前世界时间：${wc.full_label}（${wc.weather}；天气仅作背景参考，不必刻意提及）。【模式：发布频道当下最新上传作品】`;
  const sys = `你是东京 18+ 成人视频网站 PornHub 的批量内容推荐生成器。${timelineBanner}${queryRule}
请一次为以下 ${slots.length} 个槽位各策划 1 支风格各异、真实高冲击力的 4K 成人视频条目（绝不要写成清汤寡水的日常 Vlog！涵盖 POV、Solo、Cosplay、Lingerie、Hotel Tape、Japanese 等真实成人企划，严禁与已有角色重名：${allNames.slice(0, 45).join('、')}）。
当前平台已活跃的其他 PornHub 女创作者（可按需安排联动合拍）：${peerCreatorsHint || '暂无'}

${CHARACTER_DESIGN_TASTE_NOTE}

【频道名与标题自然多样】
- 账号与频道命名：of_handle、phub_channel 以及标题简介里的称呼，请根据角色自身的实际情况、性格与现实身份自然取名（现实里多数人在私密/成人平台更习惯用网名、花名或频道名而非直接挂本名，具体怎么取由角色设定自然决定）。
- 标题与简介像真实 PornHub 上不同博主自己随手发的风格一样自然拉开差异：标题长短不一（既有 8~16 字的直白短标题、素人随口命名、日英混搭或系列感短句，也有带点情境钩子的标题）；简介按博主各自口吻自由发挥（可以是随性的一两句拍摄碎碎念，也可以交代具体看点与氛围），让不同视频读起来出自不同真人的手笔。
- 人数与玩法保持真实的平台自然生态：单人 Solo、1女1男 1v1、以及偶尔的双人/多人合拍（FFM/MMF 等）都可以按角色人设、关系与主题自然出现，既不硬凑扎堆多P，也不刻意禁绝。
- 多女合拍时的搭档分工：
  1) 联动站内已有女创作者："co_star_names" 填她中文名，cast 用她名字（需要单独指定服装/Cos时写 "名字: <英文服装与动作>"）；
  2) 两位新创作者合拍："co_stars" 填第二位轻量档案，系统自动建频道；
  3) 素人闺蜜/朋友客串："co_star_names" 和 "co_stars" 留空 []，cast 写 "female: <第二位素人英文外貌、服装与动作>"。
- 单人或 1v1 视频把 "co_star_names" 和 "co_stars" 保持空数组 []。

${COSPLAY_PROMPT_RULE}

- mode="existing" 的槽位：保持该创作者的 platform_persona（营业口吻）与 style_marks（出镜妆造饰品偏好）；creator_niche 为账号早期常规赛道底色，当她的 relationship、relationship_note、recent_memories 或 recent_line_context 中已经出现新的关系承诺（如推掉男伴合拍、转为单人更新）时，顺应她当下的真实承诺自然调整题材与人数！只返回 video 对象，stub 设 null。
- mode="stranger" 的槽位：请在 stub 中结合她的外貌与基础条件，为她塑造一份约 420~520 字充实度、鲜活自然的【社交/内容平台专属档案】（刻画她在公域平台与镜头前展现的身份定位、启用哪些平台及账号简介、出镜偏爱的妆造饰品标志 style_marks、平台营业形象与发文网感 platform_persona、以及核心创作赛道与尺度偏好底线 creator_niche），并在本片 scene_tags 与预设穿搭中自然融入她的 style_marks 首饰/唇妆/美甲元素，同时填写匹配其视频尺度的 intimate_stats。
只输出严格合法 JSON 数组（不要 markdown 代码块），长度严格为 ${slots.length}：
[
  {
    "slot_index": 0,
    "stub": null 或 {
      "name": "中文全名",
      "english_name": "English Name",
      "occupation": "具体鲜活的现代东京公开身份或主业",
      "apps_enabled": { "x": true或false, "onlyfans": true或false, "phub": true, "dating": true或false, "velvet": false },
      "x_handle": "@unique_handle或留空",
      "x_bio": "X主页简介（开启则填25~60字，否则留空）",
      "of_handle": "@of_unique（根据她的实际情况、性格与身份自然取名；未开启留空）",
      "of_bio": "OnlyFans主页简介（开启则填25~60字，否则留空）",
      "dating_bio": "Tinder第一人称个人简介（开启dating则填25~60字，否则留空）",
      "phub_channel": "PornHub频道名（根据她的实际情况、性格与身份自然取名，如网名/花名/频道名）",
      "style_marks": "妆造饰品与个人标志（65~95字：如唇妆、耳饰/项链、美甲、气味或镜头前穿搭习惯等，列举仅作示意，挑贴合她的自由发挥）",
      "platform_persona": "平台形象与发文网感口吻（170~230字：她在频道与社媒上呈现的营业状态、和观众互动的态度、标题与配文的说话节奏习惯，不提前锁死私下性格）",
      "creator_niche": "创作赛道与尺度偏好底线（170~230字：主打题材类型、镜头视角、偏爱的体位/玩法/丝袜或服装元素、搭档规则与明确不碰的底线，供后续多期视频保持一致）",
      "nai_outfit_everyday": "纯英文日常可穿戴衣物、鞋履与标志首饰词ONLY（融入 style_marks，严禁光线背景或重复发色身材词）",
      "nai_outfit_private": "纯英文贴合审美的私密/情趣可穿戴衣物与饰品词ONLY（严禁光线背景或重复外貌词）",
      "intimate_stats": {
        "is_virgin": false,
        "partner_count": 3,
        "sex_count": 12,
        "oral_count": 10,
        "paizuri_count": 4,
        "anal_count": 0,
        "virginity_lost_note": ""
      }
    },
    "co_star_names": [],
    "co_stars": [],
    "video": {
      "title": "贴合该博主个人网感的 PornHub 标题（长短自然变化，8~38字皆可）",
      "description": "符合该博主口吻的视频简介（25~95字，可随性一两句也可写具体看点与氛围）",
      "posted_at_iso": "YYYY-MM-DD HH:mm（符合本片语境且早于或等于当前世界时间的上传时间；若为过往旧片则早于历史边界时间，各槽位错开）",
      "duration": "按内容节奏自然分布（如短片 07:12~14:40、常规 15:20~31:50、长片 34:10~52:30，各条不同）",
      "category": "POV / Solo / Cosplay / Lingerie / Hotel Tape / Japanese 之一",
      "tags": ["Tag1","Tag2","Tag3","Tag4","Tag5"],
      "cast": ["单人或1v1第一人称POV填 [\"self\"]（在 scene_tags 加 pov / pov hands / pov crotch，不写 faceless male）；多女不同穿搭或Cos用冒号分别指定 [\"self: <专属装束动作>\", \"搭档名或female: <专属装束动作>\"]"],
      "outfit_mode": "custom（推荐：在 scene_tags 写本片专属衣着或裸露状态 + style_marks 首饰唇妆美甲）或 private",
      "scene_tags": "14-18 comma-separated English Danbooru NSFW tags for 16:9 widescreen adult video thumbnail (include specific attire/nudity + signature jewelry/lip/nail details from style_marks; DO NOT repeat hair/eye/cup tags)"
    }
  }
]`;

  const { parsed: arr } = await callJsonLlmWithAutoContinue(
    [
      { role: 'system', content: sys },
      { role: 'user', content: `当前世界时间 ISO：${wc.iso_local}${isOlder && beforeWorldMs > 0 ? `｜历史旧片时间边界（posted_at_iso 须早于此时间）：${formatWorldTime(beforeWorldMs).iso_local}` : ''}\n请按以下 ${slots.length} 个槽位一次生成：\n${JSON.stringify(slots.map(({ _fc, ...rest }) => rest), null, 2)}` },
    ],
    { temperature: 0.92, idleTimeoutMs: 75000, maxTotalMs: 240000, maxContinues: 6, label: 'PornHub 批量视频' }
  );
  const list = Array.isArray(arr) ? arr : [];

  return slots.map((slot, idx) => {
    const item = list.find(x => Number(x?.slot_index) === idx) || list[idx] || {};
    const v = item.video || item || {};
    const video = {
      title: String(v.title || `东京深夜酒店无码第一视角实录 #${idx + 1}`).trim(),
      description: String(v.description || '东京实景 4K 60fps 全程无码近景收录。').trim(),
      duration: String(v.duration || `${randInt(14, 34)}:${String(randInt(10, 58)).padStart(2, '0')}`).slice(0, 10),
      category: ['POV', 'Solo', 'Cosplay', 'Lingerie', 'Hotel Tape', 'Japanese'].includes(v.category) ? v.category : 'POV',
      tags: Array.isArray(v.tags) ? v.tags.map(String).slice(0, 6) : ['Tokyo', 'POV', '4K', 'NSFW'],
      outfit_mode: ['private', 'glam', 'custom'].includes(v.outfit_mode) ? v.outfit_mode : 'custom',
      scene_tags: String(v.scene_tags || 'nsfw, cinematic widescreen 16:9 adult video still, reclining on hotel bed, sheer lingerie pulled aside, flushed gaze at camera').trim(),
      cast: normalizeCast(v.cast),
      posted_at_iso: String(v.posted_at_iso || '').trim(),
      world_time_ms: resolvePostWorldTimeMs(v.posted_at_iso, {
        nowWorldMs: wc.world_ms,
        beforeWorldMs: isOlder ? beforeWorldMs - idx * 86_400_000 : 0,
        fallbackOffsetMin: isOlder ? (idx + 1) * 2160 : randInt(20, 720) + idx * 90,
      }),
    };

    const coStarNames = Array.isArray(item.co_star_names)
      ? item.co_star_names.map(x => String(x || '').trim()).filter(Boolean).slice(0, 3)
      : [];
    const coStarStubs = Array.isArray(item.co_stars)
      ? item.co_stars
          .filter(cs => cs && typeof cs === 'object' && String(cs.name || '').trim())
          .slice(0, 2)
          .map((cs, ci) => {
            const cAge = Math.max(19, Math.min(35, Number(cs.age) || randInt(20, 29)));
            const cHeight = Math.max(148, Math.min(178, Number(cs.height_cm) || randInt(155, 168)));
            const cWeight = Math.max(39, Math.min(65, Number(cs.weight_kg) || Math.max(41, cHeight - 114)));
            const cCup = String(cs.cup_size || pick(['C', 'D', 'E', 'F'])).trim().slice(0, 3);
            const cWard = String(cs.tokyo_ward || slot.ward || pick(ROLL_POOLS.wards)).trim();
            const cNat = String(cs.nationality || '日本').trim();
            return {
              name: String(cs.name).trim(),
              english_name: String(cs.english_name || '').trim(),
              age: cAge,
              nationality: cNat,
              tokyo_ward: cWard,
              occupation: String(cs.occupation || '东京成人视频创作者').trim(),
              secret_side: String(cs.secret_side || '').trim(),
              height_cm: cHeight,
              weight_kg: cWeight,
              cup_size: cCup,
              bust_cm: Number(cs.bust_cm) || randInt(82, 94),
              waist_cm: Number(cs.waist_cm) || randInt(54, 60),
              hip_cm: Number(cs.hip_cm) || randInt(84, 93),
              body_notes: String(cs.body_notes || `${cHeight}cm ${cCup}杯`).trim(),
              hair_eyes_marks: String(cs.hair_eyes_marks || '').trim(),
              public_persona: String(cs.public_persona || '').trim(),
              private_persona: '',
              personality_tags: [cWard, `${cCup}杯`, cNat],
              speech_style: String(cs.speech_style || '自然直爽的东京都市口吻').trim(),
              speech_samples: [],
              backstory: '',
              hobbies: [],
              daily_schedule: '',
              flaws_and_quirks: '',
              boundaries: '',
              nsfw_preferences: { style: '', dynamics: '', turn_ons: [], fetish_tags: [], pacing: '', limits: '' },
              intimate_stats: inferPhubStubIntimateStats(cs.intimate_stats, video),
              nai_identity_tags: String(cs.nai_identity_tags || 'young adult woman, detailed eyes').trim(),
              nai_outfit_everyday: String(cs.nai_outfit_everyday || 'stylish casual outfit').trim(),
              nai_outfit_private: String(cs.nai_outfit_private || 'sheer lace lingerie set').trim(),
              nai_outfit_glam: 'sleek evening dress, heels',
              nai_extra_uc: 'childish, loli',
              apps_enabled: { line: true, x: false, onlyfans: false, phub: true, dating: false, velvet: false },
              x_handle: '',
              x_display_name: '',
              x_bio: '',
              x_verified: false,
              x_followers: 0,
              of_handle: '',
              of_bio: '',
              of_price_usd: 0,
              phub_channel: String(cs.phub_channel || `${cs.english_name || cs.name} Room ${ci + 1}`).trim(),
              phub_subscribers: Math.floor(4500 + Math.random() * 68000),
              dating_bio: '',
              dating_distance_km: Number((0.9 + Math.random() * 5.0).toFixed(1)),
              dating_status: 'unseen',
              velvet_available: false,
              mood: '放松',
              line_unlocked: false,
              source: 'ambient',
            };
          })
      : [];

    if (slot.mode === 'existing') {
      return { mode: 'existing', character_id: slot.character_id, coStarNames, coStarStubs, video };
    }
    const s = item.stub || {};
    const sApps = s.apps_enabled && typeof s.apps_enabled === 'object' ? s.apps_enabled : {};
    const stubApps = {
      line: true,
      x: Boolean(sApps.x),
      onlyfans: Boolean(sApps.onlyfans),
      phub: true,
      dating: Boolean(sApps.dating),
      velvet: Boolean(sApps.velvet),
    };
    const slug = (String(s.english_name || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 16)) || `tokyo_${randInt(1000, 9999)}`;
    const platPersona = String(s.platform_persona || s.public_persona || '').trim();
    const cNiche = String(s.creator_niche || '').trim();
    return {
      mode: 'stranger',
      coStarNames,
      coStarStubs,
      stubCharacter: {
        name: String(s.name || `新东京女孩${idx + 1}`).trim(),
        english_name: String(s.english_name || '').trim(),
        age: slot.age,
        nationality: slot.nationality,
        tokyo_ward: slot.ward,
        occupation: String(s.occupation || '东京成人视频创作者').trim(),
        secret_side: '',
        height_cm: slot.height_cm,
        weight_kg: slot.weight_kg,
        cup_size: slot.cup_size,
        bust_cm: slot.bust_cm,
        waist_cm: slot.waist_cm,
        hip_cm: slot.hip_cm,
        body_notes: slot.body_notes,
        hair_eyes_marks: slot.hair_eyes_marks,
        style_marks: String(s.style_marks || '').trim(),
        platform_persona: platPersona,
        creator_niche: cNiche,
        public_persona: platPersona,
        private_persona: '',
        personality_tags: [slot.ward, `${slot.cup_size}杯`, slot.nationality],
        speech_style: platPersona.slice(0, 120) || '自然鲜活的东京都市网感口吻',
        speech_samples: [],
        backstory: '',
        hobbies: [],
        daily_schedule: '',
        flaws_and_quirks: '',
        boundaries: '',
        nsfw_preferences: { style: cNiche, dynamics: '', turn_ons: [], fetish_tags: video.tags || [], pacing: '', limits: '' },
        intimate_stats: inferPhubStubIntimateStats(s.intimate_stats, video),
        nai_identity_tags: slot._fc?.nai_char_tag ? '' : 'young adult woman',
        nai_faceclaim_tag: slot._fc?.nai_char_tag || '',
        nai_faceclaim_uc: slot._fc?.nai_strip_uc || '',
        nai_outfit_everyday: String(s.nai_outfit_everyday || 'stylish casual blouse, fitted skirt, ankle boots').trim(),
        nai_outfit_private: String(s.nai_outfit_private || 'sheer black lace lingerie set, sheer black thighhighs').trim(),
        nai_outfit_glam: 'sleek black satin cocktail dress, stiletto heels',
        nai_extra_uc: 'childish, loli',
        apps_enabled: stubApps,
        x_handle: stubApps.x ? String(s.x_handle || `@${slug}`).trim() : '',
        x_display_name: stubApps.x ? String(s.name || 'Tokyo').trim() : '',
        x_bio: stubApps.x ? String(s.x_bio || `${slot.ward} · ${s.occupation || 'Tokyo'}`).trim() : '',
        x_verified: stubApps.x && Math.random() < 0.35,
        x_followers: stubApps.x ? Math.floor(2500 + Math.random() * 68000) : 0,
        of_handle: stubApps.onlyfans ? String(s.of_handle || `@of_${slug}`).trim() : '',
        of_bio: stubApps.onlyfans ? String(s.of_bio || '东京私密写真与未删减花絮').trim() : '',
        of_price_usd: stubApps.onlyfans ? 16.99 : 0,
        phub_channel: String(s.phub_channel || `VelvetRoom_${slug.slice(0, 10)}`).trim(),
        phub_subscribers: Math.floor(8000 + Math.random() * 95000),
        dating_bio: stubApps.dating ? String(s.dating_bio || `${slot.ward} · ${s.occupation || ''}`).trim() : '',
        dating_distance_km: Number((0.9 + Math.random() * 5.0).toFixed(1)),
        dating_status: 'unseen',
        velvet_available: Boolean(stubApps.velvet),
        velvet_rate_jpy: stubApps.velvet ? 25000 : 0,
        velvet_tier: '',
        velvet_languages: stubApps.velvet ? ['日语'] : [],
        velvet_tags: [],
        mood: '好奇',
        line_unlocked: false,
        source: 'ambient',
      },
      video,
    };
  });
}

export async function generatePhubCommentsForVideo(video) {
  const wc = getWorldClock();
  const vidWorldMs = Number(video.world_time_ms) > 0 ? Number(video.world_time_ms) : wc.world_ms - 7200_000;
  const sys = `你是 18+ 成人视频站 PornHub 的评论区模拟器，生成 4 条真实接地气、带点老司机实话实说、时间点打卡（如「14:22 直接交待了」「这罩杯晃得谁顶得住」）或幽默玩梗的观众评论。
只输出严格 JSON 数组：
[{"author_name":"英文或中文网名","content":"评论","likes":42,"posted_at_iso":"YYYY-MM-DD HH:mm（在视频上传时间之后、当前世界时间之前的留言时间）"}]`;
  const raw = await callLlm([
    { role: 'system', content: sys },
    { role: 'user', content: `当前世界时间 ISO：${wc.iso_local}｜视频上传时间 ISO：${formatWorldTime(vidWorldMs).iso_local}\n频道：${video.channel_name}\n标题：${video.title}\n简介：${video.description}` },
  ]);
  const arr = extractJsonFromLlm(raw);
  return (Array.isArray(arr) ? arr : []).slice(0, 4).map((c, idx) => ({
    author_name: String(c.author_name || 'TokyoViewer'),
    content: String(c.content || '').trim(),
    likes: Math.max(1, Number(c.likes) || Math.floor(Math.random() * 120) + 10),
    world_time_ms: resolvePostWorldTimeMs(c.posted_at_iso, {
      nowWorldMs: wc.world_ms,
      afterWorldMs: vidWorldMs,
      fallbackOffsetMin: Math.max(2, 40 - idx * 8),
    }),
  })).filter(c => c.content);
}

export async function generateContextOpener(char, sourceLabel, extraInfo = '', channel = 'line') {
  const ch = normalizeChatChannel(channel);
  const chLabel = CHAT_CHANNEL_LABELS[ch] || 'LINE 私人聊天';
  const sceneNote =
    ch === 'line'
      ? `你们刚刚通过「${sourceLabel}」互加了私人 LINE。`
      : `你们刚刚在「${chLabel}」（来源：${sourceLabel}）建立了站内私信连接（尚未互加私人 LINE）。`;
  const sys =
    buildCharacterSystemPrompt(char, `${chLabel} 初次对话（${sourceLabel}）`, { channel: ch }) +
    `\n\n${sceneNote}请贴合她本人的身份、性格与当下平台情境，发 1~2 条简短自然的开场白（像真人手机打字一样短促自然，气泡句尾省去正式句号「。」）。只输出严格 JSON：{"messages":["开场白1","可选第2条"]}`;
  const raw = await callLlm(
    [
      { role: 'system', content: sys },
      { role: 'user', content: extraInfo || `刚在 ${chLabel}（${sourceLabel}）建立私聊，请发第一条消息打招呼。` },
    ],
    { reasoningEffort: 'low' }
  );
  try {
    const p = extractJsonFromLlm(raw);
    const arr = Array.isArray(p.messages) ? p.messages.map(String).filter(Boolean) : [raw];
    return polishLineBubbles(arr, char).slice(0, 3);
  } catch {
    return polishLineBubbles([raw.slice(0, 200)], char).slice(0, 2);
  }
}

// ═══ Anti-Flat Combinatorial Roll + AI Deep Character Generator ═══

const ROLL_POOLS = {
  nationalities: [
    '日本', '日本', '日本', '日本', '日本', '日本',
    '韩国', '中国', '日美混血', '日英混血', '日俄混血', '日法混血',
    '美国', '英国', '法国', '意大利', '俄罗斯/东欧', '乌克兰', '瑞典/北欧', '巴西/拉美',
  ],
  wards: [
    '涩谷', '新宿', '池袋', '吉祥寺', '下北泽', '高圆寺', '三轩茶屋', '中野',
    '中目黑', '惠比寿', '代官山', '表参道', '自由之丘', '银座', '港区·麻布十番', '六本木',
    '秋叶原', '早稻田·高田马场', '神乐坂', '清澄白河', '品川', '二子玉川', '上野·谷中', '白金台',
  ],
  occupations: [
    '私立大学商学部/经济学部在读生', '综合大学法学部/文学部在读生', '外语大学或国际教养学部在读生', '国立或私立大学院理工/人文硕士生',
    '药学部/看护学部在读生', '短期大学或专门学校保育/营养科学生', '在日交换留学生', '备考修士的语言学校学生',
    '丸之内商社一般职文员 OL', 'IT与互联网公司产品运营 / 前端工程师', '银行柜台与个人理财顾问', '企业人事招聘 / 行政总务专员',
    '广告代理店客户执行 AE', '出版社文字校对 / 图书编辑', '事务所法务助理 / 行政书士辅助', '不动产租赁顾问 / 酒店礼宾前台',
    '综合医院病栋护士 / 体检中心护士', '牙科诊所卫生士 / 眼科验光师', '连锁药妆店注册药剂师', '康复理疗师 / 营养管理师',
    '幼儿园老师 / 保育园老师', '升学补习班讲师 / 一对一家教', '料理教室讲师 / 语言培训老师', '健身房私教 / 普拉提与瑜伽教练',
    '街角烘焙坊面包师 / 甜品店店员', '精品咖啡馆咖啡师 / 清酒吧调酒师', '商场美妆专柜美容顾问 BA', '美甲美睫师 / 头皮SPA理疗师',
    '国际航线空乘 / 机场地勤', '宠物医院助理 / 花店店员', '小众地下偶像 / 电台播客主播', '独立插画与平面视觉自由接案者',
  ],
  velvetOccupations: [
    '离家出走借住闺蜜家或网咖、在歌舞伎町或池袋靠私接赚钱糊口的年轻女孩',
    '缺房租和生活费、课余偷偷在平台上个人接单补贴开销的大学或专门学校女生',
    '秋叶原或池袋概念店出身、擅长女仆制服换装与各种定制扮演的上门派遣女孩',
    '涩谷女装店导购 / 美甲美睫小妹（下班后接单攒钱消费）',
    '日常生活平淡缺钱、背着家里偷偷出来兼职赚私房钱的年轻主妇或一般职文员',
    '夜班便利店 / 居酒屋打工妹（休假在平台上随性接单赚快钱）',
    '人气平平的小众地下偶像 / 平面小模特（私下极密接单维持开销，怕被熟人认出）',
    '美容诊所前台 / 年轻护士（下班后按自己节奏接单减压兼赚外快）',
    '在东京半工半读攒学费的海外留学生 / 咖啡馆店员',
    '国际航线空乘 / 普拉提私教（休班日挑顺眼对象私密约见）',
    '独立设计师 / 时尚编辑 / 花艺沙龙主理人（享受金钱与感官双重愉悦的自由派）',
    '银座或六本木夜职出身、深谙待客之道与分寸感的专职伴游女性',
  ],
  contrasts: [
    '土生土长的东京本地人，说话爽快带点冷幽默，活得松弛通透',
    '护短又嘴硬的急性子，对在乎的人嘴上嫌弃手里已经把事办妥',
    '天生好奇心旺盛的享乐派，爱美食、爱旅游、爱新鲜体验，从不内耗',
    '安静有主见的慢热型，不爱凑热闹，但聊到自己热爱的领域眼神发光',
    '坦荡直球的行动派，喜欢什么就大方承认，最烦拐弯抹角',
    '略带点强迫症和胜负欲的专业控，平时靠谱，私下偶有可爱的迷糊瞬间',
    '温柔从容的倾听者，分寸感极佳，熟了以后爱用轻巧的玩笑逗人',
  ],
  bodyArchetypes: [
    { label: '玲珑纤巧高气场（150-155cm精致小骨架）', h: [150, 155], cup: ['A', 'B', 'C'], wDelta: -111, bw: [76, 83], ww: [52, 56], hw: [82, 87] },
    { label: '娇小丰满曲线（152-159cm小骨架+饱满胸腰比）', h: [152, 159], cup: ['E', 'F', 'G'], wDelta: -110, bw: [88, 95], ww: [53, 57], hw: [86, 92] },
    { label: '上瘦下丰梨形身材（清瘦锁骨细腰+饱满蜜桃臀肉感大腿）', h: [158, 165], cup: ['B', 'C'], wDelta: -114, bw: [79, 85], ww: [54, 57], hw: [89, 95] },
    { label: '纤柔凝脂匀停', h: [157, 164], cup: ['C', 'D'], wDelta: -115, bw: [83, 88], ww: [55, 58], hw: [85, 90] },
    { label: '精致匀称都市', h: [163, 169], cup: ['D', 'E'], wDelta: -116, bw: [86, 92], ww: [56, 60], hw: [88, 93] },
    { label: '高挑超模紧致（修长直腿+紧实马甲线）', h: [170, 176], cup: ['C', 'D', 'E', 'F'], wDelta: -118, bw: [85, 94], ww: [57, 61], hw: [90, 95] },
    { label: '极品丰满沙漏', h: [164, 172], cup: ['F', 'G', 'H'], wDelta: -113, bw: [93, 100], ww: [58, 62], hw: [92, 97] },
  ],
  nsfwArchetypes: [
    '慢热拉扯 + 极重语言挑逗与眼神张力，Switch 偏主导',
    '平时克制但卸下防备后极其投入的温柔依恋感，偏 Sub',
    '直球坦率、毫不扭捏的成年感官探索，喜欢换装/丝袜/镜前互动',
    '温柔细腻的贴身缠绵，注重体温接触、亲吻与长时间耳语',
    '嘴硬好胜挑衅反被拿下的甜辣张力，极度吃夸奖与占有欲',
  ],
  appPatterns: [
    { name: '社媒+滑卡都市生活派', apps: { line: true, x: true, onlyfans: false, phub: false, dating: true, velvet: false } },
    { name: '头部成人跨平台创作者', apps: { line: true, x: true, onlyfans: true, phub: true, dating: false, velvet: false } },
    { name: '私密 Velvet 接单派', apps: { line: true, x: false, onlyfans: false, phub: false, dating: false, velvet: true } },
    { name: 'OnlyFans + Velvet 双栖', apps: { line: true, x: true, onlyfans: true, phub: false, dating: false, velvet: true } },
    { name: '全能多栖网红 + 滑卡可遇', apps: { line: true, x: true, onlyfans: true, phub: true, dating: true, velvet: false } },
  ],
};

// Taste-driven holistic anime character visual design note (open, non-formulaic, zero gimmick checklists)
export const CHARACTER_DESIGN_TASTE_NOTE = `【架空多元东京世界观与立体人物塑造说明】
- 架空多族裔共生东京：本作背景为多族裔日常混居共生的架空现代东京，不同国籍或混血面孔的女性同样可能从小在东京本地长大、说一口地道日语，拥有与本地居民一样多元的成长背景与普通日常。
- 真实广阔的社会生态分布：角色自然分布在东京各行各业与各类学府（商社/金融/IT/行政白领、商科/文史法理医药等普通综合大学与院生、医护药剂、幼教家教、餐饮烘焙零售店员、空乘酒店、运动健身、生活服务或自由职业等），日常且接地气，不必扎堆于单一小众文艺行当。
- 皮相独立与脱离原作引力：给定的五官、发色、挑染或泪痣等外貌描写，纯粹是这位现代东京女性天生的生理长相底盘。除非用户在定制描述中明确点名就是在还原某位二次元原作角色本人，否则即便某组发色瞳色与面部特征让你联想到某个似曾相识的二次元形象，也请将她视作毫无关联的独立现代个体——不要顺着皮相联想去复刻那个原作角色的标志性配饰制服（如特定的项圈、耳骨夹、校服套路），更不要被原作角色的冷漠、慵懒或固有性格惯性牵着走；她的穿搭审美、说话温度与灵魂底色完全由她自己在东京的经历与本次设定自然长出。
- 内外性格自由生长：角色的外在表现与私下状态既可以拥有鲜明动人的反差感，也可以表里如一，或在不同关系阶段展现自然的多面性，顺应人物自身经历自由塑造。
- 核心灵魂贯通与多侧面展开：人物真正的核心设定与里层灵魂应当自然流淌在她的真实内心、私密表现与人生轨迹之中；同时在生活锚点、业余爱好、作息与小习惯等模块切入她不同维度的日常切片（如成长家庭、工作细节、私下趣味、可爱小弱点等，列举仅作示意可自由发挥），让她在核心魅力鲜明饱满的同时依然像个有血有肉的活人，而非机械复读同一句口号。
- 真实活人感的社交账号 ID 命名（x_handle / x_alt_handle / of_handle / phub_channel）：真实用户在社交与内容平台上起 ID 方式五花八门，不必千篇一律地把本名与地名、职业或常见气氛英文词用下划线机械拼在一起。有人会用和本名关系不大的随意网名、日语罗马音口癖、食物或小动物、简短缩写、生日或数字混写、无下划线连写或末尾多带下划线；也有人（尤其是偏公开营业或工作定位的账号）会用接近本名或品牌风格的 ID；小号与私密平台则往往更随性、更不直接挂本名。ID 的灵感可能和档案里明确写出的兴趣爱好有关，也可能完全无关——按她本人的性格、年龄与账号用途自然发挥即可。`;

export function buildRecentOccupationVarietyNote(allChars = []) {
  const recentOccs = (allChars || [])
    .filter(c => c && c.source !== 'preset' && c.cast_pack !== 'wuwa' && c.occupation)
    .slice(-14)
    .map(c => String(c.occupation).trim())
    .filter(Boolean);
  if (!recentOccs.length) return '';
  return `\n- 职业与专业自然错峰参考（除非用户主动指定，否则请自然错开近期已高频出现的同类专业/行当，让东京百业生态更丰富）：近期已有「${recentOccs.slice(-10).join('」「')}」。`;
}

const pick = arr => arr[Math.floor(Math.random() * arr.length)];
const randInt = (a, b) => Math.floor(Math.random() * (b - a + 1)) + a;

const inFlightFaceclaimKeys = new Set();



function buildUserLineRelationshipContext(allChars = [], customHint = '', excludeCharId = '') {
  const lineContacts = (allChars || []).filter(
    c => c && c.is_enabled !== false && Boolean(c.line_unlocked) && c.id !== excludeCharId
  );


  const contactLines = lineContacts.map(c => {
    const relSt = c.intimate_stats?.relationship_status || '单身';
    const relNote = String(c.pro_profile?.relationship || c.intimate_stats?.relationship_note || '').trim().slice(0, 70);
    return `- ${c.name}（${c.age}岁，${c.tokyo_ward || ''} · ${String(c.occupation || '').slice(0, 28)}）｜与男主当前状态：【${relSt}】${relNote ? `（${relNote}）` : ''}`;
  });

  const { name: userName, ward: userWard, bio: userBio } = getUserProfile();
  const identityPart = `男主（用户）真实个人档案：称呼「${userName}」${userWard ? `，常驻东京${userWard}` : ''}${userBio ? `，个人简介：${userBio}` : ''}（凡涉及与男主的既有关系、过往共同经历或称呼细节，必须严格对齐男主的真实年龄、身份与生活状态，不要凭空编造与其身份矛盾的经历；若新角色与男主素不相识，则保持自然反全知边界）。`;

  const rosterPart = contactLines.length
    ? `男主当前已加 LINE 联系人的关系现状（仅统计已解锁 LINE 的角色）：\n${contactLines.join('\n')}`
    : '男主当前暂无已确立特殊关系的 LINE 联系人。';

  return `\n【男主个人档案与既有 LINE 关系背景】
${identityPart}
${rosterPart}
- 请严格按照 user_core_concept 与 world_consensus 中该角色本人与男主的真实关系来填写 relationship_status 与 pro_profile.relationship：
  1. 只有当该角色本人被明确设定为男主的女友/妻子/未婚妻/正式恋人时，relationship_status 才填 "与你交往中"。
  2. 若该角色本人不是男主的正式恋人（例如女儿、妹妹、朋友、同事、邻居、炮友、地下关系等），即使设定中提到了男主的其他妻子/女友，也绝不可将该角色本人误填为 "与你交往中"，请按她本人的真实感情状态填写（"单身" / "有男友" / "已婚" / "暧昧中"）。
  3. 若 user_core_concept 未提及与男主的熟识关系，则默认与男主素不相识，注意保持反全知边界。\n`;
}

function shuffleArray(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export async function castFaceclaimWithAi({
  castingMode = 'fit',
  candidates = [],
  allUnused = [],
  faceclaimHint = '',
  customHint = '',
  nationality = '',
  ward = '',
  bodyType = '',
  cupSize = '',
  occupation = '',
  targetApp = '',
} = {}) {
  const isAppearanceRandom = castingMode === 'random';
  const shuffled = shuffleArray(candidates);
  const tagLines = shuffled.map(x => x.nai_char_tag).join('\n');
  const condParts = [];
  if (faceclaimHint) condParts.push(`用户指定皮相参考（仅用于选脸）：「${faceclaimHint}」`);
  if (customHint) condParts.push(`用户人设/灵感描述：「${customHint}」`);
  if (nationality) condParts.push(`国籍背景：${nationality}`);
  if (!isAppearanceRandom && ward) condParts.push(`常驻街区：${ward}`);
  if (!isAppearanceRandom && occupation) condParts.push(`职业方向：${occupation}`);
  if (bodyType) condParts.push(`身材类型要求：${bodyType}`);
  if (cupSize) condParts.push(`罩杯要求：${cupSize}`);
  if (!isAppearanceRandom && targetApp) condParts.push(`主打活跃平台：${targetApp}`);

  const animeSpecSchema = `null 或 {
    "nai_char_tag": "character_name (series_name)",
    "nai_strip_uc": "official costume, cosplay, weapon, ...",
    "age_range": [20, 24],
    "height_cm": 163,
    "weight_kg": 51,
    "cup_size": "D",
    "bust_cm": 87,
    "waist_cm": 58,
    "hip_cm": 88,
    "hair_eyes_marks": "细腻客观的发色发型、脸型、眼型瞳色与面部特征中文描写（60~110字，不提原作名字与奇幻服饰）",
    "body_notes": "细腻客观的骨架、肩颈腰臀腿比例与肤色质感中文描写（45~85字）"
  }`;

  const sys = isAppearanceRandom
    ? `你是现代东京角色工坊的【纯外貌身材皮相筛选器（无视性格气质随机模式）】。
用户当前选择了「只看外貌身材，性格气质随机盲盒模式」。下方候选池每行是一个二次元角色 tag（已按锁定的标准罩杯做过一轮基础初筛）。

【筛选与判断引导】
1. 请将用户给出的条件拆开审视：只关注其中关于「客观物理外貌与身材」（如发色、发型、刘海、眼型、瞳色、泪痣、眼镜、肤色、混血骨相、高矮胖瘦、身材曲线比例、自定义罩杯倾向，或明确点名要借用的二次元角色皮相）的信息；把其中关于「职业、性格、脾气、感情关系、XP癖好、精神状态、氛围气质」的内容完全搁置，不作为选脸依据。
2. 分三种情况返回：
   - 情况 A（输入里没有任何具体外貌或身材特征限制，例如只写了性格、职业或关系剧情）：直接返回 mode="unconstrained_random"，candidates 留空 []，交由系统在候选池中 100% 纯随机盲抽！
   - 情况 B（输入明确点名要某位具体二次元原作角色的皮相）：若下方候选池里有她则返回 mode="pool_pick" 且 candidates 只填她那 1 个原样 tag；若候选池里没有她则返回 mode="custom_anime" 并在 anime_spec 填好她的标准 Danbooru 角色标签、现代便服需剥离的原作服饰武器负向词与客观五官身材描写。
   - 情况 C（输入包含任何物理外貌或身材特征）：请完全不管候选角色在原作里是什么性格、身份或气质（哪怕原作是天然呆偶像、圣女、反派或冷面杀手都一视同仁），只看她本身的客观长相与身材是否符合这些外貌身材条件，从下方候选池中尽可能宽泛地挑出 10~16 个外貌身材达标的原样角色 tag 放入 candidates 数组，交由系统从中纯随机抽选！

只输出严格合法的 JSON（不要代码块）：
{
  "mode": "unconstrained_random 或 pool_pick 或 custom_anime",
  "candidates": ["外貌达标的候选池原样tag1", "tag2", "...最多16个"],
  "anime_spec": ${animeSpecSchema}
}`
    : `你是一位审美敏锐、熟稔二次元角色形象与气质神韵的现代东京都市选角导演。
当前为【性格·外貌·身材·气质贴合选角模式】。下方候选池每行是一个二次元角色 tag（已按锁定的标准罩杯做过一轮初筛）：在后续现代都市世界观里（除非用户明确点名在捏某个二次元原作角色本人），我们只借用她褪去原作制服、换上现代东京日常装后的五官骨相、发色瞳色、身材比例与眉眼神韵。

【选角思考引导】
1. 若用户的定制描述明确在捏某位具体的二次元原作角色（或点名借用某位二次元角色的皮相）：
   - 若下方候选池里正好有她（注意词序或中英文译名对应），返回 mode="pool_pick"，并在 candidates 数组里只填她那 1 个原样 tag（绝不要为了凑数量补其他无关角色）；
   - 若候选池里没有她，返回 mode="custom_anime"，在 anime_spec 中准确填写她的标准 Danbooru 角色标签（nai_char_tag，如 "name (series)"）、现代日常便服时需剥离的原作奇幻服饰/武器/盔甲负向词（nai_strip_uc），以及符合她成年现代都市体态的身高、体重、罩杯、三围和细腻客观的中文五官发色描写（hair_eyes_marks）与身材体态描写（body_notes）。
2. 若用户是在定制一位原创现代都市女性（mode="pool_pick"）：
   - 先穿透字面词汇去感受整个人物的真实灵魂重心与内外层次（例如当设定是「表面清冷疏离、实则私下百依百顺擅长各类扮演、亲密时极度风情热烈」，表面清冷只是初见的第一眼外壳，她内里的温柔可塑性与媚态张力同样需要这张脸撑得住）。
   - 在脑海中先将候选角色身上的原作职业头衔、制服符号与世界观背景统统脱掉，纯粹看她换上现代东京便服后的「五官骨相、发色瞳色、身材曲线与眼神可塑性」：不要因为描述里提到了某种扮演主题或服饰字眼（如女仆、护士、修女、学生、偶像等）就按字面标签去对号入座原作里恰好穿女仆装或干这一行的角色，也避免只盯住某一个表面形容词就挑中原作刻板印象太重、容易把人物框死在单一冰冷脸谱上的符号化角色。
   - 从下方候选池中挑出最多 5 位【褪去原作外壳后，骨相颜值、身材曲线与人物内外层次都自然契合、各有韵味且角色可塑性极佳】的人选。

只输出严格合法的 JSON（不要代码块）：
{
  "mode": "pool_pick 或 custom_anime",
  "candidates": ["候选池原样tag1", "...（点名特定角色时只填1个，不要凑数；宽泛筛选时填1~5个）"],
  "anime_spec": ${animeSpecSchema}
}`;

  const usr = `${condParts.join('\n') || '用户未填写额外限制'}\n\n候选角色 tag 池（共 ${shuffled.length} 人）：\n${tagLines}`;
  const primaryModel = getCastingModel();
  const fallbackModel = getProProfileModel();
  const temp = isAppearanceRandom ? 0.75 : 0.95;

  let raw;
  try {
    raw = await callLlm(
      [
        { role: 'system', content: sys },
        { role: 'user', content: usr },
      ],
      { model: primaryModel, temperature: temp, reasoningEffort: 'low', idleTimeoutMs: 65000, maxTotalMs: 120000 }
    );
  } catch (err) {
    if (primaryModel !== fallbackModel) {
      raw = await callLlm(
        [
          { role: 'system', content: sys },
          { role: 'user', content: usr },
        ],
        { model: fallbackModel, temperature: temp, reasoningEffort: 'low', idleTimeoutMs: 65000, maxTotalMs: 120000 }
      );
    } else {
      throw err;
    }
  }

  const parsed = extractJsonFromLlm(raw);
  if (parsed?.mode === 'unconstrained_random' && candidates.length > 0) {
    const chosen = candidates[Math.floor(Math.random() * candidates.length)];
    return rollAgeForFaceclaim(chosen);
  }
  if (parsed?.mode === 'custom_anime' && parsed.anime_spec?.nai_char_tag) {
    const spec = parsed.anime_spec;
    const rawTag = String(spec.nai_char_tag || '').trim();
    const existingPoolEntry =
      allUnused.find(x => canonicalizeFaceclaimKey(x.nai_char_tag) === canonicalizeFaceclaimKey(rawTag)) ||
      findFaceclaimByTag(rawTag);
    if (existingPoolEntry) {
      return rollAgeForFaceclaim(existingPoolEntry);
    }
    const clampNum = (v, lo, hi, fb) => {
      const n = Math.round(Number(v));
      return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : fb;
    };
    const cupLetter = String(spec.cup_size || spec.cup || 'D')
      .trim()
      .toUpperCase()
      .replace(/[^A-H]/g, '')
      .slice(0, 1) || 'D';
    const heightCm = clampNum(spec.height_cm, 146, 182, 162);
    const weightKg = clampNum(spec.weight_kg, 38, 72, Math.max(42, heightCm - 112));
    const minA = clampNum(spec.age_range?.[0], 19, 34, 20);
    const maxA = clampNum(spec.age_range?.[1], minA, 36, minA + 4);
    const synthEntry = {
      id: 'fc_custom_anime',
      nai_char_tag: rawTag,
      nai_strip_uc: String(spec.nai_strip_uc || 'official costume, cosplay, weapon, armor').trim(),
      age_range: [minA, maxA],
      height_cm: heightCm,
      weight_kg: weightKg,
      cup_size: cupLetter,
      bust_cm: clampNum(spec.bust_cm, 72, 112, 86),
      waist_cm: clampNum(spec.waist_cm, 51, 72, 58),
      hip_cm: clampNum(spec.hip_cm, 78, 108, 88),
      hair_eyes_marks: String(spec.hair_eyes_marks || spec.appearance || '').trim(),
      body_notes: String(spec.body_notes || `${heightCm}cm ${cupLetter}杯匀称体态`).trim(),
    };
    if (synthEntry.hair_eyes_marks) {
      return rollAgeForFaceclaim(synthEntry);
    }
  }

  const rawCands = Array.isArray(parsed?.candidates) ? parsed.candidates : [];
  const resolved = [];
  const seenKeys = new Set();
  for (const item of rawCands) {
    const tagStr = typeof item === 'string' ? item : item?.tag;
    const key = canonicalizeFaceclaimKey(tagStr);
    if (!key || seenKeys.has(key)) continue;
    const found =
      candidates.find(x => canonicalizeFaceclaimKey(x.nai_char_tag) === key) ||
      allUnused.find(x => canonicalizeFaceclaimKey(x.nai_char_tag) === key);
    if (found) {
      seenKeys.add(key);
      resolved.push(found);
    }
  }
  if (resolved.length === 1) {
    return rollAgeForFaceclaim(resolved[0]);
  }
  if (resolved.length > 1) {
    const sliceLimit = isAppearanceRandom ? 16 : 5;
    const topSlice = resolved.slice(0, sliceLimit);
    const chosen = topSlice[Math.floor(Math.random() * topSlice.length)];
    return rollAgeForFaceclaim(chosen);
  }
  return null;
}

export async function rollAndGenerateCharacter(options = {}, { onProgress = null } = {}) {
  const allDbChars = listCharacters();
  const existingNames = allDbChars.map(c => c.name);
  const faceclaimHint = String(options.faceclaim_hint || '').trim();
  const customHint = String(options.custom_hint || '').trim();
  const worldConsensus = String(options.world_consensus || '').trim();
  const rawCastingMode = String(options.casting_mode || '').trim().toLowerCase();
  const castingMode = rawCastingMode === 'random' || rawCastingMode === 'appearance_only' ? 'random' : 'fit';

  const classifyField = raw => {
    const s = String(raw || '').trim();
    if (!s || s === '留空' || s === 'auto') return { mode: 'blank', value: '' };
    if (s === '随机' || s === 'random') return { mode: 'random', value: '' };
    return { mode: 'locked', value: s };
  };

  const natSpec = classifyField(options.nationality);
  const wardSpec = classifyField(options.tokyo_ward);
  const bodySpec = classifyField(options.body_type);
  const cupSpec = classifyField(options.cup_size);

  const nationality = natSpec.mode === 'random' ? pick(ROLL_POOLS.nationalities) : natSpec.value;
  const ward = wardSpec.mode === 'random' ? pick(ROLL_POOLS.wards) : wardSpec.value;

  const isStandardCupLetter =
    cupSpec.mode === 'locked' && /^([A-H])(?:\s*杯|\s*CUP)?$/i.test(cupSpec.value);
  const hasCustomCupText = cupSpec.mode === 'locked' && !isStandardCupLetter;

  const hasAnyAiInput =
    Boolean(faceclaimHint) ||
    Boolean(customHint) ||
    Boolean(options.occupation) ||
    Boolean(options.target_app) ||
    natSpec.mode === 'locked' ||
    wardSpec.mode === 'locked' ||
    bodySpec.mode === 'locked' ||
    hasCustomCupText;

  const reservedFakeChars = [...inFlightFaceclaimKeys].map(k => ({ nai_faceclaim_tag: k }));
  const occupiedChars = [...allDbChars, ...reservedFakeChars];
  let inferredCupHint = '';
  if (cupSpec.mode !== 'locked' && customHint) {
    if (/(?:巨乳|爆乳|大胸|胸[部围]?很?大|胸也很大|丰满|波霸|大波|大奶)/.test(customHint)) {
      inferredCupHint = 'E+';
    } else if (/(?:贫乳|平胸|小胸|微乳|飞机场)/.test(customHint)) {
      inferredCupHint = 'AB';
    }
  }
  const { allUnused, candidates } = filterFaceclaimByCupOnly({
    cupSize: cupSpec.mode === 'locked' ? cupSpec.value : inferredCupHint,
    existingCharacters: occupiedChars,
  });

  let fcPick = null;
  if (faceclaimHint) {
    const hintKey = canonicalizeFaceclaimKey(faceclaimHint);
    const directMatch =
      (hintKey && allUnused.find(x => canonicalizeFaceclaimKey(x.nai_char_tag) === hintKey)) ||
      findFaceclaimByTag(faceclaimHint);
    if (directMatch) {
      fcPick = rollAgeForFaceclaim(directMatch);
    }
  }
  if (!fcPick && hasAnyAiInput && (faceclaimHint ? allUnused.length > 0 : candidates.length > 0)) {
    if (typeof onProgress === 'function') {
      try {
        onProgress(
          castingMode === 'random'
            ? '正在由 Argon 按外貌身材筛选候选并随机抽签…'
            : '正在由 Argon 选角导演匹配契合神韵与外貌皮相…'
        );
      } catch {}
    }
    const baseCastArgs = {
      castingMode,
      candidates: faceclaimHint ? allUnused : candidates,
      allUnused,
      faceclaimHint,
      nationality: natSpec.mode === 'locked' ? natSpec.value : '',
      ward: wardSpec.mode === 'locked' ? wardSpec.value : '',
      bodyType: bodySpec.mode === 'locked' ? bodySpec.value : '',
      cupSize: cupSpec.mode === 'locked' ? cupSpec.value : '',
      occupation: String(options.occupation || '').trim(),
      targetApp: String(options.target_app || '').trim(),
    };
    try {
      fcPick = await castFaceclaimWithAi({ ...baseCastArgs, customHint });
    } catch (err) {
      console.warn('[roll casting] AI casting failed:', err?.message || err);
    }
    if (!fcPick && faceclaimHint && customHint) {
      try {
        fcPick = await castFaceclaimWithAi({ ...baseCastArgs, customHint: '' });
      } catch (err2) {
        console.warn('[roll casting] pure faceclaimHint fallback failed:', err2?.message || err2);
      }
    }
  }

  if (!fcPick) {
    if (candidates.length > 0) {
      const chosen = candidates[Math.floor(Math.random() * candidates.length)];
      fcPick = rollAgeForFaceclaim(chosen);
    } else {
      fcPick = pickFaceclaim({
        cupSize: cupSpec.mode === 'locked' ? cupSpec.value : '',
        existingCharacters: occupiedChars,
      });
    }
  }

  const reservedKey = fcPick?.entry?.nai_char_tag ? canonicalizeFaceclaimKey(fcPick.entry.nai_char_tag) : '';
  if (reservedKey) inFlightFaceclaimKeys.add(reservedKey);
  try {
  if (typeof onProgress === 'function') {
    try {
      onProgress('正在由 Pro 模型构思立体人设与深度背景…');
    } catch {}
  }

  const hasCustomBodyArch = bodySpec.mode === 'locked'
    ? ROLL_POOLS.bodyArchetypes.find(b => b.label.includes(bodySpec.value))
    : null;
  const bodyArch = bodySpec.mode === 'random'
    ? pick(ROLL_POOLS.bodyArchetypes)
    : hasCustomBodyArch || pick(ROLL_POOLS.bodyArchetypes);

  const lockedHeight = fcPick ? fcPick.entry.height_cm : randInt(bodyArch.h[0], bodyArch.h[1]);
  const lockedWeight = fcPick ? fcPick.entry.weight_kg : Math.max(39, Math.min(64, lockedHeight + bodyArch.wDelta + randInt(-2, 3)));
  const lockedCup = fcPick ? fcPick.entry.cup_size : (cupSpec.mode === 'locked' ? cupSpec.value : pick(bodyArch.cup));
  const lockedBust = fcPick ? fcPick.entry.bust_cm : randInt(bodyArch.bw[0], bodyArch.bw[1]);
  const lockedWaist = fcPick ? fcPick.entry.waist_cm : randInt(bodyArch.ww[0], bodyArch.ww[1]);
  const lockedHip = fcPick ? fcPick.entry.hip_cm : randInt(bodyArch.hw[0], bodyArch.hw[1]);
  const lockedBodyNotes = fcPick ? fcPick.entry.body_notes : bodyArch.label;
  const lockedHairEyes = fcPick ? fcPick.entry.hair_eyes_marks : '';

  const anyRandomChip = [natSpec, wardSpec, bodySpec, cupSpec].some(s => s.mode === 'random');
  const rollHiddenSeeds = !customHint && anyRandomChip;

  const explicitAge = options.age ? Math.max(19, Math.min(36, Number(options.age))) : null;
  const lockedAge = explicitAge ?? (!customHint && fcPick ? fcPick.rolledAge : (!customHint ? randInt(20, 30) : null));
  const ageSchemaPrompt = lockedAge
    ? String(lockedAge)
    : fcPick
      ? `${fcPick.ageRange[0]}~${fcPick.ageRange[1]}之间的整数（在她的视觉骨相年龄段内，挑最贴合 user_core_concept 设定的具体岁数）`
      : '20~32之间的整数（贴合设定）';

  const isVelvetTarget = options.target_app === 'velvet' || Boolean(options.apps_enabled?.velvet);
  const occupation = options.occupation
    ? String(options.occupation).trim()
    : isVelvetTarget && !customHint
      ? pick(ROLL_POOLS.velvetOccupations)
      : rollHiddenSeeds
        ? pick(ROLL_POOLS.occupations)
        : '';
  const contrast = rollHiddenSeeds && Math.random() < 0.35 ? pick(ROLL_POOLS.contrasts) : '';
  const nsfwArch = rollHiddenSeeds ? pick(ROLL_POOLS.nsfwArchetypes) : '';

  let appsEnabled = null;
  let appsMode = String(options.apps_mode || '').trim().toLowerCase();
  if (options.apps_enabled && typeof options.apps_enabled === 'object') {
    appsMode = 'manual';
    appsEnabled = {
      line: Boolean(options.apps_enabled.line),
      x: Boolean(options.apps_enabled.x),
      onlyfans: Boolean(options.apps_enabled.onlyfans),
      phub: Boolean(options.apps_enabled.phub),
      dating: Boolean(options.apps_enabled.dating),
      velvet: Boolean(options.apps_enabled.velvet),
    };
  } else if (options.target_app && ['x', 'onlyfans', 'phub', 'dating', 'velvet'].includes(options.target_app)) {
    appsMode = 'manual';
    appsEnabled = {
      line: false,
      x: options.target_app === 'x' || Math.random() > 0.45,
      onlyfans: options.target_app === 'onlyfans' || (options.target_app === 'phub' && Math.random() > 0.3),
      phub: options.target_app === 'phub',
      dating: options.target_app === 'dating',
      velvet: options.target_app === 'velvet',
    };
  } else if (appsMode === 'random') {
    appsEnabled = { ...pick(ROLL_POOLS.appPatterns).apps };
  } else {
    appsMode = 'auto';
    appsEnabled = null;
  }

  const seedBrief = {
    ...(customHint ? { user_core_concept: customHint } : {}),
    age: lockedAge ?? (fcPick ? `${fcPick.ageRange[0]}~${fcPick.ageRange[1]}岁（按设定挑选）` : '自由决定（>= 20 岁）'),
    nationality: nationality || '自由决定',
    tokyo_ward: ward || '自由决定',
    occupation: occupation || '自由决定',
    personality_spark: contrast || '自由决定',
    nsfw_seed: nsfwArch || '自由决定',
    apps_enabled:
      appsEnabled ||
      '自由决定（结合身份与 user_core_concept 如实输出 true/false；若设定涉及 Velvet/OnlyFans/PornHub/约会软件等请自然开启对应平台，普通日常角色则不必硬塞成人平台）',
    appearance: {
      height_cm: lockedHeight,
      weight_kg: lockedWeight,
      cup_size: lockedCup,
      bust_cm: lockedBust,
      waist_cm: lockedWaist,
      hip_cm: lockedHip,
      body_notes: lockedBodyNotes,
      hair_eyes_marks: lockedHairEyes,
    },
  };

  const appsSchemaHint = appsEnabled
    ? JSON.stringify({ ...appsEnabled, line: true })
    : '{"line": true, "x": true或false, "onlyfans": true或false, "phub": true或false, "dating": true或false, "velvet": true或false}';
  const isPlatformAllowed = key => (appsEnabled ? Boolean(appsEnabled[key]) : true);

  const userConceptGuidance = customHint
    ? `
- 吃透 user_core_concept 的主次灵魂重心：当用户描述存在「表面如何，实际上如何」这类内外层次时，请敏锐体察用户的真实创作意图——表层特质往往只是她在日常无关外人面前的浅淡保护色或初见印象（主要落在 public_persona 与对外生疏场景的 voice_social），而「实际上……」所指向的真实面貌、私下身份手腕与亲密状态下的本性，才是驱动整个人物最核心、最鲜活的灵魂重心。
- 让里层灵魂在私密模块与语态切换中自然流动：人面对自己内心时不会跟自己端着对外架子，请在 private_persona、pro_profile.self_narration（内心独白）、voice_inner、backstory 与 author_notes 中坦诚展现她卸下外壳后的真实心境、职业与生活体悟以及真实的欲望温度，避免把表层保护色套满整张档案；同时在 speech_style 与 speech_samples 中自然呈现她随情境与关系远近产生的语态温度流转，并在 intimate_stats 与 nsfw_preferences 中如实兑现设定里的经历规模与具体偏好。`
    : '';

  const sys = `你是细腻鲜活的二次元都市群像人设作家与 NovelAI V5 穿搭提示词专家。
根据给定的用户核心设定与外貌身材底盘，在「国际化现代东京都市」中创作一位极度立体、有呼吸感、绝不脸谱化的虚构成年女性角色（绝不与现有角色重名：${existingNames.join('、')}）。

【创作说明】
- 结合给定的条件与外貌底盘，为她创作契合自身现代身份审美的「妆造饰品与个人标志（style_marks）」、性格人生与日常穿搭；编写预设穿搭（nai_outfit_everyday / nai_outfit_private / nai_outfit_glam）及开场动态配图（scene_tags）时，自然把 style_marks 中的耳饰、项链、唇妆质感、美甲等细节转化成英文 Danbooru 词融入其中。${userConceptGuidance}

${CHARACTER_DESIGN_TASTE_NOTE}${buildRecentOccupationVarietyNote(allDbChars)}
${worldConsensus ? `\n【本世界统一共识（当前正在并行生成同一世界的多个角色，请严格遵守以下共同背景、时间线、称呼与人物关系网，确保与同批其他角色事实完全一致、绝不冲突）】\n${worldConsensus}\n` : ''}${buildUserLineRelationshipContext(allDbChars, customHint)}
请只输出一个严格合法 JSON 对象（不要 markdown 代码块），结构如下：
{
  "name": "中文全名（或译名）",
  "english_name": "Romanized/English Name",
  "apps_enabled": ${appsSchemaHint},
  "age": ${ageSchemaPrompt},
  "nationality": "${nationality || '最贴合设定的国籍'}",
  "tokyo_ward": "${ward || '东京最贴合设定的常驻街区'}",
  "occupation": "具体鲜活的职业身份",
  "secret_side": "可选：私下侧面、反差细节或不为人知的小秘密（0~60字；若无特殊秘密可留空字符串）",
  "style_marks": "妆造饰品与个人标志（60~95字：如唇妆、耳饰/项链、美甲、气味或穿衣小习惯等，列举仅作示意，挑贴合她的自由发挥）",
  "platform_persona": "社交与内容平台上的公域形象与发文网感（80~150字）",
  "creator_niche": "若启用了X/OnlyFans/PornHub/Velvet，写清主打内容或服务特色与尺度底线；未启用可简写日常分享偏好（60~130字）",
  "public_persona": "对外展现的气质与第一印象（40~80字）",
  "private_persona": "熟络、进入私密状态与独处时的真实模样（40~80字）",
  "personality_tags": ["标签1", "标签2", "标签3", "标签4"],
  "speech_style": "具体说话风格、语速、口癖、外语混用习惯，以及不同情境（日常对外 / 进入扮演或熟络时 / 亲密床笫间）的语态温度切换",
  "speech_samples": ["不同状态下的代表性原话1", "原话2", "原话3"],
  "backstory": "深度完整的人生履历与过往经历（800~1200字，扎实写出成长环境、关键经历、职业与当下真实生活）",
  "hobbies": ["爱好1", "爱好2", "爱好3"],
  "daily_schedule": "一天在东京的真实作息节奏",
  "flaws_and_quirks": "真实可爱的小缺点与下意识习惯",
  "boundaries": "明确的雷点与社交底线",
  "pro_profile": {
    "relationship": "若 user_core_concept 指定了既定关系则明确写出，否则留空字符串",
    "self_narration": "320~480字内心 OS 独白：卸下对外保护色，用自然的脑内 OS 视角顺着当下的生活片段与真实念头流淌（默认少用或省略刻意的「我/我觉得」主语堆砌，像真人在心底暗忖一样自然）",
    "voice_social": ["面对外人或网友时的原话范例1", "范例2"],
    "voice_inner": ["进入真实私密状态或只对信任之人展露的原话1", "范例2"],
    "voice_others": ["同事/熟客/邻居/粉丝在背后议论她的原话1", "原话2"],
    "author_notes": "角色核心灵魂重心、内外层次切换分寸与防OOC提示（90~160字）",
    "life_anchors": [
      {"title": "生活锚点1", "detail": "展现她某一侧面的具体物件、习惯或画面（3条锚点请切入不同侧面，不重复同一特点）"},
      {"title": "生活锚点2", "detail": "另一不同维度的具体生活细节"},
      {"title": "生活锚点3", "detail": "第三种不同维度的具体生活细节"}
    ]
  },
  "nsfw_preferences": {
    "style": "直白具体的 18+ 性爱与亲密核心风格（写清实际喜欢的体位、感官刺激、语言风格）",
    "dynamics": "具体的主被动倾向（Dom/Sub/Switch）及真实反应",
    "turn_ons": ["敏感部位/高潮开关1", "具体玩法2", "场景或衣着癖好3", "语言或声音刺激4"],
    "fetish_tags": ["具体XP标签1", "标签2", "标签3", "标签4"],
    "pacing": "具体的前戏、节奏、高潮反应与事后习惯",
    "limits": "真实明确的底线与拒绝项"
  },
  "intimate_stats": {
    "is_virgin": true或false,
    "partner_count": 0或符合角色真实经历的总人数,
    "user_sex_count": 0或与用户已发生过的做爱次数（陌生人填0；现女友/长期伴侣按相处时长填正整数）,
    "user_oral_count": 0或正整数,
    "user_paizuri_count": 0或正整数,
    "user_anal_count": 0或正整数,
    "other_sex_count": 0或与他人做爱次数,
    "other_oral_count": 0或与他人次数,
    "other_paizuri_count": 0或与他人次数,
    "other_anal_count": 0或与他人次数,
    "relationship_status": "单身 / 有男友 / 暧昧中 / 已婚 / 与你交往中 之一",
    "relationship_note": "简写一句感情现状，纯单身留空",
    "virginity_lost_note": "可选一句简短初夜背景说明，未发生或无需说明留空"
  },
  "nai_outfit_everyday": "纯英文日常可穿戴服装、鞋履与标志首饰唇妆Danbooru词ONLY（自然融入 style_marks，严禁光线背景、手提包/手机道具或重复外貌身材词）",
  "nai_outfit_private": "纯英文私密居家/内衣/睡衣可穿戴服饰Danbooru词ONLY（严禁光线背景或重复外貌词）",
  "nai_outfit_glam": "纯英文晚宴/约会盛装、高跟鞋与标志首饰唇妆Danbooru词ONLY（融入 style_marks，严禁光线背景或道具）",
  "x_handle": "${isPlatformAllowed('x') ? '@unique_handle（若apps_enabled.x为false则留空）' : ''}",
  "x_display_name": "${isPlatformAllowed('x') ? 'X昵称（未启用留空）' : ''}",
  "x_bio": "${isPlatformAllowed('x') ? 'X个人简介（未启用留空）' : ''}",
  "x_verified": false,
  "x_alt_handle": "${isPlatformAllowed('x') ? '可选小号handle或空' : ''}",
  "x_alt_display_name": "",
  "x_alt_bio": "",
  "of_handle": "${isPlatformAllowed('onlyfans') ? '@of_handle（根据实际情况、性格与身份自然取名；未启用留空）' : ''}",
  "of_bio": "${isPlatformAllowed('onlyfans') ? 'OnlyFans简介（未启用留空）' : ''}",
  "of_price_usd": ${isPlatformAllowed('onlyfans') ? '若启用请顺着她的账号定位自由填写合理美元月费（未启用填0）' : 0},
  "phub_channel": "${isPlatformAllowed('phub') ? 'PornHub频道名（根据实际情况、性格与身份自然取名；未启用留空）' : ''}",
  "dating_bio": "${isPlatformAllowed('dating') ? '约会软件个人简介（未启用留空）' : ''}",
  "dating_prompts": ${isPlatformAllowed('dating') ? '[{"q":"问题1","a":"回答1"}]（未启用填[]）' : '[]'},
  "velvet_rate_jpy": ${isPlatformAllowed('velvet') ? '若启用请顺着她真实的身份处境、接单性质与自我定位自由填写真实日元基础单价（正整数，无论是缺钱私接/街头快餐、制服扮演派遣还是高岭名媛伴游，均按她自己的处境连续自然定价，不设固定区间；未启用填0）' : 0},
  "velvet_tier": "${isPlatformAllowed('velvet') ? '若启用可用2~6字自由写她的接单定位或状态（如 个人私接 / 制服定制 / 上门派遣 / 兼职补贴 / 深夜伴游 等，顺着人设自由写，不套金卡黑卡等级；未启用留空）' : ''}",
  "velvet_languages": ${isPlatformAllowed('velvet') ? '["日语"]（按她实际掌握的语言填写，未启用填[]）' : '[]'},
  "velvet_tags": ${isPlatformAllowed('velvet') ? '["贴合她实际服务内容、可接玩法或特色的标签1", "标签2", "标签3"]（未启用填[]）' : '[]'},
  "initial_mood": "2~4字初始心情",
  "initial_line_unlocked": true或false,
  "initial_x_post": ${isPlatformAllowed('x') ? '{"content":"一条开场X推文","posted_at_iso":"YYYY-MM-DD HH:mm（不晚于当前世界时间的合理发推时刻）","topic":"话题","has_photo":true,"cast":["self"],"outfit_mode":"custom","scene_tags":"12-16 English Danbooru scene tags (include outfit + signature jewelry/lip/nail details from style_marks)"}（若apps_enabled.x为false则填null）' : 'null'},
  "initial_of_post": ${isPlatformAllowed('onlyfans') ? '{"caption":"一条OnlyFans写真文案","posted_at_iso":"YYYY-MM-DD HH:mm（不晚于当前世界时间的合理发布时刻）","is_ppv":false,"ppv_price_usd":0,"cast":["self"],"outfit_mode":"custom","scene_tags":"12-16 English Danbooru boudoir scene tags (include lingerie/nudity + signature styling from style_marks)"}（若apps_enabled.onlyfans为false则填null）' : 'null'},
  "initial_phub_video": ${isPlatformAllowed('phub') ? '{"title":"一条PornHub标题","posted_at_iso":"YYYY-MM-DD HH:mm（不晚于当前世界时间的合理上传时刻）","description":"简介","duration":"16:30","category":"POV","tags":["Tokyo","4K"],"cast":["self"],"outfit_mode":"custom","scene_tags":"12-16 English Danbooru 16:9 scene tags (include attire/nudity + signature styling from style_marks)"}（若apps_enabled.phub为false则填null）' : 'null'}
}`;

  const { parsed: gen } = await callJsonLlmWithAutoContinue(
    [
      { role: 'system', content: sys },
      { role: 'user', content: `当前世界时间：${getWorldClock().full_label}（ISO: ${getWorldClock().iso_local}）。请根据以下条件展开成完整立体角色：\n${JSON.stringify(seedBrief, null, 2)}` },
    ],
    {
      model: getProProfileModel(),
      fallbackModel: getCastingModel(),
      temperature: 0.92,
      idleTimeoutMs: 75000,
      maxTotalMs: 300000,
      maxContinues: 10,
      label: '角色人设',
      onProgress,
    }
  );
  const clamp100 = (v, fb) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : fb;
  };
  const aiApps = gen.apps_enabled && typeof gen.apps_enabled === 'object' ? gen.apps_enabled : {};
  const finalAppsEnabled = appsEnabled
    ? { ...appsEnabled, line: true }
    : {
        line: true,
        x: Boolean(aiApps.x),
        onlyfans: Boolean(aiApps.onlyfans),
        phub: Boolean(aiApps.phub),
        dating: Boolean(aiApps.dating),
        velvet: Boolean(aiApps.velvet),
      };
  const initLineUnlocked =
    appsMode === 'manual' && options.apps_enabled && typeof options.apps_enabled.line === 'boolean'
      ? Boolean(options.apps_enabled.line)
      : typeof gen.initial_line_unlocked === 'boolean'
        ? gen.initial_line_unlocked
        : Boolean(options.unlock_line);
  const normalizedIntimate = normalizeIntimateStats(gen.intimate_stats || {}, { pro_profile: gen.pro_profile });
  const proProfile = {
    ...(gen.pro_profile && typeof gen.pro_profile === 'object' ? gen.pro_profile : {}),
    initial_line_unlocked: initLineUnlocked,
    initial_intimate_stats: normalizedIntimate,
  };
  const finalAge = lockedAge ?? Math.max(19, Math.min(36, Number(gen.age) || (fcPick ? fcPick.rolledAge : 23)));

  return {
    character: {
      ...gen,
      pro_profile: proProfile,
      intimate_stats: normalizedIntimate,
      last_sim_world_ms: getWorldClock().world_ms,
      age: finalAge,
      nationality: String(gen.nationality || nationality || '日本').trim(),
      tokyo_ward: String(gen.tokyo_ward || ward || '涩谷').trim(),
      height_cm: lockedHeight,
      weight_kg: lockedWeight,
      cup_size: lockedCup,
      bust_cm: lockedBust,
      waist_cm: lockedWaist,
      hip_cm: lockedHip,
      body_notes: lockedBodyNotes,
      hair_eyes_marks: lockedHairEyes,
      style_marks: String(gen.style_marks || '').trim(),
      platform_persona: String(gen.platform_persona || gen.public_persona || '').trim(),
      creator_niche: String(gen.creator_niche || '').trim(),
      nai_identity_tags: String(options.nai_identity_tags || (fcPick ? '' : 'young adult woman')).trim(),
      nai_faceclaim_tag: fcPick ? fcPick.entry.nai_char_tag : '',
      nai_faceclaim_uc: fcPick ? fcPick.entry.nai_strip_uc : '',
      nai_extra_uc: 'childish, loli',
      apps_enabled: finalAppsEnabled,
      velvet_available: Boolean(finalAppsEnabled.velvet),
      dating_distance_km: Number((0.8 + Math.random() * 5.2).toFixed(1)),
      dating_status: 'unseen',
      x_followers: finalAppsEnabled.x ? Math.floor(2000 + Math.random() * 85000) : 0,
      phub_subscribers: finalAppsEnabled.phub ? Math.floor(8000 + Math.random() * 65000) : 0,
      mood: String(gen.initial_mood || '好奇').slice(0, 12),
      line_unlocked: initLineUnlocked,
      source: 'rolled',
    },
    initial_x_post: finalAppsEnabled.x ? gen.initial_x_post || null : null,
    initial_of_post: finalAppsEnabled.onlyfans ? gen.initial_of_post || null : null,
    initial_phub_video: finalAppsEnabled.phub ? gen.initial_phub_video || null : null,
  };
  } finally {
    if (reservedKey) inFlightFaceclaimKeys.delete(reservedKey);
  }
}

// ═══ Dynamic Ambient Stranger Generator (Faceclaim + 450-500 word Platform-Only Profile + First Post) ═══

export async function generateAmbientPostAndStub(platform = 'x', query = '', creativeSeed = '') {
  const cleanQuery = String(query || '').trim();
  const allDbChars = listCharacters();
  const existingNames = allDbChars.map(c => c.name);
  const nationality = pick(ROLL_POOLS.nationalities);
  const ward = pick(ROLL_POOLS.wards);
  const fcPick = pickFaceclaim({ query: cleanQuery, existingCharacters: allDbChars });
  const bodyArch = pick(ROLL_POOLS.bodyArchetypes);
  const fbH = randInt(bodyArch.h[0], bodyArch.h[1]);
  const age = fcPick ? fcPick.rolledAge : randInt(19, 31);
  const height_cm = fcPick ? fcPick.entry.height_cm : fbH;
  const weight_kg = fcPick ? fcPick.entry.weight_kg : Math.max(39, Math.min(64, fbH + bodyArch.wDelta + randInt(-2, 3)));
  const cup_size = fcPick ? fcPick.entry.cup_size : pick(bodyArch.cup);
  const bust_cm = fcPick ? fcPick.entry.bust_cm : randInt(bodyArch.bw[0], bodyArch.bw[1]);
  const waist_cm = fcPick ? fcPick.entry.waist_cm : randInt(bodyArch.ww[0], bodyArch.ww[1]);
  const hip_cm = fcPick ? fcPick.entry.hip_cm : randInt(bodyArch.hw[0], bodyArch.hw[1]);
  const body_notes = fcPick ? fcPick.entry.body_notes : bodyArch.label;
  const hair_eyes_marks = fcPick ? fcPick.entry.hair_eyes_marks : '';

  const queryDirective = cleanQuery
    ? `\n【用户主动搜索关键词】「${cleanQuery}」——请让这位创作者的平台身份、风格与本条 ${platform} 内容精准贴合「${cleanQuery}」！`
    : '';

  const platformTask =
    platform === 'phub'
      ? `并在 "post" 字段输出她在 PornHub 上刚发布的第一支代表作视频：
  "post": { "posted_at_iso": "YYYY-MM-DD HH:mm（与内容匹配且不晚于 world_iso 的上传时间）", "title": "自然不套模板的成人视频标题(18-44字)", "description": "信息量充足的核心看点简介(50-100字)", "duration": "21:15", "category": "POV", "tags": ["Tag1","Tag2","Tag3","Tag4"], "cast": ["self"], "outfit_mode": "custom", "scene_tags": "14-18 English Danbooru NSFW 16:9 widescreen thumbnail tags (use pov / pov hands / pov crotch for 1v1 POV without faceless male; include specific attire/nudity + signature jewelry/lip/nail details from style_marks; DO NOT repeat hair/eye/cup tags)" }`
      : platform === 'onlyfans'
      ? `并在 "post" 字段输出她在 OnlyFans 刚发布的一条私密写真动态：
  "post": { "posted_at_iso": "YYYY-MM-DD HH:mm（与文案匹配且不晚于 world_iso 的发布时间）", "caption": "大胆撩人且符合她网感口吻的中文文案(30-125字，开头结尾自然多变，普通订阅帖不必在结尾硬加解锁XXP套话)", "is_ppv": "false（日常会员帖居多）或 true（重磅付费帖）", "ppv_price_usd": "is_ppv为true时填8~35合理价格，否则填0", "cast": ["self"], "outfit_mode": "custom", "scene_tags": "14-18 English Danbooru NSFW boudoir photo tags (use pov / pov hands when shot from partner view without faceless male; include attire/nudity + signature jewelry/lip/nail details from style_marks; DO NOT repeat hair/eye/cup tags)" }`
      : `并在 "post" 字段输出她在东京 X (Twitter) 刚发的一条鲜活推文：
  "post": { "posted_at_iso": "YYYY-MM-DD HH:mm（与推文语境匹配且不晚于 world_iso 的发布时间）", "content": "真实东京口语推文(30-135字)", "topic": "2-6字话题", "has_photo": true, "cast": ["self" 或 []], "outfit_mode": "custom", "scene_tags": "12-16 English Danbooru photo tags (include outfit + signature jewelry/lip/nail details from style_marks; DO NOT repeat hair/eye/cup tags)" }`;

  const sys = `你是现代东京 18+ 成人都市社交生态模拟器（避免与已有角色重名：${existingNames.slice(0, 45).join('、')}）。${queryDirective}
请结合这位女性的外貌与基础条件，在同一轮输出：
1) 她【在社交与内容平台上的专属设定档案（stub，总计约 420~520 字的充实内容）】：刻画她在公域平台、镜头前与动态文字里呈现出来的公开身份、启用了哪些平台及账号简介、出镜偏爱的妆造饰品标志（style_marks）、平台形象与发文网感口吻（platform_persona）、以及核心内容赛道与尺度偏好底线（creator_niche）。
2) ${platformTask}

${CHARACTER_DESIGN_TASTE_NOTE}${buildRecentOccupationVarietyNote(allDbChars)}

${COSPLAY_PROMPT_RULE}

只输出一个严格合法 JSON（不要 markdown 代码块）：
{
  "stub": {
    "name": "中文全名",
    "english_name": "English/Romanized Name",
    "occupation": "具体真实的现代东京职业、兼职或学校专业",
    "apps_enabled": { "x": ${platform === 'x' ? 'true' : 'true或false'}, "onlyfans": ${platform === 'onlyfans' ? 'true' : 'true或false'}, "phub": ${platform === 'phub' ? 'true' : 'true或false'}, "dating": true或false, "velvet": false },
    "x_handle": "@unique_handle或留空",
    "x_display_name": "X昵称",
    "x_bio": "X主页简介（开启填25~60字，未开启留空）",
    "of_handle": "@of_unique（根据实际情况、性格与身份自然取名；未开启留空）",
    "of_bio": "OnlyFans简介（开启填25~60字，未开启留空）",
    "of_price_usd": 16.99,
    "dating_bio": "Tinder第一人称简介（开启dating填25~60字，未开启留空）",
    "phub_channel": "PornHub频道名（开启则根据实际情况、性格与身份自然取名，否则留空）",
    "style_marks": "妆造饰品与个人标志（65~95字：如唇妆、耳饰/项链、美甲、气味或出镜穿搭习惯等，列举仅作示意，挑贴合她的自由发挥）",
    "platform_persona": "平台形象与发文网感口吻（170~230字：她在社媒与镜头前呈现的状态、和网友粉丝互动的态度、配文说话节奏与习惯，不提前锁死私下性格）",
    "creator_niche": "内容赛道与尺度偏好底线（160~220字：若是成人创作者写清主打题材、镜头视角、偏爱玩法与明确不碰底线；若是纯日常X用户写清爱分享的话题领域与绝不涉黄等尺度边界，供后续多条动态保持一致）",
    "nai_outfit_everyday": "纯英文日常可穿戴衣物、鞋履与标志首饰词ONLY（融入 style_marks，严禁光线背景或重复外貌词）",
    "nai_outfit_private": "纯英文居家/私密可穿戴衣物词ONLY（严禁光线背景或重复外貌词）",
    "intimate_stats": { "is_virgin": false, "partner_count": 2, "sex_count": 8, "oral_count": 6, "paizuri_count": 2, "anal_count": 0 }
  },
  "post": { ... }
}`;

  const wcAmb = getWorldClock();
  const blindInput = {
    world_time: `${wcAmb.full_label}（${wcAmb.weather}）`,
    world_iso: wcAmb.iso_local,
    nationality,
    tokyo_ward: ward,
    age,
    height_cm,
    weight_kg,
    cup_size,
    bust_cm,
    waist_cm,
    hip_cm,
    body_notes,
    hair_eyes_marks,
  };
  const { parsed } = await callJsonLlmWithAutoContinue(
    [
      { role: 'system', content: sys },
      { role: 'user', content: `这位女生的客观外貌与基础信息如下，请生成她的平台专属档案与最新一条 ${platform} 内容：\n${JSON.stringify(blindInput, null, 2)}` },
    ],
    { temperature: 0.9, maxContinues: 5, label: '路人发帖' }
  );
  const s = parsed.stub || {};
  const postObj = parsed.post || {};
  const sApps = s.apps_enabled && typeof s.apps_enabled === 'object' ? s.apps_enabled : {};
  const appsEnabled = {
    line: true,
    x: platform === 'x' || Boolean(sApps.x),
    onlyfans: platform === 'onlyfans' || Boolean(sApps.onlyfans),
    phub: platform === 'phub' || Boolean(sApps.phub),
    dating: Boolean(sApps.dating),
    velvet: Boolean(sApps.velvet),
  };

  const stubStats =
    platform === 'phub' || platform === 'onlyfans'
      ? inferPhubStubIntimateStats(s.intimate_stats, {
          title: postObj.title || postObj.caption || '',
          description: postObj.description || postObj.caption || '',
          tags: postObj.tags || [],
          scene_tags: postObj.scene_tags || '',
          cast: normalizeCast(postObj.cast),
        })
      : normalizeIntimateStats(s.intimate_stats || {});

  const slug = (String(s.english_name || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 16)) || `tokyo_${randInt(1000, 9999)}`;
  const platPersona = String(s.platform_persona || s.public_persona || '').trim();
  const cNiche = String(s.creator_niche || '').trim();

  return {
    stubCharacter: {
      name: String(s.name || '新东京女孩').trim(),
      english_name: String(s.english_name || '').trim(),
      age,
      nationality,
      tokyo_ward: ward,
      occupation: String(s.occupation || '东京自由职业者').trim(),
      secret_side: '',
      height_cm,
      weight_kg,
      cup_size,
      bust_cm,
      waist_cm,
      hip_cm,
      body_notes,
      hair_eyes_marks,
      style_marks: String(s.style_marks || '').trim(),
      platform_persona: platPersona,
      creator_niche: cNiche,
      public_persona: platPersona,
      private_persona: '',
      personality_tags: [ward, `${cup_size}杯`, nationality],
      speech_style: platPersona.slice(0, 120) || '自然直爽的东京都市口吻',
      speech_samples: [],
      backstory: '',
      hobbies: [],
      daily_schedule: '',
      flaws_and_quirks: '',
      boundaries: '',
      nsfw_preferences: { style: cNiche, dynamics: '', turn_ons: [], fetish_tags: [], pacing: '', limits: '' },
      intimate_stats: stubStats,
      nai_identity_tags: fcPick ? '' : 'young adult woman',
      nai_faceclaim_tag: fcPick ? fcPick.entry.nai_char_tag : '',
      nai_faceclaim_uc: fcPick ? fcPick.entry.nai_strip_uc : '',
      nai_outfit_everyday: String(s.nai_outfit_everyday || 'stylish casual blouse, fitted skirt, ankle boots').trim(),
      nai_outfit_private: String(s.nai_outfit_private || 'sheer black lace lingerie set, sheer black thighhighs').trim(),
      nai_outfit_glam: 'sleek black satin cocktail dress, stiletto heels',
      nai_extra_uc: 'childish, loli',
      apps_enabled: appsEnabled,
      x_handle: appsEnabled.x ? String(s.x_handle || `@${slug}`).trim() : '',
      x_display_name: appsEnabled.x ? String(s.x_display_name || s.name || 'Tokyo').trim() : '',
      x_bio: appsEnabled.x ? String(s.x_bio || `${ward} · Tokyo`).trim() : '',
      x_verified: appsEnabled.x && Math.random() < 0.35,
      x_followers: appsEnabled.x ? Math.floor(1800 + Math.random() * 65000) : 0,
      of_handle: appsEnabled.onlyfans ? String(s.of_handle || `@of_${slug}`).trim() : '',
      of_bio: appsEnabled.onlyfans ? String(s.of_bio || '东京私密写真与未打码福利').trim() : '',
      of_price_usd: appsEnabled.onlyfans ? (Number(s.of_price_usd) || 16.99) : 0,
      phub_channel: appsEnabled.phub ? String(s.phub_channel || `VelvetRoom_${slug.slice(0, 10)}`).trim() : '',
      phub_subscribers: appsEnabled.phub ? Math.floor(5000 + Math.random() * 90000) : 0,
      dating_bio: appsEnabled.dating ? String(s.dating_bio || `${ward} · ${s.occupation || ''}`).trim() : '',
      dating_distance_km: Number((0.9 + Math.random() * 5.0).toFixed(1)),
      dating_status: 'unseen',
      velvet_available: Boolean(appsEnabled.velvet),
      mood: '好奇',
      line_unlocked: false,
      source: 'ambient',
    },
    post: {
      ...postObj,
      world_time_ms: resolvePostWorldTimeMs(postObj.posted_at_iso, {
        nowWorldMs: wcAmb.world_ms,
        fallbackOffsetMin: randInt(8, 240),
      }),
    },
  };
}

// Fast Batch Ambient Tinder Discovery (4 fresh Faceclaim-anchored profiles in 1 LLM call, expanded to Pro on right-swipe match!)
export async function generateDatingBatch(count = 4, wardHint = '', customHint = '') {
  const wc = getWorldClock();
  const targetCount = Math.max(1, Math.min(5, Number(count) || 4));
  const allDbChars = listCharacters();
  const existingNames = allDbChars.map(c => c.name);
  const cleanWard = String(wardHint || '').trim();
  const cleanHint = String(customHint || '').trim();

  const photoThemes = [
    'sunlit terrace cafe portrait, holding iced latte or matcha, warm relaxed smile, shallow depth of field',
    'Tokyo twilight street candid, glowing city lights behind, playful glance over shoulder, upper body',
    'cozy afternoon window light in apartment, casual knit or hoodie, natural candid smile looking at camera, upper body',
    'indie bookstore or record shop aisle in Tokyo, soft indoor lighting, relaxed everyday vibe, upper body',
    'sunlit park pathway in Yoyogi or Inokashira, breeze catching hair, joyful laugh looking at viewer, cowboy shot',
    'modern art gallery or museum atrium, soft natural light, poised clean aesthetic, upper body',
    'casual dessert shop or ramen counter candid, holding spoon or parfait, lively friendly expression, upper body',
    'bedroom full-length mirror selfie, holding one smartphone in one hand, stylish everyday outfit, warm room light',
    'aquarium blue ambient glow or seaside boardwalk at sunset, soft wind, gentle gaze at viewer, upper body',
    'stylish evening lounge or restaurant booth, warm ambient lighting, confident charming smile, upper body',
  ].sort(() => Math.random() - 0.5);

  const slots = [];
  const batchExcludedFaceTags = new Set();
  for (let i = 0; i < targetCount; i++) {
    const nationality = pick(ROLL_POOLS.nationalities);
    const ward = cleanWard && cleanWard !== '随机' ? cleanWard : pick(ROLL_POOLS.wards);
    const fcPick = pickFaceclaim({
      customHint: cleanHint,
      existingCharacters: allDbChars,
      excludeTags: batchExcludedFaceTags,
    });
    if (fcPick) batchExcludedFaceTags.add(fcPick.entry.nai_char_tag);
    const bodyArch = pick(ROLL_POOLS.bodyArchetypes);
    const fbH = randInt(bodyArch.h[0], bodyArch.h[1]);
    const height_cm = fcPick ? fcPick.entry.height_cm : fbH;
    const weight_kg = fcPick ? fcPick.entry.weight_kg : Math.max(39, Math.min(64, fbH + bodyArch.wDelta + randInt(-2, 3)));
    const cup_size = fcPick ? fcPick.entry.cup_size : pick(bodyArch.cup);
    const age = fcPick ? fcPick.rolledAge : randInt(20, 31);
    slots.push({
      slot_index: i,
      _fc: fcPick ? fcPick.entry : null,
      nationality,
      ward,
      age,
      height_cm,
      weight_kg,
      cup_size,
      bust_cm: fcPick ? fcPick.entry.bust_cm : randInt(bodyArch.bw[0], bodyArch.bw[1]),
      waist_cm: fcPick ? fcPick.entry.waist_cm : randInt(bodyArch.ww[0], bodyArch.ww[1]),
      hip_cm: fcPick ? fcPick.entry.hip_cm : randInt(bodyArch.hw[0], bodyArch.hw[1]),
      body_notes: fcPick ? fcPick.entry.body_notes : bodyArch.label,
      hair_eyes_marks: fcPick ? fcPick.entry.hair_eyes_marks : '',
      photo_mood: photoThemes[i % photoThemes.length],
    });
  }

  const sys = `你是现代东京约会软件 Tinder 的批量新用户生成器。当前世界时间：${wc.full_label}（${wc.weather}；避免与已有角色重名：${existingNames.slice(0, 45).join('、')}）。
${cleanHint ? `用户偏好参考：「${cleanHint}」（自然融入，同时让 ${slots.length} 位女生各有不同生活气息）。` : ''}
${buildRecentOccupationVarietyNote(allDbChars)}
请结合各槽位的外貌与基础条件，为每位女生塑造扎实饱满的【立体人物底座 + 约会平台档案】：包含白天的日常印象 public_persona、私下真实性格与亲密反差侧面 private_persona、说话语气节奏 speech_style、妆造饰品与个人标志 style_marks、Tinder与社媒网感 platform_persona、交友目的与尺度边界 creator_niche，以及贴合她真实年龄、身份与恋爱经历的亲密偏好与过往经历数据（有青涩纯情或无经验者，也有正常恋爱经历或大胆开放者，因人而异自然生长，切勿套用同一组数字）。
同批 ${slots.length} 位女生的职业背景、生活状态、性格气质与交友动机请自然多元、各有不同风貌。

${CHARACTER_DESIGN_TASTE_NOTE}

只输出严格合法 JSON 数组（不要 markdown 代码块），长度严格为 ${slots.length}：
[
  {
    "slot_index": 0,
    "name": "中文全名",
    "english_name": "English/Romanized Name",
    "occupation": "具体鲜活的现代东京职业、兼职或学校专业（同批各槽位彼此不同）",
    "apps_enabled": { "x": true或false, "onlyfans": true或false, "phub": false或true, "dating": true, "velvet": false, "pure": false或true },
    "x_handle": "@unique_handle或留空",
    "x_bio": "开启X则写20~55字简介，否则留空",
    "x_followers": "开启X则按真实身份给自然非整百粉丝数（普通素人学生上班族30~450，小博主/模特/创作者数千至数万），未开填0",
    "of_handle": "@of_handle（根据实际情况自然取名；未开启留空）",
    "of_bio": "开启OF则写20~55字简介，否则留空",
    "phub_channel": "开启phub则自然取频道名，否则留空",
    "style_marks": "妆造饰品与个人标志（55~90字：唇色、耳饰/项链/发饰、美甲、气味或穿衣小习惯）",
    "public_persona": "日常外在气质与待人印象（60~100字）",
    "private_persona": "熟络后或独处时的私下真实性格、小脾气与亲密反差侧面（70~115字）",
    "speech_style": "具体的说话语气、用词习惯与聊天节奏（35~70字）",
    "platform_persona": "Tinder与社媒上的展现形象与破冰回话网感（110~170字）",
    "creator_niche": "交友期待与尺度边界（90~150字：认真恋爱、约饭看展打游戏、微醺暧昧或合拍亲密关系等，贴合自身自然展开）",
    "dating_bio": "真实自然、有活人感的 Tinder 个人简介（35~85字）",
    "dating_prompts": [
      {"q": "有趣的约会破冰问题", "a": "真实鲜活的回答（15~40字）"}
    ],
    "nsfw_style": "亲密互动风格（如慢热羞涩、温柔粘人、微醺主动或反差大胆等，贴合性格）",
    "nsfw_dynamics": "亲密互动中的主被动倾向",
    "kink_tags": ["贴合她性格与体态的偏好/敏感点1", "偏好2", "偏好3"],
    "hard_limits": "清晰的个人底线与边界",
    "nai_outfit_everyday": "纯英文日常可穿戴服装、鞋履与标志首饰词ONLY（融入 style_marks）",
    "nai_outfit_private": "纯英文居家/私密可穿戴衣物词ONLY",
    "nai_outfit_glam": "纯英文约会盛装、高跟鞋与标志首饰词ONLY",
    "card_scene_tags": "12-16 comma-separated English Danbooru tags for an attractive vertical Tinder profile photo (specific stylish outfit + signature jewelry/lip/nail details from style_marks, Tokyo setting, natural lighting, pose & expression; DO NOT repeat hair/eye/cup tags)",
    "intimate_stats": {
      "is_virgin": "true或false（结合年龄性格自然决定）",
      "relationship_status": "单身 / 刚分手 / 已婚 / 有男友 等真实状态",
      "partner_count": "符合她经历的过往人数整数（处女填0，青涩1~2，普通都市恋爱2~5，丰富开放5~12，切勿全员填同一数字）",
      "other_sex_count": "过往性爱总次数整数（处女填0，因人而异自然拉开差距）",
      "other_oral_count": "过往口交次数整数（因人而异）",
      "other_paizuri_count": "过往乳交次数整数（A-B杯或未试过填0，丰满且有经验者按实际填）",
      "other_anal_count": "过往后庭次数整数（多数填0）"
    }
  }
]`;

  const { parsed: arr } = await callJsonLlmWithAutoContinue(
    [
      { role: 'system', content: sys },
      { role: 'user', content: `请按以下 ${slots.length} 个槽位一次生成：\n${JSON.stringify(slots.map(({ _fc, ...rest }) => rest), null, 2)}` },
    ],
    { temperature: 0.92, idleTimeoutMs: 75000, maxTotalMs: 240000, maxContinues: 6, label: 'Tinder 附近探索' }
  );
  const list = Array.isArray(arr) ? arr : [];

  return slots.map((slot, idx) => {
    const s = list.find(x => Number(x?.slot_index) === idx) || list[idx] || {};
    const slug = (String(s.english_name || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 16)) || `tokyo_${randInt(100, 999)}`;
    const prompts = Array.isArray(s.dating_prompts)
      ? s.dating_prompts
          .filter(p => p && p.q && p.a)
          .slice(0, 2)
          .map(p => ({ q: String(p.q).trim(), a: String(p.a).trim() }))
      : [];
    const sApps = s.apps_enabled && typeof s.apps_enabled === 'object' ? s.apps_enabled : {};
    const appsEnabled = {
      line: true,
      x: Boolean(sApps.x),
      onlyfans: Boolean(sApps.onlyfans),
      phub: Boolean(sApps.phub),
      dating: true,
      velvet: Boolean(sApps.velvet),
      pure: Boolean(sApps.pure),
    };
    const platPersona = String(s.platform_persona || s.dating_bio || '').trim();
    const pubPersona = String(s.public_persona || platPersona).trim();
    const privPersona = String(s.private_persona || '').trim();
    const cNiche = String(s.creator_niche || '').trim();
    const kinks = Array.isArray(s.kink_tags) ? s.kink_tags.map(x => String(x || '').trim()).filter(Boolean).slice(0, 5) : [];
    const parsedXFol = Number(s.x_followers);
    const stubBase = {
      name: String(s.name || `东京女孩${idx + 1}`).trim(),
      english_name: String(s.english_name || '').trim(),
      age: slot.age,
      nationality: slot.nationality,
      tokyo_ward: slot.ward,
      occupation: String(s.occupation || '东京自由职业者').trim(),
      secret_side: privPersona.slice(0, 80),
      height_cm: slot.height_cm,
      weight_kg: slot.weight_kg,
      cup_size: slot.cup_size,
      bust_cm: slot.bust_cm,
      waist_cm: slot.waist_cm,
      hip_cm: slot.hip_cm,
      body_notes: slot.body_notes,
      hair_eyes_marks: slot.hair_eyes_marks,
      style_marks: String(s.style_marks || '').trim(),
      platform_persona: platPersona,
      creator_niche: cNiche,
      public_persona: pubPersona,
      private_persona: privPersona,
      personality_tags: [slot.ward, `${slot.cup_size}杯`, slot.nationality],
      speech_style: String(s.speech_style || platPersona.slice(0, 100) || '自然随性的东京年轻女生口吻').trim(),
      speech_samples: [],
      backstory: '',
      hobbies: [],
      daily_schedule: '',
      flaws_and_quirks: '',
      boundaries: String(s.hard_limits || '').trim(),
      nsfw_preferences: {
        style: String(s.nsfw_style || cNiche || '自然投入').trim(),
        dynamics: String(s.nsfw_dynamics || '双向互动').trim(),
        turn_ons: kinks.slice(0, 3),
        fetish_tags: kinks,
        pacing: '顺着气氛与默契推进',
        limits: String(s.hard_limits || '').trim(),
      },
      intimate_stats: normalizeIntimateStats(s.intimate_stats || {}),
      nai_identity_tags: slot._fc?.nai_char_tag ? '' : 'young adult woman',
      nai_faceclaim_tag: slot._fc?.nai_char_tag || '',
      nai_faceclaim_uc: slot._fc?.nai_strip_uc || '',
      nai_outfit_everyday: String(s.nai_outfit_everyday || 'stylish casual outfit, ankle boots').trim(),
      nai_outfit_private: String(s.nai_outfit_private || 'soft lace bralette and panties').trim(),
      nai_outfit_glam: String(s.nai_outfit_glam || 'chic cocktail dress, heels').trim(),
      nai_extra_uc: 'childish, loli',
      apps_enabled: appsEnabled,
      x_handle: appsEnabled.x ? String(s.x_handle || `@${slug}`).trim() : '',
      x_display_name: appsEnabled.x ? String(s.name || 'Tokyo').trim() : '',
      x_bio: appsEnabled.x ? String(s.x_bio || `${slot.ward} · ${s.occupation || ''}`).trim() : '',
      x_verified: false,
      of_handle: appsEnabled.onlyfans ? String(s.of_handle || `@of_${slug}`).trim() : '',
      of_bio: appsEnabled.onlyfans ? String(s.of_bio || '东京私密写真').trim() : '',
      of_price_usd: appsEnabled.onlyfans ? 16.99 : 0,
      phub_channel: appsEnabled.phub ? String(s.phub_channel || `VelvetRoom_${slug.slice(0, 10)}`).trim() : '',
      dating_bio: String(s.dating_bio || platPersona.slice(0, 85)).trim(),
      dating_prompts: prompts,
      dating_distance_km: Number((0.6 + Math.random() * 5.8).toFixed(1)),
      dating_status: 'unseen',
      velvet_available: Boolean(appsEnabled.velvet),
      velvet_rate_jpy: appsEnabled.velvet ? 25000 : 0,
      velvet_tier: '',
      velvet_languages: [],
      velvet_tags: [],
      mood: '轻松',
      line_unlocked: false,
      source: 'ambient',
    };
    stubBase.x_followers = appsEnabled.x
      ? (Number.isFinite(parsedXFol) && parsedXFol > 0 && parsedXFol !== 1200 ? Math.round(parsedXFol) : estimateNaturalXFollowers(stubBase))
      : 0;
    stubBase.phub_subscribers = appsEnabled.phub ? estimateNaturalPhubSubscribers(stubBase) : 0;
    return {
      cardSceneTags: String(s.card_scene_tags || slot.photo_mood).trim(),
      stubCharacter: stubBase,
    };
  });
}

// Fast Pure-Caliber Batch Velvet Discovery (2 rich Faceclaim-anchored Velvet profiles in 1 LLM call, expanded to full Pro on booking/DM!)
export async function generateVelvetBatch(count = 2, wardHint = '', customHint = '') {
  const wc = getWorldClock();
  const targetCount = Math.max(1, Math.min(4, Number(count) || 2));
  const allDbChars = listCharacters();
  const existingNames = allDbChars.map(c => c.name);
  const cleanWard = String(wardHint || '').trim();
  const cleanHint = String(customHint || '').trim();

  const photoMoods = [
    'luxury Tokyo hotel lounge evening light, chic bodycon dress or silk blouse, subtle jewelry, confident alluring gaze at camera, upper body',
    'warm ambient apartment mirror selfie, holding one smartphone in one hand, stylish off-shoulder knit and sheer stockings, alluring smile',
    'upscale Ginza or Roppongi night bar booth, warm candlelight, elegant evening attire, soft inviting expression, cowboy shot',
    'cozy softly lit hotel suite window with Tokyo night skyline, fitted dress or loungewear, gentle seductive glance at viewer, upper body',
  ].sort(() => Math.random() - 0.5);

  const slots = [];
  const batchExcludedFaceTags = new Set();
  for (let i = 0; i < targetCount; i++) {
    const nationality = pick(ROLL_POOLS.nationalities);
    const ward = cleanWard && cleanWard !== '随机' && cleanWard !== '全部' ? cleanWard : pick(ROLL_POOLS.wards);
    const fcPick = pickFaceclaim({
      query: cleanHint,
      customHint: cleanHint,
      existingCharacters: allDbChars,
      excludeTags: batchExcludedFaceTags,
    });
    if (fcPick) batchExcludedFaceTags.add(fcPick.entry.nai_char_tag);
    const bodyArch = pick(ROLL_POOLS.bodyArchetypes);
    const fbH = randInt(bodyArch.h[0], bodyArch.h[1]);
    const height_cm = fcPick ? fcPick.entry.height_cm : fbH;
    const weight_kg = fcPick ? fcPick.entry.weight_kg : Math.max(39, Math.min(64, fbH + bodyArch.wDelta + randInt(-2, 3)));
    const cup_size = fcPick ? fcPick.entry.cup_size : pick(bodyArch.cup);
    const age = fcPick ? fcPick.rolledAge : randInt(20, 32);
    slots.push({
      slot_index: i,
      _fc: fcPick ? fcPick.entry : null,
      nationality,
      ward,
      age,
      height_cm,
      weight_kg,
      cup_size,
      bust_cm: fcPick ? fcPick.entry.bust_cm : randInt(bodyArch.bw[0], bodyArch.bw[1]),
      waist_cm: fcPick ? fcPick.entry.waist_cm : randInt(bodyArch.ww[0], bodyArch.ww[1]),
      hip_cm: fcPick ? fcPick.entry.hip_cm : randInt(bodyArch.hw[0], bodyArch.hw[1]),
      body_notes: fcPick ? fcPick.entry.body_notes : bodyArch.label,
      hair_eyes_marks: fcPick ? fcPick.entry.hair_eyes_marks : '',
      photo_mood: photoMoods[i % photoMoods.length],
    });
  }

  const sys = `你是东京私密付费约见与上门派遣平台「Velvet」的人物选角与档案生成引擎。当前世界时间：${wc.full_label}（${wc.weather}；避免与已有角色重名：${existingNames.slice(0, 45).join('、')}）。
${cleanHint ? `【用户主动搜索/物色偏好】：「${cleanHint}」——请让本次全部 ${slots.length} 位新挂牌女性的身份处境、体态气质、服务风格与标签紧密贴合「${cleanHint}」，同时让两人各有鲜明区分度！` : ''}
${buildRecentOccupationVarietyNote(allDbChars)}
【Velvet 开放连续生态原则】
- Velvet 覆盖东京真实开放的私密约见光谱：既有因好奇、缺钱、寻求刺激或空虚而低调兼职的大学生、公司白领、护士、老师、已婚人妻、店员，也有独立模特、地下偶像、Coser、写真创作者或经验娴熟的专职伴游。
- 不要把人物硬套进固定的「高中低三档套餐」：每位角色的 90分钟基准报价（velvet_rate_jpy，整数日元，按1000取整，例如 16000 到 150000 之间任意贴合她身份心态的价位）、挂牌状态角标（velvet_tier，2~5字自然短词，如「兼职短钟」「深夜私约」「低调初挂」「周末出勤」「人气常驻」等）、可约项目与尺度边界（creator_niche 与 velvet_tags），都请顺着她自身的真实身份、性格处境与外貌条件自然生长。
- 请像刻画真人一样把每位角色的「表里反差」立住：写出白天的真实身份与外在印象 public_persona、关起门来独处或接单时的私下真实性格与床笫反应 private_persona、说话语气节奏 speech_style、妆造饰品与香气标志 style_marks，以及符合她真实阅历的过往亲密数据（因人而异，切勿全员雷同）。

${CHARACTER_DESIGN_TASTE_NOTE}

只输出严格合法 JSON 数组（不要 markdown 代码块），长度严格为 ${slots.length}：
[
  {
    "slot_index": 0,
    "name": "中文全名",
    "english_name": "English/Romanized Name",
    "nationality": "贴合槽位或搜索偏好的国籍",
    "occupation": "白天的具体真实职业、学业或专职身份（两人彼此不同）",
    "velvet_rate_jpy": 28000,
    "velvet_tier": "2~5字自然出勤定位角标（贴合她的真实处境，不套固定等级）",
    "velvet_tags": ["具体偏好/玩法/氛围标签1", "标签2", "标签3", "标签4"],
    "velvet_languages": ["日语"],
    "style_marks": "妆造饰品与个人标志（50~90字：唇妆、首饰、丝袜/穿搭偏好、香气等）",
    "public_persona": "挂牌展示的外在印象与个人接单说明（75~130字：写出她给人怎样的第一眼感觉、为什么挂牌或喜欢什么样的客人）",
    "private_persona": "私下真实性格、接单时的心理状态与床笫反差侧面（75~125字）",
    "creator_niche": "具体服务风格、接受尺度与个人偏好细节（75~125字）",
    "speech_style": "具体的说话口吻、敬语或撒娇/冷淡节奏（35~70字）",
    "nsfw_style": "床笫互动风格（如羞耻顺从、温柔奉仕、微醺痴女、姐姐主导等）",
    "nsfw_dynamics": "主被动倾向",
    "hard_limits": "清晰的安全与个人底线",
    "apps_enabled": { "x": true或false, "onlyfans": false或true, "phub": false或true, "dating": false或true, "velvet": true, "pure": false或true },
    "x_handle": "@handle或留空",
    "x_bio": "开启X则写简介，否则留空",
    "x_followers": "开启X则按真实身份填自然粉丝数整数，未开填0",
    "of_handle": "开启OF则填@handle，否则留空",
    "phub_channel": "开启phub则填频道名，否则留空",
    "nai_outfit_everyday": "纯英文日常/见客穿搭与首饰词ONLY（融入 style_marks）",
    "nai_outfit_private": "纯英文私密内衣/丝袜/情趣穿搭词ONLY",
    "nai_outfit_glam": "纯英文盛装约会裙装与高跟鞋词ONLY",
    "card_scene_tags": "13-18 comma-separated English Danbooru tags for an alluring vertical Velvet profile photo (specific flattering outfit/lingerie-peek + signature jewelry/lip details from style_marks, atmospheric Tokyo hotel/room/lounge lighting, pose & expression; DO NOT repeat hair/eye/cup tags)",
    "intimate_stats": {
      "is_virgin": "false（极个别初次下海兼职若有特殊设定可填true，否则false）",
      "relationship_status": "单身 / 已婚 / 有男友 / 离异 等真实状态",
      "partner_count": "符合她接单资历与感情状态的过往人数整数（初下海兼职1~4，偶尔兼职5~14，专职老手15~45+，切勿雷同）",
      "other_sex_count": "过往性爱总次数整数（因人而异真实拉开差距）",
      "other_oral_count": "过往口交次数整数",
      "other_paizuri_count": "过往乳交次数整数（A-B杯填0，丰满型按资历填）",
      "other_anal_count": "过往后庭次数整数"
    }
  }
]`;

  const { parsed: arr } = await callJsonLlmWithAutoContinue(
    [
      { role: 'system', content: sys },
      { role: 'user', content: `请按以下 ${slots.length} 个槽位一次生成 Velvet 档案：\n${JSON.stringify(slots.map(({ _fc, ...rest }) => rest), null, 2)}` },
    ],
    { temperature: 0.92, idleTimeoutMs: 75000, maxTotalMs: 240000, maxContinues: 6, label: 'Velvet 推荐' }
  );
  const list = Array.isArray(arr) ? arr : [];

  return slots.map((slot, idx) => {
    const s = list.find(x => Number(x?.slot_index) === idx) || list[idx] || {};
    const slug = (String(s.english_name || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 16)) || `velvet_${randInt(100, 999)}`;
    const sApps = s.apps_enabled && typeof s.apps_enabled === 'object' ? s.apps_enabled : {};
    const appsEnabled = {
      line: true,
      x: Boolean(sApps.x),
      onlyfans: Boolean(sApps.onlyfans),
      phub: Boolean(sApps.phub),
      dating: Boolean(sApps.dating),
      velvet: true,
      pure: Boolean(sApps.pure),
    };
    const vTags = Array.isArray(s.velvet_tags)
      ? s.velvet_tags.map(x => String(x || '').trim()).filter(Boolean).slice(0, 6)
      : [];
    const vLangs = Array.isArray(s.velvet_languages) && s.velvet_languages.length
      ? s.velvet_languages.map(x => String(x || '').trim()).filter(Boolean).slice(0, 4)
      : ['日语'];
    const rawRate = Math.round((Number(s.velvet_rate_jpy) || 26000) / 1000) * 1000;
    const finalRate = Math.max(10000, Math.min(300000, rawRate));
    const pubPersona = String(s.public_persona || '').trim();
    const privPersona = String(s.private_persona || '').trim();
    const cNiche = String(s.creator_niche || '').trim();
    const normStats = normalizeIntimateStats({ ...(s.intimate_stats || {}) });
    const parsedXFol = Number(s.x_followers);
    const stubBase = {
      name: String(s.name || `东京佳丽${idx + 1}`).trim(),
      english_name: String(s.english_name || '').trim(),
      age: slot.age,
      nationality: String(s.nationality || slot.nationality || '日本').trim(),
      tokyo_ward: slot.ward,
      occupation: String(s.occupation || '东京自由职业').trim(),
      secret_side: privPersona.slice(0, 90),
      height_cm: slot.height_cm,
      weight_kg: slot.weight_kg,
      cup_size: slot.cup_size,
      bust_cm: slot.bust_cm,
      waist_cm: slot.waist_cm,
      hip_cm: slot.hip_cm,
      body_notes: slot.body_notes,
      hair_eyes_marks: slot.hair_eyes_marks,
      style_marks: String(s.style_marks || '').trim(),
      platform_persona: pubPersona,
      creator_niche: cNiche,
      public_persona: pubPersona,
      private_persona: privPersona,
      personality_tags: [slot.ward, `${slot.cup_size}杯`, ...vTags.slice(0, 2)],
      speech_style: String(s.speech_style || '自然得体又带着私密距离感的口吻').trim(),
      speech_samples: [],
      backstory: '',
      hobbies: [],
      daily_schedule: '',
      flaws_and_quirks: '',
      boundaries: String(s.hard_limits || '需戴套 · 保持干净礼貌').trim(),
      nsfw_preferences: {
        style: String(s.nsfw_style || cNiche.slice(0, 40) || '体贴投入').trim(),
        dynamics: String(s.nsfw_dynamics || '配合默契').trim(),
        turn_ons: vTags.slice(0, 3),
        fetish_tags: vTags,
        pacing: '按约见氛围自然展开',
        limits: String(s.hard_limits || '需戴套 · 保持干净礼貌').trim(),
      },
      intimate_stats: normStats,
      nai_identity_tags: slot._fc?.nai_char_tag ? '' : 'young adult woman',
      nai_faceclaim_tag: slot._fc?.nai_char_tag || '',
      nai_faceclaim_uc: slot._fc?.nai_strip_uc || '',
      nai_outfit_everyday: String(s.nai_outfit_everyday || 'chic fitted knit dress, subtle jewelry, high heels').trim(),
      nai_outfit_private: String(s.nai_outfit_private || 'sheer lace lingerie set, garter stockings').trim(),
      nai_outfit_glam: String(s.nai_outfit_glam || 'elegant evening cocktail dress, heels').trim(),
      nai_extra_uc: 'childish, loli',
      apps_enabled: appsEnabled,
      x_handle: appsEnabled.x ? String(s.x_handle || `@${slug}`).trim() : '',
      x_display_name: appsEnabled.x ? String(s.name || 'Tokyo').trim() : '',
      x_bio: appsEnabled.x ? String(s.x_bio || `${slot.ward} · ${s.occupation || ''}`).trim() : '',
      x_verified: false,
      of_handle: appsEnabled.onlyfans ? String(s.of_handle || `@of_${slug}`).trim() : '',
      of_bio: appsEnabled.onlyfans ? '东京私密空间' : '',
      of_price_usd: appsEnabled.onlyfans ? 18.99 : 0,
      phub_channel: appsEnabled.phub ? String(s.phub_channel || `Velvet_${slug.slice(0, 10)}`).trim() : '',
      velvet_available: true,
      velvet_rate_jpy: finalRate,
      velvet_tier: String(s.velvet_tier || '').trim().slice(0, 14),
      velvet_languages: vLangs,
      velvet_tags: vTags,
      mood: '从容期待',
      line_unlocked: false,
      source: 'ambient',
    };
    stubBase.x_followers = appsEnabled.x
      ? (Number.isFinite(parsedXFol) && parsedXFol > 0 && parsedXFol !== 1200 ? Math.round(parsedXFol) : estimateNaturalXFollowers(stubBase))
      : 0;
    stubBase.phub_subscribers = appsEnabled.phub ? estimateNaturalPhubSubscribers(stubBase) : 0;
    return {
      cardSceneTags: String(s.card_scene_tags || slot.photo_mood).trim(),
      stubCharacter: stubBase,
    };
  });
}

// Lazy Deep Expansion: when the user contacts an ambient stranger on LINE, flesh out her complete Pro soul
// while strictly locking her Faceclaim physical anatomy (100% double-blind: LLM never sees nai_faceclaim_tag!)
export async function expandAmbientCharacter(char, { offlineContext = '' } = {}) {
  const xPosts = db
    .prepare('SELECT is_alt, content, topic, scene_tags FROM x_posts WHERE character_id = ? ORDER BY created_at DESC LIMIT 8')
    .all(char.id);
  const ofPosts = db
    .prepare('SELECT caption, is_ppv, ppv_price_usd, scene_tags FROM of_posts WHERE character_id = ? ORDER BY created_at DESC LIMIT 8')
    .all(char.id);
  const phubVideos = db
    .prepare('SELECT channel_name, title, description, category, tags, scene_tags, v5_shot_json FROM phub_videos WHERE character_id = ? ORDER BY created_at DESC LIMIT 8')
    .all(char.id);
  const existingMemories = db
    .prepare('SELECT source, summary FROM character_memories WHERE character_id = ? AND archived = 0 ORDER BY created_at DESC LIMIT 8')
    .all(char.id);

  const publishedSections = [];
  const trimmedOfflineCtx = String(offlineContext || '').trim().slice(0, 3600);
  if (trimmedOfflineCtx) {
    publishedSections.push(
      '【她刚刚登场的线下剧情原文与用户设定（最高事实锚点！人设、双方既定关系、过往渊源、情感与性经验状态、当前时间点必须 100% 严丝合缝对齐原文，不得擅自改写成“偶然初次偶遇”或“事后几天回忆”）】\n' +
        trimmedOfflineCtx
    );
  }
  if (xPosts.length > 0) {
    publishedSections.push(
      '【她已发布过的 X 推文】\n' +
        xPosts.map(p => `- [${p.is_alt ? '小号' : '主号'}${p.topic ? ` · ${p.topic}` : ''}] ${p.content}${p.scene_tags ? `（配图画面：${p.scene_tags}）` : ''}`).join('\n')
    );
  }
  if (ofPosts.length > 0) {
    publishedSections.push(
      '【她已发布过的 OnlyFans 专属内容】\n' +
        ofPosts.map(p => `- [${p.is_ppv ? `PPV $${p.ppv_price_usd}` : '订阅福利'}] ${p.caption}${p.scene_tags ? `（画面：${p.scene_tags}）` : ''}`).join('\n')
    );
  }
  if (phubVideos.length > 0) {
    publishedSections.push(
      '【她已上传过的 PornHub 成人视频（最高事实锚点！）】\n' +
        phubVideos.map(v => `- 标题：《${v.title}》｜分类：${v.category}｜标签：${v.tags}\n  简介：${v.description}${v.scene_tags ? `\n  封面画面：${v.scene_tags}` : ''}`).join('\n')
    );
  }
  if (existingMemories.length > 0) {
    publishedSections.push(
      '【已有事件记忆】\n' + existingMemories.map(m => `- [${m.source}] ${m.summary}`).join('\n')
    );
  }

  const sys = trimmedOfflineCtx
    ? `你是细腻鲜活的 18+ 成人都市群像人设作家。角色【${char.name}】刚刚在用户的线下剧情中正式登场，你需要为她补全完整立体的 Pro 档案。
【补全说明】
1. 下方【线下剧情原文与用户设定】是最高事实锚点：双方在剧情里是否早已认识、是否有过先前约会/亲密经历、此刻身处何地、属于什么关系（例如同校学妹、秘密情人、合宿同伴等），都必须 100% 严丝合缝对齐原文；绝不要擅自把已熟识/已有亲密关系的人物退回成“陌生偶遇”或“无性经验”，也不要把正在进行的场景写成“回来好几天后的事后回忆”。`
    : `你是细腻鲜活的 18+ 成人都市群像人设作家。用户刚刚在模拟手机里主动联系了此前在社交/内容平台上刷到的东京女性【${char.name}】。
【补全说明】
1. 她此前在平台上呈现出的公域设定（platform_persona / creator_niche / style_marks）、已启用平台及下方真实发布过的推文/写真/视频均为既定事实，请严丝合缝对齐（例如已拍过实战视频则 intimate_stats 须与之匹配）。`;
  const sysTail = `
2. 请结合她的既有身份轨迹与外貌底盘，自然延展出完整立体的个人成长经历、日常生活与私下真实状态（含第一人称自述、四声部侧写、作者防OOC笔记、3条生活锚点及具体 18+ NSFW 偏好）——她私下状态与平台营业表现究竟表里如一还是各有不同侧面，顺应人物自身处境自然生长即可；面对自己内心时人不会端着公域营业或防备架子，请在 private_persona、self_narration、voice_inner 与 speech_style 中展现她真实的心理温度与随关系场景自然变化的语态流转。

${CHARACTER_DESIGN_TASTE_NOTE}
${buildUserLineRelationshipContext(listCharacters(), '', char.id)}
只输出严格合法 JSON（不要 markdown 代码块）：
{
  "style_marks": "保留或自然细化她的妆造饰品与个人标志（60~95字）",
  "secret_side": "可选：私下侧面、反差细节或不为人知的小秘密（0~70字；若无特殊秘密可留空字符串）",
  "public_persona": "完整对外气质与印象（45~85字）",
  "private_persona": "独处、卸下公域外壳与亲密熟络后的真实模样（45~85字）",
  "personality_tags": ["标签1","标签2","标签3","标签4"],
  "speech_style": "具体说话风格、语速、口癖，以及在不同情境（公域对外 / 私下熟络 / 亲密时刻）下的语态温度流转",
  "speech_samples": ["不同状态下的代表性原话1","原话2","原话3"],
  "backstory": "深度完整的人生履历与过往经历（800~1200字，扎实写出成长环境、关键经历、职业与运营现有社交/创作账号的契机）",
  "hobbies": ["爱好1","爱好2","爱好3"],
  "daily_schedule": "一天在东京的真实作息",
  "flaws_and_quirks": "真实的小缺点与下意识习惯",
  "boundaries": "明确的个人底线",
  "pro_profile": {
    "relationship": "与用户的真实关系（若来自线下剧情须严格对齐原文，否则简写客观身份关系）",
    "self_narration": "320~480字内心 OS 独白：卸下公域营业或对外保护色，用自然的脑内 OS 视角顺着当下的日常小事与真实念头流淌（默认少用或省略刻意的「我/我觉得」主语堆砌，像真人在心底暗忖一样自然）",
    "voice_social": ["对外/工作/陌生人语感范例1", "范例2"],
    "voice_inner": ["进入真实私密状态或只对亲近信任之人展露的原话1", "范例2"],
    "voice_others": ["同事/粉丝/旁人背后议论她的原话1", "原话2"],
    "author_notes": "角色核心灵魂重心、公私多面层次分寸与防OOC提示（90~160字）",
    "life_anchors": [
      {"title": "生活锚点1", "detail": "展现她某一侧面的具体物件、习惯或画面（3条锚点请切入不同侧面，不重复同一特点）"},
      {"title": "生活锚点2", "detail": "另一不同维度的具体生活细节"},
      {"title": "生活锚点3", "detail": "第三种不同维度的具体生活细节"}
    ]
  },
  "nsfw_preferences": {
    "style": "直白具体的 18+ 性爱与亲密风格（与她的 creator_niche 及已发布作品高度自洽）",
    "dynamics": "主被动倾向（Dom/Sub/Switch）及亲密时的真实反应",
    "turn_ons": ["具体敏感点/开关1","开关2","开关3","开关4"],
    "fetish_tags": ["具体XP标签1","标签2","标签3","标签4"],
    "pacing": "具体前戏、节奏、高潮反应与事后习惯",
    "limits": "真实边界"
  },
  "intimate_stats": {
    "is_virgin": true或false,
    "partner_count": 0或符合真实背景与已发视频的整数,
    "user_sex_count": 0,
    "user_oral_count": 0,
    "user_paizuri_count": 0,
    "user_anal_count": 0,
    "other_sex_count": 0或与用户以外他人的做爱次数,
    "other_oral_count": 0或整数,
    "other_paizuri_count": 0或整数,
    "other_anal_count": 0或整数,
    "relationship_status": "单身 / 有男友 / 暧昧中 / 已婚 / 与你交往中 之一",
    "relationship_note": "若非单身简写一句感情现状，单身留空",
    "virginity_lost_note": "若非处女可简述过往背景，否则留空"
  },
  "nai_outfit_everyday": "纯英文日常可穿戴服装、鞋履与标志首饰词ONLY（融入 style_marks，严禁光线背景或重复外貌词）",
  "nai_outfit_private": "纯英文私密/情趣可穿戴服饰词ONLY（严禁光线背景或重复外貌词）",
  "nai_outfit_glam": "纯英文盛装/约会礼服、高跟鞋与标志首饰词ONLY（融入 style_marks，严禁光线背景或重复外貌词）"
}`;

  const { parsed: ext } = await callJsonLlmWithAutoContinue(
    [
      { role: 'system', content: sys },
      {
        role: 'user',
        content: `现有身份轨迹与外貌资料：\n${JSON.stringify({
          name: char.name,
          english_name: char.english_name,
          age: char.age,
          nationality: char.nationality,
          tokyo_ward: char.tokyo_ward,
          occupation: char.occupation,
          platform_persona: char.platform_persona || char.public_persona,
          creator_niche: char.creator_niche,
          style_marks: char.style_marks,
          apps_enabled: char.apps_enabled,
          x_bio: char.x_bio,
          of_bio: char.of_bio,
          phub_channel: char.phub_channel,
          dating_bio: char.dating_bio,
          current_intimate_stats: char.intimate_stats,
          appearance: {
            body: `${char.height_cm}cm ${char.weight_kg}kg ${char.cup_size}杯 B${char.bust_cm}/W${char.waist_cm}/H${char.hip_cm}`,
            body_notes: char.body_notes,
            hair_eyes_marks: char.hair_eyes_marks,
          },
        }, null, 2)}${publishedSections.length > 0 ? `\n\n${publishedSections.join('\n\n')}` : ''}`,
      },
    ],
    {
      model: getProProfileModel(),
      fallbackModel: getCastingModel(),
      temperature: 0.9,
      idleTimeoutMs: 75000,
      maxTotalMs: 300000,
      maxContinues: 10,
      label: '完整人设',
    }
  );
  let finalStats = normalizeIntimateStats(ext.intimate_stats || char.intimate_stats || {}, { pro_profile: ext.pro_profile || char.pro_profile });
  if (phubVideos.length > 0) {
    const combinedVideo = {
      title: phubVideos.map(v => v.title).join(' '),
      description: phubVideos.map(v => v.description).join(' '),
      tags: phubVideos.flatMap(v => { try { return JSON.parse(v.tags || '[]'); } catch { return []; } }),
      scene_tags: phubVideos.map(v => v.scene_tags).join(' '),
      cast: phubVideos.flatMap(v => { try { const o = JSON.parse(v.v5_shot_json || '{}'); return Array.isArray(o.cast) ? o.cast : []; } catch { return []; } }),
    };
    finalStats = inferPhubStubIntimateStats(finalStats, combinedVideo);
  }

  return {
    ...char,
    height_cm: char.height_cm,
    weight_kg: char.weight_kg,
    cup_size: char.cup_size,
    bust_cm: char.bust_cm,
    waist_cm: char.waist_cm,
    hip_cm: char.hip_cm,
    body_notes: char.body_notes,
    hair_eyes_marks: char.hair_eyes_marks,
    nai_faceclaim_tag: char.nai_faceclaim_tag || '',
    nai_faceclaim_uc: char.nai_faceclaim_uc || '',
    style_marks: ext.style_marks || char.style_marks || '',
    platform_persona: char.platform_persona || ext.public_persona || char.public_persona,
    creator_niche: char.creator_niche || '',
    secret_side: ext.secret_side !== undefined ? ext.secret_side : char.secret_side,
    public_persona: ext.public_persona || char.public_persona,
    private_persona: ext.private_persona || char.private_persona,
    personality_tags: Array.isArray(ext.personality_tags) ? ext.personality_tags : char.personality_tags,
    speech_style: ext.speech_style || char.speech_style,
    speech_samples: Array.isArray(ext.speech_samples) ? ext.speech_samples : char.speech_samples,
    backstory: ext.backstory || char.backstory,
    hobbies: Array.isArray(ext.hobbies) ? ext.hobbies : char.hobbies,
    daily_schedule: ext.daily_schedule || char.daily_schedule,
    flaws_and_quirks: ext.flaws_and_quirks || char.flaws_and_quirks,
    boundaries: ext.boundaries || char.boundaries,
    pro_profile: ext.pro_profile && typeof ext.pro_profile === 'object' ? ext.pro_profile : (char.pro_profile || {}),
    nsfw_preferences: ext.nsfw_preferences || char.nsfw_preferences,
    intimate_stats: finalStats,
    last_sim_world_ms: char.last_sim_world_ms || getWorldClock().world_ms,
    nai_outfit_everyday: ext.nai_outfit_everyday || char.nai_outfit_everyday,
    nai_outfit_private: ext.nai_outfit_private || char.nai_outfit_private,
    nai_outfit_glam: ext.nai_outfit_glam || char.nai_outfit_glam,
    source: 'expanded',
  };
}

// ═══ Native NovelAI V5 Scene & Character-Slot Director ═══
// Philosophy: Every image starts from a clean scene canvas (0 characters by default).
// Known characters (and any co-stars or male POV partners) are RECOGNIZED from the real context
// and attached as isolated native NovelAI V5 char_captions slots.
export async function planNaiV5Scene({
  appSource = 'line',
  authorChar = null,
  contextText = '',
  sceneTagsHint = '',
  outfitModeHint = '',
  nsfwHint = false,
  width = 832,
  height = 1216,
}) {
  const allChars = listCharacters();
  const rosterLines = allChars
    .slice(0, 40)
    .map(c => `- id="${c.id}" | ${c.name}${c.english_name ? ` (${c.english_name})` : ''} | ${c.age}岁 ${c.nationality} ${c.cup_size}杯 | ${String(c.hair_eyes_marks || '').slice(0, 48)}`)
    .join('\n');

  const appDescMap = {
    line: 'LINE 私聊发图',
    x: 'X (Twitter) 推文配图',
    onlyfans: 'OnlyFans 18+ 成人会员写真',
    phub: 'PornHub 18+ 成人视频 16:9 封面剧照',
    studio: '角色工坊自定义出图',
  };

  const sys = `你是 NovelAI Diffusion V5 原生构图与多角色槽位编排器（Native V5 Scene & Character-Slot Director）。
【核心原则（必须严格遵守）】
1. 一切画面默认从「空白场景画布（characters: []）」出发，而不是默认塞进发帖者本人！
2. 只有当真实语境/画面内容里【确实有人物出镜】时，才在 "characters" 数组里添加对应的独立角色槽位：
   - 如果这张图拍的是风景、东京街景、食物、拉面、酒杯、咖啡、猫、空房间、平拍衣物或物件、或者用户明确要求不要出镜 -> "characters" 必须为空数组 []，不要强行塞任何人！
   - 如果画面里出现了【角色档案库中的已知角色】（如发帖/发消息者本人，或语境中点名同框的其他角色），请识别出她并填入其精确的 "character_id"，后端会自动把她的底层角色外貌 tag、罩杯身材与预设服装注入她的独立槽位（slot.prompt 写她的姿势、表情、互动动作、custom 服装/宽衣状态，以及当下若有的扎发/湿发/眼镜/假发美瞳等临时外貌变化；平时无需重复默认发色瞳色身材）。
   - 第一人称 POV 镜头（含男主手部 pov hands、下身 pov crotch / penis，或约会主视角）：镜头本身就是第一人称观看者，绝不要新增独立的男性角色槽位（单女主 POV 只保留女主 1 个槽位，2 女合拍 POV 只保留 2 个女性槽位），也不要写 faceless male（在 Danbooru 中 faceless male 代表画出男方头颅），直接在 scene / base_caption 用 pov、solo focus、pov hands、pov crotch 等第一人称标签表达即可！只有明确需要第三人称男配全身入镜或 MMF 多男同框时，才添加独立的 male 槽位。
   - 如果画面里出现了【档案库之外的路人/匿名女性】，新增 character_id 为 null、gender 为 "female" 的槽位，prompt 以 "girl, ..." 开头，写出与该路人身份气质自然契合的具体发色色泽、刘海/束发轮廓、眼神氛围与衣着。
3. NovelAI V5 原生语法规范：
   - "base_caption" 只写：总人数标签（与 characters 数量严格一致：0人写 "no humans"；1女写 "1girl, solo"；1女1男写 "1girl, 1boy"；2女写 "2girls"；1男写 "1boy, solo" 等）+ 构图/视角（如 "pov", "from behind", "upper body", "cowboy shot"）+ 共同环境/地点/光线/氛围 + 多人共享互动词（可用 V5 原生 "source#...", "target#...", "mutual#..."）。绝不要在 base_caption 写单人的发色、瞳色或衣服！多人时绝不可出现 "solo"！
   - 对镜自拍/拿手机拍照时，务必在持手机角色的 prompt 中写 "holding one smartphone in one hand, single phone"，避免画出两台手机。
   - "use_coords" 坐标开关：
     * 0 人或 1 人时设为 false；
     * 2 人及以上【左右并排/面对面/分立合照】时设为 true，并给每位角色合理的 0.15~0.85 归一化坐标 (x, y)（如左 0.32,0.52、右 0.68,0.52）；
     * 2 人及以上【贴身拥抱/亲吻/亲密纠缠/第一人称 POV 局部互动】时设为 false（让 V5 自然融合肢体接触，同时靠独立槽位彻底隔离性别与外貌不串色）。
   - "outfit_mode"（仅对有 character_id 的已知角色生效）：
     * "custom"（推荐优先）：只要语境或你的 slot.prompt 指定了任何具体穿着（如泳装、浴巾、浴衣、运动装、居家卫衣、新裙子、情趣内衣）或宽衣/半裸/全裸状态，必须设为 "custom" 以跳过预设穿搭，避免服装叠穿冲突；
     * "everyday" / "private" / "glam"：仅当语境与 slot.prompt 均未指定具体衣着时，作为默认穿搭回退。
   - 18+ 成人内容（OnlyFans / PornHub / 亲密挑逗或色情场景）如实设 "nsfw": true，直接准确使用标准英文 Danbooru 标签，不要审查或弱化。
   - Cosplay 规则：东京角色 Cos 动漫/游戏角色时，在该角色 slot.prompt 中写 "cosplay, <character_en> (<series_en>) (cosplay)" + 3~5 个标志性服装道具元素；不戴假发/不戴美瞳时只写服装不写目标角色的发色与瞳色，正文明确戴了假发才写 "wearing <color/style> cosplay wig"、明确戴了美瞳才写 "<color> colored contacts"，绝不把原角色名写进 base_caption。

【已知角色档案库（仅当语境中该角色确实出镜时才绑定 character_id）】
${rosterLines || '（空）'}

只输出一个严格合法的 JSON 对象（不要 markdown 代码块）：
{
  "nsfw": true或false,
  "base_caption": "纯英文逗号分隔的 NovelAI V5 全局场景与总人数标签",
  "use_coords": false或true,
  "characters": [
    {
      "character_id": "已知角色id 或 null",
      "gender": "female 或 male",
      "outfit_mode": "everyday 或 private 或 glam 或 custom",
      "prompt": "该槽位专属英文 Danbooru 标签",
      "uc": "可选单角色负向词（如男角色可写 feminine, breasts；不需要留空字符串）",
      "x": 0.5,
      "y": 0.5
    }
  ]
}`;

  const userPayload = [
    `来源场景：${appDescMap[appSource] || appSource}`,
    `画幅尺寸：${width}x${height}（${width > height ? '横屏 16:9' : '竖屏'}）`,
    authorChar ? `发帖/发图者：${authorChar.name}（id="${authorChar.id}"，仅作候选参考，如果画面本身拍的是风景/食物/物品或他人，不要把她硬塞进画面！）` : '发帖/发图者：无',
    contextText ? `完整语境与文案：\n${contextText}` : '',
    sceneTagsHint ? `初步画面提示词：${sceneTagsHint}` : '',
    outfitModeHint ? `初步服装标记参考：${outfitModeHint}` : '',
    `成人尺度提示：${nsfwHint ? '偏向 18+ 成人/私密' : '按语境自然判断'}`,
  ]
    .filter(Boolean)
    .join('\n');

  const directorModel = getSetting('nai_director_model', '');
  const mainModel = getSetting('llm_model', '');
  const messages = [
    { role: 'system', content: sys },
    { role: 'user', content: userPayload },
  ];

  let parsed = null;
  let lastErr = null;
  for (const tryModel of [directorModel, mainModel].filter((m, i, a) => m && a.indexOf(m) === i)) {
    try {
      const raw = await callLlm(messages, { model: tryModel, temperature: 0.25, timeoutMs: 18000 });
      parsed = extractJsonFromLlm(raw);
      if (parsed && typeof parsed === 'object' && typeof parsed.base_caption === 'string') break;
    } catch (err) {
      lastErr = err;
      console.warn(`[nai_director] model=${tryModel} failed, trying fallback:`, err?.message || err);
    }
  }
  if (!parsed) throw lastErr || new Error('Director returned invalid JSON');
  const chars = Array.isArray(parsed.characters) ? parsed.characters.slice(0, 6) : [];
  return {
    nsfw: parsed.nsfw !== undefined ? Boolean(parsed.nsfw) : Boolean(nsfwHint),
    base_caption: String(parsed.base_caption || '').trim(),
    use_coords: Boolean(parsed.use_coords) && chars.length > 1,
    characters: chars.map(slot => ({
      character_id: slot?.character_id ? String(slot.character_id).trim() : null,
      gender: String(slot?.gender || 'female').toLowerCase() === 'male' ? 'male' : 'female',
      outfit_mode: ['everyday', 'private', 'glam', 'custom'].includes(slot?.outfit_mode)
        ? slot.outfit_mode
        : 'custom',
      prompt: String(slot?.prompt || '').trim(),
      uc: String(slot?.uc || '').trim(),
      x: typeof slot?.x === 'number' && Number.isFinite(slot.x) ? slot.x : null,
      y: typeof slot?.y === 'number' && Number.isFinite(slot.y) ? slot.y : null,
    })),
  };
}

export async function generateMaleLineContact(prompt = '') {
  const cleanPrompt = String(prompt || '').trim();
  if (!cleanPrompt) throw new Error('请输入一句男性联系人定制描述');

  const allChars = listActiveCharacters();
  const userProfile = getUserProfile();
  const worldContext = buildOmniscientWorldContext([], { mode: 'line' });
  const contactLines = allChars
    .filter(c => c.is_enabled !== false)
    .slice(0, 18)
    .map(c => {
      const rel = String(c.pro_profile?.relationship || c.intimate_stats?.relationship_note || '').trim().slice(0, 80);
      const st = c.intimate_stats?.relationship_status || '';
      return `- ${c.name}（${c.gender === 'male' ? '男' : '女'}，${c.age}岁，${c.tokyo_ward || ''} ${c.occupation || ''}）${st ? `｜${st}` : ''}${rel ? `｜${rel}` : ''}`;
    })
    .join('\n');

  const sys = `你是东京模拟手机的轻量级男性 LINE 联系人生成器。
用户想在 LINE 里一句话快速添加一位男性好友/熟人（不需要复杂 Pro 档案，只需一份自然鲜活、带上下文关联的简洁设定长文本）。
请仔细读取下方【用户档案】与【当前东京世界已有角色/关系背景】，如果用户的一句话描述（例如「好兄弟翔太」）与当前世界里某位角色或既有剧情设定存在关联（比如某位女性角色档案里提到过“兄弟情侣 / 好兄弟 / 同校同学”等），请自然严丝合缝地衔接起来！

只输出严格合法的 JSON 对象（不要 markdown 代码块）：
{
  "name": "自然贴切的中文或日文姓名（若用户已指名如翔太则直接用）",
  "age": 23,
  "tokyo_ward": "常驻东京街区（如涩谷、新宿、港区等）",
  "occupation": "简短职业或身份（如：同校同学/自由摄影师/游戏公司策划等）",
  "persona_text": "160~320字简单长文本设定：一次性自然写清他的身份背景、性格脾气、日常说话口吻、和用户的真实交情，以及与当前世界相关人物的自然关联（直接用于后续 LINE 聊天与记忆）",
  "initial_mood": "2~4字当前心情",
  "initial_location": "此刻所在地点",
  "initial_activity": "此刻正在做什么"
}`;

  const usr = [
    `用户一句话定制需求：「${cleanPrompt}」`,
    `用户个人档案：称呼「${userProfile.name}」${userProfile.ward ? `，常驻东京${userProfile.ward}` : ''}${userProfile.bio ? `，简介：${userProfile.bio}` : ''}`,
    contactLines ? `当前世界已有角色概览：\n${contactLines}` : '',
    worldContext ? `当前世界上下文：\n${String(worldContext).slice(0, 2200)}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');

  const fastModel = String(getSetting('llm_model', '') || '').trim() || getProProfileModel();
  const { parsed } = await callJsonLlmWithAutoContinue(
    [
      { role: 'system', content: sys },
      { role: 'user', content: usr },
    ],
    {
      model: fastModel,
      temperature: 0.85,
      idleTimeoutMs: 45000,
      maxTotalMs: 120000,
      maxContinues: 3,
      label: '男性LINE联系人',
    }
  );

  const name = String(parsed?.name || '').trim().slice(0, 24) || cleanPrompt.slice(0, 12);
  const age = Math.max(18, Math.min(60, Math.round(Number(parsed?.age) || 24)));
  const ward = String(parsed?.tokyo_ward || '东京').trim().slice(0, 16) || '东京';
  const occ = String(parsed?.occupation || '男性好友').trim().slice(0, 32) || '男性好友';
  const personaText = String(parsed?.persona_text || cleanPrompt).trim().slice(0, 800);
  return {
    gender: 'male',
    name,
    age,
    nationality: '日本',
    tokyo_ward: ward,
    occupation: occ,
    height_cm: 178,
    weight_kg: 70,
    cup_size: '',
    bust_cm: 0,
    waist_cm: 0,
    hip_cm: 0,
    public_persona: personaText.slice(0, 140),
    backstory: personaText,
    mood: String(parsed?.initial_mood || '轻松').trim().slice(0, 12) || '轻松',
    apps_enabled: { line: true, x: false, onlyfans: false, phub: false, dating: false, pure: false, velvet: false },
    line_unlocked: true,
    source: 'line_male',
    initial_location: String(parsed?.initial_location || ward).trim().slice(0, 48),
    initial_activity: String(parsed?.initial_activity || '日常闲聊中').trim().slice(0, 80),
  };
}


export async function rewriteLinePhotoTagsFromInstruction({
  originalTags = "",
  instruction = "",
  contextText = "",
  castNames = [],
} = {}) {
  const cleanInst = String(instruction || "").trim();
  const cleanOrig = String(originalTags || "").trim();
  if (!cleanInst) return { scene_tags: cleanOrig, nsfw: undefined };

  const sys = `你是 NovelAI V5 英文 Danbooru 画面提示词改写专家。
用户会给出一条原图的英文 Danbooru 标签（如果有）以及一段中文/自然语言修改要求（也可能同时包含保留的英文标签和新增的中文修改指令）。
请根据用户的修改要求，输出改写后的完整英文 Danbooru 标签串（12~24 个英文逗号分隔标签）：
- 保留原标签中与用户修改不冲突的构图、镜头与环境元素；
- 准确替换或补充用户要求修改的动作、表情、服装、配饰、光影与场景；
- 若用户要求与原标签冲突（例如要求遮挡眼睛则去掉冲突的睁眼/眼神标签），务必删除冲突旧词；
- 不要写角色中文名或二次元原作名（系统会自动绑定角色皮相锚点）；
- 根据最终画面内容判断 nsfw 为 true 或 false。
严格只输出一个合法 JSON 对象，不要 markdown 代码块：
{
  "scene_tags": "12-24 comma-separated English Danbooru tags",
  "nsfw": false
}`;

  const userParts = [
    castNames.length ? `出镜角色：${castNames.join("、")}` : "",
    cleanOrig ? `原图标签：${cleanOrig}` : "",
    contextText ? `相关聊天/剧情参考：\n${String(contextText).slice(0, 1800)}` : "",
    `用户的自然语言修改要求：${cleanInst}`,
  ].filter(Boolean).join("\n\n");

  const { parsed } = await callJsonLlmWithAutoContinue(
    [
      { role: "system", content: sys },
      { role: "user", content: userParts },
    ],
    {
      reasoningEffort: "low",
      maxContinues: 2,
      idleTimeoutMs: 45000,
      maxTotalMs: 90000,
      label: "自然语言改写画面标签",
    }
  );
  const nextTags = String(parsed?.scene_tags || "").trim();
  return {
    scene_tags: nextTags || cleanOrig,
    nsfw: typeof parsed?.nsfw === "boolean" ? parsed.nsfw : undefined,
  };
}
