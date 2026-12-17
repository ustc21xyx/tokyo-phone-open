import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initializeWorker } from '../src/engine/runtime.js';

test('offline encounters distinguish a loaded profile, a remote contact and a meeting', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'tokyo-identity-test-'));
  let content;
  const server = http.createServer((req, res) => {
    req.resume();
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const data = JSON.stringify({ choices: [{ delta: { content }, finish_reason: 'stop' }] });
    res.end('data: ' + data + '\n\ndata: [DONE]\n\n');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  initializeWorker({
    dataDir: directory,
    providers: { model: { managed: true, baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1', apiKey: 'test' } },
  });
  const { db, initSchema, setSetting, upsertCharacter, getCharacter } = await import('../src/engine/db.js');
  initSchema();
  setSetting('llm_model', 'test-model');
  const { sendOfflineTurn, settleOfflineSession, createOfflineSession, updateOfflineTurn } = await import('../src/engine/offline_service.js');
  const {
    updateWorldClock, patchCharacterState, getCharacterState, listCharacterMemories,
    buildCharacterMemoryPromptBlock, buildOmniscientWorldContext,
  } = await import('../src/engine/memory_service.js');
  t.after(async () => {
    await new Promise(resolve => setImmediate(resolve));
    db.close();
    server.closeAllConnections();
    server.close();
    await rm(directory, { recursive: true, force: true });
  });

  const base = Date.UTC(2026, 9, 20, 16, 10);
  const addMessage = (id, channel, time) => db.prepare(
    "INSERT INTO line_messages (id,character_id,channel,sender,content,is_read,created_at,world_time_ms) VALUES (?,?,?,'user',?,1,?,?)"
  ).run(id + channel, id, channel, channel === 'x' ? '你好' : '我到车站了', time, base);
  const linePrompt = id => buildCharacterMemoryPromptBlock(getCharacter(id), 'line');
  const linkedToX = id => getCharacter(id).linked_channels.includes('x');
  function seed(id, name) {
    updateWorldClock({ set_world_ms: base, speed: 0 });
    upsertCharacter({ id, name, line_unlocked: true, source: 'custom', is_enabled: true });
    patchCharacterState(id, { current_location: '大阪', current_activity: '在工作' });
    addMessage(id, 'x', 1);
    assert.equal(linkedToX(id), false);
  }
  const turn = (plot, extra = {}) => '<now_plot>' + plot + '</now_plot><action>继续</action><scene_ill>' +
    JSON.stringify({
      scene_tags: 'crosswalk', solo: true, cast: [],
      join_char_ids: [], shared_contacts: [], line_unlocked_ids: [], sent_line_messages: [], ...extra,
    }) + '</scene_ill>';
  const sessions = new Map();
  async function mention(id, name, extra) {
    seed(id, name);
    content = turn('你独自在东京站把蓝色雨伞交给前台保管。');
    const { session } = await createOfflineSession({ location: '东京站', startIso: '2026-10-20 16:10' });
    sessions.set(id, session.id);
    content = turn('你心里想起' + name + '，但她远在大阪，你独自走出车站。', { location_updates: { [id]: '大阪' }, ...extra });
    const result = await sendOfflineTurn(session.id, '想起远在大阪的 @' + name + ' ，我自己出站');
    assert.deepEqual(result.session.character_ids, [id]);
    assert.equal(linkedToX(id), false);
    return result;
  }
  function settle(id, entry) {
    content = JSON.stringify({
      overnight_sleep: false, settle_iso: '2026-10-20 16:35', weather: '', scene_summary: '出站',
      characters: [{ character_id: id, mood: '平静', shared_platforms: [], state_patch: {}, ...entry }],
    });
    return settleOfflineSession(sessions.get(id), { timeMode: 'keep' });
  }

  const absent = { met_user_in_person: false, memories: [] };
  const retry = /没有可保存的角色记忆/;
  await t.test('a profile-only lookup can end without fabricating memories or merging identities', async () => {
    await mention('lookup', '小雨');
    assert.doesNotMatch(linePrompt('lookup'), /蓝色雨伞|你心里想起小雨/);
    assert.doesNotMatch(buildOmniscientWorldContext([], { mode: 'line' }), /你心里想起小雨|与「小雨」在/);
    const result = await settle('lookup', absent);
    assert.deepEqual(result.settled, []);
    assert.deepEqual(listCharacterMemories('lookup'), []);
    assert.equal(linkedToX('lookup'), false);
  });

  await t.test('an incomplete result cannot claim an empty settlement, but can be retried', async () => {
    await mention('retry', '小晴');
    await assert.rejects(settle('retry', { met_user_in_person: false }), /缺少角色的记忆列表/);
    assert.doesNotMatch(linePrompt('retry'), /刚刚散场|蓝色雨伞/);
    await assert.rejects(settle('retry', { memories: [] }), retry);
    await assert.rejects(settle('retry', { ...absent, shared_platforms: ['line'] }), retry);
    await assert.rejects(settle('retry', { ...absent, state_patch: { new_promise: { content: '周末见面' } } }), retry);
    assert.deepEqual((await settle('retry', absent)).settled, []);
  });

  await t.test('a shot without affirmative solo evidence or with a visible character is not proof of solitude', async () => {
    await mention('legacy', '小云', { solo: undefined });
    assert.match(linePrompt('legacy'), /你心里想起小云/, 'a missing flag keeps legacy context');
    await assert.rejects(settle('legacy', absent), retry);
    await mention('portrait', '小雾', { cast: ['self'] });
    await assert.rejects(settle('portrait', absent), retry);
  });

  await t.test('selecting a character before an outing is not by itself a profile-only lookup', async () => {
    seed('selected', '小雪');
    content = turn('你在车站独自等车。');
    const { session } = await createOfflineSession({
      characterIds: ['selected'], location: '东京站', startIso: '2026-10-20 16:10',
    });
    sessions.set('selected', session.id);
    await assert.rejects(settle('selected', absent), retry);
  });

  await t.test('manual edits invalidate an earlier claim of no interaction', async () => {
    const edited = await mention('edited', '小霞');
    updateOfflineTurn(edited.turns.at(-1).id, { content: '你接到了小霞打来的电话。' });
    await assert.rejects(settle('edited', absent), retry);
  });

  await t.test('a real LINE interaction creates memory without revealing X or moving the recipient home', async () => {
    await mention('remote', '小夏');
    addMessage('remote', 'line', Date.now());
    assert.doesNotMatch(linePrompt('remote'), /蓝色雨伞/);
    await assert.rejects(settle('remote', absent), retry);
    const summary = '我在大阪收到了他从东京站发来的报平安消息。';
    await settle('remote', { met_user_in_person: false, memories: [{ summary }] });
    assert.deepEqual(listCharacterMemories('remote').map(m => m.summary), [summary]);
    assert.match(linePrompt('remote'), /报平安消息/);
    assert.equal(getCharacterState('remote').current_location, '大阪');
    assert.equal(linkedToX('remote'), false);
  });

  await t.test('a previously mentioned person can later join in person', async () => {
    await mention('arrival', '小春');
    content = turn('几小时后，小春从新干线下来，与你挥手问好。', { join_char_ids: ['arrival'] });
    await sendOfflineTurn(sessions.get('arrival'), '等她到站');
    assert.match(linePrompt('arrival'), /小春从新干线下来/);
    await assert.rejects(settle('arrival', absent), retry);
    assert.equal(linkedToX('arrival'), true);
    await settle('arrival', { met_user_in_person: false, memories: [{ summary: '我到了东京。' }] });
    assert.equal(linkedToX('arrival'), true, 'a later negative flag must not unlink an existing identity');
  });

  await t.test('a confirmed encounter at settlement still links the existing conversations', async () => {
    await mention('meeting', '小秋');
    await settle('meeting', { met_user_in_person: true, memories: [{ summary: '我在东京站见到了他。' }] });
    assert.equal(linkedToX('meeting'), true);
  });

  await t.test('an absent character in a quick outing gets no invented face-to-face memory', async () => {
    seed('quick', '小冬');
    content = JSON.stringify({
      start_iso: '2026-10-20 16:10', duration_minutes: 30, settle_iso: '2026-10-20 17:00',
      story: '你独自散步，没有遇到小冬。', scene_summary: '独自散步',
      characters: [{ character_id: 'quick', met_user_in_person: false, memory_summary: '' }],
    });
    await createOfflineSession({ characterIds: ['quick'], location: '东京站', quickMode: true });
    assert.deepEqual(listCharacterMemories('quick'), []);
    assert.equal(linkedToX('quick'), false);
  });
});
