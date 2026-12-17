// Only fields backed by a world-clock observation may be described as "now".
// A message, a memory, or an update to another field does not refresh them.
const LIVE_FIELDS = [
  { key: 'current_location', alias: 'location', aliasLimit: 120 },
  { key: 'current_activity', alias: 'activity', aliasLimit: 160 },
  { key: 'current_outfit', alias: 'outfit', aliasLimit: 160 },
  { key: 'recent_experience' },
  { key: 'inner_thought' },
];
const IMPRESSION = { key: 'user_impression', alias: 'impression' };

export const LIVE_STATE_HOURS = {
  conversation: 4,
  scene: 12,
  lightweightHistory: 72,
  conversationHistory: 96,
};

function worldStamp(value) {
  const ms = Number(value);
  return Number.isFinite(ms) && ms > 0 ? ms : 0;
}

export function liveStateFieldWorldMs(state, key) {
  const stamps = state.state_field_ms;
  // Aggregate timestamps only describe old snapshots with no field clocks.
  if (stamps && LIVE_FIELDS.some(field => Object.hasOwn(stamps, field.key))) {
    return worldStamp(stamps[key]);
  }
  return worldStamp(state.state_world_ms);
}

export function liveStateAgeHours(worldTimeMs, stampMs) {
  // Rewinding the world clock must not turn a later observation into a current one.
  return stampMs > 0 && stampMs <= worldTimeMs ? (worldTimeMs - stampMs) / 3_600_000 : Infinity;
}

export function liveStateAt(state, worldTimeMs, maxHours = LIVE_STATE_HOURS.conversation) {
  const live = {};
  for (const { key } of LIVE_FIELDS) {
    if (state[key] && liveStateAgeHours(worldTimeMs, liveStateFieldWorldMs(state, key)) <= maxHours) {
      live[key] = state[key];
    }
  }
  return live;
}

function fieldValue(patch, { key, alias, aliasLimit }) {
  const clean = (value, limit = 220) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
  return (alias && clean(patch[alias], aliasLimit)) || clean(patch[key]);
}

export function applyLiveStatePatch(current, patch, stampMs) {
  const next = { ...current };
  let updated = false;
  for (const field of LIVE_FIELDS) {
    const value = fieldValue(patch, field);
    if (!value) continue;
    if (!updated) {
      updated = true;
      // Freeze previous ages (including "unknown") before moving the aggregate clock.
      next.state_field_ms = { ...current.state_field_ms };
      for (const { key } of LIVE_FIELDS) {
        if (current[key]) next.state_field_ms[key] = liveStateFieldWorldMs(current, key);
      }
      next.state_world_ms = stampMs;
    }
    next[field.key] = value;
    next.state_field_ms[field.key] = stampMs;
  }
  const impression = fieldValue(patch, IMPRESSION);
  if (impression) next.user_impression = impression;
  return next;
}

export function reconcileSettlementPatch(patch, before, current) {
  const next = { ...patch };
  if (!before) return next;
  // A concurrent reply may confirm the same text with a newer field timestamp.
  // Drop aliases too, or the short spelling would overwrite the protected value.
  for (const { key, alias } of [...LIVE_FIELDS, IMPRESSION]) {
    const changed = current[key] !== before[key];
    const refreshed = current[key] && key !== IMPRESSION.key &&
      liveStateFieldWorldMs(current, key) !== liveStateFieldWorldMs(before, key);
    if (changed || refreshed) {
      delete next[key];
      if (alias) delete next[alias];
    }
  }
  return next;
}
