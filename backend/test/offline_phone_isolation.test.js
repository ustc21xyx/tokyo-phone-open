import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initializeWorker } from '../src/engine/runtime.js';

test('off-scene LINE reaches the narrator only as silent background material, never as something the scene can see', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'tokyo-phone-isolation-test-'));
  await writeFile(
    path.join(directory, 'st_offline_preset.json'),
    JSON.stringify({
      prompts: [{ identifier: 'scenario', marker: true }, { identifier: 'chatHistory', marker: true }],
      prompt_order: [{ character_id: 100001, order: [{ identifier: 'scenario', enabled: true }, { identifier: 'chatHistory', enabled: true }] }],
    })
  );
  initializeWorker({ dataDir: directory });
  const { db, initSchema, upsertCharacter, getCharacter } = await import('../src/engine/db.js');
  initSchema();
  const { updateWorldClock } = await import('../src/engine/memory_service.js');
  const { compileOfflineMessages } = await import('../src/engine/offline_service.js');
  t.after(async () => {
    db.close();
    await rm(directory, { recursive: true, force: true });
  });

  const start = Date.UTC(2026, 10, 17, 19, 50, 0);
  updateWorldClock({ set_world_ms: start + 2 * 3600_000, speed: 0 });
  for (const id of ['in_scene', 'off_scene']) {
    upsertCharacter({ id, name: id === 'in_scene' ? '在场的她' : '场外的她', source: 'custom', line_unlocked: 1, is_enabled: 1 });
  }
  db.prepare(
    `INSERT INTO offline_sessions (id, title, location, character_ids, status, started_world_ms, last_world_ms, scene_summary, created_at, updated_at)
     VALUES ('sess', '夜晚散步', '新宿区·神乐坂', ?, 'active', ?, ?, '', ?, ?)`
  ).run(JSON.stringify(['in_scene']), start, start, Date.now() - 60_000, Date.now() - 60_000);
  db.prepare(
    `INSERT INTO line_messages (id, character_id, channel, sender, content, image_caption, is_read, created_at, world_time_ms)
     VALUES ('m1', 'off_scene', 'line', 'ai', '今晚的栗子铜锣烧给你留着哦', '', 0, ?, ?)`
  ).run(Date.now(), start + 30 * 60_000);

  const session = db.prepare('SELECT * FROM offline_sessions WHERE id = ?').get('sess');
  const prompt = compileOfflineMessages(session, [getCharacter('in_scene')], [], '我们继续沿着河边往前走')
    .messages.map(m => m.content)
    .join('\n');

  // The messages are still there (the user can reach for the phone any time), and the narrator can continue them.
  assert.match(prompt, /本场外出期间（[^）]*）手机收发的场外私信实况/);
  assert.match(prompt, /今晚的栗子铜锣烧给你留着哦/);

  // Both places that carry DM text are labelled as silent background material the scene cannot see.
  assert.match(prompt, /手机收发的场外私信实况（仅作你心里有数的后台资料/);
  assert.match(prompt, /不要写手机震动\/亮屏\/锁屏通知，不要刻意交代「有人发来消息」/);
  assert.match(prompt, /内容只有用户本人看得见，在场角色看不到也不会察觉/);
  assert.match(prompt, /近期私信（手机静音，仅后台资料，不主动提及）：/);

  // The isolation rules themselves.
  assert.match(prompt, /手机隔离与私信收发/);
  assert.match(prompt, /不主动提手机/);
  assert.match(prompt, /在场角色看不见：在场角色看不到屏幕，也读不到场外私信的内容/);
  assert.match(prompt, /只有用户本轮明确查看或回复手机时，才在正文里以用户视角写出/);

  // The two things that used to invite the narrator to surface the phone are gone.
  assert.doesNotMatch(prompt, /手机亮屏或提起有人发消息时请直接对齐/);
  assert.doesNotMatch(prompt, /细微香气、时间差、手机亮屏/);
  assert.doesNotMatch(prompt, /手机锁屏震动）/);
});
