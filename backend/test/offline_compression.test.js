import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initializeWorker } from '../src/engine/runtime.js';

test('long offline scenes are compressed into memories, and turns hide only after that succeeds', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'tokyo-offline-compress-test-'));
  await writeFile(
    path.join(directory, 'st_offline_preset.json'),
    JSON.stringify({
      prompts: [{ identifier: 'charDescription', marker: true }, { identifier: 'chatHistory', marker: true }],
      prompt_order: [{ character_id: 100001, order: [{ identifier: 'charDescription', enabled: true }, { identifier: 'chatHistory', enabled: true }] }],
    })
  );
  const requests = [];
  let reply;
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', chunk => { raw += chunk; });
    req.on('end', () => {
      requests.push(JSON.parse(raw));
      const { content, finish = 'stop', before } = reply();
      before?.();
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: finish }] })}\n\n`);
      res.end('data: [DONE]\n\n');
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
  setSetting('offline_compress_retry_delay_ms', 0);
  const { buildCharacterMemoryPromptBlock, listCharacterMemories } = await import('../src/engine/memory_service.js');
  const { compileOfflineMessages, getOfflineSessionDetail, updateOfflineTurn, deleteOfflineTurn, deleteOfflineSession, settleOfflineSession } =
    await import('../src/engine/offline_service.js');
  const { compressOfflineHistory, holdOfflineCompression } = await import('../src/engine/offline_compression.js');
  t.after(async () => {
    server.closeAllConnections();
    server.close();
    db.close();
    await rm(directory, { recursive: true, force: true });
  });

  const base = Date.UTC(2026, 9, 20, 18, 0);
  const makeScene = (sid, turns, cast) => {
    for (const id of cast) upsertCharacter({ id, name: id, source: 'custom', line_unlocked: 1, is_enabled: 1 });
    db.prepare(`INSERT INTO offline_sessions (id, title, location, character_ids, status, started_world_ms, last_world_ms, scene_summary, created_at, updated_at)
      VALUES (?, '长场景', '涩谷', ?, 'active', ?, ?, '', 1, 1)`).run(sid, JSON.stringify(cast), base, base);
    for (let i = 0; i < turns; i++) {
      db.prepare(`INSERT INTO offline_turns (id, session_id, turn_index, role, content, scene_time_label, world_ms, actions_json, created_at)
        VALUES (?, ?, ?, ?, ?, '', ?, '[]', ?)`).run(`${sid}_${i}`, sid, i, i % 2 ? 'narrator' : 'user', `原文<${i}>`, base + i * 60000, i);
    }
  };
  const promptOf = (sid, cid) => {
    const session = db.prepare('SELECT * FROM offline_sessions WHERE id = ?').get(sid);
    const turns = db.prepare('SELECT * FROM offline_turns WHERE session_id = ? ORDER BY turn_index').all(sid);
    return compileOfflineMessages(session, [getCharacter(cid)], turns, '继续').messages.map(m => m.content).join('\n');
  };
  const good = (cast, text) => () => ({
    content: JSON.stringify({ characters: cast.map(id => ({ character_id: id, memories: [{ summary: `${text}-${id}`, occurred_iso: '2026-10-20 18:10' }] })) }),
  });

  // Not due before 30 turns plus the 5-turn delay; a solo outing is never compressed.
  makeScene('short', 34, ['c0']);
  makeScene('solo', 60, []);
  assert.equal(await compressOfflineHistory('short'), 0);
  assert.equal(await compressOfflineHistory('solo'), 0);
  assert.equal(requests.length, 0);

  // Any unusable reply leaves every turn visible and writes nothing.
  makeScene('s', 36, ['c1', 'c2']);
  const bad = [
    { ...good(['c1', 'c2'], '截断')(), finish: 'length' },
    { content: '抱歉。' },
    good(['c1'], '漏了人')(),
    { content: '{"characters":[{"character_id":"c1","memories":[]},{"character_id":"c2","memories":[]}]}' },
  ];
  for (const response of bad) {
    reply = () => response;
    assert.equal(await compressOfflineHistory('s'), 0);
    assert.ok(promptOf('s', 'c1').includes('原文<0>'));
    assert.equal(listCharacterMemories('c1').length, 0);
  }

  // Nothing is written while settlement holds the scene.
  const release = holdOfflineCompression('s');
  reply = good(['c1', 'c2'], '结算中');
  assert.equal(await compressOfflineHistory('s'), 0);
  release();

  // Success: the first 30 turns become memories and only then leave the offline prompt and the chat context.
  reply = good(['c1', 'c2'], '第一批记忆');
  assert.equal(await compressOfflineHistory('s'), 1);
  assert.equal(requests.at(-1).reasoning_effort, undefined);
  assert.equal(listCharacterMemories('c1')[0].source, 'offline');
  for (const context of [promptOf('s', 'c1'), buildCharacterMemoryPromptBlock(getCharacter('c1'), 'line')]) {
    assert.ok(context.includes('第一批记忆-c1'));
    assert.ok(!context.includes('原文<0>') && !context.includes('原文<29>'));
    assert.ok(context.includes('原文<30>') && context.includes('原文<35>'));
  }
  assert.equal(getOfflineSessionDetail('s').turns.length, 36);
  assert.equal(getOfflineSessionDetail('s').session.compressed_history_json, undefined);

  // Editing or rolling back a compressed turn removes the memories and shows the turns again.
  updateOfflineTurn('s_4', { content: '改过的<4>' });
  assert.equal(listCharacterMemories('c1').length, 0);
  assert.ok(promptOf('s', 'c1').includes('改过的<4>'));
  assert.equal(await compressOfflineHistory('s'), 1);
  deleteOfflineTurn('s_10', { cascade: true });
  assert.equal(listCharacterMemories('c2').length, 0);
  assert.ok(promptOf('s', 'c1').includes('原文<9>'));

  // An edit made while the model is writing discards that reply.
  makeScene('race', 36, ['c3']);
  reply = () => ({ ...good(['c3'], '过时')(), before: () => db.prepare("UPDATE offline_turns SET content = '中途改动' WHERE id = 'race_2'").run() });
  assert.equal(await compressOfflineHistory('race'), 0);
  assert.equal(listCharacterMemories('c3').length, 0);

  // A backlog is caught up; deleting the unsettled scene takes its memories with it.
  makeScene('gone', 66, ['c4']);
  reply = good(['c4'], '积压');
  assert.equal(await compressOfflineHistory('gone'), 2);
  assert.match(requests.at(-1).messages[1].content, /积压-c4/);
  deleteOfflineSession('gone');
  assert.equal(listCharacterMemories('c4').length, 0);

  // Settlement is told what was already recorded; those memories survive it and later deletion.
  makeScene('done', 36, ['c5']);
  reply = good(['c5'], '过程记忆');
  assert.equal(await compressOfflineHistory('done'), 1);
  reply = () => ({
    content: '{"overnight_sleep":false,"settle_iso":"2026-10-20 19:00","weather":"","scene_summary":"结束","characters":[{"character_id":"c5","memories":[{"summary":"收尾记忆"}]}]}',
  });
  await settleOfflineSession('done');
  assert.match(requests.at(-1).messages[1].content, /recorded_this_scene":\["过程记忆-c5"\]/);
  deleteOfflineSession('done');
  assert.deepEqual(listCharacterMemories('c5').map(m => m.summary).sort(), ['收尾记忆', '过程记忆-c5'].sort());

  // Settlement may legitimately have nothing left to add after all relevant events were already recorded.
  makeScene('recorded', 36, ['c_recorded']);
  reply = good(['c_recorded'], '已记下');
  assert.equal(await compressOfflineHistory('recorded'), 1);
  reply = () => ({ content: '{"scene_summary":"结束","characters":[{"character_id":"c_recorded","memories":[]}]}' });
  await settleOfflineSession('recorded');
  assert.equal(getOfflineSessionDetail('recorded').session.status, 'settled');
  assert.equal(listCharacterMemories('c_recorded').length, 1);

  // Multi-segment memories per participant stay intact in chronological order, while absent cast members keep [].
  makeScene('compact', 36, ['c6', 'c7', 'c8']);
  reply = () => ({
    content: JSON.stringify({
      characters: [
        {
          character_id: 'c6',
          memories: [
            { summary: '我在厨房用高汤煮了素面端给他，他刚拿起筷子又反胃干呕', occurred_iso: '2026-10-20 18:10' },
            { summary: '我扶他回沙发躺下喂了温水，并和他约好周末一起去镰仓散心', occurred_iso: '2026-10-20 18:10' },
            { summary: '临睡前我把公寓备用钥匙交给了他，默许他随时过来留宿', occurred_iso: '2026-10-20 22:30' },
          ],
        },
        {
          character_id: 'c7',
          memories: [
            { summary: '我下班回公寓撞见姐姐在沙发边照顾反胃的他，顺手帮他们去玄关拿了胃药', occurred_iso: '2026-10-20 18:25' },
          ],
        },
        { character_id: 'c8', memories: [] },
      ],
    }),
  });
  assert.equal(await compressOfflineHistory('compact'), 1);
  assert.match(requests.at(-1).messages[0].content, /严格第一人称「我」/);
  assert.match(requests.at(-1).messages[0].content, /按小事件拆分成多段短记忆/);
  assert.equal(listCharacterMemories('c8').length, 0);
  assert.equal(listCharacterMemories('c7').length, 1);
  assert.deepEqual(listCharacterMemories('c6').map(m => m.world_time_ms),
    [base + 29 * 60_000, base + 10 * 60_000, base + 10 * 60_000]);
  assert.deepEqual(
    listCharacterMemories('c6').map(m => m.summary),
    [
      '临睡前我把公寓备用钥匙交给了他，默许他随时过来留宿',
      '我扶他回沙发躺下喂了温水，并和他约好周末一起去镰仓散心',
      '我在厨房用高汤煮了素面端给他，他刚拿起筷子又反胃干呕',
    ]
  );

  // Intra-turn auto-continuation stitches mid-JSON PROHIBITED_CONTENT / length cuts, and intra-turn retry recovers transient bad replies.
  makeScene('recover', 36, ['c9', 'c10']);
  let recoverCalls = 0;
  reply = () => {
    recoverCalls++;
    if (recoverCalls === 1) {
      // Missing c10 on attempt 1 -> triggers intra-turn retry
      return good(['c9'], '漏了同伴')();
    }
    if (recoverCalls === 2) {
      // Attempt 2 starts valid JSON then gets cut mid-string by length/filter
      return {
        content: '{"characters":[{"character_id":"c9","memories":[{"summary":"我在玄关帮他拍掉大衣上的雨水',
        finish: 'length',
      };
    }
    // Continuation seamlessly finishes the JSON with clean stop
    return {
      content: '，顺手递给他一条干毛巾","occurred_iso":"2026-10-20 18:15"}]},{"character_id":"c10","memories":[]}]}',
      finish: 'stop',
    };
  };
  assert.equal(await compressOfflineHistory('recover'), 1);
  assert.equal(recoverCalls, 3);
  assert.deepEqual(
    listCharacterMemories('c9').map(m => m.summary),
    ['我在玄关帮他拍掉大衣上的雨水，顺手递给他一条干毛巾']
  );
});
