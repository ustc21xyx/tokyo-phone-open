import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { v4 as uuidv4 } from 'uuid';
import { db, DATA_DIR, DB_PATH, listCharacters, upsertCharacter, getSetting, setSetting } from './db.js';
import { formatWorldTime } from './world_time.js';
import { getWorldClock } from './world_clock.js';
import { seedInitialPureBeacons } from './pure_service.js';

export const SAVES_DIR = path.join(DATA_DIR, 'saves');
fs.mkdirSync(SAVES_DIR, { recursive: true });

const RESTORE_TABLES = [
  'characters',
  'character_memories',
  'offline_sessions',
  'offline_turns',
  'line_messages',
  'x_posts',
  'x_comments',
  'of_posts',
  'phub_videos',
  'phub_comments',
  'velvet_bookings',
  'pure_beacons',
  'media_items',
];

// Worldline-scoped settings follow each worldline/save rather than device/account preferences
// (API keys, model selection, NAI style presets remain global unless restoreSettings=true).
const WORLDLINE_RESTORE_SETTINGS = ['world_clock', 'world_origin_clock', 'proactive_line_tick_state', 'llm_system_extra', 'user_profile'];
const WORLDLINE_CLEAR_IF_ABSENT = new Set(['llm_system_extra', 'proactive_line_tick_state', 'world_origin_clock']);

const GREEK_BRANCHES = ['α', 'β', 'γ', 'δ', 'ε', 'ζ', 'η', 'θ', 'ι', 'κ', 'λ', 'μ'];

function isWuwaCharacter(c) {
  if (!c) return false;
  return c.source === 'preset' || String(c.id || '').startsWith('char_wuwa_');
}

function nextWorldlineLabel(existingSaves, preferredPrefix = '世界线') {
  const usedLabels = new Set(existingSaves.map(s => String(s.worldline_label || '').trim()).filter(Boolean));
  const usedIds = new Set(existingSaves.map(s => String(s.worldline_id || '').trim()).filter(Boolean));
  let idx = 1;
  while (usedIds.has(`wl_${idx}`)) idx++;
  const greek = GREEK_BRANCHES[idx - 1];
  let label = idx === 1 ? '主世界线 α' : (greek ? `${preferredPrefix} ${greek}` : `${preferredPrefix} #${idx}`);
  while (usedLabels.has(label)) {
    idx++;
    const g = GREEK_BRANCHES[idx - 1];
    label = g ? `${preferredPrefix} ${g}` : `${preferredPrefix} #${idx}`;
  }
  return { worldline_id: `wl_${idx}`, worldline_label: label };
}

function readWorldlineState() {
  const raw = getSetting('worldline_state', null);
  if (raw && typeof raw === 'object' && raw.worldline_id) {
    return {
      worldline_id: String(raw.worldline_id),
      worldline_label: String(raw.worldline_label || '主世界线 α'),
      active_save_id: raw.active_save_id ? String(raw.active_save_id) : null,
    };
  }
  return {
    worldline_id: 'wl_1',
    worldline_label: '主世界线 α',
    active_save_id: null,
  };
}

function writeWorldlineState(state) {
  setSetting('worldline_state', {
    worldline_id: String(state.worldline_id || 'wl_1'),
    worldline_label: String(state.worldline_label || '主世界线 α'),
    active_save_id: state.active_save_id ? String(state.active_save_id) : null,
  });
}

function extractRichSnapshotFromDb(conn) {
  const safeCount = table => {
    try {
      return Number(conn.prepare(`SELECT COUNT(*) as c FROM ${table}`).get()?.c || 0);
    } catch {
      return 0;
    }
  };

  const characters_count = safeCount('characters');
  const line_messages_count = safeCount('line_messages');
  const bookings_count = safeCount('velvet_bookings');
  const memories_count = safeCount('character_memories');
  const offline_sessions_count = safeCount('offline_sessions');
  const media_count = safeCount('media_items');

  let wuwa_count = 0;
  let custom_count = 0;
  let top_characters = [];
  try {
    const chars = conn
      .prepare(
        `SELECT c.id, c.name, c.source, c.avatar_url, c.line_unlocked, c.is_enabled,
                (SELECT COUNT(*) FROM line_messages m WHERE m.character_id = c.id) AS msg_cnt
         FROM characters c`
      )
      .all();
    for (const c of chars) {
      if (isWuwaCharacter(c)) wuwa_count++;
      else custom_count++;
    }
    top_characters = chars
      .sort((a, b) => (b.msg_cnt - a.msg_cnt) || ((b.line_unlocked || 0) - (a.line_unlocked || 0)))
      .slice(0, 4)
      .map(c => ({
        id: String(c.id || ''),
        name: String(c.name || ''),
        avatar_url: String(c.avatar_url || ''),
      }));
  } catch {}

  let world_time_label = '';
  let world_time_ms = 0;
  try {
    const row = conn.prepare("SELECT value FROM settings WHERE key = 'world_clock'").get();
    if (row?.value) {
      const parsed = JSON.parse(row.value);
      const ms = Number(parsed?.anchor_world_ms || 0);
      if (ms > 0) {
        world_time_ms = ms;
        const fmt = formatWorldTime(ms);
        const weather = parsed?.weather ? ` · ${parsed.weather}` : '';
        world_time_label = `${fmt.short_label}${weather}`;
      }
    }
  } catch {}

  let latest_snippet = '';
  try {
    const msg = conn
      .prepare(
        `SELECT m.content, m.image_caption, m.sender, c.name AS char_name
         FROM line_messages m
         LEFT JOIN characters c ON c.id = m.character_id
         ORDER BY m.created_at DESC, m.rowid DESC
         LIMIT 1`
      )
      .get();
    if (msg) {
      const body = String(msg.content || (msg.image_caption ? `[照片] ${msg.image_caption}` : '[照片]')).replace(/\s+/g, ' ').trim();
      const who = msg.sender === 'user' ? '我' : (msg.char_name || '角色');
      latest_snippet = `${who}：${body}`.slice(0, 56);
    } else {
      const off = conn
        .prepare('SELECT title, location FROM offline_sessions ORDER BY updated_at DESC, rowid DESC LIMIT 1')
        .get();
      if (off) {
        latest_snippet = `线下：${off.title || off.location || '外出记录'}`.slice(0, 56);
      }
    }
  } catch {}

  return {
    characters_count,
    wuwa_count,
    custom_count,
    line_messages_count,
    offline_sessions_count,
    memories_count,
    media_count,
    bookings_count,
    world_time_label,
    world_time_ms,
    top_characters,
    latest_snippet,
  };
}

function countStats() {
  return extractRichSnapshotFromDb(db);
}

function normalizeKind(meta) {
  if (meta.kind) return String(meta.kind);
  const n = String(meta.name || '');
  if (n.includes('清空记忆')) return 'clear_memory_backup';
  if (n.includes('清空世界')) return 'clear_world_backup';
  if (n.includes('读档前')) return 'load_backup';
  if (meta.is_auto || n.includes('自动备份')) return 'auto';
  return 'manual';
}

function enrichLegacySaveMeta(meta, dbFile, jsonFile) {
  const needsEnrich =
    meta.memories_count === undefined ||
    meta.offline_sessions_count === undefined ||
    !Array.isArray(meta.top_characters) ||
    !meta.worldline_id ||
    !meta.kind;
  if (!needsEnrich) return meta;

  let snapInfo = {};
  if (meta.memories_count === undefined || !Array.isArray(meta.top_characters)) {
    let ro = null;
    try {
      ro = new DatabaseSync(dbFile, { open: true, readOnly: true });
      snapInfo = extractRichSnapshotFromDb(ro);
    } catch {
      snapInfo = {};
    } finally {
      try { ro?.close(); } catch {}
    }
  }

  const enriched = {
    ...snapInfo,
    ...meta,
    kind: normalizeKind(meta),
    worldline_id: meta.worldline_id || 'wl_1',
    worldline_label: meta.worldline_label || '主世界线 α',
    parent_save_id: meta.parent_save_id ?? null,
    note: String(meta.note || ''),
    top_characters: Array.isArray(meta.top_characters) ? meta.top_characters : (snapInfo.top_characters || []),
    latest_snippet: meta.latest_snippet || snapInfo.latest_snippet || '',
    world_time_label: meta.world_time_label || snapInfo.world_time_label || '',
    world_time_ms: Number(meta.world_time_ms || snapInfo.world_time_ms || 0),
    memories_count: Number(meta.memories_count ?? snapInfo.memories_count ?? 0),
    offline_sessions_count: Number(meta.offline_sessions_count ?? snapInfo.offline_sessions_count ?? 0),
    media_count: Number(meta.media_count ?? snapInfo.media_count ?? 0),
    wuwa_count: Number(meta.wuwa_count ?? snapInfo.wuwa_count ?? meta.wuwa ?? 0),
    custom_count: Number(meta.custom_count ?? snapInfo.custom_count ?? Math.max(0, (meta.characters_count || 0) - (meta.wuwa || 0))),
  };
  try {
    fs.writeFileSync(jsonFile, JSON.stringify(enriched, null, 2));
  } catch {}
  return enriched;
}

export function listSaves() {
  if (!fs.existsSync(SAVES_DIR)) return [];
  const files = fs.readdirSync(SAVES_DIR).filter(f => f.endsWith('.json'));
  const items = [];
  for (const f of files) {
    try {
      const jsonFile = path.join(SAVES_DIR, f);
      const raw = JSON.parse(fs.readFileSync(jsonFile, 'utf-8'));
      const dbFile = path.join(SAVES_DIR, `${raw.id}.db`);
      if (fs.existsSync(dbFile)) {
        const meta = enrichLegacySaveMeta(raw, dbFile, jsonFile);
        meta.size_kb = Math.round(fs.statSync(dbFile).size / 1024);
        items.push(meta);
      }
    } catch {}
  }
  // Auto-link legacy saves ONLY when they belong to the same continuous world
  // (never chain across a factory-reset backup, backward world_time, or dropped message/character counts)
  const unlinked = items
    .filter(m => !m.lineage_linked && !m.parent_save_id)
    .sort((a, b) => (a.created_at || 0) - (b.created_at || 0));
  if (unlinked.length > 0) {
    let prev = null;
    let branchIdx = 1;
    for (const m of unlinked) {
      const prevWasReset = prev && (prev.is_auto || prev.kind === 'auto' || prev.kind === 'clear_world_backup' || prev.kind === 'clear_memory_backup');
      const timeRegressed = prev && prev.world_time_ms > 0 && m.world_time_ms > 0 && m.world_time_ms < prev.world_time_ms;
      const msgsDropped = prev && (m.line_messages_count || 0) < (prev.line_messages_count || 0);
      const charsDropped = prev && (m.characters_count || 0) < (prev.characters_count || 0);
      const prevEmpty = prev && (prev.line_messages_count || 0) === 0 && (prev.characters_count || 0) <= 13;
      const customDiverged = prev && (prev.custom_count || 0) === 0 && (m.custom_count || 0) > 0 && (prev.line_messages_count || 0) > 0;
      const sameWorld = Boolean(prev && !prevWasReset && !timeRegressed && !msgsDropped && !charsDropped && !prevEmpty && !customDiverged);

      if (sameWorld) {
        m.parent_save_id = prev.id;
        m.worldline_id = prev.worldline_id;
        m.worldline_label = prev.worldline_label;
      } else {
        m.parent_save_id = null;
        const g = GREEK_BRANCHES[branchIdx - 1];
        m.worldline_id = `wl_${branchIdx}`;
        m.worldline_label = branchIdx === 1 ? '主世界线 α' : (g ? `世界线 ${g}` : `世界线 #${branchIdx}`);
        branchIdx++;
      }
      m.lineage_linked = true;
      prev = m;
      try {
        fs.writeFileSync(path.join(SAVES_DIR, `${m.id}.json`), JSON.stringify(m, null, 2));
      } catch {}
    }
  }
  return items.sort((a, b) => (b.created_at || 0) - (a.created_at || 0));
}

export function getCurrentWorldlineSummary() {
  const wl = readWorldlineState();
  const stats = countStats();
  if (!stats.world_time_label) {
    try {
      const wc = getWorldClock();
      stats.world_time_ms = wc.world_ms;
      stats.world_time_label = `${wc.short_label}${wc.weather ? ` · ${wc.weather}` : ''}`;
    } catch {}
  }
  return {
    ...wl,
    ...stats,
  };
}

export function createSave(name = '', isAuto = false, options = {}) {
  const existing = listSaves();
  const wl = readWorldlineState();
  const kind = String(options.kind || (isAuto ? 'auto' : 'manual'));
  const note = String(options.note || '').trim();
  const parentSaveId = options.parentSaveId !== undefined ? options.parentSaveId : wl.active_save_id;

  let worldlineId = options.worldlineId || wl.worldline_id || 'wl_1';
  let worldlineLabel = options.worldlineLabel || wl.worldline_label || '主世界线 α';
  if (!options.worldlineId && parentSaveId) {
    const hasExistingChild = existing.some(s => s.parent_save_id === parentSaveId);
    if (hasExistingChild) {
      const next = nextWorldlineLabel(existing);
      worldlineId = next.worldline_id;
      worldlineLabel = next.worldline_label;
    }
  }

  const id = `save_${Date.now()}_${uuidv4().slice(0, 6)}`;
  const now = Date.now();
  const stats = countStats();
  if (!stats.world_time_label) {
    try {
      const wc = getWorldClock();
      stats.world_time_ms = wc.world_ms;
      stats.world_time_label = `${wc.short_label}${wc.weather ? ` · ${wc.weather}` : ''}`;
    } catch {}
  }

  const cleanName =
    String(name || '').trim() ||
    `节点 ${stats.world_time_label || new Date(now).toLocaleString('zh-CN', { timeZone: 'Asia/Tokyo', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}`;

  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  } catch {}

  const destDb = path.join(SAVES_DIR, `${id}.db`);
  fs.copyFileSync(DB_PATH, destDb);

  const meta = {
    id,
    name: cleanName,
    kind,
    note,
    is_auto: Boolean(isAuto),
    worldline_id: worldlineId,
    worldline_label: worldlineLabel,
    parent_save_id: parentSaveId || null,
    lineage_linked: true,
    created_at: now,
    ...stats,
    size_kb: Math.round(fs.statSync(destDb).size / 1024),
  };
  fs.writeFileSync(path.join(SAVES_DIR, `${id}.json`), JSON.stringify(meta, null, 2));

  if (options.updateActive !== false) {
    writeWorldlineState({
      worldline_id: worldlineId,
      worldline_label: worldlineLabel,
      active_save_id: id,
    });
  }
  return meta;
}

export function updateSaveMeta(saveId, { name, note, worldline_label } = {}) {
  const safeId = path.basename(String(saveId || ''));
  if (!safeId || !/^[a-zA-Z0-9_-]+$/.test(safeId)) {
    throw new Error('Invalid save id');
  }
  const jsonFile = path.join(SAVES_DIR, `${safeId}.json`);
  const dbFile = path.join(SAVES_DIR, `${safeId}.db`);
  if (!fs.existsSync(jsonFile) || !fs.existsSync(dbFile)) {
    throw new Error('存档文件不存在');
  }
  const raw = JSON.parse(fs.readFileSync(jsonFile, 'utf-8'));
  const meta = enrichLegacySaveMeta(raw, dbFile, jsonFile);
  if (name !== undefined && String(name).trim()) {
    meta.name = String(name).trim().slice(0, 80);
  }
  if (note !== undefined) {
    meta.note = String(note).trim().slice(0, 240);
  }
  if (worldline_label !== undefined && String(worldline_label).trim()) {
    meta.worldline_label = String(worldline_label).trim().slice(0, 40);
  }
  fs.writeFileSync(jsonFile, JSON.stringify(meta, null, 2));

  const wl = readWorldlineState();
  if (wl.active_save_id === safeId && worldline_label && String(worldline_label).trim()) {
    writeWorldlineState({ ...wl, worldline_label: meta.worldline_label });
  }
  return meta;
}

export function loadSave(saveId, { restoreSettings = false, autoBackup = false } = {}) {
  const safeId = path.basename(String(saveId || ''));
  if (!safeId || !/^[a-zA-Z0-9_-]+$/.test(safeId)) {
    throw new Error('Invalid save id');
  }
  const srcDb = path.join(SAVES_DIR, `${safeId}.db`);
  const jsonFile = path.join(SAVES_DIR, `${safeId}.json`);
  if (!fs.existsSync(srcDb)) {
    throw new Error('存档文件不存在');
  }

  let backupMeta = null;
  if (autoBackup) {
    backupMeta = createSave('读档前自动备份', true, { kind: 'load_backup' });
  }

  let targetMeta = null;
  try {
    if (fs.existsSync(jsonFile)) {
      targetMeta = enrichLegacySaveMeta(JSON.parse(fs.readFileSync(jsonFile, 'utf-8')), srcDb, jsonFile);
    }
  } catch {}

  const tables = restoreSettings ? [...RESTORE_TABLES, 'settings'] : RESTORE_TABLES;
  const escaped = srcDb.replace(/'/g, "''");

  db.exec('PRAGMA foreign_keys = OFF;');
  db.exec(`ATTACH DATABASE '${escaped}' AS snap;`);
  try {
    db.exec('BEGIN IMMEDIATE;');
    const snapTables = new Set(
      db.prepare("SELECT name FROM snap.sqlite_master WHERE type = 'table'").all().map(r => r.name)
    );
    for (const t of tables) {
      db.exec(`DELETE FROM main.${t};`);
      if (!snapTables.has(t)) continue;
      const mainCols = db.prepare(`PRAGMA main.table_info(${t})`).all().map(c => c.name);
      const snapCols = new Set(db.prepare(`PRAGMA snap.table_info(${t})`).all().map(c => c.name));
      const common = mainCols.filter(c => snapCols.has(c));
      if (common.length) {
        const colList = common.map(c => `"${c}"`).join(', ');
        db.exec(`INSERT INTO main.${t} (${colList}) SELECT ${colList} FROM snap.${t};`);
      }
    }
    if (!restoreSettings && snapTables.has('settings')) {
      const syncTs = Date.now();
      for (const settingKey of WORLDLINE_RESTORE_SETTINGS) {
        const savedRow = db.prepare('SELECT value FROM snap.settings WHERE key = ?').get(settingKey);
        if (savedRow && savedRow.value !== undefined) {
          db.prepare('INSERT OR REPLACE INTO main.settings (key, value, updated_at) VALUES (?, ?, ?)').run(
            settingKey,
            savedRow.value,
            syncTs
          );
        } else if (WORLDLINE_CLEAR_IF_ABSENT.has(settingKey)) {
          db.prepare('DELETE FROM main.settings WHERE key = ?').run(settingKey);
        }
      }
    }
    db.exec('COMMIT;');
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch {}
    throw err;
  } finally {
    try {
      db.exec('DETACH DATABASE snap;');
    } catch {}
    db.exec('PRAGMA foreign_keys = ON;');
  }

  writeWorldlineState({
    worldline_id: targetMeta?.worldline_id || 'wl_1',
    worldline_label: targetMeta?.worldline_label || '主世界线 α',
    active_save_id: safeId,
  });

  try {
    seedInitialPureBeacons();
  } catch {}
  return { ok: true, loaded: safeId, backup: backupMeta, current_worldline: getCurrentWorldlineSummary(), ...countStats() };
}

export function deleteSave(saveId) {
  const safeId = path.basename(String(saveId || ''));
  if (!safeId || !/^[a-zA-Z0-9_-]+$/.test(safeId)) {
    throw new Error('Invalid save id');
  }
  let deletedParent = null;
  const targetJson = path.join(SAVES_DIR, `${safeId}.json`);
  try {
    if (fs.existsSync(targetJson)) {
      deletedParent = JSON.parse(fs.readFileSync(targetJson, 'utf-8'))?.parent_save_id || null;
    }
  } catch {}

  for (const ext of ['.db', '.json']) {
    const p = path.join(SAVES_DIR, `${safeId}${ext}`);
    if (fs.existsSync(p)) fs.unlinkSync(p);
  }

  if (fs.existsSync(SAVES_DIR)) {
    for (const f of fs.readdirSync(SAVES_DIR).filter(x => x.endsWith('.json'))) {
      try {
        const p = path.join(SAVES_DIR, f);
        const m = JSON.parse(fs.readFileSync(p, 'utf-8'));
        if (m.parent_save_id === safeId) {
          m.parent_save_id = deletedParent;
          fs.writeFileSync(p, JSON.stringify(m, null, 2));
        }
      } catch {}
    }
  }

  const wl = readWorldlineState();
  if (wl.active_save_id === safeId) {
    writeWorldlineState({ ...wl, active_save_id: deletedParent });
  }
  return { ok: true, deleted: safeId };
}

function findRootSave(saves, startId) {
  if (!startId) return null;
  const byId = new Map(saves.map(s => [s.id, s]));
  let cur = byId.get(startId) || null;
  let guard = 0;
  while (cur && cur.parent_save_id && byId.has(cur.parent_save_id) && cur.parent_save_id !== cur.id && guard++ < 200) {
    cur = byId.get(cur.parent_save_id);
  }
  return cur;
}

function setSaveParent(saveId, parentId) {
  const jsonFile = path.join(SAVES_DIR, `${saveId}.json`);
  if (!fs.existsSync(jsonFile)) return;
  try {
    const m = JSON.parse(fs.readFileSync(jsonFile, 'utf-8'));
    m.parent_save_id = parentId || null;
    m.lineage_linked = true;
    fs.writeFileSync(jsonFile, JSON.stringify(m, null, 2));
  } catch {}
}

function buildResetCharacter(c) {
  const pro = c.pro_profile && typeof c.pro_profile === 'object' ? { ...c.pro_profile } : {};
  const restoredRel =
    pro.initial_relationship !== undefined
      ? String(pro.initial_relationship || '')
      : String(pro.initial_intimate_stats?.relationship_note || '');
  const resetPro = {
    ...pro,
    relationship: restoredRel,
  };
  return {
    ...c,
    pro_profile: resetPro,

    mood: '轻松',
    line_unlocked:
      pro.initial_line_unlocked !== undefined
        ? Boolean(pro.initial_line_unlocked)
        : Boolean(c.line_unlocked),
    x_following: false,
    of_subscribed: false,
    velvet_booked: false,
    dating_status: 'unseen',
    character_state: {},
    intimate_stats: pro.initial_intimate_stats || {},
    last_sim_world_ms: 0,
  };
}

export async function factoryReset({
  mode = '',
  keepSettings = true,
  keepCharacters = true,
  keepUnlocked = false,
  autoBackup = true,
} = {}) {
  const resolvedMode =
    mode === 'clear_memory' || mode === 'clear_world'
      ? mode
      : (keepUnlocked ? 'clear_memory' : 'clear_world');

  let backupMeta = null;
  if (autoBackup) {
    const backupName = resolvedMode === 'clear_memory' ? '清空记忆前自动备份' : '清空世界前自动备份';
    const backupKind = resolvedMode === 'clear_memory' ? 'clear_memory_backup' : 'clear_world_backup';
    backupMeta = createSave(backupName, true, { kind: backupKind });
  }

  const allExistingChars = listCharacters();
  const keptCharacters = [];
  for (const c of allExistingChars) {
    if (resolvedMode === 'clear_memory') {
      keptCharacters.push(buildResetCharacter(c));
    } else if (resolvedMode === 'clear_world') {
      // clear_world resets to a completely blank world (0 characters); gallery & settings are preserved
    } else if (keepCharacters && (Boolean(c.is_locked) || c.source === 'custom' || keepUnlocked)) {
      keptCharacters.push(buildResetCharacter(c));
    }
  }

  const clearTables = [
    'pure_beacons',
    'velvet_bookings',
    'phub_comments',
    'phub_videos',
    'of_posts',
    'x_comments',
    'x_posts',
    'offline_turns',
    'offline_sessions',
    'line_messages',
    'character_memories',
    'characters',
  ];

  db.exec('PRAGMA foreign_keys = OFF;');
  try {
    db.exec('BEGIN IMMEDIATE;');
    for (const t of clearTables) {
      db.exec(`DELETE FROM ${t};`);
    }
    if (!keepSettings) {
      db.exec('DELETE FROM settings;');
    } else if (resolvedMode === 'clear_world') {
      // Starting a brand-new blank world clears world-scoped lore & origin clock along with world clock & proactive tick state
      db.prepare("DELETE FROM settings WHERE key IN ('world_clock', 'world_origin_clock', 'proactive_line_tick_state', 'llm_system_extra')").run();
    } else {
      db.prepare("DELETE FROM settings WHERE key IN ('world_clock', 'proactive_line_tick_state')").run();
    }
    db.exec('COMMIT;');
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch {}
    throw err;
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }

  // Re-initialize world_clock immediately (honors world_origin_clock on clear_memory, default clock on clear_world)
  try {
    getWorldClock();
  } catch {}

  for (const ch of keptCharacters) {
    upsertCharacter(ch);
  }

  try {
    seedInitialPureBeacons();
  } catch {}

  const existingSaves = listSaves();
  const nextWl = nextWorldlineLabel(existingSaves);
  let originNode = null;

  if (resolvedMode === 'clear_world') {
    // Every new world starts with a blank memory-cleared origin root node
    originNode = createSave('世界起点（空白世界）', true, {
      kind: 'world_origin',
      note: '清空全部角色与记忆后的全新空白世界起点',
      parentSaveId: null,
      worldlineId: nextWl.worldline_id,
      worldlineLabel: nextWl.worldline_label,
      updateActive: true,
    });
  } else {
    // clear_memory: anchor at this world's memory-cleared root origin so every playthrough branches cleanly from it
    const anchorId = backupMeta?.id || readWorldlineState().active_save_id || null;
    const oldRoot = findRootSave(existingSaves, anchorId);
    const curOriginClock = getWorldClock();
    const sameOriginAlready =
      oldRoot &&
      oldRoot.kind === 'world_origin' &&
      Number(oldRoot.characters_count || 0) === keptCharacters.length &&
      (!Number.isFinite(Number(oldRoot.world_time_ms)) ||
        Math.abs(Number(oldRoot.world_time_ms) - curOriginClock.world_ms) < 60_000);

    if (sameOriginAlready) {
      originNode = oldRoot;
      writeWorldlineState({
        worldline_id: nextWl.worldline_id,
        worldline_label: nextWl.worldline_label,
        active_save_id: oldRoot.id,
      });
    } else {
      const oldIsOrigin = Boolean(oldRoot && oldRoot.kind === 'world_origin');
      // If oldRoot is already a world_origin (e.g. blank world), branch underneath it instead of inverting parent/child!
      originNode = createSave(`世界起点（${keptCharacters.length}人 · 清空记忆）`, true, {
        kind: 'world_origin',
        note: '该世界的初始起点（已清空记忆，保留全部角色）',
        parentSaveId: oldIsOrigin ? oldRoot.id : null,
        worldlineId: oldIsOrigin ? nextWl.worldline_id : (oldRoot?.worldline_id || nextWl.worldline_id),
        worldlineLabel: oldIsOrigin ? nextWl.worldline_label : (oldRoot?.worldline_label || nextWl.worldline_label),
        updateActive: false,
      });
      if (oldRoot && !oldIsOrigin && oldRoot.id !== originNode.id) {
        setSaveParent(oldRoot.id, originNode.id);
      }
      writeWorldlineState({
        worldline_id: nextWl.worldline_id,
        worldline_label: nextWl.worldline_label,
        active_save_id: originNode.id,
      });
    }
  }

  return {
    ok: true,
    mode: resolvedMode,
    backup: backupMeta,
    origin: originNode,
    kept_characters: keptCharacters.length,
    current_worldline: getCurrentWorldlineSummary(),
    ...countStats(),
  };
}
