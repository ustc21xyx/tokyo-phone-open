import { parseIsoLocalToWorldMs, validWorldMs } from './world_time.js';

// The model supplies approximate wall-clock labels, never authority to move an
// event outside the actual scene. Ties are ordered by the memory's created_at;
// pushing each duplicate forward would leak events into a later scene or day.
export function timedSceneMemories(items, firstMs, lastMs, limit = 8) {
  if (!validWorldMs(firstMs) || !validWorldMs(lastMs)) throw new Error('缺少有效的场景时间');
  const start = Math.min(firstMs, lastMs);
  let previous = start;
  return items.slice(0, limit).map((item, index, group) => {
    if (typeof item?.summary !== 'string' || !item.summary.trim()) throw new Error('角色记忆内容为空或格式错误');
    const summary = item.summary.replace(/\s*\n+\s*/g, ' ').trim();
    const candidate = parseIsoLocalToWorldMs(item.occurred_iso, { embedded: true });
    const fallback = group.length === 1
      ? lastMs
      : start + Math.round(((lastMs - start) * (index + 1)) / (group.length + 1));
    const worldTimeMs = Math.max(previous, Math.min(lastMs, candidate ?? fallback));
    previous = worldTimeMs;
    return { summary, worldTimeMs, importance: Number(item.importance) || 4 };
  });
}

// Both compression and settlement remove the original turns from chat context.
// Require one well-formed result per person before letting either do so. A cast
// member with no firsthand knowledge may explicitly return memories: [].
export function sceneMemoryGroups(entries, characters, firstMs, lastMs, limit) {
  if (!Array.isArray(entries) || entries.length !== characters.length) {
    throw new Error('结算结果缺少登场角色或有重复角色');
  }
  const byId = new Map(entries.map(entry => [entry?.character_id, entry]));
  return characters.map(character => {
    const entry = byId.get(character.id);
    byId.delete(character.id);
    if (!Array.isArray(entry?.memories)) throw new Error('缺少角色的记忆列表');
    const memories = timedSceneMemories(entry.memories, firstMs, lastMs, limit).map(memory => ({
      ...memory,
      characterId: character.id,
      source: 'offline',
      kind: 'offline',
    }));
    return { character, entry, memories };
  });
}
