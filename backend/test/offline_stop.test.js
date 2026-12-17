import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initializeWorker } from '../src/engine/runtime.js';

test('stopping an offline generation aborts the model call and leaves the scene consistent', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'tokyo-offline-stop-test-'));
  let streamed = '';
  let calls = 0;
  let aborted = 0;
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      calls++;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.on('close', () => { aborted++; });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: streamed } }] })}\n\n`);
      // never finishes on its own
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  initializeWorker({
    dataDir: directory,
    providers: { model: { managed: true, baseUrl: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'test-key' } },
  });
  const { db, initSchema, setSetting } = await import('../src/engine/db.js');
  initSchema();
  setSetting('llm_model', 'test-model');
  const { getWorldClock, updateWorldClock } = await import('../src/engine/memory_service.js');
  const { createOfflineSession, sendOfflineTurn, regenerateOfflineTurn, stopOfflineGeneration, getOfflineSessionDetail,
    settleOfflineSession, updateOfflineTurn, deleteOfflineTurn, deleteOfflineSession } =
    await import('../src/engine/offline_service.js');
  t.after(async () => {
    server.closeAllConnections();
    server.close();
    db.close();
    await rm(directory, { recursive: true, force: true });
  });

  const base = Date.UTC(2026, 9, 20, 18, 0);
  updateWorldClock({ set_world_ms: base, speed: 0 });
  db.prepare(`INSERT INTO offline_sessions (id, title, location, character_ids, status, started_world_ms, last_world_ms, scene_summary, created_at, updated_at)
    VALUES ('s', '散步', '涩谷', '[]', 'active', ?, ?, '', 1, 1)`).run(base, base);
  db.prepare(`INSERT INTO offline_turns (id, session_id, turn_index, role, content, scene_time_label, world_ms, actions_json, created_at)
    VALUES ('s_0', 's', 0, 'narrator', '开场', '', ?, '[]', 1)`).run(base);
  const rows = () => getOfflineSessionDetail('s').turns.map(x => [x.role, x.content]);
  const until = async check => {
    for (let i = 0; i < 400 && !check(); i++) await new Promise(r => setTimeout(r, 10));
    assert.ok(check());
  };

  assert.deepEqual(await stopOfflineGeneration('s'), { stopped: false });

  // Prose already on screen is kept; options and state changes are not applied.
  streamed = '<scene_time>2026-10-20T19:30|星期二|暮|晴</scene_time><now_plot>两人走到坡道上，她停下脚步';
  await sendOfflineTurn('s', '往前走', { async: true });
  await until(() => getOfflineSessionDetail('s').streaming_text.includes('停下脚步'));
  assert.throws(() => updateOfflineTurn('s_0', { content: '并发修改' }), /生成中/);
  assert.throws(() => deleteOfflineTurn('s_0'), /生成中/);
  assert.throws(() => deleteOfflineSession('s'), /生成中/);
  await assert.rejects(settleOfflineSession('s'), /生成中/);
  await assert.rejects(sendOfflineTurn('s', '第二次点击'), /生成中/);
  await assert.rejects(regenerateOfflineTurn('s_0'), /生成中/);
  const kept = await stopOfflineGeneration('s');
  assert.equal(kept.stopped, true);
  assert.equal(kept.kept_partial, true);
  assert.equal(kept.restored_input, undefined, 'the message is never handed back to the composer');
  let detail = getOfflineSessionDetail('s');
  assert.equal(detail.generating, false);
  assert.equal(detail.last_error, '');
  assert.deepEqual(rows(), [['narrator', '开场'], ['user', '往前走'], ['narrator', '两人走到坡道上，她停下脚步']]);
  assert.equal(getWorldClock().world_ms, base);
  await until(() => aborted === 1);

  // Nothing written yet: the action just stays where it was sent, with no reply and nothing handed back to the composer.
  streamed = '<draft>构思中';
  await sendOfflineTurn('s', '换个话题', { async: true });
  await until(() => calls === 2);
  const taken = await stopOfflineGeneration('s');
  assert.equal(taken.stopped, true);
  assert.equal(taken.restored_input, undefined);
  assert.equal(taken.kept_partial, false);
  assert.equal(rows().length, 4);
  assert.deepEqual(rows()[3], ['user', '换个话题']);
  assert.equal(getOfflineSessionDetail('s').last_error, '');
  assert.equal(calls, 2); // no automatic continuation after a stop

  // A stopped regeneration with no text leaves the action in place.
  await regenerateOfflineTurn(getOfflineSessionDetail('s').turns[2].id, { async: true });
  await until(() => calls === 3);
  assert.equal((await stopOfflineGeneration('s')).stopped, true);
  assert.deepEqual(rows(), [['narrator', '开场'], ['user', '往前走']]);
  assert.equal(getOfflineSessionDetail('s').generating, false);

  // A stopped quick outing applies nothing and removes the planned scene.
  const quick = await createOfflineSession({ characterIds: [], location: '新宿', startIso: '', quickMode: true, async: true });
  await until(() => calls === 4);
  const removed = await stopOfflineGeneration(quick.session.id);
  assert.equal(removed.removed_session, true);
  assert.equal(getOfflineSessionDetail(quick.session.id), null);
  assert.equal(getWorldClock().world_ms, base);

  // A stopped opening is not restarted by viewing it again.
  const opening = await createOfflineSession({ characterIds: [], location: '新宿', openingPrompt: '随便逛逛', async: true });
  await until(() => calls === 5);
  assert.equal((await stopOfflineGeneration(opening.session.id)).stopped, true);
  const reopened = getOfflineSessionDetail(opening.session.id);
  assert.equal(reopened.generating, false);
  assert.equal(reopened.last_error, '已终止生成');
});
