import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initializeWorker } from '../src/engine/runtime.js';

const directory = await mkdtemp(path.join(tmpdir(), 'tokyo-line-bridge-'));
const narrative = '<now_plot>你给绘里发去「快到了」。</now_plot><action>继续</action>' +
  '<scene_ill>{"scene_tags":"crosswalk","sent_line_messages":[]}</scene_ill>';
const server = http.createServer((req, res) => {
  req.resume();
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: narrative }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
initializeWorker({
  dataDir: directory,
  providers: { model: { managed: true, baseUrl: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'test' } },
});
const { db, initSchema, setSetting, upsertCharacter, getCharacter } = await import('../src/engine/db.js');
initSchema();
setSetting('llm_model', 'test-model');
const { updateWorldClock } = await import('../src/engine/memory_service.js');
const {
  dispatchOfflineSentLineMessages,
  extractFallbackSentLineMessagesFromPlot, sendOfflineTurn,
} = await import('../src/engine/offline_service.js');
test.after(async () => {
  await new Promise(resolve => setImmediate(resolve));
  server.closeAllConnections();
  server.close();
  db.close();
  await rm(directory, { recursive: true, force: true });
});

test('legacy narration requires actual delivery, one recipient and an unambiguous quote', () => {
  const yumi = { id: 'yumi', name: '由美' };
  const sakura = { id: 'sakura', name: '小樱' };
  const request = '给小樱发个消息说快到了';
  const parse = (plot, input = request, roster = [yumi, sakura]) =>
    extractFallbackSentLineMessagesFromPlot(plot, input, [], roster);
  const expected = [{ char_id: sakura.id, text: '快到了', photo_desc: '' }];
  const sent = '想起由美早上的叮嘱。\n你给小樱发去「快到了」。';
  assert.deepEqual(parse(sent), expected);
  assert.deepEqual(parse(sent, request, [sakura, yumi]), expected);
  assert.deepEqual(parse('你打开小樱的聊天页面。\n「快到了」\n你按下发送。'), expected);
  assert.deepEqual(parse('你打开了小樱的聊天页面，输入「快到了」。'), []);
  assert.deepEqual(parse('你给小樱输入「快到了」，想了想，还是没点发送。'), []);
  assert.deepEqual(parse(sent, '先不要给小樱发消息'), []);
  assert.deepEqual(parse('你给由美发去「快到了」。'), []);
  assert.deepEqual(parse('小樱给你发去「快到了」。'), []);
  assert.deepEqual(parse('你给小樱发去「快到了」，由美在旁边说「等一下」。'), []);
  assert.deepEqual(parse(sent, request, [sakura, { ...sakura, id: 'another' }]), []);
});

test('explicit metadata cannot invent a send, choose namesakes or unlock a stranger', async () => {
  const add = (id, name, allowed) => upsertCharacter({ id, name, source: 'custom', line_unlocked: allowed });
  add('yumi', '由美', true);
  add('eri', '绘里', true);
  add('stranger', '路人', false);
  add('m1', '美咲', true);
  add('m2', '美咲', true);
  const dispatch = (input, charId, plot = '') => dispatchOfflineSentLineMessages({
    sentList: [{ char_id: charId, text: '明天见' }], userInputText: input, plot,
    replyFn: async () => null,
  });
  assert.equal(dispatch('看一眼绘里发给我的消息', 'eri').length, 0);
  assert.equal(dispatch('给绘里发消息，说明天由美会来', 'yumi').length, 0);
  assert.equal(dispatch('回复绘里说明天见', 'eri', '你打完字，还是没有按下发送。').length, 0);
  assert.equal(dispatch('给美咲发个消息说明天见', '美咲').length, 0);
  assert.equal(dispatch('给路人发个消息说明天见', 'stranger').length, 0);
  assert.equal(getCharacter('stranger').line_unlocked, false);
  assert.equal(dispatch('回复绘里「明天见」', 'eri').length, 1);

  const base = Date.UTC(2026, 9, 20, 16, 10);
  updateWorldClock({ set_world_ms: base, speed: 0 });
  db.prepare(`INSERT INTO offline_sessions (id, title, location, started_world_ms, last_world_ms, created_at, updated_at)
    VALUES ('empty', '散步', '涩谷', ?, ?, 1, 1)`).run(base, base);
  db.prepare(`INSERT INTO offline_turns (id, session_id, turn_index, role, content, world_ms, created_at)
    VALUES ('empty_0', 'empty', 0, 'narrator', '从车站出来。', ?, 1)`).run(base);
  await sendOfflineTurn('empty', '给绘里发个消息说快到了');
  const messages = db.prepare("SELECT content FROM line_messages WHERE character_id = 'eri'").all();
  assert.deepEqual(messages.map(m => m.content), ['明天见'], 'empty structured list overrides prose');
});
