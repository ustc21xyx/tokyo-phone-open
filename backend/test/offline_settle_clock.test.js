import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initializeWorker } from '../src/engine/runtime.js';

test('computeNextNaturalSoloWorldMs advances settlement to next natural waking solo point', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'tokyo-offline-clock-test-'));
  initializeWorker({ dataDir: directory, providers: {} });
  const { db, initSchema } = await import('../src/engine/db.js');
  initSchema();
  const { computeNextNaturalSoloWorldMs } = await import('../src/engine/offline_service.js');

  t.after(async () => {
    db.close();
    await rm(directory, { recursive: true, force: true });
  });

  const iso = ms => new Date(ms).toISOString().slice(0, 16).replace('T', ' ');

  // 1. Quick Mode ending at 01:15 AM without same-night followup rolls across sleep to morning
  const r1 = computeNextNaturalSoloWorldMs({
    baseMs: Date.UTC(2026, 9, 21, 1, 15),
    startMs: Date.UTC(2026, 9, 20, 21, 15),
    isQuickMode: true,
    hasTonightFollowup: false,
  });
  assert.equal(r1.crossedSleep, true);
  assert.equal(iso(r1.worldMs).slice(0, 10), '2026-10-21');
  assert.ok(new Date(r1.worldMs).getUTCHours() >= 8 && new Date(r1.worldMs).getUTCHours() <= 10);

  // 2. Bedtime cuddle at 22:40 in manual auto mode jumps across sleep to next morning
  const r2 = computeNextNaturalSoloWorldMs({
    baseMs: Date.UTC(2026, 9, 20, 22, 40),
    endingText: '两人钻进被窝相拥而眠，沉沉睡去。',
    timeMode: 'auto',
  });
  assert.equal(r2.crossedSleep, true);
  assert.equal(iso(r2.worldMs).slice(0, 10), '2026-10-21');
  assert.ok(new Date(r2.worldMs).getUTCHours() >= 8);

  // 3. 04:10 AM with noon alarm wakes around noon (at least 6h rest)
  const r3 = computeNextNaturalSoloWorldMs({
    baseMs: Date.UTC(2026, 9, 19, 4, 10),
    endingText: '回房并将闹钟改到中午，相拥入睡。',
    timeMode: 'auto',
  });
  assert.equal(r3.crossedSleep, true);
  assert.ok(new Date(r3.worldMs).getUTCHours() >= 11);

  // 4. 23:51 street parting WITH another character waiting tonight stays awake for followup
  const r4 = computeNextNaturalSoloWorldMs({
    baseMs: Date.UTC(2026, 9, 18, 23, 51),
    endingText: '在池袋北口挥手告别，你转身拦下一辆出租车。',
    timeMode: 'auto',
    hasTonightFollowup: true,
  });
  assert.equal(r4.crossedSleep, false);
  assert.ok(new Date(r4.worldMs).getUTCHours() <= 1);

  // 5. Afternoon coffee 16:10 -> 16:35
  const r5 = computeNextNaturalSoloWorldMs({
    baseMs: Date.UTC(2026, 9, 20, 16, 10),
    settleIso: '2026-10-20 16:35',
    timeMode: 'auto',
  });
  assert.equal(r5.crossedSleep, false);
  assert.equal(iso(r5.worldMs), '2026-10-20 16:35');

  // 5b. Late-night mid-act wrap-up 21:55 -> 00:15 solo after seeing guest off (auto mode trusts LLM without forcing morning sleep)
  const r5b = computeNextNaturalSoloWorldMs({
    baseMs: Date.UTC(2026, 10, 3, 21, 55),
    settleIso: '2026-11-04 00:15',
    overnightSleep: false,
    timeMode: 'auto',
  });
  assert.equal(r5b.crossedSleep, false);
  assert.equal(iso(r5b.worldMs), '2026-11-04 00:15');

  // 6. Explicit next_morning mode at 23:10 even without sleep text
  const r6 = computeNextNaturalSoloWorldMs({
    baseMs: Date.UTC(2026, 9, 20, 23, 10),
    endingText: '靠在床头轻声聊天',
    timeMode: 'next_morning',
  });
  assert.equal(r6.crossedSleep, true);
  assert.equal(iso(r6.worldMs).slice(0, 10), '2026-10-21');

  // 7. Explicit keep mode leaves exact timestamp untouched
  const r7 = computeNextNaturalSoloWorldMs({
    baseMs: Date.UTC(2026, 9, 21, 1, 15),
    timeMode: 'keep',
  });
  assert.equal(r7.crossedSleep, false);
  assert.equal(iso(r7.worldMs), '2026-10-21 01:15');

  // 8. Memory monotonic ordering, timestamp editing, and 10-msg / peer_ties worldbook inclusion
  const { upsertCharacter } = await import('../src/engine/db.js');
  const {
    recordCharacterMemory,
    updateCharacterMemory,
    listCharacterMemories,
    upsertBilateralPeerTie,
    listResidentLiteRoster,
  } = await import('../src/engine/memory_service.js');

  upsertCharacter({ id: 'c_sana', name: '春日纱奈', source: 'roll', line_unlocked: 1, is_enabled: 1 });
  upsertCharacter({ id: 'c_alina', name: '阿丽娜', source: 'ambient', line_unlocked: 1, is_enabled: 1 });
  upsertCharacter({ id: 'c_passerby', name: '路人甲', source: 'pure', line_unlocked: 1, is_enabled: 1 });

  const m1 = recordCharacterMemory({ characterId: 'c_alina', source: 'offline', summary: '第一幕', worldTimeMs: Date.UTC(2026, 9, 28, 15, 36) });
  const m2 = recordCharacterMemory({ characterId: 'c_alina', source: 'offline', summary: '第二幕', worldTimeMs: Date.UTC(2026, 9, 28, 16, 22) });
  assert.ok(m2.created_at > m1.created_at);
  const listed = listCharacterMemories('c_alina');
  assert.equal(listed[0].summary, '第二幕');
  assert.equal(listed[1].summary, '第一幕');

  const editedMem = updateCharacterMemory(m1.id, { summary: '第一幕已编辑', world_time_label: '10月28日 周三 15:40' });
  assert.equal(editedMem.summary, '第一幕已编辑');
  assert.match(editedMem.world_time_label, /15:40$/);

  // c_passerby only has 0 LINE msgs and no peer_ties -> excluded; c_alina linked via peer_ties to c_sana -> included!
  upsertBilateralPeerTie('c_sana', 'c_alina', { stageA: '同区画友', noteA: '测试认识' });
  const rosterForSana = listResidentLiteRoster(['c_sana']);
  assert.ok(rosterForSana.some(r => r.char.id === 'c_alina'));
  assert.ok(!rosterForSana.some(r => r.char.id === 'c_passerby'));

  // 9. Temporary context residency while offline session is active, and auto-eviction once settled!
  const { buildCharacterMemoryPromptBlock } = await import('../src/engine/memory_service.js');
  const { getCharacter } = await import('../src/engine/db.js');
  db.prepare(
    `INSERT INTO offline_sessions (id, title, location, character_ids, status, started_world_ms, last_world_ms, scene_summary, created_at, updated_at)
     VALUES ('off_temp_1', '坡道送别', '青叶台坡道', '["c_alina"]', 'active', ?, ?, '', ?, ?)`
  ).run(Date.UTC(2026, 9, 28, 16, 30), Date.UTC(2026, 9, 28, 16, 48), Date.now(), Date.now());
  db.prepare(
    `INSERT INTO offline_turns (id, session_id, turn_index, role, content, scene_time_label, world_ms, actions_json, created_at)
     VALUES ('t_u1', 'off_temp_1', 0, 'narrator', '你在青叶台公寓楼下向阿丽娜发出了青年恋爱绘本的穿衣牵手参考邀约。', '10月28日 周三 16:48', ?, '[]', ?)`
  ).run(Date.UTC(2026, 9, 28, 16, 48), Date.now());

  const alinaChar = getCharacter('c_alina');
  // Visible in LINE and in OTHER offline sessions while status='active'
  const lineCtxWhileActive = buildCharacterMemoryPromptBlock(alinaChar, 'line');
  assert.match(lineCtxWhileActive, /青年恋爱绘本的穿衣牵手参考邀约/);
  // Excluded inside off_temp_1 itself to avoid duplicating its own historyTurns
  const selfCtx = buildCharacterMemoryPromptBlock(alinaChar, 'offline', { excludeSessionId: 'off_temp_1' });
  assert.doesNotMatch(selfCtx, /当前未结算\/正在后台结算中的线下实况/);
  // Also visible in c_sana's Lite Worldbook via c_alina's Lite card while active!
  const rosterWhileActive = listResidentLiteRoster(['c_sana']);
  assert.match(rosterWhileActive.find(r => r.char.id === 'c_alina').lite, /未结算线下实况.*青年恋爱绘本/);

  // Flip status to 'settled' -> temporary block auto-evicts immediately!
  db.prepare("UPDATE offline_sessions SET status = 'settled' WHERE id = 'off_temp_1'").run();
  const lineCtxAfterSettled = buildCharacterMemoryPromptBlock(alinaChar, 'line');
  assert.doesNotMatch(lineCtxAfterSettled, /当前未结算\/正在后台结算中的线下实况/);
});
