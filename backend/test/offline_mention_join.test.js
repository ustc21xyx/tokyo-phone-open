import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initializeWorker } from '../src/engine/runtime.js';

test('@name in an outing turn loads that character\'s full profile into the context for good, without forcing her onto the scene', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'tokyo-mention-join-test-'));
  const requests = [];
  let join = '[]';
  const narrate = () =>
    '<draft>x</draft><scene_time>2026-10-20T18:20|星期二|暮|晴</scene_time><now_plot>涩谷的傍晚。</now_plot>' +
    `<action>[Opt1:😇] 往前走</action><scene_ill>{"location":"涩谷","join_char_ids":${join},"cast":[],"scene_tags":"pov, test"}</scene_ill>`;
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', chunk => { raw += chunk; });
    req.on('end', () => {
      requests.push(JSON.parse(raw));
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: narrate() }, finish_reason: 'stop' }] })}\n\n`);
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
  const { updateWorldClock, patchCharacterState, getCharacterState, getWorldClock } = await import('../src/engine/memory_service.js');
  const { sendOfflineTurn, resolveOfflineMentions, getOfflineSessionDetail, createOfflineSession } = await import('../src/engine/offline_service.js');
  t.after(async () => {
    server.closeAllConnections();
    server.close();
    db.close();
    await rm(directory, { recursive: true, force: true });
  });

  // ── name resolution ──
  const natsu = { id: 'c_natsu', name: '小夏', english_name: 'Natsu Kobayashi' };
  const alina = { id: 'c_alina', name: '阿丽娜·佐佐木', english_name: 'Alina Sasaki' };
  const misakiA = { id: 'c_misaki_a', name: '佐藤美咲', english_name: '' };
  const misakiB = { id: 'c_misaki_b', name: '田中美咲', english_name: '' };
  const pool = [natsu, alina, misakiA, misakiB];
  const ids = text => resolveOfflineMentions(text, pool).map(c => c.id);
  assert.deepEqual(ids('@小夏 过来一下'), ['c_natsu']);
  assert.deepEqual(ids('@小夏你好呀'), ['c_natsu'], 'no space needed after the name');
  assert.deepEqual(ids('＠小夏'), ['c_natsu'], 'full-width @');
  assert.deepEqual(ids('@阿丽娜·佐佐木 和 @阿丽娜 还有 @Alina'), ['c_alina'], 'longest match, de-duplicated');
  assert.deepEqual(ids('@佐佐木'), ['c_alina'], 'a name part is enough');
  assert.deepEqual(ids('@alina 在吗'), ['c_alina'], 'case-insensitive english name');
  assert.deepEqual(ids('@alinax'), [], 'english names stop at a word boundary');
  assert.deepEqual(ids('@美咲'), [], 'two people share it: never guess');
  assert.deepEqual(ids('@佐藤美咲'), ['c_misaki_a']);
  assert.deepEqual(ids('mail me a@小夏.com'), [], 'an @ glued to a word is not a mention');
  assert.deepEqual(ids('@小夏 @阿丽娜'), ['c_natsu', 'c_alina'], 'keeps the order they were written in');
  assert.deepEqual(ids('没有点名'), []);

  // ── end to end through sendOfflineTurn ──
  const base = Date.UTC(2026, 9, 20, 18, 0);
  updateWorldClock({ set_world_ms: base, speed: 0 });
  upsertCharacter({ id: 'c_natsu', name: '小夏', english_name: 'Natsu Kobayashi', source: 'custom', line_unlocked: 1, is_enabled: 1, public_persona: '只在外出里被召唤的独特人设标记' });
  db.prepare(`INSERT INTO offline_sessions (id, title, location, character_ids, status, started_world_ms, last_world_ms, scene_summary, created_at, updated_at)
    VALUES ('s', '散步', '涩谷', '[]', 'active', ?, ?, '', 1, 1)`).run(base, base);
  db.prepare(`INSERT INTO offline_turns (id, session_id, turn_index, role, content, scene_time_label, world_ms, actions_json, created_at)
    VALUES ('s_0', 's', 0, 'narrator', '开场', '', ?, '[]', 1)`).run(base);
  const promptOf = i => requests[i].messages.map(m => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n');
  const castOf = () => JSON.parse(db.prepare('SELECT character_ids FROM offline_sessions WHERE id = ?').get('s').character_ids);

  const count = (text, needle) => text.split(needle).length - 1;
  const loadedOf = () => getOfflineSessionDetail('s').session.characters.map(c => c.id);
  const sheet = '对外印象：只在外出里被召唤的独特人设标记';
  assert.deepEqual(loadedOf(), []);

  // An @ loads her: she is in the list at once (that is what the top bar shows), her full sheet is in the prompt once,
  // and the narrator is told it is only a profile lookup and must not drag her onto the scene.
  await sendOfflineTurn('s', '@小夏 过来一下', { async: false });
  assert.equal(requests.length, 1);
  assert.equal(count(promptOf(0), sheet), 1, 'full sheet is loaded exactly once');
  assert.doesNotMatch(promptOf(0), /小夏\[id=c_natsu\]/, 'not repeated as a Lite card');
  assert.match(promptOf(0), /【本轮 @ 点名】用户在本轮输入里 @ 了：小夏\(id="c_natsu"\)/);
  assert.match(promptOf(0), /因这次 @ 已载入/);
  assert.match(promptOf(0), /@ 只表示调阅档案，不代表对方此刻就在现场/);
  assert.match(promptOf(0), /不要因为被 @ 就强行让对方出现/);
  assert.match(promptOf(0), /不是台词原文/);
  assert.deepEqual(castOf(), ['c_natsu']);
  assert.deepEqual(loadedOf(), ['c_natsu']);

  // She stays loaded on the following turns without being @-ed again; the "just @-ed" note belongs to the named turn only.
  await sendOfflineTurn('s', '继续往前走', { async: false });
  assert.equal(count(promptOf(1), sheet), 1);
  assert.doesNotMatch(promptOf(1), /【本轮 @ 点名】/);
  assert.deepEqual(castOf(), ['c_natsu']);

  // @-ing someone already loaded loads nothing twice: no second sheet, no "just loaded" claim.
  await sendOfflineTurn('s', '@小夏 在吗', { async: false });
  assert.equal(count(promptOf(2), sheet), 1);
  assert.match(promptOf(2), /【本轮 @ 点名】/);
  assert.match(promptOf(2), /的档案早已载入：这句话指向对方/);
  assert.doesNotMatch(promptOf(2), /因这次 @ 已载入/);
  assert.deepEqual(castOf(), ['c_natsu']);

  // The narrator can still load someone nobody @-ed: it goes into the same list.
  upsertCharacter({ id: 'c_alina2', name: '阿丽娜', english_name: 'Alina Sasaki', source: 'custom', line_unlocked: 1, is_enabled: 1 });
  join = '["c_alina2"]';
  await sendOfflineTurn('s', '往前走', { async: false });
  assert.deepEqual(castOf(), ['c_natsu', 'c_alina2']);
  assert.deepEqual(loadedOf(), ['c_natsu', 'c_alina2']);

  // ── multi-character selection keeps off-scene characters in their own locations without present_char_ids, and anchors scene clock against reading/streaming drift ──
  upsertCharacter({
    id: 'c_mori',
    name: '森谷羽衣',
    english_name: 'Ui Moriya',
    tokyo_ward: '世田谷区',
    occupation: '咖啡师',
    source: 'custom',
    line_unlocked: 1,
    is_enabled: 1,
  });
  upsertCharacter({
    id: 'c_sumino',
    name: '白石澄乃',
    english_name: 'Sumino Shiraishi',
    tokyo_ward: '目黑区',
    occupation: '花艺师',
    source: 'custom',
    line_unlocked: 1,
    is_enabled: 1,
  });
  patchCharacterState('c_mori', {
    current_location: '涩谷站八公口',
    current_activity: '准备赴约',
  });
  patchCharacterState('c_sumino', {
    current_location: '代官山花艺工作室',
    current_activity: '修剪当季花枝',
  });

  let scriptedReplyIdx = 0;
  const scriptedReplies = [
    // 1) Smart start scheduler (non-streaming JSON)
    {
      stream: false,
      content: JSON.stringify({
        start_iso: '2026-10-20 18:30',
        location: '涩谷道玄坂咖啡馆',
        weather: '秋夜微风',
        reason: '先赴羽衣之约',
      }),
    },
    // 2) Opening Turn 0 narration: updates only c_mori via location_updates; c_sumino stays untouched at her studio
    {
      stream: true,
      content:
        '<draft>x</draft><scene_time>2026-10-20T18:30|星期二|夜|秋夜微风</scene_time>' +
        '<now_plot>你在涩谷道玄坂咖啡馆靠窗的位置见到了森谷羽衣。</now_plot>' +
        '<action>[Opt1:☕] 点单</action>' +
        '<scene_ill>{"location":"涩谷道玄坂咖啡馆","location_updates":{"c_mori":"涩谷道玄坂咖啡馆"},"cast":["森谷羽衣: sitting across table, smiling"],"scene_tags":"pov, cozy cafe"}</scene_ill>',
    },
    // 3) Turn 2: brief 1-sentence question stays on the exact same minute (+0m) even if world_clock drifted ahead during reading/streaming!
    {
      stream: true,
      simulateDriftMin: 4,
      content:
        '<draft>x</draft><scene_time>2026-10-20T18:30|星期二|夜|秋夜微风</scene_time>' +
        '<now_plot>你顺手把菜单推过去，问她今晚想喝手冲还是拿铁。</now_plot>' +
        '<action>[Opt1:🥛] 拿铁</action>' +
        '<scene_ill>{"location":"涩谷道玄坂咖啡馆","cast":["森谷羽衣: holding menu, smiling"],"scene_tags":"pov, cozy cafe"}</scene_ill>',
    },
    // 4) Turn 3: parallel POV cut earlier within the same session (18:15) preserves the exact target time instead of rejecting diffMin < 0 and adding +2m!
    {
      stream: true,
      content:
        '<draft>x</draft><scene_time>2026-10-20T18:15|星期二|夜|秋夜微风</scene_time>' +
        '<now_plot>切回一刻钟前的代官山花艺工作室，白石澄乃正低头修剪花枝。</now_plot>' +
        '<action>[Opt1:🌸] 继续</action>' +
        '<scene_ill>{"location":"代官山花艺工作室","cast":["白石澄乃: trimming flowers"],"scene_tags":"pov, flower shop"}</scene_ill>',
    },
  ];
  server.removeAllListeners('request');
  server.on('request', (req, res) => {
    let raw = '';
    req.on('data', chunk => {
      raw += chunk;
    });
    req.on('end', () => {
      const body = JSON.parse(raw);
      requests.push(body);
      const next = scriptedReplies[scriptedReplyIdx++] || { stream: true, content: narrate() };
      if (next.simulateDriftMin) {
        updateWorldClock({ add_minutes: next.simulateDriftMin });
      }
      if (!body.stream || !next.stream) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { content: next.content }, finish_reason: 'stop' }] }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: next.content }, finish_reason: 'stop' }] })}\n\n`);
      res.end('data: [DONE]\n\n');
    });
  });

  const beforeReqCount = requests.length;
  const started = await createOfflineSession({
    characterIds: ['c_mori', 'c_sumino'],
    openingPrompt: '我先去涩谷和羽衣喝杯咖啡，晚点再看要不要去花店找澄乃',
    async: false,
  });
  const smartPrompt = promptOf(beforeReqCount);
  const openingPromptSent = promptOf(beforeReqCount + 1);
  assert.match(smartPrompt, /用户补充开场情境（最高优先级）/);
  assert.match(smartPrompt, /未必开场全部在场/);
  assert.match(openingPromptSent, /不等于所有人开场或同一时刻都与你在同一地点碰面/);
  assert.doesNotMatch(openingPromptSent, /present_char_ids/);

  const moriAfterOpen = getCharacterState(getCharacter('c_mori'));
  const suminoAfterOpen = getCharacterState(getCharacter('c_sumino'));
  assert.equal(moriAfterOpen.current_location, '涩谷道玄坂咖啡馆');
  assert.equal(suminoAfterOpen.current_location, '代官山花艺工作室', 'off-scene selected character stays at her own studio');
  assert.equal(suminoAfterOpen.current_activity, '修剪当季花枝', 'off-scene selected character keeps her own activity');

  const sid2 = started.session.id;
  updateWorldClock({ add_minutes: 3 });
  await sendOfflineTurn(sid2, '问她想喝手冲还是拿铁', { async: false });
  const detailAfterSameMin = getOfflineSessionDetail(sid2);
  const narrTurn2 = detailAfterSameMin.turns.filter(x => x.role === 'narrator').slice(-1)[0];
  assert.match(narrTurn2.scene_time_label, /18:30$/, 'same-minute +0m <scene_time> is preserved despite reading & streaming clock drift');
  assert.equal(getWorldClock().time_str, '18:30');

  await sendOfflineTurn(sid2, '切镜头到 18:15 澄乃那边', { async: false });
  const detailAfterCut = getOfflineSessionDetail(sid2);
  const narrTurn3 = detailAfterCut.turns.filter(x => x.role === 'narrator').slice(-1)[0];
  assert.match(narrTurn3.scene_time_label, /18:15$/, 'intra-session parallel POV <scene_time> is preserved instead of rejected with +2m');
});
