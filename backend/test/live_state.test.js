import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initializeWorker } from '../src/engine/runtime.js';
import { applyLiveStatePatch, liveStateAt, reconcileSettlementPatch } from '../src/engine/live_state.js';

// Use a fresh worker and a loopback model, not the shared chat history of a different test.
const directory = await mkdtemp(path.join(tmpdir(), 'tokyo-live-state-'));
const receivedRequests = [];
const server = http.createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  const request = JSON.parse(body);
  receivedRequests.push(request);
  const system = request.messages.find(m => m.role === 'system').content;
  let content;
  if (system.includes('东京都市时空调度器')) {
    // No location: force the deterministic fallback used when the scheduler cannot choose.
    content = JSON.stringify({ start_iso: '2026-11-18 15:30', location: '' });
  } else if (system.includes('LINE 自然来信生成引擎')) {
    content = JSON.stringify({ senders: [{ character_id: 'proactive', messages: ['午安！'] }] });
  } else {
    content = '<now_plot>她笑着挥手。</now_plot><action>打声招呼</action><scene_ill>{"scene_tags":"daylight"}</scene_ill>';
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  res.end(`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
initializeWorker({
  dataDir: directory,
  providers: { model: { managed: true, baseUrl: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'test-key' } },
});
const { db, getCharacter, initSchema, setSetting, upsertCharacter } = await import('../src/engine/db.js');
initSchema();
setSetting('llm_model', 'mock-model');
const {
  buildCharacterLiteCard,
  buildGlobalRecentLineWorldDigest,
  generateProactiveLineMessages,
  patchCharacterState,
  updateWorldClock,
} = await import('../src/engine/memory_service.js');
const { buildCharacterSystemPrompt } = await import('../src/engine/ai_service.js');
const { createOfflineSession } = await import('../src/engine/offline_service.js');

test.after(async () => {
  server.closeAllConnections();
  server.close();
  db.close();
  await rm(directory, { recursive: true, force: true });
});

test('Legacy live fields do not become current again after an unrelated reply or a partial update', () => {
  const day0 = updateWorldClock({ set_iso: '2026-11-16 15:30', speed: 0 }).world_ms;
  const chars = ['legacy-dated', 'legacy-undated'];
  for (const id of chars) {
    upsertCharacter({
      id, name: id, age: 27, source: 'custom', line_unlocked: true,
      character_state: {
        current_location: '旧书店后门',
        current_outfit: '旧款蓝色围巾',
        recent_experience: '当时带书到旧书店',
        ...(id === 'legacy-dated' ? { state_world_ms: day0 } : {}),
      },
    });
  }
  const day2 = updateWorldClock({ add_minutes: 2 * 24 * 60 }).world_ms;
  for (const id of chars) {
    db.prepare(
      "INSERT INTO line_messages (id, character_id, channel, sender, content, is_read, created_at, world_time_ms) VALUES (?, ?, 'line', 'ai', '谢谢提醒，我收到了', 1, ?, ?)"
    ).run(id + '-reply', id, Date.now(), day2);
    const prompt = () => buildCharacterSystemPrompt(getCharacter(id), 'LINE', { channel: 'line' });
    assert.doesNotMatch(prompt(), /当前(?:穿着：旧款蓝色围巾|所在：旧书店后门)/, id + ': unrelated reply');
    const state = patchCharacterState(id, { activity: '给盆栽浇水' }, { worldTimeMs: day2 });
    assert.equal(state.state_field_ms.current_activity, day2);
    assert.equal(state.state_field_ms.current_outfit, id === 'legacy-dated' ? day0 : 0);
    const after = prompt();
    assert.match(after, /此刻状态：给盆栽浇水/);
    assert.doesNotMatch(after, /当前(?:穿着：旧款蓝色围巾|所在：旧书店后门)/, id + ': partial update');
    assert.match(after, /(?:过往经历记录|旧档经历记录).*当时带书到旧书店/);
    const card = buildCharacterLiteCard(getCharacter(id), { includeMemories: false });
    assert.doesNotMatch(card, /位于旧书店后门/);
    const digest = buildGlobalRecentLineWorldDigest();
    assert.match(digest.blocks.find(block => block.includes(id)), /谢谢提醒，我收到了/);
  }
});

test('Smart offline opening does not locate a character using an undated legacy snapshot', async () => {
  receivedRequests.length = 0;
  const id = 'legacy-offline';
  updateWorldClock({ set_iso: '2026-11-16 15:30', speed: 0 });
  upsertCharacter({
    id, name: '境町小遥', age: 27, source: 'custom', tokyo_ward: '文京区', line_unlocked: true,
    character_state: { current_location: '两天前的旧站台', recent_experience: '在旧站台还书' },
  });
  const day2 = updateWorldClock({ add_minutes: 2 * 24 * 60 }).world_ms;
  db.prepare(
    "INSERT INTO line_messages (id, character_id, channel, sender, content, is_read, created_at, world_time_ms) VALUES (?, ?, 'line', 'ai', '我们可以在车站广场见', 1, ?, ?)"
  ).run('legacy-offline-reply', id, Date.now(), day2);

  const result = await createOfflineSession({ characterIds: [id], openingPrompt: '我按照约定来到广场' });
  const selector = receivedRequests.find(request =>
    request.messages.some(message => message.role === 'system' && message.content.includes('东京都市时空调度器'))
  );
  assert.ok(selector, 'expected smart offline opening model call');
  const context = selector.messages.find(message => message.role === 'user').content;
  assert.doesNotMatch(context, /此刻所在：两天前的旧站台/);
  assert.match(context, /旧档·时间未记录.*在旧站台还书/);
  assert.match(context, /我们可以在车站广场见/);
  assert.equal(result.session.location, '文京区');
  assert.equal(result.last_error, '');
});

test('Proactive LINE uses the same field clocks as chat without reviving old or future facts', async () => {
  receivedRequests.length = 0;
  const id = 'proactive';
  const stamp = updateWorldClock({ set_iso: '2026-12-01 12:00', speed: 0 }).world_ms;
  upsertCharacter({ id, name: '小岛', age: 27, source: 'custom', line_unlocked: true });
  patchCharacterState(id, {
    location: '咖啡馆北窗',
    inner_thought: '要赶上末班车',
    recent_experience: '刚在湖边赏花',
  });
  updateWorldClock({ add_minutes: 2 * 24 * 60 });
  patchCharacterState(id, { activity: '给盆栽浇水' });
  const result = await generateProactiveLineMessages({ charId: id, triggerReason: 'manual_single' });
  assert.equal(result.sent.length, 1);
  const brief = receivedRequests[0].messages.find(m => m.role === 'user').content;
  assert.match(brief, /给盆栽浇水/);
  assert.doesNotMatch(brief, /咖啡馆北窗|要赶上末班车|刚在湖边赏花/);

  updateWorldClock({ set_world_ms: stamp });
  const prompt = buildCharacterSystemPrompt(getCharacter(id), 'LINE', { channel: 'line' });
  assert.match(prompt, /当前所在：咖啡馆北窗/);
  assert.doesNotMatch(prompt, /给盆栽浇水/);
});

test('Field clocks distinguish partial old saves, rejected updates and newly confirmed observations', () => {
  const t = Date.UTC(2026, 10, 15, 12);
  const old = {
    current_activity: '看书',
    current_outfit: '灰色外套',
    state_world_ms: t,
    state_field_ms: { current_activity: t },
  };
  const now = t + 4 * 3_600_000;
  assert.deepEqual(liveStateAt(old, now), { current_activity: '看书' });
  assert.deepEqual(liveStateAt(old, now + 1), {});
  assert.deepEqual(applyLiveStatePatch(old, { activity: ' ', current_outfit: null }, now), old);
  const current = applyLiveStatePatch(old, { activity: '看书', impression: '准时' }, now);
  assert.equal(old.state_field_ms.current_activity, t);
  assert.equal(current.state_field_ms.current_activity, now);
  assert.equal(current.state_field_ms.current_outfit, 0);
  const patch = { activity: '跑步', current_activity: '散步', location: '公园', impression: '迟到' };
  assert.deepEqual(reconcileSettlementPatch(patch, old, current), { location: '公园' });
  assert.equal(patch.current_activity, '散步');
});

test('Outing morning remains tomorrow 09:30 even when a home-screen morning shortcut would be today', async () => {
  updateWorldClock({ set_iso: '2028-02-29 08:20', speed: 0 });
  const { session } = await createOfflineSession({ location: '东京车站', timePreset: 'next_morning' });
  assert.equal(session.started_world_ms, Date.UTC(2028, 2, 1, 9, 30));
});
