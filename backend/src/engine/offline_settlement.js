import { atomicWrite, db, getCharacter } from './db.js';
import { reconcileSettlementPatch } from './live_state.js';
import {
  applyIntimateDelta, applyRelationshipUpdate, getCharacterState, getIntimateStats,
  grantPlatformContact, linkCharacterChannelsOnFaceToFace, patchCharacterState,
  recordCharacterMemory, removeFulfilledPromises,
} from './memory_service.js';
import { formatWorldTime, validWorldMs } from './world_time.js';
import { getWorldClock, updateWorldClock } from './world_clock.js';

export class OfflineSceneConflict extends Error {}

function readCheckpoint(raw) {
  if (!raw) return null;
  let saved;
  try { saved = JSON.parse(raw); } catch {}
  if (!validWorldMs(Number(saved?.world_ms)) || !validWorldMs(Number(saved?.base_world_ms))) {
    throw new OfflineSceneConflict('场景的结算时间记录无效，已停止结算以免时间重复推进');
  }
  return saved;
}

function requireCurrentScene(result) {
  if (result.changes !== 1) throw new OfflineSceneConflict('场景已更改或删除，已放弃过期的结算结果');
}

// Two durable boundaries with no transaction held during model I/O:
// 1. Publish the clock and its retry checkpoint together, so chat can resume.
// 2. Commit all participants and close that same checkpoint in a single write.
// A restored save or a second worker cannot accept a previous stream's result.
export function beginSceneSettlement(session, characters, onClockReady) {
  const saved = readCheckpoint(session.settle_clock_json);
  const now = getWorldClock();
  const base = saved ? { ...now, ...formatWorldTime(saved.base_world_ms) } : now;
  const stateAtStart = saved?.state_at_start ??
    Object.fromEntries(characters.map(c => [c.id, { mood: c.mood, state: getCharacterState(c) }]));
  let current = saved ? {
    clock: { ...now, ...formatWorldTime(saved.world_ms) },
    crossedSleep: Boolean(saved.crossed_sleep),
    marker: session.settle_clock_json,
  } : null;
  if (current) onClockReady?.(current.clock);

  function publish({ worldMs, crossedSleep }, weather = '') {
    if (current) return;
    current = atomicWrite(() => {
      const nextWeather = crossedSleep ? String(weather || '').trim().slice(0, 12) : '';
      const clock = worldMs !== base.world_ms || nextWeather
        ? updateWorldClock({ set_world_ms: worldMs, weather: nextWeather || undefined })
        : base;
      const marker = JSON.stringify({
        base_world_ms: base.world_ms,
        world_ms: clock.world_ms,
        crossed_sleep: crossedSleep,
        state_at_start: stateAtStart,
      });
      requireCurrentScene(db.prepare(`
        UPDATE offline_sessions SET settle_clock_json = ?, updated_at = ?
        WHERE id = ? AND status = 'active' AND updated_at = ? AND COALESCE(settle_clock_json, '') = ''
      `).run(marker, Date.now(), session.id, session.updated_at));
      return { clock, crossedSleep, marker };
    });
    onClockReady?.(current.clock);
  }

  function finish(summary, groups, lastTurnMs) {
    const { clock, crossedSleep, marker } = current;
    const settled = atomicWrite(() => {
      const report = groups.map(group => saveParticipant(group, {
        session, wc: clock, crossedSleep, lastTurnMs, atStart: stateAtStart[group.character.id],
      }));
      requireCurrentScene(db.prepare(`
        UPDATE offline_sessions SET status = 'settled', settle_clock_json = '', scene_summary = ?, last_world_ms = ?, updated_at = ?
        WHERE id = ? AND status = 'active' AND settle_clock_json = ?
      `).run(summary, clock.world_ms, Date.now(), session.id, marker));
      return report;
    });
    return {
      ok: true,
      session_id: session.id,
      summary,
      settled,
      world_clock: clock,
      crossed_sleep: crossedSleep,
      time_jumped_minutes: Math.round((clock.world_ms - base.world_ms) / 60_000),
    };
  }

  return { base, get current() { return current; }, publish, finish };
}

// A phone exchange can convey a contact or a memory without exposing all
// existing accounts. Older settlement payloads did not carry the meeting flag.
export function applySceneContacts(id, entry, worldTimeMs, defaultMeeting = true) {
  const metInPerson = entry.met_user_in_person === undefined ? defaultMeeting : entry.met_user_in_person === true;
  if (metInPerson) linkCharacterChannelsOnFaceToFace(id);
  if (Array.isArray(entry.shared_platforms)) {
    const fromChannel = metInPerson ? 'offline' : 'line';
    for (const platform of entry.shared_platforms) grantPlatformContact(id, platform, { fromChannel, worldTimeMs });
  }
  return metInPerson;
}

function saveParticipant({ character, entry, memories }, { session, wc, crossedSleep, lastTurnMs, atStart }) {
  // Chats can change this character after the clock is published; re-read inside the write transaction.
  const fresh = getCharacter(character.id);
  if (!fresh) throw new OfflineSceneConflict('场景角色已删除，已放弃过期的结算结果');
  const freshState = getCharacterState(fresh);
  const metInPerson = applySceneContacts(fresh.id, entry, lastTurnMs);
  for (const memory of memories) {
    if (!recordCharacterMemory(memory)) throw new Error('未能保存角色记忆');
  }
  if (entry.state_patch && typeof entry.state_patch === 'object') {
    const sp = { ...entry.state_patch };
    // Guardrail: never leave a settled character frozen inside a hotel room, public venue, or bed
    const sessLoc = String(session.location || '').trim();
    const locVal = String(sp.current_location || '').trim();
    const sessVenue = sessLoc.split(/[·\s]+/).filter(s => s.length >= 2).slice(-2);
    const isHotelOrPublicVenue = /酒店|套房|客房|宾馆|旅馆|bar|酒吧|清吧|咖啡|餐厅|居酒屋|公园|街头|街角|书店|商场|影院|安达仕|君悦|半岛|丽思/i.test(sessLoc);
    const stillStuckInVenue =
      !locVal ||
      /被窝|主卧大床|床上|客房内|套房内|酒店房/.test(locVal) ||
      (isHotelOrPublicVenue && sessVenue.length > 0 && sessVenue.every(part => locVal.includes(part)));
    if (metInPerson && stillStuckInVenue) {
      const homeWard = String(fresh.tokyo_ward || '').trim();
      sp.current_location = [homeWard, '个人住所'].filter(Boolean).join(' · ');
      if (/被窝|对峙|钻进|赤裸|熟睡|酣睡/.test(String(sp.current_activity || ''))) {
        sp.current_activity = crossedSleep ? '清晨睡醒退房回到住处整理日常' : '已结束线下行程回到住处稍作休整';
      }
    } else if (crossedSleep && /洗漱休息|准备睡|卸妆沐浴|钻进被窝|相拥入眠/.test(String(sp.current_activity || ''))) {
      sp.current_activity = '昨晚安睡一夜，清晨起床整理完毕开启白天的日常';
    }
    // Clear fulfilled promises (and automatically clear matching Velvet bookings for this venue!)
    if (freshState.active_promises.length) {
      sp.active_promises = removeFulfilledPromises(freshState.active_promises, sp.fulfilled_promises, {
        venueParts: metInPerson ? sessVenue : [],
      });
    }
    patchCharacterState(fresh.id, reconcileSettlementPatch(sp, atStart?.state, freshState), { worldTimeMs: wc.world_ms });
    if (sp.relationship_update) {
      applyRelationshipUpdate(fresh.id, { relationship: sp.relationship_update });
    }
  }
  let updatedStats = getIntimateStats(fresh);
  const d = entry.intimate_delta;
  if (metInPerson && d && typeof d === 'object') {
    const sum = (Number(d.sex) || 0) + (Number(d.oral) || 0) + (Number(d.paizuri) || 0) + (Number(d.anal) || 0);
    if (sum > 0) {
      updatedStats = applyIntimateDelta(fresh.id, {
        partner: String(d.partner || '你').trim(),
        sex: Math.min(5, Number(d.sex) || 0),
        oral: Math.min(5, Number(d.oral) || 0),
        paizuri: Math.min(5, Number(d.paizuri) || 0),
        anal: Math.min(5, Number(d.anal) || 0),
        world_time_label: wc.short_label,
      });
    }
  }
  const nextMood =
    atStart && fresh.mood !== atStart.mood ? fresh.mood : String(entry.mood || fresh.mood || '余韵未散').slice(0, 12);
  db.prepare('UPDATE characters SET mood = ?, last_sim_world_ms = ?, updated_at = ? WHERE id = ?').run(
    nextMood,
    Math.max(Number(fresh.last_sim_world_ms) || 0, wc.world_ms),
    Date.now(),
    fresh.id
  );
  return {
    character_id: fresh.id,
    name: fresh.name,
    memories_added: memories.length,
    mood: nextMood,
    intimate_stats: updatedStats,
  };
}
