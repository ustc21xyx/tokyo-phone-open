import { v4 as uuidv4 } from 'uuid';
import {
  db,
  getCharacter,
  getSetting,
  listActiveCharacters,
  listCharacters,
  matchesCharacterSearchQuery,
  setSetting,
  upsertCharacter,
} from './db.js';
import { callJsonLlmWithAutoContinue, expandAmbientCharacter, generateContextOpener, selectMatchingCharactersWithAi, buildRecentOccupationVarietyNote } from './ai_service.js';
import { pickFaceclaim } from './faceclaim_service.js';
import { getWorldClock } from './world_clock.js';
import { getIntimateStats, patchCharacterState, recordCharacterMemory } from './memory_service.js';
import { enqueueNaiRender } from './nai_service.js';

export const PURE_CATEGORIES = ['全部', '微醺今夜', '丝袜足控', '巨乳肉感', '反差日常', '主导姐姐', '顺从M向'];

export function parsePureBurnDurationMs(expiresLabel) {
  const s = String(expiresLabel || '').trim();
  const m = s.match(/(\d{1,2})\s*:\s*(\d{2})/);
  if (m) {
    const totalMin = Number(m[1]) * 60 + Number(m[2]);
    if (Number.isFinite(totalMin) && totalMin > 0) {
      return Math.max(20, Math.min(360, totalMin)) * 60 * 1000;
    }
  }
  const hrMatch = s.match(/(\d+(?:\.\d+)?)\s*小时/);
  if (hrMatch) {
    return Math.max(20, Math.min(360, Math.round(Number(hrMatch[1]) * 60))) * 60 * 1000;
  }
  const minMatch = s.match(/(\d+)\s*分/);
  if (minMatch) {
    return Math.max(15, Math.min(360, Number(minMatch[1]))) * 60 * 1000;
  }
  return 135 * 60 * 1000; // default 02:15
}

export function formatPureBurnRemainingLabel(remMs) {
  if (!Number.isFinite(remMs) || remMs <= 0) return '已焚毁';
  const totalMin = Math.max(1, Math.ceil(remMs / 60000));
  const hh = Math.floor(totalMin / 60);
  const mm = totalMin % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')} 后焚毁`;
}

function cleanupUntouchedPureStubIfOrphan(charId) {
  if (!charId || !String(charId).startsWith('char_pure_')) return false;
  const ch = db.prepare('SELECT id, source, line_unlocked, COALESCE(is_locked, 0) as is_locked FROM characters WHERE id = ?').get(charId);
  if (!ch || ch.source !== 'ambient' || ch.line_unlocked || ch.is_locked) return false;

  const hasBeacon = db.prepare('SELECT 1 FROM pure_beacons WHERE character_id = ? LIMIT 1').get(charId);
  if (hasBeacon) return false;
  const hasLine = db.prepare('SELECT 1 FROM line_messages WHERE character_id = ? LIMIT 1').get(charId);
  if (hasLine) return false;
  const hasX = db.prepare('SELECT 1 FROM x_posts WHERE character_id = ? LIMIT 1').get(charId);
  if (hasX) return false;
  const hasOf = db.prepare('SELECT 1 FROM of_posts WHERE character_id = ? LIMIT 1').get(charId);
  if (hasOf) return false;
  const hasPh = db.prepare('SELECT 1 FROM phub_videos WHERE character_id = ? LIMIT 1').get(charId);
  if (hasPh) return false;
  const hasVelvet = db.prepare('SELECT 1 FROM velvet_bookings WHERE character_id = ? LIMIT 1').get(charId);
  if (hasVelvet) return false;
  const hasOffline = db.prepare('SELECT 1 FROM offline_sessions WHERE character_ids LIKE ? LIMIT 1').get(`%"${charId}"%`);
  if (hasOffline) return false;

  db.prepare('DELETE FROM media_items WHERE character_id = ?').run(charId);
  db.prepare('DELETE FROM characters WHERE id = ?').run(charId);
  return true;
}

export function sweepExpiredPureBeacons() {
  const wc = getWorldClock();
  const nowWorldMs = wc.world_ms;
  const nowRealMs = Date.now();
  const speed = Math.max(1, Number(wc.speed) || 1);

  // 1. Backfill legacy rows created before expires_world_ms existed
  const legacyRows = db
    .prepare('SELECT id, expires_label, created_at FROM pure_beacons WHERE COALESCE(expires_world_ms, 0) <= 0')
    .all();
  if (legacyRows.length > 0) {
    const updLegacy = db.prepare('UPDATE pure_beacons SET expires_world_ms = ? WHERE id = ?');
    for (const r of legacyRows) {
      const durMs = parsePureBurnDurationMs(r.expires_label);
      const realAgeMs = Math.max(0, nowRealMs - (Number(r.created_at) || nowRealMs));
      const estCreatedWorldMs = nowWorldMs - realAgeMs * speed;
      updLegacy.run(Math.round(estCreatedWorldMs + durMs), r.id);
    }
  }

  // 2. Burn all rows whose expires_world_ms <= current Tokyo world clock
  const expiredRows = db
    .prepare(
      'SELECT id, character_id, matched FROM pure_beacons WHERE COALESCE(burned, 0) = 0 AND expires_world_ms > 0 AND expires_world_ms <= ?'
    )
    .all(nowWorldMs);

  let burnedCount = 0;
  for (const r of expiredRows) {
    burnedCount++;
    if (r.matched) {
      db.prepare('UPDATE pure_beacons SET burned = 1, expires_label = ? WHERE id = ?').run('已焚毁', r.id);
      const stillActive = db
        .prepare('SELECT 1 FROM pure_beacons WHERE character_id = ? AND matched = 1 AND COALESCE(burned, 0) = 0 LIMIT 1')
        .get(r.character_id);
      if (!stillActive) {
        db.prepare("DELETE FROM line_messages WHERE character_id = ? AND COALESCE(channel, 'line') = 'pure'").run(r.character_id);
      }
    } else {
      db.prepare('DELETE FROM pure_beacons WHERE id = ?').run(r.id);
      cleanupUntouchedPureStubIfOrphan(r.character_id);
    }
  }
  return burnedCount;
}

const INITIAL_PURE_TEMPLATES = [
  {
    alias: '微醺白桃',
    available_window: '今晚 22:30 - 02:30',
    venue_pref: '惠比寿/涩谷周边精品酒店',
    vibe_category: '微醺今夜',
    craving_text: '刚在居酒屋喝了两杯梅酒微醺，不想回空荡荡的房间一个人睡……想找个身上干净、接吻很深的人今晚直接去酒店，喜欢被按在床沿慢慢磨到全身发软。',
    kink_tags: ['微醺深吻', '床沿后入', '透肤丝袜', '耳边低喘'],
    hard_limits: '需戴套 · 不拍正脸视频 · 拒绝粗暴疼痛',
    scene_tags: 'mirror selfie, holding one smartphone in one hand, bedroom night, warm bedside lamp, unbuttoned silk blouse, black lace bra, sheer black pantyhose, flushed cheeks, glossy lips, half-closed eyes',
  },
  {
    alias: '夜班后失眠',
    available_window: '现在随时可出发',
    venue_pref: '可来我独居公寓，或附近酒店',
    vibe_category: '反差日常',
    craving_text: '白天装了一整天端庄乖巧，洗完澡裹着浴巾躺在床上突然特别空虚。不聊工作不问真名，只想找个体力好的人抱紧一点，做完可以相拥睡到天亮或者各自撤退。',
    kink_tags: ['刚出浴湿发', '骑乘自己动', '敏感锁骨', '事后温存'],
    hard_limits: '保持干净卫生 · 仅限一对一 · 需戴套',
    scene_tags: 'pov, indoor apartment bedroom, dim warm lighting, wrapped in white bath towel, wet hair, bare shoulders, deep cleavage, sitting on bed edge, blushing, looking up at viewer',
  },
  {
    alias: '黑丝不脱',
    available_window: '今夜 23:00 - 03:00',
    venue_pref: '新宿/港区高层景观酒店',
    vibe_category: '丝袜足控',
    craving_text: '刚买了一双超薄的黑色蕾丝边吊带袜，今天加班在办公桌底下偷偷穿了一整天。今晚想找个懂丝袜和腿的人直接撕开或者隔着丝袜做，落地窗前最好。',
    kink_tags: ['吊带黑丝不脱', '落地窗前', '美腿足交', '腰窝敏感'],
    hard_limits: '需戴套 · 不留抓痕在脖子以上',
    scene_tags: 'mirror selfie, holding one smartphone in one hand, luxury hotel room night, black lace lingerie set, garter belt, sheer black thighhighs, high heels, curvy thighs, seductive gaze',
  },
  {
    alias: '姐姐教你呼吸',
    available_window: '今晚 21:30 - 01:30',
    venue_pref: '六本木/表参道酒店（我已开好房也可）',
    vibe_category: '主导姐姐',
    craving_text: '不太喜欢扭捏试探的小男生，不过如果是听话又持久的弟弟倒是很欢迎。今晚想跨坐在上面自己掌握快慢，你只要老老实实托着我的腰看着我就好。',
    kink_tags: ['女上位主导', '跨坐慢摇', '眼神压制', '乳间夹弄'],
    hard_limits: '不谈感情不纠缠 · 需戴套 · 听指挥',
    scene_tags: 'pov, hotel lounge sofa, dim moody lighting, off-shoulder tight black dress pulled up, bare thighs, sheer stockings, leaning forward over viewer, confident teasing smile',
  },
  {
    alias: '别开大灯',
    available_window: '今晚 23:00 后皆可',
    venue_pref: '中目黑/代官山安静酒店',
    vibe_category: '顺从M向',
    craving_text: '平时太习惯自己拿主意了，偏偏在床上只想关掉大灯只留一盏暖黄壁灯，被人按住手腕一点点欺负到哭出来……如果你声音低一点、手掌热一点就更好了。',
    kink_tags: ['按住手腕', '关灯留小夜灯', '轻度M向', '后入掐腰'],
    hard_limits: '安全词即停 · 需戴套 · 拒绝对外声张',
    scene_tags: 'pov, dim amber bedside lamp, kneeling on rumpled white bedsheets, oversized white shirt slipping off one shoulder, lace panties, shy watery eyes, flushed ears, looking at viewer',
  },
  {
    alias: '沉甸甸的夜',
    available_window: '今晚 22:00 - 02:00',
    venue_pref: '涩谷/品川周边酒店',
    vibe_category: '巨乳肉感',
    craving_text: '换季买的针织衫实在太紧了，勒得胸口闷了一晚上。想找个喜欢丰满软糯身材的人今晚出来放松一下，被埋在胸口喘气或者抱在怀里揉都没关系。',
    kink_tags: ['丰满软糯', '埋胸乳交', '贴身抱坐', '湿热深吻'],
    hard_limits: '需戴套 · 温柔前戏 · 不拍视频',
    scene_tags: 'mirror selfie, holding one smartphone in one hand, cozy bedroom warm light, tight ribbed knit camisole, lace trim bra peeking out, deep cleavage, soft thighs, bashful smile',
  },
];

export function seedInitialPureBeacons() {
  if (getSetting('pure_initial_seeded', false)) return;
  const anyExisting = db.prepare('SELECT COUNT(*) as c FROM pure_beacons').get().c;
  if (anyExisting > 0) {
    setSetting('pure_initial_seeded', true);
    return;
  }

  const active = listActiveCharacters().filter(c => {
    const st = getIntimateStats(c);
    if (st.relationship_status === '与你交往中' || st.is_virgin || c.gender === 'male') return false;
    return true;
  });
  if (!active.length) return;

  // Prefer busty/open/nightlife/adult-friendly non-exclusive characters for initial beacons
  const scored = [...active].sort((a, b) => {
    const score = x =>
      (x.apps_enabled?.pure ? 5 : 0) +
      (x.apps_enabled?.onlyfans ? 2 : 0) +
      (x.apps_enabled?.dating ? 2 : 0) +
      (x.apps_enabled?.phub ? 1 : 0);
    return score(b) - score(a);
  });

  const now = Date.now();
  const wcNow = getWorldClock().world_ms;
  const usedCharIds = new Set();
  let idx = 0;
  for (const tpl of INITIAL_PURE_TEMPLATES) {
    let c = null;
    if (tpl.vibe_category === '巨乳肉感') {
      c =
        scored.find(x => !usedCharIds.has(x.id) && ['E', 'F', 'G', 'H', 'I'].includes(String(x.cup_size || '').toUpperCase())) ||
        scored.find(x => ['E', 'F', 'G', 'H', 'I'].includes(String(x.cup_size || '').toUpperCase()));
    }
    if (!c) {
      c = scored.find(x => !usedCharIds.has(x.id)) || scored[idx % scored.length];
    }
    if (!c) break;
    usedCharIds.add(c.id);
    idx++;
    const existsForChar = db.prepare('SELECT id FROM pure_beacons WHERE character_id = ? LIMIT 1').get(c.id);
    if (existsForChar && scored.length >= INITIAL_PURE_TEMPLATES.length) continue;

    const cup = String(c.cup_size || 'D').toUpperCase();
    const cat = ['F', 'G', 'H'].includes(cup) && tpl.vibe_category === '反差日常' ? '巨乳肉感' : tpl.vibe_category;
    const dist = Number((0.7 + ((idx * 0.63) % 3.8)).toFixed(1));
    const hrs = 1 + (idx % 3);
    const mins = 15 + ((idx * 13) % 40);
    const labelStr = `0${hrs}:${String(mins).padStart(2, '0')} 后焚毁`;
    const durMs = (hrs * 60 + mins) * 60 * 1000;
    db.prepare(
      `INSERT INTO pure_beacons (id, character_id, alias, ward, distance_km, available_window, venue_pref, craving_text, kink_tags, hard_limits, vibe_category, scene_tags, outfit_mode, image_url, matched, expires_label, expires_world_ms, burned, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'custom', '', 0, ?, ?, 0, ?)`
    ).run(
      `pure_${uuidv4().slice(0, 10)}`,
      c.id,
      tpl.alias,
      c.tokyo_ward || '涩谷',
      dist,
      tpl.available_window,
      `${c.tokyo_ward || '涩谷'}周边酒店 / 独居公寓`,
      tpl.craving_text,
      JSON.stringify(tpl.kink_tags),
      tpl.hard_limits,
      cat,
      tpl.scene_tags,
      labelStr,
      wcNow + durMs,
      now - idx * 60000
    );
    if (!c.apps_enabled?.pure) {
      upsertCharacter({
        id: c.id,
        apps_enabled: { ...(c.apps_enabled || {}), pure: true },
      });
    }
  }
  setSetting('pure_initial_seeded', true);
}

function hydrateBeacon(row, nowWorldMs = getWorldClock().world_ms) {
  const c = getCharacter(row.character_id);
  let kinks = [];
  try {
    kinks = JSON.parse(row.kink_tags || '[]');
  } catch {}
  const expMs = Number(row.expires_world_ms) || 0;
  const isBurned = Boolean(row.burned) || (expMs > 0 && expMs <= nowWorldMs);
  const dynamicLabel = isBurned
    ? '已焚毁'
    : expMs > 0
      ? formatPureBurnRemainingLabel(expMs - nowWorldMs)
      : row.expires_label || '02:15 后焚毁';
  return {
    id: row.id,
    character_id: row.character_id,
    alias: row.alias || '匿名夜猫',
    ward: row.ward || c?.tokyo_ward || '涩谷',
    distance_km: Number(row.distance_km) || 1.5,
    available_window: row.available_window || '今夜有空',
    venue_pref: row.venue_pref || '周边酒店',
    craving_text: row.craving_text || '',
    kink_tags: Array.isArray(kinks) ? kinks : [],
    hard_limits: row.hard_limits || '需戴套 · 干净礼貌',
    vibe_category: row.vibe_category || '微醺今夜',
    scene_tags: row.scene_tags || '',
    outfit_mode: row.outfit_mode || 'custom',
    image_url: row.image_url || '',
    matched: Boolean(row.matched),
    burned: isBurned,
    expires_world_ms: expMs,
    expires_label: dynamicLabel,
    created_at: row.created_at,
    char_name: c?.name || row.alias || '神秘女子',
    char_age: c?.age || 23,
    char_occupation: c?.occupation || '东京都市女性',
    char_cup: c?.cup_size || 'D',
    char_height: c?.height_cm || 164,
    char_bwh: c ? `${c.height_cm}cm · ${c.cup_size}杯 (${c.bust_cm}/${c.waist_cm}/${c.hip_cm})` : '',
    char_avatar: c?.avatar_url || '',
    line_unlocked: Boolean(c?.line_unlocked),
  };
}

export function listPureBeacons({ category = '', query = '', charId = '', limit = 50 } = {}) {
  seedInitialPureBeacons();
  sweepExpiredPureBeacons();
  const nowWorldMs = getWorldClock().world_ms;
  const cleanCharId = String(charId || '').trim();

  const rows = cleanCharId
    ? db
        .prepare(
          `SELECT p.* FROM pure_beacons p
           JOIN characters ch ON p.character_id = ch.id
           WHERE p.character_id = ?
           ORDER BY p.created_at DESC LIMIT 60`
        )
        .all(cleanCharId)
    : db
        .prepare(
          `SELECT p.* FROM pure_beacons p
           JOIN characters ch ON p.character_id = ch.id
           WHERE COALESCE(ch.is_enabled, 1) = 1 AND COALESCE(p.burned, 0) = 0
           ORDER BY p.created_at DESC LIMIT 120`
        )
        .all();

  let list = rows.map(r => hydrateBeacon(r, nowWorldMs));
  const cleanCat = String(category || '').trim();
  if (cleanCat && cleanCat !== '全部') {
    list = list.filter(b => b.vibe_category === cleanCat || b.kink_tags.some(k => k.includes(cleanCat)));
  }
  const q = String(query || '').trim().toLowerCase();
  if (q) {
    list = list.filter(b => {
      const hay = `${b.alias} ${b.char_name} ${b.ward} ${b.char_occupation} ${b.char_cup}杯 ${b.vibe_category} ${b.craving_text} ${b.kink_tags.join(' ')} ${b.venue_pref}`.toLowerCase();
      if (hay.includes(q)) return true;
      const ch = getCharacter(b.character_id);
      return matchesCharacterSearchQuery(ch, q);
    });
  }
  const unmatchedCount = db
    .prepare(
      'SELECT COUNT(*) as c FROM pure_beacons p JOIN characters ch ON p.character_id = ch.id WHERE p.matched = 0 AND COALESCE(p.burned, 0) = 0 AND COALESCE(ch.is_enabled, 1) = 1'
    )
    .get().c;
  return {
    beacons: list.slice(0, limit),
    unmatched_count: unmatchedCount,
  };
}

export async function refreshPureBeacons({ category = '', query = '', count = 3, onCharacterCreated = null } = {}) {
  const n = Math.max(1, Math.min(4, Number(count) || 3));
  const wc = getWorldClock();
  const cleanCat = String(category || '').trim();
  const cleanQuery = String(query || '').trim();
  const allNames = listCharacters().map(c => c.name);

  // Candidate pool for occasional existing non-exclusive characters posting on Pure tonight
  const existingPool = listActiveCharacters().filter(c => {
    const st = getIntimateStats(c);
    if (st.relationship_status === '与你交往中' || st.is_virgin || c.gender === 'male') return false;
    return Boolean(c.apps_enabled?.pure || c.apps_enabled?.onlyfans || c.apps_enabled?.dating || c.apps_enabled?.phub);
  });

  const matchedExistingPool = cleanQuery
    ? (await selectMatchingCharactersWithAi(existingPool, cleanQuery)).sort(() => Math.random() - 0.5)
    : [...existingPool].sort(() => Math.random() - 0.5);

  const wardsPool = ['涩谷', '惠比寿', '中目黑', '新宿', '港区·六本木', '表参道', '下北泽', '吉祥寺', '三轩茶屋', '池袋', '中野', '代官山', '银座'];
  const slots = [];
  const usedFcTags = new Set();

  for (let i = 0; i < n; i++) {
    // When searching (e.g. "人妻"), ONLY genuinely matching existing characters (like existing married women) can be picked!
    const useExisting = cleanQuery
      ? matchedExistingPool.length > 0 && i === 0 && Math.random() < 0.6
      : matchedExistingPool.length > 0 && i === 0 && Math.random() < 0.35;
    if (useExisting) {
      const pick = matchedExistingPool.shift();
      slots.push({
        slot_index: i,
        mode: 'existing',
        character_id: pick.id,
        name: pick.name,
        age: pick.age,
        ward: pick.tokyo_ward || '涩谷',
        occupation: pick.occupation,
        body: `${pick.height_cm}cm / ${pick.cup_size}杯`,
        persona: `${pick.public_persona || ''}｜私下：${pick.private_persona || ''}｜XP：${(pick.nsfw_preferences?.fetish_tags || []).join('、')}`,
        style_marks: pick.style_marks || '',
      });
    } else {
      const fcPick = pickFaceclaim({
        query: cleanQuery || (cleanCat !== '全部' ? cleanCat : ''),
        excludeTags: usedFcTags,
      });
      if (fcPick?.entry?.nai_char_tag) usedFcTags.add(fcPick.entry.nai_char_tag);
      const fc = fcPick?.entry;
      const ageMin = fc?.age_range?.[0] || 20;
      const ageMax = fc?.age_range?.[1] || 29;
      const age = ageMin + Math.floor(Math.random() * (ageMax - ageMin + 1));
      const ward = wardsPool[Math.floor(Math.random() * wardsPool.length)];
      slots.push({
        slot_index: i,
        mode: 'stranger',
        _fc: fc,
        age,
        ward,
        height_cm: fc?.height_cm || 164,
        weight_kg: fc?.weight_kg || 49,
        cup_size: fc?.cup_size || 'E',
        bust_cm: fc?.bust_cm || 89,
        waist_cm: fc?.waist_cm || 58,
        hip_cm: fc?.hip_cm || 89,
        body_notes: fc?.body_notes || '曲线匀称饱满',
        hair_eyes_marks: fc?.hair_eyes_marks || '',
      });
    }
  }

  const filterNote = cleanQuery
    ? `\n【用户主动搜索偏好】「${cleanQuery}」——请让全部 ${n} 条今夜闪约帖（包括新人物的职业身份、身材气质、XP标签与闪约宣言）精准围绕「${cleanQuery}」展开！`
    : cleanCat && cleanCat !== '全部'
      ? `\n【当前筛选分区】「${cleanCat}」——请让全部 ${n} 条闪约帖自然贴合「${cleanCat}」的氛围与玩法倾向！`
      : '';

  const sys = `你是东京 18+ 匿名同城即时约炮软件「Pure（今夜闪约）」的内容生成引擎。当前世界时间：${wc.full_label}（${wc.weather}）。${filterNote}
【Pure 平台核心调性】
- 这里既不是慢热纯爱聊天的 Tinder，也不是花钱点钟的 Velvet 伴游（严禁出现任何金钱交易/报价！），而是成年男女不绕弯子、纯粹凭生理吸引与 XP 契合在今晚同城即时约炮的私密社区！
- 发帖女性来自东京日常各行各业，背景自然分散，避免与已有角色重名（${allNames.slice(0, 45).join('、')}）。${buildRecentOccupationVarietyNote(listCharacters())} 职业属于她的个人档案背景，发匿名闪约帖时按需自然带过或完全不提皆可，多数真人发帖并不会刻意交代自己白天做什么工作。
- 每条闪约帖以不同真人的第一人称口吻自然表达当下念头（craving_text，20~110字），让同批帖子在**语气、情绪、节奏与结尾方式**上明显拉开差异：有人只发一两句直白短讯，有人偏温柔粘人或带着夜晚的寂寞松弛感，有人随性幽默或抛出一个小默契/具体念头，有人含蓄慢热只想先喝一杯/兜风/看场电影再顺其自然，有人直接奔着特定癖好或感官体验来；开头和结尾都随性格自然收束（可以随口问一句、留一点空白、或直截了当说完就停），不必每条都从“刚忙完某事”起手，也不必在末尾加上“不行别来/别敷衍”之类的挑衅口吻。自然交代空闲时段、偏好的见面方式或场地、3~5个具体 XP 标签与个人底线，并配一张私密验身自拍英文 Danbooru 画面词（不重复已知发色瞳色罩杯词）。
只输出严格合法 JSON 数组（不要 markdown 代码块），长度严格为 ${slots.length}：
[
  {
    "slot_index": 0,
    "stub": null 或 {
      "name": "真实中文全名（系统存档与熟络后使用，严禁重名）",
      "english_name": "English Name",
      "nationality": "日本（或贴合外貌特征的国籍，可自幼长居东京）",
      "occupation": "具体真实的现代东京职业或学业",
      "style_marks": "妆造饰品与个人小标志（45~80字）",
      "public_persona": "白天的日常外在印象（50~90字）",
      "private_persona": "私下真实性格与床笫反差侧面（60~100字）",
      "speech_style": "说话语气与节奏",
      "nsfw_style": "床笫风格（如主动痴女/羞耻顺从/微醺粘人等）",
      "intimate_stats": {
        "partner_count": "符合她年龄、职业、感情状态与反差设定的过往人数（整数，如经验尚浅1~2、普通都市女性3~6、开放老手7~15，严禁千篇一律填2）",
        "other_sex_count": "过往做爱总次数（整数，因人而异：慢热生涩3~12、正常恋爱经历18~55、已婚人妻或开放玩家45~160+，严禁照抄固定数字）",
        "other_oral_count": "过往口交次数（整数，因人而异，严禁全员填4）",
        "other_paizuri_count": "过往乳交次数（整数：A-B杯填0；C-D杯填0~8；E-H杯丰满型或XP含乳交者请按真实经历填3~36，仅初次尝试乳交者填0）",
        "other_anal_count": "过往后庭次数（整数，多数填0，少数重口开放者填1~8）"
      },
      "nai_outfit_everyday": "纯英文日常穿搭词ONLY",
      "nai_outfit_private": "纯英文私密情趣/居家穿搭词ONLY"
    },
    "beacon": {
      "alias": "Pure 上的匿名昵称：像真人临时起意的网名或代号，风格自然多变——可以是简短英文/拼音/单字母、随手打的当下状态或日常词汇（食物、小动物、心情、数字等），也可以偶尔带点氛围感；可能和她档案里的兴趣或状态有关，也可能完全无关，不必凑成「地名+形容词+人设称谓」的工整格式",
      "distance_km": 1.3,
      "available_window": "例如 今晚 22:30 - 02:00 / 现在随时可约",
      "venue_pref": "贴合她当下状态的见面地点或方式（按人而异，如附近酒店、直接上门、先兜风/小酌、或具体商圈）",
      "craving_text": "25~115字第一人称闪约正文（按本人性格自然决定篇幅与语气：可极短直球，也可细腻撩人或带点随性调侃）",
      "kink_tags": ["具体XP标签1", "具体XP标签2", "具体XP标签3", "具体XP标签4"],
      "hard_limits": "她本人在意的 2~3 条清晰底线（因人而异，口吻自然）",
      "expires_label": "例如 02:15 后焚毁",
      "scene_tags": "14-18 comma-separated English Danbooru NSFW tags for seductive private verification photo (e.g. mirror selfie holding one smartphone in one hand OR pov bedroom shot, specific lingerie/stockings/towel/partially undressed state + signature jewelry/lip details from style_marks; DO NOT repeat hair/eye/cup tags)"
    }
  }
]`;

  const { parsed: parsedArr } = await callJsonLlmWithAutoContinue(
    [
      { role: 'system', content: sys },
      {
        role: 'user',
        content: `请按以下 ${slots.length} 个槽位生成今夜闪约帖（mode="existing" 的槽位 stub 填 null，mode="stranger" 必填完整 stub）：\n${JSON.stringify(
          slots.map(({ _fc, ...rest }) => rest),
          null,
          2
        )}`,
      },
    ],
    { temperature: 0.92, idleTimeoutMs: 75000, maxTotalMs: 240000, maxContinues: 6, label: 'Pure 闪约帖' }
  );
  const items = Array.isArray(parsedArr) ? parsedArr : [];
  const createdIds = [];
  const now = Date.now();

  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i];
    const item = items.find(x => Number(x?.slot_index) === i) || items[i];
    if (!item?.beacon) continue;
    const b = item.beacon;
    let targetChar = null;

    if (slot.mode === 'existing' && slot.character_id) {
      targetChar = getCharacter(slot.character_id);
      if (targetChar && !targetChar.apps_enabled?.pure) {
        targetChar = upsertCharacter({
          id: targetChar.id,
          apps_enabled: { ...(targetChar.apps_enabled || {}), pure: true },
        });
      }
    } else if (item.stub && String(item.stub.name || '').trim()) {
      const st = item.stub;
      const fc = slot._fc;
      const newId = `char_pure_${uuidv4().slice(0, 8)}`;
      const kinks = Array.isArray(b.kink_tags) ? b.kink_tags.map(String).slice(0, 6) : [];
      const marriedCheck = `${st.occupation || ''} ${st.public_persona || ''} ${st.private_persona || ''} ${b.alias || ''} ${b.craving_text || ''} ${kinks.join(' ')}`;
      const isMarried =
        /(?:已婚|人妻|新婚|有夫之妇|丈夫|老公|嫁给|婚戒|婚后|瞒着先生|太太)/.test(marriedCheck) &&
        !/(?:未婚|前夫|离异|单身主义)/.test(marriedCheck);
      const hasBoyfriend = !isMarried && /(?:男友|男朋友)/.test(marriedCheck);
      const rawIs = st.intimate_stats && typeof st.intimate_stats === 'object' ? st.intimate_stats : {};
      const parsedP = Math.max(0, Math.round(Number(rawIs.partner_count) || 0));
      const parsedSex = Math.max(0, Math.round(Number(rawIs.other_sex_count) || 0));
      const parsedOral = Math.max(0, Math.round(Number(rawIs.other_oral_count) || 0));
      const parsedPai = Math.max(0, Math.round(Number(rawIs.other_paizuri_count) || 0));
      const parsedAnal = Math.max(0, Math.round(Number(rawIs.other_anal_count) || 0));
      const isTemplate264 = parsedP === 2 && parsedSex === 6 && parsedOral === 4 && parsedPai === 0;
      const cupUpper = String(slot.cup_size || 'D').toUpperCase();
      const isBustyCup = ['E', 'F', 'G', 'H', 'I'].includes(cupUpper);
      const kinkStr = `${kinks.join(' ')} ${b.craving_text || ''}`;
      const firstTimePaizuri = /(?:没试过乳交|第一次乳交|初次尝试.*乳交|从未.*乳交)/.test(kinkStr);
      let finalPartners = parsedP;
      let finalSex = parsedSex;
      let finalOral = parsedOral;
      let finalPai = parsedPai;
      const finalAnal = parsedAnal;
      if (finalSex <= 0 || isTemplate264) {
        const rand = (lo, hi) => lo + Math.floor(Math.random() * (hi - lo + 1));
        if (isMarried) {
          finalPartners = rand(1, 5);
          finalSex = rand(32, 135);
          finalOral = rand(18, Math.max(22, Math.round(finalSex * 0.8)));
        } else if (/主导|掌控|御姐|S向/i.test(String(st.nsfw_style || '')) || slot.age >= 26) {
          finalPartners = rand(3, 9);
          finalSex = rand(24, 88);
          finalOral = rand(15, Math.max(18, Math.round(finalSex * 0.85)));
        } else if (/顺从|M向|羞耻/i.test(String(st.nsfw_style || '')) || slot.age <= 21) {
          finalPartners = rand(1, 3);
          finalSex = rand(4, 21);
          finalOral = rand(3, Math.max(4, Math.round(finalSex * 0.8)));
        } else {
          finalPartners = rand(2, 6);
          finalSex = rand(12, 54);
          finalOral = rand(8, Math.max(10, Math.round(finalSex * 0.8)));
        }
        if (['A', 'B'].includes(cupUpper) || firstTimePaizuri) {
          finalPai = 0;
        } else if (isBustyCup) {
          finalPai = rand(4, Math.max(8, Math.round(finalSex * 0.45)));
        } else {
          finalPai = Math.random() < 0.55 ? rand(1, 7) : 0;
        }
      } else if (finalPai === 0 && isBustyCup && !firstTimePaizuri && /(?:乳交|夹击|胸推|埋胸)/.test(kinkStr)) {
        finalPai = 3 + Math.floor(Math.random() * Math.max(5, Math.round(finalSex * 0.35)));
      }
      const hasX = Math.random() < 0.65;
      const pureSlug = String(st.english_name || newId)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 16) || `tokyo_${Math.floor(100 + Math.random() * 899)}`;
      targetChar = upsertCharacter({
        id: newId,
        name: String(st.name).trim().slice(0, 24),
        english_name: String(st.english_name || 'Tokyo Pure').trim(),
        age: slot.age,
        nationality: String(st.nationality || '日本').trim(),
        tokyo_ward: slot.ward,
        occupation: String(st.occupation || '东京公司职员').trim(),
        height_cm: slot.height_cm,
        weight_kg: slot.weight_kg,
        cup_size: slot.cup_size,
        bust_cm: slot.bust_cm,
        waist_cm: slot.waist_cm,
        hip_cm: slot.hip_cm,
        body_notes: slot.body_notes,
        hair_eyes_marks: slot.hair_eyes_marks,
        style_marks: String(st.style_marks || '').trim(),
        public_persona: String(st.public_persona || '').trim(),
        private_persona: String(st.private_persona || '').trim(),
        speech_style: String(st.speech_style || '自然直白带点夜晚微醺感').trim(),
        intimate_stats: {
          is_virgin: false,
          partner_count: Math.max(1, finalPartners),
          other_sex_count: Math.max(1, finalSex),
          other_oral_count: finalOral,
          other_paizuri_count: finalPai,
          other_anal_count: finalAnal,
          relationship_status: isMarried ? '已婚' : hasBoyfriend ? '有男友' : '单身',
        },
        nsfw_preferences: {
          style: String(st.nsfw_style || '热情投入').trim(),
          dynamics: /主导|掌控|S向/i.test(String(st.nsfw_style || '')) ? '偏主动掌控' : /顺从|M向/i.test(String(st.nsfw_style || '')) ? '偏顺从迎合' : '双向互动',
          turn_ons: kinks.slice(0, 3),
          fetish_tags: kinks,
          pacing: '干脆直接、看对眼即燃',
          limits: String(b.hard_limits || '需戴套 · 不拍脸').trim(),
        },
        nai_faceclaim_tag: fc?.nai_char_tag || '',
        nai_faceclaim_uc: fc?.nai_strip_uc || fc?.strip_uc || '',
        nai_identity_tags: fc?.nai_char_tag ? '' : 'young adult woman',
        nai_outfit_everyday: String(st.nai_outfit_everyday || 'chic tokyo casual outfit').trim(),
        nai_outfit_private: String(st.nai_outfit_private || 'black lace lingerie, sheer stockings').trim(),
        apps_enabled: { line: true, x: hasX, onlyfans: false, phub: false, dating: false, velvet: false, pure: true },
        x_handle: hasX ? `@${pureSlug}` : '',
        x_display_name: hasX ? String(st.name).trim().slice(0, 24) : '',
        x_bio: hasX ? `${slot.ward} · ${String(st.occupation || '东京日常').trim().slice(0, 36)}` : '',
        mood: '微醺燥热',
        source: 'ambient',
      });
      // Render her avatar asynchronously so her avatar circle lights up automatically
      enqueueNaiRender({
        characterId: targetChar.id,
        appSource: 'avatar',
        refId: targetChar.id,
        title: `${targetChar.name} · 头像`,
        outfitMode: 'everyday',
        sceneTags: `${targetChar.nai_outfit_everyday}, upper body, looking at viewer, alluring gaze, evening city bokeh`,
        cast: ['self'],
        width: 832,
        height: 1216,
        nsfw: false,
        onComplete: r => {
          db.prepare('UPDATE characters SET avatar_url = ?, updated_at = ? WHERE id = ?').run(r.fileUrl, Date.now(), targetChar.id);
        },
      });
      if (typeof onCharacterCreated === 'function') {
        onCharacterCreated(targetChar);
      }
    }

    if (!targetChar) continue;
    const bid = `pure_${uuidv4().slice(0, 10)}`;
    const kinksClean = Array.isArray(b.kink_tags) ? b.kink_tags.map(x => String(x || '').trim()).filter(Boolean).slice(0, 6) : [];
    const catClean = String(b.vibe_category || '').trim().slice(0, 12);
    const rawExpLabel = String(b.expires_label || '').trim();
    const durMs = rawExpLabel
      ? parsePureBurnDurationMs(rawExpLabel)
      : (45 + Math.floor(Math.random() * 165)) * 60 * 1000;
    const expWorldMs = getWorldClock().world_ms + durMs;
    const normExpLabel = formatPureBurnRemainingLabel(durMs);
    db.prepare(
      `INSERT INTO pure_beacons (id, character_id, alias, ward, distance_km, available_window, venue_pref, craving_text, kink_tags, hard_limits, vibe_category, scene_tags, outfit_mode, image_url, matched, expires_label, expires_world_ms, burned, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'custom', '', 0, ?, ?, 0, ?)`
    ).run(
      bid,
      targetChar.id,
      String(b.alias || '匿名夜猫').trim().slice(0, 16),
      targetChar.tokyo_ward || slot.ward || '涩谷',
      Math.max(0.3, Math.min(12.0, Number(Number(b.distance_km || 1.6).toFixed(1)))),
      String(b.available_window || '今夜 22:00 - 02:00').trim().slice(0, 32),
      String(b.venue_pref || `${targetChar.tokyo_ward || '涩谷'}周边酒店`).trim().slice(0, 48),
      String(b.craving_text || '').trim().slice(0, 260),
      JSON.stringify(kinksClean),
      String(b.hard_limits || '需戴套 · 不拍脸').trim().slice(0, 60),
      catClean,
      String(b.scene_tags || 'mirror selfie, holding one smartphone in one hand, lace lingerie, dim warm bedroom lamp').trim(),
      normExpLabel,
      expWorldMs,
      now + (slots.length - i)
    );
    createdIds.push(bid);
  }

  return {
    created_ids: createdIds,
    ...listPureBeacons({ category: cleanCat, query: cleanQuery }),
  };
}

export async function renderPureBeacon(beaconId) {
  const row = db.prepare('SELECT * FROM pure_beacons WHERE id = ?').get(beaconId);
  if (!row) throw new Error('闪约帖不存在');
  const c = getCharacter(row.character_id);
  const { promise } = enqueueNaiRender({
    characterId: row.character_id,
    appSource: 'pure',
    refId: row.id,
    title: `${row.alias || c?.name || 'Pure'} · 私密验身照`,
    outfitMode: 'custom',
    sceneTags: row.scene_tags || 'mirror selfie, holding one smartphone in one hand, sheer black lace lingerie, warm dim bedroom lamp, seductive gaze',
    contextText: `Pure 18+ 闪约帖：${row.craving_text}`,
    cast: ['self'],
    width: 832,
    height: 1216,
    nsfw: true,
    onComplete: r => {
      db.prepare('UPDATE pure_beacons SET image_url = ? WHERE id = ?').run(r.fileUrl, row.id);
    },
  });
  const result = await promise;
  const updated = db.prepare('SELECT * FROM pure_beacons WHERE id = ?').get(beaconId);
  return { ...result, beacon: hydrateBeacon(updated) };
}

export async function connectPureBeacon(beaconId, { mode = 'pure', ensureExpandedFn = null } = {}) {
  const row = db.prepare('SELECT * FROM pure_beacons WHERE id = ?').get(beaconId);
  if (!row) throw new Error('闪约帖不存在');
  let char = getCharacter(row.character_id);
  if (!char) throw new Error('角色不存在');

  const isOffline = mode === 'offline';
  const wasMatched = Boolean(row.matched);
  db.prepare('UPDATE pure_beacons SET matched = 1 WHERE id = ?').run(beaconId);

  const apps = { ...(char.apps_enabled || {}), line: true, pure: true };
  // Do NOT auto-unlock private LINE on Pure match — chats stay inside Pure's anonymous channel until she chooses to share!
  db.prepare(
    'UPDATE characters SET is_locked = 1, apps_enabled = ?, mood = ?, updated_at = ? WHERE id = ?'
  ).run(JSON.stringify(apps), isOffline ? '微醺赴约' : '暗潮涌动', Date.now(), char.id);
  char = getCharacter(char.id);

  let kinks = [];
  try {
    kinks = JSON.parse(row.kink_tags || '[]');
  } catch {}

  if (!wasMatched) {
    patchCharacterState(char.id, {
      current_location: row.ward || char.tokyo_ward,
      current_activity: isOffline ? `正按 Pure 今夜闪约前往「${row.venue_pref}」与你赴约` : '刚在 Pure 匿名闪约配对成功，正在 Pure 私信等你确认今晚安排',
      recent_experience: `今晚在匿名软件 Pure 以「${row.alias}」发帖「${row.craving_text.slice(0, 36)}…」，刚有对象回应连接`,
    });
    recordCharacterMemory({
      characterId: char.id,
      source: 'pure',
      kind: 'event',
      importance: 4,
      summary: `我今晚在 18+ 匿名闪约软件 Pure 以匿名昵称「${row.alias}」发出闪约帖（「${row.craving_text.slice(0, 48)}」｜XP：${kinks.join('、')}），${
        isOffline ? `与回应者直接相约在「${row.venue_pref}」奔现开房` : '在 Pure 匿名私信与回应者建立了连接（尚未暴露真名或私人 LINE）'
      }`,
    });
  }

  if (char.source === 'ambient' && typeof ensureExpandedFn === 'function') {
    void ensureExpandedFn(char.id).catch(() => {});
  }

  if (!isOffline) {
    const existingMsgCount = db
      .prepare("SELECT COUNT(*) as c FROM line_messages WHERE character_id = ? AND COALESCE(channel, 'line') = 'pure' AND sender != 'system'")
      .get(char.id).c;
    if (existingMsgCount === 0) {
      void (async () => {
        try {
          const fresh = (typeof ensureExpandedFn === 'function' ? await ensureExpandedFn(char.id) : null) || getCharacter(char.id) || char;
          const bubbles = await generateContextOpener(
            fresh,
            `18+ 匿名约炮软件 Pure 站内匿名私信（你的匿名代号：${row.alias}，双方尚未互通真名或私人 LINE）`,
            `你刚发的闪约帖：「${row.craving_text}」｜今晚空档：${row.available_window}｜场地偏好：${row.venue_pref}｜XP偏好：${kinks.join('、')}｜底线：${row.hard_limits}（请用直白撩人、不绕弯子的匿名闪约口吻在 Pure 私信里主动打招呼确认今晚怎么约，不要自报真实全名！）`,
            'pure'
          );
          let t = Date.now();
          const openWorldMs = getWorldClock().world_ms;
          for (const b of bubbles) {
            db.prepare(
              `INSERT INTO line_messages (id, character_id, channel, sender, content, image_url, image_caption, image_scene_tags, outfit_mode, is_read, created_at, world_time_ms)
               VALUES (?, ?, 'pure', 'ai', ?, '', '', '', 'everyday', 0, ?, ?)`
            ).run(uuidv4(), char.id, b, t++, openWorldMs);
          }
        } catch (e) {
          console.warn('[pure dm opener] failed:', e?.message || e);
        }
      })();
    }
  }

  const displayTitleName = char.line_unlocked ? char.name : (row.alias || '匿名夜猫');
  return {
    ok: true,
    character: getCharacter(char.id),
    beacon: hydrateBeacon(db.prepare('SELECT * FROM pure_beacons WHERE id = ?').get(beaconId)),
    prefill: {
      char_ids: [char.id],
      location: `${row.ward || char.tokyo_ward} · ${row.venue_pref}`,
      title: `${displayTitleName} · Pure 今夜闪约`,
      opening_prompt: `我们在匿名闪约软件 Pure 上看对眼配对成功（她的匿名昵称「${row.alias}」，闪约帖：「${row.craving_text}」，偏好：${kinks.join('、')}），今晚按约好的来到「${row.venue_pref}」见面直奔主题。`,
      time_preset: 'night',
    },
  };
}
