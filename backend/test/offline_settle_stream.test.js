import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initializeWorker } from '../src/engine/runtime.js';

test('settlement applies the streamed time early, keeps newer chat state, and never advances twice', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'tokyo-offline-stream-test-'));
  const requests = [];
  let respond = null;
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', chunk => { raw += chunk; });
    req.on('end', () => {
      requests.push(JSON.parse(raw));
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      respond((text, finish_reason) => res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason }] })}\n\n`), () => res.end('data: [DONE]\n\n'));
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  initializeWorker({
    dataDir: directory,
    providers: { model: { managed: true, baseUrl: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'test-key' } },
  });
  const { db, initSchema, setSetting, upsertCharacter, getCharacter } = await import('../src/engine/db.js');
  initSchema();
  setSetting('llm_model', 'test-model');
  const { updateWorldClock, getWorldClock, patchCharacterState, getCharacterState, getIntimateStats, buildCharacterMemoryPromptBlock, listCharacterMemories } =
    await import('../src/engine/memory_service.js');
  const { settleOfflineSession, sendOfflineTurn, regenerateOfflineTurn, createOfflineSession, extractEarlySettleClock,
    getOfflineSessionDetail, listOfflineSessions, updateOfflineTurn, deleteOfflineTurn, deleteOfflineSession } =
    await import('../src/engine/offline_service.js');
  t.after(async () => {
    server.closeAllConnections();
    server.close();
    db.close();
    await rm(directory, { recursive: true, force: true });
  });

  assert.equal(extractEarlySettleClock('{"overnight_sleep": false, "settle_iso": "2026-10-20 16:3'), null);
  assert.equal(extractEarlySettleClock('{"overnight_sleep": false, "settle_iso": "2026-10-20 16:35", "weather": "晴'), null);
  assert.equal(extractEarlySettleClock('<think>{"overnight_sleep": true, "settle_iso": "2030-01-01 09:00", "weather": ""'), null);
  assert.deepEqual(extractEarlySettleClock('{"overnight_sleep": false, "settle_iso": "2026-10-20 16:35", "weather": ""'), {
    settleIso: '2026-10-20 16:35', overnightSleep: false, weather: '',
  });

  const base = Date.UTC(2026, 9, 20, 16, 10);
  const expected = Date.UTC(2026, 9, 20, 16, 35);
  const makeScene = (sid, cid) => {
    upsertCharacter({ id: cid, name: cid, source: 'custom', line_unlocked: 1, is_enabled: 1, mood: '平静' });
    updateWorldClock({ set_world_ms: base, speed: 0 });
    patchCharacterState(cid, { current_location: '咖啡店', current_activity: '面对面喝咖啡', current_outfit: '蓝围巾' });
    db.prepare(`INSERT INTO offline_sessions (id, title, location, character_ids, status, started_world_ms, last_world_ms, scene_summary, created_at, updated_at)
      VALUES (?, '咖啡', '涩谷咖啡店', ?, 'active', ?, ?, '', ?, ?)`).run(sid, JSON.stringify([cid]), base, base, Date.now(), Date.now());
    db.prepare(`INSERT INTO offline_turns (id, session_id, turn_index, role, content, scene_time_label, world_ms, actions_json, created_at)
      VALUES (?, ?, 0, 'narrator', '两人在门口挥手道别。', '', ?, '[]', ?)`).run(`${sid}_t`, sid, base, Date.now());
  };
  const head = '{"overnight_sleep": false, "settle_iso": "2026-10-20 16:35", "weather": "", ';
  const tail = cid => `"scene_summary": "喝了咖啡", "characters": [{"character_id": "${cid}", "mood": "开心",
    "memories": [{"summary": "一起喝了咖啡", "occurred_iso": "2026-10-20 16:10"}],
    "state_patch": {"current_location": "结算写的地点", "location": "结算的旧别名", "current_outfit": "结算写的穿着", "current_activity": "结算写的活动", "inner_thought": "结算写的想法"}}]}`;

  // 1. Clock moves while the reply is still streaming; changes made by a chat in that window survive.
  makeScene('off_a', 'c_a');
  const longTurn = `中段开头${'细节'.repeat(600)}中段结尾`;
  for (let i = 1; i <= 12; i++) {
    db.prepare(`INSERT INTO offline_turns (id, session_id, turn_index, role, content, scene_time_label, world_ms, actions_json, created_at)
      VALUES (?, 'off_a', ?, 'narrator', ?, '', ?, '[]', ?)`).run(`off_a_${i}`, i, i === 5 ? longTurn : `第${i}幕`, base, Date.now() + i);
  }
  assert.ok(buildCharacterMemoryPromptBlock(getCharacter('c_a'), 'line').includes(longTurn));
  let finish;
  respond = (send, end) => { send(head); finish = () => { send(tail('c_a')); end(); }; };
  let ready;
  const readyPromise = new Promise(r => { ready = r; });
  let done = false;
  const running = settleOfflineSession('off_a', { onClockReady: ready }).finally(() => { done = true; });
  assert.equal((await readyPromise).world_ms, expected);
  assert.equal(done, false);
  assert.equal(getWorldClock().world_ms, expected);
  assert.equal(requests[0].reasoning_effort, 'low');
  assert.equal(getOfflineSessionDetail('off_a').session.status, 'active');
  await assert.rejects(sendOfflineTurn('off_a', '继续'), /结算中/);
  await assert.rejects(settleOfflineSession('off_a'), /结算中/);
  const chatContext = buildCharacterMemoryPromptBlock(getCharacter('c_a'), 'line');
  assert.match(chatContext, /刚刚散场/);
  assert.match(chatContext, /挥手道别/);
  assert.ok(chatContext.includes(longTurn));
  assert.doesNotMatch(chatContext, /面对面喝咖啡/);
  // A separately persisted LINE bubble belongs to the new time, not to the ending scene.
  db.prepare(`INSERT INTO line_messages (id, character_id, sender, content, created_at, world_time_ms)
    VALUES ('during-settlement', 'c_a', 'user', '蓝雨伞在北口，明天再拿', ?, ?)`).run(Date.now(), expected);
  db.prepare("UPDATE characters SET mood = '想念' WHERE id = 'c_a'").run();
  // Even an unchanged value may have just been reconfirmed by a newer message.
  patchCharacterState('c_a', { current_location: '聊天里的新地点', outfit: '蓝围巾' });
  updateWorldClock({ set_world_ms: expected + 600_000 });
  finish();
  await running;
  const a = getCharacter('c_a');
  assert.equal(a.mood, '想念');
  assert.equal(getCharacterState(a).current_location, '聊天里的新地点');
  assert.equal(getCharacterState(a).current_outfit, '蓝围巾');
  assert.equal(getCharacterState(a).current_activity, '结算写的活动');
  assert.equal(getWorldClock().world_ms, expected + 600_000);
  assert.equal(getOfflineSessionDetail('off_a').session.status, 'settled');
  assert.ok(!buildCharacterMemoryPromptBlock(getCharacter('c_a'), 'line').includes(longTurn));
  assert.equal(listCharacterMemories('c_a').length, 1);
  assert.equal(db.prepare("SELECT content FROM line_messages WHERE id = 'during-settlement'").get()?.content,
    '蓝雨伞在北口，明天再拿');


  // 2. A cut-off reply after the time was applied: retrying finishes the memories without advancing again.
  makeScene('off_b', 'c_b');
  respond = (send, end) => { send(head); end(); };
  await assert.rejects(settleOfflineSession('off_b'), /结算时间已定/);
  assert.equal(getWorldClock().world_ms, expected);
  assert.equal(getOfflineSessionDetail('off_b').session.status, 'active');
  await assert.rejects(sendOfflineTurn('off_b', '继续'), /结算时间已定/);
  updateWorldClock({ set_world_ms: expected + 900_000 });
  respond = (send, end) => { send(head.replace('16:35', '18:00') + tail('c_b')); end(); };
  const retried = await settleOfflineSession('off_b');
  assert.equal(retried.world_clock.world_ms, expected);
  assert.equal(retried.time_jumped_minutes, 25);
  assert.equal(getWorldClock().world_ms, expected + 900_000);
  assert.match(requests.at(-1).messages[0].content, /结算时间已确定/);
  assert.equal(getCharacter('c_b').mood, '开心');
  assert.equal(listCharacterMemories('c_b').length, 1);
  await assert.rejects(sendOfflineTurn('off_b', '结算后不可续写'), /已结束结算/);
  await assert.rejects(regenerateOfflineTurn('off_b_t'), /已结束结算/);

  await t.test('replaying a completed scene never re-runs the model or mutates the clock or the transcript', async () => {
    const before = requests.length;
    const replay = await settleOfflineSession('off_b');
    assert.equal(requests.length, before);
    assert.equal(replay.already_settled, true);
    assert.equal(replay.summary, retried.summary);
    assert.equal(replay.time_jumped_minutes, 0);
    assert.equal(getWorldClock().world_ms, expected + 900_000);
    assert.equal(listCharacterMemories('c_b').length, 1);
    assert.throws(() => updateOfflineTurn('off_b_t', { content: '改写' }), /已结束结算/);
    assert.throws(() => deleteOfflineTurn('off_b_t', { cascade: true }), /已结束结算/);
    assert.equal(deleteOfflineSession('off_b').ok, true);
    assert.equal(listCharacterMemories('c_b').length, 1);
  });

  await t.test('in-flight settlement is read-only; interrupted scenes can retry but not lose their saved clock', async () => {
    makeScene('off_busy', 'c_busy');
    const scene = () => getOfflineSessionDetail('off_busy').session;
    let release;
    respond = (send, end) => { send(head); release = end; };
    let started;
    const clock = new Promise(resolve => { started = resolve; });
    const pending = assert.rejects(settleOfflineSession('off_busy', { onClockReady: started }), /结算时间已定/);
    await clock;
    try {
      assert.throws(() => updateOfflineTurn('off_busy_t', { content: '改写' }), /结算中/);
      assert.throws(() => deleteOfflineTurn('off_busy_t'), /结算中/);
      assert.throws(() => deleteOfflineSession('off_busy'), /结算中/);
      assert.equal(scene().settling, true);
      assert.equal(scene().awaiting_settlement, false);
      assert.equal(listOfflineSessions().find(s => s.id === 'off_busy').settling, true);
    } finally {
      release();
      await pending;
    }
    assert.equal(scene().settling, false);
    assert.equal(scene().awaiting_settlement, true);
    assert.throws(() => updateOfflineTurn('off_busy_t', { content: '改写' }), /结算时间已定/);
    assert.throws(() => deleteOfflineTurn('off_busy_t', { cascade: true }), /结算时间已定/);
    assert.equal(getWorldClock().world_ms, expected);
    assert.equal(deleteOfflineSession('off_busy').ok, true);
  });

  await t.test('a summary alone, an invalid roster, or a truncated reply never replaces the live scene', async () => {
    makeScene('off_roster', 'c_roster');
    upsertCharacter({ id: 'c_other', name: '同行', source: 'custom', is_enabled: 1 });
    db.prepare('UPDATE offline_sessions SET character_ids = ? WHERE id = ?').run(JSON.stringify(['c_roster', 'c_other']), 'off_roster');
    const actor = JSON.parse(head + tail('c_roster')).characters[0];
    const absent = { character_id: 'c_other', memories: [], mood: '不可写入' };
    const reply = (characters, finish) => {
      respond = (send, end) => {
        send(head + '"scene_summary":"喝咖啡","characters":' + JSON.stringify(characters) + '}', finish);
        end();
      };
    };
    const interrupted = () => {
      assert.equal(getOfflineSessionDetail('off_roster').session.awaiting_settlement, true);
      assert.equal(getCharacter('c_roster').mood, '平静');
      assert.equal(listCharacterMemories('c_roster').length, 0);
      assert.match(buildCharacterMemoryPromptBlock(getCharacter('c_roster'), 'line'), /挥手道别/);
      assert.equal(getWorldClock().world_ms, expected);
    };
    respond = (send, end) => { send(head + '"scene_summary":"喝咖啡"}'); end(); };
    await assert.rejects(settleOfflineSession('off_roster'), /结算时间已定/);
    interrupted();
    for (const rows of [
      [],
      [actor],
      [actor, actor],
      [actor, { character_id: 'c_other' }],
      [actor, { character_id: 'unknown', memories: [] }],
      [{ ...actor, memories: [] }, absent],
      [{ ...actor, memories: [{ summary: ' ' }] }, absent],
      [{ ...actor, memories: [{ summary: {} }] }, absent],
    ]) {
      reply(rows);
      await assert.rejects(settleOfflineSession('off_roster'), /结算时间已定/);
      interrupted();
    }
    reply([actor, absent], 'length');
    await assert.rejects(settleOfflineSession('off_roster'), /结算时间已定/);
    interrupted();
    reply([actor, absent], 'stop');
    await settleOfflineSession('off_roster');
    assert.equal(getOfflineSessionDetail('off_roster').session.status, 'settled');
    assert.equal(listCharacterMemories('c_roster').length, 1);
    assert.equal(listCharacterMemories('c_other').length, 0);
    assert.notEqual(getCharacter('c_other').mood, '不可写入');
  });

  await t.test('a late write failure rolls back all character updates but not the clock; retry writes once', async () => {
    makeScene('off_abort', 'c_abort');
    const payload = JSON.parse(head + tail('c_abort'));
    payload.characters[0].intimate_delta = { sex: 1 };
    const initialCount = getIntimateStats('c_abort').sex_count;
    respond = (send, end) => { send(JSON.stringify(payload)); end(); };
    db.exec(`CREATE TEMP TRIGGER abort_last_write BEFORE UPDATE OF status ON offline_sessions
      WHEN NEW.id = 'off_abort' AND NEW.status = 'settled' BEGIN SELECT RAISE(FAIL, 'interrupted write'); END`);
    try {
      await assert.rejects(settleOfflineSession('off_abort'), /interrupted write/);
    } finally {
      db.exec('DROP TRIGGER abort_last_write');
    }
    assert.equal(getWorldClock().world_ms, expected);
    assert.equal(getOfflineSessionDetail('off_abort').session.awaiting_settlement, true);
    assert.equal(listCharacterMemories('c_abort').length, 0);
    assert.equal(getCharacter('c_abort').mood, '平静');
    assert.equal(getIntimateStats('c_abort').sex_count, initialCount);
    assert.equal(getCharacterState('c_abort').current_activity, '面对面喝咖啡');
    updateWorldClock({ set_world_ms: expected + 900_000 });
    await settleOfflineSession('off_abort');
    assert.equal(getWorldClock().world_ms, expected + 900_000);
    assert.equal(listCharacterMemories('c_abort').length, 1);
    assert.equal(getCharacter('c_abort').mood, '开心');
    assert.equal(getCharacterState('c_abort').current_activity, '结算写的活动');
    assert.equal((await settleOfflineSession('off_abort')).already_settled, true);
    assert.equal(getIntimateStats('c_abort').sex_count, initialCount + 1);
  });

  await t.test('failure to persist the checkpoint cannot advance the world clock', async () => {
    makeScene('off_clock', 'c_clock');
    respond = (send, end) => { send(head + tail('c_clock')); end(); };
    db.exec(`CREATE TEMP TRIGGER abort_clock BEFORE UPDATE OF settle_clock_json ON offline_sessions
      WHEN NEW.id = 'off_clock' AND NEW.settle_clock_json != '' BEGIN SELECT RAISE(FAIL, 'clock write failed'); END`);
    try {
      await assert.rejects(settleOfflineSession('off_clock'), /clock write failed/);
    } finally {
      db.exec('DROP TRIGGER abort_clock');
    }
    assert.equal(getWorldClock().world_ms, base);
    assert.equal(getOfflineSessionDetail('off_clock').session.awaiting_settlement, false);
    assert.equal(listCharacterMemories('c_clock').length, 0);
  });

  await t.test('a restored scene cannot receive late results from a different checkpoint', async () => {
    makeScene('off_stale', 'c_stale');
    respond = (send, end) => { send(head + tail('c_stale')); end(); };
    await assert.rejects(settleOfflineSession('off_stale', {
      onClockReady: () => db.prepare("UPDATE offline_sessions SET settle_clock_json = '' WHERE id = ?").run('off_stale'),
    }), /场景/);
    assert.equal(listCharacterMemories('c_stale').length, 0);
    assert.equal(getOfflineSessionDetail('off_stale').session.status, 'active');
  });

  await t.test('same-minute events stay ordered at the actual scene time, even with a future model date', async () => {
    makeScene('off_time', 'c_time');
    const body = JSON.parse(head + tail('c_time'));
    body.characters[0].memories = [
      { summary: '取回雨伞', occurred_iso: '2026-10-20 16:10' },
      { summary: '挥手', occurred_iso: '2026-10-20 16:10' },
      { summary: '道别', occurred_iso: '2026-10-21 16:10' },
    ];
    respond = (send, end) => { send(JSON.stringify(body)); end(); };
    await settleOfflineSession('off_time');
    assert.deepEqual(listCharacterMemories('c_time').map(m => [m.summary, m.world_time_ms]),
      [['道别', base], ['挥手', base], ['取回雨伞', base]]);
  });

  await t.test('a solo scene also resumes from its checkpoint rather than advancing twice', async () => {
    makeScene('off_solo', 'c_solo');
    db.prepare("UPDATE offline_sessions SET character_ids = '[]' WHERE id = ?").run('off_solo');
    respond = (send, end) => { send('我在咖啡店独自度过了下午。'); end(); };
    db.exec(`CREATE TEMP TRIGGER abort_solo BEFORE UPDATE OF status ON offline_sessions
      WHEN NEW.id = 'off_solo' AND NEW.status = 'settled' BEGIN SELECT RAISE(FAIL, 'interrupted solo'); END`);
    try {
      await assert.rejects(settleOfflineSession('off_solo', { timeMode: 'next_morning' }), /interrupted solo/);
    } finally {
      db.exec('DROP TRIGGER abort_solo');
    }
    const parked = getWorldClock().world_ms;
    assert.ok(parked > base);
    assert.equal(getOfflineSessionDetail('off_solo').session.awaiting_settlement, true);
    updateWorldClock({ set_world_ms: parked + 900_000 });
    const result = await settleOfflineSession('off_solo', { timeMode: 'next_morning' });
    assert.equal(getWorldClock().world_ms, parked + 900_000);
    assert.equal(result.world_clock.world_ms, parked);
    assert.equal(getOfflineSessionDetail('off_solo').session.awaiting_settlement, false);
    assert.equal((await settleOfflineSession('off_solo')).already_settled, true);
  });

  // 3. Multi-day progression uses reasoning_effort: 'high', injects llm_system_extra + boundaries + both overall & per-char directives into Phase 1 & Phase 2, and saves multi-segment 1st-person memories.
  // Keep prior fixtures out of the ensemble and the optional background world update.
  db.prepare('UPDATE characters SET is_enabled = 0').run();
  setSetting('llm_system_extra', '【全局铁律】相泽凛与丈夫关系融洽，对男主含蓄未越界。');
  upsertCharacter({
    id: 'c_rin',
    name: '相泽凛',
    source: 'custom',
    line_unlocked: 1,
    is_enabled: 1,
    backstory: '从小照顾男主长大的温柔邻家姐姐。',
    boundaries: '绝不背叛婚姻发生实质越界',
    pro_profile: { relationship: '温柔照顾起居的邻家姐姐', author_notes: '严禁写肉体出轨' },
    nsfw_preferences: { style: '温柔', fetish_tags: ['人妻'] },
  });
  updateWorldClock({ set_world_ms: base, speed: 0 });
  let step = 0;
  respond = (send, end) => {
    step++;
    if (step === 1) {
      send('<chronicle>这三天里相泽凛只是端来关东煮照顾起居，两人始终守着分寸。</chronicle>');
    } else {
      send(
        JSON.stringify({
          settle_iso: '2026-10-23 17:00',
          location: '涩谷公寓',
          weather: '秋晴',
          title: '守礼的日常',
          scene_summary: '三天温和守礼的邻里日常',
          characters: [
            {
              character_id: 'c_rin',
              met_user_in_person: true,
              mood: '温和',
              memories: [
                { summary: '第一天傍晚我炖了关东煮端去隔壁看望他', occurred_iso: '2026-10-21 18:30' },
                { summary: '第三天下午我和丈夫一起去超市采购了晚餐食材', occurred_iso: '2026-10-23 16:00' },
                { summary: '回家后我收好采购的食材', occurred_iso: '2026-10-23 17:45' },
              ],
              state_patch: { current_location: '自家厨房', current_activity: '准备晚饭', relationship_update: '' },
              intimate_delta: { partner: '你', sex: 0, oral: 0, paizuri: 0, anal: 0 },
            },
          ],
          peer_events: [],
          social_posts: [],
        })
      );
    }
    end();
  };
  await createOfflineSession({
    characterIds: ['c_rin'],
    multiDayMode: true,
    advanceDays: 3,
    openingPrompt: '注意我和姐姐没有挑明，也没有越界',
    charDirectives: { c_rin: '保持分寸，和丈夫关系融洽' },
    allowProactiveLine: false,
    allowSocialPosts: false,
  });
  assert.equal(step, 2);
  const [phase1Req, phase2Req] = requests.slice(-2);
  assert.equal(phase1Req.reasoning_effort, 'high');
  assert.equal(phase2Req.reasoning_effort, 'high');
  const p1All = phase1Req.messages.map(m => m.content).join('\n');
  assert.match(p1All, /相泽凛与丈夫关系融洽，对男主含蓄未越界/);
  assert.match(p1All, /严禁写肉体出轨/);
  assert.match(p1All, /从小照顾男主长大的温柔邻家姐姐/);
  assert.match(p1All, /做爱=0 \/ 口交=0 \/ 乳交=0 \/ 肛交=0/);
  assert.doesNotMatch(p1All, /亲密偏好=温柔 \/ 人妻/);
  assert.match(p1All, /注意我和姐姐没有挑明，也没有越界/);
  assert.match(p1All, /保持分寸，和丈夫关系融洽/);
  assert.deepEqual(
    listCharacterMemories('c_rin').map(m => m.summary),
    ['回家后我收好采购的食材', '第三天下午我和丈夫一起去超市采购了晚餐食材', '第一天傍晚我炖了关东煮端去隔壁看望他']
  );
  assert.equal(listCharacterMemories('c_rin')[0].world_time_ms, Date.UTC(2026, 9, 23, 17, 0));
});
