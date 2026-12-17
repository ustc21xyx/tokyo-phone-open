import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initializeWorker } from '../src/engine/runtime.js';

const directory = await mkdtemp(path.join(tmpdir(), 'tokyo-line-bridge-'));
const server = http.createServer((req, res) => {
  req.resume();
  const content = '<now_plot>你绕过路口。</now_plot><action>继续</action><scene_ill>{"scene_tags":"crosswalk"}</scene_ill>';
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  res.end(`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
initializeWorker({
  dataDir: directory,
  providers: { model: { managed: true, baseUrl: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'test' } },
});
const { db, initSchema, setSetting, upsertCharacter } = await import('../src/engine/db.js');
initSchema();
setSetting('llm_model', 'test-model');
const { updateWorldClock } = await import('../src/engine/memory_service.js');
const { dispatchOfflineSentLineMessages, deleteOfflineTurn } = await import('../src/engine/offline_service.js');
test.after(async () => {
  await new Promise(resolve => setImmediate(resolve));
  server.closeAllConnections();
  server.close();
  db.close();
  await rm(directory, { recursive: true, force: true });
});

const base = Date.UTC(2026, 9, 20, 16, 10);
function scene(sid) {
  updateWorldClock({ set_world_ms: base, speed: 0 });
  upsertCharacter({ id: sid, name: '小樱', source: 'custom', line_unlocked: true, mood: '平静' });
  db.prepare(`INSERT INTO offline_sessions (id, title, location, started_world_ms, last_world_ms, created_at, updated_at)
    VALUES (?, '散步', '涩谷', ?, ?, 1, 1)`).run(sid, base, base);
  const turn = db.prepare(`INSERT INTO offline_turns (id, session_id, turn_index, role, content, world_ms, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 1)`);
  turn.run(sid + '_0', sid, 0, 'narrator', '你从车站出来。', base);
  turn.run(sid + '_1', sid, 1, 'user', '给小樱发个消息说快到了', base);
  turn.run(sid + '_2', sid, 2, 'narrator', '你告诉小樱快到了。', base);
  turn.run(sid + '_3', sid, 3, 'narrator', '你再发了一次。', base);
  const manual = text => db.prepare(`INSERT INTO line_messages (id, character_id, sender, content, is_read, created_at, world_time_ms)
    VALUES (?, ?, 'user', ?, 0, ?, ?)`).run(sid + text, sid, text, Date.now() + 1, base);
  const send = (i, replyFn) => dispatchOfflineSentLineMessages({
    sessionId: sid, narratorTurnId: sid + '_' + i, worldMs: base,
    sentList: [{ char_id: sid, text: '快到了' }], userInputText: '给小樱发个消息说快到了', replyFn,
  });
  const texts = () => db.prepare('SELECT content FROM line_messages WHERE character_id = ? ORDER BY rowid').all(sid).map(m => m.content);
  return { send, texts, manual };
}

test('a failed background photo does not kill chat, and explicit rendering still rejects', async () => {
  const { enqueueNaiRender, getQueueStatus } = await import('../src/engine/nai_service.js');
  const { send, texts } = scene('photo');
  await Promise.all(send(2, async () => ({
    messages: ['我在这里'],
    photo: { caption: '咖啡店的招牌', scene_tags: 'cafe storefront, no humans' },
  })));
  await new Promise(resolve => setImmediate(resolve)); // let a fire-and-forget rejection surface
  const job = getQueueStatus().jobs.find(j => j.character_id === 'photo');
  assert.equal(job.status, 'error');
  assert.match(job.error, /请先配置 NovelAI/);
  assert.deepEqual(texts(), ['快到了', '我在这里', '']);
  const explicit = enqueueNaiRender({ prompt: 'rainy street, no humans' });
  await assert.rejects(explicit.promise, /请先配置 NovelAI/);
  assert.equal(getQueueStatus().active_count, 0);
});

test('an explicit worldline rewind keeps pre-turn LINE but rewinds later LINE in that chat', async () => {
  const { send, texts } = scene('rewind');
  const insert = db.prepare(`INSERT INTO line_messages (id, character_id, sender, content, created_at, world_time_ms)
    VALUES (?, 'rewind', 'user', ?, ?, ?)`);
  insert.run('before-turn', '回拨前的消息', Date.now() - 5000, base);
  await Promise.all(send(2, async () => ({ messages: ['西门等你'] })));
  insert.run('after-turn', '这一段之后的消息', Date.now() + 5000, base);
  assert.ok(texts().includes('这一段之后的消息'));
  deleteOfflineTurn('rewind_2', { cascade: true });
  assert.deepEqual(texts(), ['回拨前的消息']);
});
