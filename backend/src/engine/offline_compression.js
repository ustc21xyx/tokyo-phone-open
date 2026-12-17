// Memory compression for long offline scenes, modelled on the Memory-Context SillyTavern plugin:
// every N turns (delayed by a few so the latest stay in view) are written into the participants'
// timeline memories. Turns leave the prompts only once those memories are saved, never by position
// alone. The turns themselves are not changed.
import { userNameInMemory } from './user_profile.js';
import { createHash } from 'node:crypto';
import { atomicWrite, db, getCharacter, getSetting } from './db.js';
import { callJsonLlmWithAutoContinue } from './ai_service.js';
import { sceneMemoryGroups } from './offline_memories.js';
import { formatWorldTime } from './world_time.js';
import { deleteCharacterMemory, getUserMemoryPromptRule, recordCharacterMemory } from './memory_service.js';

const DEFAULT_EVERY_TURNS = 30;
const DEFAULT_DELAY_TURNS = 5;
const MAX_MEMORIES_PER_CHARACTER = 10;
const MAX_EXTRACT_ATTEMPTS = 3;

const runningSessions = new Set();
const heldSessions = new Set();

function buildSystemPrompt() {
  return `你是东京线下剧情的个人记忆分段整理器。请把「本段现场记录」拆分成多条短小清晰的【第一人称角色记忆】，分别挂到对应的相关角色名下。写入后，这段原文会从后续上下文收起，后续全靠这些记忆了解这段经历。
要求：
1. 【严格第一人称「我」】：每条 summary 都必须站在该角色自己的视角用「我…」书写（用过去式，提及在场其他角色直呼其名；只写具体发生的事实与动作，不做心理分析，不用「暧昧气氛」「权力博弈」之类的抽象定性），严禁写成「某某在…」「她…」等第三人称旁白！现场记录里的第二人称「你」指男主；在记忆里一律${getUserMemoryPromptRule()}。
2. 【按小事件拆分成多段短记忆，严禁揉成一大段长文】：不要把整段剧情塞进一条两三百字的大长段里！请顺着时间推进，按独立的小事件、动作场景或对话节点拆分成多条短记忆，**每条控制在 35~90 字左右**，写清地点、在场的人、具体动作经过和结果。
3. 【挂在相关角色名下，每人可一次挂多条】：每段小事件有谁在场亲历或被告知，就挂在谁的 memories 下（各自用自己的「我」视角书写）；同一角色在本段经历了几个节点就按时间先后挂几条（1~${MAX_MEMORIES_PER_CHARACTER} 条均可）。本段完全没出现且不知情的角色 memories 填 []。「already_recorded」里已记录的内容不要重复。
4. 【具体细节与关键事实完整保留】：说过的话写清具体内容；约定、条件、秘密要写明具体指什么，不用「那个秘密」「那个条件」代替。必须保留：具体动作与互动过程、约定与承诺、称呼与关系变化、身份变化、立下的规则（含催眠、心理暗示、认知改写、主从阶序）、实际发生的亲密行为及次数、交换的物品与联系方式、最新的地点与穿着、尚未收尾的事。
只输出严格合法 JSON（不要 markdown 代码块），名单里的每位角色都要出现（本段未出场者 memories 填 []）：
{"characters":[{"character_id":"原样返回","memories":[{"summary":"35~90字第一人称（我…）单节点记忆","occurred_iso":"YYYY-MM-DD HH:mm（该节点在记录里发生的时间，按先后顺序排列）","importance":4}]}]}`;
}

const turnsSetting = (key, fallback, min, max) =>
  Math.max(min, Math.min(max, Math.round(Number(getSetting(key, fallback) ?? fallback)) || 0));

const loadSession = sessionId => db.prepare('SELECT * FROM offline_sessions WHERE id = ?').get(sessionId);

const loadTurns = sessionId =>
  db
    .prepare('SELECT id, role, content, world_ms FROM offline_turns WHERE session_id = ? ORDER BY turn_index ASC, created_at ASC')
    .all(sessionId);

const fingerprint = turns =>
  createHash('sha256')
    .update(JSON.stringify(turns.map(t => [t.id, t.role, t.content])))
    .digest('hex');

function storedBatches(session) {
  try {
    const value = JSON.parse(session?.compressed_history_json || '[]');
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

function saveBatches(sessionId, batches) {
  db.prepare('UPDATE offline_sessions SET compressed_history_json = ? WHERE id = ?').run(JSON.stringify(batches), sessionId);
}

// The stored batches that still match the start of this history.
function matchBatches(batches, turns) {
  const valid = [];
  let covered = 0;
  for (const batch of batches) {
    const slice = turns.slice(covered, covered + (Number(batch?.turn_count) || 0));
    if (!slice.length || slice.length !== batch.turn_count || fingerprint(slice) !== batch.digest) break;
    valid.push(batch);
    covered += slice.length;
  }
  return { valid, covered };
}

// The turns a prompt still has to carry verbatim; `compressed` earlier ones live in the characters' memories.
export function visibleOfflineTurns(sessionId, turns = []) {
  const { covered } = matchBatches(storedBatches(loadSession(sessionId)), turns);
  return { compressed: covered, turns: turns.slice(covered) };
}

// Memories already written from this scene for one character.
export function compressedSceneMemories(sessionId, characterId) {
  const ids = storedBatches(loadSession(sessionId)).flatMap(b => b.memory_ids || []);
  const find = db.prepare('SELECT summary FROM character_memories WHERE id = ? AND character_id = ? AND archived = 0');
  return ids.map(id => find.get(id, characterId)?.summary).filter(Boolean);
}

const forgetBatches = batches => {
  for (const id of batches.flatMap(b => b.memory_ids || [])) deleteCharacterMemory(id);
};

// Call after turns of an unsettled scene are edited, deleted or rolled back: memories written from
// changed turns are removed, and those turns become visible again.
export function reconcileOfflineCompression(sessionId) {
  const session = loadSession(sessionId);
  if (session?.status !== 'active') return;
  const batches = storedBatches(session);
  const { valid } = matchBatches(batches, loadTurns(sessionId));
  if (valid.length === batches.length) return;
  forgetBatches(batches.slice(valid.length));
  saveBatches(sessionId, valid);
}

// Call before deleting a session: an unsettled scene takes its memories with it.
export function discardOfflineCompression(sessionId) {
  const session = loadSession(sessionId);
  if (session?.status === 'active') forgetBatches(storedBatches(session));
}

// Settlement holds compression off so it cannot add memories the settlement has not seen.
export function holdOfflineCompression(sessionId) {
  heldSessions.add(sessionId);
  return () => heldSessions.delete(sessionId);
}

function openScene(sessionId) {
  if (heldSessions.has(sessionId)) return null;
  const session = loadSession(sessionId);
  return session?.status === 'active' && !session.settle_clock_json ? session : null;
}

// Returns the memories to record, or null when the reply cannot safely stand in for the original turns.
async function extractMemories(sessionId, characters, turns) {
  const actorName = userNameInMemory() || '男主';
  const record = turns
    .map(t => `[${formatWorldTime(t.world_ms).iso_local}] ${t.role === 'user' ? `${actorName}行动` : '线下剧情'}：\n${t.content}`)
    .join('\n\n');
  const roster = characters.map(c => ({
    character_id: c.id,
    name: c.name,
    already_recorded: compressedSceneMemories(sessionId, c.id),
  }));
  const baseMessages = [
    { role: 'system', content: buildSystemPrompt() },
    { role: 'user', content: `登场角色（already_recorded 为此前已记录）：\n${JSON.stringify(roster)}\n\n【本段现场记录】\n${record}` },
  ];
  const retryDelayMs = Math.max(0, Math.min(10000, Number(getSetting('offline_compress_retry_delay_ms', 1200) ?? 1200)));
  const continueDelayMs = Math.min(800, retryDelayMs);

  let lastErr = null;
  for (let attempt = 1; attempt <= MAX_EXTRACT_ATTEMPTS; attempt++) {
    if (!openScene(sessionId)) return null;
    try {
      const { parsed } = await callJsonLlmWithAutoContinue(baseMessages, {
        temperature: Math.min(0.4, 0.2 + (attempt - 1) * 0.06),
        idleTimeoutMs: 150000,
        maxTotalMs: 240000,
        maxContinues: 4,
        continueDelayMs,
        retryDelayMs,
        requireCleanStop: true,
        label: '线下分段记忆压缩',
      });
      const groups = sceneMemoryGroups(
        parsed?.characters,
        characters,
        Number(turns[0].world_ms),
        Number(turns.at(-1).world_ms),
        MAX_MEMORIES_PER_CHARACTER
      );
      const memories = groups.flatMap(group => group.memories);
      if (memories.length) return memories;
      lastErr = new Error('返回结构缺少登场角色或有效记忆条目');
    } catch (err) {
      lastErr = err;
    }
    if (attempt < MAX_EXTRACT_ATTEMPTS && openScene(sessionId)) {
      console.warn(`[offline:compress] attempt ${attempt}/${MAX_EXTRACT_ATTEMPTS} failed (${lastErr?.message || lastErr}), retrying...`);
      if (retryDelayMs > 0) {
        await new Promise(r => setTimeout(r, retryDelayMs * attempt));
      }
    }
  }
  if (lastErr) {
    console.warn(`[offline:compress] exhausted ${MAX_EXTRACT_ATTEMPTS} attempts:`, lastErr?.message || lastErr);
  }
  return null;
}

// Compresses every batch that is due. Returns the number of batches written.
export async function compressOfflineHistory(sessionId) {
  if (runningSessions.has(sessionId)) return 0;
  runningSessions.add(sessionId);
  let written = 0;
  try {
    const every = turnsSetting('offline_compress_every', DEFAULT_EVERY_TURNS, 4, 200);
    const delay = turnsSetting('offline_compress_delay', DEFAULT_DELAY_TURNS, 0, 50);
    for (let session = openScene(sessionId); session; session = openScene(sessionId)) {
      const characters = JSON.parse(session.character_ids || '[]').map(id => getCharacter(id)).filter(Boolean);
      // A solo outing has nobody to remember it, so it stays verbatim.
      if (!characters.length) break;
      const turns = loadTurns(sessionId);
      const { covered } = matchBatches(storedBatches(session), turns);
      const pending = turns.slice(covered);
      if (pending.length < every + delay) break;
      // End on a narrator turn so an action is never separated from what came of it.
      const batch = pending.slice(0, pending.slice(0, every).findLastIndex(t => t.role === 'narrator') + 1);
      if (!batch.length) break;
      const memories = await extractMemories(sessionId, characters, batch);
      if (!memories) {
        console.warn('[offline:compress] reply rejected, turns stay visible');
        break;
      }
      // The story may have been edited, or settlement started, while the model was writing.
      const current = openScene(sessionId);
      if (!current) break;
      const latest = loadTurns(sessionId);
      const now = matchBatches(storedBatches(current), latest);
      if (now.covered !== covered || fingerprint(latest.slice(covered, covered + batch.length)) !== fingerprint(batch)) break;
      atomicWrite(() => {
        const ids = memories.map(m => recordCharacterMemory(m).id);
        saveBatches(sessionId, [...now.valid, { turn_count: batch.length, digest: fingerprint(batch), memory_ids: ids }]);
      });
      written++;
    }
  } catch (err) {
    console.warn('[offline:compress] failed:', err?.message || err);
  } finally {
    runningSessions.delete(sessionId);
  }
  return written;
}

// Runs after a turn is saved, in the background: the player never waits for it.
export function scheduleOfflineCompression(sessionId) {
  if (getSetting('offline_compress_auto', true) === false) return;
  setImmediate(() => void compressOfflineHistory(sessionId));
}
