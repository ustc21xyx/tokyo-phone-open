// Tokyo's fictional calendar uses UTC components as local wall-clock values.
// No part of it depends on the worker host's timezone.
const WEEKDAYS_ZH = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
export const DEFAULT_WORLD_ORIGIN = Object.freeze({
  anchor_world_ms: Date.UTC(2026, 9, 16, 20, 30),
  speed: 1,
  weather: '秋夜微风',
});

export function validWorldMs(ms) {
  return Number.isFinite(ms) && ms > 0 && Number.isFinite(new Date(ms).getTime());
}

export function worldTimeFromParts(year, month, day, hour = 0, minute = 0, second = 0) {
  const ms = Date.UTC(year, month - 1, day, hour, minute, second);
  const d = new Date(ms);
  // Date.UTC normalizes Feb 30, 24:15, etc. rather than rejecting bad input.
  if (d.getUTCFullYear() !== year || d.getUTCMonth() + 1 !== month || d.getUTCDate() !== day ||
      d.getUTCHours() !== hour || d.getUTCMinutes() !== minute || d.getUTCSeconds() !== second) return null;
  return validWorldMs(ms) ? ms : null;
}

export function parseIsoLocalToWorldMs(value, { embedded = false } = {}) {
  const text = String(value ?? '').trim();
  const match = text.match(/(?<!\d)(\d{4})-(\d{1,2})-(\d{1,2})[T\s]+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?(?![\d:])/);
  if (!match || (!embedded && match[0] !== text)) return null;
  return worldTimeFromParts(...match.slice(1).map(part => Number(part || 0)));
}

export function worldAnchorMs(record) {
  const ms = Number(record?.anchor_world_ms ?? record?.world_ms);
  return validWorldMs(ms) ? ms : parseIsoLocalToWorldMs(record?.iso_local || record?.set_iso);
}

export function nextWorldSlot(worldMs, { hour, minute, tomorrow = false }) {
  const d = new Date(worldMs);
  d.setUTCHours(hour, minute, 0, 0);
  if (tomorrow || d.getTime() <= worldMs) d.setUTCDate(d.getUTCDate() + 1);
  return d.getTime();
}

export function formatWorldTime(worldMs) {
  const ms = validWorldMs(Number(worldMs)) ? Number(worldMs) : DEFAULT_WORLD_ORIGIN.anchor_world_ms;
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + 1;
  const day = d.getUTCDate();
  const hh = d.getUTCHours();
  const mm = d.getUTCMinutes();
  const wk = WEEKDAYS_ZH[d.getUTCDay()];
  const pad = n => String(n).padStart(2, '0');

  let dayPeriod = '深夜';
  if (hh >= 5 && hh < 9) dayPeriod = '清晨';
  else if (hh >= 9 && hh < 12) dayPeriod = '上午';
  else if (hh >= 12 && hh < 14) dayPeriod = '中午';
  else if (hh >= 14 && hh < 18) dayPeriod = '下午';
  else if (hh >= 18 && hh < 22) dayPeriod = '夜晚';
  else if (hh >= 22) dayPeriod = '深夜';

  const date_str = `${m}月${day}日`;
  const time_str = `${pad(hh)}:${pad(mm)}`;
  const iso_local = `${y}-${pad(m)}-${pad(day)} ${time_str}`;
  const short_label = `${date_str} ${wk} ${time_str}`;
  const full_label = `${y}年${date_str} ${wk} ${time_str}（${dayPeriod}）`;
  return {
    world_ms: ms,
    year: y,
    month: m,
    day,
    hour: hh,
    minute: mm,
    weekday_str: wk,
    day_period: dayPeriod,
    date_str,
    time_str,
    iso_local,
    short_label,
    full_label,
  };
}

export function formatRelativeWorldGap(olderMs, newerMs) {
  if (!olderMs || !newerMs || olderMs >= newerMs) return '';
  const diffMin = Math.round((newerMs - olderMs) / 60000);
  if (diffMin < 2) return '刚才';
  if (diffMin < 60) return `${diffMin}分钟前`;
  const diffH = Math.round(diffMin / 60);
  if (diffH < 24) return `${diffH}小时前`;
  const diffD = Math.round(diffH / 24);
  return `${diffD}天前`;
}
