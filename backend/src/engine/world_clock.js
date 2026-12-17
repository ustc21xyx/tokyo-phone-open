import { getSetting, setSetting } from './db.js';
import {
  DEFAULT_WORLD_ORIGIN,
  formatRelativeWorldGap,
  formatWorldTime,
  nextWorldSlot,
  parseIsoLocalToWorldMs,
  validWorldMs,
  worldAnchorMs,
} from './world_time.js';

const PRESETS = new Map([
  ['next_morning', { hour: 8, minute: 30 }],
  ['next_afternoon', { hour: 15, minute: 0 }],
  ['next_evening', { hour: 21, minute: 0 }],
]);
const MAX_FOREGROUND_HEARTBEAT_GAP_MS = 22_000;
const clampSpeed = value => Math.max(0, Math.min(1440, value));
const realTime = ms => Number.isFinite(Number(ms)) ? Number(ms) : Date.now();

function readAnchor(record) {
  const ms = worldAnchorMs(record);
  if (!ms) return null;
  return {
    anchor_world_ms: ms,
    speed: Number.isFinite(Number(record.speed)) ? clampSpeed(Number(record.speed)) : DEFAULT_WORLD_ORIGIN.speed,
    weather: String(record.weather || '').trim().slice(0, 24) || '晴朗微风',
  };
}

function ensureClockRecord(now) {
  const saved = getSetting('world_clock');
  const anchor = readAnchor(saved);
  if (anchor && Number.isFinite(Number(saved.anchor_real_ms))) {
    return { ...anchor, anchor_real_ms: Number(saved.anchor_real_ms) };
  }
  const origin = anchor ?? readAnchor(getSetting('world_origin_clock')) ?? DEFAULT_WORLD_ORIGIN;
  const initial = { ...origin, anchor_real_ms: now };
  setSetting('world_clock', initial);
  return initial;
}

function clockAt(record, now) {
  const gap = Math.max(0, now - record.anchor_real_ms);
  const elapsed = gap <= MAX_FOREGROUND_HEARTBEAT_GAP_MS ? gap : 0;
  const ms = record.anchor_world_ms + Math.floor(elapsed * record.speed);
  return { ...formatWorldTime(ms), speed: record.speed, weather: record.weather, paused: record.speed === 0 };
}

export function getWorldClock({ nowMs = Date.now() } = {}) {
  const now = realTime(nowMs);
  return clockAt(ensureClockRecord(now), now);
}

export function touchWorldClockHeartbeat({ inForeground = true, nowMs = Date.now() } = {}) {
  const now = realTime(nowMs);
  const record = ensureClockRecord(now);
  const gap = now - record.anchor_real_ms;
  // Discard suspended time. Only a foreground heartbeat may advance the saved anchor.
  const freeze = !inForeground || gap > MAX_FOREGROUND_HEARTBEAT_GAP_MS;
  if ((freeze && gap >= 1000) || (!freeze && gap >= 1500 && record.speed > 0)) {
    record.anchor_real_ms = now;
    if (!freeze) record.anchor_world_ms += Math.floor(gap * record.speed);
    setSetting('world_clock', record);
  }
  return clockAt(record, now);
}

export function updateWorldClock({
  set_iso, set_world_ms, add_minutes, preset, speed, weather, save_as_origin = false,
} = {}) {
  const now = Date.now();
  const cur = getWorldClock({ nowMs: now });
  let ms = cur.world_ms;
  if (set_world_ms != null) ms = Number(set_world_ms);
  else if (set_iso) ms = parseIsoLocalToWorldMs(set_iso);
  if (!validWorldMs(ms)) throw new RangeError('请输入有效的世界日期和时间（YYYY-MM-DD HH:mm）');
  if (add_minutes != null) ms += Math.round(Number(add_minutes)) * 60_000;
  if (PRESETS.has(preset)) ms = nextWorldSlot(ms, PRESETS.get(preset));
  if (!validWorldMs(ms)) throw new RangeError('世界时间超出范围');

  const anchor = {
    anchor_world_ms: ms,
    speed: speed != null && Number.isFinite(Number(speed)) ? clampSpeed(Number(speed)) : cur.speed,
    weather: String(weather ?? '').trim().slice(0, 24) || cur.weather,
  };
  const record = { ...anchor, anchor_real_ms: now };
  setSetting('world_clock', record);
  if (save_as_origin) setSetting('world_origin_clock', anchor);
  return clockAt(record, now);
}

export function resolvePostWorldTimeMs(
  rawIso,
  { nowWorldMs = 0, beforeWorldMs = 0, afterWorldMs = 0, fallbackOffsetMin = 0 } = {}
) {
  const baseNow = Number(nowWorldMs) > 0 ? Number(nowWorldMs) : getWorldClock().world_ms;
  const ceilMs = Number(beforeWorldMs) > 0 ? Math.min(baseNow, Number(beforeWorldMs) - 60_000) : baseNow;
  let ms = parseIsoLocalToWorldMs(rawIso, { embedded: true });
  if (ms !== null) {
    if (ms > ceilMs) {
      if (Number(beforeWorldMs) <= 0 && ms - ceilMs <= 45 * 60_000) {
        ms = ceilMs;
      } else {
        // Shift back by whole 24h days so the LLM's intended time-of-day (e.g. morning/midnight) stays intact!
        const daysBack = Math.max(1, Math.ceil((ms - ceilMs) / 86_400_000));
        ms -= daysBack * 86_400_000;
      }
    }
    if (Number(afterWorldMs) > 0 && ms < Number(afterWorldMs)) {
      ms = Math.min(ceilMs, Number(afterWorldMs) + Math.max(1, Number(fallbackOffsetMin) || 5) * 60_000);
    }
    return Math.max(1, ms);
  }
  const fallback = ceilMs - Math.max(0, Number(fallbackOffsetMin) || 0) * 60_000;
  if (Number(afterWorldMs) > 0 && fallback < Number(afterWorldMs)) {
    return Math.min(ceilMs, Number(afterWorldMs) + Math.max(1, Number(fallbackOffsetMin) || 5) * 60_000);
  }
  return Math.max(1, fallback);
}

export function formatChatTimestampTag(worldTimeMs, nowWorldMs = 0) {
  const ms = Number(worldTimeMs) || 0;
  if (ms <= 0) return '';
  const refNow = Number(nowWorldMs) > 0 ? Number(nowWorldMs) : getWorldClock().world_ms;
  const fmt = formatWorldTime(ms);
  const gap = refNow - ms >= 6 * 3600_000 ? formatRelativeWorldGap(ms, refNow) : '';
  return `[${fmt.short_label}${gap ? ` · ${gap}` : ''}] `;
}
