import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, listCharacters } from './db.js';

export const FACECLAIM_POOL_PATH = path.join(DATA_DIR, 'faceclaim_pool.json');

const FACECLAIM_POOL_CANDIDATES = [
  FACECLAIM_POOL_PATH,
  path.resolve(DATA_DIR, '..', '..', 'shared', 'faceclaim_pool.json'),
  path.resolve(DATA_DIR, '..', 'shared', 'faceclaim_pool.json'),
];

function resolveFaceclaimPoolPath() {
  for (const candidate of FACECLAIM_POOL_CANDIDATES) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

let cachedPool = [];
let cachedMtimeMs = -1;

const FACECLAIM_KEY_ALIASES = new Map([
  ['the shorekeeper (wuthering waves)', 'shorekeeper (wuthering waves)'],
  ['rover (wuthering waves)', 'female rover (wuthering waves)'],
  ['zanni (wuthering waves)', 'zani (wuthering waves)'],
  ['carlotta montelli (wuthering waves)', 'carlotta (wuthering waves)'],
  ['dania (wuthering waves)', 'denia (wuthering waves)'],
]);

export function canonicalizeFaceclaimKey(rawTag) {
  let s = String(rawTag || '')
    .toLowerCase()
    .replace(/_/g, ' ')
    .replace(/\s*\(\s*/g, ' (')
    .replace(/\s*\)\s*/g, ')')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s) return '';
  if (FACECLAIM_KEY_ALIASES.has(s)) return FACECLAIM_KEY_ALIASES.get(s);
  if (s.startsWith('the ') && /\([^()]+\)$/.test(s)) {
    const stripped = s.slice(4).trim();
    return FACECLAIM_KEY_ALIASES.get(stripped) || stripped;
  }
  return s;
}

export function extractCanonicalSeriesTags(text) {
  const out = [];
  const str = String(text || '');
  const re = /(?:^|,\s*)([a-z0-9][a-z0-9_.'\s-]{1,38}?\([^()]{2,40}\))/gi;
  let m;
  while ((m = re.exec(str)) !== null) {
    const key = canonicalizeFaceclaimKey(m[1]);
    if (key && !/\((?:cosplay|alternate costume|variant|ver\.?|outfit)\)$/i.test(key)) {
      out.push(key);
    }
  }
  return out;
}

export function loadFaceclaimPool() {
  try {
    const resolvedPath = resolveFaceclaimPoolPath();
    if (!resolvedPath) return cachedPool;
    const stat = fs.statSync(resolvedPath);
    if (cachedPool.length > 0 && stat.mtimeMs === cachedMtimeMs) {
      return cachedPool;
    }
    const raw = JSON.parse(fs.readFileSync(resolvedPath, 'utf-8'));
    if (Array.isArray(raw)) {
      const seenKeys = new Set();
      const deduped = [];
      for (const x of raw) {
        if (
          !x ||
          x.skip ||
          typeof x.nai_char_tag !== 'string' ||
          !x.nai_char_tag.trim() ||
          typeof x.hair_eyes_marks !== 'string' ||
          !x.hair_eyes_marks.trim()
        ) {
          continue;
        }
        const key = canonicalizeFaceclaimKey(x.nai_char_tag);
        if (!key || seenKeys.has(key)) continue;
        seenKeys.add(key);
        deduped.push(x);
      }
      cachedPool = deduped;
      cachedMtimeMs = stat.mtimeMs;
    }
  } catch (err) {
    console.warn('[faceclaim_service] Failed to load faceclaim_pool.json:', err.message);
  }
  return cachedPool;
}

export function getFaceclaimPoolStats() {
  const pool = loadFaceclaimPool();
  const byCup = {};
  const bySeries = {};
  for (const item of pool) {
    const c = String(item.cup_size || 'D').toUpperCase();
    byCup[c] = (byCup[c] || 0) + 1;
    const ser = String(item.series || (/\(wuthering waves\)/i.test(item.nai_char_tag) ? 'wuthering_waves' : 'general'));
    bySeries[ser] = (bySeries[ser] || 0) + 1;
  }
  return { total: pool.length, byCup, bySeries };
}

const CUP_ORDER = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'];

function cupDistance(c1, c2) {
  const i1 = CUP_ORDER.indexOf(String(c1 || '').toUpperCase().slice(0, 1));
  const i2 = CUP_ORDER.indexOf(String(c2 || '').toUpperCase().slice(0, 1));
  if (i1 < 0 || i2 < 0) return 99;
  return Math.abs(i1 - i2);
}

const VISUAL_HINT_MATCHERS = [
  { hintRe: /白发|银发|银白/, descRe: /白|银/ },
  { hintRe: /金发|黄发|浅金|亚麻/, descRe: /金|亚麻|浅黄/ },
  { hintRe: /黑发|黑长直|乌黑/, descRe: /黑|乌|墨/ },
  { hintRe: /粉发|樱粉|粉红/, descRe: /粉/ },
  { hintRe: /红发|酒红|赤发/, descRe: /红|绯|赤/ },
  { hintRe: /蓝发|冰蓝|水蓝/, descRe: /蓝|青/ },
  { hintRe: /紫发/, descRe: /紫/ },
  { hintRe: /棕发|栗发|茶发/, descRe: /棕|栗|茶|褐发/ },
  { hintRe: /绿发/, descRe: /绿/ },
  { hintRe: /短发|波波头|齐肩/, descRe: /短发|齐肩|及肩|波波|齐耳/ },
  { hintRe: /双马尾/, descRe: /双马尾/ },
  { hintRe: /高马尾|单马尾|马尾/, descRe: /马尾/ },
  { hintRe: /黑长直|长直发/, descRe: /直发|长直/ },
  { hintRe: /姬发|公主切/, descRe: /姬发|齐颊/ },
  { hintRe: /卷发|波浪/, descRe: /卷|波浪/ },
  { hintRe: /麻花辫|编发/, descRe: /辫|编发/ },
  { hintRe: /丸子头|发髻|盘发/, descRe: /髻|丸子|盘发/ },
  { hintRe: /黑皮|小麦|古铜|深肤|褐色肌/, descRe: /小麦|古铜|深褐|健康色|蜜色|褐肤|深色肌/ },
  { hintRe: /冷白皮|白皙|雪白/, descRe: /冷白|瓷白|雪白|象牙白|白皙/ },
  { hintRe: /泪痣|美人痣|眼角痣/, descRe: /痣/ },
  { hintRe: /异色瞳|鸳鸯眼/, descRe: /异色|左眼.*右眼/ },
  { hintRe: /红瞳|红眼/, descRe: /红.*瞳|红.*虹膜|酒红.*眼|绯红/ },
  { hintRe: /金瞳|黄眼|琥珀眼/, descRe: /金.*瞳|金.*虹膜|琥珀/ },
  { hintRe: /紫瞳|紫眼/, descRe: /紫.*瞳|紫.*虹膜|紫罗兰/ },
  { hintRe: /蓝瞳|蓝眼/, descRe: /蓝.*瞳|蓝.*虹膜/ },
  { hintRe: /绿瞳|绿眼|翠瞳/, descRe: /绿.*瞳|绿.*虹膜|翠绿|青碧/ },
  { hintRe: /眼镜|圆框|黑框|细框/, descRe: /眼镜/ },
];

function scoreVisualMatch(entry, combinedHint, { appearanceOnly = false } = {}) {
  if (!combinedHint) return 0;
  const fullDesc = `${entry.hair_eyes_marks || ''} ${entry.body_notes || ''}`;
  let score = 0;
  for (const m of VISUAL_HINT_MATCHERS) {
    if (m.hintRe.test(combinedHint) && m.descRe.test(fullDesc)) {
      score += 3;
    }
  }
  const cup = String(entry.cup_size || 'D').toUpperCase();
  if (/巨乳|爆乳|大胸|波霸|丰满|豪乳/.test(combinedHint) && ['E', 'F', 'G', 'H', 'I', 'J'].includes(cup)) {
    score += 3;
  }
  if (/贫乳|平胸|微乳|小胸|飞机场/.test(combinedHint) && ['A', 'B'].includes(cup)) {
    score += 3;
  }
  if (/高挑|长腿|超模/.test(combinedHint) && Number(entry.height_cm) >= 167) {
    score += 2;
  }
  if (/娇小|小只|矮个/.test(combinedHint) && Number(entry.height_cm) <= 157) {
    score += 2;
  }
  if (!appearanceOnly) {
    const minAge = Number(entry.age_range?.[0]) || 21;
    if (/妹妹|学妹|少女|可爱|甜妹|软妹|大一|大二/.test(combinedHint) && minAge <= 20) {
      score += 2;
      if (Number(entry.height_cm) <= 162) score += 1;
    }
    if (/御姐|熟女|人妻|太太|少妇|女上司|姐姐|成熟/.test(combinedHint) && minAge >= 23) {
      score += 2;
    }
  }
  return score;
}

export function findFaceclaimByTag(rawTag) {
  const key = canonicalizeFaceclaimKey(rawTag);
  if (!key) return null;
  const pool = loadFaceclaimPool();
  return pool.find(x => canonicalizeFaceclaimKey(x.nai_char_tag) === key) || null;
}

export function rollAgeForFaceclaim(entry) {
  const minAge = Math.max(19, Number(entry?.age_range?.[0]) || 20);
  const maxAge = Math.max(minAge, Number(entry?.age_range?.[1]) || minAge + 4);
  const rolledAge = minAge + Math.floor(Math.random() * (maxAge - minAge + 1));
  return { entry, rolledAge, ageRange: [minAge, maxAge] };
}

export function filterFaceclaimByCupOnly({
  cupSize = '',
  existingCharacters = null,
  excludeTags = null,
} = {}) {
  const pool = loadFaceclaimPool();
  if (!pool.length) return { allUnused: [], candidates: [] };

  const chars = existingCharacters || listCharacters();
  const usedTags = new Set();
  for (const c of chars) {
    if (!c.is_enabled && c.source === 'preset') continue;
    const fcKey = canonicalizeFaceclaimKey(c.nai_faceclaim_tag);
    if (fcKey) usedTags.add(fcKey);
    for (const k of extractCanonicalSeriesTags(c.nai_identity_tags)) {
      usedTags.add(k);
    }
  }
  if (excludeTags) {
    for (const t of excludeTags) {
      const k = canonicalizeFaceclaimKey(t);
      if (k) usedTags.add(k);
    }
  }

  let allUnused = pool.filter(x => !usedTags.has(canonicalizeFaceclaimKey(x.nai_char_tag)));
  if (allUnused.length === 0) {
    const batchExcl = new Set([...(excludeTags || [])].map(x => canonicalizeFaceclaimKey(x)).filter(Boolean));
    allUnused = pool.filter(x => !batchExcl.has(canonicalizeFaceclaimKey(x.nai_char_tag)));
    if (allUnused.length === 0) allUnused = [...pool];
  }

  let candidates = [...allUnused];
  const rawCupStr = String(cupSize || '').trim();
  const rawCupUpper = rawCupStr.toUpperCase();
  const singleCupMatch = rawCupUpper.match(/^([A-J])(?:\s*杯|\s*CUP)?$/i);
  if (rawCupUpper === 'E+') {
    const big = candidates.filter(x => ['E', 'F', 'G', 'H', 'I', 'J'].includes(String(x.cup_size || '').toUpperCase().slice(0, 1)));
    if (big.length > 0) candidates = big;
  } else if (rawCupUpper === 'AB') {
    const small = candidates.filter(x => ['A', 'B'].includes(String(x.cup_size || '').toUpperCase().slice(0, 1)));
    if (small.length > 0) candidates = small;
  } else if (singleCupMatch) {
    const cleanCup = singleCupMatch[1];
    const exact = candidates.filter(x => String(x.cup_size || '').toUpperCase().slice(0, 1) === cleanCup);
    if (exact.length > 0) {
      candidates = exact;
    } else {
      const near = candidates.filter(x => cupDistance(x.cup_size, cleanCup) <= 1);
      if (near.length > 0) candidates = near;
    }
  }

  return { allUnused, candidates };
}

export function filterFaceclaimCandidates({
  cupSize = '',
  bodyType = '',
  existingCharacters = null,
  excludeTags = null,
} = {}) {
  const pool = loadFaceclaimPool();
  if (!pool.length) return { allUnused: [], candidates: [] };

  const chars = existingCharacters || listCharacters();
  const usedTags = new Set();
  for (const c of chars) {
    if (!c.is_enabled && c.source === 'preset') continue;
    const fcKey = canonicalizeFaceclaimKey(c.nai_faceclaim_tag);
    if (fcKey) usedTags.add(fcKey);
    for (const k of extractCanonicalSeriesTags(c.nai_identity_tags)) {
      usedTags.add(k);
    }
  }
  if (excludeTags) {
    for (const t of excludeTags) {
      const k = canonicalizeFaceclaimKey(t);
      if (k) usedTags.add(k);
    }
  }

  let allUnused = pool.filter(x => !usedTags.has(canonicalizeFaceclaimKey(x.nai_char_tag)));
  if (allUnused.length === 0) {
    const batchExcl = new Set([...(excludeTags || [])].map(x => canonicalizeFaceclaimKey(x)).filter(Boolean));
    allUnused = pool.filter(x => !batchExcl.has(canonicalizeFaceclaimKey(x.nai_char_tag)));
    if (allUnused.length === 0) allUnused = [...pool];
  }

  let candidates = [...allUnused];

  // 1. Optional locked cupSize filter (supports single letter A-H or custom text like 平胸 / I杯 / 巨乳)
  const rawCupStr = String(cupSize || '').trim();
  if (rawCupStr && rawCupStr !== '随机' && rawCupStr !== '留空' && rawCupStr !== 'auto') {
    const singleCupMatch = rawCupStr.toUpperCase().match(/^([A-H])(?:\s*杯|\s*CUP)?$/i);
    if (singleCupMatch) {
      const cleanCup = singleCupMatch[1];
      const exact = candidates.filter(x => String(x.cup_size || '').toUpperCase().slice(0, 1) === cleanCup);
      if (exact.length > 0) {
        candidates = exact;
      } else {
        const near = candidates.filter(x => cupDistance(x.cup_size, cleanCup) <= 1);
        if (near.length > 0) candidates = near;
      }
    } else if (/平胸|贫乳|微乳|小胸|飞机场/.test(rawCupStr)) {
      const small = candidates.filter(x => ['A', 'B'].includes(String(x.cup_size || '').toUpperCase().slice(0, 1)));
      if (small.length > 0) candidates = small;
    } else if (/巨乳|爆乳|大胸|波霸|豪乳|[I-Z]/i.test(rawCupStr)) {
      const big = candidates.filter(x => ['F', 'G', 'H'].includes(String(x.cup_size || '').toUpperCase().slice(0, 1)));
      if (big.length > 0) candidates = big;
    }
  }

  // 2. Optional locked bodyType filter (aligned with StudioScreen presets + custom height/archetype text)
  const cleanBody = String(bodyType || '').trim();
  if (cleanBody && cleanBody !== '随机' && cleanBody !== '留空' && cleanBody !== 'auto') {
    let bodyFiltered = candidates;
    const explicitHeight = cleanBody.match(/(\d{3})\s*(?:cm|厘米)?/i);
    if (explicitHeight) {
      const targetH = Number(explicitHeight[1]);
      if (targetH >= 140 && targetH <= 190) {
        const nearH = bodyFiltered.filter(x => Math.abs(Number(x.height_cm) - targetH) <= 4);
        if (nearH.length > 0) bodyFiltered = nearH;
      }
    }
    if (/娇小.*(?:大胸|反差|丰满|巨乳)/.test(cleanBody)) {
      bodyFiltered = bodyFiltered.filter(x => Number(x.height_cm) <= 161 && ['D', 'E', 'F', 'G', 'H'].includes(x.cup_size));
    } else if (/玲珑|纤巧|娇小|小只|骨感/.test(cleanBody)) {
      bodyFiltered = bodyFiltered.filter(x => Number(x.height_cm) <= 158);
    } else if (/高挑|超模|长腿/.test(cleanBody)) {
      bodyFiltered = bodyFiltered.filter(x => Number(x.height_cm) >= 167);
    } else if (/运动|芭蕾|紧致|马甲线|健身/.test(cleanBody)) {
      bodyFiltered = bodyFiltered.filter(x => Number(x.height_cm) >= 158 && ['A', 'B', 'C', 'D'].includes(x.cup_size));
    } else if (/丰腴|肉感|极品丰满|沙漏/.test(cleanBody)) {
      bodyFiltered = bodyFiltered.filter(x => ['D', 'E', 'F', 'G', 'H'].includes(x.cup_size));
    } else if (/梨形/.test(cleanBody)) {
      bodyFiltered = bodyFiltered.filter(x => ['B', 'C', 'D'].includes(x.cup_size));
    }
    if (bodyFiltered.length > 0) candidates = bodyFiltered;
  }

  return { allUnused, candidates };
}

/**
 * Pick an unused Faceclaim entry matching optional constraints, and roll a concrete integer age within its visual age_range.
 */
export function pickFaceclaim({
  cupSize = '',
  bodyType = '',
  query = '',
  customHint = '',
  existingCharacters = null,
  excludeTags = null,
  appearanceOnly = false,
} = {}) {
  const { candidates: baseCandidates } = filterFaceclaimCandidates({
    cupSize,
    bodyType,
    existingCharacters,
    excludeTags,
  });
  if (!baseCandidates.length) return null;

  let candidates = baseCandidates;

  // 3. Visual keyword scoring from search query / customHint
  const combinedHint = `${query || ''} ${customHint || ''}`.trim();
  if (combinedHint) {
    const scored = candidates.map(c => ({ c, score: scoreVisualMatch(c, combinedHint, { appearanceOnly }) }));
    const maxScore = Math.max(...scored.map(s => s.score));
    if (maxScore > 0) {
      candidates = scored.filter(s => s.score === maxScore).map(s => s.c);
    }
  }

  const chosen = candidates[Math.floor(Math.random() * candidates.length)];
  return rollAgeForFaceclaim(chosen);
}
