import { getUserProfile } from './user_profile.js';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { workerSettings } from './runtime.js';
import { effectiveSettings, saveSettings } from './settings.js';
import multer from 'multer';
import { v4 as uuidv4 } from 'uuid';

import {
  db,
  DATA_DIR,
  MEDIA_DIR,
  initSchema,
  getSetting,
  setSetting,
  listCharacters,
  listActiveCharacters,
  getCharacter,
  matchesCharacterSearchQuery,
  estimateNaturalXFollowers,
  estimateNaturalPhubSubscribers,
  upsertCharacter,
} from './db.js';
import {
  checkNaiAccount,
  enqueueNaiRender,
  getQueueStatus,
  buildCharacterNaiPrompt,
} from './nai_service.js';
import {
  listAvailableModels,
  checkModelConnection,
  generateLineReply,
  rewriteLinePhotoTagsFromInstruction,
  generateMaleLineContact,
  selectMatchingCharactersWithAi,
  generateXPostForCharacter,
  generateXCommentsForPost,
  generateXPeerReply,
  generateOfPostForCharacter,
  planOfSetContinuationShots,
  generatePhubVideoForCharacter,
  generatePhubBatch,
  generatePhubCommentsForVideo,
  generateContextOpener,
  rollAndGenerateCharacter,
  generateAmbientPostAndStub,
  generateDatingBatch,
  generateVelvetBatch,
  expandAmbientCharacter,
} from './ai_service.js';
import {
  deleteWorldAgentSession,
  executeWorldBlueprint,
  listWorldAgentMessages,
  listWorldAgentSessions,
  resetWorldAgentSession,
  sendWorldAgentMessage,
  rollbackWorldAgentMessages,
  switchWorldAgentSession,
} from './world_agent_service.js';
import { listSaves, createSave, updateSaveMeta, loadSave, deleteSave, factoryReset, getCurrentWorldlineSummary } from './saves_service.js';
import { formatWorldTime } from './world_time.js';
import { getWorldClock, touchWorldClockHeartbeat, resolvePostWorldTimeMs, updateWorldClock } from './world_clock.js';
import {
  getCharacterState,
  patchCharacterState,
  recordCharacterMemory,
  updateCharacterMemory,
  listCharacterMemories,
  deleteCharacterMemory,
  countUncompressedLineMessages,
  compressLineMemories,
  maybeScheduleLineCompression,
  getIntimateStats,
  updateIntimateStats,
  applyIntimateDelta,
  backfillInitialIntimateStats,
  upsertBilateralPeerTie,
  evolveOffscreenWorld,
  maybeTickAutonomousProactiveLine,
  CHAT_CHANNEL_LABELS,
  grantPlatformContact,
  normalizeChatChannel,
  pruneExcessRoutineMemories,
  getUserMemoryLabel,
} from './memory_service.js';
import {
  listOfflineSessions,
  getOfflineSessionDetail,
  createOfflineSession,
  sendOfflineTurn,
  stopOfflineGeneration,
  updateOfflineTurn,
  deleteOfflineTurn,
  regenerateOfflineTurn,
  settleOfflineSession,
  deleteOfflineSession,
  getActiveOfflineGenerationCount,
} from './offline_service.js';
import { OfflineSceneConflict } from './offline_settlement.js';
import {
  seedInitialPureBeacons,
  sweepExpiredPureBeacons,
  formatPureBurnRemainingLabel,
  listPureBeacons,
  refreshPureBeacons,
  renderPureBeacon,
  connectPureBeacon,
} from './pure_service.js';

// Live expansion tracking so Android UI shows pulsing "正在细化人设…" badges across Home / Studio / LINE!
const expandingCharacters = new Map();
const expandingPromises = new Map();

function listExpandingCharacters() {
  return [...expandingCharacters.values()];
}

function withExpandState(char) {
  if (!char) return char;
  return { ...char, is_expanding: expandingCharacters.has(char.id) };
}

// Lazily expand an ambient stranger into a full non-flat character sheet the moment the user contacts her
async function ensureCharacterExpanded(charId) {
  if (expandingPromises.has(charId)) {
    return expandingPromises.get(charId);
  }
  let char = getCharacter(charId);
  if (!char) return null;
  if (char.source === 'ambient') {
    const task = (async () => {
      expandingCharacters.set(char.id, { id: char.id, name: char.name, started_at: Date.now() });
      try {
        const existingMemCount = db
          .prepare("SELECT COUNT(*) as c FROM character_memories WHERE character_id = ? AND kind = 'social_post'")
          .get(char.id).c;
        if (existingMemCount === 0) {
          const vids = db.prepare('SELECT title FROM phub_videos WHERE character_id = ? ORDER BY created_at DESC LIMIT 3').all(char.id);
          for (const v of vids) {
            recordCharacterMemory({
              characterId: char.id,
              source: 'phub',
              kind: 'social_post',
              summary: `我在 PornHub 频道上传了视频：「${String(v.title || '').slice(0, 75)}」`,
              importance: 3,
            });
          }
          const ofp = db.prepare('SELECT caption FROM of_posts WHERE character_id = ? ORDER BY created_at DESC LIMIT 2').all(char.id);
          for (const p of ofp) {
            recordCharacterMemory({
              characterId: char.id,
              source: 'onlyfans',
              kind: 'social_post',
              summary: `我在 OnlyFans 发布了写真：「${String(p.caption || '').slice(0, 75)}」`,
              importance: 2,
            });
          }
          const xp = db.prepare('SELECT content, is_alt FROM x_posts WHERE character_id = ? ORDER BY created_at DESC LIMIT 2').all(char.id);
          for (const p of xp) {
            recordCharacterMemory({
              characterId: char.id,
              source: 'x',
              kind: 'social_post',
              summary: `我在 X ${p.is_alt ? '小号' : '主号'}发了动态：「${String(p.content || '').slice(0, 75)}」`,
              importance: 2,
            });
          }
        }

        const expanded = await expandAmbientCharacter(char);
        char = upsertCharacter(expanded);
        if (!char.avatar_url) {
          enqueueNaiRender({
            characterId: char.id,
            appSource: 'studio',
            refId: char.id,
            title: `${char.name} · 头像`,
            outfitMode: 'everyday',
            skipDirector: true,
            sceneTags: 'looking at viewer, charming natural expression, Tokyo city bokeh, upper body',
            onComplete: r => {
              db.prepare('UPDATE characters SET avatar_url = ?, updated_at = ? WHERE id = ?').run(
                r.fileUrl,
                Date.now(),
                char.id
              );
            },
          });
        }
      } catch (e) {
        console.warn('[expandAmbientCharacter] failed:', e.message);
      } finally {
        expandingCharacters.delete(charId);
        expandingPromises.delete(charId);
      }
      return getCharacter(charId) || char;
    })();
    expandingPromises.set(charId, task);
    return task;
  }
  return char;
}

function parseShotJson(raw) {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const obj = JSON.parse(raw);
    if (Array.isArray(obj)) return { cast: obj };
    if (obj && typeof obj === 'object' && (obj.base_caption || Array.isArray(obj.cast))) return obj;
    return null;
  } catch {
    return null;
  }
}

initSchema();
backfillInitialIntimateStats();
pruneExcessRoutineMemories();


const app = express();
app.use(express.json({ limit: '25mb' }));

// Health check (unauthenticated)
let activeLineRequests = 0;

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    service: 'tokyo-phone-backend',
    ts: Date.now(),
    active_line_requests: activeLineRequests,
    active_offline_generations: getActiveOfflineGenerationCount(),
  });
});

// Auth middleware for all API & media routes
function requireAuth(req, res, next) {
  const token = req.headers['x-app-token'];
  if (typeof token === 'string' && token === workerSettings().internalToken) return next();
  return res.status(401).json({ ok: false, error: 'Unauthorized' });
}

// Fast cached WebP delivery middleware:
// - ?w=220|360|480 -> ~20KB thumbnail for grids/avatars
// - default (no ?orig=1) for .png -> ~110KB full-res crisp WebP (quality=88) instead of 2MB PNG (~16x faster on 4G!)
const THUMB_DIR = path.join(MEDIA_DIR, '.thumbs');
fs.mkdirSync(THUMB_DIR, { recursive: true });
const thumbInFlight = new Map();

app.get('/media/:filename', requireAuth, async (req, res, next) => {
  if (req.query.orig === '1') return next();
  const fname = path.basename(req.params.filename || '');
  if (!fname || fname.startsWith('.') || !/^[a-zA-Z0-9_.-]+$/.test(fname)) return next();
  const srcPath = path.join(MEDIA_DIR, fname);
  if (!fs.existsSync(srcPath)) return res.status(404).end();

  const rawW = Number(req.query.w);
  const isThumb = Number.isFinite(rawW) && rawW > 0;
  if (!isThumb && !fname.toLowerCase().endsWith('.png')) return next();

  const w = isThumb ? (rawW <= 240 ? 220 : rawW <= 400 ? 360 : 480) : 0;
  const outPath = isThumb
    ? path.join(THUMB_DIR, `${fname}_w${w}.webp`)
    : path.join(THUMB_DIR, `${fname}_full.webp`);

  const sendWebp = () => {
    res.setHeader('Content-Type', 'image/webp');
    res.setHeader('Cache-Control', 'public, max-age=2592000, immutable');
    res.sendFile(outPath);
  };

  if (fs.existsSync(outPath)) return sendWebp();

  try {
    let p = thumbInFlight.get(outPath);
    if (!p) {
      const pyCode = isThumb
        ? 'import sys; from PIL import Image; im=Image.open(sys.argv[1]).convert("RGB"); w=int(sys.argv[3]); im.thumbnail((w, w*2)); im.save(sys.argv[2], "WEBP", quality=82, method=4)'
        : 'import sys; from PIL import Image; im=Image.open(sys.argv[1]).convert("RGB"); im.save(sys.argv[2], "WEBP", quality=88, method=4)';
      const args = isThumb ? ['-c', pyCode, srcPath, outPath, String(w)] : ['-c', pyCode, srcPath, outPath];
      p = new Promise((resolve, reject) => {
        execFile('python3', args, { timeout: 15000 }, err => {
          thumbInFlight.delete(outPath);
          if (err) reject(err);
          else resolve();
        });
      });
      thumbInFlight.set(outPath, p);
    }
    await p;
    if (fs.existsSync(outPath)) return sendWebp();
  } catch (err) {
    console.warn('[media-webp] fallback to original:', err.message);
  }
  return next();
});

// Serve media files (authenticated via header or ?token=... so Coil ImageLoader works cleanly!)
app.use('/media', requireAuth, express.static(MEDIA_DIR, { maxAge: '30d' }));
app.use('/api', requireAuth, (req, _res, next) => {
  try {
    const fgHeader = String(req.headers['x-app-foreground'] || '').trim();
    const isOfflineTraffic = req.path.startsWith('/offline') || getActiveOfflineGenerationCount({ includeSettlements: false }) > 0;
    touchWorldClockHeartbeat({ inForeground: fgHeader !== '0' && !isOfflineTraffic });
  } catch {}
  next();
});

// Multer setup for real image uploads in LINE / Studio
const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, MEDIA_DIR),
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname || '').toLowerCase() || '.jpg';
      const safeExt = ['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(ext) ? ext : '.jpg';
      cb(null, `upload_${Date.now()}_${uuidv4().slice(0, 8)}${safeExt}`);
    },
  }),
  limits: { fileSize: 15 * 1024 * 1024 },
});

function imageFileToDataUrl(filePath) {
  const buf = fs.readFileSync(filePath);
  const ext = path.extname(filePath).toLowerCase();
  const mime =
    ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : ext === '.gif' ? 'image/gif' : 'image/jpeg';
  return `data:${mime};base64,${buf.toString('base64')}`;
}

// ═══ HOME DASHBOARD SUMMARY ═══
app.get('/api/home', (req, res) => {
  const allChars = listCharacters();
  const activeChars = listActiveCharacters();
  const unreadLine = db
    .prepare(
      "SELECT COUNT(*) as c FROM line_messages m JOIN characters ch ON m.character_id = ch.id WHERE m.sender = 'ai' AND m.is_read = 0 AND COALESCE(m.channel, 'line') = 'line' AND COALESCE(ch.is_enabled, 1) = 1"
    )
    .get().c;
  const dmUnreadRows = db
    .prepare(
      "SELECT COALESCE(m.channel, 'line') as channel, COUNT(*) as c FROM line_messages m JOIN characters ch ON m.character_id = ch.id WHERE m.sender = 'ai' AND m.is_read = 0 AND COALESCE(m.channel, 'line') != 'line' AND COALESCE(ch.is_enabled, 1) = 1 GROUP BY COALESCE(m.channel, 'line')"
    )
    .all();
  const dmUnread = { x: 0, x_alt: 0, onlyfans: 0, phub: 0, dating: 0, pure: 0, velvet: 0 };
  for (const r of dmUnreadRows) {
    const k = normalizeChatChannel(r.channel);
    const cnt = Number(r.c) || 0;
    if (k !== 'line') dmUnread[k] = (dmUnread[k] || 0) + cnt;
    if (k === 'x_alt') dmUnread.x = (dmUnread.x || 0) + cnt;
  }
  const lineContacts = activeChars.filter(c => c.line_unlocked).length;
  const xCount = db
    .prepare('SELECT COUNT(*) as c FROM x_posts p LEFT JOIN characters ch ON p.character_id = ch.id WHERE p.character_id IS NULL OR COALESCE(ch.is_enabled, 1) = 1')
    .get().c;
  const ofCount = db
    .prepare('SELECT COUNT(*) as c FROM of_posts p JOIN characters ch ON p.character_id = ch.id WHERE COALESCE(ch.is_enabled, 1) = 1')
    .get().c;
  const phCount = db
    .prepare('SELECT COUNT(*) as c FROM phub_videos v JOIN characters ch ON v.character_id = ch.id WHERE COALESCE(ch.is_enabled, 1) = 1')
    .get().c;
  const unseenDating = activeChars.filter(c => c.apps_enabled?.dating && c.dating_status === 'unseen').length;
  const velvetOnline = activeChars.filter(c => c.apps_enabled?.velvet && c.velvet_available).length;
  sweepExpiredPureBeacons();
  if (String(req.headers['x-app-foreground'] || '').trim() !== '0') {
    maybeTickAutonomousProactiveLine();
  }
  const pureOnline = db
    .prepare('SELECT COUNT(*) as c FROM pure_beacons p JOIN characters ch ON p.character_id = ch.id WHERE p.matched = 0 AND COALESCE(p.burned, 0) = 0 AND COALESCE(ch.is_enabled, 1) = 1')
    .get().c;
  const mediaCount = db.prepare('SELECT COUNT(*) as c FROM media_items').get().c;
  const offlineActive = db.prepare("SELECT COUNT(*) as c FROM offline_sessions WHERE status = 'active'").get().c;
  const activeOfflineSession = offlineActive > 0 ? listOfflineSessions().find(s => s.status === 'active') || null : null;
  const wc = getWorldClock();
  res.json({
    ok: true,
    tokyo_time: wc.time_str,
    tokyo_date: `${wc.date_str} ${wc.weekday_str}`,
    world_clock: wc,
    active_offline_session: activeOfflineSession,
    badges: {
      line_unread: unreadLine,
      dm_unread: dmUnread,
      line_contacts: lineContacts,
      x_posts: xCount,
      of_posts: ofCount,
      phub_videos: phCount,
      dating_unseen: unseenDating,
      velvet_online: velvetOnline,
      pure_online: pureOnline,
      offline_active: offlineActive,
      characters_total: allChars.length,
      characters_enabled: activeChars.length,
      media_total: mediaCount,
    },
    expanding_characters: listExpandingCharacters(),
    queue: getQueueStatus(),
    model: getSetting('llm_model', ''),
    nai_effort: getSetting('nai_effort', 'medium'),
  });
});

// ═══ CHARACTERS & STUDIO WORKSHOP ═══
app.get('/api/characters', (req, res) => {
  const list = req.query.enabled_only === '1' ? listActiveCharacters() : listCharacters();
  res.json({ ok: true, characters: list.map(withExpandState), expanding_characters: listExpandingCharacters() });
});

app.get('/api/characters/:id', (req, res) => {
  const char = getCharacter(req.params.id);
  if (!char) return res.status(404).json({ ok: false, error: 'Character not found' });
  res.json({ ok: true, character: withExpandState(char) });
});

app.post('/api/line/male-contact', async (req, res) => {
  try {
    const prompt = String(req.body?.prompt || '').trim();
    if (!prompt) return res.status(400).json({ ok: false, error: '请输入一句话定制描述' });
    const gen = await generateMaleLineContact(prompt);
    const id = `char_male_${uuidv4().slice(0, 8)}`;
    const saved = upsertCharacter({
      ...gen,
      id,
      pro_profile: { initial_line_unlocked: true },
    });
    patchCharacterState(saved.id, {
      current_location: gen.initial_location || saved.tokyo_ward || '东京',
      current_activity: gen.initial_activity || '日常闲聊中',
    });
    res.json({ ok: true, character: getCharacter(saved.id) || saved });
  } catch (err) {
    console.error('[POST /api/line/male-contact] failed:', err?.message || err);
    res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
});

app.post('/api/characters', (req, res) => {
  const payload = req.body || {};
  const id = payload.id || `char_${uuidv4().slice(0, 8)}`;
  const pro = {
    ...(payload.pro_profile && typeof payload.pro_profile === 'object' ? payload.pro_profile : {}),
    ...(payload.line_unlocked !== undefined ? { initial_line_unlocked: Boolean(payload.line_unlocked) } : {}),
  };
  const saved = upsertCharacter({ ...payload, pro_profile: pro, id, source: payload.source || 'custom' });
  res.json({ ok: true, character: saved });
});

app.put('/api/characters/:id', (req, res) => {
  const existing = getCharacter(req.params.id);
  if (!existing) return res.status(404).json({ ok: false, error: 'Character not found' });
  const payload = req.body || {};
  // Preserve hidden baseline metadata (relationship, initial_favor, initial_line_unlocked) when editing in Studio!
  const mergedPro = {
    ...(existing.pro_profile && typeof existing.pro_profile === 'object' ? existing.pro_profile : {}),
    ...(payload.pro_profile && typeof payload.pro_profile === 'object' ? payload.pro_profile : {}),
    ...(payload.line_unlocked !== undefined ? { initial_line_unlocked: Boolean(payload.line_unlocked) } : {}),
  };
  const saved = upsertCharacter({ ...payload, pro_profile: mergedPro, id: req.params.id });
  res.json({ ok: true, character: saved });
});

app.delete('/api/characters/:id', (req, res) => {
  const existing = getCharacter(req.params.id);
  if (!existing) return res.status(404).json({ ok: false, error: 'Character not found' });
  db.prepare('DELETE FROM characters WHERE id = ?').run(req.params.id);
  db.prepare('DELETE FROM character_memories WHERE character_id = ?').run(req.params.id);
  res.json({ ok: true, deleted: req.params.id });
});

app.post('/api/characters/:id/lock', (req, res) => {
  const existing = getCharacter(req.params.id);
  if (!existing) return res.status(404).json({ ok: false, error: 'Character not found' });
  const nextLocked = req.body?.locked !== undefined ? Boolean(req.body.locked) : !existing.is_locked;
  db.prepare('UPDATE characters SET is_locked = ?, updated_at = ? WHERE id = ?').run(
    nextLocked ? 1 : 0,
    Date.now(),
    existing.id
  );
  res.json({ ok: true, is_locked: nextLocked, character: withExpandState(getCharacter(existing.id)) });
});

app.post('/api/characters/:id/toggle', (req, res) => {
  const existing = getCharacter(req.params.id);
  if (!existing) return res.status(404).json({ ok: false, error: 'Character not found' });
  const nextEnabled = req.body?.is_enabled !== undefined ? Boolean(req.body.is_enabled) : !existing.is_enabled;
  db.prepare('UPDATE characters SET is_enabled = ?, updated_at = ? WHERE id = ?').run(
    nextEnabled ? 1 : 0,
    Date.now(),
    existing.id
  );
  res.json({ ok: true, is_enabled: nextEnabled, character: withExpandState(getCharacter(existing.id)) });
});

app.post('/api/characters/pack-switch', (req, res) => {
  const mode = String(req.body?.mode || 'tokyo').trim().toLowerCase();
  const now = Date.now();
  if (mode === 'wuwa') {
    db.prepare("UPDATE characters SET is_enabled = CASE WHEN cast_pack = 'wuwa' THEN 1 ELSE 0 END, updated_at = ?").run(now);
  } else if (mode === 'tokyo') {
    db.prepare("UPDATE characters SET is_enabled = CASE WHEN cast_pack = 'wuwa' THEN 0 ELSE 1 END, updated_at = ?").run(now);
  } else if (mode === 'all') {
    db.prepare('UPDATE characters SET is_enabled = 1, updated_at = ?').run(now);
  } else if (mode === 'none') {
    db.prepare('UPDATE characters SET is_enabled = 0, updated_at = ?').run(now);
  } else {
    return res.status(400).json({ ok: false, error: 'Unknown pack mode' });
  }
  res.json({ ok: true, mode, characters: listCharacters().map(withExpandState) });
});

app.post('/api/characters/purge-unlocked', (req, res) => {
  const onlyAmbient = Boolean(req.body?.only_ambient);
  const dryRun = Boolean(req.body?.dry_run);
  const candidates = listCharacters().filter(c => {
    if (c.source === 'preset' || c.cast_pack === 'wuwa') return false;
    if (c.is_locked) return false;
    if (onlyAmbient && c.source !== 'ambient') return false;
    return true;
  });
  const ids = candidates.map(c => c.id);
  const names = candidates.map(c => c.name);
  if (!dryRun && ids.length > 0) {
    const placeholders = ids.map(() => '?').join(',');
    db.prepare(`DELETE FROM character_memories WHERE character_id IN (${placeholders})`).run(...ids);
    db.prepare(`DELETE FROM characters WHERE id IN (${placeholders})`).run(...ids);
  }
  res.json({ ok: true, dry_run: dryRun, deleted_count: ids.length, deleted_ids: ids, deleted_names: names });
});

// ═══ FLOWING WORLD CLOCK & CHARACTER MEMORY ENGINE ═══
app.get('/api/world/clock', (_req, res) => {
  res.json({ ok: true, clock: getWorldClock() });
});

app.put('/api/world/clock', (req, res) => {
  try {
    const prevMs = getWorldClock().world_ms;
    const clock = updateWorldClock(req.body || {});
    if (clock.world_ms - prevMs >= 6 * 3600 * 1000) {
      setImmediate(() => {
        void evolveOffscreenWorld({ minElapsedHours: 6, force: false }).catch(() => {});
      });
    }
    res.json({ ok: true, clock });
  } catch (err) {
    res.status(err instanceof RangeError ? 400 : 500).json({ ok: false, error: String(err?.message || err) });
  }
});

app.post('/api/world/evolve', async (req, res) => {
  try {
    const opts = {
      charId: req.body?.character_id || null,
      minElapsedHours: Number(req.body?.min_elapsed_hours) || 12,
      force: req.body?.force !== false,
    };
    if (req.body?.async === true) {
      const job = startAsyncJob('world_evolve', {}, async setProgress => {
        setProgress('正在推演各角色台下近况与关系网…');
        return await evolveOffscreenWorld(opts);
      });
      return res.json({ ok: true, async: true, job_id: job.id });
    }
    const result = await evolveOffscreenWorld(opts);
    res.json(result);
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
});

app.put('/api/characters/:id/intimate-stats', (req, res) => {
  const char = getCharacter(req.params.id);
  if (!char) return res.status(404).json({ ok: false, error: 'Character not found' });
  const stats = updateIntimateStats(char.id, req.body || {});
  res.json({ ok: true, intimate_stats: stats, character: getCharacter(char.id) });
});

app.get('/api/characters/:id/memories', (req, res) => {
  const char = getCharacter(req.params.id);
  if (!char) return res.status(404).json({ ok: false, error: 'Character not found' });
  res.json({
    ok: true,
    state: getCharacterState(char),
    memories: listCharacterMemories(char.id, { includeArchived: req.query.archived === '1' }),
    uncompressed_line_count: countUncompressedLineMessages(char.id),
    world_clock: getWorldClock(),
  });
});

app.post('/api/characters/:id/memories', (req, res) => {
  const char = getCharacter(req.params.id);
  if (!char) return res.status(404).json({ ok: false, error: 'Character not found' });
  const summary = String(req.body?.summary || '').trim();
  if (!summary) return res.status(400).json({ ok: false, error: 'Empty summary' });
  const mem = recordCharacterMemory({
    characterId: char.id,
    source: String(req.body?.source || 'manual'),
    kind: String(req.body?.kind || 'event'),
    summary,
    importance: Number(req.body?.importance) || 4,
    worldTimeMs: req.body?.world_time_ms ? Number(req.body.world_time_ms) : null,
  });
  res.json({ ok: true, memory: mem });
});

app.post('/api/characters/:id/memories/compress', async (req, res) => {
  try {
    const char = getCharacter(req.params.id);
    if (!char) return res.status(404).json({ ok: false, error: 'Character not found' });
    const result = await compressLineMemories(char.id, { force: req.body?.force !== false });
    res.json({
      ...result,
      state: getCharacterState(char.id),
      memories: listCharacterMemories(char.id),
      uncompressed_line_count: countUncompressedLineMessages(char.id),
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
});

app.put('/api/characters/:id/state', (req, res) => {
  const char = getCharacter(req.params.id);
  if (!char) return res.status(404).json({ ok: false, error: 'Character not found' });
  const state = patchCharacterState(char.id, req.body || {});
  res.json({ ok: true, state });
});

app.put('/api/memories/:memoryId', (req, res) => {
  try {
    const updated = updateCharacterMemory(req.params.memoryId, req.body || {});
    res.json({ ok: true, memory: updated });
  } catch (err) {
    res.status(400).json({ ok: false, error: String(err?.message || err) });
  }
});

app.delete('/api/memories/:memoryId', (req, res) => {
  res.json(deleteCharacterMemory(req.params.memoryId));
});

// ═══ ASYNC BACKGROUND JOB STORE (prevents mobile 499 socket-drop false failures on long Pro LLM calls) ═══
const asyncJobs = new Map();

function pruneAsyncJobs() {
  const cutoff = Date.now() - 30 * 60 * 1000;
  for (const [id, job] of asyncJobs.entries()) {
    if (job.status !== 'running' && (job.finished_at || job.created_at) < cutoff) {
      asyncJobs.delete(id);
    }
  }
}

function startAsyncJob(kind, meta, fn) {
  pruneAsyncJobs();
  const id = `job_${uuidv4().slice(0, 12)}`;
  const defaultProgress =
    kind === 'world_agent_chat' ? 'AI 编剧思考中…'
    : kind === 'world_agent_build' ? '准备执行方案…'
    : '正在处理…';
  const job = {
    id,
    kind,
    meta: meta || {},
    status: 'running',
    progress: defaultProgress,
    stream_text: '',
    created_at: Date.now(),
    finished_at: 0,
    result: null,
    error: null,
  };
  asyncJobs.set(id, job);
  const setProgress = text => {
    job.progress = String(text || '');
  };
  Promise.resolve()
    .then(() => fn(setProgress, job))
    .then(result => {
      job.status = 'done';
      job.result = result;
      job.progress = '已完成';
      job.finished_at = Date.now();
    })
    .catch(err => {
      job.status = 'error';
      job.error = String(err?.message || err);
      job.progress = '生成失败';
      job.finished_at = Date.now();
      console.error(`[asyncJob:${kind}:${id}] failed:`, job.error);
    });
  return job;
}

function postWithAsyncJob(routePath, kind, handler) {
  app.post(routePath, async (req, res, next) => {
    if (req.body?.async !== true) {
      return handler(req, res, next);
    }
    const job = startAsyncJob(kind, { path: req.path }, (_setProgress, runningJob) =>
      new Promise((resolve, reject) => {
        req._asyncJob = runningJob;
        let code = 200;
        const captureRes = {
          status(c) {
            code = c;
            return captureRes;
          },
          json(payload) {
            if (code >= 400 || payload?.ok === false) {
              reject(new Error(payload?.error || `HTTP ${code}`));
            } else {
              resolve(payload || { ok: true });
            }
            return captureRes;
          },
        };
        Promise.resolve(handler(req, captureRes, next)).catch(reject);
      })
    );
    return res.json({ ok: true, async: true, job_id: job.id });
  });
}

app.get('/api/jobs/active', (_req, res) => {
  pruneAsyncJobs();
  const active = [...asyncJobs.values()].filter(j => j.status === 'running');
  res.json({ ok: true, jobs: active });
});

app.get('/api/jobs/:jobId', (req, res) => {
  const job = asyncJobs.get(req.params.jobId);
  if (!job) return res.status(404).json({ ok: false, error: 'Job not found or expired' });
  res.json({ ok: true, job });
});

// On-demand Pro expansion for an ambient stranger discovered in X / OnlyFans / PornHub
app.post('/api/characters/:id/expand', async (req, res) => {
  try {
    const existing = getCharacter(req.params.id);
    if (!existing) return res.status(404).json({ ok: false, error: 'Character not found' });
    if (req.body?.async === true) {
      const job = startAsyncJob('expand', { character_id: existing.id, name: existing.name }, async setProgress => {
        setProgress(`正在补全 ${existing.name} 的完整人设与背景经历…`);
        const char = await ensureCharacterExpanded(existing.id);
        return { character: getCharacter(char.id) };
      });
      return res.json({ ok: true, async: true, job_id: job.id, job });
    }
    const char = await ensureCharacterExpanded(req.params.id);
    if (!char) return res.status(404).json({ ok: false, error: 'Character not found' });
    res.json({ ok: true, character: getCharacter(char.id) });
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
});

// Render character portrait (avatar) or custom outfit preview
app.post('/api/characters/:id/render-portrait', async (req, res) => {
  try {
    const char = getCharacter(req.params.id);
    if (!char) return res.status(404).json({ ok: false, error: 'Character not found' });
    const outfitMode = req.body?.outfit_mode || 'everyday';
    const sceneTags =
      req.body?.scene_tags ||
      'cinematic portrait, looking at viewer, natural charming expression, Tokyo city bokeh background, upper body';
    const setAsAvatar = req.body?.set_as_avatar !== false;
    const nsfw = Boolean(req.body?.nsfw);
    const wait = req.body?.wait !== false;

    const { jobId, promise } = enqueueNaiRender({
      characterId: char.id,
      appSource: 'studio',
      refId: char.id,
      title: `${char.name} · ${outfitMode === 'private' ? '私房' : outfitMode === 'glam' ? '礼服' : '日常'}立绘`,
      outfitMode,
      sceneTags,
      skipDirector: true,
      width: Number(req.body?.width) || 832,
      height: Number(req.body?.height) || 1216,
      nsfw,
      onComplete: result => {
        if (setAsAvatar) {
          db.prepare('UPDATE characters SET avatar_url = ?, updated_at = ? WHERE id = ?').run(
            result.fileUrl,
            Date.now(),
            char.id
          );
        }
      },
    });

    if (!wait) return res.json({ ok: true, job_id: jobId, queued: true });
    if (req.body?.async === true) {
      const aJob = startAsyncJob('render_portrait', { character_id: char.id, render_job_id: jobId }, async setProgress => {
        setProgress(`正在绘制 ${char.name} 的立绘画面…`);
        const result = await promise;
        return { job_id: jobId, ...result, character: getCharacter(char.id) };
      });
      return res.json({ ok: true, async: true, job_id: aJob.id, render_job_id: jobId });
    }
    const result = await promise;
    res.json({ ok: true, job_id: jobId, ...result, character: getCharacter(char.id) });
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
});

async function executeCharacterRoll(options = {}, setProgress = () => {}) {
  setProgress('正在准备角色生成…');
  const generated = await rollAndGenerateCharacter(options, { onProgress: setProgress });
  const shouldSave = options.save !== false;
  if (!shouldSave) {
    return { preview: generated.character, extras: generated };
  }

  const id = `char_roll_${uuidv4().slice(0, 8)}`;
  const saved = upsertCharacter({ ...generated.character, id });
  const now = Date.now();

  // Seed initial posts into enabled apps so the new character immediately lives across the phone!
  const initWorldMs = getWorldClock().world_ms;
  if (saved.apps_enabled?.x && generated.initial_x_post?.content) {
    const p = generated.initial_x_post;
    const xWorldMs = resolvePostWorldTimeMs(p.posted_at_iso, { nowWorldMs: initWorldMs, fallbackOffsetMin: 45 });
    db.prepare(
      `INSERT INTO x_posts (id, character_id, is_alt, author_name, handle, verified, content, topic, has_photo, scene_tags, outfit_mode, image_url, likes, reposts, views, liked_by_user, reposted_by_user, created_at, world_time_ms)
       VALUES (?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, 0, 0, ?, ?)`
    ).run(
      uuidv4(), saved.id, saved.x_display_name || saved.name, saved.x_handle || `@${id}`,
      saved.x_verified ? 1 : 0, p.content, p.topic || '东京日常',
      p.has_photo ? 1 : 0, p.scene_tags || '', p.outfit_mode || 'everyday',
      Math.floor(80 + Math.random() * 1400), Math.floor(8 + Math.random() * 150),
      Math.floor(2000 + Math.random() * 35000), now, xWorldMs
    );
  }
  if (saved.apps_enabled?.onlyfans && generated.initial_of_post?.caption) {
    const o = generated.initial_of_post;
    const ofWorldMs = resolvePostWorldTimeMs(o.posted_at_iso, { nowWorldMs: initWorldMs, fallbackOffsetMin: 90 });
    db.prepare(
      `INSERT INTO of_posts (id, character_id, caption, is_ppv, ppv_price_usd, unlocked, scene_tags, outfit_mode, image_url, likes, liked_by_user, tips_usd, created_at, world_time_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', ?, 0, 0, ?, ?)`
    ).run(
      uuidv4(), saved.id, o.caption, o.is_ppv ? 1 : 0, Number(o.ppv_price_usd) || 0,
      o.is_ppv ? 0 : 1, o.scene_tags || '', o.outfit_mode || 'private',
      Math.floor(150 + Math.random() * 900), now, ofWorldMs
    );
  }
  if (saved.apps_enabled?.phub && generated.initial_phub_video?.title) {
    const v = generated.initial_phub_video;
    const pvWorldMs = resolvePostWorldTimeMs(v.posted_at_iso, { nowWorldMs: initWorldMs, fallbackOffsetMin: 180 });
    db.prepare(
      `INSERT INTO phub_videos (id, character_id, channel_name, title, description, duration, views, rating_pct, category, tags, scene_tags, outfit_mode, thumbnail_url, bookmarked, created_at, world_time_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', 0, ?, ?)`
    ).run(
      uuidv4(), saved.id, saved.phub_channel || `${saved.name} Studio`, v.title, v.description || '',
      v.duration || '16:20', Math.floor(15000 + Math.random() * 180000), 95 + Math.floor(Math.random() * 4),
      v.category || 'Tokyo Solo', JSON.stringify(v.tags || ['Tokyo', '4K']),
      v.scene_tags || '', v.outfit_mode || 'glam', now, pvWorldMs
    );
  }

  // Automatically render portrait with NovelAI V5 Medium if auto_render !== false
  let renderResult = null;
  if (options.auto_render !== false) {
    setProgress(`档案已建好（${saved.name}），正在绘制初始立绘…`);
    const { promise } = enqueueNaiRender({
      characterId: saved.id,
      appSource: 'studio',
      refId: saved.id,
      title: `${saved.name} · 初始立绘`,
      outfitMode: 'everyday',
      skipDirector: true,
      sceneTags: 'looking at viewer, charming natural expression, cinematic Tokyo street sunset bokeh, upper body',
      onComplete: r => {
        db.prepare('UPDATE characters SET avatar_url = ?, updated_at = ? WHERE id = ?').run(r.fileUrl, Date.now(), saved.id);
      },
    });
    if (options.wait_render !== false) {
      try {
        renderResult = await promise;
      } catch (e) {
        console.warn('[roll] portrait render failed:', e.message);
      }
    }
  }

  return { character: getCharacter(saved.id), rendered: renderResult };
}

// Roll + AI Deep Character Generation!
app.post('/api/characters/roll', async (req, res) => {
  try {
    const options = req.body || {};
    if (options.async === true) {
      const job = startAsyncJob('roll', { target_app: options.target_app || '' }, setProgress =>
        executeCharacterRoll(options, setProgress)
      );
      return res.json({ ok: true, async: true, job_id: job.id, job });
    }
    const out = await executeCharacterRoll(options);
    res.json({ ok: true, ...out });
  } catch (err) {
    console.error('[POST /api/characters/roll] failed:', err?.message || err);
    res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
});

function serializeMatchedPureBeaconForChar(charId) {
  const row = db
    .prepare('SELECT * FROM pure_beacons WHERE character_id = ? AND COALESCE(burned, 0) = 0 ORDER BY matched DESC, created_at DESC LIMIT 1')
    .get(charId);
  if (!row) return null;
  const wc = getWorldClock();
  let kinks = [];
  try {
    kinks = JSON.parse(row.kink_tags || '[]');
  } catch {}
  return {
    id: row.id,
    character_id: row.character_id,
    alias: row.alias,
    ward: row.ward,
    available_window: row.available_window,
    expires_label: formatPureBurnRemainingLabel((Number(row.expires_world_ms) || 0) - wc.world_ms),
    craving_text: row.craving_text,
    kink_tags: kinks,
    venue_pref: row.venue_pref,
    hard_limits: row.hard_limits || '',
    image_url: row.image_url || '',
    matched: Boolean(row.matched),
  };
}

// ═══ APP 1: LINE & MULTI-PLATFORM ISOLATED DMs (WITH REAL PHOTO UPLOAD + VISION AI) ═══
app.get('/api/line/chats', (req, res) => {
  const ch = normalizeChatChannel(req.query.channel || 'line');
  if (ch === 'pure') {
    sweepExpiredPureBeacons();
  }
  const activeChars = listActiveCharacters();
  const items = [];

  if (ch === 'line') {
    for (const c of activeChars.filter(x => x.line_unlocked)) {
      const last = db
        .prepare("SELECT * FROM line_messages WHERE character_id = ? AND COALESCE(channel, 'line') = 'line' ORDER BY created_at DESC LIMIT 1")
        .get(c.id);
      const unread = db
        .prepare("SELECT COUNT(*) as c FROM line_messages WHERE character_id = ? AND COALESCE(channel, 'line') = 'line' AND sender = 'ai' AND is_read = 0")
        .get(c.id).c;
      items.push({
        channel: 'line',
        character: withExpandState(c),
        last_message: last || null,
        unread_count: unread,
        pure_beacon: null,
      });
    }
  } else if (ch === 'x' && req.query.include_alt !== '0') {
    for (const c of activeChars) {
      for (const subCh of ['x', 'x_alt']) {
        const last = db
          .prepare("SELECT * FROM line_messages WHERE character_id = ? AND COALESCE(channel, 'line') = ? ORDER BY created_at DESC LIMIT 1")
          .get(c.id, subCh);
        if (!last) continue;
        const unread = db
          .prepare("SELECT COUNT(*) as c FROM line_messages WHERE character_id = ? AND COALESCE(channel, 'line') = ? AND sender = 'ai' AND is_read = 0")
          .get(c.id, subCh).c;
        items.push({
          channel: subCh,
          character: withExpandState(c),
          last_message: last,
          unread_count: unread,
          pure_beacon: null,
        });
      }
    }
  } else {
    const matchedPureCharIds =
      ch === 'pure'
        ? new Set(
            db
              .prepare('SELECT character_id FROM pure_beacons WHERE matched = 1 AND COALESCE(burned, 0) = 0')
              .all()
              .map(r => r.character_id)
          )
        : null;
    for (const c of activeChars) {
      const last = db
        .prepare("SELECT * FROM line_messages WHERE character_id = ? AND COALESCE(channel, 'line') = ? ORDER BY created_at DESC LIMIT 1")
        .get(c.id, ch);
      const implicitlyInInbox =
        (ch === 'dating' && c.dating_status === 'matched') ||
        (ch === 'velvet' && Boolean(c.velvet_booked)) ||
        (ch === 'pure' && matchedPureCharIds?.has(c.id));
      if (!last && !implicitlyInInbox) continue;
      const unread = db
        .prepare("SELECT COUNT(*) as c FROM line_messages WHERE character_id = ? AND COALESCE(channel, 'line') = ? AND sender = 'ai' AND is_read = 0")
        .get(c.id, ch).c;
      items.push({
        channel: ch,
        character: withExpandState(c),
        last_message: last || null,
        unread_count: unread,
        pure_beacon: ch === 'pure' ? serializeMatchedPureBeaconForChar(c.id) : null,
      });
    }
  }

  items.sort((a, b) => (b.last_message?.created_at || b.character.updated_at) - (a.last_message?.created_at || a.character.updated_at));
  res.json({ ok: true, channel: ch, chats: items });
});

app.get('/api/line/:charId/messages', (req, res) => {
  const ch = normalizeChatChannel(req.query.channel || 'line');
  if (ch === 'pure') {
    sweepExpiredPureBeacons();
  }
  const char = getCharacter(req.params.charId);
  if (!char) return res.status(404).json({ ok: false, error: 'Character not found' });
  db.prepare("UPDATE line_messages SET is_read = 1 WHERE character_id = ? AND COALESCE(channel, 'line') = ? AND sender = 'ai'").run(char.id, ch);
  const messages = db
    .prepare("SELECT * FROM line_messages WHERE character_id = ? AND COALESCE(channel, 'line') = ? ORDER BY created_at DESC LIMIT 200")
    .all(char.id, ch)
    .reverse();
  res.json({
    ok: true,
    channel: ch,
    character: withExpandState(char),
    pure_beacon: ch === 'pure' ? serializeMatchedPureBeaconForChar(char.id) : null,
    messages,
  });
});

// Resolve an X post, OnlyFans post, or PornHub video shared by the user into LINE chat
function resolveSharedItemForLine(sharedReq, recipientChar) {
  if (!sharedReq || typeof sharedReq !== 'object') return null;
  const rawType = String(sharedReq.item_type || sharedReq.platform || '').trim().toLowerCase();
  const itemId = String(sharedReq.item_id || '').trim();
  if (!rawType || !itemId) return null;

  const mediaUrlToDataUrl = relUrl => {
    const clean = String(relUrl || '').trim();
    if (!clean.startsWith('/media/')) return null;
    const fname = path.basename(clean.split('?')[0]);
    const fpath = path.join(MEDIA_DIR, fname);
    return fs.existsSync(fpath) ? imageFileToDataUrl(fpath) : null;
  };

  if (rawType === 'x' || rawType === 'x_alt') {
    const post = db.prepare('SELECT * FROM x_posts WHERE id = ?').get(itemId);
    if (!post) return null;
    const author = post.character_id ? getCharacter(post.character_id) : null;
    const isAlt = Boolean(post.is_alt);
    const plat = isAlt ? 'x_alt' : 'x';
    const platLabel = isAlt ? 'X 私密小号' : 'X (Twitter)';
    const authorName = post.author_name || author?.name || '东京用户';
    const isSelf = Boolean(author && author.id === recipientChar.id);
    const card = {
      card_kind: 'shared_post',
      platform: plat,
      item_id: post.id,
      char_id: author?.id || post.character_id || '',
      char_name: author?.name || authorName,
      avatar_url: author?.avatar_url || '',
      preview_url: post.image_url || '',
      handle: post.handle || '',
      title: `${authorName} 的 ${isAlt ? 'X 小号推文' : 'X 推文'}`,
      subtitle: String(post.content || '').slice(0, 120),
      note: '',
      newly_joined: false,
    };
    const whoDesc = isSelf
      ? `你自己（${authorName} ${post.handle || ''}）在 ${platLabel} 上发布的这条推文`
      : `另一位用户「${authorName}（${post.handle || ''}）」在 ${platLabel} 上发布的这条推文`;
    const contextPrompt = [
      `【LINE 转发卡片：对方刚刚把 ${whoDesc} 转发到了你们的 LINE 私聊窗口里！】`,
      `- 推文正文：「${post.content || ''}」`,
      post.topic ? `- 话题标签：#${post.topic}` : '',
      post.scene_tags ? `- 配图画面细节：${post.scene_tags}` : '',
      isSelf
        ? '（请以你本人的真实性格与当下关系自然回应——比如被翻出动态/小号时的羞赧、得意、调侃或顺势聊下去）'
        : '（请以你的真实性格与和对方的关系自然回应——比如好奇点评、调侃品味、吃醋或顺着话题聊）',
    ]
      .filter(Boolean)
      .join('\n');
    return {
      card,
      contextPrompt,
      imageDataUrl: post.image_url ? mediaUrlToDataUrl(post.image_url) : null,
      sourceSummary: `转发了${isSelf ? '她自己的' : authorName + '的'} ${platLabel} 推文`,
    };
  }

  if (rawType === 'onlyfans' || rawType === 'of') {
    const post = db.prepare('SELECT * FROM of_posts WHERE id = ?').get(itemId);
    if (!post) return null;
    const author = post.character_id ? getCharacter(post.character_id) : null;
    const authorName = author?.name || '创作者';
    const handle = author?.of_handle || '@onlyfans';
    const isSelf = Boolean(author && author.id === recipientChar.id);
    const canShowImg = Boolean(post.unlocked || !post.is_ppv);
    const previewUrl = canShowImg ? (post.image_url || '') : '';
    const card = {
      card_kind: 'shared_post',
      platform: 'onlyfans',
      item_id: post.id,
      char_id: author?.id || post.character_id || '',
      char_name: authorName,
      avatar_url: author?.avatar_url || '',
      preview_url: previewUrl,
      handle: post.is_ppv ? `${handle} · $${post.ppv_price_usd} PPV` : handle,
      title: `${authorName} 的 OnlyFans 私密动态`,
      subtitle: String(post.caption || '').slice(0, 120),
      note: '',
      newly_joined: false,
    };
    const whoDesc = isSelf
      ? `你自己（${authorName} ${handle}）在 OnlyFans 上发布的这条 18+ 私密会员动态`
      : `另一位创作者「${authorName}（${handle}）」在 OnlyFans 上发布的这条 18+ 私密动态`;
    const contextPrompt = [
      `【LINE 转发卡片：对方刚刚把 ${whoDesc} 转发到了你们的 LINE 私聊窗口里！】`,
      `- 动态配文：「${post.caption || ''}」`,
      post.is_ppv ? `- PPV 状态：$${post.ppv_price_usd} 付费私密图包（对方${post.unlocked ? '已解锁看过原图' : '尚未解锁原图'}）` : '',
      post.scene_tags ? `- 写真画面内容：${post.scene_tags}` : '',
      isSelf
        ? '（这是你自己的 OnlyFans 私密福利被对方转到私聊当面提起！请贴合你的性格、尺度与双方关系真实反应）'
        : '（对方居然把别的女生的 OnlyFans 私密动态转给你看！请按你的性格、占有欲/开放度与双方关系真实反应）',
    ]
      .filter(Boolean)
      .join('\n');
    return {
      card,
      contextPrompt,
      imageDataUrl: previewUrl ? mediaUrlToDataUrl(previewUrl) : null,
      sourceSummary: `转发了${isSelf ? '她自己的' : authorName + '的'} OnlyFans 动态`,
    };
  }

  if (rawType === 'phub' || rawType === 'pornhub') {
    const video = db.prepare('SELECT * FROM phub_videos WHERE id = ?').get(itemId);
    if (!video) return null;
    const author = video.character_id ? getCharacter(video.character_id) : null;
    const authorName = author?.name || video.channel_name || '创作者';
    let coIds = [];
    try {
      coIds = JSON.parse(video.co_character_ids || '[]');
    } catch {}
    const isSelf = Boolean(author && author.id === recipientChar.id);
    const isCoStar = !isSelf && coIds.includes(recipientChar.id);
    let tagsList = [];
    try {
      tagsList = JSON.parse(video.tags || '[]');
    } catch {}
    const card = {
      card_kind: 'shared_post',
      platform: 'phub',
      item_id: video.id,
      char_id: author?.id || video.character_id || '',
      char_name: authorName,
      avatar_url: author?.avatar_url || '',
      preview_url: video.thumbnail_url || '',
      handle: `${video.channel_name || authorName} · ${video.duration || '4K'}`,
      title: video.title || `${authorName} 的视频`,
      subtitle: String(video.description || '').slice(0, 120),
      note: '',
      newly_joined: false,
    };
    const whoDesc = isSelf
      ? `你自己频道（${video.channel_name}）上传的这支 PornHub 18+ 成人视频`
      : isCoStar
        ? `你作为联动女伴与「${authorName}」合拍的这支 PornHub 18+ 视频`
        : `另一位创作者「${authorName}（频道：${video.channel_name}）」上传的这支 PornHub 18+ 成人视频`;
    const contextPrompt = [
      `【LINE 转发卡片：对方刚刚把 ${whoDesc} 转发到了你们的 LINE 私聊窗口里！】`,
      `- 视频标题：《${video.title}》（时长 ${video.duration} · 分类 ${video.category}）`,
      video.description ? `- 视频简介：${video.description}` : '',
      tagsList.length ? `- 视频标签：${tagsList.join(' / ')}` : '',
      video.scene_tags ? `- 封面与画面内容：${video.scene_tags}` : '',
      isSelf || isCoStar
        ? '（你自己出镜的 PornHub 视频被对方直接转发到私聊里！请完全贴合你的真实人设、私下反差与双方关系做出鲜活反应）'
        : '（对方把别的女生的 PornHub 视频转发给你看！请按你的性格、吃醋/调侃/好奇程度与双方关系真实反应）',
    ]
      .filter(Boolean)
      .join('\n');
    return {
      card,
      contextPrompt,
      imageDataUrl: video.thumbnail_url ? mediaUrlToDataUrl(video.thumbnail_url) : null,
      sourceSummary: `转发了${isSelf ? '她自己的' : authorName + '的'} PornHub 视频《${String(video.title || '').slice(0, 24)}》`,
    };
  }

  if (rawType === 'pure') {
    const beacon = db.prepare('SELECT * FROM pure_beacons WHERE id = ?').get(itemId);
    if (!beacon) return null;
    const author = beacon.character_id ? getCharacter(beacon.character_id) : null;
    const isSelf = Boolean(author && author.id === recipientChar.id);
    const card = {
      card_kind: 'shared_post',
      platform: 'pure',
      item_id: beacon.id,
      char_id: author?.id || beacon.character_id || '',
      char_name: beacon.alias || author?.name || '匿名夜猫',
      avatar_url: author?.avatar_url || '',
      preview_url: beacon.image_url || '',
      handle: `${beacon.ward || '东京'} · ${beacon.available_window || '今夜有空'}`,
      title: `Pure 闪约帖 · ${beacon.alias || '匿名夜猫'}`,
      subtitle: String(beacon.craving_text || '').slice(0, 120),
      note: '',
      newly_joined: false,
    };
    return {
      card,
      contextPrompt: `[对方转发了 18+ 匿名闪约软件 Pure 上的闪约帖（昵称：${beacon.alias}）]`,
      imageDataUrl: beacon.image_url ? mediaUrlToDataUrl(beacon.image_url) : null,
      sourceSummary: `转发了 Pure 闪约帖`,
    };
  }

  return null;
}

// Zero-LLM instant share: drops an X post / OnlyFans post / PornHub video card into chat and waits for the user to speak first!
app.post('/api/line/:charId/share', (req, res) => {
  try {
    const ch = normalizeChatChannel(req.query.channel || req.body?.channel || 'line');
    const char = getCharacter(req.params.charId);
    if (!char) return res.status(404).json({ ok: false, error: 'Character not found' });
    if (ch === 'line' && !char.line_unlocked) {
      db.prepare('UPDATE characters SET line_unlocked = 1, updated_at = ? WHERE id = ?').run(Date.now(), char.id);
    }
    if (char.source === 'ambient') {
      void ensureCharacterExpanded(char.id).catch(() => {});
    }
    const resolved = resolveSharedItemForLine(req.body || {}, char);
    if (!resolved) {
      return res.status(404).json({ ok: false, error: '未找到要转发的原帖或视频' });
    }
    const uid = uuidv4();
    const now = Date.now();
    const worldNowMs = getWorldClock().world_ms;
    db.prepare(
      `INSERT INTO line_messages (id, character_id, channel, sender, content, image_url, image_caption, image_scene_tags, outfit_mode, platform_card, is_read, created_at, world_time_ms)
       VALUES (?, ?, ?, 'user', '', '', '', '', 'everyday', ?, 0, ?, ?)`
    ).run(uid, char.id, ch, JSON.stringify(resolved.card), now, worldNowMs);
    db.prepare('UPDATE characters SET updated_at = ? WHERE id = ?').run(now, char.id);
    const savedMsg = db.prepare('SELECT * FROM line_messages WHERE id = ?').get(uid);
    res.json({
      ok: true,
      channel: ch,
      user_message: savedMsg,
      character: withExpandState(getCharacter(char.id)),
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
});

// Send text, uploaded image, OR shared platform item (X / OnlyFans / PornHub) -> Vision AI reply!
const activeLineReplyState = new Map(); // `${charId}:${ch}` -> { epoch, controller }
const recentClientLineMsgIds = new Map(); // `${charId}:${ch}:${client_msg_id}` -> { id, ts }
const deletedClientLineMsgIds = new Map(); // client_msg_id -> ts (prevents carried unacked bubbles from double-sending on mid-reply regenerate)

app.post('/api/line/:charId/send', upload.single('image'), async (req, res) => {
  try {
    const ch = normalizeChatChannel(req.query.channel || req.body?.channel || 'line');
    let char = getCharacter(req.params.charId);
    if (!char) return res.status(404).json({ ok: false, error: 'Character not found' });
    if (ch === 'line' && !char.line_unlocked) {
      db.prepare('UPDATE characters SET line_unlocked = 1, updated_at = ? WHERE id = ?').run(Date.now(), char.id);
    }
    if (char.source === 'ambient') {
      void ensureCharacterExpanded(char.id).catch(() => {});
    }

    const saveBase64Image = rawB64Str => {
      const rawB64 = String(rawB64Str || '');
      if (!rawB64) return { url: '', dataUrl: null };
      const match = rawB64.match(/^data:(image\/[a-z0-9+.-]+);base64,(.+)$/i);
      const mime = match ? match[1] : 'image/jpeg';
      const b64 = match ? match[2] : rawB64;
      const ext = mime.includes('png') ? '.png' : mime.includes('webp') ? '.webp' : '.jpg';
      const filename = `upload_${Date.now()}_${uuidv4().slice(0, 8)}${ext}`;
      const filePath = path.join(MEDIA_DIR, filename);
      fs.writeFileSync(filePath, Buffer.from(b64, 'base64'));
      const url = `/media/${filename}`;
      try {
        db.prepare(
          `INSERT INTO media_items (id, character_id, app_source, ref_id, title, prompt, model, seed, file_url, width, height, created_at)
           VALUES (?, ?, 'line_upload', ?, ?, '', 'user_upload', 0, ?, 0, 0, ?)`
        ).run(uuidv4(), char.id, char.id, `你发给${char.name}的照片`, url, Date.now());
      } catch {}
      return { url, dataUrl: `data:${mime};base64,${b64}` };
    };

    const sharedResolved = req.body?.shared_item ? resolveSharedItemForLine(req.body.shared_item, char) : null;
    const incomingBatch = [];
    if (sharedResolved) {
      const commentTxt = String(req.body?.shared_item?.comment ?? req.body?.content ?? '').trim();
      incomingBatch.push({
        text: commentTxt,
        llmText: commentTxt
          ? `${sharedResolved.contextPrompt}\n\n对方转发时附言：「${commentTxt}」`
          : sharedResolved.contextPrompt,
        imageUrl: '',
        imageDataUrl: sharedResolved.imageDataUrl,
        platformCardJson: JSON.stringify(sharedResolved.card),
      });
    } else if (Array.isArray(req.body?.messages) && req.body.messages.length > 0) {
      const nowPrune = Date.now();
      for (const [dk, dts] of deletedClientLineMsgIds.entries()) {
        if (nowPrune - dts > 600_000) deletedClientLineMsgIds.delete(dk);
      }
      for (const item of req.body.messages.slice(0, 12)) {
        const txt = String(item?.content || '').trim();
        const cid = String(item?.client_msg_id || '').trim();
        if (cid && deletedClientLineMsgIds.has(cid)) continue;
        const img = item?.image_base64 ? saveBase64Image(item.image_base64) : { url: '', dataUrl: null };
        if (txt || img.url) {
          incomingBatch.push({ clientMsgId: cid, text: txt, llmText: txt, imageUrl: img.url, imageDataUrl: img.dataUrl, platformCardJson: '' });
        }
      }
      if (incomingBatch.length === 0) {
        return res.json({
          ok: true,
          interrupted: true,
          channel: ch,
          user_message: null,
          user_messages: [],
          ai_messages: [],
          character: char,
        });
      }
    } else {
      const txt = String(req.body?.content || '').trim();
      let imgUrl = '';
      let imgDataUrl = null;
      if (req.file) {
        imgUrl = `/media/${req.file.filename}`;
        imgDataUrl = imageFileToDataUrl(req.file.path);
        db.prepare(
          `INSERT INTO media_items (id, character_id, app_source, ref_id, title, prompt, model, seed, file_url, width, height, created_at)
           VALUES (?, ?, 'line_upload', ?, ?, '', 'user_upload', 0, ?, 0, 0, ?)`
        ).run(uuidv4(), char.id, char.id, `你发给${char.name}的照片`, imgUrl, Date.now());
      } else if (req.body?.image_base64) {
        const saved = saveBase64Image(req.body.image_base64);
        imgUrl = saved.url;
        imgDataUrl = saved.dataUrl;
      }
      if (txt || imgUrl) {
        incomingBatch.push({ text: txt, llmText: txt, imageUrl: imgUrl, imageDataUrl: imgDataUrl, platformCardJson: '' });
      }
    }

    if (incomingBatch.length === 0) {
      return res.status(400).json({ ok: false, error: 'Empty message' });
    }

    // Interrupt any in-flight reply for this (character, channel) immediately
    const replyKey = `${char.id}:${ch}`;
    const prevReply = activeLineReplyState.get(replyKey);
    const myEpoch = (prevReply?.epoch || 0) + 1;
    if (prevReply?.controller) {
      try { prevReply.controller.abort(); } catch {}
    }
    const replyController = new AbortController();
    activeLineReplyState.set(replyKey, { epoch: myEpoch, controller: replyController });

    const now = Date.now();
    // Prune stale client_msg_id dedup entries (>10 min)
    for (const [k, v] of recentClientLineMsgIds.entries()) {
      if (now - v.ts > 600_000) recentClientLineMsgIds.delete(k);
    }
    const worldNowMs = getWorldClock().world_ms;
    const rawCharRow = db.prepare('SELECT mood, character_state FROM characters WHERE id = ?').get(char.id);
    const preStateSnapshot = rawCharRow
      ? JSON.stringify({
          mood: rawCharRow.mood,
          character_state: rawCharRow.character_state || '{}',
        })
      : '';
    const savedUserIds = [];
    const savedUserMsgs = [];
    for (let i = 0; i < incomingBatch.length; i++) {
      const entry = incomingBatch[i];
      const dedupKey = entry.clientMsgId ? `${replyKey}:${entry.clientMsgId}` : '';
      const existingRec = dedupKey ? recentClientLineMsgIds.get(dedupKey) : null;
      const existingRow = existingRec ? db.prepare('SELECT * FROM line_messages WHERE id = ?').get(existingRec.id) : null;
      if (existingRow) {
        savedUserIds.push(existingRow.id);
        savedUserMsgs.push(existingRow);
        continue;
      }
      const uid = uuidv4();
      db.prepare(
        `INSERT INTO line_messages (id, character_id, channel, sender, content, image_url, image_caption, image_scene_tags, outfit_mode, platform_card, is_read, created_at, world_time_ms, pre_state_json)
         VALUES (?, ?, ?, 'user', ?, ?, '', '', 'everyday', ?, 0, ?, ?, ?)`
      ).run(uid, char.id, ch, entry.text, entry.imageUrl, entry.platformCardJson || '', now + i, worldNowMs, preStateSnapshot);
      if (dedupKey) recentClientLineMsgIds.set(dedupKey, { id: uid, ts: now });
      savedUserIds.push(uid);
      savedUserMsgs.push(db.prepare('SELECT * FROM line_messages WHERE id = ?').get(uid));
    }
    const userMsgId = savedUserIds[0];
    const userImageDataUrls = incomingBatch.map(x => x.imageDataUrl).filter(Boolean);

    // Collect full trailing user burst (so interrupted message A + new message B are answered together)
    const allRecentChrono = db
      .prepare("SELECT * FROM line_messages WHERE character_id = ? AND COALESCE(channel, 'line') = ? ORDER BY created_at DESC LIMIT 95")
      .all(char.id, ch)
      .reverse();
    let burstStart = allRecentChrono.length;
    while (burstStart > 0 && allRecentChrono[burstStart - 1].sender === 'user') {
      burstStart--;
    }
    const trailingUserBurst = allRecentChrono.slice(burstStart);
    const history = allRecentChrono.slice(Math.max(0, burstStart - 80), burstStart);
    const llmTextById = new Map();
    for (let i = 0; i < incomingBatch.length; i++) {
      if (savedUserIds[i] && incomingBatch[i].llmText) {
        llmTextById.set(savedUserIds[i], incomingBatch[i].llmText);
      }
    }
    const userText = (
      trailingUserBurst.length > 0
        ? trailingUserBurst.map(m => llmTextById.get(m.id) || String(m.content || '').trim()).filter(Boolean)
        : incomingBatch.map(x => x.llmText || x.text).filter(Boolean)
    ).join('\n');

    activeLineRequests++;
    let aiRes;
    try {
      aiRes = await generateLineReply(char, history, userText, userImageDataUrls, { channel: ch, signal: replyController.signal });
    } catch (genErr) {
      if (replyController.signal.aborted || genErr?.aborted || activeLineReplyState.get(replyKey)?.epoch !== myEpoch) {
        return res.json({
          ok: true,
          interrupted: true,
          channel: ch,
          user_message: savedUserMsgs[0] || null,
          user_messages: savedUserMsgs,
          ai_messages: [],
          character: getCharacter(char.id) || char,
        });
      }
      throw genErr;
    } finally {
      activeLineRequests = Math.max(0, activeLineRequests - 1);
    }

    // Discard stale reply if a newer user message arrived while generating
    if (activeLineReplyState.get(replyKey)?.epoch !== myEpoch) {
      return res.json({
        ok: true,
        interrupted: true,
        channel: ch,
        user_message: savedUserMsgs[0] || null,
        user_messages: savedUserMsgs,
        ai_messages: [],
        character: getCharacter(char.id) || char,
      });
    }

    db.prepare('UPDATE characters SET mood = ?, updated_at = ? WHERE id = ?').run(
      aiRes.mood, Date.now(), char.id
    );
    if (aiRes.state_delta) {
      try {
        patchCharacterState(char.id, aiRes.state_delta);
      } catch (e) {
        console.warn('[memory] patchCharacterState failed:', e.message);
      }
    }

    const aiWorldMs = getWorldClock().world_ms;
    const insertedAi = [];
    let t = Date.now();
    for (const bubble of aiRes.messages) {
      const mid = uuidv4();
      db.prepare(
        `INSERT INTO line_messages (id, character_id, channel, sender, content, image_url, image_caption, image_scene_tags, outfit_mode, is_read, created_at, world_time_ms)
         VALUES (?, ?, ?, 'ai', ?, '', '', '', 'everyday', 1, ?, ?)`
      ).run(mid, char.id, ch, bubble, t++, aiWorldMs);
      insertedAi.push(db.prepare('SELECT * FROM line_messages WHERE id = ?').get(mid));
    }

    // Handle cross-platform join + universal N-to-N contact card sharing!
    let freshChar = getCharacter(char.id) || char;
    const makeSafeSlug = c => {
      const base = String(c.english_name || c.id || 'tokyo')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 18);
      return base || `tokyo_${Math.floor(1000 + Math.random() * 8999)}`;
    };
    const buildPlatformCardPayload = (c, platform, note, newlyJoined) => {
      const meta = {
        line: {
          title: `${c.name} · 私人 LINE`,
          handle: '私人 LINE 好友名片',
          subtitle: `${c.tokyo_ward || '东京'} · 点击直达私人 LINE 聊天`,
        },
        x: {
          title: c.x_display_name || `${c.name} · X`,
          handle: c.x_handle || `@${makeSafeSlug(c)}`,
          subtitle: c.x_bio || `${c.tokyo_ward || '东京'} · X 主页`,
        },
        x_alt: {
          title: c.x_alt_display_name || `${c.name} · 私密小号`,
          handle: c.x_alt_handle || `@${makeSafeSlug(c)}_priv`,
          subtitle: c.x_alt_bio || '已解锁的 X 隐秘小号',
        },
        onlyfans: {
          title: `${c.name} · OnlyFans`,
          handle: c.of_handle || `@${makeSafeSlug(c)}`,
          subtitle: c.of_bio || `$${c.of_price_usd || 14.99}/月 · 专属私密订阅`,
        },
        phub: {
          title: c.phub_channel || `${c.name} Official`,
          handle: `${c.phub_channel || c.name} · PornHub 频道`,
          subtitle: '已认证 4K 创作者频道',
        },
        velvet: {
          title: `${c.name} · Velvet`,
          handle: `¥${Number(c.velvet_rate_jpy || 25000).toLocaleString()}〜`,
          subtitle: `${c.tokyo_ward || '东京'} · ${c.velvet_tier || '私密约见主页'}`,
        },
        dating: {
          title: `${c.name} · Tinder`,
          handle: `${c.age}岁 · ${c.tokyo_ward || '东京'}`,
          subtitle: c.dating_bio || c.public_persona || 'Tinder 个人主页',
        },
        pure: {
          title: `${c.name} · Pure 闪约`,
          handle: `${c.age}岁 · ${c.tokyo_ward || '涩谷'} · 今夜闪约`,
          subtitle: '18+ 匿名同城即时闪约号',
        },
      }[platform];
      if (!meta) return null;
      return {
        platform,
        char_id: c.id,
        char_name: c.name,
        avatar_url: c.avatar_url || '',
        handle: meta.handle,
        title: meta.title,
        subtitle: String(meta.subtitle || '').slice(0, 80),
        note: String(note || '').slice(0, 80),
        newly_joined: Boolean(newlyJoined),
      };
    };

    let joinedPlatform = null;
    if (aiRes.platform_join && aiRes.platform_join.platform) {
      const p = aiRes.platform_join.platform;
      const curApps = freshChar.apps_enabled || {};
      if (!curApps[p]) {
        const slug = makeSafeSlug(freshChar);
        const rawHandle = String(aiRes.platform_join.handle_or_channel || '').trim();
        const normAt = rawHandle ? (rawHandle.startsWith('@') ? rawHandle : `@${rawHandle.replace(/\s+/g, '_')}`) : `@${slug}`;
        const bio = String(aiRes.platform_join.bio || '').trim();
        const priceOrRate = Number(aiRes.platform_join.price_or_rate) || 0;
        const patch = {
          id: freshChar.id,
          apps_enabled: { ...curApps, line: true, [p]: true },
        };
        let labelZh = p;
        let handleSummary = rawHandle || normAt;
        if (p === 'x') {
          labelZh = 'X (Twitter)';
          patch.x_handle = normAt;
          patch.x_display_name = freshChar.x_display_name || freshChar.name;
          patch.x_bio = bio || freshChar.public_persona?.slice(0, 60) || `${freshChar.tokyo_ward} · Tokyo`;
          patch.x_followers = estimateNaturalXFollowers({ ...freshChar, ...patch }, { newlyRegistered: true });
          handleSummary = patch.x_handle;
        } else if (p === 'onlyfans') {
          labelZh = 'OnlyFans';
          patch.of_handle = normAt;
          patch.of_bio = bio || '刚开通的专属私密空间，只给特别的人看。';
          patch.of_price_usd = priceOrRate >= 4.99 && priceOrRate <= 99.99 ? Number(priceOrRate.toFixed(2)) : 14.99;
          handleSummary = patch.of_handle;
        } else if (p === 'phub') {
          labelZh = 'PornHub 频道';
          patch.phub_channel = rawHandle || `${freshChar.english_name || freshChar.name} Tokyo`;
          patch.phub_subscribers = estimateNaturalPhubSubscribers({ ...freshChar, ...patch }, { newlyRegistered: true });
          handleSummary = patch.phub_channel;
        } else if (p === 'dating') {
          labelZh = 'Tinder';
          patch.dating_bio = bio || freshChar.public_persona?.slice(0, 70) || `${freshChar.tokyo_ward} · ${freshChar.occupation}`;
          patch.dating_status = 'unseen';
          handleSummary = 'Tinder 个人主页';
        } else if (p === 'velvet') {
          labelZh = 'Velvet';
          patch.velvet_available = true;
          patch.velvet_rate_jpy = priceOrRate >= 3000 && priceOrRate <= 1000000 ? Math.round(priceOrRate) : 25000;
          patch.velvet_tier = freshChar.velvet_tier || '';
          handleSummary = `¥${patch.velvet_rate_jpy.toLocaleString()}〜`;
        } else if (p === 'pure') {
          labelZh = 'Pure 今夜闪约';
          handleSummary = 'Pure 匿名闪约号';
        }
        freshChar = upsertCharacter(patch);
        const granted = grantPlatformContact(freshChar.id, p, { fromChannel: ch, note: bio, worldTimeMs: aiWorldMs });
        if (granted?.character) freshChar = granted.character;
        joinedPlatform = p;
        try {
          recordCharacterMemory({
            characterId: freshChar.id,
            source: ch,
            kind: 'event',
            importance: 4,
            summary: `我在${CHAT_CHANNEL_LABELS[ch] || ch}和${getUserMemoryLabel()}聊到后开通了 ${labelZh}（${handleSummary}），把新名片发给了他`,
            worldTimeMs: aiWorldMs,
          });
        } catch (e) {
          console.warn('[line platform_join] memory failed:', e.message);
        }
        const cardPayload = buildPlatformCardPayload(freshChar, p, bio || '刚按你的提议开通好啦，点进去看看？', true);
        if (cardPayload) {
          const cardMsgId = uuidv4();
          db.prepare(
            `INSERT INTO line_messages (id, character_id, channel, sender, content, image_url, image_caption, image_scene_tags, outfit_mode, platform_card, is_read, created_at, world_time_ms)
             VALUES (?, ?, ?, 'ai', '', '', '', '', 'everyday', ?, 1, ?, ?)`
          ).run(cardMsgId, freshChar.id, ch, JSON.stringify(cardPayload), t++, aiWorldMs);
          insertedAi.push(db.prepare('SELECT * FROM line_messages WHERE id = ?').get(cardMsgId));
        }
      }
    }

    // Cross-platform live publishing requested/decided in LINE (X / X小号 / OnlyFans / PornHub)!
    let postedPlatform = null;
    if (aiRes.platform_post && aiRes.platform_post.platform) {
      const pp = aiRes.platform_post;
      const plat = pp.platform;
      const curApps = freshChar.apps_enabled || {};
      const canPost = (plat === 'x_alt' && Boolean(curApps.x)) || (plat !== 'x_alt' && Boolean(curApps[plat]));
      if (canPost) {
        const postNow = Date.now();
        // Resolve exact existing LINE photo if model requested reuse_photo_ref (0ms pixel-identical reuse!)
        let reusedImgUrl = '';
        let reusedSceneTags = '';
        let reusedOutfitMode = '';
        let reusedShotJson = '';
        if (pp.reuse_photo_ref) {
          let srcRow = null;
          if (pp.reuse_photo_ref.toLowerCase() !== 'latest') {
            srcRow = db
              .prepare(
                `SELECT image_url, image_scene_tags, outfit_mode, v5_shot_json FROM line_messages
                 WHERE id = ? AND character_id = ? LIMIT 1`
              )
              .get(pp.reuse_photo_ref, freshChar.id);
          }
          if (!srcRow || (!srcRow.image_url && !srcRow.image_scene_tags)) {
            srcRow =
              db
                .prepare(
                  `SELECT image_url, image_scene_tags, outfit_mode, v5_shot_json FROM line_messages
                   WHERE character_id = ? AND image_url != '' ORDER BY created_at DESC LIMIT 1`
                )
                .get(freshChar.id) ||
              db
                .prepare(
                  `SELECT image_url, image_scene_tags, outfit_mode, v5_shot_json FROM line_messages
                   WHERE character_id = ? AND image_scene_tags != '' ORDER BY created_at DESC LIMIT 1`
                )
                .get(freshChar.id);
          }
          if (srcRow) {
            reusedImgUrl = String(srcRow.image_url || '').trim();
            reusedSceneTags = String(srcRow.image_scene_tags || '').trim();
            reusedOutfitMode = String(srcRow.outfit_mode || '').trim();
            reusedShotJson = String(srcRow.v5_shot_json || '').trim();
          }
        }

        const effectiveScene = pp.scene_tags || reusedSceneTags;
        const effectiveOutfitMode = pp.scene_tags ? (pp.outfit_mode || 'custom') : (reusedOutfitMode || pp.outfit_mode || 'custom');
        const shotJson = Array.isArray(pp.cast) ? JSON.stringify({ cast: pp.cast }) : reusedShotJson;
        let cardTitle = '';
        let cardHandle = '';
        let cardSub = '';
        let memSummary = '';

        if (plat === 'x' || plat === 'x_alt') {
          const isAlt = plat === 'x_alt';
          if (isAlt && (!freshChar.alt_unlocked || !freshChar.x_alt_handle)) {
            const altHandle = freshChar.x_alt_handle || `@${makeSafeSlug(freshChar)}_priv`;
            freshChar = upsertCharacter({
              id: freshChar.id,
              x_alt_handle: altHandle,
              x_alt_display_name: freshChar.x_alt_display_name || `${freshChar.name}（里）`,
              alt_unlocked: true,
            });
          }
          const postId = uuidv4();
          const authorName = isAlt ? (freshChar.x_alt_display_name || `${freshChar.name}（里）`) : (freshChar.x_display_name || freshChar.name);
          const handle = isAlt ? (freshChar.x_alt_handle || `@${makeSafeSlug(freshChar)}_priv`) : (freshChar.x_handle || `@${makeSafeSlug(freshChar)}`);
          const hasPhoto = Boolean(reusedImgUrl || (pp.has_photo && effectiveScene));
          db.prepare(
            `INSERT INTO x_posts (id, character_id, is_alt, author_name, handle, verified, content, topic, has_photo, scene_tags, outfit_mode, v5_shot_json, image_url, likes, reposts, views, liked_by_user, reposted_by_user, created_at, world_time_ms)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?)`
          ).run(
            postId, freshChar.id, isAlt ? 1 : 0, authorName, handle, freshChar.x_verified ? 1 : 0,
            pp.content, pp.topic || '东京日常', hasPhoto ? 1 : 0, hasPhoto ? effectiveScene : '',
            effectiveOutfitMode, shotJson, reusedImgUrl,
            Math.floor(12 + Math.random() * 180), Math.floor(2 + Math.random() * 25), Math.floor(180 + Math.random() * 2400), postNow, aiWorldMs
          );
          if (hasPhoto && !reusedImgUrl) {
            enqueueNaiRender({
              characterId: freshChar.id,
              appSource: 'x',
              refId: postId,
              title: `${freshChar.name} · X新推配图`,
              outfitMode: effectiveOutfitMode,
              sceneTags: effectiveScene,
              contextText: `用户LINE要求：${userText}\n推文：${pp.content}`,
              cast: pp.cast,
              width: 832,
              height: 1216,
              nsfw: Boolean(pp.nsfw || isAlt),
              onComplete: r => db.prepare('UPDATE x_posts SET image_url = ? WHERE id = ?').run(r.fileUrl, postId),
            });
          }
          cardTitle = isAlt ? `刚发了 X 小号动态` : `刚发了新 X 推文`;
          cardHandle = handle;
          cardSub = pp.content.slice(0, 75);
          memSummary = `我在${CHAT_CHANNEL_LABELS[ch] || ch}聊到后顺手在 ${isAlt ? 'X 隐秘小号' : 'X 主号'} 发布了新推文：「${pp.content.slice(0, 55)}」`;
        } else if (plat === 'onlyfans') {
          const postId = uuidv4();
          const isPpv = Boolean(pp.is_ppv);
          const ppvPrice = isPpv ? Math.max(5, Math.min(50, Number(pp.ppv_price_usd) || 18)) : 0;
          const unlocked = isPpv && !freshChar.of_subscribed ? 0 : 1;
          const scene = effectiveScene || 'nsfw, seductive boudoir pose, sheer lingerie, warm bedroom lighting, looking at camera';
          db.prepare(
            `INSERT INTO of_posts (id, character_id, caption, is_ppv, ppv_price_usd, unlocked, scene_tags, outfit_mode, v5_shot_json, image_url, likes, liked_by_user, tips_usd, created_at, world_time_ms)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?)`
          ).run(
            postId, freshChar.id, pp.content, isPpv ? 1 : 0, ppvPrice, unlocked,
            scene, effectiveOutfitMode, shotJson, reusedImgUrl,
            Math.floor(28 + Math.random() * 240), postNow, aiWorldMs
          );
          if (!reusedImgUrl) {
            enqueueNaiRender({
              characterId: freshChar.id,
              appSource: 'onlyfans',
              refId: postId,
              title: `${freshChar.name} · OnlyFans新写真`,
              outfitMode: effectiveOutfitMode,
              sceneTags: scene,
              contextText: `用户LINE要求：${userText}\nOnlyFans文案：${pp.content}`,
              cast: pp.cast,
              width: 832,
              height: 1216,
              nsfw: true,
              onComplete: r => db.prepare('UPDATE of_posts SET image_url = ? WHERE id = ?').run(r.fileUrl, postId),
            });
          }
          cardTitle = `刚发了 OnlyFans 新写真`;
          cardHandle = freshChar.of_handle || `@${makeSafeSlug(freshChar)}`;
          cardSub = pp.content.slice(0, 75);
          memSummary = `我在${CHAT_CHANNEL_LABELS[ch] || ch}聊到后在 OnlyFans 发布了新写真动态：「${pp.content.slice(0, 55)}」`;
        } else if (plat === 'phub') {
          const vid = uuidv4();
          const vidTitle = pp.title || pp.content.slice(0, 42) || `${freshChar.name} 最新上传实录`;
          const vidDesc = pp.content || vidTitle;
          const cat = ['POV', 'Solo', 'Cosplay', 'Lingerie', 'Hotel Tape', 'Japanese'].includes(pp.topic) ? pp.topic : 'POV';
          const tagsArr = pp.tags && pp.tags.length ? pp.tags : ['Tokyo', cat, '4K', 'NSFW'];
          const scene = effectiveScene || 'nsfw, cinematic widescreen 16:9 adult video still, seductive gaze at camera, hotel bedroom lighting';
          db.prepare(
            `INSERT INTO phub_videos (id, character_id, channel_name, title, description, duration, views, rating_pct, category, tags, scene_tags, outfit_mode, v5_shot_json, co_character_ids, thumbnail_url, bookmarked, created_at, world_time_ms)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, 0, ?, ?)`
          ).run(
            vid, freshChar.id, freshChar.phub_channel || `${freshChar.name} Official`,
            vidTitle, vidDesc, pp.duration || '18:20',
            Math.floor(1200 + Math.random() * 18000), 96 + Math.floor(Math.random() * 4),
            cat, JSON.stringify(tagsArr), scene, effectiveOutfitMode, shotJson, reusedImgUrl, postNow, aiWorldMs
          );
          if (!reusedImgUrl) {
            enqueueNaiRender({
              characterId: freshChar.id,
              appSource: 'phub',
              refId: vid,
              title: `${freshChar.name} · PornHub新视频封面`,
              outfitMode: effectiveOutfitMode,
              sceneTags: scene,
              contextText: `用户LINE要求：${userText}\n视频标题：${vidTitle}\n简介：${vidDesc}`,
              cast: pp.cast,
              width: 1216,
              height: 832,
              nsfw: true,
              onComplete: r => db.prepare('UPDATE phub_videos SET thumbnail_url = ? WHERE id = ?').run(r.fileUrl, vid),
            });
          }
          cardTitle = `刚上传了 PornHub 新视频`;
          cardHandle = freshChar.phub_channel || `${freshChar.name} Official`;
          cardSub = vidTitle.slice(0, 75);
          memSummary = `我在${CHAT_CHANNEL_LABELS[ch] || ch}聊到后在 PornHub 频道上传了新视频：《${vidTitle}》`;
        }

        if (cardTitle) {
          postedPlatform = plat;
          try {
            recordCharacterMemory({
              characterId: freshChar.id,
              source: ch,
              kind: 'event',
              importance: 4,
              summary: memSummary,
              worldTimeMs: aiWorldMs,
            });
          } catch {}
          const postCardPayload = {
            platform: plat,
            char_id: freshChar.id,
            char_name: freshChar.name,
            avatar_url: freshChar.avatar_url || '',
            handle: cardHandle,
            title: cardTitle,
            subtitle: cardSub,
            note: pp.note || '刚发好啦，点卡片直接去看吧～',
            newly_joined: false,
          };
          const cardMsgId = uuidv4();
          db.prepare(
            `INSERT INTO line_messages (id, character_id, channel, sender, content, image_url, image_caption, image_scene_tags, outfit_mode, platform_card, is_read, created_at, world_time_ms)
             VALUES (?, ?, ?, 'ai', '', '', '', '', 'everyday', ?, 1, ?, ?)`
          ).run(cardMsgId, freshChar.id, ch, JSON.stringify(postCardPayload), t++, aiWorldMs);
          insertedAi.push(db.prepare('SELECT * FROM line_messages WHERE id = ?').get(cardMsgId));
        }
      }
    }

    if (aiRes.platform_share && aiRes.platform_share.platform && aiRes.platform_share.platform !== joinedPlatform && aiRes.platform_share.platform !== postedPlatform) {
      const sp = normalizeChatChannel(aiRes.platform_share.platform);
      if (sp && sp !== ch) {
        const granted = grantPlatformContact(freshChar.id, sp, {
          fromChannel: ch,
          note: aiRes.platform_share.note || '',
          worldTimeMs: aiWorldMs,
        });
        if (granted?.character) freshChar = granted.character;
        const cardPayload = buildPlatformCardPayload(freshChar, sp, aiRes.platform_share.note || '', false);
        if (cardPayload) {
          const cardMsgId = uuidv4();
          db.prepare(
            `INSERT INTO line_messages (id, character_id, channel, sender, content, image_url, image_caption, image_scene_tags, outfit_mode, platform_card, is_read, created_at, world_time_ms)
             VALUES (?, ?, ?, 'ai', '', '', '', '', 'everyday', ?, 1, ?, ?)`
          ).run(cardMsgId, freshChar.id, ch, JSON.stringify(cardPayload), t++, aiWorldMs);
          insertedAi.push(db.prepare('SELECT * FROM line_messages WHERE id = ?').get(cardMsgId));
        }
      }
    }

    // Execute real cross-character social interaction (follow / like / real X or PornHub comment + peer reply + bilateral memory)!
    if (aiRes.social_interaction) {
      const si = aiRes.social_interaction;
      const plat = si.target_platform;
      const findLatestSharedCard = targetPlat => {
        const recentCards = db
          .prepare("SELECT platform_card FROM line_messages WHERE character_id = ? AND COALESCE(channel, 'line') = ? AND platform_card != '' ORDER BY created_at DESC LIMIT 12")
          .all(char.id, ch);
        for (const r of recentCards) {
          try {
            const pc = JSON.parse(r.platform_card);
            if (pc?.card_kind === 'shared_post' && (pc.platform === targetPlat || (targetPlat === 'x' && pc.platform === 'x_alt'))) {
              return pc;
            }
          } catch {}
        }
        return null;
      };

      if (plat === 'x' || plat === 'x_alt') {
        let targetPost = si.item_id ? db.prepare('SELECT * FROM x_posts WHERE id = ?').get(si.item_id) : null;
        if (!targetPost) {
          const fallbackCard = findLatestSharedCard('x');
          if (fallbackCard?.item_id) {
            targetPost = db.prepare('SELECT * FROM x_posts WHERE id = ?').get(fallbackCard.item_id);
          }
        }
        if (!targetPost && si.target_char_id) {
          targetPost = db
            .prepare('SELECT * FROM x_posts WHERE character_id = ? AND is_alt = 0 ORDER BY created_at DESC LIMIT 1')
            .get(si.target_char_id);
        }

        if (targetPost) {
          const targetAuthor = targetPost.character_id ? getCharacter(targetPost.character_id) : null;
          if (!freshChar.apps_enabled?.x || !freshChar.x_handle) {
            const slug = makeSafeSlug(freshChar);
            freshChar = upsertCharacter({
              id: freshChar.id,
              apps_enabled: { ...(freshChar.apps_enabled || {}), line: true, x: true },
              x_handle: freshChar.x_handle || `@${slug}`,
              x_display_name: freshChar.x_display_name || freshChar.name,
            });
          }
          const useAlt = Boolean(si.use_alt && freshChar.x_alt_handle);
          const commenterName = useAlt
            ? freshChar.x_alt_display_name || `${freshChar.name}（里）`
            : freshChar.x_display_name || freshChar.name;
          const commenterHandle = useAlt ? freshChar.x_alt_handle : freshChar.x_handle || `@${makeSafeSlug(freshChar)}`;

          if (si.like) {
            db.prepare('UPDATE x_posts SET likes = likes + 1 WHERE id = ?').run(targetPost.id);
          }
          if (si.follow && targetAuthor && targetAuthor.id !== freshChar.id) {
            db.prepare('UPDATE characters SET x_followers = x_followers + 1, updated_at = ? WHERE id = ?').run(Date.now(), targetAuthor.id);
          }

          const commentBody = String(si.comment || '').trim();
          const nowTs = Date.now();
          if (commentBody) {
            db.prepare(
              `INSERT INTO x_comments (id, post_id, character_id, author_name, handle, content, likes, created_at, world_time_ms)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
            ).run(
              uuidv4(),
              targetPost.id,
              freshChar.id,
              commenterName,
              commenterHandle,
              commentBody,
              Math.floor(2 + Math.random() * 12),
              nowTs,
              aiWorldMs
            );
          }

          if (targetAuthor && targetAuthor.id !== freshChar.id) {
            const stageInit = si.follow ? '刚在X关注留言' : 'X评论互动';
            upsertBilateralPeerTie(freshChar.id, targetAuthor.id, {
              stageA: stageInit,
              noteA: commentBody
                ? `去她的推文下留言：「${commentBody.slice(0, 45)}」`
                : `在 X 上关注了 ${targetAuthor.name}`,
              stageB: si.follow ? 'X新关注网友' : 'X评论网友',
              noteB: commentBody
                ? `${freshChar.name}（${commenterHandle}）在推文下给我留言：「${commentBody.slice(0, 45)}」`
                : `${freshChar.name}（${commenterHandle}）在 X 上关注了我`,
              worldTimeLabel: formatWorldTime(aiWorldMs).short_label,
            });
            recordCharacterMemory({
              characterId: freshChar.id,
              source: 'x',
              kind: 'social_interact',
              importance: 3,
              summary: `我应${getUserMemoryLabel()}所托去 ${targetAuthor.name}（${targetPost.handle}）的 X 推文下${si.follow ? '点了关注' : ''}${
                commentBody ? `并留言：「${commentBody.slice(0, 70)}」` : ''
              }`,
              worldTimeMs: aiWorldMs,
            });
            recordCharacterMemory({
              characterId: targetAuthor.id,
              source: 'x',
              kind: 'social_interact',
              importance: 3,
              summary: `我在 X 推文下收到了 ${freshChar.name}（${commenterHandle}）的${si.follow ? '新关注' : ''}${
                commentBody ? `与留言：「${commentBody.slice(0, 70)}」` : ''
              }`,
              worldTimeMs: aiWorldMs,
            });

            // Trigger asynchronous peer reply from targetAuthor on X so the comment section feels genuinely alive!
            if (commentBody) {
              void (async () => {
                const peerRes = await generateXPeerReply(
                  targetPost,
                  targetAuthor,
                  freshChar,
                  commenterName,
                  commenterHandle,
                  commentBody
                );
                if (peerRes && peerRes.reply) {
                  db.prepare(
                    `INSERT INTO x_comments (id, post_id, character_id, author_name, handle, content, likes, created_at, world_time_ms)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
                  ).run(
                    uuidv4(),
                    targetPost.id,
                    targetAuthor.id,
                    targetPost.author_name || targetAuthor.name,
                    targetPost.handle || targetAuthor.x_handle || `@${targetAuthor.id}`,
                    peerRes.reply,
                    Math.floor(1 + Math.random() * 9),
                    Date.now(),
                    getWorldClock().world_ms
                  );
                  if (peerRes.follow_back) {
                    db.prepare('UPDATE characters SET x_followers = x_followers + 1 WHERE id = ?').run(freshChar.id);
                  }
                  upsertBilateralPeerTie(freshChar.id, targetAuthor.id, {
                    stageA: peerRes.follow_back ? 'X互关网友' : 'X留言认识',
                    noteA: `${targetAuthor.name}回复了我的留言：「${peerRes.reply.slice(0, 42)}」${peerRes.follow_back ? '并回关了我' : ''}`,
                    stageB: peerRes.follow_back ? 'X互关网友' : 'X评论网友',
                    noteB: peerRes.impression || `回复了 ${freshChar.name} 的温柔留言${peerRes.follow_back ? '并回关了她' : ''}`,
                  });
                }
              })().catch(() => {});
            }
          }
        }
      } else if (plat === 'phub') {
        let targetVid = si.item_id ? db.prepare('SELECT * FROM phub_videos WHERE id = ?').get(si.item_id) : null;
        if (!targetVid) {
          const fallbackCard = findLatestSharedCard('phub');
          if (fallbackCard?.item_id) {
            targetVid = db.prepare('SELECT * FROM phub_videos WHERE id = ?').get(fallbackCard.item_id);
          }
        }
        const commentBody = String(si.comment || '').trim();
        if (targetVid && commentBody) {
          const disp = freshChar.phub_channel || freshChar.x_display_name || freshChar.name;
          db.prepare('INSERT INTO phub_comments (id, video_id, author_name, content, likes, created_at, world_time_ms) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
            uuidv4(),
            targetVid.id,
            disp,
            commentBody,
            Math.floor(3 + Math.random() * 20),
            Date.now(),
            aiWorldMs
          );
          const targetAuthor = targetVid.character_id ? getCharacter(targetVid.character_id) : null;
          if (targetAuthor && targetAuthor.id !== freshChar.id) {
            upsertBilateralPeerTie(freshChar.id, targetAuthor.id, {
              stageA: 'PornHub同行互动',
              noteA: `在 ${targetAuthor.name} 的视频《${targetVid.title.slice(0, 24)}》下留了言`,
              stageB: 'PornHub同行互动',
              noteB: `${freshChar.name} 在我的视频下留言：「${commentBody.slice(0, 45)}」`,
              worldTimeLabel: formatWorldTime(aiWorldMs).short_label,
            });
          }
        }
      }
    }

    // If AI sent a photo in chat, insert a photo message card & render immediately via NovelAI V5!
    let photoJobId = null;
    if (aiRes.photo && aiRes.photo.scene_tags) {
      const photoMsgId = uuidv4();
      const sanitizedCast = Array.isArray(aiRes.photo.cast)
        ? (String(char.gender || 'female').toLowerCase() === 'male'
            ? aiRes.photo.cast.filter(x => !/^(?:self|author)(?:\s*[:：]|$)/i.test(String(x || '').trim()))
            : aiRes.photo.cast)
        : null;
      const shotJson = Array.isArray(sanitizedCast) ? JSON.stringify({ cast: sanitizedCast }) : '';
      db.prepare(
        `INSERT INTO line_messages (id, character_id, channel, sender, content, image_url, image_caption, image_scene_tags, outfit_mode, v5_shot_json, is_read, created_at, world_time_ms)
         VALUES (?, ?, ?, 'ai', '', '', ?, ?, ?, ?, 1, ?, ?)`
      ).run(photoMsgId, char.id, ch, aiRes.photo.caption, aiRes.photo.scene_tags, aiRes.photo.outfit_mode, shotJson, t++, aiWorldMs);

      const linePhotoCtx = [
        userText ? `用户刚才说：${userText}` : '',
        aiRes.messages?.length ? `角色回复：${aiRes.messages.join(' / ')}` : '',
        aiRes.photo.caption ? `照片配文：${aiRes.photo.caption}` : '',
      ].filter(Boolean).join('\n');

      const { jobId, promise } = enqueueNaiRender({
        characterId: char.id,
        appSource: 'line',
        refId: photoMsgId,
        title: `${char.name} · ${CHAT_CHANNEL_LABELS[ch] || '私聊'}照片`,
        outfitMode: aiRes.photo.outfit_mode,
        sceneTags: aiRes.photo.scene_tags,
        contextText: linePhotoCtx,
        cast: sanitizedCast,
        nsfw: aiRes.photo.nsfw,
        onComplete: r => {
          db.prepare('UPDATE line_messages SET image_url = ? WHERE id = ?').run(r.fileUrl, photoMsgId);
        },
      });
      photoJobId = jobId;
      // Wait for V5 Medium (~3-4s) so the photo appears right away if fast!
      try {
        await promise;
      } catch (e) {
        console.warn('[line photo render] failed:', e.message);
      }
      insertedAi.push(db.prepare('SELECT * FROM line_messages WHERE id = ?').get(photoMsgId));
    }

    if (insertedAi.length > 0 || aiRes.read_no_reply === true) {
      db.prepare("UPDATE line_messages SET is_read = 1 WHERE character_id = ? AND COALESCE(channel, 'line') = ? AND sender = 'user' AND is_read = 0").run(char.id, ch);
    }
    const freshUserMsgs = savedUserIds.map(uid => db.prepare('SELECT * FROM line_messages WHERE id = ?').get(uid)).filter(Boolean);

    res.json({
      ok: true,
      channel: ch,
      user_message: freshUserMsgs[0] || savedUserMsgs[0] || db.prepare('SELECT * FROM line_messages WHERE id = ?').get(userMsgId),
      user_messages: freshUserMsgs.length ? freshUserMsgs : savedUserMsgs,
      ai_messages: insertedAi,
      photo_job_id: photoJobId,
      character: getCharacter(char.id),
    });
    // Zero-latency background LINE memory compression check after sending response!
    if (ch === 'line') {
      setImmediate(() => maybeScheduleLineCompression(char.id));
    }
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
});

// Render or re-render a specific LINE photo message
postWithAsyncJob('/api/line/messages/:msgId/render', 'line_render', async (req, res) => {
  try {
    const msg = db.prepare('SELECT * FROM line_messages WHERE id = ?').get(req.params.msgId);
    if (!msg) return res.status(404).json({ ok: false, error: 'Message not found' });
    const char = getCharacter(msg.character_id);
    const msgCh = normalizeChatChannel(msg.channel || 'line');
    const recentMsgs = db
      .prepare("SELECT sender, content, image_caption FROM line_messages WHERE character_id = ? AND COALESCE(channel, 'line') = ? AND created_at <= ? ORDER BY created_at DESC LIMIT 5")
      .all(msg.character_id, msgCh, msg.created_at)
      .reverse();
    const ctxLines = recentMsgs
      .map(m => `${m.sender === 'user' ? '用户' : (char?.name || '角色')}：${m.content || m.image_caption || ''}`)
      .filter(Boolean);
    if (msg.image_caption) ctxLines.push(`照片配文：${msg.image_caption}`);

    const rawInput = typeof req.body?.instruction === 'string' && req.body.instruction.trim()
      ? req.body.instruction.trim()
      : (typeof req.body?.scene_tags === 'string' ? req.body.scene_tags.trim() : '');
    const existingShot = parseShotJson(msg.v5_shot_json);
    const preservedCast = Array.isArray(req.body?.cast)
      ? req.body.cast
      : (Array.isArray(existingShot?.cast) ? existingShot.cast : null);

    let customTags = rawInput;
    let rewrittenNsfw = undefined;
    if (rawInput && (typeof req.body?.instruction === 'string' && req.body.instruction.trim() || /[\u4e00-\u9fff]/.test(rawInput))) {
      let extraOutingCtx = '';
      if (/(?:外出|线下|最近|刚才|剧情|那次|上次)/.test(rawInput)) {
        try {
          const latestSess = db.prepare('SELECT id, title, location FROM offline_sessions ORDER BY updated_at DESC LIMIT 1').get();
          if (latestSess) {
            const latestTurns = db
              .prepare("SELECT content FROM offline_turns WHERE session_id = ? AND role = 'narrator' ORDER BY turn_index DESC LIMIT 2")
              .all(latestSess.id)
              .reverse();
            if (latestTurns.length) {
              extraOutingCtx = `\n最近一次外出（${latestSess.location || latestSess.title}）：\n` +
                latestTurns.map(t => String(t.content || '').slice(0, 700)).join('\n---\n');
            }
          }
        } catch {}
      }
      const rewritten = await rewriteLinePhotoTagsFromInstruction({
        originalTags: msg.image_scene_tags || '',
        instruction: rawInput,
        contextText: ctxLines.join('\n') + extraOutingCtx,
        castNames: Array.isArray(preservedCast) ? preservedCast : [],
      });
      if (rewritten?.scene_tags) customTags = rewritten.scene_tags;
      if (typeof rewritten?.nsfw === 'boolean') rewrittenNsfw = rewritten.nsfw;
    }

    const nextOutfitMode = req.body?.outfit_mode || (customTags ? 'custom' : (msg.outfit_mode || 'everyday'));
    const nextSceneTags = customTags || msg.image_scene_tags || 'smartphone selfie, looking at viewer, upper body';
    if (customTags) {
      db.prepare('UPDATE line_messages SET image_scene_tags = ?, outfit_mode = ? WHERE id = ?').run(
        customTags,
        nextOutfitMode,
        msg.id
      );
    }
    const { promise } = enqueueNaiRender({
      characterId: msg.character_id,
      appSource: 'line',
      refId: msg.id,
      title: `${char?.name || ''} · LINE照片`,
      outfitMode: nextOutfitMode,
      sceneTags: nextSceneTags,
      contextText: ctxLines.join('\n'),
      cast: preservedCast,
      preplannedShot: customTags ? null : existingShot,
      onShotPlanned: plan => {
        db.prepare('UPDATE line_messages SET v5_shot_json = ? WHERE id = ?').run(JSON.stringify(plan), msg.id);
      },
      nsfw: req.body?.nsfw !== undefined ? Boolean(req.body.nsfw) : (rewrittenNsfw !== undefined ? rewrittenNsfw : (nextOutfitMode === 'private' || nextOutfitMode === 'custom')),
      onComplete: r => {
        db.prepare('UPDATE line_messages SET image_url = ? WHERE id = ?').run(r.fileUrl, msg.id);
      },
    });
    const result = await promise;
    res.json({ ok: true, ...result, message: db.prepare('SELECT * FROM line_messages WHERE id = ?').get(msg.id) });
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
});

app.put('/api/line/messages/:msgId', (req, res) => {
  const msg = db.prepare('SELECT * FROM line_messages WHERE id = ?').get(req.params.msgId);
  if (!msg) return res.status(404).json({ ok: false, error: 'Message not found' });
  const nextContent = String(req.body?.content ?? '').trim();
  if (!nextContent && !msg.image_url && !msg.platform_card) {
    return res.status(400).json({ ok: false, error: '消息内容不能为空' });
  }
  db.prepare('UPDATE line_messages SET content = ? WHERE id = ?').run(nextContent, msg.id);
  const updated = db.prepare('SELECT * FROM line_messages WHERE id = ?').get(msg.id);
  res.json({ ok: true, message: updated });
});

app.delete('/api/line/messages/:msgId', (req, res) => {
  const rawMsgId = String(req.params.msgId || '').trim();
  if (!rawMsgId) return res.json({ ok: true, deleted: 0 });
  const nowDel = Date.now();
  for (const [dk, dts] of deletedClientLineMsgIds.entries()) {
    if (nowDel - dts > 600_000) deletedClientLineMsgIds.delete(dk);
  }
  if (rawMsgId.startsWith('pending_')) {
    deletedClientLineMsgIds.set(rawMsgId, nowDel);
  }

  let msg = db.prepare('SELECT * FROM line_messages WHERE id = ?').get(rawMsgId);
  if (!msg) {
    // Resolve pending_<nanoTime> client_msg_id if message is currently in-flight on the server
    const suffix = `:${rawMsgId}`;
    for (const [fullKey, rec] of recentClientLineMsgIds.entries()) {
      if (fullKey.endsWith(suffix) && rec?.id) {
        msg = db.prepare('SELECT * FROM line_messages WHERE id = ?').get(rec.id);
        const keyPrefix = fullKey.slice(0, fullKey.length - suffix.length);
        const inFlight = activeLineReplyState.get(keyPrefix);
        if (inFlight) {
          activeLineReplyState.set(keyPrefix, { epoch: (inFlight.epoch || 0) + 1, controller: null });
          try { inFlight.controller?.abort(); } catch {}
        }
        recentClientLineMsgIds.delete(fullKey);
        break;
      }
    }
  }
  if (!msg) return res.json({ ok: true, deleted: 0 });

  const msgCh = normalizeChatChannel(msg.channel || 'line');
  const replyKey = `${msg.character_id}:${msgCh}`;
  const isCascade = req.query.cascade === '1' || req.query.cascade === 'true';

  // Abort any in-flight LLM reply for this chat when cascade-deleting or deleting a trailing message
  const inFlight = activeLineReplyState.get(replyKey);
  if (inFlight && isCascade) {
    activeLineReplyState.set(replyKey, { epoch: (inFlight.epoch || 0) + 1, controller: null });
    try { inFlight.controller?.abort(); } catch {}
  }

  const doomedIds = new Set(
    isCascade
      ? db
          .prepare("SELECT id FROM line_messages WHERE character_id = ? AND COALESCE(channel, 'line') = ? AND created_at >= ?")
          .all(msg.character_id, msgCh, msg.created_at)
          .map(r => r.id)
      : [msg.id]
  );
  for (const [fullKey, rec] of recentClientLineMsgIds.entries()) {
    if (rec?.id && doomedIds.has(rec.id)) {
      const firstColon = fullKey.indexOf(':');
      const secondColon = firstColon >= 0 ? fullKey.indexOf(':', firstColon + 1) : -1;
      const rawCid = secondColon >= 0 ? fullKey.slice(secondColon + 1) : '';
      if (rawCid) deletedClientLineMsgIds.set(rawCid, nowDel);
      recentClientLineMsgIds.delete(fullKey);
    }
  }

  if (isCascade) {
    // Roll back character meters, inner state, and post-message chat memories if a pre-state snapshot exists
    let rolledBackState = false;
    let snapRaw = String(msg.pre_state_json || '').trim();
    if (!snapRaw) {
      const nextSnapRow = db
        .prepare(
          "SELECT pre_state_json FROM line_messages WHERE character_id = ? AND COALESCE(channel, 'line') = ? AND created_at >= ? AND COALESCE(pre_state_json, '') != '' ORDER BY created_at ASC LIMIT 1"
        )
        .get(msg.character_id, msgCh, msg.created_at);
      snapRaw = String(nextSnapRow?.pre_state_json || '').trim();
    }
    if (snapRaw) {
      try {
        const snap = JSON.parse(snapRaw);
        if (snap && typeof snap === 'object' && ('mood' in snap || 'character_state' in snap)) {
          db.prepare(
            'UPDATE characters SET mood = ?, character_state = ?, updated_at = ? WHERE id = ?'
          ).run(
            String(snap.mood || '平静'),
            typeof snap.character_state === 'string' ? snap.character_state : JSON.stringify(snap.character_state || {}),
            Date.now(),
            msg.character_id
          );
          rolledBackState = true;
        }
      } catch {}
    }
    try {
      const memSources = msgCh === 'line' ? ['line', 'line_compress'] : [msgCh, `${msgCh}_compress`];
      const placeholders = memSources.map(() => '?').join(',');
      db.prepare(
        `DELETE FROM character_memories WHERE character_id = ? AND created_at >= ? AND source IN (${placeholders})`
      ).run(msg.character_id, msg.created_at, ...memSources);
    } catch {}

    const info = db
      .prepare("DELETE FROM line_messages WHERE character_id = ? AND COALESCE(channel, 'line') = ? AND created_at >= ?")
      .run(msg.character_id, msgCh, msg.created_at);
    return res.json({
      ok: true,
      deleted: info.changes,
      rolled_back_state: rolledBackState,
      character: getCharacter(msg.character_id) || null,
    });
  }
  const info = db.prepare('DELETE FROM line_messages WHERE id = ?').run(msg.id);
  res.json({ ok: true, deleted: info.changes });
});

app.post('/api/line/:charId/unlock', async (req, res) => {
  try {
    const char = getCharacter(req.params.charId);
    if (!char) return res.status(404).json({ ok: false, error: 'Character not found' });
    const wasUnlocked = char.line_unlocked;
    const sourceLabel = req.body?.source || '名片添加';
    const extraInfo = req.body?.extra_info || '';
    const fromChannel = req.body?.from_channel || '';
    grantPlatformContact(char.id, 'line', { fromChannel, note: extraInfo });
    const shouldSendOpener = !wasUnlocked && req.body?.send_opener !== false;

    if (shouldSendOpener) {
      recordCharacterMemory({
        characterId: char.id,
        source: 'line',
        kind: 'event',
        summary: `我通过「${sourceLabel}」和${getUserMemoryLabel()}互加了 LINE${extraInfo ? `（${String(extraInfo).slice(0, 70)}）` : ''}`,
        importance: 4,
      });
    }

    res.json({ ok: true, opener_pending: shouldSendOpener, character: withExpandState(getCharacter(char.id)) });

    if (shouldSendOpener) {
      void (async () => {
        try {
          const expanded = await ensureCharacterExpanded(char.id);
          const openerBubbles = await generateContextOpener(getCharacter(char.id) || expanded, sourceLabel, extraInfo, 'line');
          let t = Date.now();
          const openWorldMs = getWorldClock().world_ms;
          for (const b of openerBubbles) {
            db.prepare(
              `INSERT INTO line_messages (id, character_id, channel, sender, content, image_url, image_caption, image_scene_tags, outfit_mode, is_read, created_at, world_time_ms)
               VALUES (?, ?, 'line', 'ai', ?, '', '', '', 'everyday', 0, ?, ?)`
            ).run(uuidv4(), char.id, b, t++, openWorldMs);
          }
        } catch (e) {
          console.warn('[line unlock bg opener] failed:', e.message);
        }
      })();
    }
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
});

function stableHashInt(str) {
  let h = 2166136261;
  const s = String(str || '');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h >>> 0);
}

// Deterministic per-creator historical archive cap so profile pages display realistic totals & stop cleanly at the oldest post!
function getCreatorArchiveCap(charId, platform) {
  const c = getCharacter(charId);
  const h1 = stableHashInt(`${charId}:${platform}:tier`);
  const h2 = stableHashInt(`${charId}:${platform}:val`);
  const traitText = `${c?.public_persona || ''} ${c?.private_persona || ''} ${c?.daily_schedule || ''} ${c?.occupation || ''}`;
  const isLowFreq = /怕麻烦|犯懒|佛系|极少|偶尔|很少发|潜水|懒得/.test(traitText);

  if (platform === 'x') {
    const fol = Number(c?.x_followers) || 0;
    if (fol > 0 && fol < 1500) return 2 + (h2 % 6); // 2 ~ 7 (brand-new / private)
    let bucket = h1 % 100;
    if (fol >= 80000) bucket = Math.min(99, bucket + 28);
    else if (fol < 6000) bucket = Math.max(0, bucket - 22);
    if (isLowFreq) bucket = Math.max(0, bucket - 25);
    if (bucket < 24) return 5 + (h2 % 12);         // 5 ~ 16
    if (bucket < 56) return 19 + (h2 % 37);        // 19 ~ 55
    if (bucket < 82) return 64 + (h2 % 89);        // 64 ~ 152
    return 168 + (h2 % 195);                       // 168 ~ 362
  }

  if (platform === 'onlyfans') {
    const fol = Number(c?.x_followers) || 0;
    let bucket = h1 % 100;
    if (c?.source === 'custom' || (fol > 0 && fol < 1500)) bucket = Math.max(0, bucket - 25);
    if (fol >= 80000) bucket = Math.min(99, bucket + 20);
    if (isLowFreq) bucket = Math.max(0, bucket - 22);
    if (bucket < 25) return 3 + (h2 % 9);          // 3 ~ 11
    if (bucket < 56) return 14 + (h2 % 21);        // 14 ~ 34
    if (bucket < 82) return 39 + (h2 % 46);        // 39 ~ 84
    return 95 + (h2 % 96);                         // 95 ~ 190
  }

  // PornHub: wide natural spread aligned with subscriber tier + posting personality!
  const subs = Number(c?.phub_subscribers) || 0;
  if (subs < 2000) return 1 + (h2 % 4);            // 1 ~ 4 (brand-new / non-regular)
  let bucket = h1 % 100;
  if (subs >= 80000) bucket = Math.min(99, bucket + 34);
  else if (subs >= 50000) bucket = Math.min(99, bucket + 16);
  else if (subs < 32000) bucket = Math.max(0, bucket - 20);
  if (isLowFreq) bucket = Math.max(0, bucket - 26);
  if (bucket < 22) return 3 + (h2 % 6);            // 3 ~ 8 (rare / sleepy / niche)
  if (bucket < 52) return 10 + (h2 % 15);          // 10 ~ 24 (occasional)
  if (bucket < 80) return 27 + (h2 % 31);          // 27 ~ 57 (regular creator)
  return 64 + (h2 % 65);                           // 64 ~ 128 (prolific veteran)
}

// ═══ APP 2: X (TWITTER) ═══
app.get('/api/x/feed', (req, res) => {
  const tab = req.query.tab || 'for_you';
  const charId = String(req.query.character_id || '').trim();
  const handle = String(req.query.handle || '').trim().toLowerCase();
  const q = String(req.query.q || req.query.query || '').trim().toLowerCase();
  const defaultLimit = charId || handle ? 60 : 80;
  const limit = Math.max(1, Math.min(120, Number(req.query.limit) || defaultLimit));
  const allCharMap = new Map(listCharacters().map(c => [c.id, c]));
  const activeCharMap = new Map(listActiveCharacters().map(c => [c.id, c]));
  let posts = charId
    ? db.prepare('SELECT * FROM x_posts WHERE character_id = ? ORDER BY COALESCE(NULLIF(world_time_ms, 0), created_at) DESC, created_at DESC LIMIT 300').all(charId)
    : handle
      ? db.prepare('SELECT * FROM x_posts WHERE LOWER(handle) = ? ORDER BY COALESCE(NULLIF(world_time_ms, 0), created_at) DESC, created_at DESC LIMIT 300').all(handle)
      : db
          .prepare(
            'SELECT p.* FROM x_posts p LEFT JOIN characters ch ON p.character_id = ch.id WHERE p.character_id IS NULL OR COALESCE(ch.is_enabled, 1) = 1 ORDER BY COALESCE(NULLIF(p.world_time_ms, 0), p.created_at) DESC, p.created_at DESC LIMIT 500'
          )
          .all();
  const charMap = charId || handle ? allCharMap : activeCharMap;

  if (!charId && !handle && tab === 'following') {
    posts = posts.filter(p => {
      if (!p.character_id) return true;
      const c = charMap.get(p.character_id);
      return c && c.x_following;
    });
  }
  if (q) {
    posts = posts.filter(p => {
      const c = p.character_id ? charMap.get(p.character_id) : null;
      const hay = `${p.content} ${p.topic} ${p.author_name} ${p.handle} ${c?.name || ''} ${c?.tokyo_ward || ''} ${c?.occupation || ''}`.toLowerCase();
      return hay.includes(q);
    });
  }

  const enriched = posts.slice(0, limit).map(p => {
    const c = p.character_id ? charMap.get(p.character_id) : null;
    const cmts = db.prepare('SELECT * FROM x_comments WHERE post_id = ? ORDER BY COALESCE(NULLIF(world_time_ms, 0), created_at) ASC, created_at ASC').all(p.id);
    return {
      ...p,
      is_alt: Boolean(p.is_alt),
      verified: Boolean(p.verified),
      has_photo: Boolean(p.has_photo),
      liked_by_user: Boolean(p.liked_by_user),
      reposted_by_user: Boolean(p.reposted_by_user),
      avatar_url: c?.avatar_url || '',
      character_name: c?.name || p.author_name,
      is_following: Boolean(c?.x_following),
      comments_count: cmts.length,
      comments: cmts,
    };
  });
  let profileTotal = 0;
  let currentCount = enriched.length;
  let hasMoreOlder = false;
  if (charId) {
    const baseCap = getCreatorArchiveCap(charId, 'x');
    currentCount = db.prepare('SELECT COUNT(*) as c FROM x_posts WHERE character_id = ?').get(charId).c;
    profileTotal = Math.max(baseCap, currentCount);
    hasMoreOlder = currentCount < baseCap;
  }
  res.json({ ok: true, posts: enriched, profile_total: profileTotal, current_count: currentCount, has_more_older: hasMoreOlder });
});

app.post('/api/x/posts', (req, res) => {
  const userProfile = getUserProfile();
  const content = String(req.body?.content || '').trim();
  if (!content) return res.status(400).json({ ok: false, error: 'Empty post' });
  const id = uuidv4();
  db.prepare(
    `INSERT INTO x_posts (id, character_id, is_alt, author_name, handle, verified, content, topic, has_photo, scene_tags, outfit_mode, image_url, likes, reposts, views, liked_by_user, reposted_by_user, created_at, world_time_ms)
     VALUES (?, NULL, 0, ?, '@you_tokyo', 1, ?, '日常', 0, '', 'everyday', '', 1, 0, 12, 0, 0, ?, ?)`
  ).run(id, userProfile.name, content, Date.now(), getWorldClock().world_ms);
  res.json({ ok: true, post: db.prepare('SELECT * FROM x_posts WHERE id = ?').get(id) });
});

app.post('/api/x/posts/:id/like', (req, res) => {
  const p = db.prepare('SELECT * FROM x_posts WHERE id = ?').get(req.params.id);
  if (!p) return res.status(404).json({ ok: false, error: 'Post not found' });
  const next = p.liked_by_user ? 0 : 1;
  const likes = Math.max(0, p.likes + (next ? 1 : -1));
  db.prepare('UPDATE x_posts SET liked_by_user = ?, likes = ? WHERE id = ?').run(next, likes, p.id);
  res.json({ ok: true, liked_by_user: Boolean(next), likes });
});

app.post('/api/x/posts/:id/repost', (req, res) => {
  const p = db.prepare('SELECT * FROM x_posts WHERE id = ?').get(req.params.id);
  if (!p) return res.status(404).json({ ok: false, error: 'Post not found' });
  const next = p.reposted_by_user ? 0 : 1;
  const reposts = Math.max(0, p.reposts + (next ? 1 : -1));
  db.prepare('UPDATE x_posts SET reposted_by_user = ?, reposts = ? WHERE id = ?').run(next, reposts, p.id);
  res.json({ ok: true, reposted_by_user: Boolean(next), reposts });
});

app.post('/api/x/follow/:charId', (req, res) => {
  const c = getCharacter(req.params.charId);
  if (!c) return res.status(404).json({ ok: false, error: 'Character not found' });
  const next = c.x_following ? 0 : 1;
  const followers = Math.max(0, c.x_followers + (next ? 1 : -1));
  db.prepare('UPDATE characters SET x_following = ?, x_followers = ?, updated_at = ? WHERE id = ?').run(
    next, followers, Date.now(), c.id
  );
  res.json({ ok: true, x_following: Boolean(next), x_followers: followers });
});

app.post('/api/x/posts/:id/comment', async (req, res) => {
  try {
    const p = db.prepare('SELECT * FROM x_posts WHERE id = ?').get(req.params.id);
    if (!p) return res.status(404).json({ ok: false, error: 'Post not found' });
    const content = String(req.body?.content || '').trim();
    const userProfile = getUserProfile();
    const now = Date.now();
    if (content) {
      db.prepare(
        `INSERT INTO x_comments (id, post_id, character_id, author_name, handle, content, likes, created_at, world_time_ms)
         VALUES (?, ?, NULL, ?, '@you_tokyo', ?, 1, ?, ?)`
      ).run(uuidv4(), p.id, userProfile.name, content, now, getWorldClock().world_ms);
    }
    let authorReplyText = '';
    if (req.body?.ai_reply !== false) {
      const authorChar = p.character_id ? getCharacter(p.character_id) : null;
      const generated = await generateXCommentsForPost(p, authorChar, content);
      let t = now + 1000;
      for (const c of generated) {
        db.prepare(
          `INSERT INTO x_comments (id, post_id, character_id, author_name, handle, content, likes, created_at, world_time_ms)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(uuidv4(), p.id, c.character_id, c.author_name, c.handle, c.content, c.likes, t++, c.world_time_ms || getWorldClock().world_ms);
        if (c.character_id && c.character_id === p.character_id) {
          authorReplyText = c.content;
        }
      }
    }
    if (content && p.character_id) {
      recordCharacterMemory({
        characterId: p.character_id,
        source: 'x',
        kind: 'social_interact',
        summary: `${getUserMemoryLabel()}在我的 X 推文「${String(p.content || '').slice(0, 40)}」下留言：「${content.slice(0, 70)}」${authorReplyText ? `，我在评论区回复了：「${authorReplyText.slice(0, 60)}」` : ''}`,
        importance: 3,
      });
    }
    const comments = db.prepare('SELECT * FROM x_comments WHERE post_id = ? ORDER BY COALESCE(NULLIF(world_time_ms, 0), created_at) ASC, created_at ASC').all(p.id);
    res.json({ ok: true, comments });
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
});

postWithAsyncJob('/api/x/refresh', 'x_refresh', async (req, res) => {
  try {
    const xChars = listActiveCharacters().filter(c => c.apps_enabled?.x && (c.x_handle || c.x_alt_handle));
    const targetId = String(req.body?.character_id || '').trim();
    const mode = String(req.body?.mode || 'newer').trim().toLowerCase();
    const isOlder = mode === 'older' && Boolean(targetId);
    const query = targetId ? '' : String(req.body?.query || '').trim();
    const requestedCount = Number(req.body?.count);
    const defaultCount = targetId ? 2 : 3;
    const count = Math.max(1, Math.min(5, Number.isFinite(requestedCount) && requestedCount > 0 ? Math.round(requestedCount) : defaultCount));
    const created = [];

    if (targetId) {
      const c = xChars.find(x => x.id === targetId) || getCharacter(targetId);
      if (c) {
        const baseCap = getCreatorArchiveCap(c.id, 'x');
        const existingCount = db.prepare('SELECT COUNT(*) as c FROM x_posts WHERE character_id = ?').get(c.id).c;
        if (isOlder && existingCount >= baseCap) {
          return res.json({
            ok: true,
            created: [],
            reached_cap: true,
            profile_total: Math.max(baseCap, existingCount),
            current_count: existingCount,
            has_more_older: false,
          });
        }
        const genCount = isOlder ? Math.min(count, Math.max(1, baseCap - existingCount)) : count;
        const oldestRow = db.prepare('SELECT MIN(created_at) as m, MIN(NULLIF(world_time_ms, 0)) as wm FROM x_posts WHERE character_id = ?').get(c.id);
        let histCursorTs = Number(oldestRow?.m) || Date.now();
        let histWorldMs = Number(oldestRow?.wm) || getWorldClock().world_ms;
        const newestPosts = db
          .prepare('SELECT content FROM x_posts WHERE character_id = ? ORDER BY COALESCE(NULLIF(world_time_ms, 0), created_at) DESC LIMIT 6')
          .all(c.id)
          .map(r => r.content);
        const oldestPosts = isOlder
          ? db
              .prepare('SELECT content FROM x_posts WHERE character_id = ? ORDER BY COALESCE(NULLIF(world_time_ms, 0), created_at) ASC LIMIT 6')
              .all(c.id)
              .map(r => r.content)
          : [];
        const jobs = Array.from({ length: genCount }, (_, slot) => {
          const useAlt = (!c.x_handle && Boolean(c.x_alt_handle)) || (Boolean(c.x_alt_handle) && (slot % 2 === 1 ? Math.random() < 0.55 : Math.random() < 0.2));
          return generateXPostForCharacter(c, useAlt, newestPosts, query, '', {
            isOlder,
            olderBodies: oldestPosts,
            beforeWorldMs: isOlder ? histWorldMs - slot * 86_400_000 : 0,
          }).then(gen => ({ c, useAlt, gen, slot }));
        });
        const settled = await Promise.allSettled(jobs);
        for (const r of settled) {
          if (r.status !== 'fulfilled') continue;
          const { useAlt, gen, slot } = r.value;
          const pid = uuidv4();
          let postTs = Date.now() + slot;
          let postWorldMs = Number(gen.world_time_ms) || getWorldClock().world_ms;
          if (isOlder) {
            histCursorTs -= (18 + Math.floor(Math.random() * 54)) * 3600 * 1000;
            postTs = histCursorTs;
            if (postWorldMs >= histWorldMs) {
              histWorldMs -= (18 + Math.floor(Math.random() * 54)) * 3600 * 1000;
              postWorldMs = histWorldMs;
            } else {
              histWorldMs = postWorldMs;
            }
          }
          db.prepare(
            `INSERT INTO x_posts (id, character_id, is_alt, author_name, handle, verified, content, topic, has_photo, scene_tags, outfit_mode, v5_shot_json, image_url, likes, reposts, views, liked_by_user, reposted_by_user, created_at, world_time_ms)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, 0, 0, ?, ?)`
          ).run(
            pid, c.id, useAlt ? 1 : 0, useAlt ? c.x_alt_display_name || c.name : c.x_display_name || c.name,
            useAlt ? c.x_alt_handle : (c.x_handle || `@${c.id}`), !useAlt && c.x_verified ? 1 : 0,
            gen.content, gen.topic, gen.has_photo ? 1 : 0, gen.scene_tags, gen.outfit_mode,
            Array.isArray(gen.cast) ? JSON.stringify({ cast: gen.cast }) : '',
            Math.floor(120 + Math.random() * 2800), Math.floor(10 + Math.random() * 240), Math.floor(4000 + Math.random() * 75000), postTs, postWorldMs
          );
          created.push(db.prepare('SELECT * FROM x_posts WHERE id = ?').get(pid));
          if (!isOlder) {
            recordCharacterMemory({
              characterId: c.id,
              source: 'x',
              kind: 'social_post',
              summary: `我在 X ${useAlt ? '隐秘小号' : '主号'}发了一条动态：「${gen.content.slice(0, 85)}」`,
              importance: 2,
              worldTimeMs: postWorldMs,
            });
          }
        }
        const nextCount = existingCount + created.length;
        return res.json({
          ok: true,
          created,
          reached_cap: nextCount >= baseCap,
          profile_total: Math.max(baseCap, nextCount),
          current_count: nextCount,
          has_more_older: nextCount < baseCap,
        });
      }
      return res.json({ ok: true, created });
    }

    // General timeline refresh: 3 posts in parallel with distinct creative seeds + optional universal semantic search!
    const matchedX = query
      ? (await selectMatchingCharactersWithAi(xChars, query)).sort(() => Math.random() - 0.5)
      : [];
    const shuffled = query ? [...matchedX] : [...xChars].sort(() => Math.random() - 0.5);
    const slotPlans = Array.from({ length: count }, (_, slot) => {
      const useStranger = query
        ? !shuffled.length || (count >= 3 && slot === count - 1) || Math.random() < 0.35
        : !shuffled.length || (slot === count - 1 ? Math.random() < 0.65 : Math.random() < 0.35);
      if (useStranger) return { type: 'stranger', slot, seed: '' };
      return { type: 'cast', char: shuffled.shift(), slot, seed: '' };
    });

    const settled = await Promise.allSettled(
      slotPlans.map(async plan => {
        if (plan.type === 'stranger') {
          const { stubCharacter, post } = await generateAmbientPostAndStub('x', query, plan.seed);
          return { ...plan, stubCharacter, post };
        }
        const c = plan.char;
        const useAlt = !c.x_handle || (Boolean(c.x_alt_handle) && Math.random() < 0.35);
        const recent = db.prepare('SELECT content FROM x_posts WHERE character_id = ? ORDER BY COALESCE(NULLIF(world_time_ms, 0), created_at) DESC LIMIT 6').all(c.id).map(r => r.content);
        const gen = await generateXPostForCharacter(c, useAlt, recent, query, plan.seed);
        return { ...plan, c, useAlt, gen };
      })
    );

    for (const r of settled) {
      if (r.status !== 'fulfilled') continue;
      const item = r.value;
      if (item.type === 'stranger') {
        const { stubCharacter, post, slot } = item;
        const cid = `char_amb_${uuidv4().slice(0, 8)}`;
        const saved = upsertCharacter({ ...stubCharacter, id: cid });
        const pid = uuidv4();
        const postContent = String(post.content || '路过一家灯很暖的小店，随手拍了一张。');
        const ambWorldMs = Number(post.world_time_ms) || resolvePostWorldTimeMs(post.posted_at_iso, { fallbackOffsetMin: 15 + slot * 20 });
        db.prepare(
          `INSERT INTO x_posts (id, character_id, is_alt, author_name, handle, verified, content, topic, has_photo, scene_tags, outfit_mode, v5_shot_json, image_url, likes, reposts, views, liked_by_user, reposted_by_user, created_at, world_time_ms)
           VALUES (?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, 0, 0, ?, ?)`
        ).run(
          pid, saved.id, saved.x_display_name || saved.name, saved.x_handle || `@${cid}`, saved.x_verified ? 1 : 0,
          postContent, String(post.topic || (query ? query.slice(0, 12) : '东京日常')),
          post.has_photo === false ? 0 : 1, String(post.scene_tags || 'candid tokyo night selfie, upper body'),
          ['everyday', 'private', 'glam', 'custom', 'scenery'].includes(post.outfit_mode) ? post.outfit_mode : 'everyday',
          Array.isArray(post.cast) ? JSON.stringify({ cast: post.cast }) : '',
          Math.floor(90 + Math.random() * 2600), Math.floor(8 + Math.random() * 220), Math.floor(3000 + Math.random() * 68000), Date.now() + slot, ambWorldMs
        );
        created.push(db.prepare('SELECT * FROM x_posts WHERE id = ?').get(pid));
        recordCharacterMemory({
          characterId: saved.id,
          source: 'x',
          kind: 'social_post',
          summary: `我在 X 主号发了一条动态：「${postContent.slice(0, 85)}」`,
          importance: 2,
          worldTimeMs: ambWorldMs,
        });
      } else {
        const { c, useAlt, gen, slot } = item;
        const pid = uuidv4();
        const castWorldMs = Number(gen.world_time_ms) || getWorldClock().world_ms;
        db.prepare(
          `INSERT INTO x_posts (id, character_id, is_alt, author_name, handle, verified, content, topic, has_photo, scene_tags, outfit_mode, v5_shot_json, image_url, likes, reposts, views, liked_by_user, reposted_by_user, created_at, world_time_ms)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, 0, 0, ?, ?)`
        ).run(
          pid, c.id, useAlt ? 1 : 0, useAlt ? c.x_alt_display_name || c.name : c.x_display_name || c.name,
          useAlt ? c.x_alt_handle : c.x_handle, !useAlt && c.x_verified ? 1 : 0,
          gen.content, gen.topic, gen.has_photo ? 1 : 0, gen.scene_tags, gen.outfit_mode,
          Array.isArray(gen.cast) ? JSON.stringify({ cast: gen.cast }) : '',
          useAlt ? Math.floor(15 + Math.random() * 60) : Math.floor(120 + Math.random() * 3200),
          useAlt ? Math.floor(1 + Math.random() * 6) : Math.floor(10 + Math.random() * 280),
          useAlt ? Math.floor(400 + Math.random() * 1800) : Math.floor(5000 + Math.random() * 90000),
          Date.now() + slot, castWorldMs
        );
        created.push(db.prepare('SELECT * FROM x_posts WHERE id = ?').get(pid));
        recordCharacterMemory({
          characterId: c.id,
          source: 'x',
          kind: 'social_post',
          summary: `我在 X ${useAlt ? '隐秘小号' : '主号'}发了一条动态：「${gen.content.slice(0, 85)}」`,
          importance: 2,
          worldTimeMs: castWorldMs,
        });
      }
    }
    res.json({ ok: true, created });
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
});

postWithAsyncJob('/api/x/posts/:id/render', 'x_render', async (req, res) => {
  try {
    const p = db.prepare('SELECT * FROM x_posts WHERE id = ?').get(req.params.id);
    if (!p) return res.status(404).json({ ok: false, error: 'Post not found' });
    const xCtx = [
      p.content ? `X 推文正文：${p.content}` : '',
      p.topic ? `话题标签：${p.topic}` : '',
    ].filter(Boolean).join('\n');
    const { promise } = enqueueNaiRender({
      characterId: p.character_id || '',
      appSource: 'x',
      refId: p.id,
      title: `${p.author_name} · X配图`,
      outfitMode: req.body?.outfit_mode || p.outfit_mode || 'everyday',
      sceneTags: req.body?.scene_tags || p.scene_tags || 'candid smartphone photo in Tokyo, natural lighting',
      contextText: xCtx,
      preplannedShot: req.body?.scene_tags ? null : parseShotJson(p.v5_shot_json),
      onShotPlanned: plan => {
        db.prepare('UPDATE x_posts SET v5_shot_json = ? WHERE id = ?').run(JSON.stringify(plan), p.id);
      },
      onComplete: r => {
        db.prepare('UPDATE x_posts SET image_url = ?, has_photo = 1 WHERE id = ?').run(r.fileUrl, p.id);
      },
    });
    const result = await promise;
    res.json({ ok: true, ...result, post: db.prepare('SELECT * FROM x_posts WHERE id = ?').get(p.id) });
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
});

// ═══ APP 3: ONLYFANS ═══
app.get('/api/of/feed', (req, res) => {
  const charId = String(req.query.character_id || '').trim();
  const handle = String(req.query.handle || '').trim().toLowerCase();
  const q = String(req.query.q || req.query.query || '').trim().toLowerCase();
  const limit = Math.max(1, Math.min(120, Number(req.query.limit) || 60));
  const activeChars = listActiveCharacters();
  const activeCharMap = new Map(activeChars.map(c => [c.id, c]));
  const creators = activeChars.filter(c => c.apps_enabled?.onlyfans);
  let posts = charId
    ? db.prepare('SELECT * FROM of_posts WHERE character_id = ? ORDER BY COALESCE(NULLIF(world_time_ms, 0), created_at) DESC, created_at DESC LIMIT 300').all(charId)
    : db
        .prepare(
          'SELECT p.* FROM of_posts p JOIN characters ch ON p.character_id = ch.id WHERE COALESCE(ch.is_enabled, 1) = 1 ORDER BY COALESCE(NULLIF(p.world_time_ms, 0), p.created_at) DESC, p.created_at DESC LIMIT 500'
        )
        .all();
  const parseOfGallery = p => {
    let arr = [];
    try {
      const parsed = JSON.parse(p.gallery_json || '[]');
      if (Array.isArray(parsed)) arr = parsed.filter(x => x && x.url);
    } catch {}
    if (!arr.length && p.image_url) {
      arr = [{ url: p.image_url, angle_label: '封面', scene_tags: p.scene_tags || '', created_at: p.created_at || 0 }];
    }
    return arr;
  };
  const parseOfPending = p => {
    try {
      const parsed = JSON.parse(p.pending_shots_json || '[]');
      return Array.isArray(parsed) ? parsed.filter(x => x && x.scene_tags) : [];
    } catch {
      return [];
    }
  };
  let enriched = posts.map(p => {
    const c = activeCharMap.get(p.character_id) || getCharacter(p.character_id);
    const gallery = parseOfGallery(p);
    const pending = parseOfPending(p);
    return {
      ...p,
      gallery,
      pending_shots_count: pending.length,
      is_ppv: Boolean(p.is_ppv),
      unlocked: Boolean(p.unlocked || c?.of_subscribed),
      liked_by_user: Boolean(p.liked_by_user),
      creator_name: c?.name || '',
      creator_handle: c?.of_handle || '',
      creator_avatar: c?.avatar_url || '',
      creator_cup: c?.cup_size || '',
      creator_bwh: c ? `${c.bust_cm}-${c.waist_cm}-${c.hip_cm}` : '',
      _ward: c?.tokyo_ward || '',
      _occ: c?.occupation || '',
    };
  });
  if (handle) {
    enriched = enriched.filter(p => String(p.creator_handle || '').toLowerCase() === handle);
  }
  if (q) {
    enriched = enriched.filter(p =>
      `${p.caption} ${p.creator_name} ${p.creator_handle} ${p.creator_cup} ${p._ward} ${p._occ}`.toLowerCase().includes(q)
    );
  }
  const capped = enriched.slice(0, limit).map(({ _ward, _occ, ...rest }) => rest);
  let profileTotal = 0;
  let currentCount = capped.length;
  let hasMoreOlder = false;
  if (charId) {
    const baseCap = getCreatorArchiveCap(charId, 'onlyfans');
    currentCount = db.prepare('SELECT COUNT(*) as c FROM of_posts WHERE character_id = ?').get(charId).c;
    profileTotal = Math.max(baseCap, currentCount);
    hasMoreOlder = currentCount < baseCap;
  }
  res.json({
    ok: true,
    creators: creators.map(withExpandState),
    posts: capped,
    profile_total: profileTotal,
    current_count: currentCount,
    has_more_older: hasMoreOlder,
  });
});

app.post('/api/of/:charId/subscribe', (req, res) => {
  const c = getCharacter(req.params.charId);
  if (!c) return res.status(404).json({ ok: false, error: 'Creator not found' });
  const next = c.of_subscribed ? 0 : 1;
  db.prepare('UPDATE characters SET of_subscribed = ?, updated_at = ? WHERE id = ?').run(
    next, Date.now(), c.id
  );
  if (next === 1) {
    recordCharacterMemory({
      characterId: c.id,
      source: 'onlyfans',
      kind: 'event',
      summary: `${getUserMemoryLabel()}付费订阅了我的 OnlyFans 专属会员频道`,
      importance: 4,
    });
  }
  res.json({ ok: true, of_subscribed: Boolean(next), character: getCharacter(c.id) });
});

app.post('/api/of/posts/:id/unlock', (req, res) => {
  const p = db.prepare('SELECT * FROM of_posts WHERE id = ?').get(req.params.id);
  if (!p) return res.status(404).json({ ok: false, error: 'Post not found' });
  db.prepare('UPDATE of_posts SET unlocked = 1 WHERE id = ?').run(p.id);
  if (p.character_id) {
    recordCharacterMemory({
      characterId: p.character_id,
      source: 'onlyfans',
      kind: 'event',
      summary: `${getUserMemoryLabel()}付费解锁了我的 OnlyFans PPV 写真：「${String(p.caption || '').slice(0, 65)}」`,
      importance: 4,
    });
  }
  res.json({ ok: true, unlocked: true });
});

app.post('/api/of/posts/:id/like', (req, res) => {
  const p = db.prepare('SELECT * FROM of_posts WHERE id = ?').get(req.params.id);
  if (!p) return res.status(404).json({ ok: false, error: 'Post not found' });
  const next = p.liked_by_user ? 0 : 1;
  const likes = Math.max(0, p.likes + (next ? 1 : -1));
  db.prepare('UPDATE of_posts SET liked_by_user = ?, likes = ? WHERE id = ?').run(next, likes, p.id);
  res.json({ ok: true, liked_by_user: Boolean(next), likes });
});

postWithAsyncJob('/api/of/posts/:id/render', 'of_render', async (req, res) => {
  try {
    const p = db.prepare('SELECT * FROM of_posts WHERE id = ?').get(req.params.id);
    if (!p) return res.status(404).json({ ok: false, error: 'Post not found' });
    const c = getCharacter(p.character_id);
    const { promise } = enqueueNaiRender({
      characterId: p.character_id,
      appSource: 'onlyfans',
      refId: p.id,
      title: `${c?.name || ''} · OnlyFans写真`,
      outfitMode: req.body?.outfit_mode || p.outfit_mode || 'private',
      sceneTags: req.body?.scene_tags || p.scene_tags || 'intimate luxury boudoir photo, soft bedside light, alluring gaze',
      contextText: p.caption ? `OnlyFans 18+ 动态文案：${p.caption}` : '',
      preplannedShot: req.body?.scene_tags ? null : parseShotJson(p.v5_shot_json),
      onShotPlanned: plan => {
        db.prepare('UPDATE of_posts SET v5_shot_json = ? WHERE id = ?').run(JSON.stringify(plan), p.id);
      },
      nsfw: true,
      onComplete: r => {
        let gal = [];
        try {
          const parsed = JSON.parse(p.gallery_json || '[]');
          if (Array.isArray(parsed)) gal = parsed.filter(x => x && x.url);
        } catch {}
        if (!gal.length) {
          gal = [{ url: r.fileUrl, angle_label: '封面', scene_tags: p.scene_tags || '', created_at: Date.now() }];
        } else {
          gal[0] = { ...gal[0], url: r.fileUrl };
        }
        db.prepare('UPDATE of_posts SET image_url = ?, gallery_json = ?, unlocked = 1 WHERE id = ?').run(
          r.fileUrl,
          JSON.stringify(gal),
          p.id
        );
      },
    });
    const result = await promise;
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
});

postWithAsyncJob('/api/of/posts/:id/continue', 'of_continue', async (req, res) => {
  try {
    const p = db.prepare('SELECT * FROM of_posts WHERE id = ?').get(req.params.id);
    if (!p) return res.status(404).json({ ok: false, error: 'Post not found' });
    const c = getCharacter(p.character_id);
    if (!c) return res.status(404).json({ ok: false, error: 'Character not found' });

    let gallery = [];
    try {
      const parsed = JSON.parse(p.gallery_json || '[]');
      if (Array.isArray(parsed)) gallery = parsed.filter(x => x && x.url);
    } catch {}
    if (!gallery.length && p.image_url) {
      gallery = [{ url: p.image_url, angle_label: '封面', scene_tags: p.scene_tags || '', created_at: p.created_at || Date.now() }];
    }

    let pendingShots = [];
    try {
      const parsed = JSON.parse(p.pending_shots_json || '[]');
      if (Array.isArray(parsed)) pendingShots = parsed.filter(x => x && x.scene_tags);
    } catch {}

    const customHint = String(req.body?.hint || '').trim();
    let plannedNewBatch = false;
    let nextShot = null;

    if (!customHint && pendingShots.length > 0) {
      nextShot = pendingShots.shift();
    } else {
      const batch = await planOfSetContinuationShots(c, p, gallery, customHint);
      plannedNewBatch = true;
      nextShot = batch.shift();
      if (batch.length > 0) {
        pendingShots = customHint ? [...batch, ...pendingShots].slice(0, 6) : batch;
      }
    }

    if (!nextShot || !nextShot.scene_tags) {
      return res.status(500).json({ ok: false, error: '未能规划下一张续拍分镜' });
    }

    // Persist remaining pending queue immediately
    db.prepare('UPDATE of_posts SET pending_shots_json = ? WHERE id = ?').run(JSON.stringify(pendingShots), p.id);

    const shotNum = gallery.length + 1;
    const { promise } = enqueueNaiRender({
      characterId: p.character_id,
      appSource: 'onlyfans',
      refId: p.id,
      title: `${c.name || ''} · OnlyFans套图 #${shotNum}`,
      outfitMode: nextShot.outfit_mode || p.outfit_mode || 'custom',
      sceneTags: nextShot.scene_tags,
      contextText: p.caption ? `OnlyFans 18+ 套图第 ${shotNum} 张（${nextShot.angle_label || ''}）：${p.caption}` : '',
      nsfw: true,
      onComplete: r => {
        const latestRow = db.prepare('SELECT gallery_json, image_url, scene_tags, created_at FROM of_posts WHERE id = ?').get(p.id);
        let curGal = [];
        try {
          const parsed = JSON.parse(latestRow?.gallery_json || '[]');
          if (Array.isArray(parsed)) curGal = parsed.filter(x => x && x.url);
        } catch {}
        if (!curGal.length && latestRow?.image_url) {
          curGal = [{ url: latestRow.image_url, angle_label: '封面', scene_tags: latestRow.scene_tags || '', created_at: latestRow.created_at || Date.now() }];
        }
        curGal.push({
          url: r.fileUrl,
          angle_label: nextShot.angle_label || `第 ${curGal.length + 1} 张`,
          scene_tags: nextShot.scene_tags,
          created_at: Date.now(),
        });
        const coverUrl = latestRow?.image_url || r.fileUrl;
        db.prepare('UPDATE of_posts SET image_url = ?, gallery_json = ?, unlocked = 1 WHERE id = ?').run(
          coverUrl,
          JSON.stringify(curGal),
          p.id
        );
      },
    });
    const result = await promise;
    const finalRow = db.prepare('SELECT gallery_json, pending_shots_json FROM of_posts WHERE id = ?').get(p.id);
    let finalGallery = [];
    let finalPending = [];
    try { finalGallery = JSON.parse(finalRow?.gallery_json || '[]'); } catch {}
    try { finalPending = JSON.parse(finalRow?.pending_shots_json || '[]'); } catch {}

    res.json({
      ok: true,
      ...result,
      gallery: finalGallery,
      pending_shots_count: finalPending.length,
      planned_new_batch: plannedNewBatch,
      angle_label: nextShot.angle_label || '',
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
});

postWithAsyncJob('/api/of/:charId/refresh', 'of_refresh', async (req, res) => {
  try {
    const isAll = req.params.charId === 'all';
    const mode = String(req.body?.mode || 'newer').trim().toLowerCase();
    const isOlder = mode === 'older' && !isAll;
    const query = !isAll ? '' : String(req.body?.query || '').trim();
    const ofCreators = listActiveCharacters().filter(c => c.apps_enabled?.onlyfans);
    const reqCount = Number(req.body?.count);
    const defaultCount = isAll ? 3 : 2;
    let count = Math.max(1, Math.min(5, Number.isFinite(reqCount) && reqCount > 0 ? Math.round(reqCount) : defaultCount));

    const matchedOf = query
      ? (await selectMatchingCharactersWithAi(ofCreators, query)).sort(() => Math.random() - 0.5)
      : [];
    const shuffled = query ? [...matchedOf] : [...ofCreators].sort(() => Math.random() - 0.5);
    const targetChar = isAll ? null : getCharacter(req.params.charId);
    if (!isAll && !targetChar) return res.status(404).json({ ok: false, error: 'Creator not found' });

    let baseCap = 0;
    let existingCount = 0;
    let histCursorTs = Date.now();
    let histWorldMs = getWorldClock().world_ms;
    if (!isAll && targetChar) {
      baseCap = getCreatorArchiveCap(targetChar.id, 'onlyfans');
      existingCount = db.prepare('SELECT COUNT(*) as c FROM of_posts WHERE character_id = ?').get(targetChar.id).c;
      if (isOlder && existingCount >= baseCap) {
        return res.json({
          ok: true,
          post: null,
          posts: [],
          created: [],
          reached_cap: true,
          profile_total: Math.max(baseCap, existingCount),
          current_count: existingCount,
          has_more_older: false,
        });
      }
      if (isOlder) count = Math.min(count, Math.max(1, baseCap - existingCount));
      const oldestRow = db.prepare('SELECT MIN(created_at) as m, MIN(NULLIF(world_time_ms, 0)) as wm FROM of_posts WHERE character_id = ?').get(targetChar.id);
      histCursorTs = Number(oldestRow?.m) || Date.now();
      histWorldMs = Number(oldestRow?.wm) || getWorldClock().world_ms;
    }

    const slotPlans = Array.from({ length: count }, (_, slot) => {
      if (!isAll) return { type: 'cast', char: targetChar, slot, seed: '' };
      const useStranger = query
        ? !shuffled.length || (count >= 3 && slot === count - 1) || Math.random() < 0.35
        : !shuffled.length || (slot === count - 1 ? Math.random() < 0.65 : Math.random() < 0.35);
      if (useStranger) return { type: 'stranger', slot, seed: '' };
      return { type: 'cast', char: shuffled.shift(), slot, seed: '' };
    });

    const settled = await Promise.allSettled(
      slotPlans.map(async plan => {
        if (plan.type === 'stranger') {
          const { stubCharacter, post } = await generateAmbientPostAndStub('onlyfans', query, plan.seed);
          return { ...plan, stubCharacter, post };
        }
        const gen = await generateOfPostForCharacter(plan.char, query, plan.seed, { isOlder, beforeWorldMs: isOlder ? histWorldMs - plan.slot * 86_400_000 : 0 });
        return { ...plan, gen };
      })
    );

    const created = [];
    for (const r of settled) {
      if (r.status !== 'fulfilled') continue;
      const item = r.value;
      let c;
      let gen;
      if (item.type === 'stranger') {
        const cid = `char_amb_${uuidv4().slice(0, 8)}`;
        c = upsertCharacter({ ...item.stubCharacter, id: cid });
        const post = item.post || {};
        gen = {
          caption: String(post.caption || '今晚新拍的私密福利，解锁看完整版~'),
          is_ppv: Boolean(post.is_ppv),
          ppv_price_usd: post.is_ppv ? Math.max(5, Math.min(50, Number(post.ppv_price_usd) || 18)) : 0,
          outfit_mode: ['private', 'glam', 'custom'].includes(post.outfit_mode) ? post.outfit_mode : 'private',
          scene_tags: String(post.scene_tags || 'nsfw, erotic boudoir pose on bed, sheer lingerie, flushed gaze at camera'),
          world_time_ms: Number(post.world_time_ms) || resolvePostWorldTimeMs(post.posted_at_iso, { fallbackOffsetMin: 20 + item.slot * 25 }),
        };
      } else {
        c = item.char;
        gen = item.gen;
      }

      const pid = uuidv4();
      let postTs = Date.now() + item.slot;
      let postWorldMs = Number(gen.world_time_ms) || getWorldClock().world_ms;
      if (isOlder) {
        histCursorTs -= (20 + Math.floor(Math.random() * 60)) * 3600 * 1000;
        postTs = histCursorTs;
        if (postWorldMs >= histWorldMs) {
          histWorldMs -= (20 + Math.floor(Math.random() * 60)) * 3600 * 1000;
          postWorldMs = histWorldMs;
        } else {
          histWorldMs = postWorldMs;
        }
      }
      db.prepare(
        `INSERT INTO of_posts (id, character_id, caption, is_ppv, ppv_price_usd, unlocked, scene_tags, outfit_mode, v5_shot_json, image_url, likes, liked_by_user, tips_usd, created_at, world_time_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, 0, 0, ?, ?)`
      ).run(
        pid, c.id, gen.caption, gen.is_ppv ? 1 : 0, gen.ppv_price_usd,
        gen.is_ppv && !c.of_subscribed ? 0 : 1, gen.scene_tags, gen.outfit_mode,
        Array.isArray(gen.cast) ? JSON.stringify({ cast: gen.cast }) : '',
        Math.floor(200 + Math.random() * 1400), postTs, postWorldMs
      );
      created.push(db.prepare('SELECT * FROM of_posts WHERE id = ?').get(pid));
      if (!isOlder) {
        recordCharacterMemory({
          characterId: c.id,
          source: 'onlyfans',
          kind: 'social_post',
          summary: `我在 OnlyFans 发布了一组新写真${gen.is_ppv ? `（PPV $${gen.ppv_price_usd}）` : ''}：「${gen.caption.slice(0, 80)}」`,
          importance: 2,
          worldTimeMs: postWorldMs,
        });
      }
    }

    const nextCount = existingCount + created.length;
    res.json({
      ok: true,
      post: created[0] || null,
      posts: created,
      created,
      reached_cap: !isAll && baseCap > 0 ? nextCount >= baseCap : false,
      profile_total: !isAll && baseCap > 0 ? Math.max(baseCap, nextCount) : 0,
      current_count: !isAll ? nextCount : created.length,
      has_more_older: !isAll && baseCap > 0 ? nextCount < baseCap : false,
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
});

// ═══ APP 4: PRONHUB ═══
app.get('/api/phub/videos', (req, res) => {
  const category = req.query.category || '';
  const charId = String(req.query.character_id || '').trim();
  const channel = String(req.query.channel || '').trim().toLowerCase();
  const q = String(req.query.q || req.query.query || '').trim().toLowerCase();
  const defaultLimit = charId || channel ? 60 : 80;
  const limit = Math.max(1, Math.min(120, Number(req.query.limit) || defaultLimit));
  const allCharMap = new Map(listCharacters().map(c => [c.id, c]));
  const activeCharMap = new Map(listActiveCharacters().map(c => [c.id, c]));
  let videos = charId
    ? db
        .prepare('SELECT * FROM phub_videos WHERE character_id = ? OR co_character_ids LIKE ? ORDER BY COALESCE(NULLIF(world_time_ms, 0), created_at) DESC, created_at DESC LIMIT 300')
        .all(charId, `%"${charId}"%`)
    : db
        .prepare(
          'SELECT v.* FROM phub_videos v JOIN characters ch ON v.character_id = ch.id WHERE COALESCE(ch.is_enabled, 1) = 1 ORDER BY COALESCE(NULLIF(v.world_time_ms, 0), v.created_at) DESC, v.created_at DESC LIMIT 500'
        )
        .all();
  if (category && category !== '全部') {
    videos = videos.filter(v => v.category === category);
  }
  if (channel) {
    videos = videos.filter(v => String(v.channel_name || '').toLowerCase() === channel);
  }
  const charMap = charId || channel ? allCharMap : activeCharMap;
  if (q) {
    videos = videos.filter(v => {
      const c = charMap.get(v.character_id);
      let tags = [];
      try { tags = JSON.parse(v.tags); } catch {}
      const hay = `${v.title} ${v.description} ${v.channel_name} ${c?.name || ''} ${c?.occupation || ''} ${c?.tokyo_ward || ''} ${c?.cup_size || ''} ${v.category} ${(tags || []).join(' ')}`.toLowerCase();
      return hay.includes(q);
    });
  }
  const allActiveChars = [...activeCharMap.values()];
  const allVidRefs = db.prepare('SELECT character_id, co_character_ids, created_at FROM phub_videos').all();
  const countByChar = new Map();
  const bumpCharCount = (cid, ts) => {
    if (!cid) return;
    const prev = countByChar.get(cid) || { cnt: 0, last_ts: 0 };
    countByChar.set(cid, { cnt: prev.cnt + 1, last_ts: Math.max(prev.last_ts, Number(ts) || 0) });
  };
  for (const r of allVidRefs) {
    bumpCharCount(r.character_id, r.created_at);
    if (r.co_character_ids) {
      try {
        const coIds = JSON.parse(r.co_character_ids);
        if (Array.isArray(coIds)) coIds.forEach(cid => bumpCharCount(cid, r.created_at));
      } catch {}
    }
  }

  const creators = allActiveChars
    .filter(c => Boolean(c.apps_enabled?.phub) || (countByChar.get(c.id)?.cnt || 0) > 0)
    .map(c => {
      const stat = countByChar.get(c.id) || { cnt: 0, last_ts: 0 };
      return {
        id: c.id,
        name: c.name,
        channel_name: c.phub_channel || `${c.name} Official`,
        avatar_url: c.avatar_url || '',
        cup_size: c.cup_size || '',
        age: c.age || 0,
        tokyo_ward: c.tokyo_ward || '',
        nationality: c.nationality || '',
        occupation: c.occupation || '',
        bwh: `${c.height_cm}cm · ${c.cup_size}杯 · B${c.bust_cm}/W${c.waist_cm}/H${c.hip_cm}`,
        persona: c.public_persona || '',
        subscribers: Number(c.phub_subscribers) || 0,
        video_count: stat.cnt,
        last_video_at: stat.last_ts,
      };
    })
    .sort((a, b) => (b.video_count - a.video_count) || (b.last_video_at - a.last_video_at) || (b.subscribers - a.subscribers));

  const toPhubCreatorSummary = oc => ({
    id: oc.id,
    name: oc.name,
    channel_name: oc.phub_channel || `${oc.name} Official`,
    avatar_url: oc.avatar_url || '',
    cup_size: oc.cup_size || '',
    age: oc.age || 0,
    tokyo_ward: oc.tokyo_ward || '',
    nationality: oc.nationality || '',
    occupation: oc.occupation || '',
    bwh: `${oc.height_cm}cm · ${oc.cup_size}杯 · B${oc.bust_cm}/W${oc.waist_cm}/H${oc.hip_cm}`,
    persona: oc.public_persona || '',
    subscribers: Number(oc.phub_subscribers) || 0,
    video_count: countByChar.get(oc.id)?.cnt || 0,
  });

  const detectCoCreatorsAndGuest = (v, primaryId) => {
    const found = [];
    const seen = new Set([primaryId]);
    if (v.co_character_ids) {
      try {
        const ids = JSON.parse(v.co_character_ids);
        if (Array.isArray(ids)) {
          for (const cid of ids) {
            if (!cid || seen.has(cid)) continue;
            const oc = allCharMap.get(cid);
            if (oc) {
              seen.add(cid);
              found.push(toPhubCreatorSummary(oc));
            }
          }
        }
      } catch {}
    }
    let castArr = [];
    let castStr = '';
    if (v.v5_shot_json) {
      try {
        const sj = JSON.parse(v.v5_shot_json);
        if (Array.isArray(sj?.cast)) {
          castArr = sj.cast.map(x => String(x || ''));
          castStr += ' ' + castArr.join(' ');
        }
        if (Array.isArray(sj?.characters)) castStr += ' ' + sj.characters.map(x => x?.name || x?.caption || '').join(' ');
      } catch {}
    }
    const hay = `${v.title || ''} ${v.description || ''} ${v.channel_name || ''} ${castStr}`.toLowerCase();
    for (const oc of allActiveChars) {
      if (seen.has(oc.id)) continue;
      const names = [oc.name, oc.english_name, oc.phub_channel]
        .map(s => String(s || '').trim())
        .filter(s => s.length >= 2);
      if (names.some(n => hay.includes(n.toLowerCase()))) {
        seen.add(oc.id);
        found.push(toPhubCreatorSummary(oc));
      }
    }
    const anonFemaleCount = castArr.filter(x => /^female\s*:/i.test(x.trim())).length;
    const hasAmateurGuest = anonFemaleCount > found.length;
    return { coCreators: found, hasAmateurGuest };
  };

  const enriched = videos.slice(0, limit).map(v => {
    const c = charMap.get(v.character_id);
    const cmts = db.prepare('SELECT * FROM phub_comments WHERE video_id = ? ORDER BY COALESCE(NULLIF(world_time_ms, 0), created_at) ASC, created_at ASC').all(v.id);
    let tags = [];
    try { tags = JSON.parse(v.tags); } catch {}
    const { coCreators, hasAmateurGuest } = detectCoCreatorsAndGuest(v, v.character_id);
    return {
      ...v,
      tags,
      bookmarked: Boolean(v.bookmarked),
      creator_name: c?.name || v.channel_name,
      creator_avatar: c?.avatar_url || '',
      creator_cup: c?.cup_size || '',
      creator_age: c?.age || 0,
      creator_ward: c?.tokyo_ward || '',
      creator_nationality: c?.nationality || '',
      creator_occupation: c?.occupation || '',
      creator_bwh: c ? `${c.height_cm}cm · ${c.cup_size}杯 · B${c.bust_cm}/W${c.waist_cm}/H${c.hip_cm}` : '',
      creator_persona: c?.public_persona || '',
      creator_secret: c?.secret_side || '',
      creator_source: c?.source || '',
      creator_is_expanding: expandingCharacters.has(v.character_id),
      co_creators: coCreators,
      has_amateur_guest: hasAmateurGuest,
      comments: cmts,
    };
  });
  let profileTotal = 0;
  let currentCount = enriched.length;
  let hasMoreOlder = false;
  if (charId) {
    const baseCap = getCreatorArchiveCap(charId, 'phub');
    currentCount = db
      .prepare('SELECT COUNT(*) as c FROM phub_videos WHERE character_id = ? OR co_character_ids LIKE ?')
      .get(charId, `%"${charId}"%`).c;
    profileTotal = Math.max(baseCap, currentCount);
    hasMoreOlder = currentCount < baseCap;
  }
  res.json({ ok: true, videos: enriched, creators, profile_total: profileTotal, current_count: currentCount, has_more_older: hasMoreOlder });
});

postWithAsyncJob('/api/phub/videos/:id/render', 'phub_render', async (req, res) => {
  try {
    const v = db.prepare('SELECT * FROM phub_videos WHERE id = ?').get(req.params.id);
    if (!v) return res.status(404).json({ ok: false, error: 'Video not found' });
    const c = getCharacter(v.character_id);
    const phubCtx = [
      v.title ? `PornHub 18+ 视频标题：${v.title}` : '',
      v.category ? `分类：${v.category}` : '',
      v.tags ? `标签：${v.tags}` : '',
      v.description ? `视频简介：${v.description}` : '',
    ].filter(Boolean).join('\n');
    const { promise } = enqueueNaiRender({
      characterId: v.character_id,
      appSource: 'phub',
      refId: v.id,
      title: `${c?.name || v.channel_name} · 视频16:9封面`,
      outfitMode: req.body?.outfit_mode || v.outfit_mode || 'glam',
      sceneTags: req.body?.scene_tags || v.scene_tags || 'cinematic widescreen 16:9 still, seductive gaze at camera, studio spotlight',
      contextText: phubCtx,
      preplannedShot: req.body?.scene_tags ? null : parseShotJson(v.v5_shot_json),
      onShotPlanned: plan => {
        db.prepare('UPDATE phub_videos SET v5_shot_json = ? WHERE id = ?').run(JSON.stringify(plan), v.id);
      },
      width: 1216,
      height: 832,
      nsfw: true,
      onComplete: r => {
        db.prepare('UPDATE phub_videos SET thumbnail_url = ? WHERE id = ?').run(r.fileUrl, v.id);
      },
    });
    const result = await promise;
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
});

app.post('/api/phub/videos/:id/comments/refresh', async (req, res) => {
  try {
    const v = db.prepare('SELECT * FROM phub_videos WHERE id = ?').get(req.params.id);
    if (!v) return res.status(404).json({ ok: false, error: 'Video not found' });
    const gen = await generatePhubCommentsForVideo(v);
    let t = Date.now();
    const nowWorldMs = getWorldClock().world_ms;
    for (const c of gen) {
      db.prepare('INSERT INTO phub_comments (id, video_id, author_name, content, likes, created_at, world_time_ms) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
        uuidv4(), v.id, c.author_name, c.content, c.likes, t++, Number(c.world_time_ms) || nowWorldMs
      );
    }
    res.json({
      ok: true,
      comments: db.prepare('SELECT * FROM phub_comments WHERE video_id = ? ORDER BY COALESCE(NULLIF(world_time_ms, 0), created_at) ASC, created_at ASC').all(v.id),
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
});

postWithAsyncJob('/api/phub/refresh', 'phub_refresh', async (req, res) => {
  try {
    const creators = listActiveCharacters().filter(c => c.apps_enabled?.phub);
    const forcedId = String(req.body?.character_id || '').trim();
    const mode = String(req.body?.mode || 'newer').trim().toLowerCase();
    const isOlder = mode === 'older' && Boolean(forcedId);
    const query = forcedId ? '' : String(req.body?.query || '').trim();
    const autoRender = req.body?.auto_render === true;
    let count = forcedId
      ? Math.max(1, Math.min(3, Number(req.body?.count) || 2))
      : Math.max(1, Math.min(5, Number(req.body?.count) || 3));

    const created = [];
    const baseTs = Date.now();

    const targetList = forcedId ? [creators.find(x => x.id === forcedId) || getCharacter(forcedId)].filter(Boolean) : creators;
    if (forcedId && targetList.length === 0) {
      return res.json({ ok: true, video: null, videos: [] });
    }

    let baseCap = 0;
    let existingCount = 0;
    let histCursorTs = baseTs;
    let histWorldMs = getWorldClock().world_ms;
    if (forcedId && targetList[0]) {
      baseCap = getCreatorArchiveCap(targetList[0].id, 'phub');
      existingCount = db.prepare('SELECT COUNT(*) as c FROM phub_videos WHERE character_id = ?').get(targetList[0].id).c;
      if (isOlder && existingCount >= baseCap) {
        return res.json({
          ok: true,
          video: null,
          videos: [],
          queued_render_ids: [],
          reached_cap: true,
          profile_total: Math.max(baseCap, existingCount),
          current_count: existingCount,
          has_more_older: false,
        });
      }
      if (isOlder) count = Math.min(count, Math.max(1, baseCap - existingCount));
      const oldestRow = db.prepare('SELECT MIN(created_at) as m, MIN(NULLIF(world_time_ms, 0)) as wm FROM phub_videos WHERE character_id = ?').get(targetList[0].id);
      histCursorTs = Number(oldestRow?.m) || baseTs;
      histWorldMs = Number(oldestRow?.wm) || getWorldClock().world_ms;
    }

    const batch = await generatePhubBatch(targetList, count, query, { forceExisting: Boolean(forcedId), isOlder, beforeWorldMs: isOlder ? histWorldMs : 0 });
    for (let idx = 0; idx < batch.length; idx++) {
      const entry = batch[idx];
      let c;
      if (entry.mode === 'existing') {
        c = getCharacter(entry.character_id);
      }
      if (!c && entry.stubCharacter) {
        const cid = `char_amb_${uuidv4().slice(0, 8)}`;
        c = upsertCharacter({ ...entry.stubCharacter, id: cid });
      }
      if (!c) continue;
      const gen = entry.video;
      // Materialize/link any real co-starring PornHub creators (while allowing pure amateur guests to stay unlinked!)
      const coCharIds = [];
      const coCharObjs = [];
      const allActiveNow = listActiveCharacters();
      if (Array.isArray(entry.coStarNames)) {
        for (const nm of entry.coStarNames) {
          const hit = allActiveNow.find(
            x => x.id !== c.id && (x.name === nm || x.english_name === nm || x.phub_channel === nm)
          );
          if (hit && !coCharIds.includes(hit.id)) {
            coCharIds.push(hit.id);
            coCharObjs.push(hit);
          }
        }
      }
      if (Array.isArray(entry.coStarStubs)) {
        for (const cs of entry.coStarStubs) {
          const existingHit = allActiveNow.find(x => x.name === cs.name);
          if (existingHit && existingHit.id !== c.id) {
            if (!coCharIds.includes(existingHit.id)) {
              coCharIds.push(existingHit.id);
              coCharObjs.push(existingHit);
            }
          } else if (cs.name !== c.name) {
            const coCid = `char_amb_${uuidv4().slice(0, 8)}`;
            const createdCo = upsertCharacter({ ...cs, id: coCid });
            coCharIds.push(createdCo.id);
            coCharObjs.push(createdCo);
          }
        }
      }
      // Replace generic "female: ..." slots with real co-star names so NAI V5 draws their exact saved identity!
      let finalCast = Array.isArray(gen.cast) ? [...gen.cast] : null;
      if (finalCast && coCharObjs.length > 0) {
        let coIdx = 0;
        finalCast = finalCast.map(slotStr => {
          if (coIdx < coCharObjs.length && /^female\s*:/i.test(String(slotStr || '').trim())) {
            const name = coCharObjs[coIdx++].name;
            return name;
          }
          return slotStr;
        });
        while (coIdx < coCharObjs.length) {
          const name = coCharObjs[coIdx++].name;
          if (!finalCast.includes(name)) finalCast.splice(1, 0, name);
        }
        gen.cast = finalCast;
      }

      const vid = uuidv4();
      let vidTs = baseTs + (batch.length - idx);
      let vidWorldMs = Number(gen.world_time_ms) || resolvePostWorldTimeMs(gen.posted_at_iso, { fallbackOffsetMin: 45 + idx * 90 });
      if (isOlder) {
        histCursorTs -= (24 + Math.floor(Math.random() * 72)) * 3600 * 1000;
        vidTs = histCursorTs;
        if (vidWorldMs >= histWorldMs) {
          histWorldMs -= (24 + Math.floor(Math.random() * 72)) * 3600 * 1000;
          vidWorldMs = histWorldMs;
        } else {
          histWorldMs = vidWorldMs;
        }
      }
      db.prepare(
        `INSERT INTO phub_videos (id, character_id, channel_name, title, description, duration, views, rating_pct, category, tags, scene_tags, outfit_mode, v5_shot_json, co_character_ids, thumbnail_url, bookmarked, created_at, world_time_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', 0, ?, ?)`
      ).run(
        vid, c.id, c.phub_channel || `${c.name} Official`, gen.title, gen.description, gen.duration,
        Math.floor(45000 + Math.random() * 380000), 95 + Math.floor(Math.random() * 5),
        gen.category, JSON.stringify(gen.tags), gen.scene_tags, gen.outfit_mode,
        Array.isArray(gen.cast) ? JSON.stringify({ cast: gen.cast }) : '',
        JSON.stringify(coCharIds), vidTs, vidWorldMs
      );
      if (!isOlder && coCharObjs.length > 0) {
        for (const coChar of coCharObjs) {
          recordCharacterMemory({
            characterId: coChar.id,
            source: 'phub',
            kind: 'social_post',
            summary: `我与 ${c.name} 合拍并上传了一支 PornHub 联动视频：「${gen.title.slice(0, 70)}」`,
            importance: 3,
            worldTimeMs: vidWorldMs,
          });
        }
      }
      if (!isOlder) {
        recordCharacterMemory({
          characterId: c.id,
          source: 'phub',
          kind: 'social_post',
          summary: `我在 PornHub 频道上传了一支新视频：「${gen.title.slice(0, 75)}」`,
          importance: 3,
          worldTimeMs: vidWorldMs,
        });
      }
      if (entry.mode === 'existing') {
        const curStats = getIntimateStats(c);
        const hasMale = Array.isArray(gen.cast) && gen.cast.some(x => /male|boy|男/i.test(String(x)));
        if (curStats.relationship_status !== '与你交往中' && hasMale) {
          const txt = `${gen.title} ${gen.description} ${(gen.tags || []).join(' ')}`;
          const isOral = /口交|深喉|吹箫|blowjob|fellatio/i.test(txt);
          const isPaizuri = /乳交|夹胸|paizuri|titjob/i.test(txt);
          const isAnal = /肛交|后庭|anal/i.test(txt);
          const isSex = !isOral && !isPaizuri && !isAnal ? true : /后入|骑乘|抽插|内射|实战|中出|抱操|sex|pov/i.test(txt);
          applyIntimateDelta(c.id, {
            partner: 'PornHub合作男优',
            sex: isSex ? 1 : 0,
            oral: isOral ? 1 : 0,
            paizuri: isPaizuri ? 1 : 0,
            anal: isAnal ? 1 : 0,
          });
        }
      }
      created.push({ row: db.prepare('SELECT * FROM phub_videos WHERE id = ?').get(vid), char: c, gen });
    }

    // Automatically enqueue non-blocking background 16:9 thumbnail renders for every freshly generated video!
    const queuedRenderIds = [];
    if (autoRender) {
      for (const item of created) {
        const v = item.row;
        const c = item.char;
        const phubCtx = [
          v.title ? `PornHub 18+ 视频标题：${v.title}` : '',
          v.category ? `分类：${v.category}` : '',
          v.description ? `视频简介：${v.description}` : '',
        ].filter(Boolean).join('\n');
        try {
          enqueueNaiRender({
            characterId: v.character_id,
            appSource: 'phub',
            refId: v.id,
            title: `${c?.name || v.channel_name} · 视频16:9封面`,
            outfitMode: v.outfit_mode || 'custom',
            sceneTags: v.scene_tags || 'nsfw, cinematic widescreen 16:9 still, seductive gaze at camera',
            contextText: phubCtx,
            cast: Array.isArray(item.gen?.cast) ? item.gen.cast : parseShotJson(v.v5_shot_json)?.cast || null,
            width: 1216,
            height: 832,
            nsfw: true,
            onComplete: r => {
              db.prepare('UPDATE phub_videos SET thumbnail_url = ? WHERE id = ?').run(r.fileUrl, v.id);
            },
          });
          queuedRenderIds.push(v.id);
        } catch (e) {
          console.warn('[phub auto_render enqueue] failed:', e?.message || e);
        }
      }
    }

    const videos = created.map(x => x.row);
    const nextCount = existingCount + videos.length;
    res.json({
      ok: true,
      video: videos[0] || null,
      videos,
      queued_render_ids: queuedRenderIds,
      reached_cap: forcedId && baseCap > 0 ? nextCount >= baseCap : false,
      profile_total: forcedId && baseCap > 0 ? Math.max(baseCap, nextCount) : 0,
      current_count: forcedId ? nextCount : videos.length,
      has_more_older: forcedId && baseCap > 0 ? nextCount < baseCap : false,
    });
  } catch (err) {
    console.error('[POST /api/phub/refresh] failed:', err?.message || err);
    res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
});

// ═══ APP 5: SPARK DATING (约会滑卡) ═══
function ensureDatingCardAvatar(char, customSceneTags = '') {
  if (!char || char.avatar_url) return null;
  const cleanTags = String(customSceneTags || '').trim();
  return enqueueNaiRender({
    characterId: char.id,
    appSource: 'avatar',
    refId: char.id,
    title: `${char.name} · Tinder 照片`,
    outfitMode: cleanTags ? 'custom' : 'everyday',
    sceneTags:
      cleanTags ||
      'candid Tokyo lifestyle portrait, warm natural golden hour light, charming smile looking at camera, upper body, shallow depth of field',
    cast: ['self'],
    width: 832,
    height: 1216,
    nsfw: false,
    onComplete: r => {
      db.prepare('UPDATE characters SET avatar_url = ?, updated_at = ? WHERE id = ?').run(
        r.fileUrl,
        Date.now(),
        char.id
      );
    },
  });
}

app.get('/api/dating/deck', (_req, res) => {
  const all = listActiveCharacters().filter(c => c.apps_enabled?.dating);
  const deck = all.filter(c => c.dating_status === 'unseen');
  const matches = all.filter(c => c.dating_status === 'matched');
  // Automatically queue portrait renders for any unseen deck card missing a photo (deduplicated via inFlightByRef!)
  for (const c of deck.filter(x => !x.avatar_url).slice(0, 4)) {
    try {
      ensureDatingCardAvatar(c);
    } catch {}
  }
  res.json({ ok: true, deck, matches });
});

app.post('/api/dating/discover', async (req, res) => {
  const runDiscover = async (setProgress = () => {}) => {
    const count = Math.max(1, Math.min(5, Number(req.body?.count) || 4));
    const wardHint = String(req.body?.ward || '').trim();
    const customHint = String(req.body?.custom_hint || '').trim();
    setProgress('正在探索附近新面孔…');
    const batch = await generateDatingBatch(count, wardHint, customHint);
    const createdIds = [];
    const renderHandles = [];
    for (const item of batch) {
      const charId = `char_amb_${uuidv4().slice(0, 8)}`;
      const saved = upsertCharacter({ ...item.stubCharacter, id: charId, avatar_url: '' });
      createdIds.push(saved.id);
      const h = ensureDatingCardAvatar(saved, item.cardSceneTags);
      if (h) renderHandles.push(h);
    }
    if (renderHandles.length > 0) {
      await Promise.race([
        renderHandles[0].promise.catch(() => null),
        new Promise(r => setTimeout(r, 15000)),
      ]);
    }
    const created = createdIds.map(id => getCharacter(id)).filter(Boolean);
    const all = listActiveCharacters().filter(c => c.apps_enabled?.dating);
    const deck = all.filter(c => c.dating_status === 'unseen');
    const matches = all.filter(c => c.dating_status === 'matched');
    return { ok: true, count: created.length, characters: created, deck, matches };
  };
  try {
    if (req.body?.async === true) {
      const job = startAsyncJob('dating_discover', {}, runDiscover);
      return res.json({ ok: true, async: true, job_id: job.id });
    }
    res.json(await runDiscover());
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
});

app.post('/api/dating/:charId/swipe', async (req, res) => {
  try {
    const dir = req.body?.direction || 'right'; // left | nope | right | like | super
    if (dir === 'left' || dir === 'nope') {
      const c = getCharacter(req.params.charId);
      if (!c) return res.status(404).json({ ok: false, error: 'Character not found' });
      db.prepare("UPDATE characters SET dating_status = 'passed', updated_at = ? WHERE id = ?").run(Date.now(), c.id);
      return res.json({ ok: true, matched: false, character: getCharacter(c.id) });
    }
    const c = getCharacter(req.params.charId);
    if (!c) return res.status(404).json({ ok: false, error: 'Character not found' });
    // Right / Super-like -> Instant Match inside Tinder DM (does NOT automatically unlock private LINE!)
    const hadDatingMsgs = Boolean(
      db.prepare("SELECT 1 FROM line_messages WHERE character_id = ? AND COALESCE(channel, 'line') = 'dating' LIMIT 1").get(c.id)
    );
    db.prepare(
      "UPDATE characters SET dating_status = 'matched', updated_at = ? WHERE id = ?"
    ).run(Date.now(), c.id);

    recordCharacterMemory({
      characterId: c.id,
      source: 'dating',
      kind: 'event',
      summary: `我在 Tinder 上和${getUserMemoryLabel()}${dir === 'super' ? ' Super Like ' : '双向右滑'}配对成功，开启了 Tinder 站内私聊`,
      importance: 4,
    });

    res.json({ ok: true, matched: true, channel: 'dating', opener: [], opener_pending: !hadDatingMsgs, character: getCharacter(c.id) });

    // Fire-and-forget background expansion + Tinder DM opener so swiping is 10ms instant!
    void (async () => {
      try {
        const expanded = await ensureCharacterExpanded(c.id);
        if (!hadDatingMsgs && expanded) {
          const opener = await generateContextOpener(
            getCharacter(c.id) || expanded,
            dir === 'super' ? 'Tinder 约会软件（Super Like 瞬间配对）' : 'Tinder 约会软件（双向右滑配对）',
            '',
            'dating'
          );
          let t = Date.now();
          const matchWorldMs = getWorldClock().world_ms;
          for (const b of opener) {
            db.prepare(
              `INSERT INTO line_messages (id, character_id, channel, sender, content, image_url, image_caption, image_scene_tags, outfit_mode, is_read, created_at, world_time_ms)
               VALUES (?, ?, 'dating', 'ai', ?, '', '', '', 'everyday', 0, ?, ?)`
            ).run(uuidv4(), c.id, b, t++, matchWorldMs);
          }
        }
      } catch (e) {
        console.warn('[dating bg opener] failed:', e.message);
      }
    })();
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
});

app.post('/api/dating/reset-passed', (_req, res) => {
  db.prepare("UPDATE characters SET dating_status = 'unseen' WHERE dating_status = 'passed'").run();
  res.json({ ok: true });
});

const DEFAULT_VELVET_ADDRESSES = [
  '自家公寓（按定位上门）',
  '新宿 · 歌舞伎町情人旅馆',
  '涩谷 · 站前商务酒店',
  '港区 · 高层酒店套房',
];

function getVelvetAddresses() {
  const saved = getSetting('velvet_addresses', null);
  if (Array.isArray(saved)) {
    const clean = saved.map(x => String(x || '').trim()).filter(Boolean).slice(0, 12);
    if (clean.length > 0) return clean;
  }
  return DEFAULT_VELVET_ADDRESSES;
}

// ═══ APP 6: VELVET (东京私密付费约见 · 上门派遣平台) ═══
function ensureVelvetCardAvatar(char, customSceneTags = '') {
  if (!char || char.avatar_url) return null;
  const cleanTags = String(customSceneTags || '').trim();
  return enqueueNaiRender({
    characterId: char.id,
    appSource: 'avatar',
    refId: char.id,
    title: `${char.name} · Velvet 照片`,
    outfitMode: cleanTags ? 'custom' : 'everyday',
    sceneTags:
      cleanTags ||
      'alluring Tokyo evening hotel lounge portrait, chic fitted dress, subtle jewelry, warm moody lighting, looking at camera, upper body',
    cast: ['self'],
    width: 832,
    height: 1216,
    nsfw: false,
    onComplete: r => {
      db.prepare('UPDATE characters SET avatar_url = ?, updated_at = ? WHERE id = ?').run(
        r.fileUrl,
        Date.now(),
        char.id
      );
    },
  });
}

function queryVelvetListData({ ward = '', q = '' } = {}) {
  const cleanWard = String(ward || '').trim();
  const cleanQ = String(q || '').trim().toLowerCase();
  let list = listActiveCharacters()
    .filter(c => c.apps_enabled?.velvet && c.velvet_available)
    .sort((a, b) => (Number(b.created_at) || 0) - (Number(a.created_at) || 0));
  if (cleanWard && cleanWard !== '全部') {
    list = list.filter(c => String(c.tokyo_ward || '').includes(cleanWard));
  }
  if (cleanQ) {
    list = list.filter(c => {
      const velvetHay = [
        c.velvet_tier || '',
        ...(Array.isArray(c.velvet_tags) ? c.velvet_tags : []),
        c.creator_niche || '',
        c.body_notes || '',
      ]
        .join(' ')
        .toLowerCase();
      return velvetHay.includes(cleanQ) || matchesCharacterSearchQuery(c, cleanQ);
    });
  }
  for (const c of list.filter(x => !x.avatar_url).slice(0, 4)) {
    try {
      ensureVelvetCardAvatar(c);
    } catch {}
  }
  const bookings = db
    .prepare(
      `SELECT b.*, c.name as character_name, c.avatar_url as character_avatar, c.cup_size, c.tokyo_ward as home_ward
       FROM velvet_bookings b JOIN characters c ON b.character_id = c.id
       WHERE COALESCE(c.is_enabled, 1) = 1
       ORDER BY COALESCE(NULLIF(b.world_time_ms, 0), b.created_at) DESC, b.created_at DESC LIMIT 30`
    )
    .all();
  return { escorts: list, bookings, addresses: getVelvetAddresses() };
}

app.get('/api/velvet/list', (req, res) => {
  const data = queryVelvetListData({ ward: req.query.ward || '', q: req.query.q || '' });
  res.json({ ok: true, ...data });
});

app.post('/api/velvet/refresh', async (req, res) => {
  const runVelvetRefresh = async (setProgress = () => {}) => {
    const count = Math.max(1, Math.min(4, Number(req.body?.count) || 2));
    const wardHint = String(req.body?.ward || '').trim();
    const queryHint = String(req.body?.query || req.body?.custom_hint || '').trim();
    setProgress(queryHint ? `正在按「${queryHint}」物色 ${count} 位新挂牌人选…` : `正在刷新 ${count} 位 Velvet 新挂牌人选…`);
    const batch = await generateVelvetBatch(count, wardHint, queryHint);
    const createdIds = [];
    const renderHandles = [];
    for (const item of batch) {
      const charId = `char_vel_${uuidv4().slice(0, 8)}`;
      const saved = upsertCharacter({ ...item.stubCharacter, id: charId, avatar_url: '' });
      createdIds.push(saved.id);
      const h = ensureVelvetCardAvatar(saved, item.cardSceneTags);
      if (h) renderHandles.push(h);
    }
    if (renderHandles.length > 0) {
      await Promise.race([
        Promise.all(renderHandles.map(h => h.promise.catch(() => null))),
        new Promise(r => setTimeout(r, 14000)),
      ]);
    }
    const created = createdIds.map(id => getCharacter(id)).filter(Boolean);
    const data = queryVelvetListData({ ward: '', q: '' });
    return { ok: true, count: created.length, characters: created, ...data };
  };
  try {
    if (req.body?.async === true) {
      const job = startAsyncJob('velvet_refresh', {}, runVelvetRefresh);
      return res.json({ ok: true, async: true, job_id: job.id });
    }
    res.json(await runVelvetRefresh());
  } catch (err) {
    console.error('[POST /api/velvet/refresh] failed:', err?.message || err);
    res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
});

app.get('/api/velvet/addresses', (_req, res) => {
  res.json({ ok: true, addresses: getVelvetAddresses() });
});

app.put('/api/velvet/addresses', (req, res) => {
  const raw = Array.isArray(req.body?.addresses) ? req.body.addresses : [];
  const clean = [...new Set(raw.map(x => String(x || '').trim()).filter(Boolean))].slice(0, 12);
  const finalList = clean.length > 0 ? clean : DEFAULT_VELVET_ADDRESSES;
  setSetting('velvet_addresses', finalList);
  res.json({ ok: true, addresses: finalList });
});

app.post('/api/velvet/book', async (req, res) => {
  try {
    const char = getCharacter(req.body?.character_id);
    if (!char) return res.status(404).json({ ok: false, error: 'Profile not found' });
    const hours = Math.max(1, Math.min(12, Number(req.body?.duration_hours) || 2));
    const ward = String(req.body?.ward || char.tokyo_ward || '东京');
    const locationType = String(req.body?.location_type || '指定见面地点');
    const packageName = String(req.body?.package_name || '90min 标准约见');
    const notes = String(req.body?.special_notes || '').trim();
    const clientTotal = Number(req.body?.total_jpy);
    const totalJpy = Number.isFinite(clientTotal) && clientTotal > 0
      ? Math.round(clientTotal)
      : (char.velvet_rate_jpy || 25000) * hours;

    const bid = uuidv4();
    const bookWorldMs = getWorldClock().world_ms;
    db.prepare(
      `INSERT INTO velvet_bookings (id, character_id, ward, location_type, duration_hours, package_name, total_jpy, special_notes, status, created_at, world_time_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'confirmed', ?, ?)`
    ).run(bid, char.id, ward, locationType, hours, packageName, totalJpy, notes, Date.now(), bookWorldMs);

    db.prepare(
      'UPDATE characters SET velvet_booked = 1, updated_at = ? WHERE id = ?'
    ).run(Date.now(), char.id);

    recordCharacterMemory({
      characterId: char.id,
      source: 'velvet',
      kind: 'promise',
      summary: `${getUserMemoryLabel()}在 Velvet 预约了我：${ward} · ${locationType}，${hours}小时（${packageName}${notes ? `；备注：${notes}` : ''}）`,
      importance: 5,
    });
    patchCharacterState(char.id, {
      new_promise: {
        content: `Velvet 预约：${ward} ${locationType}（${hours}小时 · ${packageName}${notes ? ` · ${notes}` : ''}）`,
        world_time: '',
      },
    });

    // Return IMMEDIATELY (~10ms) so the booking dialog closes smoothly without making the user stare at "派单中..."!
    res.json({
      ok: true,
      channel: 'velvet',
      booking: db.prepare('SELECT * FROM velvet_bookings WHERE id = ?').get(bid),
      opener: [],
      opener_pending: true,
      character: getCharacter(char.id),
    });

    // Generate the character's pre-arrival Velvet in-app confirmation asynchronously in the background!
    void (async () => {
      try {
        const expanded = await ensureCharacterExpanded(char.id);
        const opener = await generateContextOpener(
          getCharacter(char.id) || expanded,
          'Velvet 预约确认',
          `用户刚刚在 Velvet 下单约见了你（见面地点：${locationType}，时长方案：${packageName}${notes ? `，定制要求/备注：${notes}` : ''}，订单金额：¥${totalJpy.toLocaleString()}）。请贴合你真实的身份处境、接单状态与说话习惯，在 Velvet 站内私信发 1~2 条接单后或出发前的确认消息。`,
          'velvet'
        );
        let t = Date.now();
        const bookWorldMs = getWorldClock().world_ms;
        for (const b of opener) {
          db.prepare(
            `INSERT INTO line_messages (id, character_id, channel, sender, content, image_url, image_caption, image_scene_tags, outfit_mode, is_read, created_at, world_time_ms)
             VALUES (?, ?, 'velvet', 'ai', ?, '', '', '', 'everyday', 0, ?, ?)`
          ).run(uuidv4(), char.id, b, t++, bookWorldMs);
        }
      } catch (e) {
        console.warn('[velvet bg opener] failed:', e.message);
      }
    })();
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
});

// ═══ APP 7: OFFLINE WORLD (线下世界 · 面对面沉浸剧场) ═══
app.get('/api/offline/sessions', (_req, res) => {
  res.json({ ok: true, sessions: listOfflineSessions(), world_clock: getWorldClock() });
});

app.get('/api/offline/sessions/:id', (req, res) => {
  const detail = getOfflineSessionDetail(req.params.id);
  if (!detail) return res.status(404).json({ ok: false, error: 'Offline session not found' });
  res.json({ ok: true, ...detail });
});

app.post('/api/offline/sessions', async (req, res) => {
  try {
    const detail = await createOfflineSession({
      characterIds: req.body?.character_ids || [],
      location: req.body?.location || '',
      title: req.body?.title || '',
      openingPrompt: req.body?.opening_prompt || '',
      startIso: req.body?.start_iso || '',
      timePreset: req.body?.time_preset || '',
      weather: req.body?.weather || '',
      async: req.body?.async === true,
      quickMode: req.body?.quick_mode === true,
      multiDayMode: req.body?.multi_day_mode === true,
      advanceDays: req.body?.advance_days,
      charDirectives: req.body?.char_directives || {},
      allowSocialPosts: req.body?.allow_social_posts !== false,
      allowProactiveLine: req.body?.allow_proactive_line !== false,
    });
    res.json({ ok: true, ...detail });
  } catch (err) {
    console.error('[POST /api/offline/sessions] failed:', err?.message || err);
    res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
});

function offlineFailure(res, err, fallback = 400) {
  res.status(err instanceof OfflineSceneConflict ? 409 : fallback).json({ ok: false, error: String(err?.message || err) });
}

app.post('/api/offline/sessions/:id/act', async (req, res) => {
  try {
    const detail = await sendOfflineTurn(req.params.id, req.body?.content || '', {
      async: req.body?.async === true,
    });
    res.json({ ok: true, ...detail });
  } catch (err) {
    console.error('[POST /api/offline/sessions/:id/act] failed:', err?.message || err);
    offlineFailure(res, err, 500);
  }
});

app.post('/api/offline/sessions/:id/stop', async (req, res) => {
  try {
    const outcome = await stopOfflineGeneration(req.params.id);
    res.json({ ok: true, ...outcome, ...(getOfflineSessionDetail(req.params.id) || {}) });
  } catch (err) {
    console.error('[POST /api/offline/sessions/:id/stop] failed:', err?.message || err);
    offlineFailure(res, err, 500);
  }
});

app.post('/api/offline/sessions/:id/settle', async (req, res) => {
  try {
    const sid = req.params.id;
    const timeMode = String(req.body?.time_mode || 'auto').trim();
    if (req.body?.async === true) {
      pruneAsyncJobs();
      const existing = [...asyncJobs.values()].find(
        j => j.kind === 'offline_settle' && j.status === 'running' && j.meta?.session_id === sid
      );
      if (existing) {
        return res.json({ ok: true, async: true, job_id: existing.id });
      }
      const job = startAsyncJob('offline_settle', { session_id: sid }, async (setProgress, runningJob) => {
        setProgress('正在通读线下剧情并推进至下次独处时间…');
        return await settleOfflineSession(sid, {
          timeMode,
          onClockReady: clock => {
            runningJob.partial = { world_clock: clock };
            setProgress('时间已更新，正在后台整理回忆…');
          },
        });
      });
      return res.json({ ok: true, async: true, job_id: job.id });
    }
    const result = await settleOfflineSession(sid, { timeMode });
    res.json(result);
  } catch (err) {
    console.error('[POST /api/offline/sessions/:id/settle] failed:', err?.message || err);
    offlineFailure(res, err, 500);
  }
});

app.delete('/api/offline/sessions/:id', (req, res) => {
  try {
    res.json(deleteOfflineSession(req.params.id));
  } catch (err) {
    offlineFailure(res, err);
  }
});

app.put('/api/offline/turns/:turnId', (req, res) => {
  try {
    const detail = updateOfflineTurn(req.params.turnId, {
      content: req.body?.content,
      sceneTimeLabel: req.body?.scene_time_label,
    });
    res.json({ ok: true, ...detail });
  } catch (err) {
    offlineFailure(res, err);
  }
});

app.delete('/api/offline/turns/:turnId', (req, res) => {
  try {
    const cascade = req.query.cascade === '1' || req.query.cascade === 'true' || req.body?.cascade === true;
    const detail = deleteOfflineTurn(req.params.turnId, { cascade });
    res.json({ ok: true, ...detail });
  } catch (err) {
    offlineFailure(res, err);
  }
});

app.post('/api/offline/turns/:turnId/regenerate', async (req, res) => {
  try {
    const detail = await regenerateOfflineTurn(req.params.turnId, {
      content: req.body?.content ?? null,
      async: req.body?.async !== false,
    });
    res.json({ ok: true, ...detail });
  } catch (err) {
    offlineFailure(res, err);
  }
});

postWithAsyncJob('/api/offline/turns/:turnId/render', 'offline_render', async (req, res) => {
  try {
    const turn = db.prepare('SELECT * FROM offline_turns WHERE id = ?').get(req.params.turnId);
    if (!turn) return res.status(404).json({ ok: false, error: 'Turn not found' });
    const session = db.prepare('SELECT * FROM offline_sessions WHERE id = ?').get(turn.session_id);
    const charIds = JSON.parse(session?.character_ids || '[]');
    const primaryCharId = charIds[0] || '';
    const primaryChar = primaryCharId ? getCharacter(primaryCharId) : null;
    const preplanned = parseShotJson(turn.image_cast_json);
    const effectiveSceneTags =
      req.body?.scene_tags || turn.image_scene_tags || 'cinematic tokyo indoor evening lighting, atmospheric light novel illustration';
    const sceneDescribesClothing =
      /\b(?:nude|naked|topless|completely nude|lingerie|bra|panties|thong|bathrobe|robe|pajamas|towel|coat|jacket|dress|yukata|kimono|sweater|shirt|blouse|skirt|stockings|pantyhose|thighhighs|bodysuit|swimsuit|undressing|unbuttoned|bare shoulders|nipples)\b/i.test(
        effectiveSceneTags
      );
    const resolvedOutfitMode =
      req.body?.outfit_mode ||
      (sceneDescribesClothing ? 'custom' : preplanned?.outfit_mode || (turn.image_nsfw ? 'custom' : 'everyday'));
    const { promise } = enqueueNaiRender({
      characterId: primaryCharId,
      appSource: 'offline',
      refId: turn.id,
      title: `${session?.title || '线下世界'} · 场景插画`,
      outfitMode: resolvedOutfitMode,
      sceneTags: effectiveSceneTags,
      contextText: turn.content.slice(0, 500),
      cast: Array.isArray(preplanned?.cast) ? preplanned.cast : primaryChar ? ['self'] : [],
      width: 1216,
      height: 832,
      nsfw: req.body?.nsfw !== undefined ? Boolean(req.body.nsfw) : Boolean(turn.image_nsfw),
      onComplete: r => {
        db.prepare('UPDATE offline_turns SET image_url = ? WHERE id = ?').run(r.fileUrl, turn.id);
      },
    });
    const result = await promise;
    const updated = db.prepare('SELECT * FROM offline_turns WHERE id = ?').get(turn.id);
    res.json({ ok: true, ...result, turn: updated });
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
});

// ═══ MEDIA GALLERY, QUEUE & SETTINGS ═══
app.get('/api/media', (req, res) => {
  const charId = req.query.character_id || '';
  const items = charId
    ? db.prepare('SELECT * FROM media_items WHERE character_id = ? ORDER BY created_at DESC LIMIT 120').all(charId)
    : db.prepare('SELECT * FROM media_items ORDER BY created_at DESC LIMIT 120').all();
  res.json({ ok: true, items });
});

app.get('/api/render/queue', (_req, res) => {
  res.json({ ok: true, ...getQueueStatus() });
});

// ═══ WORLD BUILDER AGENT (MULTI-TURN PLANNING + FACECLAIM PREVIEW + PARALLEL PRO BUILD) ═══
app.get('/api/world-agent/history', (_req, res) => {
  try {
    res.json({ ok: true, ...listWorldAgentMessages() });
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
});

app.get('/api/world-agent/sessions', (_req, res) => {
  try {
    res.json({ ok: true, ...listWorldAgentSessions() });
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
});

app.post('/api/world-agent/switch', (req, res) => {
  try {
    const sessionId = String(req.body?.session_id || '').trim();
    if (!sessionId) return res.status(400).json({ ok: false, error: '缺少 session_id' });
    res.json({ ok: true, ...switchWorldAgentSession(sessionId) });
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
});

app.delete('/api/world-agent/sessions/:sessionId', (req, res) => {
  try {
    const sessionId = String(req.params?.sessionId || '').trim();
    if (!sessionId) return res.status(400).json({ ok: false, error: '缺少 sessionId' });
    res.json({ ok: true, ...deleteWorldAgentSession(sessionId) });
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
});

app.post('/api/world-agent/reset', (_req, res) => {
  try {
    res.json({ ok: true, ...resetWorldAgentSession() });
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
});

app.post('/api/world-agent/rollback', (req, res) => {
  try {
    const messageId = String(req.body?.message_id || '').trim();
    if (!messageId) return res.status(400).json({ ok: false, error: '缺少 message_id' });
    const out = rollbackWorldAgentMessages(messageId);
    res.json({ ok: true, ...out });
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
});

let activeWorldAgentChat = null;

function abortActiveWorldAgentChat(reason = '已终止生成', { excludeJobId = null } = {}) {
  let stopped = false;
  if (activeWorldAgentChat && (!excludeJobId || activeWorldAgentChat.jobId !== excludeJobId)) {
    const prev = activeWorldAgentChat;
    activeWorldAgentChat = null;
    try {
      prev.controller?.abort();
    } catch {}
    if (prev.jobId) {
      const prevJob = asyncJobs.get(prev.jobId);
      if (prevJob && prevJob.status === 'running') {
        prevJob.status = 'error';
        prevJob.error = reason;
        prevJob.progress = reason;
        prevJob.finished_at = Date.now();
      }
    }
    stopped = true;
  }
  for (const job of asyncJobs.values()) {
    if (job.kind === 'world_agent_chat' && job.status === 'running' && (!excludeJobId || job.id !== excludeJobId)) {
      job.status = 'error';
      job.error = reason;
      job.progress = reason;
      job.finished_at = Date.now();
      stopped = true;
    }
  }
  return stopped;
}

app.post('/api/world-agent/stop', (_req, res) => {
  const stopped = abortActiveWorldAgentChat('已手动终止生成');
  res.json({ ok: true, stopped });
});

postWithAsyncJob('/api/world-agent/chat', 'world_agent_chat', async (req, res) => {
  const controller = new AbortController();
  try {
    const content = String(req.body?.content || '').trim();
    if (!content) return res.status(400).json({ ok: false, error: '请输入讨论内容' });
    const truncateFromMessageId = String(req.body?.truncate_from_message_id || '').trim();
    const myJobId = req._asyncJob?.id || null;
    // Supersede any stuck prior world_agent_chat so duplicate requests never pile up on upstream
    abortActiveWorldAgentChat('已被新消息替代', { excludeJobId: myJobId });
    activeWorldAgentChat = { controller, jobId: myJobId, startedAt: Date.now() };

    const out = await sendWorldAgentMessage(content, {
      truncateFromMessageId,
      signal: controller.signal,
      onProgress: msg => {
        if (req._asyncJob && req._asyncJob.status === 'running') req._asyncJob.progress = msg;
      },
      onStream: text => {
        if (req._asyncJob && req._asyncJob.status === 'running') req._asyncJob.stream_text = text;
      },
    });
    res.json(out);
  } catch (err) {
    if (err?.aborted || controller.signal.aborted) {
      return res.status(499).json({ ok: false, aborted: true, error: '已终止生成' });
    }
    res.status(500).json({ ok: false, error: String(err?.message || err) });
  } finally {
    if (activeWorldAgentChat?.controller === controller) {
      activeWorldAgentChat = null;
    }
  }
});

postWithAsyncJob('/api/world-agent/execute', 'world_agent_build', async (req, res) => {
  try {
    const blueprint = req.body?.blueprint;
    if (!blueprint || typeof blueprint !== 'object') {
      return res.status(400).json({ ok: false, error: '缺少世界蓝图数据' });
    }
    const out = await executeWorldBlueprint(blueprint, {
      executeCharacterRoll,
      createMaleContact: async prompt => {
        const generated = await generateMaleLineContact(prompt);
        const id = `char_male_${uuidv4().slice(0, 8)}`;
        return upsertCharacter({ ...generated, id });
      },
      onProgress: msg => {
        if (req._asyncJob) req._asyncJob.progress = msg;
      },
    });
    res.json(out);
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
});

app.get('/api/settings', (_req, res) => {
  res.json({ ok: true, settings: effectiveSettings() });
});

app.put('/api/settings', (req, res) => {
  try {
    res.json({ ok: true, settings: saveSettings(req.body || {}) });
  } catch (err) {
    res.status(err instanceof RangeError ? 400 : 500).json({ ok: false, error: String(err?.message || err) });
  }
});

app.get('/api/models', async (_req, res) => {
  try {
    const models = await listAvailableModels();
    res.json({ ok: true, models });
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
});

app.get('/api/model/test', async (req, res) => {
  try {
    const info = await checkModelConnection({ model: String(req.query.model || '') });
    res.json(info);
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
});

app.post('/api/model/test', async (req, res) => {
  try {
    const info = await checkModelConnection({ model: String(req.body?.model || '') });
    res.json(info);
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
});

app.get('/api/nai/account', async (_req, res) => {
  try {
    const info = await checkNaiAccount();
    res.json(info);
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
});

// Direct custom NAI generation from Studio / Gallery
app.post('/api/nai/generate', async (req, res) => {
  try {
    const {
      character_id = '',
      outfit_mode = 'everyday',
      scene_tags = '',
      prompt = '',
      context_text = '',
      characters = null,
      use_coords = false,
      skip_director = false,
      width = 832,
      height = 1216,
      effort = null,
      nsfw = false,
    } = req.body || {};
    const char = character_id ? getCharacter(character_id) : null;
    const { promise } = enqueueNaiRender({
      characterId: character_id,
      appSource: 'studio',
      title: char ? `${char.name} · 自定义生图` : '自定义生图',
      prompt: String(prompt || '').trim(),
      outfitMode: outfit_mode,
      sceneTags: scene_tags,
      contextText: context_text,
      characterPrompts: Array.isArray(characters) ? characters : null,
      useCoords: Boolean(use_coords),
      skipDirector: Boolean(skip_director),
      width: Number(width) || 832,
      height: Number(height) || 1216,
      effort,
      nsfw: Boolean(nsfw),
    });
    const result = await promise;
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
});

// ═══ APP 6.5: PURE (18+ TOKYO ANONYMOUS INSTANT HOOKUP BEACONS) ═══
seedInitialPureBeacons();

app.get('/api/pure/feed', (req, res) => {
  try {
    const category = String(req.query.category || '').trim();
    const query = String(req.query.q || '').trim();
    const charId = String(req.query.character_id || '').trim();
    const out = listPureBeacons({ category, query, charId });
    res.json({ ok: true, ...out });
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
});

app.post('/api/pure/refresh', async (req, res) => {
  const runPure = async (setProgress = () => {}) => {
    const category = String(req.body?.category || '').trim();
    const query = String(req.body?.query || '').trim();
    const count = Number(req.body?.count) || 3;
    setProgress('正在刷新今夜新闪约帖…');
    const out = await refreshPureBeacons({ category, query, count });
    return { ok: true, ...out };
  };
  try {
    if (req.body?.async === true) {
      const job = startAsyncJob('pure_refresh', {}, runPure);
      return res.json({ ok: true, async: true, job_id: job.id });
    }
    res.json(await runPure());
  } catch (err) {
    console.error('[POST /api/pure/refresh] failed:', err?.message || err);
    res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
});

postWithAsyncJob('/api/pure/beacons/:id/render', 'pure_render', async (req, res) => {
  try {
    const out = await renderPureBeacon(req.params.id);
    res.json({ ok: true, ...out });
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
});

app.post('/api/pure/beacons/:id/connect', async (req, res) => {
  try {
    const mode = String(req.body?.mode || 'line').trim().toLowerCase();
    const out = await connectPureBeacon(req.params.id, {
      mode,
      ensureExpandedFn: ensureCharacterExpanded,
    });
    res.json(out);
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
});

// ═══ SAVE SLOTS, WORLDLINE TREE & RESET ═══
app.get('/api/saves', (_req, res) => {
  res.json({ ok: true, saves: listSaves(), current_worldline: getCurrentWorldlineSummary() });
});

app.post('/api/saves', (req, res) => {
  try {
    const save = createSave(req.body?.name || '', false, {
      note: req.body?.note || '',
      kind: 'manual',
    });
    res.json({ ok: true, save, current_worldline: getCurrentWorldlineSummary() });
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
});

const handleUpdateSaveMeta = (req, res) => {
  try {
    const save = updateSaveMeta(req.params.id, {
      name: req.body?.name,
      note: req.body?.note,
      worldline_label: req.body?.worldline_label,
    });
    res.json({ ok: true, save, current_worldline: getCurrentWorldlineSummary() });
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
};
app.patch('/api/saves/:id', handleUpdateSaveMeta);
app.put('/api/saves/:id', handleUpdateSaveMeta);

app.post('/api/saves/:id/load', (req, res) => {
  try {
    const result = loadSave(req.params.id, {
      restoreSettings: Boolean(req.body?.restore_settings),
      autoBackup: Boolean(req.body?.auto_backup),
    });
    backfillInitialIntimateStats();
    res.json(result);
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
});

app.delete('/api/saves/:id', (req, res) => {
  try {
    res.json({ ...deleteSave(req.params.id), current_worldline: getCurrentWorldlineSummary() });
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
});

app.post('/api/system/factory-reset', async (req, res) => {
  try {
    const mode = String(req.body?.mode || '').trim();
    const keepSettings = req.body?.keep_settings !== false;
    const keepCharacters = req.body?.keep_characters !== false;
    const keepUnlocked = req.body?.keep_unlocked === true;
    const autoBackup = req.body?.auto_backup !== false;
    const result = await factoryReset({ mode, keepSettings, keepCharacters, keepUnlocked, autoBackup });
    backfillInitialIntimateStats();
    res.json(result);
  } catch (err) {
    res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
});

const server = app.listen(0, '127.0.0.1', () => {
  process.send?.({ type: 'ready', port: server.address().port });
});
server.requestTimeout = 330000;
server.headersTimeout = 335000;

let shuttingDown = false;
async function gracefulShutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  const deadline = Date.now() + 35000;
  while (Date.now() < deadline && (activeLineRequests > 0 || getActiveOfflineGenerationCount() > 0)) {
    console.log(
      `[tokyo-phone-backend] ${signal}: draining in-flight turns (line=${activeLineRequests}, offline=${getActiveOfflineGenerationCount()})...`
    );
    await new Promise(r => setTimeout(r, 500));
  }
  console.log(`[tokyo-phone-backend] received ${signal}, flushing SQLite WAL & closing cleanly...`);
  try {
    server.close(() => {});
  } catch {}
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    db.close();
  } catch (e) {
    console.warn('[shutdown] sqlite close warning:', e?.message || e);
  }
  process.exit(0);
}
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
