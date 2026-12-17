import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { workerSettings } from './runtime.js';
import { DEFAULT_WORLD_ORIGIN, worldAnchorMs } from './world_time.js';

export const DATA_DIR = workerSettings().dataDir;
export const MEDIA_DIR = path.join(DATA_DIR, 'media');
export const DB_PATH = path.join(DATA_DIR, 'tokyo_phone.db');

fs.mkdirSync(MEDIA_DIR, { recursive: true });

export const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');
db.exec('PRAGMA busy_timeout = 5000;');

export function initSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS characters (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      english_name TEXT DEFAULT '',
      age INTEGER NOT NULL DEFAULT 24,
      nationality TEXT NOT NULL DEFAULT '日本',
      tokyo_ward TEXT NOT NULL DEFAULT '涩谷',
      occupation TEXT NOT NULL DEFAULT '',
      secret_side TEXT DEFAULT '',

      height_cm INTEGER NOT NULL DEFAULT 165,
      weight_kg INTEGER NOT NULL DEFAULT 48,
      cup_size TEXT NOT NULL DEFAULT 'D',
      bust_cm INTEGER NOT NULL DEFAULT 88,
      waist_cm INTEGER NOT NULL DEFAULT 58,
      hip_cm INTEGER NOT NULL DEFAULT 89,
      body_notes TEXT DEFAULT '',
      hair_eyes_marks TEXT DEFAULT '',
      style_marks TEXT DEFAULT '',
      platform_persona TEXT DEFAULT '',
      creator_niche TEXT DEFAULT '',

      public_persona TEXT NOT NULL DEFAULT '',
      private_persona TEXT NOT NULL DEFAULT '',
      personality_tags TEXT NOT NULL DEFAULT '[]',
      speech_style TEXT DEFAULT '',
      speech_samples TEXT NOT NULL DEFAULT '[]',
      backstory TEXT DEFAULT '',
      hobbies TEXT NOT NULL DEFAULT '[]',
      daily_schedule TEXT DEFAULT '',
      flaws_and_quirks TEXT DEFAULT '',
      boundaries TEXT DEFAULT '',

      nsfw_preferences TEXT NOT NULL DEFAULT '{}',

      nai_identity_tags TEXT NOT NULL DEFAULT '',
      nai_faceclaim_tag TEXT DEFAULT '',
      nai_faceclaim_uc TEXT DEFAULT '',
      nai_outfit_everyday TEXT NOT NULL DEFAULT '',
      nai_outfit_private TEXT NOT NULL DEFAULT '',
      nai_outfit_glam TEXT NOT NULL DEFAULT '',
      nai_extra_uc TEXT NOT NULL DEFAULT '',

      apps_enabled TEXT NOT NULL DEFAULT '{}',

      x_handle TEXT DEFAULT '',
      x_display_name TEXT DEFAULT '',
      x_bio TEXT DEFAULT '',
      x_verified INTEGER NOT NULL DEFAULT 0,
      x_followers INTEGER NOT NULL DEFAULT 0,
      x_following INTEGER NOT NULL DEFAULT 0,
      x_alt_handle TEXT DEFAULT '',
      x_alt_display_name TEXT DEFAULT '',
      x_alt_bio TEXT DEFAULT '',

      of_handle TEXT DEFAULT '',
      of_bio TEXT DEFAULT '',
      of_price_usd REAL NOT NULL DEFAULT 14.99,
      of_subscribed INTEGER NOT NULL DEFAULT 0,

      phub_channel TEXT DEFAULT '',
      phub_subscribers INTEGER NOT NULL DEFAULT 0,

      dating_bio TEXT DEFAULT '',
      dating_prompts TEXT NOT NULL DEFAULT '[]',
      dating_distance_km REAL NOT NULL DEFAULT 2.4,
      dating_status TEXT NOT NULL DEFAULT 'unseen',

      velvet_available INTEGER NOT NULL DEFAULT 0,
      velvet_rate_jpy INTEGER NOT NULL DEFAULT 25000,
      velvet_tier TEXT DEFAULT '',
      velvet_languages TEXT NOT NULL DEFAULT '["日语"]',
      velvet_tags TEXT NOT NULL DEFAULT '[]',
      velvet_booked INTEGER NOT NULL DEFAULT 0,

      favor INTEGER NOT NULL DEFAULT 0,
      intimacy INTEGER NOT NULL DEFAULT 0,
      trust INTEGER NOT NULL DEFAULT 0,
      mood TEXT NOT NULL DEFAULT '轻松',
      line_unlocked INTEGER NOT NULL DEFAULT 0,
      alt_unlocked INTEGER NOT NULL DEFAULT 0,
      linked_channels TEXT NOT NULL DEFAULT '[]',

      avatar_url TEXT DEFAULT '',
      cover_url TEXT DEFAULT '',
      source TEXT NOT NULL DEFAULT 'preset',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS line_messages (
      id TEXT PRIMARY KEY,
      character_id TEXT NOT NULL,
      channel TEXT NOT NULL DEFAULT 'line',
      sender TEXT NOT NULL,
      content TEXT NOT NULL DEFAULT '',
      image_url TEXT DEFAULT '',
      image_caption TEXT DEFAULT '',
      image_scene_tags TEXT DEFAULT '',
      outfit_mode TEXT DEFAULT 'everyday',
      is_read INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (character_id) REFERENCES characters(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_line_char_time ON line_messages(character_id, created_at);

    CREATE TABLE IF NOT EXISTS x_posts (
      id TEXT PRIMARY KEY,
      character_id TEXT,
      is_alt INTEGER NOT NULL DEFAULT 0,
      author_name TEXT NOT NULL,
      handle TEXT NOT NULL,
      verified INTEGER NOT NULL DEFAULT 0,
      content TEXT NOT NULL,
      topic TEXT DEFAULT '',
      has_photo INTEGER NOT NULL DEFAULT 0,
      scene_tags TEXT DEFAULT '',
      outfit_mode TEXT DEFAULT 'everyday',
      image_url TEXT DEFAULT '',
      likes INTEGER NOT NULL DEFAULT 42,
      reposts INTEGER NOT NULL DEFAULT 5,
      views INTEGER NOT NULL DEFAULT 1200,
      liked_by_user INTEGER NOT NULL DEFAULT 0,
      reposted_by_user INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      world_time_ms INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_x_posts_time ON x_posts(created_at DESC);

    CREATE TABLE IF NOT EXISTS x_comments (
      id TEXT PRIMARY KEY,
      post_id TEXT NOT NULL,
      character_id TEXT,
      author_name TEXT NOT NULL,
      handle TEXT NOT NULL,
      content TEXT NOT NULL,
      likes INTEGER NOT NULL DEFAULT 3,
      created_at INTEGER NOT NULL,
      world_time_ms INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (post_id) REFERENCES x_posts(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_x_comments_post ON x_comments(post_id, created_at);

    CREATE TABLE IF NOT EXISTS of_posts (
      id TEXT PRIMARY KEY,
      character_id TEXT NOT NULL,
      caption TEXT NOT NULL,
      is_ppv INTEGER NOT NULL DEFAULT 0,
      ppv_price_usd REAL NOT NULL DEFAULT 0,
      unlocked INTEGER NOT NULL DEFAULT 1,
      scene_tags TEXT DEFAULT '',
      outfit_mode TEXT DEFAULT 'private',
      image_url TEXT DEFAULT '',
      likes INTEGER NOT NULL DEFAULT 120,
      liked_by_user INTEGER NOT NULL DEFAULT 0,
      tips_usd REAL NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      world_time_ms INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (character_id) REFERENCES characters(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_of_posts_time ON of_posts(created_at DESC);

    CREATE TABLE IF NOT EXISTS phub_videos (
      id TEXT PRIMARY KEY,
      character_id TEXT NOT NULL,
      channel_name TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT DEFAULT '',
      duration TEXT NOT NULL DEFAULT '18:24',
      views INTEGER NOT NULL DEFAULT 48000,
      rating_pct INTEGER NOT NULL DEFAULT 95,
      category TEXT NOT NULL DEFAULT 'Tokyo Solo',
      tags TEXT NOT NULL DEFAULT '[]',
      scene_tags TEXT DEFAULT '',
      outfit_mode TEXT DEFAULT 'glam',
      thumbnail_url TEXT DEFAULT '',
      bookmarked INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      world_time_ms INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (character_id) REFERENCES characters(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_phub_time ON phub_videos(created_at DESC);

    CREATE TABLE IF NOT EXISTS phub_comments (
      id TEXT PRIMARY KEY,
      video_id TEXT NOT NULL,
      author_name TEXT NOT NULL,
      content TEXT NOT NULL,
      likes INTEGER NOT NULL DEFAULT 12,
      created_at INTEGER NOT NULL,
      world_time_ms INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (video_id) REFERENCES phub_videos(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_phub_comments_vid ON phub_comments(video_id, created_at);

    CREATE TABLE IF NOT EXISTS velvet_bookings (
      id TEXT PRIMARY KEY,
      character_id TEXT NOT NULL,
      ward TEXT NOT NULL,
      location_type TEXT NOT NULL DEFAULT '高级酒店',
      duration_hours INTEGER NOT NULL DEFAULT 2,
      package_name TEXT NOT NULL DEFAULT '私密约会套餐',
      total_jpy INTEGER NOT NULL DEFAULT 70000,
      special_notes TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'confirmed',
      created_at INTEGER NOT NULL,
      world_time_ms INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (character_id) REFERENCES characters(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS pure_beacons (
      id TEXT PRIMARY KEY,
      character_id TEXT NOT NULL,
      alias TEXT NOT NULL DEFAULT '',
      ward TEXT NOT NULL DEFAULT '涩谷',
      distance_km REAL NOT NULL DEFAULT 1.4,
      available_window TEXT NOT NULL DEFAULT '今夜 22:00 - 02:00',
      venue_pref TEXT NOT NULL DEFAULT '周边酒店或独居公寓',
      craving_text TEXT NOT NULL,
      kink_tags TEXT NOT NULL DEFAULT '[]',
      hard_limits TEXT NOT NULL DEFAULT '',
      vibe_category TEXT NOT NULL DEFAULT '微醺今夜',
      scene_tags TEXT NOT NULL DEFAULT '',
      outfit_mode TEXT NOT NULL DEFAULT 'custom',
      image_url TEXT NOT NULL DEFAULT '',
      matched INTEGER NOT NULL DEFAULT 0,
      expires_label TEXT NOT NULL DEFAULT '02:30 后焚毁',
      expires_world_ms INTEGER NOT NULL DEFAULT 0,
      burned INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (character_id) REFERENCES characters(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_pure_time ON pure_beacons(created_at DESC);

    CREATE TABLE IF NOT EXISTS media_items (
      id TEXT PRIMARY KEY,
      character_id TEXT DEFAULT '',
      app_source TEXT NOT NULL DEFAULT 'studio',
      ref_id TEXT DEFAULT '',
      title TEXT NOT NULL DEFAULT '',
      prompt TEXT DEFAULT '',
      model TEXT DEFAULT '',
      seed INTEGER DEFAULT 0,
      file_url TEXT NOT NULL,
      width INTEGER DEFAULT 832,
      height INTEGER DEFAULT 1216,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_media_time ON media_items(created_at DESC);

    CREATE TABLE IF NOT EXISTS character_memories (
      id TEXT PRIMARY KEY,
      character_id TEXT NOT NULL,
      world_time_ms INTEGER NOT NULL,
      world_time_label TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL DEFAULT 'line',
      kind TEXT NOT NULL DEFAULT 'event',
      importance INTEGER NOT NULL DEFAULT 3,
      summary TEXT NOT NULL,
      archived INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (character_id) REFERENCES characters(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_char_mem_time ON character_memories(character_id, archived, world_time_ms DESC);

    CREATE TABLE IF NOT EXISTS offline_sessions (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      location TEXT NOT NULL,
      character_ids TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'active',
      started_world_ms INTEGER NOT NULL DEFAULT 0,
      last_world_ms INTEGER NOT NULL DEFAULT 0,
      scene_summary TEXT DEFAULT '',
      settle_clock_json TEXT DEFAULT '',
      compressed_history_json TEXT DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_offline_sessions_upd ON offline_sessions(updated_at DESC);

    CREATE TABLE IF NOT EXISTS offline_turns (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      turn_index INTEGER NOT NULL DEFAULT 0,
      role TEXT NOT NULL,
      content TEXT NOT NULL DEFAULT '',
      scene_time_label TEXT DEFAULT '',
      world_ms INTEGER NOT NULL DEFAULT 0,
      actions_json TEXT NOT NULL DEFAULT '[]',
      image_url TEXT DEFAULT '',
      image_scene_tags TEXT DEFAULT '',
      image_cast_json TEXT DEFAULT '',
      image_nsfw INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (session_id) REFERENCES offline_sessions(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_offline_turns_sess ON offline_turns(session_id, turn_index ASC);

    CREATE TABLE IF NOT EXISTS world_agent_messages (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL DEFAULT '',
      raw_content TEXT DEFAULT '',
      previews_json TEXT DEFAULT '[]',
      blueprint_json TEXT DEFAULT '',
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_world_agent_sess ON world_agent_messages(session_id, created_at ASC);
  `);

  // Idempotent migration: persist native NovelAI V5 shot plans at creation time (0ms LLM wait on tap!)
  for (const col of ["gallery_json TEXT DEFAULT '[]'", "pending_shots_json TEXT DEFAULT '[]'"]) {
    try {
      db.exec(`ALTER TABLE of_posts ADD COLUMN ${col}`);
    } catch {}
  }
  for (const tbl of ['line_messages', 'x_posts', 'of_posts', 'phub_videos']) {
    try {
      db.exec(`ALTER TABLE ${tbl} ADD COLUMN v5_shot_json TEXT DEFAULT ''`);
    } catch {}
  }
  // Idempotent migration: WuWa-Pro rich profile & live cross-channel cognitive state + in-world timestamps
  try {
    db.exec(`ALTER TABLE characters ADD COLUMN pro_profile TEXT DEFAULT '{}'`);
  } catch {}
  try {
    db.exec(`ALTER TABLE characters ADD COLUMN character_state TEXT DEFAULT '{}'`);
  } catch {}
  try {
    db.exec(`ALTER TABLE line_messages ADD COLUMN world_time_ms INTEGER DEFAULT 0`);
  } catch {}
  for (const tbl of ['x_posts', 'x_comments', 'of_posts', 'phub_videos', 'phub_comments', 'velvet_bookings']) {
    try {
      db.exec(`ALTER TABLE ${tbl} ADD COLUMN world_time_ms INTEGER DEFAULT 0`);
    } catch {}
  }
  try {
    const anchorWorldMs = worldAnchorMs(getSetting('world_clock'))
      ?? worldAnchorMs(getSetting('world_origin_clock'))
      ?? DEFAULT_WORLD_ORIGIN.anchor_world_ms;
    let maxReal = 0;
    for (const tbl of ['x_posts', 'of_posts', 'phub_videos', 'velvet_bookings']) {
      const r = db.prepare(`SELECT MAX(created_at) as m FROM ${tbl}`).get();
      if (Number(r?.m) > maxReal) maxReal = Number(r.m);
    }
    if (maxReal > 0) {
      for (const tbl of ['x_posts', 'x_comments', 'of_posts', 'phub_videos', 'phub_comments', 'velvet_bookings']) {
        db.prepare(
          `UPDATE ${tbl} SET world_time_ms = MAX(1, ? - MAX(0, ? - created_at)) WHERE world_time_ms IS NULL OR world_time_ms <= 0`
        ).run(anchorWorldMs, maxReal);
      }
    }
  } catch {}
  try {
    db.exec(`ALTER TABLE line_messages ADD COLUMN platform_card TEXT DEFAULT ''`);
  } catch {}
  try {
    db.exec(`ALTER TABLE line_messages ADD COLUMN channel TEXT DEFAULT 'line'`);
  } catch {}
  try {
    db.exec(`ALTER TABLE line_messages ADD COLUMN pre_state_json TEXT DEFAULT ''`);
  } catch {}
  try {
    db.exec(`UPDATE line_messages SET channel = 'line' WHERE channel IS NULL OR channel = ''`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_line_char_chan_time ON line_messages(character_id, channel, created_at)`);
  } catch {}
  try {
    db.exec(`ALTER TABLE characters ADD COLUMN linked_channels TEXT DEFAULT '[]'`);
  } catch {}
  try {
    db.exec(`ALTER TABLE phub_videos ADD COLUMN co_character_ids TEXT DEFAULT '[]'`);
  } catch {}
  try {
    db.exec(`ALTER TABLE characters ADD COLUMN intimate_stats TEXT DEFAULT '{}'`);
  } catch {}
  try {
    db.exec(`ALTER TABLE offline_sessions ADD COLUMN settle_clock_json TEXT DEFAULT ''`);
  } catch {}
  try {
    db.exec(`ALTER TABLE offline_sessions ADD COLUMN compressed_history_json TEXT DEFAULT ''`);
  } catch {}
  try {
    db.exec(`ALTER TABLE characters ADD COLUMN last_sim_world_ms INTEGER DEFAULT 0`);
  } catch {}
  try {
    db.exec(`ALTER TABLE characters ADD COLUMN is_locked INTEGER DEFAULT 0`);
  } catch {}
  try {
    db.exec(`ALTER TABLE characters ADD COLUMN is_enabled INTEGER DEFAULT 1`);
  } catch {}
  try {
    db.exec(`ALTER TABLE pure_beacons ADD COLUMN expires_world_ms INTEGER DEFAULT 0`);
  } catch {}
  try {
    db.exec(`ALTER TABLE pure_beacons ADD COLUMN burned INTEGER DEFAULT 0`);
  } catch {}
  try {
    db.exec(`ALTER TABLE characters ADD COLUMN cast_pack TEXT DEFAULT 'tokyo'`);
  } catch {}
  try {
    db.exec(`ALTER TABLE characters ADD COLUMN gender TEXT DEFAULT 'female'`);
  } catch {}
  for (const col of ['style_marks', 'platform_persona', 'creator_niche', 'nai_faceclaim_tag', 'nai_faceclaim_uc']) {
    try {
      db.exec(`ALTER TABLE characters ADD COLUMN ${col} TEXT DEFAULT ''`);
    } catch {}
  }
  try {
    db.exec(`UPDATE characters SET is_enabled = 1 WHERE is_enabled IS NULL;`);
    db.exec(
      `UPDATE characters SET cast_pack = CASE WHEN id LIKE 'char_wuwa_%' THEN 'wuwa' WHEN source = 'preset' THEN 'tokyo' ELSE 'custom' END WHERE cast_pack IS NULL OR cast_pack = '';`
    );
  } catch {}
  try {
    const legacyFollowerRows = db
      .prepare('SELECT id, name, occupation, public_persona, platform_persona, creator_niche, apps_enabled, x_handle, x_verified, x_followers, phub_subscribers FROM characters WHERE x_followers IN (0, 1200) OR phub_subscribers = 12000')
      .all();
    const updX = db.prepare('UPDATE characters SET x_followers = ? WHERE id = ?');
    const updPh = db.prepare('UPDATE characters SET phub_subscribers = ? WHERE id = ?');
    for (const r of legacyFollowerRows) {
      let apps = {};
      try {
        apps = JSON.parse(r.apps_enabled || '{}') || {};
      } catch {}
      if (apps.x && (r.x_followers === 1200 || r.x_followers === 0)) {
        updX.run(estimateNaturalXFollowers({ ...r, apps_enabled: apps }), r.id);
      }
      if (apps.phub && r.phub_subscribers === 12000) {
        updPh.run(estimateNaturalPhubSubscribers({ ...r, apps_enabled: apps }), r.id);
      }
    }
  } catch {}
}

function stableHashInt(seedStr) {
  const s = String(seedStr || 'tokyo');
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function estimateNaturalXFollowers(c = {}, { newlyRegistered = false } = {}) {
  const h = stableHashInt(`${c.id || ''}|${c.name || ''}|${c.occupation || ''}|${c.x_handle || ''}`);
  if (newlyRegistered) {
    return 2 + (h % 15);
  }
  const apps = (c.apps_enabled && typeof c.apps_enabled === 'object') ? c.apps_enabled : {};
  const desc = `${c.occupation || ''} ${c.public_persona || ''} ${c.platform_persona || ''} ${c.creator_niche || ''}`;
  const isPublicCreator =
    Boolean(c.x_verified) ||
    /(?:偶像|女优|演员|艺人|歌手|主播|直播|模特|网红|Coser|coser|写真|博主|DJ|舞见|声优|插画|摄影师)/.test(desc);
  if (isPublicCreator) {
    const base = c.x_verified ? 24000 + (h % 145000) : 6400 + (h % 78000);
    return base === 1200 ? 1247 : base;
  }
  if (apps.onlyfans || apps.phub) {
    const base = 1380 + (h % 24600);
    return base === 1200 ? 1483 : base;
  }
  const base = 29 + (h % 462);
  return base === 1200 ? 318 : base;
}

export function estimateNaturalPhubSubscribers(c = {}, { newlyRegistered = false } = {}) {
  const h = stableHashInt(`phub|${c.id || ''}|${c.name || ''}|${c.occupation || ''}|${c.phub_channel || ''}`);
  if (newlyRegistered) {
    return 1 + (h % 23);
  }
  const desc = `${c.occupation || ''} ${c.public_persona || ''} ${c.creator_niche || ''}`;
  const isAmateur = /(?:学生|大学|公司|文员|OL|护士|教师|老师|人妻|太太|兼职|素人|店员|药剂)/.test(desc) && !/(?:专属女优|职业女优|头部创作者)/.test(desc);
  if (isAmateur) {
    return 410 + (h % 6900);
  }
  const base = 7600 + (h % 79000);
  return base === 12000 ? 13480 : base;
}

// SQLite savepoints also work inside a caller's transaction. Never keep one
// open while waiting on a model: another request uses this same connection.
export function atomicWrite(work) {
  db.exec('SAVEPOINT atomic_write');
  try {
    const result = work();
    if (typeof result?.then === 'function') throw new TypeError('atomicWrite requires synchronous work');
    db.exec('RELEASE atomic_write');
    return result;
  } catch (err) {
    if (db.isTransaction) db.exec('ROLLBACK TO atomic_write; RELEASE atomic_write');
    throw err;
  }
}

export function getSetting(key, fallback = null) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  if (!row) return fallback;
  try {
    return JSON.parse(row.value);
  } catch {
    return fallback;
  }
}

export function setSetting(key, value) {
  db.prepare(
    'INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
  ).run(key, JSON.stringify(value), Date.now());
}

export function getAllSettings(prefix = '') {
  const rows = db.prepare('SELECT key, value FROM settings WHERE key GLOB ?').all(prefix + '*');
  const out = {};
  for (const r of rows) {
    try {
      out[r.key] = JSON.parse(r.value);
    } catch {
      out[r.key] = r.value;
    }
  }
  return out;
}

const JSON_CHAR_FIELDS = [
  'personality_tags',
  'speech_samples',
  'hobbies',
  'nsfw_preferences',
  'pro_profile',
  'character_state',
  'intimate_stats',
  'apps_enabled',
  'dating_prompts',
  'velvet_languages',
  'velvet_tags',
  'linked_channels',
];

const BOOL_CHAR_FIELDS = [
  'x_verified',
  'x_following',
  'of_subscribed',
  'velvet_available',
  'velvet_booked',
  'line_unlocked',
  'alt_unlocked',
  'is_locked',
  'is_enabled',
];

export function hydrateCharacter(row) {
  if (!row) return null;
  const obj = { ...row };
  for (const k of JSON_CHAR_FIELDS) {
    if (typeof obj[k] === 'string') {
      try {
        obj[k] = JSON.parse(obj[k]);
      } catch {
        obj[k] = k === 'nsfw_preferences' || k === 'apps_enabled' || k === 'pro_profile' || k === 'character_state' || k === 'intimate_stats' ? {} : [];
      }
    }
  }
  for (const k of BOOL_CHAR_FIELDS) {
    obj[k] = Boolean(obj[k]);
  }
  obj.gender = String(obj.gender || 'female').toLowerCase() === 'male' ? 'male' : 'female';
  const isRaw = obj.intimate_stats && typeof obj.intimate_stats === 'object' ? obj.intimate_stats : {};
  const validRel = ['单身', '有男友', '暧昧中', '已婚', '与你交往中'];
  const nonNeg = v => Math.max(0, Math.round(Number(v) || 0));
  const partners = Array.isArray(isRaw.partners) ? isRaw.partners.map(x => String(x || '').trim()).filter(Boolean) : [];
  const onlyUserPartner = partners.length === 1 && /^(?:你|用户|玩家|主角|you|user)$/i.test(partners[0]);
  const isExclOnlyUser = onlyUserPartner || (isRaw.relationship_status === '与你交往中' && nonNeg(isRaw.partner_count) <= 1);

  const hasSplit = isRaw.other_sex_count !== undefined || isRaw.other_oral_count !== undefined;
  let uSex, oSex, uOral, oOral, uPai, oPai, uAnal, oAnal;
  if (hasSplit) {
    uSex = nonNeg(isRaw.user_sex_count);
    oSex = nonNeg(isRaw.other_sex_count);
    uOral = nonNeg(isRaw.user_oral_count);
    oOral = nonNeg(isRaw.other_oral_count);
    uPai = nonNeg(isRaw.user_paizuri_count);
    oPai = nonNeg(isRaw.other_paizuri_count);
    uAnal = nonNeg(isRaw.user_anal_count);
    oAnal = nonNeg(isRaw.other_anal_count);
  } else if (isExclOnlyUser && isRaw.user_sex_count === undefined) {
    uSex = nonNeg(isRaw.sex_count); oSex = 0;
    uOral = nonNeg(isRaw.oral_count); oOral = 0;
    uPai = nonNeg(isRaw.paizuri_count); oPai = 0;
    uAnal = nonNeg(isRaw.anal_count); oAnal = 0;
  } else {
    uSex = nonNeg(isRaw.user_sex_count); oSex = Math.max(0, nonNeg(isRaw.sex_count) - uSex);
    uOral = nonNeg(isRaw.user_oral_count); oOral = Math.max(0, nonNeg(isRaw.oral_count) - uOral);
    uPai = nonNeg(isRaw.user_paizuri_count); oPai = Math.max(0, nonNeg(isRaw.paizuri_count) - uPai);
    uAnal = nonNeg(isRaw.user_anal_count); oAnal = Math.max(0, nonNeg(isRaw.anal_count) - uAnal);
  }
  let pureAliases = [];
  try {
    pureAliases = db
      .prepare("SELECT DISTINCT alias FROM pure_beacons WHERE character_id = ? AND alias != '' ORDER BY created_at DESC LIMIT 4")
      .all(obj.id)
      .map(r => r.alias);
  } catch {}
  obj.pure_aliases = pureAliases;

  const totSex = uSex + oSex;
  const isV = totSex > 0 ? false : (isRaw.is_virgin !== undefined ? Boolean(isRaw.is_virgin) : true);
  obj.intimate_stats = {
    is_virgin: isV,
    partner_count: Math.max(nonNeg(isRaw.partner_count), partners.length, totSex > 0 ? 1 : 0),
    partners,
    user_sex_count: isV ? 0 : uSex,
    user_oral_count: uOral,
    user_paizuri_count: uPai,
    user_anal_count: uAnal,
    other_sex_count: isV ? 0 : oSex,
    other_oral_count: oOral,
    other_paizuri_count: oPai,
    other_anal_count: oAnal,
    sex_count: isV ? 0 : totSex,
    oral_count: uOral + oOral,
    paizuri_count: uPai + oPai,
    anal_count: uAnal + oAnal,
    relationship_status: validRel.includes(isRaw.relationship_status) ? isRaw.relationship_status : '单身',
    relationship_note: String(isRaw.relationship_note || ''),
    virginity_lost_note: String(isRaw.virginity_lost_note || isRaw.virginity_note || ''),
  };
  delete obj.favor;
  delete obj.intimacy;
  delete obj.trust;
  if (obj.pro_profile && typeof obj.pro_profile === 'object') {
    delete obj.pro_profile.initial_favor;
    delete obj.pro_profile.initial_intimacy;
    delete obj.pro_profile.initial_trust;
  }
  return obj;
}

export function matchesCharacterSearchQuery(char, rawQuery = '') {
  const q = String(rawQuery || '').trim().toLowerCase();
  if (!q) return true;
  if (!char) return false;

  const aliases = Array.isArray(char.pure_aliases) ? char.pure_aliases.join(' ') : '';
  const fetishes = Array.isArray(char.nsfw_preferences?.fetish_tags) ? char.nsfw_preferences.fetish_tags.join(' ') : '';
  const turnOns = Array.isArray(char.nsfw_preferences?.turn_ons) ? char.nsfw_preferences.turn_ons.join(' ') : '';
  const velvetTags = Array.isArray(char.velvet_tags) ? char.velvet_tags.join(' ') : '';
  const relStatus = String(char.intimate_stats?.relationship_status || '');
  const relNote = String(char.intimate_stats?.relationship_note || '');

  const hay = [
    char.name,
    char.english_name,
    char.tokyo_ward,
    char.nationality,
    char.occupation,
    char.secret_side,
    `${char.cup_size || ''}杯`,
    char.body_notes,
    char.public_persona,
    char.private_persona,
    char.style_marks,
    char.x_handle,
    char.x_display_name,
    char.x_bio,
    char.x_alt_handle,
    char.x_alt_display_name,
    char.x_alt_bio,
    char.of_handle,
    char.of_bio,
    char.phub_channel,
    char.dating_bio,
    velvetTags,
    aliases,
    relStatus,
    relNote,
    char.nsfw_preferences?.style,
    fetishes,
    turnOns,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  // Semantic trope clusters so searching "人妻" / "女大" / "OL" / "护士" / "巨乳" ONLY matches genuinely fitting characters!
  if (/(?:人妻|已婚|太太|少妇|新婚|有夫)/.test(q)) {
    const isMarried =
      relStatus === '已婚' ||
      (/(?:已婚|人妻|新婚|有夫之妇|丈夫|老公|嫁给|婚戒|婚后|瞒着先生|太太)/.test(hay) && !/(?:未婚|前夫|离异|单身主义)/.test(hay));
    if (!isMarried) return false;
    const stripped = q.replace(/人妻|已婚|太太|少妇|新婚|有夫之妇|有夫/g, '').trim();
    return stripped ? hay.includes(stripped) : true;
  }

  if (/(?:女大|大学生|校花|学妹|学姐|美大|在校生)/.test(q)) {
    const isStudent = /(?:大学|大一|大二|大三|大四|美大|研究生|院生|专科生|在校生|学生|学姐|学妹)/.test(hay);
    if (!isStudent) return false;
    const stripped = q.replace(/女大学生|大学生|女大|校花|学妹|学姐|美大|在校生/g, '').trim();
    return stripped ? hay.includes(stripped) : true;
  }

  if (/(?:^ol$|白领|女上司|秘书|社畜|公司职员)/i.test(q)) {
    return /(?:\bol\b|职员|白领|秘书|总监|经理|顾问|外资|投行|法务|公关|社畜|前台)/i.test(hay);
  }

  if (/(?:护士|女医|白大褂|卫生士)/.test(q)) {
    return /(?:护士|医生|医师|卫生士|导诊|诊所|医院)/.test(hay);
  }

  if (/(?:巨乳|爆乳|大胸|丰满|肉感)/.test(q)) {
    const bigCup = ['E', 'F', 'G', 'H', 'I', 'J'].includes(String(char.cup_size || '').toUpperCase());
    if (!bigCup && !/(?:巨乳|爆乳|丰满|肉感)/.test(hay)) return false;
    const stripped = q.replace(/巨乳|爆乳|大胸|丰满|肉感/g, '').trim();
    return stripped ? hay.includes(stripped) : true;
  }

  if (/(?:贫乳|微乳|平胸)/.test(q)) {
    return ['A', 'B'].includes(String(char.cup_size || '').toUpperCase()) || /(?:贫乳|微乳|平胸|纤薄)/.test(hay);
  }

  const tokens = q.split(/\s+/).filter(Boolean);
  return tokens.every(tok => hay.includes(tok));
}

export function listCharacters() {
  const rows = db.prepare('SELECT * FROM characters ORDER BY created_at ASC').all();
  return rows.map(hydrateCharacter);
}

export function listActiveCharacters() {
  return listCharacters().filter(c => c.is_enabled !== false);
}

export function getCharacter(id) {
  const row = db.prepare('SELECT * FROM characters WHERE id = ?').get(id);
  return hydrateCharacter(row);
}

export function upsertCharacter(c) {
  const now = Date.now();
  const existing = c.id ? getCharacter(c.id) : null;
  const resolvedGender = String(c.gender ?? existing?.gender ?? 'female').toLowerCase() === 'male' ? 'male' : 'female';
  const merged = {
    id: c.id,
    gender: resolvedGender,
    name: c.name ?? existing?.name ?? '未命名角色',
    english_name: c.english_name ?? existing?.english_name ?? '',
    age: Math.max(18, Number(c.age ?? existing?.age ?? 22) || 22),
    nationality: c.nationality ?? existing?.nationality ?? '日本',
    tokyo_ward: c.tokyo_ward ?? existing?.tokyo_ward ?? '涩谷',
    occupation: c.occupation ?? existing?.occupation ?? '',
    secret_side: c.secret_side ?? existing?.secret_side ?? '',

    height_cm: Number(c.height_cm ?? existing?.height_cm ?? 165) || 165,
    weight_kg: Number(c.weight_kg ?? existing?.weight_kg ?? 48) || 48,
    cup_size: String(c.cup_size ?? existing?.cup_size ?? 'D'),
    bust_cm: Number(c.bust_cm ?? existing?.bust_cm ?? 88) || 88,
    waist_cm: Number(c.waist_cm ?? existing?.waist_cm ?? 58) || 58,
    hip_cm: Number(c.hip_cm ?? existing?.hip_cm ?? 89) || 89,
    body_notes: c.body_notes ?? existing?.body_notes ?? '',
    hair_eyes_marks: c.hair_eyes_marks ?? existing?.hair_eyes_marks ?? '',
    style_marks: c.style_marks ?? existing?.style_marks ?? '',
    platform_persona: c.platform_persona ?? existing?.platform_persona ?? '',
    creator_niche: c.creator_niche ?? existing?.creator_niche ?? '',

    public_persona: c.public_persona ?? existing?.public_persona ?? '',
    private_persona: c.private_persona ?? existing?.private_persona ?? '',
    personality_tags: JSON.stringify(c.personality_tags ?? existing?.personality_tags ?? []),
    speech_style: c.speech_style ?? existing?.speech_style ?? '',
    speech_samples: JSON.stringify(c.speech_samples ?? existing?.speech_samples ?? []),
    backstory: c.backstory ?? existing?.backstory ?? '',
    hobbies: JSON.stringify(c.hobbies ?? existing?.hobbies ?? []),
    daily_schedule: c.daily_schedule ?? existing?.daily_schedule ?? '',
    flaws_and_quirks: c.flaws_and_quirks ?? existing?.flaws_and_quirks ?? '',
    boundaries: c.boundaries ?? existing?.boundaries ?? '',

    nsfw_preferences: JSON.stringify(c.nsfw_preferences ?? existing?.nsfw_preferences ?? {}),
    pro_profile: JSON.stringify(c.pro_profile ?? existing?.pro_profile ?? {}),
    character_state: JSON.stringify(c.character_state ?? existing?.character_state ?? {}),
    intimate_stats: JSON.stringify(c.intimate_stats ?? existing?.intimate_stats ?? {}),
    last_sim_world_ms: Number(c.last_sim_world_ms ?? existing?.last_sim_world_ms ?? 0) || 0,

    nai_identity_tags: c.nai_identity_tags ?? existing?.nai_identity_tags ?? '',
    nai_faceclaim_tag: c.nai_faceclaim_tag ?? existing?.nai_faceclaim_tag ?? '',
    nai_faceclaim_uc: c.nai_faceclaim_uc ?? existing?.nai_faceclaim_uc ?? '',
    nai_outfit_everyday: c.nai_outfit_everyday ?? existing?.nai_outfit_everyday ?? '',
    nai_outfit_private: c.nai_outfit_private ?? existing?.nai_outfit_private ?? '',
    nai_outfit_glam: c.nai_outfit_glam ?? existing?.nai_outfit_glam ?? '',
    nai_extra_uc: c.nai_extra_uc ?? existing?.nai_extra_uc ?? '',

    apps_enabled: JSON.stringify(resolvedGender === 'male' ? { line: true, x: false, onlyfans: false, phub: false, dating: false, pure: false, velvet: false } : (c.apps_enabled ?? existing?.apps_enabled ?? { line: true, x: true })),

    x_handle: (c.apps_enabled ?? existing?.apps_enabled)?.x ? (c.x_handle ?? existing?.x_handle ?? '') : '',
    x_display_name: (c.apps_enabled ?? existing?.apps_enabled)?.x ? (c.x_display_name ?? existing?.x_display_name ?? '') : '',
    x_bio: (c.apps_enabled ?? existing?.apps_enabled)?.x ? (c.x_bio ?? existing?.x_bio ?? '') : '',
    x_verified: (c.apps_enabled ?? existing?.apps_enabled)?.x && (c.x_verified ?? existing?.x_verified) ? 1 : 0,
    x_followers: (c.apps_enabled ?? existing?.apps_enabled)?.x
      ? (() => {
          const explicit = Number(c.x_followers);
          if (Number.isFinite(explicit) && explicit > 0 && explicit !== 1200) return Math.round(explicit);
          const prev = Number(existing?.x_followers);
          if (Number.isFinite(prev) && prev > 0 && prev !== 1200) return Math.round(prev);
          return estimateNaturalXFollowers({
            ...(existing || {}),
            ...c,
            apps_enabled: c.apps_enabled ?? existing?.apps_enabled,
          });
        })()
      : 0,
    x_following: (c.apps_enabled ?? existing?.apps_enabled)?.x && (c.x_following ?? existing?.x_following) ? 1 : 0,
    x_alt_handle: (c.apps_enabled ?? existing?.apps_enabled)?.x ? (c.x_alt_handle ?? existing?.x_alt_handle ?? '') : '',
    x_alt_display_name: (c.apps_enabled ?? existing?.apps_enabled)?.x ? (c.x_alt_display_name ?? existing?.x_alt_display_name ?? '') : '',
    x_alt_bio: (c.apps_enabled ?? existing?.apps_enabled)?.x ? (c.x_alt_bio ?? existing?.x_alt_bio ?? '') : '',

    of_handle: (c.apps_enabled ?? existing?.apps_enabled)?.onlyfans ? (c.of_handle ?? existing?.of_handle ?? '') : '',
    of_bio: (c.apps_enabled ?? existing?.apps_enabled)?.onlyfans ? (c.of_bio ?? existing?.of_bio ?? '') : '',
    of_price_usd: (c.apps_enabled ?? existing?.apps_enabled)?.onlyfans ? (Number(c.of_price_usd ?? existing?.of_price_usd ?? 14.99) || 0) : 0,
    of_subscribed: (c.apps_enabled ?? existing?.apps_enabled)?.onlyfans && (c.of_subscribed ?? existing?.of_subscribed) ? 1 : 0,

    phub_channel: (c.apps_enabled ?? existing?.apps_enabled)?.phub ? (c.phub_channel ?? existing?.phub_channel ?? '') : '',
    phub_subscribers: (c.apps_enabled ?? existing?.apps_enabled)?.phub
      ? (() => {
          const explicit = Number(c.phub_subscribers);
          if (Number.isFinite(explicit) && explicit > 0 && explicit !== 12000) return Math.round(explicit);
          const prev = Number(existing?.phub_subscribers);
          if (Number.isFinite(prev) && prev > 0 && prev !== 12000) return Math.round(prev);
          return estimateNaturalPhubSubscribers({
            ...(existing || {}),
            ...c,
            apps_enabled: c.apps_enabled ?? existing?.apps_enabled,
          });
        })()
      : 0,

    dating_bio: (c.apps_enabled ?? existing?.apps_enabled)?.dating ? (c.dating_bio ?? existing?.dating_bio ?? '') : '',
    dating_prompts: JSON.stringify((c.apps_enabled ?? existing?.apps_enabled)?.dating ? (c.dating_prompts ?? existing?.dating_prompts ?? []) : []),
    dating_distance_km: Number(c.dating_distance_km ?? existing?.dating_distance_km ?? 2.4) || 2.4,
    dating_status: c.dating_status ?? existing?.dating_status ?? 'unseen',

    velvet_available: (c.apps_enabled ?? existing?.apps_enabled)?.velvet && (c.velvet_available ?? existing?.velvet_available ?? true) ? 1 : 0,
    velvet_rate_jpy: (c.apps_enabled ?? existing?.apps_enabled)?.velvet ? (Number(c.velvet_rate_jpy ?? existing?.velvet_rate_jpy ?? 25000) || 0) : 0,
    velvet_tier: (c.apps_enabled ?? existing?.apps_enabled)?.velvet ? (c.velvet_tier ?? existing?.velvet_tier ?? '') : '',
    velvet_languages: JSON.stringify((c.apps_enabled ?? existing?.apps_enabled)?.velvet ? (c.velvet_languages ?? existing?.velvet_languages ?? ['日语']) : []),
    velvet_tags: JSON.stringify((c.apps_enabled ?? existing?.apps_enabled)?.velvet ? (c.velvet_tags ?? existing?.velvet_tags ?? []) : []),
    velvet_booked: (c.apps_enabled ?? existing?.apps_enabled)?.velvet && (c.velvet_booked ?? existing?.velvet_booked) ? 1 : 0,


    mood: c.mood ?? existing?.mood ?? '轻松',
    line_unlocked: c.line_unlocked ?? existing?.line_unlocked ? 1 : 0,
    alt_unlocked: c.alt_unlocked ?? existing?.alt_unlocked ? 1 : 0,
    linked_channels: JSON.stringify(
      Array.isArray(c.linked_channels)
        ? [...new Set(c.linked_channels.map(x => String(x || '').trim().toLowerCase()).filter(Boolean))]
        : Array.isArray(existing?.linked_channels)
          ? existing.linked_channels
          : []
    ),
    is_locked: c.is_locked ?? existing?.is_locked ? 1 : 0,
    is_enabled: (c.is_enabled ?? existing?.is_enabled ?? true) ? 1 : 0,
    cast_pack:
      c.cast_pack ??
      existing?.cast_pack ??
      (String(c.id || '').startsWith('char_wuwa_')
        ? 'wuwa'
        : (c.source ?? existing?.source ?? 'preset') === 'preset'
          ? 'tokyo'
          : 'custom'),

    avatar_url: c.avatar_url ?? existing?.avatar_url ?? '',
    cover_url: c.cover_url ?? existing?.cover_url ?? '',
    source: c.source ?? existing?.source ?? 'preset',
    created_at: existing?.created_at ?? c.created_at ?? now,
    updated_at: now,
  };

  const cols = Object.keys(merged);
  const placeholders = cols.map(() => '?').join(', ');
  const updates = cols
    .filter(k => k !== 'id' && k !== 'created_at')
    .map(k => `${k} = excluded.${k}`)
    .join(', ');
  db.prepare(
    `INSERT INTO characters (${cols.join(', ')}) VALUES (${placeholders}) ON CONFLICT(id) DO UPDATE SET ${updates}`
  ).run(...cols.map(k => merged[k]));

  return getCharacter(merged.id);
}
