import { describeUser, getUserProfile, userNameInMemory } from './user_profile.js';
import { v4 as uuidv4 } from 'uuid';
import { applyLiveStatePatch, LIVE_STATE_HOURS, liveStateAgeHours, liveStateAt, liveStateFieldWorldMs } from './live_state.js';
import { db, getSetting, setSetting, getCharacter, listCharacters, listActiveCharacters, upsertCharacter } from './db.js';
import { callLlm, extractJsonFromLlm, getProProfileModel, polishLineBubbles } from './ai_service.js';
import { visibleOfflineTurns } from './offline_compression.js';
import { formatChatTimestampTag, getWorldClock } from './world_clock.js';
import { formatRelativeWorldGap, formatWorldTime, parseIsoLocalToWorldMs, worldTimeFromParts } from './world_time.js';

// Preserve the public engine API for existing callers.
export { formatChatTimestampTag, getWorldClock, resolvePostWorldTimeMs, touchWorldClockHeartbeat, updateWorldClock } from './world_clock.js';
export { formatRelativeWorldGap, formatWorldTime } from './world_time.js';

export const VALID_CHAT_CHANNELS = ['line', 'x', 'x_alt', 'onlyfans', 'phub', 'dating', 'pure', 'velvet'];

export const CHAT_CHANNEL_LABELS = {
  line: 'LINE 私人聊天',
  x: 'X 私信',
  x_alt: 'X 私密小号私信',
  onlyfans: 'OnlyFans 私信',
  phub: 'PornHub 站内私信',
  dating: 'Tinder 配对聊天',
  pure: 'Pure 匿名闪约私信',
  velvet: 'Velvet 预约私信',
};

export function parseChatChannel(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.trim().toLowerCase();
  if (s === 'of') return 'onlyfans';
  if (s === 'pornhub') return 'phub';
  if (s === 'tinder' || s === 'spark') return 'dating';
  return VALID_CHAT_CHANNELS.includes(s) ? s : null;
}

// Legacy chat requests default to LINE. A model-generated contact must never do so.
export function normalizeChatChannel(raw) {
  return parseChatChannel(raw) ?? 'line';
}

export function isChannelIdentityLinked(char, channel) {
  if (!char) return false;
  const ch = normalizeChatChannel(channel);
  if (ch === 'line') return true;
  const linked = Array.isArray(char.linked_channels) ? char.linked_channels : [];
  return linked.includes(ch);
}

export function getUserMemoryLabel() {
  return userNameInMemory() || '他';
}

export function getUserMemoryPromptRule() {
  const raw = userNameInMemory();
  return raw
    ? `称呼男主为「${raw}」或「他」，严禁出现「用户」二字，严禁在记忆里用「你」称呼男主`
    : `称呼男主为「他」（若上下文出现男主真名可用真名），严禁出现「用户」二字，严禁在记忆里用「你」称呼男主`;
}

function makeContactSafeSlug(c) {
  const base = String(c?.english_name || c?.id || 'tokyo')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 18);
  return base || `tokyo_${Math.floor(1000 + Math.random() * 8999)}`;
}

export function grantPlatformContact(charId, rawPlatform, { fromChannel = '', note = '', worldTimeMs = 0 } = {}) {
  const p = parseChatChannel(rawPlatform);
  if (!p) return null;
  const isOffline = String(fromChannel || '').trim().toLowerCase() === 'offline';
  const src = isOffline ? 'offline' : parseChatChannel(fromChannel);
  if (fromChannel && !src) return null;
  const char = getCharacter(charId);
  if (!char) return null;
  const slug = makeContactSafeSlug(char);

  const curApps = { ...(char.apps_enabled || {}), line: true };
  const linked = new Set(Array.isArray(char.linked_channels) ? char.linked_channels : []);
  if (isOffline || src === 'line' || p === 'line' || (src && linked.has(src)) || linked.has(p)) {
    linked.add('line');
    if (src && src !== 'offline') linked.add(src);
    linked.add(p);
  }

  let newlyUnlocked = false;
  const patch = { id: char.id };
  let labelZh = CHAT_CHANNEL_LABELS[p] || p;

  if (p === 'line') {
    labelZh = '私人 LINE';
    if (!char.line_unlocked) newlyUnlocked = true;
    patch.line_unlocked = true;
    patch.is_locked = true;
  } else if (p === 'x_alt') {
    labelZh = 'X 私密小号';
    curApps.x = true;
    if (!char.alt_unlocked) newlyUnlocked = true;
    patch.alt_unlocked = true;
    patch.x_alt_handle = char.x_alt_handle || `@${slug}_priv`;
    patch.x_alt_display_name = char.x_alt_display_name || `${char.name}（里）`;
  } else if (p === 'x') {
    labelZh = 'X 主号';
    if (!curApps.x) newlyUnlocked = true;
    curApps.x = true;
    patch.x_handle = char.x_handle || `@${slug}`;
    patch.x_display_name = char.x_display_name || char.name;
  } else if (p === 'onlyfans') {
    labelZh = 'OnlyFans';
    if (!curApps.onlyfans) newlyUnlocked = true;
    curApps.onlyfans = true;
    patch.of_handle = char.of_handle || `@of_${slug}`;
    if (!char.of_price_usd) patch.of_price_usd = 14.99;
  } else if (p === 'phub') {
    labelZh = 'PornHub 频道';
    if (!curApps.phub) newlyUnlocked = true;
    curApps.phub = true;
    patch.phub_channel = char.phub_channel || `${char.english_name || char.name} Official`;
  } else if (p === 'velvet') {
    labelZh = 'Velvet 主页';
    if (!curApps.velvet || !char.velvet_available) newlyUnlocked = true;
    curApps.velvet = true;
    patch.velvet_available = true;
    if (!char.velvet_rate_jpy) patch.velvet_rate_jpy = 25000;
  } else if (p === 'dating') {
    labelZh = 'Tinder';
    if (!curApps.dating || char.dating_status !== 'matched') newlyUnlocked = true;
    curApps.dating = true;
    patch.dating_status = 'matched';
  } else if (p === 'pure') {
    labelZh = 'Pure 闪约号';
    if (!curApps.pure) newlyUnlocked = true;
    curApps.pure = true;
  }

  patch.apps_enabled = curApps;
  patch.linked_channels = [...linked];
  const updated = upsertCharacter(patch);

  if (newlyUnlocked || note) {
    try {
      const viaLabel = isOffline ? '线下当面' : (CHAT_CHANNEL_LABELS[src] || src || '私聊');
      const userLabel = getUserMemoryLabel();
      recordCharacterMemory({
        characterId: char.id,
        source: isOffline ? 'offline' : (src || 'line'),
        kind: 'event',
        importance: 4,
        summary: `我在${viaLabel}把自己的 ${labelZh} 联系方式给了${userLabel}${note ? `（附言：${String(note).slice(0, 48)}）` : ''}`,
        worldTimeMs: worldTimeMs || undefined,
      });
    } catch {}
  }

  return { character: updated, platform: p, labelZh, newlyUnlocked };
}

export function linkCharacterChannelsOnFaceToFace(charId, extraChannels = []) {
  const char = getCharacter(charId);
  if (!char) return null;
  const activeMsgChannels = db
    .prepare("SELECT DISTINCT COALESCE(channel, 'line') as ch FROM line_messages WHERE character_id = ?")
    .all(charId)
    .map(r => normalizeChatChannel(r.ch));
  const merged = new Set([
    ...(Array.isArray(char.linked_channels) ? char.linked_channels : []),
    ...activeMsgChannels,
    ...extraChannels.map(normalizeChatChannel),
  ]);
  if (char.line_unlocked) merged.add('line');
  if (merged.size === (Array.isArray(char.linked_channels) ? char.linked_channels.length : 0)) {
    return char;
  }
  return upsertCharacter({ id: char.id, linked_channels: [...merged] });
}

// ═══════════════════════════════════════════════════════════════
// 2. CHARACTER COGNITIVE STATE & TIMESTAMPED EPISODIC MEMORIES
//    Shared brain across LINE chat, X posts/comments, OnlyFans,
//    PornHub, Tinder, Velvet, and upcoming Offline World!
// ═══════════════════════════════════════════════════════════════

export function getCharacterState(charOrId) {
  const char = typeof charOrId === 'string' ? getCharacter(charOrId) : charOrId;
  const raw = char?.character_state && typeof char.character_state === 'object' ? char.character_state : {};
  const rawImpression = String(raw.user_impression || '').trim();
  const legacyFacts = Array.isArray(raw.known_user_facts)
    ? raw.known_user_facts
        .map(s => String(s || '').trim())
        .filter(s => s && !/今晚|昨晚|刚才|昨天|前天|明早|\d+月\d+日/.test(s))
    : [];
  const userImpression = rawImpression || legacyFacts.slice(-2).join('；').slice(0, 180);
  return {
    current_location: String(raw.current_location || ''),
    current_activity: String(raw.current_activity || ''),
    current_outfit: String(raw.current_outfit || ''),
    recent_experience: String(raw.recent_experience || ''),
    inner_thought: String(raw.inner_thought || ''),
    user_impression: userImpression,
    mental_imprints: Array.isArray(raw.mental_imprints) ? raw.mental_imprints.map(String).filter(Boolean).slice(0, 8) : [],
    known_user_facts: userImpression ? [userImpression] : [],
    active_promises: pruneExpiredPromises(
      Array.isArray(raw.active_promises)
        ? raw.active_promises
            .slice(0, 10)
            .map(p =>
              typeof p === 'string'
                ? { content: p.trim(), world_time: '', status: '待兑现' }
                : {
                    content: String(p?.content || '').trim(),
                    world_time: String(p?.target_time ?? p?.world_time ?? '').trim(),
                    status: String(p?.status || '待兑现').trim(),
                  }
            )
            .filter(p => p.content && p.status !== '已完成' && p.status !== '已取消')
        : []
    ),
    peer_ties: Array.isArray(raw.peer_ties)
      ? raw.peer_ties
          .slice(0, 16)
          .map(t => ({
            char_id: String(t?.char_id || '').trim(),
            name: String(t?.name || '').trim(),
            stage: String(t?.stage || '网友认识').trim().slice(0, 28),
            note: String(t?.note || '').trim().slice(0, 110),
            updated_at: String(t?.updated_at || '').trim(),
          }))
          .filter(t => t.char_id && t.name)
      : [],
    last_compressed_msg_at: Number(raw.last_compressed_msg_at) || 0,
    state_world_ms: Number(raw.state_world_ms) || 0,
    state_field_ms:
      raw.state_field_ms && typeof raw.state_field_ms === 'object' && !Array.isArray(raw.state_field_ms)
        ? { ...raw.state_field_ms }
        : {},
  };
}

export function getCharacterStateFieldWorldMs(charOrId, fieldKey, stInput = null) {
  return liveStateFieldWorldMs(stInput ?? getCharacterState(charOrId), fieldKey);
}

export function formatCharacterMoodLine(char, wcInput = null) {
  if (!char?.mood) return '';
  const wc = wcInput || getWorldClock();
  const st = getCharacterState(char);
  const refMs = Math.max(
    getCharacterStateFieldWorldMs(char, 'inner_thought', st),
    getCharacterStateFieldWorldMs(char, 'current_location', st),
    Number(char.last_sim_world_ms) || 0
  );
  if (refMs > 0 && wc.world_ms - refMs > 14 * 3600_000) {
    const gap = formatRelativeWorldGap(refMs, wc.world_ms) || '较早前';
    return `- 上次记录心情（${gap}）：${char.mood}（现已过去 ${gap}，请按当前时段与日常处境自然平复或切换心情，不必停留在当时的瞬时情绪）`;
  }
  return `- 当前心情：${char.mood}`;
}

function normalizePromiseText(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '');
}

function extractPromiseTimeAnchors(text) {
  let s = String(text || '');
  const cnMap = { 零: '0', 一: '1', 二: '2', 两: '2', 三: '3', 四: '4', 五: '5', 六: '6', 七: '7', 八: '8', 九: '9' };
  s = s.replace(/十([一二三四五六七八九])/g, (_, d) => '1' + cnMap[d]);
  s = s.replace(/([一二两])十([一二三四五六七八九])?/g, (_, a, b) => cnMap[a] + (b ? cnMap[b] : '0'));
  s = s.replace(/十/g, '10');
  s = s.replace(/[零一二两三四五六七八九]/g, ch => cnMap[ch] || ch);

  const dayTokens = new Set();
  for (const m of s.matchAll(/(今天|今日|今晚|今夜|明天|明日|明晚|后天|大后天|周末|周[1-7日天]|星期[1-7日天]|\d{1,2}月\d{1,2}[日号])/g)) {
    let tok = m[1];
    if (tok === '今日') tok = '今天';
    if (tok === '今夜') tok = '今晚';
    if (tok === '明日') tok = '明天';
    dayTokens.add(tok);
  }
  const timeTokens = new Set();
  for (const m of s.matchAll(/(\d{1,2})\s*[:：点时]\s*(半|\d{1,2})?/g)) {
    let h = Number(m[1]);
    if (!Number.isFinite(h) || h > 24) continue;
    if (h >= 13 && h <= 23) h -= 12;
    const min = m[2] === '半' ? '30' : m[2] ? String(Number(m[2])).padStart(2, '0') : '00';
    timeTokens.add(`${h}:${min}`);
  }
  return { dayTokens, timeTokens };
}

function promiseBigramDice(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const setA = new Set();
  for (let i = 0; i < a.length - 1; i++) setA.add(a.slice(i, i + 2));
  let inter = 0;
  const setB = new Set();
  for (let i = 0; i < b.length - 1; i++) {
    const bg = b.slice(i, i + 2);
    if (!setB.has(bg)) {
      setB.add(bg);
      if (setA.has(bg)) inter++;
    }
  }
  return (2 * inter) / (setA.size + setB.size);
}

export function isSamePromiseIntent(existingContent, newContent) {
  const a = normalizePromiseText(existingContent);
  const b = normalizePromiseText(newContent);
  if (!a || !b) return false;
  if (a === b || a.includes(b) || b.includes(a)) return true;

  const ta = extractPromiseTimeAnchors(existingContent);
  const tb = extractPromiseTimeAnchors(newContent);
  const sharedDay = [...ta.dayTokens].some(d => tb.dayTokens.has(d));
  const conflictDay = ta.dayTokens.size > 0 && tb.dayTokens.size > 0 && !sharedDay;
  if (conflictDay) return false;

  const sharedTime = [...ta.timeTokens].some(t => tb.timeTokens.has(t));
  const conflictTime = ta.timeTokens.size > 0 && tb.timeTokens.size > 0 && !sharedTime;
  if (conflictTime) return false;

  if (promiseBigramDice(a, b) >= 0.5) return true;

  const meetRe = /(见面|约会|预约|赴约|velvet|酒店|上门|出门|陪|一起)/i;
  if (sharedDay && sharedTime) return true;
  if (sharedTime && meetRe.test(existingContent) && meetRe.test(newContent)) return true;
  return false;
}

function convertCnNumbers(str) {
  let s = String(str || '');
  const cnMap = { 零: '0', 一: '1', 二: '2', 两: '2', 三: '3', 四: '4', 五: '5', 六: '6', 七: '7', 八: '8', 九: '9' };
  s = s.replace(/十([一二三四五六七八九])/g, (_, d) => '1' + cnMap[d]);
  s = s.replace(/([一二两三四五])十([一二三四五六七八九])?/g, (_, a, b) => cnMap[a] + (b ? cnMap[b] : '0'));
  s = s.replace(/十/g, '10');
  s = s.replace(/[零一二两三四五六七八九]/g, ch => cnMap[ch] || ch);
  return s;
}

export function inferPromiseTargetLabel(content, baseWc = null) {
  const raw = String(content || '').trim();
  if (!raw) return '';
  const wc = baseWc || getWorldClock();
  const headClause = raw.split(/[；;。！!\n]/)[0] || raw;
  const norm = convertCnNumbers(headClause);
  const pad = n => String(n).padStart(2, '0');

  let targetDateMs = 0;
  const isoDate = norm.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  const mdDate = !isoDate && norm.match(/(\d{1,2})月(\d{1,2})[日号]?/);
  const curDow = new Date(wc.world_ms).getUTCDay(); // 0=Sun..6=Sat
  const baseMidnightMs = Date.UTC(wc.year, wc.month - 1, wc.day, 0, 0, 0);

  if (isoDate) {
    targetDateMs = worldTimeFromParts(...isoDate.slice(1).map(Number));
  } else if (mdDate) {
    const mo = Number(mdDate[1]);
    const dy = Number(mdDate[2]);
    if (mo >= 1 && mo <= 12 && dy >= 1 && dy <= 31) {
      const yr = wc.year + (mo < wc.month - 6 ? 1 : mo > wc.month + 6 ? -1 : 0);
      targetDateMs = worldTimeFromParts(yr, mo, dy);
    }
  } else if (/(今天|今日|今晚|今夜)/.test(headClause)) {
    targetDateMs = baseMidnightMs;
  } else if (/(明天|明日|明早|明晚)/.test(headClause)) {
    targetDateMs = baseMidnightMs + 86_400_000;
  } else if (/大后天/.test(headClause)) {
    targetDateMs = baseMidnightMs + 3 * 86_400_000;
  } else if (/后天/.test(headClause)) {
    targetDateMs = baseMidnightMs + 2 * 86_400_000;
  } else if (/下周末/.test(headClause)) {
    const daysToNextSat = curDow === 0 ? 6 : (6 - curDow) + 7;
    targetDateMs = baseMidnightMs + daysToNextSat * 86_400_000;
  } else if (/(本周末|这周末|周末)/.test(headClause) && !/每周末/.test(headClause)) {
    const daysToSat = curDow === 6 ? 0 : curDow === 0 ? 0 : 6 - curDow;
    targetDateMs = baseMidnightMs + daysToSat * 86_400_000;
  } else {
    const wkMatch = headClause.match(/(?<!每)(下|本|这)?(?:周|星期|礼拜)([一二三四五六日天])/);
    if (wkMatch) {
      const dowMap = { 日: 0, 天: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6 };
      const targetDow = dowMap[wkMatch[2]];
      if (targetDow !== undefined) {
        let delta;
        if (wkMatch[1] === '下') {
          const isoCur = curDow === 0 ? 7 : curDow;
          const isoTarget = targetDow === 0 ? 7 : targetDow;
          delta = (7 - isoCur) + isoTarget;
          if (delta <= 0) delta += 7;
        } else {
          delta = (targetDow - curDow + 7) % 7;
          if (delta === 0) delta = 7;
        }
        targetDateMs = baseMidnightMs + delta * 86_400_000;
      }
    }
  }

  let timeStr = '';
  const tmMatch = norm.match(/(凌晨|早上|清晨|上午|中午|下午|傍晚|晚上|夜里|深夜)?\s*(\d{1,2})\s*[:：点时]\s*(半|\d{1,2})?/);
  if (tmMatch) {
    let h = Number(tmMatch[2]);
    const min = tmMatch[3] === '半' ? 30 : tmMatch[3] ? Number(tmMatch[3]) : 0;
    if (Number.isFinite(h) && h >= 0 && h <= 24 && min >= 0 && min < 60) {
      const p = tmMatch[1] || '';
      if (['下午', '傍晚', '晚上', '夜里'].includes(p) && h >= 1 && h <= 11) h += 12;
      else if (p === '中午' && h >= 1 && h <= 3) h += 12;
      else if (['凌晨', '深夜'].includes(p) && h === 12) h = 0;
      else if (!p && /(今晚|今夜|明晚)/.test(headClause) && h >= 6 && h <= 11) h += 12;
      if (h === 24) h = 0;
      timeStr = `${pad(h)}:${pad(min)}`;
    }
  }

  if (targetDateMs > 0) {
    const fmt = formatWorldTime(targetDateMs);
    const suffix = /(?:此后|之后|往后).*(?:每|都)/.test(raw) ? ' 起' : '';
    if (timeStr) return `${fmt.date_str} ${fmt.weekday_str} ${timeStr}${suffix}`;
    const periodHint = /(今晚|今夜|明晚|晚上|夜里)/.test(headClause)
      ? ' 晚'
      : /(早上|清晨|明早)/.test(headClause)
        ? ' 早'
        : /(下午)/.test(headClause)
          ? ' 下午'
          : '';
    return `${fmt.date_str} ${fmt.weekday_str}${periodHint}${suffix}`;
  }

  const recurMatch = raw.match(/(每(?:天|日|晚|周末|周[一二三四五六日天、和与及\s]{1,8})(?:早上|上午|中午|下午|傍晚|晚上|下班)?)/);
  if (recurMatch) return recurMatch[1].trim().slice(0, 24);
  return '';
}

function sanitizePromiseTargetTime(rawTargetTime, content, baseWc = null) {
  const wc = baseWc || getWorldClock();
  const given = String(rawTargetTime || '').trim();
  const inferred = inferPromiseTargetLabel(content, wc);
  if (!given) return inferred;
  // Guard against callers/models accidentally echoing the current clock timestamp instead of the appointment's target time
  const sameAsNow =
    given === wc.short_label ||
    given === wc.iso_local ||
    (given.includes(wc.date_str) && given.includes(wc.time_str) && !/(现在|马上|立刻|一会儿)/.test(String(content || '')));
  if (sameAsNow) return inferred;
  return given.slice(0, 40);
}

export function pruneExpiredPromises(list, nowWorldMs = 0) {
  const arr = Array.isArray(list) ? list : [];
  if (!arr.length) return [];
  let nowMs = Number(nowWorldMs);
  if (!(nowMs > 0)) {
    try {
      nowMs = getWorldClock().world_ms;
    } catch {
      return arr;
    }
  }
  const nowFmt = formatWorldTime(nowMs);
  const recurringRe = /(每|常|此后|以后|将来|平时|长期|随时|起$)/;

  return arr.filter(p => {
    if (!p || !p.content) return false;
    const wt = String(p.world_time || '').trim();
    if (!wt) return true;
    if (recurringRe.test(wt) || recurringRe.test(p.content)) return true;

    let yr = 0, mo = 0, dy = 0, hh = 23, mm = 59;
    const iso = wt.match(/(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s]+(\d{1,2}):(\d{2}))?/);
    const md = !iso && wt.match(/(\d{1,2})月(\d{1,2})[日号]?(?:[^\d]*(\d{1,2}):(\d{2}))?/);
    if (iso) {
      yr = Number(iso[1]);
      mo = Number(iso[2]);
      dy = Number(iso[3]);
      if (iso[4] !== undefined) {
        hh = Number(iso[4]);
        mm = Number(iso[5]);
      }
    } else if (md) {
      mo = Number(md[1]);
      dy = Number(md[2]);
      yr = nowFmt.year + (mo < nowFmt.month - 6 ? 1 : mo > nowFmt.month + 6 ? -1 : 0);
      if (md[3] !== undefined) {
        hh = Number(md[3]);
        mm = Number(md[4]);
      }
    } else {
      return true;
    }
    if (mo < 1 || mo > 12 || dy < 1 || dy > 31) return true;
    const dueMs = Date.UTC(yr, mo - 1, dy, hh, mm, 0);
    // Give a generous 24h grace window past the target time before auto-retiring a one-off appointment
    return nowMs <= dueMs + 24 * 3600_000;
  });
}

function promiseBigramContainment(haystackNorm, needleNorm) {
  if (!haystackNorm || !needleNorm || needleNorm.length < 2 || haystackNorm.length < 2) return 0;
  const hay = new Set();
  for (let i = 0; i < haystackNorm.length - 1; i++) hay.add(haystackNorm.slice(i, i + 2));
  const total = needleNorm.length - 1;
  let hit = 0;
  for (let i = 0; i < total; i++) {
    if (hay.has(needleNorm.slice(i, i + 2))) hit++;
  }
  return hit / total;
}

export function isPromiseFulfilledBy(promiseObj, rawHint) {
  const content = String(typeof promiseObj === 'string' ? promiseObj : promiseObj?.content || '').trim();
  const worldTime = String(typeof promiseObj === 'object' ? promiseObj?.world_time || '' : '').trim();
  const hint = String(typeof rawHint === 'string' ? rawHint : rawHint?.content || '').trim();
  if (!content || !hint) return false;

  const normContent = normalizePromiseText(`${worldTime} ${content}`);
  const normPureContent = normalizePromiseText(content);
  const normHint = normalizePromiseText(hint);
  if (!normPureContent || !normHint || normHint.length < 2) return false;

  if (normPureContent.includes(normHint) || normHint.includes(normPureContent) || normContent.includes(normHint)) {
    return true;
  }
  if (isSamePromiseIntent(content, hint)) return true;
  if (normHint.length >= 4 && promiseBigramContainment(normContent, normHint) >= 0.55) return true;
  if (promiseBigramDice(normPureContent, normHint) >= 0.36) return true;
  return false;
}

export function removeFulfilledPromises(list, fulfilledHints = [], { venueParts = [] } = {}) {
  const arr = Array.isArray(list) ? list : [];
  if (!arr.length) return [];
  const hints = (Array.isArray(fulfilledHints) ? fulfilledHints : [fulfilledHints])
    .map(x => String(typeof x === 'string' ? x : x?.content || '').trim())
    .filter(Boolean);
  const cleanVenueParts = (Array.isArray(venueParts) ? venueParts : [])
    .map(s => String(s || '').trim().toLowerCase())
    .filter(s => s.length >= 2);
  if (!hints.length && !cleanVenueParts.length) return arr.slice();

  return arr.filter(p => {
    const low = String(p?.content || '').toLowerCase();
    if (cleanVenueParts.length && low.includes('velvet') && cleanVenueParts.some(part => low.includes(part))) {
      return false;
    }
    if (hints.some(h => isPromiseFulfilledBy(p, h))) {
      return false;
    }
    return true;
  });
}

export function mergeActivePromise(list, contentOrObj, worldTime = '') {
  const arr = Array.isArray(list) ? list.slice() : [];
  const rawContent = typeof contentOrObj === 'object' && contentOrObj !== null ? contentOrObj.content : contentOrObj;
  const rawTarget =
    typeof contentOrObj === 'object' && contentOrObj !== null
      ? contentOrObj.target_time ?? contentOrObj.world_time ?? worldTime
      : worldTime;
  const trimmed = String(rawContent || '').trim().slice(0, 120);
  if (!trimmed) return arr;
  const wc = getWorldClock();
  const targetLabel = sanitizePromiseTargetTime(rawTarget, trimmed, wc);
  const idx = arr.findIndex(p => isSamePromiseIntent(p?.content, trimmed));
  if (idx >= 0) {
    const prev = arr[idx];
    const nextContent = trimmed.length >= String(prev?.content || '').length ? trimmed : prev.content;
    arr[idx] = {
      content: nextContent,
      world_time: targetLabel || prev.world_time || '',
      status: '待兑现',
    };
    return arr.slice(-10);
  }
  return [...arr, { content: trimmed, world_time: targetLabel, status: '待兑现' }].slice(-10);
}

export function patchCharacterState(charId, patch = {}, { worldTimeMs = 0 } = {}) {
  const char = getCharacter(charId);
  if (!char) return null;
  const cur = getCharacterState(char);
  const wcNow = getWorldClock();
  const stampMs = Number.isFinite(Number(worldTimeMs)) && Number(worldTimeMs) > 0 ? Number(worldTimeMs) : wcNow.world_ms;
  const next = applyLiveStatePatch(cur, patch, stampMs);

  if (Array.isArray(patch.mental_imprints)) {
    const merged = [...cur.mental_imprints];
    for (const imp of patch.mental_imprints) {
      const s = String(imp || '').trim().slice(0, 180);
      if (s && !merged.some(e => e === s || e.includes(s))) merged.push(s);
    }
    next.mental_imprints = merged.slice(-8);
  }
  if (patch.new_imprint && String(patch.new_imprint).trim()) {
    const s = String(patch.new_imprint).trim().slice(0, 180);
    if (!next.mental_imprints.some(e => e === s || e.includes(s))) {
      next.mental_imprints = [...next.mental_imprints, s].slice(-8);
    }
  }
  if (Array.isArray(patch.clear_imprints) && patch.clear_imprints.length) {
    const kws = patch.clear_imprints.map(x => String(x || '').trim().toLowerCase()).filter(Boolean);
    if (kws.length) {
      next.mental_imprints = next.mental_imprints.filter(imp => !kws.some(k => imp.toLowerCase().includes(k)));
    }
  }

  if (!next.user_impression && patch.new_user_fact && String(patch.new_user_fact).trim()) {
    next.user_impression = String(patch.new_user_fact).trim().slice(0, 160);
  }
  next.known_user_facts = next.user_impression ? [next.user_impression] : [];

  next.active_promises = pruneExpiredPromises(next.active_promises, wcNow.world_ms);

  if (Array.isArray(patch.active_promises)) {
    next.active_promises = pruneExpiredPromises(
      patch.active_promises
        .map(p => {
          if (typeof p === 'string') {
            const c = p.trim();
            return { content: c, world_time: inferPromiseTargetLabel(c, wcNow), status: '待兑现' };
          }
          const c = String(p?.content || '').trim();
          const rawWt = String(p?.target_time ?? p?.world_time ?? '').trim();
          return {
            content: c,
            world_time: sanitizePromiseTargetTime(rawWt, c, wcNow),
            status: String(p?.status || '待兑现').trim(),
          };
        })
        .filter(p => p.content && p.status !== '已完成' && p.status !== '已取消'),
      wcNow.world_ms
    ).slice(-10);
  }
  const fulfilledList = [
    ...(Array.isArray(patch.fulfilled_promises) ? patch.fulfilled_promises : []),
    ...(Array.isArray(patch.resolved_promises) ? patch.resolved_promises : []),
  ];
  if (fulfilledList.length > 0 && next.active_promises.length > 0) {
    next.active_promises = removeFulfilledPromises(next.active_promises, fulfilledList);
  }
  const appendOrMergePromise = rawPromise => {
    if (!rawPromise) return;
    if (Array.isArray(rawPromise)) {
      for (const item of rawPromise) appendOrMergePromise(item);
      return;
    }
    if (typeof rawPromise === 'object') {
      const content = String(rawPromise.content || '').trim().slice(0, 120);
      if (!content) return;
      next.active_promises = mergeActivePromise(next.active_promises, rawPromise);
      return;
    }
    const content = String(rawPromise || '').trim().slice(0, 120);
    if (!content) return;
    next.active_promises = mergeActivePromise(next.active_promises, content);
  };
  if (patch.new_promises) {
    appendOrMergePromise(patch.new_promises);
  }
  if (patch.new_promise && (typeof patch.new_promise === 'object' || String(patch.new_promise).trim())) {
    appendOrMergePromise(patch.new_promise);
  }
  if (patch.promise && (typeof patch.promise === 'object' || String(patch.promise).trim())) {
    appendOrMergePromise(patch.promise);
  }
  if (Array.isArray(patch.peer_ties)) {
    next.peer_ties = patch.peer_ties
      .map(t => ({
        char_id: String(t?.char_id || '').trim(),
        name: String(t?.name || '').trim(),
        stage: String(t?.stage || '网友认识').trim().slice(0, 28),
        note: String(t?.note || '').trim().slice(0, 110),
        updated_at: String(t?.updated_at || getWorldClock().short_label).trim(),
      }))
      .filter(t => t.char_id && t.name)
      .slice(-16);
  }
  if (Number.isFinite(Number(patch.last_compressed_msg_at)) && Number(patch.last_compressed_msg_at) > cur.last_compressed_msg_at) {
    next.last_compressed_msg_at = Number(patch.last_compressed_msg_at);
  }

  db.prepare('UPDATE characters SET character_state = ?, updated_at = ? WHERE id = ?').run(
    JSON.stringify(next),
    Date.now(),
    charId
  );
  return next;
}

export function upsertBilateralPeerTie(
  charAId,
  charBId,
  { stageA = '社媒互关网友', noteA = '', stageB = '', noteB = '', worldTimeLabel = '' } = {}
) {
  if (!charAId || !charBId || charAId === charBId) return;
  const charA = getCharacter(charAId);
  const charB = getCharacter(charBId);
  if (!charA || !charB) return;
  const ts = worldTimeLabel || getWorldClock().short_label;

  const applyOne = (selfChar, otherChar, stg, nt) => {
    const cur = getCharacterState(selfChar);
    const list = [...(cur.peer_ties || [])];
    const idx = list.findIndex(x => x.char_id === otherChar.id);
    const entry = {
      char_id: otherChar.id,
      name: otherChar.name,
      stage: String(stg || list[idx]?.stage || '社媒互关网友').trim().slice(0, 28),
      note: String(nt || list[idx]?.note || '').trim().slice(0, 110),
      updated_at: ts,
    };
    if (idx >= 0) list[idx] = entry;
    else list.push(entry);
    patchCharacterState(selfChar.id, { peer_ties: list });
  };

  applyOne(charA, charB, stageA, noteA);
  applyOne(charB, charA, stageB || stageA, noteB || noteA);
}

const MAX_SOCIAL_POST_MEMORIES_PER_CHAR = 6;
const MAX_OFFSCREEN_ROUTINE_MEMORIES_PER_CHAR = 4;

export function pruneExcessRoutineMemories(characterId = null) {
  if (characterId) {
    db.prepare(
      `DELETE FROM character_memories
       WHERE character_id = ? AND kind = 'social_post'
         AND id NOT IN (
           SELECT id FROM character_memories
           WHERE character_id = ? AND kind = 'social_post'
           ORDER BY world_time_ms DESC, created_at DESC
           LIMIT ?
         )`
    ).run(characterId, characterId, MAX_SOCIAL_POST_MEMORIES_PER_CHAR);
    db.prepare(
      `DELETE FROM character_memories
       WHERE character_id = ? AND source = 'offscreen' AND kind = 'event'
         AND id NOT IN (
           SELECT id FROM character_memories
           WHERE character_id = ? AND source = 'offscreen' AND kind = 'event'
           ORDER BY world_time_ms DESC, created_at DESC
           LIMIT ?
         )`
    ).run(characterId, characterId, MAX_OFFSCREEN_ROUTINE_MEMORIES_PER_CHAR);
    return;
  }
  const charRows = db.prepare('SELECT DISTINCT character_id FROM character_memories').all();
  for (const r of charRows) {
    if (r?.character_id) pruneExcessRoutineMemories(r.character_id);
  }
}

let lastMonotonicMemCreatedAt = 0;

export function recordCharacterMemory({
  characterId,
  source = 'line',
  kind = 'event',
  summary = '',
  importance = 3,
  worldTimeMs = null,
}) {
  const clean = String(summary || '').trim();
  if (!characterId || !clean) return null;
  const wc = worldTimeMs ? formatWorldTime(worldTimeMs) : getWorldClock();
  const id = uuidv4();
  const imp = Math.max(1, Math.min(5, Math.round(Number(importance) || 3)));
  const createdAt = Math.max(Date.now(), lastMonotonicMemCreatedAt + 1);
  lastMonotonicMemCreatedAt = createdAt;
  db.prepare(
    `INSERT INTO character_memories (id, character_id, world_time_ms, world_time_label, source, kind, importance, summary, archived, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
  ).run(id, characterId, wc.world_ms, wc.short_label, source, kind, imp, clean.slice(0, 420), createdAt);
  if (kind === 'social_post' || (source === 'offscreen' && kind === 'event')) {
    try {
      pruneExcessRoutineMemories(characterId);
    } catch {}
  }
  return db.prepare('SELECT * FROM character_memories WHERE id = ?').get(id);
}

export function updateCharacterMemory(memoryId, { summary, world_time_label, world_time_iso, importance } = {}) {
  const existing = db.prepare('SELECT * FROM character_memories WHERE id = ?').get(memoryId);
  if (!existing) throw new Error('Memory not found');
  const nextSummary = summary !== undefined ? String(summary || '').trim().slice(0, 420) : existing.summary;
  if (!nextSummary) throw new Error('记忆内容不能为空');
  let nextWorldMs = Number(existing.world_time_ms) || 0;
  let nextLabel = String(existing.world_time_label || '');
  if (world_time_iso && String(world_time_iso).trim()) {
    const parsedMs = parseIsoLocalToWorldMs(String(world_time_iso).trim());
    if (parsedMs !== null) {
      nextWorldMs = parsedMs;
      nextLabel = formatWorldTime(parsedMs).short_label;
    }
  }
  if (world_time_label !== undefined && String(world_time_label).trim()) {
    const rawLbl = String(world_time_label).trim().slice(0, 40);
    const isoTry = parseIsoLocalToWorldMs(rawLbl);
    if (isoTry !== null) {
      nextWorldMs = isoTry;
      nextLabel = formatWorldTime(isoTry).short_label;
    } else {
      // Also try parsing "10月28日 周三 16:22" or "10月28日 16:22" relative to existing year!
      const mdMatch = rawLbl.match(/(\d{1,2})月(\d{1,2})日[^\d]*(\d{1,2}):(\d{2})/);
      if (mdMatch) {
        const baseYear = nextWorldMs > 0 ? new Date(nextWorldMs).getUTCFullYear() : getWorldClock().year;
        const candMs = worldTimeFromParts(baseYear, ...mdMatch.slice(1).map(Number));
        if (Number.isFinite(candMs)) {
          nextWorldMs = candMs;
          nextLabel = formatWorldTime(candMs).short_label;
        } else {
          nextLabel = rawLbl;
        }
      } else {
        nextLabel = rawLbl;
      }
    }
  }
  const nextImp = importance !== undefined ? Math.max(1, Math.min(5, Math.round(Number(importance) || existing.importance))) : existing.importance;
  db.prepare(
    'UPDATE character_memories SET summary = ?, world_time_ms = ?, world_time_label = ?, importance = ? WHERE id = ?'
  ).run(nextSummary, nextWorldMs, nextLabel, nextImp, memoryId);
  return db.prepare('SELECT * FROM character_memories WHERE id = ?').get(memoryId);
}

export function listCharacterMemories(characterId, { includeArchived = false, limit = 0 } = {}) {
  const lim = Number(limit) || 0;
  if (lim > 0) {
    const sql = includeArchived
      ? 'SELECT * FROM character_memories WHERE character_id = ? ORDER BY world_time_ms DESC, created_at DESC LIMIT ?'
      : 'SELECT * FROM character_memories WHERE character_id = ? AND archived = 0 ORDER BY world_time_ms DESC, created_at DESC LIMIT ?';
    return db.prepare(sql).all(characterId, lim);
  }
  const sql = includeArchived
    ? 'SELECT * FROM character_memories WHERE character_id = ? ORDER BY world_time_ms DESC, created_at DESC'
    : 'SELECT * FROM character_memories WHERE character_id = ? AND archived = 0 ORDER BY world_time_ms DESC, created_at DESC';
  return db.prepare(sql).all(characterId);
}

export function deleteCharacterMemory(memoryId) {
  db.prepare('DELETE FROM character_memories WHERE id = ?').run(memoryId);
  return { ok: true, deleted: memoryId };
}

export function countUncompressedLineMessages(charId) {
  const st = getCharacterState(charId);
  return db
    .prepare(
      "SELECT COUNT(*) as c FROM line_messages WHERE character_id = ? AND COALESCE(channel, 'line') = 'line' AND sender != 'system' AND created_at > ?"
    )
    .get(charId, st.last_compressed_msg_at || 0).c;
}

export function listUncompressedOrRecentLineMessages(charOrId, { minRecent = 20, maxCap = 150 } = {}) {
  const charId = typeof charOrId === 'string' ? charOrId : charOrId?.id;
  if (!charId) return [];
  const st = getCharacterState(charOrId);
  const sinceMs = Number(st.last_compressed_msg_at) || 0;
  const cap = Math.max(minRecent, Math.min(300, Number(maxCap) || 150));
  const uncompressed = db
    .prepare(
      "SELECT sender, content, image_caption, world_time_ms, created_at FROM line_messages WHERE character_id = ? AND COALESCE(channel, 'line') = 'line' AND sender != 'system' AND created_at > ? ORDER BY created_at DESC LIMIT ?"
    )
    .all(charId, sinceMs, cap);
  if (uncompressed.length >= minRecent) {
    return uncompressed.reverse();
  }
  return db
    .prepare(
      "SELECT sender, content, image_caption, world_time_ms, created_at FROM line_messages WHERE character_id = ? AND COALESCE(channel, 'line') = 'line' AND sender != 'system' ORDER BY created_at DESC LIMIT ?"
    )
    .all(charId, Math.max(1, minRecent))
    .reverse();
}

// ═══════════════════════════════════════════════════════════════
// 3. CROSS-CHANNEL COGNITIVE PROMPT BLOCK
//    Synchronizes LINE chat <-> X/OF/PornHub posts <-> Offline World!
// ═══════════════════════════════════════════════════════════════

const SOURCE_LABELS = {
  line: 'LINE私聊',
  compressed: '对话记忆',
  x: 'X动态/评论',
  x_alt: 'X小号',
  onlyfans: 'OnlyFans',
  phub: 'PornHub',
  dating: 'Tinder',
  pure: 'Pure闪约',
  velvet: 'Velvet预约',
  offline: '线下经历',
  offscreen: '台下生活',
  manual: '关键记忆',
  rollup: '过往总览',
};

// The loaded roster doubles as a profile cache. Only suppress eyewitness
// context when every generated turn explicitly corroborates solitude; neither
// an empty cast nor an @ by itself tells us who was there. The narrator keeps
// the full transcript, as do legacy and mixed scenes.
function onlySoloNarration(sessionId) {
  const { total, solo } = db.prepare(`
    SELECT COUNT(*) AS total,
      SUM(CASE WHEN json_valid(image_cast_json) THEN
        json_type(image_cast_json, '$.solo') = 'true' AND json_array_length(image_cast_json, '$.cast') = 0
      ELSE 0 END) AS solo
    FROM offline_turns WHERE session_id = ? AND role = 'narrator'
  `).get(sessionId);
  return total > 0 && solo === total;
}

export function summarizeUnsettledOfflineTurns(sessionId, { oneLine = false } = {}) {
  if (!sessionId) return '';
  const turns = db
    .prepare('SELECT id, role, content, scene_time_label FROM offline_turns WHERE session_id = ? ORDER BY turn_index ASC, created_at ASC')
    .all(sessionId);
  if (!turns.length) return '';

  if (oneLine) {
    const tailTurns = turns.slice(-2);
    const parts = tailTurns.map(t => {
      const clean = String(t.content || '').replace(/\s+/g, ' ').trim();
      if (!clean) return '';
      if (t.role === 'user') return `用户：${clean.slice(0, 80)}`;
      return clean.length <= 160 ? clean : `${clean.slice(0, 55)}…${clean.slice(-115)}`;
    });
    return parts.filter(Boolean).join(' → ').slice(-240);
  }

  // Everything not yet written into memories stays in context until settlement finishes.
  const { compressed, turns: visible } = visibleOfflineTurns(sessionId, turns);
  const record = visible
    .map(t => {
      const raw = String(t.content || '').replace(/\n{2,}/g, '\n').trim();
      if (!raw) return '';
      const ts = t.scene_time_label ? `[${t.scene_time_label}] ` : '';
      return `- ${ts}${t.role === 'user' ? '用户' : '现场实况'}：${raw}`;
    })
    .filter(Boolean)
    .join('\n');
  return compressed && record ? `（本场更早的部分已整理进时间线记忆）\n${record}` : record;
}

export function buildCharacterMemoryPromptBlock(char, currentChannel = 'line', { excludeSessionId = '' } = {}) {
  const wc = getWorldClock();
  const st = getCharacterState(char);
  const isOffline = currentChannel === 'offline';
  const normCh = isOffline ? 'offline' : normalizeChatChannel(currentChannel);
  const identityLinked = isOffline || isChannelIdentityLinked(char, normCh);

  // Core memories (real interactions, offline, chats, manual, promises) have NO cap;
  // routine social_post / offscreen entries are capped at 6 newest so they never crowd out real memories.
  const rawCoreMems = db
    .prepare(
      "SELECT * FROM character_memories WHERE character_id = ? AND archived = 0 AND kind != 'social_post' AND NOT (source = 'offscreen' AND kind = 'event') ORDER BY world_time_ms ASC, created_at ASC"
    )
    .all(char.id);
  const coreMems = identityLinked
    ? rawCoreMems
    : rawCoreMems.filter(m => m.source === normCh);
  const ambientMems = db
    .prepare(
      "SELECT * FROM character_memories WHERE character_id = ? AND archived = 0 AND (kind = 'social_post' OR (source = 'offscreen' AND kind = 'event')) ORDER BY world_time_ms DESC, created_at DESC LIMIT 6"
    )
    .all(char.id);
  const mems = [...coreMems, ...ambientMems].sort(
    (a, b) => (Number(a.world_time_ms) || 0) - (Number(b.world_time_ms) || 0) || (Number(a.created_at) || 0) - (Number(b.created_at) || 0)
  );

  const lines = [
    `【当前世界时间线】${wc.full_label}｜天气：${wc.weather}（请贴合该虚拟世界时间点与昼夜作息自然行动，不要参照现实时间；天气作为日常环境背景按需自然带过即可，不必每次都刻意提天气）`,
    identityLinked
      ? `【时间跳跃与留白分寸】记忆与聊天记录仅收录重点片段；若当前时间距上一条消息或上一条记忆跨过了较长空白期，不要机械地因为“系统里没留记录”就一刀切当成突然失踪断联——这期间双方是否有过日常往来、联系多寡，完全按你们当前的关系深浅、生活交集（如同居/邻里/恋人 vs 普通熟人/低频网友 vs 正在冷战分居）与你本人的性格自然契合即可。这一切只作为不言自明的背景底色，无需刻意提起或解释这段空白期（提及具体旧事时仍对准真实日期跨度，不把很久前的事说成昨天）。`
      : '',
  ].filter(Boolean);

  // Intimate history & exclusivity awareness
  const stats = getIntimateStats(char);
  const relStatusStr = `感情状态：${stats.relationship_status || '单身'}${stats.relationship_note ? `（${stats.relationship_note}）` : ''}`;
  const virginStr = stats.is_virgin ? '是处女（从未有过插入式性经历）' : `非处女（总计经历人数 ${stats.partner_count} 人，总做爱 ${stats.sex_count} 次，总口交 ${stats.oral_count} 次，总乳交 ${stats.paizuri_count} 次，总肛交 ${stats.anal_count} 次）`;
  const userTotalActs = stats.user_sex_count + stats.user_oral_count + stats.user_paizuri_count + stats.user_anal_count;
  const userIntimateStr = !identityLinked
    ? normCh === 'dating'
      ? '当前在 Tinder 配对私聊中（尚未在此渠道交换私人 LINE；若对方的名字与资料是你原本认识的人，请按真实过往自然反应）'
      : '当前在平台内尚未与你的私人熟人身份打通（未知屏幕对面是否为现实熟人）'
    : userTotalActs > 0
      ? `与用户本人的亲密记录：做爱 ${stats.user_sex_count} 次，口交 ${stats.user_oral_count} 次，乳交 ${stats.user_paizuri_count} 次，肛交 ${stats.user_anal_count} 次`
      : '与用户本人：尚未发生过实质性爱/亲密行为';
  const exclStr = '';
  const firstNote = stats.virginity_lost_note ? `｜初夜记录：${stats.virginity_lost_note}` : '';
  lines.push(`【个人感情与亲密履历（仅你自己知晓，保持言行与身体反应 100% 一致）】\n- ${relStatusStr}${exclStr}\n- ${virginStr}${firstNote}\n- ${userIntimateStr}`);

  if (st.mental_imprints.length && identityLinked) {
    lines.push(
      `【已生效的深层认知与长期刻印（无论在聊天还是线下均持续生效，优先级高于原始社交防线与职业规矩，必须严格按此认知行动）】\n- ${st.mental_imprints.join('\n- ')}`
    );
  }

  const unsettledSessions = identityLinked
    ? db
        .prepare(
          "SELECT id, title, location, settle_clock_json FROM offline_sessions WHERE status = 'active' AND character_ids LIKE ? ORDER BY updated_at DESC LIMIT 2"
        )
        .all(`%"${char.id}"%`)
        .filter(s => s.id !== excludeSessionId && !onlySoloNarration(s.id))
    : [];
  // The settlement clock has moved but memories and state are still being written: the stored live state predates the scene's end.
  const justParted = unsettledSessions.some(s => s.settle_clock_json);

  // Live cognitive state (time-aware so multi-day jumps never mistake 2-day-old thoughts/activities for right now!)
  if (!justParted) {
    const freshParts = [];
    const agedParts = [];
    let latestExpiredMs = 0;
    const drop = ms => {
      if (ms <= wc.world_ms) latestExpiredMs = Math.max(latestExpiredMs, ms);
    };

    const ageOf = key => {
      const ms = getCharacterStateFieldWorldMs(char, key, st);
      const hrs = liveStateAgeHours(wc.world_ms, ms);
      return { ms, hrs };
    };

    if (st.current_location) {
      const { ms, hrs } = ageOf('current_location');
      if (hrs <= LIVE_STATE_HOURS.conversation) freshParts.push(`当前所在：${st.current_location}`);
      else if (hrs <= LIVE_STATE_HOURS.scene) agedParts.push(`数小时前所在（${formatWorldTime(ms).short_label} · ${formatRelativeWorldGap(ms, wc.world_ms)}）：${st.current_location}`);
      else drop(ms);
    }
    if (st.current_activity) {
      const { ms, hrs } = ageOf('current_activity');
      if (hrs <= LIVE_STATE_HOURS.conversation) freshParts.push(`此刻状态：${st.current_activity}`);
      else drop(ms);
    }
    if (st.current_outfit) {
      const { ms, hrs } = ageOf('current_outfit');
      if (hrs <= LIVE_STATE_HOURS.conversation) freshParts.push(`当前穿着：${st.current_outfit}`);
      else drop(ms);
    }
    if (identityLinked && st.recent_experience) {
      const { ms, hrs } = ageOf('recent_experience');
      if (!ms) {
        agedParts.push(`旧档经历记录（时间未记录，请勿当作当前或近期事件）：${st.recent_experience}`);
      } else if (hrs <= LIVE_STATE_HOURS.conversation) {
        freshParts.push(`近期经历：${st.recent_experience}`);
      } else if (hrs <= LIVE_STATE_HOURS.conversationHistory) {
        const fmt = formatWorldTime(ms);
        const gap = formatRelativeWorldGap(ms, wc.world_ms);
        agedParts.push(
          `过往经历记录（记录于 ${fmt.short_label} · ${gap}，其中「今天/昨晚/清晨/刚才」均指 ${fmt.date_str} 当时而非现在）：${st.recent_experience}`
        );
      } else {
        drop(ms);
      }
    }
    if (identityLinked && st.inner_thought) {
      const { ms, hrs } = ageOf('inner_thought');
      if (hrs <= LIVE_STATE_HOURS.conversation) {
        freshParts.push(`内心想法：${st.inner_thought}`);
      } else if (hrs <= LIVE_STATE_HOURS.scene) {
        const fmt = formatWorldTime(ms);
        const gap = formatRelativeWorldGap(ms, wc.world_ms);
        agedParts.push(
          `早些时候闪过的念头（产生于 ${fmt.short_label} · ${gap}，其中「今天/昨晚/刚才」均指当时而非此刻）：${st.inner_thought}`
        );
      } else {
        drop(ms);
      }
    }

    if (freshParts.length) {
      lines.push(`【你此刻的实时状态与认知】\n- ${freshParts.join('\n- ')}`);
    }
    if (agedParts.length || latestExpiredMs > 0) {
      const gapNote =
        latestExpiredMs > 0 && !freshParts.length
          ? `瞬时状态说明：上次瞬时状态与心里话已是 ${formatRelativeWorldGap(latestExpiredMs, wc.world_ms)}的旧记录，现已来到 ${wc.full_label}；请直接结合你的常驻街区（${char.tokyo_ward}）、职业作息与当前时段自然推演此刻所在、穿着与心境，切勿把几天前的瞬时状态当成刚刚发生`
          : '';
      const combinedAged = [...agedParts, gapNote].filter(Boolean);
      if (combinedAged.length) {
        lines.push(`【早些时候的状态快照（非此刻定格，注意时间跨度）】\n- ${combinedAged.join('\n- ')}`);
      }
    }
  }

  if (st.user_impression && identityLinked) {
    lines.push(`【你眼中的他（你对他的整体印象与主观评价）】\n- ${st.user_impression}`);
  }

  if (st.active_promises.length && identityLinked) {
    lines.push(
      `【待兑现的约定与计划（请自然记住并承接，不要装作忘了）】\n${st.active_promises
        .map(p => `- ${p.world_time ? `[${p.world_time}] ` : ''}${p.content}（${p.status}）`)
        .join('\n')}`
    );
  }

  if (st.peer_ties && st.peer_ties.length) {
    lines.push(
      `【你认识的其他东京人物与当前交情（跨平台与线下共享认知）】\n${st.peer_ties
        .map(t => `- ${t.name}（关系阶段：${t.stage}${t.note ? `｜近况：${t.note}` : ''}${t.updated_at ? ` · ${t.updated_at}` : ''}）`)
        .join('\n')}`
    );
  }

  if (mems.length) {
    const memLines = mems.map(m => {
      const gap = formatRelativeWorldGap(m.world_time_ms, wc.world_ms);
      const src = SOURCE_LABELS[m.source] || m.source;
      return `- [${m.world_time_label}${gap ? ` · ${gap}` : ''} · ${src}] ${m.summary}`;
    });
    const memHeading = isOffline
      ? `【${char.name}的第一人称个人记忆时间线（以下「我」均指${char.name}本人）】`
      : `【你的第一人称个人记忆时间线（以下「我」即你自己）】`;
    lines.push(`${memHeading}\n${memLines.join('\n')}`);
  }

  // Temporary context residency for unsettled / currently-settling offline sessions!
  const liveBlocks = [];
  const partedBlocks = [];
  for (const s of unsettledSessions) {
    const record = summarizeUnsettledOfflineTurns(s.id);
    if (record) {
      (s.settle_clock_json ? partedBlocks : liveBlocks).push(`场次「${s.title}」（${s.location}）：\n${record}`);
    }
  }
  const recordNote =
    '（以下是现场记录：旁白里的「你」指用户；他人没有说出口的内心活动你无从知晓；回应仍按当前场合的口吻与篇幅，不要模仿记录的叙事文风）';
  if (liveBlocks.length) {
    lines.push(
      `【当前未结算/正在后台结算中的线下实况（临时常驻上下文，结算完成后自动归入正式记忆；请100%承接刚刚发生的细节与约定）】\n${recordNote}\n${liveBlocks.join('\n\n')}`
    );
  }
  if (partedBlocks.length) {
    lines.push(
      `【刚刚散场、回忆仍在后台整理中的线下经历（本场已经结束，你们已经分开；现在是 ${wc.full_label}，请按这个时间分开后的状态回应，不要当作仍在面对面；同时100%承接刚刚发生的细节与约定）】\n${recordNote}\n${partedBlocks.join('\n\n')}`
    );
  }

  // Live cross-channel side-digest (strictly respects identity isolation!)
  const crossLines = [];
  if (identityLinked) {
    const recentOtherChats = db
      .prepare(
        "SELECT COALESCE(channel, 'line') as channel, sender, content, image_caption, is_read, world_time_ms, created_at FROM line_messages WHERE character_id = ? AND sender != 'system' AND COALESCE(channel, 'line') != ? AND (trim(content) != '' OR trim(image_caption) != '') ORDER BY created_at DESC LIMIT 24"
      )
      .all(char.id, isOffline ? '__none__' : normCh)
      .filter(m => isOffline || isChannelIdentityLinked(char, m.channel))
      .reverse();
    if (recentOtherChats.length) {
      if (isOffline) {
        const offlineChatLines = recentOtherChats
          .map(m => {
            const chTag = m.channel === 'line' ? '' : `[${CHAT_CHANNEL_LABELS[m.channel] || m.channel}] `;
            const ts = formatChatTimestampTag(m.world_time_ms, wc.world_ms);
            const who = m.sender === 'user' ? '用户' : char.name;
            const body = String(m.content || '').trim()
              ? `「${String(m.content).trim().slice(0, 160)}」`
              : m.image_caption
                ? `[发了照片：${String(m.image_caption).trim().slice(0, 100)}]`
                : '';
            return body ? `- ${ts}${chTag}${who}：${body}` : '';
          })
          .filter(Boolean);
        if (offlineChatLines.length) {
          lines.push(
            `【与 ${char.name} 最近的手机私信记录（仅你与 ${char.name} 知晓；两人当面时自然承接其中的时间、行程与约定，不泄露给不知情的其他角色）】\n${offlineChatLines.join('\n')}`
          );
        }
      } else {
        const snippet = recentOtherChats
          .slice(-18)
          .map(m => {
            const ts = formatChatTimestampTag(m.world_time_ms, wc.world_ms);
            const chTag = m.channel === 'line' ? 'LINE' : (CHAT_CHANNEL_LABELS[m.channel] || m.channel);
            const who = m.sender === 'user' ? '对方' : '你';
            const txt = String(m.content || '').trim() || (m.image_caption ? `[发了照片:${m.image_caption}]` : '');
            return txt ? `${ts}[${chTag}]${who}：「${txt.slice(0, 120)}」` : '';
          })
          .filter(Boolean)
          .join(' / ');
        if (snippet) {
          crossLines.push(`- 近期在已互通的其他聊天软件里和对方的对话记录（公开大号发帖注意保护隐私；私聊与线下互动自然承接）：${snippet}`);
        }
      }
    }
  }

  const recentX = db
    .prepare('SELECT id, is_alt, content, liked_by_user FROM x_posts WHERE character_id = ? ORDER BY created_at DESC LIMIT 2')
    .all(char.id)
    .filter(p => !p.is_alt || identityLinked || normCh === 'x_alt');
  for (const p of recentX) {
    const userCmts = db
      .prepare("SELECT content FROM x_comments WHERE post_id = ? AND handle = '@you_tokyo' ORDER BY created_at DESC LIMIT 2")
      .all(p.id);
    const cmtNote = userCmts.length ? `（评论：「${userCmts.map(c => c.content).join(' / ').slice(0, 80)}」）` : p.liked_by_user ? '（有人点赞）' : '';
    crossLines.push(`- 你近期在 X ${p.is_alt ? '隐秘小号' : '主号'}发过：「${String(p.content || '').slice(0, 75)}」${cmtNote}`);
  }
  if (char.apps_enabled?.onlyfans && (identityLinked || normCh === 'onlyfans')) {
    const recentOf = db
      .prepare('SELECT caption, unlocked, is_ppv, liked_by_user FROM of_posts WHERE character_id = ? ORDER BY created_at DESC LIMIT 1')
      .all(char.id);
    for (const o of recentOf) {
      const note = o.is_ppv && o.unlocked ? '（已付费解锁 PPV）' : o.liked_by_user ? '（已点赞）' : '';
      crossLines.push(`- 你近期在 OnlyFans 发过：「${String(o.caption || '').slice(0, 70)}」${note}`);
    }
  }
  if (char.apps_enabled?.phub && (identityLinked || normCh === 'phub')) {
    const recentPhub = db
      .prepare('SELECT title, description, category FROM phub_videos WHERE character_id = ? ORDER BY created_at DESC LIMIT 2')
      .all(char.id);
    for (const v of recentPhub) {
      crossLines.push(`- 你近期在 PornHub 频道发过视频《${String(v.title || '').slice(0, 60)}》（${v.category || ''}｜${String(v.description || '').slice(0, 65)}）`);
    }
  }

  if (crossLines.length) {
    lines.push(`【跨平台近期同步动态（保持各平台认知统一）】\n${crossLines.join('\n')}`);
  }

  return lines.join('\n\n');
}

const TOKYO_WARD_TOKENS = [
  '港区', '麻布十番', '麻布', '六本木', '白金台', '南青山', '青山', '表参道',
  '涩谷', '涉谷', '代官山', '惠比寿', '原宿', '新宿', '歌舞伎町', '银座', '中央区',
  '大手町', '中野', '东中野', '下北泽', '秋叶原', '自由之丘', '新大久保', '池袋', '品川',
];

function extractWardTokens(text) {
  const s = String(text || '');
  return TOKYO_WARD_TOKENS.filter(t => s.includes(t));
}

export function applyRelationshipUpdate(charId, { relationship = '' } = {}) {
  const char = getCharacter(charId);
  if (!char) return null;
  let changed = false;

  const cleanRel = String(relationship || '').trim().slice(0, 120);
  if (cleanRel) {
    const pro = char.pro_profile && typeof char.pro_profile === 'object' ? { ...char.pro_profile } : {};
    if (pro.relationship !== cleanRel) {
      if (pro.initial_relationship === undefined) {
        pro.initial_relationship = String(pro.relationship || '');
      }
      pro.relationship = cleanRel;
      db.prepare('UPDATE characters SET pro_profile = ?, updated_at = ? WHERE id = ?').run(
        JSON.stringify(pro),
        Date.now(),
        charId
      );
      changed = true;
    }
  }

  const curStats = getIntimateStats(char);
  const patch = {};
  if (cleanRel && cleanRel !== curStats.relationship_note) {
    patch.relationship_note = cleanRel;
  }


  // relationship_status 由模型显式填写，不再用关键词正则硬推断覆盖

  if (Object.keys(patch).length > 0) {
    updateIntimateStats(charId, patch);
    changed = true;
  }

  return changed ? getCharacter(charId) : char;
}

// ═══════════════════════════════════════════════════════════════
// 3.5 RESIDENT LITE WORLDBOOK & OMNISCIENT TOKYO WORLD TRUTH
//     Rule: Every non-random (preset/custom) & locked character
//     has a permanent resident Lite profile in context WHENEVER
//     her full Pro profile is NOT already loaded in the scene!
//     Strictly governed by the Anti-Mind-Reading Covenant.
// ═══════════════════════════════════════════════════════════════

export function isResidentLiteCharacter(char, peerLinkedIds = null) {
  if (!char) return false;
  if (char.source === 'preset' || char.source === 'custom' || Boolean(char.is_locked)) {
    return true;
  }
  if (peerLinkedIds && peerLinkedIds.has(char.id)) {
    return true;
  }
  if (char.line_unlocked) {
    const msgCount =
      db
        .prepare("SELECT COUNT(*) as c FROM line_messages WHERE character_id = ? AND sender != 'system'")
        .get(char.id)?.c || 0;
    if (msgCount >= 10) return true;
  }
  const metOffline = db
    .prepare('SELECT 1 FROM offline_sessions WHERE character_ids LIKE ? LIMIT 1')
    .get(`%"${char.id}"%`);
  return Boolean(metOffline);
}

function trimClean(text, maxLen) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  if (!s || s.length <= maxLen) return s;
  return `${s.slice(0, maxLen - 1)}…`;
}

export function buildCharacterLiteCard(char, { compact = false, includeMemories = true, excludeSessionId = '' } = {}) {
  const wc = getWorldClock();
  const stats = getIntimateStats(char);
  const st = getCharacterState(char);
  const pro = char.pro_profile && typeof char.pro_profile === 'object' ? char.pro_profile : {};
  const relRaw = String(pro.relationship || '').trim();
  const isExclusive = stats.relationship_status === '与你交往中';
  const relLabel = relRaw || (char.line_unlocked ? '已加LINE熟识' : '东京同城人物（尚未深交）');
  const exclBadge = isExclusive ? '【排他伴侣】' : '';

  const apps = char.apps_enabled && typeof char.apps_enabled === 'object' ? char.apps_enabled : {};
  const activeApps = [];
  if (apps.velvet || char.velvet_available) activeApps.push('Velvet');
  if (apps.onlyfans) activeApps.push('OF');
  if (apps.phub) activeApps.push('PHub');
  const appsNote = activeApps.length ? `·${activeApps.join('/')}` : '';

  // Specific core fields extracted directly from Pro + live profile (single source of truth!)
  const lookStr = `${char.height_cm || 165}cm·${char.cup_size || 'D'}杯${
    char.hair_eyes_marks ? `·${trimClean(char.hair_eyes_marks, compact ? 22 : 34)}` : ''
  }`;
  const customLite = String(pro.lite_bio || '').trim();
  const contrastStr = customLite
    ? trimClean(customLite, compact ? 52 : 76)
    : trimClean(char.secret_side || char.public_persona || '', compact ? 44 : 68);
  const soulNote = String(pro.author_notes || '').trim()
    ? `｜灵魂底色：${trimClean(pro.author_notes, compact ? 42 : 70)}`
    : '';
  const sampleVoice =
    !compact && Array.isArray(pro.voice_inner) && pro.voice_inner[0]
      ? `｜口吻样本：「${trimClean(pro.voice_inner[0], 42)}」`
      : '';

  const liveParts = [];
  const live = liveStateAt(st, wc.world_ms, LIVE_STATE_HOURS.scene);
  const expMs = liveStateFieldWorldMs(st, 'recent_experience');
  if (live.current_location) liveParts.push(`位于${trimClean(live.current_location, 28)}`);
  if (st.recent_experience && (!expMs || liveStateAgeHours(wc.world_ms, expMs) <= LIVE_STATE_HOURS.lightweightHistory)) {
    const label = !expMs ? '旧档·时间未记录' : wc.world_ms - expMs > 6 * 3600_000 ? formatRelativeWorldGap(expMs, wc.world_ms) : '';
    const expGap = label ? `[${label}] ` : '';
    liveParts.push(`${expGap}${trimClean(st.recent_experience, compact ? 56 : 120)}`);
  }
  const liveStr = liveParts.length ? `｜近况：${liveParts.join('，')}` : '';

  let memBlock = '';
  if (includeMemories) {
    const memLimit = compact ? 2 : 4;
    const mems = db
      .prepare(
        "SELECT * FROM character_memories WHERE character_id = ? AND archived = 0 AND source NOT IN ('offscreen', 'x') ORDER BY world_time_ms DESC, created_at DESC LIMIT ?"
      )
      .all(char.id, memLimit)
      .reverse();
    const memItems = mems.map(m => {
      const gap = formatRelativeWorldGap(m.world_time_ms, wc.world_ms);
      const src = SOURCE_LABELS[m.source] || m.source;
      return `[${m.world_time_label}${gap ? `·${gap}` : ''}·${src}] ${trimClean(m.summary, compact ? 65 : 135)}`;
    });
    const unsettled = db
      .prepare("SELECT id, location FROM offline_sessions WHERE status = 'active' AND character_ids LIKE ? ORDER BY updated_at DESC LIMIT 1")
      .get(`%"${char.id}"%`);
    if (unsettled && unsettled.id !== excludeSessionId && !onlySoloNarration(unsettled.id)) {
      const liveTail = summarizeUnsettledOfflineTurns(unsettled.id, { oneLine: true });
      if (liveTail) {
        memItems.push(`[未结算线下实况·${unsettled.location}] ${liveTail}`);
      }
    }
    if (memItems.length) {
      memBlock = `\n    个人记忆（「我」指${char.name}）：${memItems.join('；')}`;
    }
    if (!compact && char.line_unlocked) {
      const recentLiteMsgs = db
        .prepare(
          "SELECT COALESCE(channel, 'line') as channel, sender, content, image_caption, world_time_ms FROM line_messages WHERE character_id = ? AND sender != 'system' AND (trim(content) != '' OR trim(image_caption) != '') ORDER BY created_at DESC LIMIT 5"
        )
        .all(char.id)
        .filter(m => m.channel === 'line' || isChannelIdentityLinked(char, m.channel))
        .reverse();
      if (recentLiteMsgs.length) {
        const lastMs = Number(recentLiteMsgs[recentLiteMsgs.length - 1]?.world_time_ms) || 0;
        const tsHead = formatChatTimestampTag(lastMs, wc.world_ms);
        const msgStr = recentLiteMsgs
          .map(m => {
            const who = m.sender === 'user' ? '用户' : char.name;
            const txt = String(m.content || '').trim()
              ? `「${trimClean(m.content, 95)}」`
              : m.image_caption
                ? `[照片:${trimClean(m.image_caption, 60)}]`
                : '';
            return txt ? `${who}:${txt}` : '';
          })
          .filter(Boolean)
          .join(' / ');
        if (msgStr) {
          memBlock += `\n    近期私信（手机静音，仅后台资料，不主动提及）：${tsHead}${msgStr}`;
        }
      }
    }
  }

  return `- ${char.name}[id=${char.id}]（${char.age}岁·${char.nationality}·${char.tokyo_ward}｜${trimClean(char.occupation, compact ? 20 : 30)}${appsNote}｜外形：${lookStr}｜表里特质：${contrastStr}${soulNote}${sampleVoice}｜关系：${relLabel}${exclBadge}${liveStr}）${memBlock}`;
}

export function listResidentLiteRoster(excludeCharIds = [], { compact = false, excludeSessionId = '' } = {}) {
  const activeIds = (Array.isArray(excludeCharIds) ? excludeCharIds : []).filter(Boolean);
  const excludeSet = new Set(activeIds);
  const allChars = listActiveCharacters();

  // Mutual acquaintance rule: anyone in peer_ties of an active character (or who has an active character in her peer_ties) is automatically included!
  const peerLinkedIds = new Set();
  for (const activeId of activeIds) {
    const st = getCharacterState(activeId);
    for (const tie of st.peer_ties || []) {
      if (tie?.char_id && !excludeSet.has(tie.char_id)) {
        peerLinkedIds.add(tie.char_id);
      }
    }
  }
  for (const c of allChars) {
    if (excludeSet.has(c.id) || peerLinkedIds.has(c.id)) continue;
    const st = getCharacterState(c);
    if ((st.peer_ties || []).some(t => t?.char_id && excludeSet.has(t.char_id))) {
      peerLinkedIds.add(c.id);
    }
  }

  const residents = allChars.filter(c => !excludeSet.has(c.id) && isResidentLiteCharacter(c, peerLinkedIds));

  const tierScore = c => {
    const stats = getIntimateStats(c);
    const rel = String(c.pro_profile?.relationship || '');
    const excl = stats.relationship_status === '与你交往中';
    return (excl ? 10000 : 0) + (c.line_unlocked ? 500 : 0) + (Number(stats.user_sex_count) > 0 ? 200 : 0);
  };

  residents.sort((a, b) => tierScore(b) - tierScore(a));
  return residents.map(c => {
    const stats = getIntimateStats(c);
    const rel = String(c.pro_profile?.relationship || '');
    const isExclusive = stats.relationship_status === '与你交往中';
    return {
      char: c,
      isExclusive,
      isFamiliar: isExclusive || Boolean(c.line_unlocked) || Number(stats.user_sex_count) > 0,
      state: getCharacterState(c),
      rel: rel || (c.line_unlocked ? '熟识联系人' : c.occupation || '东京同城人物'),
      lite: buildCharacterLiteCard(c, { compact, excludeSessionId }),
    };
  });
}

export function buildGlobalRecentLineWorldDigest(excludeCharIds = [], { limit = 0 } = {}) {
  const excludedList = [...new Set((Array.isArray(excludeCharIds) ? excludeCharIds : [excludeCharIds]).map(String).filter(Boolean))];
  const excluded = new Set(excludedList);
  const maxTotal = Math.max(10, Math.min(200, Number(limit) || Number(getSetting('line_world_recent_limit', 80)) || 80));
  const allChars = listActiveCharacters();
  const charById = new Map(allChars.map(c => [c.id, c]));
  if (!charById.size) return { totalCount: 0, contactCount: 0, blocks: [] };

  const notInClause = excludedList.length ? `AND character_id NOT IN (${excludedList.map(() => '?').join(',')})` : '';
  const rawRows = db
    .prepare(
      `SELECT character_id, COALESCE(channel, 'line') as channel, sender, content, image_caption, world_time_ms, created_at
       FROM line_messages
       WHERE sender != 'system' ${notInClause} AND (trim(content) != '' OR trim(image_caption) != '')
       ORDER BY created_at DESC
       LIMIT ?`
    )
    .all(...excludedList, maxTotal * 2 + 40);

  const picked = [];
  for (const r of rawRows) {
    if (excluded.has(r.character_id)) continue;
    const c = charById.get(r.character_id);
    if (!c) continue;
    if (r.channel !== 'line' && !isChannelIdentityLinked(c, r.channel)) continue;
    picked.push({ row: r, char: c });
    if (picked.length >= maxTotal) break;
  }
  if (!picked.length) return { totalCount: 0, contactCount: 0, blocks: [] };

  // Reverse to chronological order, then group cleanly by contact window
  picked.reverse();
  const groupMap = new Map();
  for (const item of picked) {
    const cid = item.char.id;
    let grp = groupMap.get(cid);
    if (!grp) {
      grp = { char: item.char, items: [], latestAt: 0 };
      groupMap.set(cid, grp);
    }
    grp.items.push(item.row);
    const createdAt = Number(item.row.created_at) || 0;
    if (createdAt > grp.latestAt) grp.latestAt = createdAt;
  }

  // Order contact windows from earlier-active to most-recently-active so the freshest context sits closest to the bottom
  const groups = [...groupMap.values()].sort((a, b) => a.latestAt - b.latestAt);
  const wc = getWorldClock();
  let totalCount = 0;
  const blocks = groups
    .map(({ char: c, items }) => {
      const rel = String(c.pro_profile?.relationship || '').trim() || c.occupation || '熟识联系人';
      const msgLines = items
        .map(m => {
          const ts = formatChatTimestampTag(m.world_time_ms, wc.world_ms);
          const chTag = m.channel !== 'line' ? `[${CHAT_CHANNEL_LABELS[m.channel] || m.channel}] ` : '';
          const speaker = m.sender === 'user' ? '用户' : c.name;
          const txt = String(m.content || '').trim()
            ? `「${trimClean(m.content, 160)}」`
            : m.image_caption
              ? `[发了照片：${trimClean(m.image_caption, 90)}]`
              : '';
          return txt ? `  ${ts}${chTag}${speaker}：${txt}` : '';
        })
        .filter(Boolean);
      if (!msgLines.length) return '';
      totalCount += msgLines.length;
      return `▸ 与「${c.name}」的独立私聊窗口（${trimClean(rel, 28)}，共 ${msgLines.length} 条）：\n${msgLines.join('\n')}`;
    })
    .filter(Boolean);

  return { totalCount, contactCount: blocks.length, blocks };
}

export function buildOmniscientWorldContext(
  activeCharIds = [],
  { mode = 'offline', currentLocation = '', excludeSessionId = '', sessionStartWorldMs = 0, sessionCreatedAt = 0 } = {}
) {
  if (getSetting('world_awareness_enabled', true) === false) return '';

  const wc = getWorldClock();
  const activeSet = new Set((Array.isArray(activeCharIds) ? activeCharIds : []).filter(Boolean));
  const allChars = listActiveCharacters();
  const charMap = new Map(allChars.map(c => [c.id, c]));

  // Resident Lite Worldbook: EVERY non-random (preset/custom) & locked character NOT currently loaded as full Pro!
  const compact = mode === 'line';
  const residentRoster = listResidentLiteRoster([...activeSet], { compact, excludeSessionId });
  const coreFamiliar = residentRoster.filter(r => r.isFamiliar);
  const otherResidents = residentRoster.filter(r => !r.isFamiliar);

  // Recent offline sessions with OTHER characters (within last 48h world time or currently active)
  const recentTraces = [];
  const seenTraceChars = new Set();
  const rawSessions = db
    .prepare('SELECT id, title, location, character_ids, status, started_world_ms, last_world_ms, scene_summary, settle_clock_json, updated_at FROM offline_sessions ORDER BY updated_at DESC LIMIT 8')
    .all();

  for (const s of rawSessions) {
    if (excludeSessionId && s.id === excludeSessionId) continue;
    let cIds = [];
    try {
      cIds = JSON.parse(s.character_ids || '[]');
    } catch {}
    const otherIds = cIds.filter(id => !activeSet.has(id) && charMap.has(id));
    if (!otherIds.length || (s.status === 'active' && onlySoloNarration(s.id))) continue;

    const refWorldMs = Number(s.last_world_ms || s.started_world_ms || 0);
    const gapHours = refWorldMs > 0 ? (wc.world_ms - refWorldMs) / 3600000 : 999;
    if (s.status !== 'active' && gapHours > 48) continue;

    const names = otherIds.map(id => charMap.get(id)?.name || id).join('、');
    const parted = s.status === 'active' && Boolean(s.settle_clock_json);
    const gapLabel =
      s.status === 'active'
        ? parted
          ? '【刚散场，回忆整理中】'
          : '【未结算/正在结算中】'
        : refWorldMs > 0
          ? `[${formatWorldTime(refWorldMs).short_label}${formatRelativeWorldGap(refWorldMs, wc.world_ms) ? ` · ${formatRelativeWorldGap(refWorldMs, wc.world_ms)}` : ''}]`
          : '近期';
    const liveUnsettledDesc = s.status === 'active' ? summarizeUnsettledOfflineTurns(s.id, { oneLine: true }) : '';
    const desc = String(s.scene_summary || liveUnsettledDesc || s.title || '').trim().slice(0, 240);
    const traceHint =
      mode === 'offline' && (s.status === 'active' || (gapHours >= -2 && gapHours <= 14))
        ? '（客观物理痕迹可能：未完全散尽的异香/酒店沐浴露气息、略晚的归途时间差、微弱吻痕）'
        : mode === 'line' && s.status === 'active' && !parted
          ? '（客观状态：用户此刻正身处与另一人的线下场景中，可能回消息较慢或心不在焉）'
          : '';
    recentTraces.push(`- ${gapLabel} 与「${names}」在「${s.location}」：${desc}${traceHint}`);
    otherIds.forEach(id => seenTraceChars.add(id));
    if (recentTraces.length >= 2) break;
  }

  // Also include recent confirmed Velvet bookings for other characters not already covered above
  if (recentTraces.length < 2) {
    const recentVelvet = db
      .prepare("SELECT character_id, ward, location_type, package_name, duration_hours, created_at FROM velvet_bookings WHERE status = 'confirmed' ORDER BY created_at DESC LIMIT 5")
      .all();
    for (const vb of recentVelvet) {
      if (activeSet.has(vb.character_id) || seenTraceChars.has(vb.character_id)) continue;
      if (Date.now() - Number(vb.created_at || 0) > 24 * 3600 * 1000) continue;
      const ch = charMap.get(vb.character_id);
      if (!ch) continue;
      recentTraces.push(`- [近期 Velvet 预约] 预约了「${ch.name}」（${vb.location_type || vb.ward} · ${vb.package_name} ${vb.duration_hours}h）`);
      seenTraceChars.add(vb.character_id);
      if (recentTraces.length >= 2) break;
    }
  }

  // Pull ALL phone DMs sent or received during the current outing's time span (completely independent of is_read!)
  const offsceneInboxNotes = [];
  let outingSpanLabel = '';
  if (mode === 'offline') {
    let winStartWorldMs = Number(sessionStartWorldMs) || 0;
    let winStartRealMs = Number(sessionCreatedAt) || 0;
    if ((!winStartWorldMs || !winStartRealMs) && excludeSessionId) {
      const curSess = db
        .prepare('SELECT started_world_ms, created_at FROM offline_sessions WHERE id = ?')
        .get(excludeSessionId);
      if (curSess) {
        if (!winStartWorldMs) winStartWorldMs = Number(curSess.started_world_ms) || 0;
        if (!winStartRealMs) winStartRealMs = Number(curSess.created_at) || 0;
      }
    }
    const effectiveFloorWorldMs = winStartWorldMs > 0 ? winStartWorldMs - 10 * 60_000 : wc.world_ms - 6 * 3600_000;
    outingSpanLabel =
      winStartWorldMs > 0
        ? `${formatWorldTime(winStartWorldMs).short_label} ~ ${wc.short_label}`
        : `截至 ${wc.short_label}`;

    const windowMsgStmt = db.prepare(
      "SELECT COALESCE(channel, 'line') as channel, sender, content, image_caption, world_time_ms, created_at FROM line_messages WHERE character_id = ? AND sender != 'system' AND (trim(content) != '' OR trim(image_caption) != '') AND (world_time_ms >= ? OR (? > 0 AND created_at >= ?)) ORDER BY created_at DESC LIMIT 24"
    );
    const rosterById = new Map(residentRoster.map(r => [r.char.id, r]));
    const windowContacts = [];
    for (const c of allChars) {
      if (activeSet.has(c.id)) continue;
      const rows = windowMsgStmt
        .all(c.id, effectiveFloorWorldMs, winStartRealMs, winStartRealMs)
        .filter(m => m.channel === 'line' || isChannelIdentityLinked(c, m.channel))
        .reverse();
      if (!rows.length) continue;
      const rosterItem = rosterById.get(c.id);
      const relStr =
        rosterItem?.rel || String(c.pro_profile?.relationship || '').trim() || (c.line_unlocked ? '熟识联系人' : c.occupation || '同城联系人');
      windowContacts.push({
        char: c,
        rel: relStr,
        rows,
        latestRealAt: Number(rows[rows.length - 1]?.created_at) || 0,
      });
    }
    windowContacts.sort((a, b) => b.latestRealAt - a.latestRealAt);
    for (const entry of windowContacts.slice(0, 8)) {
      const { char: c, rel, rows } = entry;
      const msgLines = rows
        .map(m => {
          const ts = m.world_time_ms ? `[${formatWorldTime(m.world_time_ms).short_label}] ` : '';
          const chTag = m.channel !== 'line' ? `[${CHAT_CHANNEL_LABELS[m.channel] || m.channel}] ` : '';
          const who = m.sender === 'user' ? '用户' : c.name;
          const txt = String(m.content || '').trim()
            ? `「${trimClean(m.content, 260)}」`
            : m.image_caption
              ? `[发了照片：${trimClean(m.image_caption, 110)}]`
              : '';
          return txt ? `${ts}${chTag}${who}：${txt}` : '';
        })
        .filter(Boolean)
        .join(' ／ ');
      if (msgLines) {
        offsceneInboxNotes.push(`- ${c.name}[id=${c.id}]（${rel}）：${msgLines}`);
      }
    }
  }

  // Same-ward public overlap check (only meaningful for offline scenes)
  const sameWardNotes = [];
  if (mode === 'offline' && currentLocation) {
    const locTokens = extractWardTokens(currentLocation);
    if (locTokens.length) {
      for (const item of residentRoster) {
        const live = liveStateAt(item.state, wc.world_ms, LIVE_STATE_HOURS.scene);
        const cTokens = extractWardTokens(`${item.char.tokyo_ward} ${live.current_location || ''}`);
        const shared = locTokens.filter(t => cTokens.includes(t));
        if (shared.length) {
          sameWardNotes.push(`${item.char.name}（${item.rel}，常驻${item.char.tokyo_ward}）`);
        }
      }
    }
  }

  const globalRecentDigest =
    mode !== 'offline' ? buildGlobalRecentLineWorldDigest([...activeSet]) : { totalCount: 0, contactCount: 0, blocks: [] };

  if (
    !residentRoster.length &&
    !recentTraces.length &&
    !sameWardNotes.length &&
    !offsceneInboxNotes.length &&
    !globalRecentDigest.blocks.length
  ) {
    return '';
  }

  const lines = [
    mode === 'offline'
      ? `【东京常驻人物 Lite 世界书 & 暗线真相（当前未出场角色均以 Lite 常驻；仅叙事引擎/特图草稿可见，绝不等于在场角色已知！）】`
      : `【东京常驻人物 Lite 世界书 & 后台客观世界底本（仅用于维持客观世界一致；严格认知隔离，角色只知道自己合情合理该知道的事！）】`,
  ];

  if (offsceneInboxNotes.length) {
    lines.push(
      `• 本场外出期间（${outingSpanLabel}）手机收发的场外私信实况（仅作你心里有数的后台资料，完整收录外出时段内的真实来信与已发出的回复；外出时手机默认静音收起，这些来信不会主动出现在正文里：不要写手机震动/亮屏/锁屏通知，不要刻意交代「有人发来消息」；内容只有用户本人看得见，在场角色看不到也不会察觉；只有用户本轮明确查看或回复手机时，才以用户视角按原话承接，不当作在场对白，也不要擅自补充未列出的来信）：\n${offsceneInboxNotes.join('\n')}`
    );
  }

  if (globalRecentDigest.blocks.length) {
    lines.push(
      `• 其他联系人的最近私信窗口（不含当前角色自己，共 ${globalRecentDigest.contactCount} 人 / 总计 ${globalRecentDigest.totalCount} 条，按各自独立窗口分块隔开、块内按时间先后排列；仅作后台客观世界参考，你看不见他人的手机屏幕！）：\n${globalRecentDigest.blocks.join('\n')}`
    );
  }

  if (coreFamiliar.length) {
    lines.push(
      `• 用户的伴侣与已结识核心人物（Lite 档案，不在当前现场）：\n${coreFamiliar.map(r => r.lite).join('\n')}`
    );
  }

  if (otherResidents.length) {
    lines.push(
      `• 其他常驻东京核心图鉴人物（Lite 档案，尚未深交/不在现场，若剧情提及或公共街区擦肩请严格贴合此设定）：\n${otherResidents
        .map(r => r.lite)
        .join('\n')}`
    );
  }

  if (recentTraces.length) {
    lines.push(`• 用户近期与其他角色的线下/预约行踪（仅作客观物理前提）：\n${recentTraces.join('\n')}`);
  }

  if (sameWardNotes.length) {
    lines.push(`• 同街区暗线交集：当前地点与以下常驻人物活动片区重合——${sameWardNotes.slice(0, 4).join('、')}（仅公共场合存在极低概率远距离擦肩/偶遇可能，私人房间内绝不强行闯入）。`);
  }

  if (mode === 'offline') {
    lines.push(
      `【绝对反读心与主角记忆连贯铁律（必须严格遵守）】\n` +
        `1. 主角（用户 / 你）拥有 100% 完整亲身记忆：上方「已结识核心人物的记忆时间线」与「近期线下行踪」中凡是用户亲身经历或亲口对其他角色说过的话（例如刚对另一位女生用了什么借口、发出了什么邀约、有什么需要回来和女友通气/串供的事），在代写用户的对白、行动与行动选项时必须 100% 准确承接，绝不能让用户本人失忆或编造前后矛盾的说法！\n` +
        `2. 在场角色默认盲区：在场女角色若当时不在现场，则【默认不知道】用户背着她或她离开后单独对别人说了什么，除非用户主动告诉她、提前在 LINE 里提过、或出现客观物理线索（细微香气、时间差等）！\n` +
        `3. 人物一致性：若剧情提起任何一位已结识或常驻人物，严格按上方 Lite 档案还原她的外形、职业、气质与真实前情。\n` +
        `4. 手机隔离与私信收发：外出时用户的手机默认静音收起，聊天室在后台独立运行，屏幕内容只有用户本人看得见。\n` +
        `   - 不主动提手机：不要主动写手机震动、亮屏、锁屏通知或「有人发来消息」，也不要为了衔接而刻意交代场外私信；用户本轮没提手机或消息时，就当这些来信在正文里不存在，上方私信实况与各 Lite 档案里的「近期私信」都只是你心里有数的后台资料。\n` +
        `   - 在场角色看不见：在场角色看不到屏幕，也读不到场外私信的内容，不会因手机而追问或察觉；只有用户本轮明确把屏幕给她们看、念出来或亲口提起，她们才会知道。\n` +
        `   - 查看消息：只有用户本轮明确查看或回复手机时，才在正文里以用户视角写出，直接承接上方「本场外出期间手机收发的场外私信实况」的原话与 Lite 档案中的知情边界；不替用户预设读完后的反应。\n` +
        `   - 仅在用户明确说明回复内容时代发 LINE：只有当用户本轮输入明确交代了要给某位场外人物发/回什么话（或明确要拍张什么照片发过去）时，才在正文写到你敲字发出（或拍下照片点击发送）为止，并在 <scene_ill> 填 "sent_line_messages":[{"char_id":"对方id","text":"实际发出的文字正文（纯发图可留空）","photo_desc":"若拍了照发过去，填写所拍照片画面的具体文字描述（没拍照留空）"}]；若用户并未说明要回什么（例如只是提起有人来消息、看一眼锁屏或和身边人商量），不要擅自替用户发消息（sent_line_messages 保持 []）。\n` +
        `   - 不编造对面回信：一旦发出消息，正文停在消息发出的动作即可，不要在场内正文里替场外人物预设或编造任何回信或贴图——后台会把你发出的文字与括号照片描述真正投递给对方的 LINE 角色，等对方自然回复后，回信会出现在上方私信实况里，待用户查看手机时再无缝接上！`
    );
  } else {
    lines.push(
      `【客观世界互通与严格认知隔离准则（只知道该知道的事）】\n` +
        `1. 客观世界与行为保持连贯：上方各独立窗口与人物状态共同构成同一时空下的客观事实（各方此刻所处位置、刚刚做过的动作、某件物品落在何处、同屋或同场的真实动静），确保客观世界前后一致、不穿帮。\n` +
        `2. 严格认知隔离（每个「▸」块都是他人手机上的一对一私聊，你看不见别人的聊天屏幕！）：\n` +
        `   - 该知道的事（有合理知情来源才知晓）：① 与你此刻同处一室/同一屋檐下亲眼看得到、亲耳听得到的公开物理动静（如身边人进出厨房、去洗澡、敲门或家里摆在明面上的物件变化）；② 用户在你们自己的对话或过往记忆里亲口告诉过你、发过照片或说漏嘴的事；③ 角色之间按既有关系与记忆原本就公开互通的日常近况。\n` +
        `   - 不该知道的事（无知情来源时一律按完全不知情演绎）：只要不在同一现场、也没人亲口告知，你就【完全不知道】用户在别的窗口跟谁聊了什么、约了什么或藏着什么私密关系（哪怕同处一室，别人低头在手机上敲的字没给你看屏幕你也看不见）。绝不隔空读心、不未卜先知、不莫名旁敲侧击试探，也不凭空说出本不该知道的人名与私聊细节；仅当用户主动提起相关人事物时，再结合客观背景按你自己的真实知情范围自然接话。`
    );
  }

  return lines.join('\n');
}

// ═══════════════════════════════════════════════════════════════
// 4. ASYNC BACKGROUND LINE CONVERSATION COMPRESSOR
//    Rate-limited, debounced, single-flight compressor:
//    - Triggers only after >= (keep + batch) uncompressed messages (default 12 + 24 = 36 msgs, ~8-10 turns)
//    - Enforces per-character real-time cooldown (default 10 minutes)
//    - Waits for a 25s chat pause (debounce) so it never contends with active LINE replies
//    - Global single-flight guard so concurrent characters never hammer the LLM gateway
// ═══════════════════════════════════════════════════════════════

const compressingChars = new Set();
const pendingTimers = new Map();
const lastAutoCompressRealAt = new Map();
let globalCompressRunning = false;

function getCompressPolicy() {
  const autoEnabled = getSetting('memory_compress_auto', true) !== false;
  const keepRecent = Math.max(10, Math.min(60, Number(getSetting('memory_compress_keep', 30)) || 30));
  const batchSize = Math.max(30, Math.min(200, Number(getSetting('memory_compress_every', 60)) || 60));
  const cooldownMin = Math.max(5, Math.min(240, Number(getSetting('memory_compress_cooldown_min', 30)) || 30));
  const debounceSec = Math.max(10, Math.min(120, Number(getSetting('memory_compress_debounce_sec', 30)) || 30));
  return {
    autoEnabled,
    keepRecent,
    batchSize,
    cooldownMs: cooldownMin * 60 * 1000,
    debounceMs: debounceSec * 1000,
  };
}

export async function compressLineMemories(charId, { force = false } = {}) {
  if (compressingChars.has(charId)) {
    return { ok: true, skipped: true, reason: 'already_running' };
  }
  if (!force && globalCompressRunning) {
    return { ok: true, skipped: true, reason: 'global_busy' };
  }
  const char = getCharacter(charId);
  if (!char) return { ok: false, error: 'Character not found' };

  const policy = getCompressPolicy();
  if (!force && !policy.autoEnabled) {
    return { ok: true, skipped: true, reason: 'auto_disabled' };
  }

  const lastAt = lastAutoCompressRealAt.get(charId) || 0;
  if (!force && lastAt > 0 && Date.now() - lastAt < policy.cooldownMs) {
    return { ok: true, skipped: true, reason: 'cooldown' };
  }

  const curState = getCharacterState(char);
  const allUncompressed = db
    .prepare("SELECT * FROM line_messages WHERE character_id = ? AND COALESCE(channel, 'line') = 'line' AND sender != 'system' AND created_at > ? ORDER BY created_at ASC")
    .all(charId, curState.last_compressed_msg_at || 0);

  // Keep the most recent turns verbatim during auto-compression; manual force compresses up to latest 2 turns
  const keepCount = force ? 2 : policy.keepRecent;
  if (!force && allUncompressed.length < policy.keepRecent + policy.batchSize) {
    return { ok: true, skipped: true, pending: allUncompressed.length, threshold: policy.keepRecent + policy.batchSize };
  }
  const toCompress = allUncompressed.length > keepCount
    ? allUncompressed.slice(0, allUncompressed.length - keepCount)
    : force
      ? allUncompressed
      : [];
  if (!toCompress.length) {
    return { ok: true, skipped: true, reason: 'nothing_to_compress' };
  }

  compressingChars.add(charId);
  globalCompressRunning = true;
  try {
    const wc = getWorldClock();
    const firstMs = toCompress[0].world_time_ms || wc.world_ms;
    const lastMs = toCompress[toCompress.length - 1].world_time_ms || wc.world_ms;
    const spanLabel = formatWorldTime(lastMs).short_label;

    const userLabel = getUserMemoryLabel();
    const userPromptRule = getUserMemoryPromptRule();
    const transcriptSpeaker = userNameInMemory() || '男主';
    const transcript = toCompress
      .map(m => {
        const who = m.sender === 'user' ? transcriptSpeaker : char.name;
        const ts = m.world_time_ms ? `[${formatWorldTime(m.world_time_ms).time_str}] ` : '';
        const body = m.content || (m.image_caption ? `[发送照片：${m.image_caption}]` : '[图片]');
        return `${ts}${who}：${body}`;
      })
      .join('\n');

    const existingMems = listCharacterMemories(charId, { includeArchived: false, limit: 12 })
      .map(m => `- [${m.world_time_label}] ${m.summary}`)
      .join('\n');

    const sys = `你是角色个人记忆整理与状态同步引擎。
请针对【${char.name}】把刚刚结束的这段 LINE 聊天整理为：
1. 按不同话题或事件拆分为 1~4 条短小清晰的【第一人称记忆】（每条 35~85 字，不要把多件事揉成一大段长文；memories 必须用「我…」书写，${userPromptRule}，严禁用「${char.name}」「她」等第三人称写自己！完整保留具体互动、约定、称呼变化、关系转折、亲密进展、地点或对方透露的信息，不要空泛抒情）；
2. 更新【${char.name}】此刻的「实时认知状态」（其中 inner_thought 用自然的脑内 OS 闪念视角，顺着当下情绪或眼前事自然冒出，默认省略主语「我/我觉得」，不要写成句句带「我」的日记汇报腔）。

当前世界时间：${wc.full_label}
原有状态：${JSON.stringify(curState)}
已有近期记忆：
${existingMems || '（暂无）'}

只输出一个严格合法 JSON（不要 markdown 代码块）：
{
  "memories": [
    {"summary": "第一人称事实记忆（35~95字，以「我…」书写，${userPromptRule}）", "kind": "compressed_chat 或 promise 或 event", "importance": 3}
  ],
  "state_patch": {
    "current_location": "若对话提及新地点则更新，否则空字符串",
    "current_activity": "当前在做什么，否则空字符串",
    "current_outfit": "若对话提及换装或穿着则更新，否则空字符串",
    "recent_experience": "一句话概括刚经历的事",
    "inner_thought": "一句自然的脑内 OS 心里话（默认省略主语「我/我觉得」，写脑海里直接闪过的当下念头或情绪）",
    "user_impression": "结合原有 user_impression 与本段对话，平实更新她此刻对${userLabel}的整体主观印象（30~90字；不带昨晚/今晚等时间词，如实保留她的身份分寸、现实顾虑或慢热距离，不因几句闲聊就把好感拔高成深层依赖；无实质变化留空）",
    "new_promises": [{"content": "本段新立下的待兑现邀约或具体计划（常态相处规矩不填；无新约定填[]）", "world_time": "换算后的约定目标时间（如 10月26日 周一 15:00；未定具体时间留空，不要填对话发生时的时间）"}],
    "fulfilled_promises": ["本段对话中已兑现、取消或改期作废的旧约定，没有填[]"],
    "relationship_update": "仅当本段对话明确确立/改变了双方客观关系定位（如正式确认交往、达成明确新约定关系、分手等）才平实填写简短新定位，普通闲聊升温一律留空字符串"
  }
}`;

    const raw = await callLlm(
      [
        { role: 'system', content: sys },
        { role: 'user', content: `待压缩的 LINE 对话记录（共 ${toCompress.length} 条）：\n${transcript}` },
      ],
      { temperature: 0.25, timeoutMs: 40000 }
    );
    const parsed = extractJsonFromLlm(raw);
    const createdMemories = [];
    const memArr = Array.isArray(parsed.memories) ? parsed.memories.slice(0, 5) : [];
    for (const m of memArr) {
      const cleanSummary = String(m?.summary || '').replace(/\s*\n+\s*/g, ' ').trim();
      if (!cleanSummary) continue;
      const saved = recordCharacterMemory({
        characterId: charId,
        source: 'compressed',
        kind: String(m.kind || 'compressed_chat'),
        summary: cleanSummary,
        importance: Number(m.importance) || 3,
        worldTimeMs: lastMs,
      });
      if (saved) createdMemories.push(saved);
    }

    const patch = parsed.state_patch && typeof parsed.state_patch === 'object' ? parsed.state_patch : {};
    // Support legacy active_promises output if returned, without letting an accidental empty array wipe unrelated promises
    if (Array.isArray(patch.active_promises) && patch.active_promises.length === 0) {
      delete patch.active_promises;
    }
    patch.last_compressed_msg_at = toCompress[toCompress.length - 1].created_at;
    const updatedState = patchCharacterState(charId, patch);
    if (patch.relationship_update) {
      applyRelationshipUpdate(charId, { relationship: patch.relationship_update });
    }

    // Core memories are kept permanently without auto-archiving; only prune routine social/offscreen excess
    pruneExcessRoutineMemories(charId);

    lastAutoCompressRealAt.set(charId, Date.now());
    console.log(`[memory] compressed ${toCompress.length} LINE msgs for ${char.name} -> +${createdMemories.length} memories`);
    return { ok: true, compressed_count: toCompress.length, memories: createdMemories, state: updatedState };
  } catch (err) {
    console.warn(`[memory] compressLineMemories(${char.name}) failed:`, err?.message || err);
    return { ok: false, error: String(err?.message || err) };
  } finally {
    compressingChars.delete(charId);
    globalCompressRunning = false;
  }
}

async function maybeRollupOldMemories(charId) {
  const active = db
    .prepare('SELECT * FROM character_memories WHERE character_id = ? AND archived = 0 ORDER BY world_time_ms ASC, created_at ASC')
    .all(charId);
  if (active.length <= 50) return;
  const candidates = active.slice(0, active.length - 25).filter(m => m.importance < 5);
  if (candidates.length < 20) return;
  const char = getCharacter(charId);
  const text = candidates.map(m => `- [${m.world_time_label}] ${m.summary}`).join('\n');
  try {
    const raw = await callLlm(
      [
        {
          role: 'system',
          content: `请站在【${char?.name || '角色'}】本人的第一人称视角（「我…」），将以下较早零散记忆压缩合并为 1 条精炼连贯的过往阶段回顾（90~160字，${getUserMemoryPromptRule()}，严禁用第三人称写自己，保留关键事件、约定与关系变化）。只输出纯文本摘要，不要 JSON 或代码块。`,
        },
        { role: 'user', content: text },
      ],
      { temperature: 0.2, timeoutMs: 30000 }
    );
    const rollupSummary = String(raw || '').trim();
    if (rollupSummary) {
      const lastCand = candidates[candidates.length - 1];
      recordCharacterMemory({
        characterId: charId,
        source: 'rollup',
        kind: 'rollup',
        summary: rollupSummary,
        importance: 4,
        worldTimeMs: lastCand.world_time_ms,
      });
      const ids = candidates.map(c => c.id);
      const placeholders = ids.map(() => '?').join(',');
      db.prepare(`UPDATE character_memories SET archived = 1 WHERE id IN (${placeholders})`).run(...ids);
      console.log(`[memory] rolled up ${ids.length} old memories for ${char?.name}`);
    }
  } catch (err) {
    console.warn('[memory] rollup skipped:', err?.message || err);
  }
}

export function maybeScheduleLineCompression(charId) {
  const policy = getCompressPolicy();
  if (!policy.autoEnabled || compressingChars.has(charId)) return;

  // Always reset debounce timer whenever user sends a new message so we never contend with active chatting!
  const prevTimer = pendingTimers.get(charId);
  if (prevTimer) clearTimeout(prevTimer);

  const count = countUncompressedLineMessages(charId);
  if (count < policy.keepRecent + policy.batchSize) return;

  const lastAt = lastAutoCompressRealAt.get(charId) || 0;
  if (lastAt > 0 && Date.now() - lastAt < policy.cooldownMs) return;

  const timer = setTimeout(() => {
    pendingTimers.delete(charId);
    if (!globalCompressRunning && !compressingChars.has(charId)) {
      void compressLineMemories(charId, { force: false });
    }
  }, policy.debounceMs);
  pendingTimers.set(charId, timer);
}

// ═══════════════════════════════════════════════════════════════
// 5. INTIMATE LEDGER (6 CLEAN FIELDS) & LAZY OFFSCREEN EVOLUTION
//    Fields: is_virgin, partner_count, sex_count, oral_count,
//            paizuri_count, anal_count (+ partners dedup & exclusivity)
// ═══════════════════════════════════════════════════════════════

const VALID_REL_STATUSES = ['单身', '有男友', '暧昧中', '已婚', '与你交往中'];

export function normalizeIntimateStats(raw = {}, char = null) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const nonNeg = v => Math.max(0, Math.round(Number(v) || 0));
  const partners = Array.isArray(r.partners)
    ? [...new Set(r.partners.map(x => String(x || '').trim()).filter(Boolean))].slice(0, 60)
    : [];
  const onlyUserPartner = partners.length === 1 && /^(?:你|用户|玩家|主角|you|user)$/i.test(partners[0]);
  const isExclOnlyUser = onlyUserPartner || (r.relationship_status === '与你交往中' && nonNeg(r.partner_count) <= 1);

  const hasSplit = r.other_sex_count !== undefined || r.other_oral_count !== undefined;
  let userSexCount, otherSexCount, userOralCount, otherOralCount, userPaizuriCount, otherPaizuriCount, userAnalCount, otherAnalCount;
  if (hasSplit) {
    userSexCount = nonNeg(r.user_sex_count);
    otherSexCount = nonNeg(r.other_sex_count);
    userOralCount = nonNeg(r.user_oral_count);
    otherOralCount = nonNeg(r.other_oral_count);
    userPaizuriCount = nonNeg(r.user_paizuri_count);
    otherPaizuriCount = nonNeg(r.other_paizuri_count);
    userAnalCount = nonNeg(r.user_anal_count);
    otherAnalCount = nonNeg(r.other_anal_count);
  } else if (isExclOnlyUser && r.user_sex_count === undefined) {
    userSexCount = nonNeg(r.sex_count); otherSexCount = 0;
    userOralCount = nonNeg(r.oral_count); otherOralCount = 0;
    userPaizuriCount = nonNeg(r.paizuri_count); otherPaizuriCount = 0;
    userAnalCount = nonNeg(r.anal_count); otherAnalCount = 0;
  } else {
    userSexCount = nonNeg(r.user_sex_count); otherSexCount = Math.max(0, nonNeg(r.sex_count) - userSexCount);
    userOralCount = nonNeg(r.user_oral_count); otherOralCount = Math.max(0, nonNeg(r.oral_count) - userOralCount);
    userPaizuriCount = nonNeg(r.user_paizuri_count); otherPaizuriCount = Math.max(0, nonNeg(r.paizuri_count) - userPaizuriCount);
    userAnalCount = nonNeg(r.user_anal_count); otherAnalCount = Math.max(0, nonNeg(r.anal_count) - userAnalCount);
  }

  const sexCount = userSexCount + otherSexCount;
  const oralCount = userOralCount + otherOralCount;
  const paizuriCount = userPaizuriCount + otherPaizuriCount;
  const analCount = userAnalCount + otherAnalCount;

  let isVirgin = r.is_virgin !== undefined ? Boolean(r.is_virgin) : sexCount === 0;
  if (sexCount > 0) isVirgin = false;
  let partnerCount = Math.max(nonNeg(r.partner_count), partners.length);
  if (!isVirgin && partnerCount === 0 && sexCount > 0) partnerCount = 1;
  let relStatus = String(r.relationship_status || '').trim();
  if (!VALID_REL_STATUSES.includes(relStatus)) {
    relStatus = '单身';
  }
  return {
    is_virgin: isVirgin,
    partner_count: partnerCount,
    partners,
    user_sex_count: isVirgin ? 0 : userSexCount,
    user_oral_count: userOralCount,
    user_paizuri_count: userPaizuriCount,
    user_anal_count: userAnalCount,
    other_sex_count: isVirgin ? 0 : otherSexCount,
    other_oral_count: otherOralCount,
    other_paizuri_count: otherPaizuriCount,
    other_anal_count: otherAnalCount,
    sex_count: isVirgin ? 0 : sexCount,
    oral_count: oralCount,
    paizuri_count: paizuriCount,
    anal_count: analCount,
    relationship_status: relStatus,
    relationship_note: String(r.relationship_note || '').trim().slice(0, 120),
    virginity_lost_note: String(r.virginity_lost_note || r.virginity_note || '').trim().slice(0, 140),
  };
}

export function getIntimateStats(charOrId) {
  const char = typeof charOrId === 'string' ? getCharacter(charOrId) : charOrId;
  return normalizeIntimateStats(char?.intimate_stats || {}, char);
}

export function updateIntimateStats(charId, patch = {}) {
  const char = getCharacter(charId);
  if (!char) return null;
  const cur = getIntimateStats(char);
  const merged = normalizeIntimateStats({ ...cur, ...patch }, char);
  db.prepare('UPDATE characters SET intimate_stats = ?, updated_at = ? WHERE id = ?').run(
    JSON.stringify(merged),
    Date.now(),
    charId
  );
  return merged;
}

export function applyIntimateDelta(
  charId,
  { partner = '', partner_new = 0, sex = 0, oral = 0, paizuri = 0, anal = 0, world_time_label = '' } = {}
) {
  const char = getCharacter(charId);
  if (!char) return null;
  const dSex = Math.max(0, Math.round(Number(sex) || 0));
  const dOral = Math.max(0, Math.round(Number(oral) || 0));
  const dPaizuri = Math.max(0, Math.round(Number(paizuri) || 0));
  const dAnal = Math.max(0, Math.round(Number(anal) || 0));
  if (dSex + dOral + dPaizuri + dAnal === 0) return getIntimateStats(char);

  const cur = getIntimateStats(char);
  const nextPartners = [...cur.partners];
  let nextPartnerCount = cur.partner_count;
  const cleanPartner = String(partner || '').trim();
  if (cleanPartner) {
    if (!nextPartners.includes(cleanPartner)) {
      nextPartners.push(cleanPartner);
      nextPartnerCount = Math.max(nextPartnerCount + 1, nextPartners.length);
    }
  } else if (Number(partner_new) > 0) {
    nextPartnerCount += Math.round(Number(partner_new));
  } else if (nextPartnerCount === 0 && (dSex > 0 || dOral > 0 || dPaizuri > 0 || dAnal > 0)) {
    nextPartnerCount = 1;
  }

  const wasVirgin = cur.is_virgin;
  const nextSex = cur.sex_count + dSex;
  const nextVirgin = dSex > 0 ? false : wasVirgin;
  let lostNote = cur.virginity_lost_note;
  if (wasVirgin && dSex > 0 && !lostNote) {
    const ts = world_time_label || getWorldClock().short_label;
    lostNote = `${ts} · ${cleanPartner || '伴侣'}`;
  }

  const isUserPartner =
    !cleanPartner ||
    /^(?:你|用户|玩家|主角|you|user)$/i.test(cleanPartner) ||
    cleanPartner.includes('用户') ||
    cleanPartner.includes('玩家');

  return updateIntimateStats(charId, {
    is_virgin: nextVirgin,
    partner_count: nextPartnerCount,
    partners: nextPartners,
    user_sex_count: cur.user_sex_count + (isUserPartner ? dSex : 0),
    user_oral_count: cur.user_oral_count + (isUserPartner ? dOral : 0),
    user_paizuri_count: cur.user_paizuri_count + (isUserPartner ? dPaizuri : 0),
    user_anal_count: cur.user_anal_count + (isUserPartner ? dAnal : 0),
    other_sex_count: cur.other_sex_count + (isUserPartner ? 0 : dSex),
    other_oral_count: cur.other_oral_count + (isUserPartner ? 0 : dOral),
    other_paizuri_count: cur.other_paizuri_count + (isUserPartner ? 0 : dPaizuri),
    other_anal_count: cur.other_anal_count + (isUserPartner ? 0 : dAnal),
    virginity_lost_note: lostNote,
  });
}

const PRESET_INTIMATE_BASELINES = {
  // PornHub 头部成人博主（真实活跃拍摄 + 合作搭档与私下实战）
  char_reina: { is_virgin: false, partner_count: 24, sex_count: 138, oral_count: 165, paizuri_count: 92, anal_count: 14 },
  char_soyeon: { is_virgin: false, partner_count: 16, sex_count: 94, oral_count: 112, paizuri_count: 58, anal_count: 8 },
  char_moeka: { is_virgin: false, partner_count: 14, sex_count: 86, oral_count: 98, paizuri_count: 115, anal_count: 6 },
  // Velvet 东京顶级接单伴游（高端指名回头客 + 多年夜场/私密经验）
  char_saya: { is_virgin: false, partner_count: 42, sex_count: 176, oral_count: 205, paizuri_count: 118, anal_count: 19 },
  char_anastasia: { is_virgin: false, partner_count: 34, sex_count: 148, oral_count: 162, paizuri_count: 74, anal_count: 11 },
  char_rin: { is_virgin: false, partner_count: 58, sex_count: 235, oral_count: 260, paizuri_count: 142, anal_count: 28 },
  char_yuzuki: { is_virgin: false, partner_count: 29, sex_count: 218, oral_count: 240, paizuri_count: 168, anal_count: 15 },
  // 普通都市约会/社交成年女性
  char_chloe: { is_virgin: false, partner_count: 6, sex_count: 48, oral_count: 42, paizuri_count: 18, anal_count: 3 },
  char_elena: { is_virgin: false, partner_count: 7, sex_count: 64, oral_count: 52, paizuri_count: 12, anal_count: 4 },
  char_mio: { is_virgin: false, partner_count: 3, sex_count: 27, oral_count: 24, paizuri_count: 19, anal_count: 0 },
  char_wanqing: { is_virgin: false, partner_count: 1, sex_count: 16, oral_count: 11, paizuri_count: 5, anal_count: 0 },
};

function stableSeedHash(str) {
  let h = 2166136261;
  for (const ch of String(str || '')) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h >>> 0);
}

function pickRange(seed, salt, min, max) {
  const n = stableSeedHash(`${seed}_${salt}`);
  return min + (n % (max - min + 1));
}

export function backfillInitialIntimateStats({ forceRecalibrateLow = false } = {}) {
  const wc = getWorldClock();
  // Read raw persisted JSON directly from SQLite; listCharacters() hydrates '{}' with default is_virgin:true!
  const rawRows = db.prepare('SELECT id, intimate_stats FROM characters').all();
  const rawStatsById = new Map();
  for (const r of rawRows) {
    try {
      const parsed = JSON.parse(r.intimate_stats || '{}');
      rawStatsById.set(r.id, parsed && typeof parsed === 'object' ? parsed : {});
    } catch {
      rawStatsById.set(r.id, {});
    }
  }
  const chars = listCharacters();
  for (const c of chars) {
    const raw = rawStatsById.get(c.id) || {};
    const alreadyInitialized = Object.keys(raw).length > 0 && raw.is_virgin !== undefined;
    if (alreadyInitialized && !forceRecalibrateLow) continue;

    let init;
    if (PRESET_INTIMATE_BASELINES[c.id]) {
      init = PRESET_INTIMATE_BASELINES[c.id];
    } else {
      const rel = `${c.pro_profile?.relationship || ''} ${c.secret_side || ''}`;
      const isGirlfriend = /女友|女朋友|恋人|老婆|妻子|伴侣|被你彻底驯化/.test(rel);
      const isVelvet = Boolean(c.apps_enabled?.velvet || c.velvet_available);
      const isPhub = Boolean(c.apps_enabled?.phub);
      const isOfOnly = Boolean(c.apps_enabled?.onlyfans) && !isVelvet && !isPhub;
      const cup = String(c.cup_size || 'D').toUpperCase();
      const bustyMult = ['F', 'G', 'H', 'I', 'J'].includes(cup) ? 1.35 : cup === 'E' ? 1.15 : 0.85;
      const ageBonus = Math.max(0, (Number(c.age) || 24) - 22) * 3;

      if (isGirlfriend) {
        init = {
          is_virgin: false,
          partner_count: 1,
          partners: ['你'],
          sex_count: pickRange(c.id, 'gf_s', 24, 48),
          oral_count: pickRange(c.id, 'gf_o', 20, 42),
          paizuri_count: Math.round(pickRange(c.id, 'gf_p', 12, 32) * bustyMult),
          anal_count: pickRange(c.id, 'gf_a', 0, 3),
        };
      } else if (isVelvet) {
        const partners = pickRange(c.id, 'v_pt', 26, 54);
        const sex = pickRange(c.id, 'v_s', 110, 210) + ageBonus * 2;
        init = {
          is_virgin: false,
          partner_count: partners,
          sex_count: sex,
          oral_count: Math.round(sex * 1.15),
          paizuri_count: Math.round(pickRange(c.id, 'v_p', 48, 96) * bustyMult),
          anal_count: pickRange(c.id, 'v_a', 6, 20),
        };
      } else if (isPhub) {
        const partners = pickRange(c.id, 'ph_pt', 15, 34);
        const sex = pickRange(c.id, 'ph_s', 78, 156) + ageBonus;
        init = {
          is_virgin: false,
          partner_count: partners,
          sex_count: sex,
          oral_count: Math.round(sex * 1.12),
          paizuri_count: Math.round(pickRange(c.id, 'ph_p', 38, 86) * bustyMult),
          anal_count: pickRange(c.id, 'ph_a', 4, 16),
        };
      } else if (isOfOnly) {
        const partners = pickRange(c.id, 'of_pt', 4, 10);
        const sex = pickRange(c.id, 'of_s', 38, 82) + ageBonus;
        init = {
          is_virgin: false,
          partner_count: partners,
          sex_count: sex,
          oral_count: Math.round(sex * 0.92),
          paizuri_count: Math.round(pickRange(c.id, 'of_p', 18, 46) * bustyMult),
          anal_count: pickRange(c.id, 'of_a', 1, 6),
        };
      } else {
        const age = Number(c.age) || 24;
        const partners = age >= 27 ? pickRange(c.id, 'nm_pt', 3, 8) : pickRange(c.id, 'nm_pt', 1, 4);
        const sex = age >= 27 ? pickRange(c.id, 'nm_s', 32, 78) : pickRange(c.id, 'nm_s', 12, 38);
        init = {
          is_virgin: false,
          partner_count: partners,
          sex_count: sex,
          oral_count: Math.round(sex * 0.82),
          paizuri_count: Math.round(pickRange(c.id, 'nm_p', 6, 22) * bustyMult),
          anal_count: age >= 27 ? pickRange(c.id, 'nm_a', 0, 4) : 0,
        };
      }
    }
    const normalized = normalizeIntimateStats(init, c);
    db.prepare('UPDATE characters SET intimate_stats = ?, last_sim_world_ms = CASE WHEN last_sim_world_ms = 0 THEN ? ELSE last_sim_world_ms END WHERE id = ?').run(
      JSON.stringify(normalized),
      wc.world_ms,
      c.id
    );
  }
}

let worldEvolveRunning = false;
let worldEvolveQueuedOpts = null;

export async function evolveOffscreenWorld({ charId = null, minElapsedHours = 12, force = false, allowProactiveLine = true } = {}) {
  if (worldEvolveRunning) {
    if (!charId) {
      worldEvolveQueuedOpts = {
        minElapsedHours: Math.min(worldEvolveQueuedOpts?.minElapsedHours || 12, Math.max(1, Number(minElapsedHours) || 12)),
        force: Boolean(worldEvolveQueuedOpts?.force || force),
        allowProactiveLine: Boolean(worldEvolveQueuedOpts?.allowProactiveLine ?? allowProactiveLine),
      };
    }
    return { ok: true, skipped: true, reason: 'already_running' };
  }
  const wc = getWorldClock();
  const all = charId ? [getCharacter(charId)].filter(Boolean) : listActiveCharacters().filter(c => c.source !== 'ambient');
  const minMs = Math.max(1, Number(minElapsedHours) || 12) * 3600 * 1000;

  let targets = all.filter(c => {
    if (String(c.gender || 'female').toLowerCase() === 'male') return false;
    if (force) return true;
    const lastMs =
      Number(c.last_sim_world_ms) ||
      getCharacterStateFieldWorldMs(c, 'recent_experience') ||
      getCharacterStateFieldWorldMs(c, 'inner_thought') ||
      0;
    if (lastMs <= 0) return false;
    return wc.world_ms - lastMs >= minMs;
  });

  if (!targets.length) {
    // Anchor uninitialized timestamps so future time jumps have a clean baseline
    for (const c of all) {
      if (!c.last_sim_world_ms) {
        db.prepare('UPDATE characters SET last_sim_world_ms = ? WHERE id = ?').run(wc.world_ms, c.id);
      }
    }
    return { ok: true, skipped: true, reason: 'not_enough_world_time_elapsed', updated: [] };
  }

  // Prioritize LINE contacts + characters with active peer_ties + Velvet/PHub active cast, cap to 6 characters!
  targets.sort((a, b) => {
    const aTies = getCharacterState(a).peer_ties.length > 0 ? 1 : 0;
    const bTies = getCharacterState(b).peer_ties.length > 0 ? 1 : 0;
    return (Number(b.line_unlocked) - Number(a.line_unlocked)) || (bTies - aTies);
  });
  targets = targets.slice(0, 6);
  // Ensure at least 1 linked peer partner is present in targets when an active peer_tie exists so their relationship can evolve together!
  for (const c of [...targets]) {
    if (targets.length >= 7) break;
    const ties = getCharacterState(c).peer_ties || [];
    for (const t of ties) {
      if (!targets.some(x => x.id === t.char_id)) {
        const peerObj = getCharacter(t.char_id);
        if (peerObj && peerObj.is_enabled) {
          targets.push(peerObj);
          break;
        }
      }
    }
  }

  // Roll probabilistic character-to-character relationship evolution opportunities!
  // - Existing peer_ties (e.g. followed/commented on X): ~48% chance (65% on manual force) to progress 1 natural step!
  // - Same-ward X neighbors without prior tie: ~18% small chance of organic X discovery / neighborhood encounter!
  const peerOpportunities = [];
  const seenPairs = new Set();
  for (const a of targets) {
    const stA = getCharacterState(a);
    for (const tie of stA.peer_ties || []) {
      const b = targets.find(x => x.id === tie.char_id) || getCharacter(tie.char_id);
      if (!b || !b.is_enabled) continue;
      const pairKey = [a.id, b.id].sort().join('::');
      if (seenPairs.has(pairKey)) continue;
      seenPairs.add(pairKey);
      const prob = force ? 0.65 : 0.48;
      if (Math.random() < prob) {
        peerOpportunities.push({
          char_a_id: a.id,
          char_a_name: a.name,
          char_b_id: b.id,
          char_b_name: b.name,
          current_stage: tie.stage,
          recent_note: tie.note,
          same_ward: a.tokyo_ward && a.tokyo_ward === b.tokyo_ward ? a.tokyo_ward : '',
        });
      }
    }
  }
  if (peerOpportunities.length === 0 && targets.length >= 2) {
    for (let i = 0; i < targets.length; i++) {
      for (let j = i + 1; j < targets.length; j++) {
        const a = targets[i];
        const b = targets[j];
        const sameWard = a.tokyo_ward && a.tokyo_ward === b.tokyo_ward;
        const bothX = Boolean(a.apps_enabled?.x && b.apps_enabled?.x);
        if ((sameWard || bothX) && Math.random() < (sameWard ? 0.22 : 0.12)) {
          peerOpportunities.push({
            char_a_id: a.id,
            char_a_name: a.name,
            char_b_id: b.id,
            char_b_name: b.name,
            current_stage: '尚未结识（同城/同街区偶遇或X刷到同城动态契机）',
            recent_note: sameWard ? `两人都常驻在东京「${a.tokyo_ward}」` : '两人都活跃在东京 X 圈子',
            same_ward: sameWard ? a.tokyo_ward : '',
          });
          break;
        }
      }
      if (peerOpportunities.length > 0) break;
    }
  }

  worldEvolveRunning = true;
  try {
    const roster = targets.map(c => {
      const st = getCharacterState(c);
      const stats = getIntimateStats(c);
      const lastMs = Number(c.last_sim_world_ms) || (wc.world_ms - 12 * 3600 * 1000);
      const elapsedH = Math.max(1, Math.round((wc.world_ms - lastMs) / 3600000));
      const recentMems = listCharacterMemories(c.id, { limit: 6 }).map(m => m.summary);
      const uncompressedLine = listUncompressedOrRecentLineMessages(c, { minRecent: 16, maxCap: 120 }).map(m => {
        const ts = m.world_time_ms ? `[${formatWorldTime(m.world_time_ms).short_label}] ` : '';
        const txt = m.content || (m.image_caption ? `[照片: ${m.image_caption}]` : '[照片]');
        return `${ts}${m.sender === 'user' ? '用户' : c.name}：${String(txt).slice(0, 120)}`;
      });
      return {
        character_id: c.id,
        name: c.name,
        age: c.age,
        ward: c.tokyo_ward,
        occupation: c.occupation,
        relationship: c.pro_profile?.relationship || '',
        apps: c.apps_enabled,
        is_virgin: stats.is_virgin,
        persona: String(c.public_persona || '').slice(0, 80),
        secret_side: String(c.secret_side || '').slice(0, 70),
        prev_state: { location: st.current_location, activity: st.current_activity },
        active_promises: (st.active_promises || []).map(p => `${p.world_time ? `[${p.world_time}] ` : ''}${p.content}`),
        peer_ties: st.peer_ties || [],
        recent_memories: recentMems,
        uncompressed_line_chat: uncompressedLine,
        elapsed_hours: elapsedH,
      };
    });

    const peerBlock = peerOpportunities.length
      ? `\n【本次概率命中的角色间关系演进契机（peer_events）】\n本轮随机检定命中了以下角色组合的交集推进机会：\n${JSON.stringify(peerOpportunities, null, 2)}\n请为上述命中的组合自然推进【一小步】真实交情（循序渐进：如单向关注留言 → 回关并在X互动聊穿搭/工作 → 聊得投缘互换私信或约改天在同街区喝咖啡 → 线下偶遇小聚成为熟络朋友；若性格反差大也可产生微妙观察或小竞争，切忌一步登天直接变生死闺蜜，也严禁违背角色曾对用户答应过的规矩！）：\n- 把推进结果填入顶层 "peer_events" 数组；\n- 若两人在 X 上发生了真实评论互动，可填 "x_comment_on_b_or_a" 让系统把这条互动真实写入她的最新 X 推文评论区！`
      : '\n（本轮概率检定未触发跨角色关系事件，"peer_events" 填空数组 [] 即可）';

    const sys = `你是东京都市模拟世界的「惰性台下生活与人物关系网演进引擎」。
当前世界时间：${wc.full_label}（天气：${wc.weather}）。
以下角色在虚拟世界里各自度过了 elapsed_hours 小时。请结合每位角色的真实职业、性格、近期记忆、待兑现约定、未压缩的 LINE 聊天记录（uncompressed_line_chat）、入驻平台与关系排他性，为她们生成真实鲜活且严格承接既有事实时间线的「台下生活近况」与概率命中的「角色间关系演进」。
【演进准则】
1. 凡是 relationship_status 为「与你交往中」且关系备注/记忆里未同意开放玩法或人设保守/高边界/处女且未从事成人伴游职业的角色：严禁背叛或跟别人发生性关系！她们的 intimate_delta 必须全为 0，台下演进围绕她自己的工作、学业、生活琐事、日常人际或待办约定自然展开；角色在台下独立过自己的日子，除原本就深爱同居的伴侣或刚定下迫近见面的情形外，普通熟人、初识或心存顾虑的角色在未见面时不凭空反复想念、盼望用户或在后台自我升温感情。
2. 只有本身非恋爱专一状态且职业/人设明确包含 Velvet 伴游、PornHub 双人实战拍摄、或爱玩型开放生活（非处女）的角色，在经过足够长时间（>=12小时）时，才「有概率」在台下接单/拍片/约会并产生合理小额 intimate_delta（切忌每次都给所有人硬塞性爱，要自然克制真实！）。
3. 每人写出独特贴合自身职业与日常处境的细节，避免发生雷同事件。
4. 若 elapsed_hours 跨度较大（如世界时间大幅跳跃），切勿机械地因系统里缺少新 LINE 或新记忆就一律写成“长期失联/被冷落”；期间双方是否有日常交集，完全按各自与用户的真实关系亲疏、同居/邻里处境、是否正在冷战以及本人性格合理决定，且只作自然背景，不必特意提及或编造大事件。${peerBlock}
只输出严格合法 JSON 对象（不要 markdown 代码块）：
{
  "characters": [
    {
      "character_id": "原样返回",
      "mood": "2~4字此刻日常心情",
      "location": "她此刻所在的具体地点",
      "activity": "她此刻正在做什么",
      "outfit": "她此刻贴合当前时段与场景的日常穿着",
      "recent_experience": "一句话概括这段时间经历的事（25~65字）",
      "inner_thought": "一句自然的脑内 OS 心里话（默认省略主语「我/我觉得」，贴合她此刻手头自己正在忙的事或真实情绪，不必每条都绕回用户）",
      "memory_summary": "站在该角色自己的第一人称视角（「我…」）写精炼台下近况记忆（25~65字，聚焦她自身工作生活近况，不凭空编造对用户的思念升温；若确需提及用户则${getUserMemoryPromptRule()}，禁写第三人称角色名自称）",
      "fulfilled_promises": ["这段时间已自然兑现、过期或作废的旧约定，没有填[]"],
      "intimate_delta": {"partner_new": 0, "partner": "", "sex": 0, "oral": 0, "paizuri": 0, "anal": 0}
    }
  ],
  "peer_events": [
    {
      "char_a_id": "角色A的id",
      "char_b_id": "角色B的id",
      "stage_for_a": "A视角的关系阶段（如 X互关网友 / 同区聊得来的朋友）",
      "note_for_a": "A对B的最新近况印象（20~55字）",
      "memory_for_a": "站在角色A自己的第一人称视角（「我和…」）写具体互动记忆（30~75字）",
      "stage_for_b": "B视角的关系阶段",
      "note_for_b": "B对A的最新近况印象（20~55字）",
      "memory_for_b": "站在角色B自己的第一人称视角（「我和…」）写具体互动记忆（30~75字）",
      "x_interaction": null 或 {
        "post_owner_id": "两人中被评论最新X推文的那一方id",
        "commenter_id": "去留言的另一方id",
        "comment": "留言方在X评论区写的话（15~60字）",
        "owner_reply": "推文主人回复她的话（15~60字）"
      }
    }
  ]
}`;

    const raw = await callLlm(
      [
        { role: 'system', content: sys },
        { role: 'user', content: `待演进角色列表：\n${JSON.stringify(roster, null, 2)}` },
      ],
      { temperature: 0.88, idleTimeoutMs: 60000, maxTotalMs: 180000 }
    );
    const parsedOut = extractJsonFromLlm(raw);
    const list = Array.isArray(parsedOut) ? parsedOut : (Array.isArray(parsedOut?.characters) ? parsedOut.characters : []);
    const peerEvents = !Array.isArray(parsedOut) && Array.isArray(parsedOut?.peer_events) ? parsedOut.peer_events : [];
    const updated = [];
    const peerSummaries = [];

    for (const item of list) {
      const c = targets.find(t => t.id === item?.character_id);
      if (!c) continue;
      const stats = getIntimateStats(c);

      patchCharacterState(
        c.id,
        {
          current_location: item.location || '',
          current_activity: item.activity || '',
          current_outfit: item.outfit || '',
          recent_experience: item.recent_experience || '',
          inner_thought: item.inner_thought || '',
          fulfilled_promises: Array.isArray(item.fulfilled_promises) ? item.fulfilled_promises : [],
        },
        { worldTimeMs: wc.world_ms }
      );
      if (item.mood && String(item.mood).trim()) {
        db.prepare('UPDATE characters SET mood = ?, updated_at = ? WHERE id = ?').run(
          String(item.mood).trim().slice(0, 12),
          Date.now(),
          c.id
        );
      }

      if (item.memory_summary) {
        recordCharacterMemory({
          characterId: c.id,
          source: 'offscreen',
          kind: 'event',
          summary: String(item.memory_summary).trim(),
          importance: 2,
          worldTimeMs: wc.world_ms,
        });
      }

      // Hard server-side guardrail: NEVER allow offscreen intimate_delta on exclusive partners or virgins!
      let appliedDelta = null;
      const d = item.intimate_delta;
      const isDatingUser = String(c.relationship_status || "").trim() === "与你交往中";
      if (d && !isDatingUser && !stats.is_virgin) {
        const total = (Number(d.sex) || 0) + (Number(d.oral) || 0) + (Number(d.paizuri) || 0) + (Number(d.anal) || 0);
        if (total > 0) {
          appliedDelta = applyIntimateDelta(c.id, {
            partner: String(d.partner || '').trim(),
            partner_new: Math.min(2, Number(d.partner_new) || 0),
            sex: Math.min(2, Number(d.sex) || 0),
            oral: Math.min(2, Number(d.oral) || 0),
            paizuri: Math.min(2, Number(d.paizuri) || 0),
            anal: Math.min(1, Number(d.anal) || 0),
            world_time_label: wc.short_label,
          });
        }
      }

      db.prepare('UPDATE characters SET last_sim_world_ms = ? WHERE id = ?').run(wc.world_ms, c.id);
      updated.push({
        character_id: c.id,
        name: c.name,
        summary: String(item.memory_summary || item.recent_experience || '').trim(),
        intimate_updated: Boolean(appliedDelta),
      });
    }

    // Apply bilateral peer-to-peer relationship updates, dual memories, and real X comment traces!
    for (const pe of peerEvents.slice(0, 3)) {
      const charA = getCharacter(pe?.char_a_id);
      const charB = getCharacter(pe?.char_b_id);
      if (!charA || !charB || charA.id === charB.id) continue;
      upsertBilateralPeerTie(charA.id, charB.id, {
        stageA: pe.stage_for_a || '结识好友',
        noteA: pe.note_for_a || '',
        stageB: pe.stage_for_b || pe.stage_for_a || '结识好友',
        noteB: pe.note_for_b || '',
        worldTimeLabel: wc.short_label,
      });
      if (pe.memory_for_a) {
        recordCharacterMemory({
          characterId: charA.id,
          source: 'offscreen',
          kind: 'social_interact',
          summary: String(pe.memory_for_a).trim(),
          importance: 3,
          worldTimeMs: wc.world_ms,
        });
      }
      if (pe.memory_for_b) {
        recordCharacterMemory({
          characterId: charB.id,
          source: 'offscreen',
          kind: 'social_interact',
          summary: String(pe.memory_for_b).trim(),
          importance: 3,
          worldTimeMs: wc.world_ms,
        });
      }
      const xi = pe.x_interaction;
      if (xi && xi.post_owner_id && xi.commenter_id && xi.comment) {
        const owner = getCharacter(xi.post_owner_id);
        const commenter = getCharacter(xi.commenter_id);
        const latestPost = owner
          ? db.prepare('SELECT * FROM x_posts WHERE character_id = ? AND is_alt = 0 ORDER BY created_at DESC LIMIT 1').get(owner.id)
          : null;
        if (latestPost && commenter) {
          const nowTs = Date.now();
          db.prepare(
            `INSERT INTO x_comments (id, post_id, character_id, author_name, handle, content, likes, created_at, world_time_ms)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(
            uuidv4(),
            latestPost.id,
            commenter.id,
            commenter.x_display_name || commenter.name,
            commenter.x_handle || `@${commenter.id}`,
            String(xi.comment).trim().slice(0, 200),
            Math.floor(2 + Math.random() * 14),
            nowTs,
            wc.world_ms
          );
          if (xi.owner_reply) {
            db.prepare(
              `INSERT INTO x_comments (id, post_id, character_id, author_name, handle, content, likes, created_at, world_time_ms)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
            ).run(
              uuidv4(),
              latestPost.id,
              owner.id,
              latestPost.author_name || owner.name,
              latestPost.handle || owner.x_handle || `@${owner.id}`,
              String(xi.owner_reply).trim().slice(0, 200),
              Math.floor(1 + Math.random() * 10),
              nowTs + 1000,
              wc.world_ms + 60000
            );
          }
        }
      }
      peerSummaries.push(`${charA.name} ⇄ ${charB.name}：${pe.stage_for_a || '关系推进'}`);
    }

    // Stamp any remaining target that LLM omitted
    for (const c of targets) {
      db.prepare('UPDATE characters SET last_sim_world_ms = ? WHERE id = ?').run(wc.world_ms, c.id);
    }

    if (peerSummaries.length && updated.length) {
      updated[0].summary = `【关系进展】${peerSummaries[0]}｜${updated[0].summary}`;
    }

    let proactiveSent = [];
    if (allowProactiveLine && getSetting('proactive_line_enabled', true) !== false && Math.random() < (force ? 0.45 : 0.32)) {
      try {
        const proRes = await generateProactiveLineMessages({
          maxSenders: 1,
          worldTimeMs: wc.world_ms,
          triggerReason: 'world_evolve',
        });
        proactiveSent = proRes.sent || [];
      } catch (proErr) {
        console.warn('[world-evolve:proactive-line] skipped:', proErr?.message || proErr);
      }
    }

    console.log(
      `[world-evolve] simulated ${updated.length} characters, ${peerSummaries.length} peer events & ${proactiveSent.length} proactive LINE pings at ${wc.short_label}`
    );
    return { ok: true, world_clock: wc, updated, peer_events: peerSummaries, proactive_line: proactiveSent };
  } catch (err) {
    console.warn('[world-evolve] failed:', err?.message || err);
    return { ok: false, error: String(err?.message || err) };
  } finally {
    worldEvolveRunning = false;
    if (worldEvolveQueuedOpts) {
      const queued = worldEvolveQueuedOpts;
      worldEvolveQueuedOpts = null;
      setImmediate(() => {
        void evolveOffscreenWorld(queued).catch(() => {});
      });
    }
  }
}

let proactiveLineInFlight = false;
const RECENT_LINE_SHARE_WINDOW = 150;

export function computeProactiveLineShareWeights({
  candidateIds = null,
  excludeCharIds = [],
  effectiveWorldMs = 0,
  minSilenceMinutes = 30,
  windowSize = RECENT_LINE_SHARE_WINDOW,
} = {}) {
  const excluded = new Set((Array.isArray(excludeCharIds) ? excludeCharIds : [excludeCharIds]).map(String).filter(Boolean));
  // Also exclude characters currently face-to-face with the user in an active unsettled offline scene
  const activeOfflineRows = db.prepare("SELECT character_ids FROM offline_sessions WHERE status = 'active'").all();
  for (const r of activeOfflineRows) {
    try {
      for (const id of JSON.parse(r.character_ids || '[]')) {
        if (id) excluded.add(String(id));
      }
    } catch {}
  }

  const poolIds = Array.isArray(candidateIds) && candidateIds.length ? new Set(candidateIds.map(String)) : null;
  const lastLineStmt = db.prepare(
    "SELECT sender, content, is_read, world_time_ms, created_at FROM line_messages WHERE character_id = ? AND COALESCE(channel, 'line') = 'line' AND sender != 'system' ORDER BY created_at DESC LIMIT 1"
  );

  const eligible = listActiveCharacters().filter(c => {
    if (!c.line_unlocked || c.source === 'ambient' || excluded.has(c.id)) return false;
    if (poolIds && !poolIds.has(c.id)) return false;
    const last = lastLineStmt.get(c.id);
    // Never double-text if she already has an unread AI bubble waiting
    if (last && last.sender === 'ai' && Number(last.is_read) === 0) return false;
    if (minSilenceMinutes > 0 && effectiveWorldMs > 0 && last && Number(last.world_time_ms) > 0) {
      const gapMs = effectiveWorldMs - Number(last.world_time_ms);
      if (gapMs >= 0 && gapMs < minSilenceMinutes * 60_000) return false;
    }
    return true;
  });

  if (!eligible.length) {
    return { totalWindowMsgs: 0, totalWeight: 0, items: [] };
  }

  const recentRows = db
    .prepare(
      `SELECT character_id FROM line_messages
       WHERE COALESCE(channel, 'line') = 'line'
         AND sender IN ('user', 'ai')
         AND (trim(content) != '' OR trim(image_caption) != '' OR trim(image_scene_tags) != '')
       ORDER BY created_at DESC
       LIMIT ?`
    )
    .all(Math.max(20, Math.min(500, Number(windowSize) || RECENT_LINE_SHARE_WINDOW)));

  const countsByChar = new Map();
  for (const row of recentRows) {
    const cid = String(row.character_id || '');
    if (!cid) continue;
    countsByChar.set(cid, (countsByChar.get(cid) || 0) + 1);
  }
  const totalWindowMsgs = recentRows.length;

  const rawItems = eligible.map(c => {
    const recentCount = countsByChar.get(c.id) || 0;
    // Probability weight is directly proportional to her share of recent LINE messages
    // (with a tiny 0.25 floor so newly added contacts aren't mathematically 0 forever)
    const weight = totalWindowMsgs > 0 ? recentCount + 0.25 : 1;
    return { char: c, recentCount, weight };
  });

  const totalWeight = rawItems.reduce((acc, x) => acc + x.weight, 0);
  const items = rawItems
    .map(x => ({
      ...x,
      share: totalWeight > 0 ? x.weight / totalWeight : 0,
    }))
    .sort((a, b) => b.weight - a.weight);

  return { totalWindowMsgs, totalWeight, items };
}

export function sampleWeightedProactiveSenders(items = [], count = 1, rng = Math.random) {
  const pool = items.filter(x => x && x.weight > 0).map(x => ({ ...x }));
  const picked = [];
  const targetCount = Math.max(1, Math.min(pool.length, Number(count) || 1));
  for (let k = 0; k < targetCount && pool.length > 0; k++) {
    const sumW = pool.reduce((acc, x) => acc + x.weight, 0);
    if (sumW <= 0) break;
    let r = rng() * sumW;
    let chosenIdx = pool.length - 1;
    for (let i = 0; i < pool.length; i++) {
      r -= pool[i].weight;
      if (r <= 0) {
        chosenIdx = i;
        break;
      }
    }
    picked.push(pool[chosenIdx]);
    pool.splice(chosenIdx, 1);
  }
  return picked;
}

export function maybeTickAutonomousProactiveLine() {
  if (proactiveLineInFlight) return { triggered: false, reason: 'in_flight' };
  if (getSetting('proactive_line_enabled', true) === false) return { triggered: false, reason: 'disabled' };

  const wc = getWorldClock();
  // Quiet sleeping hours (02:00 ~ 07:59 world time)
  if (wc.hour >= 2 && wc.hour < 8) return { triggered: false, reason: 'sleeping_hours' };

  const nowReal = Date.now();
  const state = getSetting('proactive_line_tick_state', null);
  if (!state || typeof state !== 'object' || !Number.isFinite(Number(state.last_world_ms)) || wc.world_ms < Number(state.last_world_ms)) {
    setSetting('proactive_line_tick_state', { last_world_ms: wc.world_ms, last_real_ms: nowReal });
    return { triggered: false, reason: 'initialized' };
  }

  const elapsedRealMs = nowReal - (Number(state.last_real_ms) || 0);
  if (elapsedRealMs < 90_000) {
    return { triggered: false, reason: 'real_cooldown' };
  }

  const elapsedWorldMin = (wc.world_ms - Number(state.last_world_ms)) / 60_000;
  if (elapsedWorldMin < 60) {
    return { triggered: false, reason: 'world_cooldown' };
  }

  // Advance anchor immediately so we check once per ~60+ world minutes
  setSetting('proactive_line_tick_state', { last_world_ms: wc.world_ms, last_real_ms: nowReal });

  const effHours = Math.min(5, Math.max(0.5, elapsedWorldMin / 60));
  const triggerProb = Math.min(0.58, 1 - Math.pow(0.82, effHours));
  if (Math.random() >= triggerProb) {
    return { triggered: false, reason: 'dice_miss', prob: triggerProb };
  }

  void generateProactiveLineMessages({
    maxSenders: 1,
    worldTimeMs: wc.world_ms,
    triggerReason: 'time_tick',
  }).catch(err => {
    console.warn('[proactive-line:tick] skipped:', err?.message || err);
  });
  return { triggered: true, prob: triggerProb };
}

export async function generateProactiveLineMessages({
  charId = '',
  candidateIds = null,
  excludeCharIds = [],
  maxSenders = 1,
  worldTimeMs = 0,
  triggerReason = 'time_tick', // 'time_tick' | 'multiday_settle' | 'world_evolve' | 'manual_single'
  contextNote = '',
  markRead = false,
} = {}) {
  const explicitSingleId = String(charId || '').trim();
  const isManual = triggerReason === 'manual_single';
  if (!isManual && getSetting('proactive_line_enabled', true) === false) {
    return { ok: true, skipped: true, reason: 'disabled', sent: [] };
  }
  if (!explicitSingleId && proactiveLineInFlight && !isManual) {
    return { ok: true, skipped: true, reason: 'busy', sent: [] };
  }

  const baseWc = getWorldClock();
  const effectiveWorldMs = Number(worldTimeMs) > 0 ? Number(worldTimeMs) : baseWc.world_ms;
  const wcFmt = formatWorldTime(effectiveWorldMs);
  if (!isManual && wcFmt.hour >= 2 && wcFmt.hour < 8) {
    return { ok: true, skipped: true, reason: 'sleeping_hours', sent: [] };
  }

  const userProfile = getUserProfile();


  let chosenItems = [];
  if (explicitSingleId) {
    const target = getCharacter(explicitSingleId);
    if (!target || target.is_enabled === false) {
      throw new Error('未找到该角色');
    }
    if (!target.line_unlocked) {
      upsertCharacter({ id: target.id, line_unlocked: true });
    }
    chosenItems = [{ char: getCharacter(explicitSingleId) || target, recentCount: 0, share: 1 }];
  } else {
    const minSilence = triggerReason === 'multiday_settle' ? 15 : 35;
    const weighted = computeProactiveLineShareWeights({
      candidateIds,
      excludeCharIds,
      effectiveWorldMs,
      minSilenceMinutes: minSilence,
      windowSize: RECENT_LINE_SHARE_WINDOW,
    });
    if (!weighted.items.length) {
      return { ok: true, skipped: true, reason: 'no_eligible_contacts', sent: [] };
    }
    const desiredCount = Math.max(1, Math.min(2, Number(maxSenders) || 1));
    chosenItems = sampleWeightedProactiveSenders(weighted.items, desiredCount);
  }

  const candidates = chosenItems.map(x => x.char);
  const capSenders = candidates.length;
  if (!capSenders) {
    return { ok: true, skipped: true, reason: 'no_eligible_contacts', sent: [] };
  }

  // Sync autonomous tick anchor so a settlement/evolve ping doesn't double-fire right afterward
  setSetting('proactive_line_tick_state', { last_world_ms: effectiveWorldMs, last_real_ms: Date.now() });

  if (!explicitSingleId) proactiveLineInFlight = true;
  try {
    const candidateBriefs = chosenItems.map(({ char: c, recentCount, share }) => {
      const st = getCharacterState(c);
      const stats = getIntimateStats(c);
      const live = liveStateAt(st, effectiveWorldMs);
      const rawRecentMsgs = listUncompressedOrRecentLineMessages(c, { minRecent: 24, maxCap: 150 });
      const lastLineMs = rawRecentMsgs.length ? Number(rawRecentMsgs[rawRecentMsgs.length - 1].world_time_ms) || 0 : 0;
      const silenceHours = lastLineMs > 0 && effectiveWorldMs > lastLineMs ? (effectiveWorldMs - lastLineMs) / 3600_000 : 0;
      const silenceGapNote =
        !rawRecentMsgs.length
          ? '尚未在 LINE 发过消息'
          : silenceHours >= 36
            ? `上一条记录在案的消息在约 ${Math.round(silenceHours / 24)} 天前（不要硬接几天前的半截旧话头；记录留白不等于硬性失联——期间是否有过日常交集完全按两人当前关系亲疏、同居/冷战处境与性格合理拿捏，无需机械质问“怎么这么久没联系”，也不要刻意提这段空白期，按符合两人当下关系的自然温度随口聊起新日常即可）`
            : silenceHours >= 1
              ? `距离上一条 LINE 消息已过去约 ${Math.round(silenceHours)} 小时`
              : `距离上一条 LINE 消息约 ${Math.max(1, Math.round(silenceHours * 60))} 分钟`;
      const recentMsgs = rawRecentMsgs
        .map(m => {
          const ts = m.world_time_ms ? `[${formatWorldTime(m.world_time_ms).short_label}] ` : '';
          const txt = m.content || (m.image_caption ? `[照片: ${m.image_caption}]` : '[照片]');
          return `${ts}${m.sender === 'user' ? '用户' : c.name}：${String(txt).slice(0, 130)}`;
        })
        .join('\n');
      const recentMems = listCharacterMemories(c.id, { limit: 8 })
        .map(m => `- [${m.world_time_label}] ${m.summary}`)
        .join('\n');
      const samples = Array.isArray(c.speech_samples) ? c.speech_samples.slice(0, 2).join(' ／ ') : '';
      return [
        `角色：${c.name}（id="${c.id}"，${String(c.gender || 'female').toLowerCase() === 'male' ? '男性联系人，' : ''}${c.age}岁，${c.occupation}，常驻：${c.tokyo_ward}｜近期与用户 LINE 互动热度占比：${Math.round(share * 100)}%，近窗共 ${recentCount} 条）`,
        `LINE 时间间隔：${silenceGapNote}`,
        `关系与情感状态：${c.pro_profile?.relationship || '熟人/好友'} ｜ 感情=${stats.relationship_status} ｜ 心情=${c.mood}`,
        String(c.gender || 'female').toLowerCase() === 'male' ? `男性联系人设定：${String(c.backstory || c.public_persona || '').slice(0, 420)}` : `性格与说话口吻：对外=${c.public_persona} ｜ 私下=${c.private_persona} ｜ 口吻=${c.speech_style || '自然日常'}${samples ? ` ｜ 语感参考：${samples}` : ''}`,
        c.pro_profile?.self_narration ? `个人背景节选：${String(c.pro_profile.self_narration).slice(0, 200)}` : '',
        live.current_location ? `此刻所在：${live.current_location}` : '',
        live.current_activity ? `此刻状态：${live.current_activity}` : '',
        live.recent_experience ? `近期经历：${live.recent_experience}` : '',
        live.inner_thought ? `此刻心声：${live.inner_thought}` : '',
        st.user_impression ? `眼中的用户：${st.user_impression}` : '',
        (st.active_promises || []).length
          ? `待兑现约定：${st.active_promises.map(p => `${p.world_time ? `[${p.world_time}] ` : ''}${p.content}`).join('；')}`
          : '',
        recentMems ? `近期核心记忆：\n${recentMems}` : '',
        recentMsgs
          ? `最近 LINE 聊天记录：\n${recentMsgs}`
          : '最近 LINE 聊天记录：（目前还没有发过第一条消息——请顺着既定关系与当下处境自然破冰开口）',
      ]
        .filter(Boolean)
        .join('\n');
    });

    const crossWorldDigest = buildGlobalRecentLineWorldDigest(candidates.map(c => c.id));
    const crossWorldNote = crossWorldDigest.blocks.length
      ? `后台客观世界其他联系人的独立私信窗口（不含候选角色自己，总计 ${crossWorldDigest.totalCount} 条，按人分块隔开；仅用于对齐客观世界状态与同屋动静，严格遵守认知隔离——角色完全看不见他人的手机私聊屏幕，只知道自己亲眼所见、亲耳所闻或曾被告知的事，不隔空读心或试探未知私事）：\n${crossWorldDigest.blocks.join('\n')}\n`
      : '';

    const sys = `你是东京都市模拟世界的「LINE 自然来信生成引擎」。
当前世界时间：${wcFmt.full_label}（天气：${wcFmt.weather}）。
用户：${describeUser(userProfile)}。
${contextNote ? `当前时间节点背景（不在场的角色不可读心知晓未公开的私密细节）：${contextNote}\n` : ''}${crossWorldNote}下方是由系统按「与用户近期 LINE 聊天条数占比」概率抽中的角色。请顺着她此刻的时段、当下状态与生活切面，自然发出她刚刚在「${wcFmt.short_label}」摸出手机发给用户的消息：
1. 话题自然多元，不必总是邀约：把她当成一个拥有完整日常的真实的人，主动发消息不要动辄往约见面、一起出门或追问后续安排上引。大多数时候更自然的是随口聊起生活里的小事与吐槽、刚看过的电影/剧/书/展览、听到的歌、刷到的趣事、刚忙完手头事后的片刻心情，或各种兴趣爱好；她的兴趣与谈资不必局限或照搬档案人设里写死的那几项，可以符合性格与生活背景地自由延展。如果当下确实顺理成章想邀约或跟进已有约定，也可以自然提起，不刻意回避，一切以自然而然为准。避免空洞机械的「在吗」「在干嘛」；若最近一句聊天刚说过马上要睡或此刻打扰极不合逻辑，也可将该角色的 messages 设为空数组 [] 跳过。
2. 完全贴合她本人的私下性格、关系阶段与打字习惯（条数与长短顺应角色本人风格，随口 1 条或连发几条皆可，避免固定三段式；真实手机打字不用句号「。」，气泡末尾直接不加标点收尾或自然用 ~、？、！、…… 等，不加整句引号，不写小说旁白动作描写），需要时自然承接之前聊天的余温或近期记忆。
3. 若此刻顺手拍张照发给用户十分自然，可附带 photo 对象（含简短 caption 与 12~16 个英文 Danbooru scene_tags，不含人名与 1boy）；普通日常文字闲聊 photo 填 null。

只输出严格合法 JSON 对象（不要 markdown 代码块）：
{
  "senders": [
    {
      "character_id": "原样返回角色id",
      "messages": ["顺应角色习惯自然发出的消息（1条或多条皆可）"],
      "photo": null
    }
  ]
}`;

    const raw = await callLlm(
      [
        { role: 'system', content: sys },
        { role: 'user', content: `候选 LINE 联系人档案：\n\n${candidateBriefs.join('\n\n===\n\n')}` },
      ],
      {
        model: getProProfileModel(),
        reasoningEffort: 'low',
        temperature: 0.88,
        idleTimeoutMs: 60000,
        maxTotalMs: 140000,
      }
    );

    const parsed = extractJsonFromLlm(raw) || {};
    const senderList = Array.isArray(parsed?.senders) ? parsed.senders.slice(0, capSenders) : [];
    const sentReport = [];
    let nowTs = Date.now();

    const insertMsgStmt = db.prepare(
      `INSERT INTO line_messages (id, character_id, channel, sender, content, image_url, image_caption, image_scene_tags, outfit_mode, v5_shot_json, is_read, created_at, world_time_ms)
       VALUES (?, ?, 'line', 'ai', ?, '', ?, ?, ?, ?, ?, ?, ?)`
    );

    for (let sIdx = 0; sIdx < senderList.length; sIdx++) {
      const item = senderList[sIdx];
      const char =
        candidates.find(c => c.id === item?.character_id) ||
        (explicitSingleId ? candidates[0] : null);
      if (!char) continue;
      if (sentReport.some(r => r.character_id === char.id)) continue;

      const bubbles = polishLineBubbles(Array.isArray(item?.messages) ? item.messages : [], char);
      const photo = item?.photo && typeof item.photo === 'object' && String(item.photo.scene_tags || '').trim() ? item.photo : null;
      if (!bubbles.length && !photo) continue;

      // Fresh landing-time world timestamp (within 0~2 minutes of effectiveWorldMs so zero multi-day ghosting!)
      const msgWorldMs = Math.max(1, effectiveWorldMs - (senderList.length - 1 - sIdx) * 60_000);
      const readFlag = markRead ? 1 : 0;
      const insertedIds = [];

      for (const b of bubbles) {
        const mid = uuidv4();
        insertMsgStmt.run(mid, char.id, b, '', '', 'everyday', '', readFlag, nowTs++, msgWorldMs);
        insertedIds.push(mid);
      }

      if (photo) {
        const pid = uuidv4();
        const outfitMode = ['everyday', 'private', 'glam', 'custom'].includes(String(photo.outfit_mode || '').toLowerCase())
          ? String(photo.outfit_mode).toLowerCase()
          : 'everyday';
        const shotJson = JSON.stringify({ cast: ['self'], outfit_mode: outfitMode });
        insertMsgStmt.run(
          pid,
          char.id,
          '',
          String(photo.caption || '').trim().slice(0, 120),
          String(photo.scene_tags || '').trim(),
          outfitMode,
          shotJson,
          readFlag,
          nowTs++,
          msgWorldMs
        );
        insertedIds.push(pid);
      }

      db.prepare('UPDATE characters SET updated_at = ? WHERE id = ?').run(nowTs++, char.id);
      sentReport.push({
        character_id: char.id,
        name: char.name,
        preview: bubbles[bubbles.length - 1] || (photo?.caption ? `[照片] ${photo.caption}` : '发来了一条新消息'),
        count: insertedIds.length,
        world_time_ms: msgWorldMs,
      });
    }

    return { ok: true, world_clock: wcFmt, sent: sentReport };
  } finally {
    if (!explicitSingleId) proactiveLineInFlight = false;
  }
}
