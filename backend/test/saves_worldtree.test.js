import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tokyo-saves-test-'));
process.chdir(tmpDir);
const { initializeWorker } = await import('../src/engine/runtime.js');
initializeWorker({ dataDir: tmpDir });
const { db, initSchema, getSetting, setSetting, upsertCharacter, listCharacters } = await import('../src/engine/db.js');
initSchema();
setSetting('pure_initial_seeded', true);
const {
  listSaves,
  createSave,
  updateSaveMeta,
  loadSave,
  deleteSave,
  factoryReset,
  getCurrentWorldlineSummary,
} = await import('../src/engine/saves_service.js');
const { getWorldClock, updateWorldClock } = await import('../src/engine/memory_service.js');

function seedFixture() {
  upsertCharacter({
    id: 'char_wuwa_aemeath',
    name: '爱弥斯',
    source: 'preset',
    is_locked: true,
    is_enabled: true,
    mood: '心动',
    pro_profile: { relationship: '青梅竹马', initial_relationship: '老同学' },
  });
  upsertCharacter({
    id: 'char_roll_sana',
    name: '春日 纱奈',
    source: 'rolled',
    is_locked: true,
    is_enabled: true,
    mood: '热恋',
    pro_profile: { relationship: '热恋女友', initial_relationship: '刚认识的店员' },
  });
  db.prepare(
    `INSERT INTO line_messages (id, character_id, channel, sender, content, is_read, created_at, world_time_ms)
     VALUES ('m1', 'char_roll_sana', 'line', 'ai', '今晚一起吃拉面吗', 0, ?, ?)`
  ).run(Date.now(), Date.now());
  db.prepare(
    `INSERT INTO character_memories (id, character_id, summary, importance, source, world_time_label, world_time_ms, created_at)
     VALUES ('mem1', 'char_roll_sana', '在新宿约会', 8, 'offline', '11月18日 19:00', ?, ?)`
  ).run(Date.now(), Date.now());
  db.prepare(
    `INSERT INTO x_posts (id, character_id, author_name, handle, content, image_url, created_at)
     VALUES ('x1', 'char_roll_sana', '春日 纱奈', '@sana_kasuga', '今天天气真好', '', ?)`
  ).run(Date.now());
  db.prepare(
    `INSERT INTO media_items (id, character_id, title, file_url, app_source, created_at)
     VALUES ('med1', 'char_roll_sana', '拉面合影', '/media/test.png', 'line', ?)`
  ).run(Date.now());
}

test('clear_memory keeps all chars & gallery, clears chats/memories/posts, and auto-backups; loadSave restores all', async () => {
  seedFixture();
  const s1 = createSave('初始节点', false, { note: '准备测试分支' });
  assert.equal(s1.worldline_id, 'wl_1');
  assert.equal(s1.characters_count, 2);
  assert.equal(s1.line_messages_count, 1);
  assert.equal(s1.memories_count, 1);
  assert.equal(s1.media_count, 1);
  assert.ok(s1.latest_snippet.includes('春日 纱奈'));

  const res = await factoryReset({ mode: 'clear_memory', autoBackup: true });
  assert.equal(res.ok, true);
  assert.equal(res.mode, 'clear_memory');
  assert.ok(res.backup?.id);
  assert.equal(res.backup.kind, 'clear_memory_backup');
  assert.equal(res.origin.kind, 'world_origin');
  assert.equal(res.origin.parent_save_id, null);
  assert.equal(res.origin.line_messages_count, 0);
  assert.equal(res.origin.characters_count, 2);

  // All characters kept, reset to initial favor
  const chars = listCharacters();
  assert.equal(chars.length, 2);
  const sana = chars.find(c => c.id === 'char_roll_sana');
  assert.equal(sana.mood, '轻松');
  assert.equal(sana.pro_profile.relationship, '刚认识的店员');
  const aem = chars.find(c => c.id === 'char_wuwa_aemeath');
  assert.equal(aem.pro_profile.relationship, '老同学');

  // Chats, memories, posts cleared; gallery (media_items) preserved!
  assert.equal(db.prepare('SELECT COUNT(*) as c FROM line_messages').get().c, 0);
  assert.equal(db.prepare('SELECT COUNT(*) as c FROM character_memories').get().c, 0);
  assert.equal(db.prepare('SELECT COUNT(*) as c FROM x_posts').get().c, 0);
  assert.equal(db.prepare('SELECT COUNT(*) as c FROM media_items').get().c, 1);

  // Loading the auto-backup restores chats, posts, memories, and favor!
  const loadRes = loadSave(res.backup.id);
  assert.equal(loadRes.ok, true);
  assert.equal(db.prepare('SELECT COUNT(*) as c FROM line_messages').get().c, 1);
  assert.equal(db.prepare('SELECT COUNT(*) as c FROM x_posts').get().c, 1);
  assert.equal(listCharacters().find(c => c.id === 'char_roll_sana').mood, '热恋');
});

test('clear_world clears all chars while keeping gallery, creates blank world_origin root, and forks worldline', async () => {
  const res = await factoryReset({ mode: 'clear_world', autoBackup: true });
  assert.equal(res.ok, true);
  assert.equal(res.mode, 'clear_world');
  assert.equal(res.backup.kind, 'clear_world_backup');
  assert.equal(res.origin.kind, 'world_origin');
  assert.equal(res.origin.parent_save_id, null);
  assert.equal(res.origin.characters_count, 0);

  const chars = listCharacters();
  assert.equal(chars.length, 0);

  // Gallery still preserved!
  assert.equal(db.prepare('SELECT COUNT(*) as c FROM media_items').get().c, 1);

  // Current worldline advanced to a new branch
  const wl = getCurrentWorldlineSummary();
  assert.notEqual(wl.worldline_id, 'wl_1');

  // Rename & edit note works
  const edited = updateSaveMeta(res.backup.id, { name: '清空世界前快照', note: '纱奈线完结' });
  assert.equal(edited.name, '清空世界前快照');
  assert.equal(edited.note, '纱奈线完结');

  // Delete save keeps list valid
  const before = listSaves().length;
  deleteSave(res.backup.id);
  assert.equal(listSaves().length, before - 1);
});

test('world lore (llm_system_extra) & user_profile follow worldlines; clear_world clears lore while clear_memory preserves it', async () => {
  setSetting('llm_model', 'model-global-v1');
  setSetting('llm_system_extra', '世界A的专属魔法与许愿法则');
  setSetting('user_profile', { name: '主角A', ward: '文京', bio: '世界A简介' });
  const saveA = createSave('世界A存档');

  // clear_memory stays in the same world -> keeps llm_system_extra & user_profile
  const memReset = await factoryReset({ mode: 'clear_memory', keepSettings: true, autoBackup: false });
  assert.equal(memReset.ok, true);
  assert.equal(getSetting('llm_system_extra', ''), '世界A的专属魔法与许愿法则');
  assert.equal(getSetting('user_profile')?.name, '主角A');

  // clear_world starts a brand-new blank world -> clears llm_system_extra, preserves device/model settings
  const worldReset = await factoryReset({ mode: 'clear_world', keepSettings: true, autoBackup: false });
  assert.equal(worldReset.ok, true);
  assert.equal(getSetting('llm_system_extra', ''), '');
  assert.equal(getSetting('llm_model', ''), 'model-global-v1');
  const blankOriginId = worldReset.origin.id;

  // Build World B with different lore & protagonist, and change global llm_model
  setSetting('llm_model', 'model-global-v2');
  setSetting('llm_system_extra', '世界B的赛博规则');
  setSetting('user_profile', { name: '主角B', ward: '涩谷', bio: '世界B简介' });
  const saveB = createSave('世界B存档');

  // Switching back to World A restores World A's lore & user_profile while keeping latest global llm_model
  loadSave(saveA.id, { restoreSettings: false });
  assert.equal(getSetting('llm_system_extra', ''), '世界A的专属魔法与许愿法则');
  assert.equal(getSetting('user_profile')?.name, '主角A');
  assert.equal(getSetting('llm_model', ''), 'model-global-v2');

  // Switching to blank origin clears llm_system_extra cleanly (no lore bleed from World A!)
  loadSave(blankOriginId, { restoreSettings: false });
  assert.equal(getSetting('llm_system_extra', ''), '');
  assert.equal(getSetting('llm_model', ''), 'model-global-v2');

  // Switching to World B restores World B's lore & user_profile
  loadSave(saveB.id, { restoreSettings: false });
  assert.equal(getSetting('llm_system_extra', ''), '世界B的赛博规则');
  assert.equal(getSetting('user_profile')?.name, '主角B');
  assert.equal(getSetting('llm_model', ''), 'model-global-v2');
});

test('world_origin_clock persists across clear_memory, clears on clear_world, and follows worldlines on loadSave', async () => {
  // Set custom May 15 opening clock as world origin, then advance time by 5 days
  const mayOrigin = updateWorldClock({
    set_iso: '2026-05-15 18:30',
    weather: '初夏微风',
    save_as_origin: true,
  });
  assert.equal(mayOrigin.iso_local, '2026-05-15 18:30');
  assert.equal(mayOrigin.weather, '初夏微风');

  updateWorldClock({ set_iso: '2026-05-20 22:00', weather: '夏夜雷雨' });
  assert.equal(getWorldClock().iso_local, '2026-05-20 22:00');
  const saveMayProgressed = createSave('五月进度存档');

  // clear_memory resets world_clock back to May 15 origin (NOT default Oct 16!)
  const memReset = await factoryReset({ mode: 'clear_memory', keepSettings: true, autoBackup: false });
  assert.equal(memReset.ok, true);
  assert.equal(getWorldClock().iso_local, '2026-05-15 18:30');
  assert.equal(getWorldClock().weather, '初夏微风');
  assert.equal(memReset.origin.world_time_label, '5月15日 周五 18:30 · 初夏微风');

  // clear_world clears world_origin_clock and falls back to default Oct 16 clock
  const worldReset = await factoryReset({ mode: 'clear_world', keepSettings: true, autoBackup: false });
  assert.equal(worldReset.ok, true);
  assert.equal(getSetting('world_origin_clock', null), null);
  assert.equal(getWorldClock().iso_local, '2026-10-16 20:30');
  assert.equal(getWorldClock().weather, '秋夜微风');
  const blankId = worldReset.origin.id;

  // Loading May save restores both its current clock (May 20) and its world_origin_clock (May 15)
  loadSave(saveMayProgressed.id, { restoreSettings: false });
  assert.equal(getWorldClock().iso_local, '2026-05-20 22:00');
  assert.ok(getSetting('world_origin_clock', null));
  const memReset2 = await factoryReset({ mode: 'clear_memory', keepSettings: true, autoBackup: false });
  assert.equal(memReset2.ok, true);
  assert.equal(getWorldClock().iso_local, '2026-05-15 18:30');

  // Loading blank origin clears world_origin_clock cleanly (no bleed from May world)
  loadSave(blankId, { restoreSettings: false });
  assert.equal(getSetting('world_origin_clock', null), null);
});

test.after(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});
