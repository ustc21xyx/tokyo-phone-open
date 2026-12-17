import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tokyo-multi-channel-test-'));
process.chdir(tmpDir);

const { initializeWorker } = await import('../src/engine/runtime.js');
initializeWorker({ dataDir: tmpDir });
const { db, estimateNaturalXFollowers, getCharacter, initSchema, setSetting, upsertCharacter } = await import('../src/engine/db.js');
initSchema();
setSetting('pure_initial_seeded', true);

const {
  buildCharacterMemoryPromptBlock,
  buildGlobalRecentLineWorldDigest,
  buildOmniscientWorldContext,
  computeProactiveLineShareWeights,
  generateProactiveLineMessages,
  getCharacterState,
  grantPlatformContact,
  inferPromiseTargetLabel,
  sampleWeightedProactiveSenders,
  isChannelIdentityLinked,
  linkCharacterChannelsOnFaceToFace,
  listCharacterMemories,
  normalizeChatChannel,
  parseChatChannel,
  patchCharacterState,
  recordCharacterMemory,
  touchWorldClockHeartbeat,
  updateWorldClock,
} = await import('../src/engine/memory_service.js');
const { buildCharacterSystemPrompt } = await import('../src/engine/ai_service.js');
const { sweepExpiredPureBeacons } = await import('../src/engine/pure_service.js');
const {
  awaitPendingSessionLineReplies,
  dispatchOfflineSentLineMessages,
  formatOfflineSentLineBubbles,
  selectMultiDayEnsembleCast,
} = await import('../src/engine/offline_service.js');

test('unknown shared platforms do not turn into private LINE contacts or memories', t => {
  const id = 'unshared';
  t.after(() => db.prepare('DELETE FROM characters WHERE id = ?').run(id));
  upsertCharacter({ id, name: '小麦', source: 'custom', line_unlocked: false });
  for (const platform of ['Instagram', 'none', '', null, ['line']]) {
    assert.equal(grantPlatformContact(id, platform, { fromChannel: 'offline' }), null);
  }
  assert.equal(grantPlatformContact(id, 'line', { fromChannel: 'unknown' }), null);
  assert.equal(getCharacter(id).line_unlocked, false);
  assert.deepEqual(getCharacter(id).linked_channels, []);
  assert.deepEqual(listCharacterMemories(id), []);
  assert.equal(normalizeChatChannel(''), 'line', 'legacy chat default is unchanged');
  assert.equal(parseChatChannel(' OF '), 'onlyfans');
  assert.equal(parseChatChannel('Tinder'), 'dating');
  assert.equal(grantPlatformContact(id, ' LINE ', { fromChannel: 'offline' }).newlyUnlocked, true);
  assert.equal(listCharacterMemories(id).length, 1);
});

test('Multi-app DM channel isolation, N-to-N contact sharing, and Pure ephemeral burn', () => {
  const startMs = Date.UTC(2026, 10, 5, 22, 0, 0);
  updateWorldClock({ set_world_ms: startMs, speed: 0 });

  upsertCharacter({
    id: 'char_test_alina',
    name: '阿丽娜·佐佐木',
    english_name: 'Alina Sasaki',
    age: 23,
    source: 'custom',
    line_unlocked: false,
    apps_enabled: { line: true, pure: true, x: true, onlyfans: true },
    pro_profile: { relationship: '曾在线下偶遇过的神秘熟人' },
  });
  patchCharacterState('char_test_alina', {
    user_impression: '他说话很温柔，让我很有安全感',
    active_promises: [{ content: '周末一起去代官山喝咖啡', world_time: '11月5日 20:00', status: '待兑现' }],
  });
  recordCharacterMemory({
    characterId: 'char_test_alina',
    source: 'offline',
    kind: 'offline',
    summary: '在惠比寿的小酒馆和他共度了微醺的夜晚',
    importance: 5,
  });

  db.prepare(
    `INSERT INTO pure_beacons (id, character_id, alias, craving_text, venue_pref, matched, expires_label, expires_world_ms, burned, created_at)
     VALUES ('pure_alina_1', 'char_test_alina', '白夜猫咪', '想找个干净温柔的人今夜微醺', '涩谷酒店', 1, '01:00 后焚毁', ?, 0, ?)`
  ).run(startMs + 60 * 60 * 1000, Date.now());

  db.prepare(
    `INSERT INTO line_messages (id, character_id, channel, sender, content, is_read, created_at, world_time_ms)
     VALUES ('m_pure_1', 'char_test_alina', 'pure', 'ai', '今晚有空吗？', 0, ?, ?)`
  ).run(Date.now(), startMs);
  db.prepare(
    `INSERT INTO line_messages (id, character_id, channel, sender, content, is_read, created_at, world_time_ms)
     VALUES ('m_line_1', 'char_test_alina', 'line', 'ai', '早安呀', 0, ?, ?)`
  ).run(Date.now() + 1, startMs);

  // 1) Before linking: Pure channel is isolated from private LINE / offline memories & relationship!
  const beforeChar = getCharacter('char_test_alina');
  assert.equal(beforeChar.line_unlocked, false);
  assert.equal(isChannelIdentityLinked(beforeChar, 'pure'), false);

  const pureMemPromptBefore = buildCharacterMemoryPromptBlock(beforeChar, 'pure');
  assert.ok(!pureMemPromptBefore.includes('惠比寿的小酒馆'));
  assert.ok(!pureMemPromptBefore.includes('代官山喝咖啡'));
  assert.ok(!pureMemPromptBefore.includes('他说话很温柔'));

  const pureSysPromptBefore = buildCharacterSystemPrompt(beforeChar, 'Pure 匿名闪约私信', { channel: 'pure' });
  assert.ok(pureSysPromptBefore.includes('白夜猫咪'));
  assert.ok(!pureSysPromptBefore.includes('曾在线下偶遇过的神秘熟人'));

  // 2) She decides to share her private LINE inside Pure -> unlocks LINE and links 'pure' <-> 'line'!
  const shared = grantPlatformContact('char_test_alina', 'line', {
    fromChannel: 'pure',
    note: '聊得挺投缘的，加我私人 LINE 吧',
    worldTimeMs: startMs,
  });
  assert.equal(shared.character.line_unlocked, true);
  assert.equal(isChannelIdentityLinked(shared.character, 'pure'), true);

  const pureMemPromptAfter = buildCharacterMemoryPromptBlock(shared.character, 'pure');
  assert.ok(pureMemPromptAfter.includes('惠比寿的小酒馆'));
  assert.ok(pureMemPromptAfter.includes('代官山喝咖啡'));

  // 3) She can also share any other platform from any channel (e.g. X secret alt from Offline)
  const altShared = grantPlatformContact('char_test_alina', 'x_alt', { fromChannel: 'offline', worldTimeMs: startMs });
  assert.equal(altShared.character.alt_unlocked, true);
  assert.ok(altShared.character.x_alt_handle.startsWith('@'));

  // 4) When Pure beacon burns (+70 min), ephemeral 'pure' messages burn while 'line' messages survive!
  updateWorldClock({ add_minutes: 70 });
  sweepExpiredPureBeacons();
  const remPureMsgs = db.prepare("SELECT COUNT(*) as c FROM line_messages WHERE character_id = 'char_test_alina' AND channel = 'pure'").get().c;
  const remLineMsgs = db.prepare("SELECT COUNT(*) as c FROM line_messages WHERE character_id = 'char_test_alina' AND channel = 'line'").get().c;
  assert.equal(remPureMsgs, 0);
  assert.equal(remLineMsgs, 1);

  // 5) Face-to-face meeting links any active DM channels automatically
  db.prepare(
    `INSERT INTO line_messages (id, character_id, channel, sender, content, is_read, created_at, world_time_ms)
     VALUES ('m_of_1', 'char_test_alina', 'onlyfans', 'user', '嗨', 1, ?, ?)`
  ).run(Date.now() + 2, startMs);
  const afterMeet = linkCharacterChannelsOnFaceToFace('char_test_alina');
  assert.equal(isChannelIdentityLinked(afterMeet, 'onlyfans'), true);
});

test('Core memories have zero cap while routine social_post memories cap at 6 newest', () => {
  upsertCharacter({
    id: 'char_mem_cap',
    name: '椎名真昼',
    age: 21,
    source: 'custom',
    line_unlocked: true,
  });
  const baseMs = Date.UTC(2026, 10, 6, 12, 0, 0);

  // Insert 35 core memories (offline + compressed + manual)
  for (let i = 1; i <= 35; i++) {
    recordCharacterMemory({
      characterId: 'char_mem_cap',
      source: i % 2 === 0 ? 'offline' : 'compressed',
      kind: i % 2 === 0 ? 'offline' : 'compressed_chat',
      summary: `核心互动记忆 #${i}`,
      importance: 4,
      worldTimeMs: baseMs + i * 60_000,
    });
  }

  // Insert 15 routine social_post memories (PornHub / OnlyFans / X)
  for (let j = 1; j <= 15; j++) {
    recordCharacterMemory({
      characterId: 'char_mem_cap',
      source: j % 3 === 0 ? 'phub' : j % 2 === 0 ? 'onlyfans' : 'x',
      kind: 'social_post',
      summary: `日常发帖记录 #${j}`,
      importance: 2,
      worldTimeMs: baseMs + 100_000 + j * 60_000,
    });
  }

  const allMems = listCharacterMemories('char_mem_cap');
  const coreMems = allMems.filter(m => m.kind !== 'social_post');
  const socialMems = allMems.filter(m => m.kind === 'social_post');

  // All 35 core memories preserved intact (> old 22 prompt limit), while social_post is capped at newest 6!
  assert.equal(coreMems.length, 35);
  assert.equal(socialMems.length, 6);
  assert.ok(socialMems.some(m => m.summary === '日常发帖记录 #15'));
  assert.ok(!socialMems.some(m => m.summary === '日常发帖记录 #1'));

  const promptBlock = buildCharacterMemoryPromptBlock(getCharacter('char_mem_cap'), 'line');
  assert.ok(promptBlock.includes('核心互动记忆 #1'));
  assert.ok(promptBlock.includes('核心互动记忆 #35'));
});

test('X follower counts scale naturally by persona without hardcoded 1200 fallback', () => {
  const nurse = upsertCharacter({
    id: 'char_fol_nurse',
    name: '森川由乃',
    occupation: '东京都立医院内科护士',
    apps_enabled: { line: true, x: true },
  });
  assert.notEqual(nurse.x_followers, 1200);
  assert.ok(nurse.x_followers >= 29 && nurse.x_followers <= 500);

  const idol = upsertCharacter({
    id: 'char_fol_idol',
    name: '星野琉璃',
    occupation: '东京地下偶像兼写真模特',
    apps_enabled: { line: true, x: true },
  });
  assert.notEqual(idol.x_followers, 1200);
  assert.ok(idol.x_followers >= 6400);

  const freshJoined = estimateNaturalXFollowers({ id: 'char_fol_new', name: '白石澪', occupation: '大学生' }, { newlyRegistered: true });
  assert.ok(freshJoined >= 2 && freshJoined <= 20);
});

test('Multi-day ensemble cast automatically includes familiar side-cast while skipping untouched strangers', () => {
  upsertCharacter({
    id: 'char_md_primary',
    name: '神崎凛音',
    source: 'custom',
    line_unlocked: true,
  });
  upsertCharacter({
    id: 'char_md_friend',
    name: '月城纱雾',
    source: 'custom',
    line_unlocked: true,
  });
  upsertCharacter({
    id: 'char_md_stranger',
    name: '路人甲美',
    source: 'pure',
    line_unlocked: false,
    dating_matched: false,
    is_locked: false,
  });

  const sel = selectMultiDayEnsembleCast({
    explicitIds: ['char_md_primary'],
    trimmedOpening: '这三天带神崎凛音去箱根泡温泉放松',
  });

  assert.equal(sel.explicitPrimarySelected, true);
  assert.deepEqual(sel.primaryChars.map(c => c.id), ['char_md_primary']);
  assert.ok(sel.sideCastChars.length >= 2, 'Expected familiar characters to be woven into sideCastChars');
  assert.ok(sel.sideCastChars.some(c => c.id === 'char_md_friend' || c.id === 'char_mem_cap'));
  assert.ok(!sel.allCast.some(c => c.id === 'char_md_stranger'), 'Untouched feed stranger should not be pulled into sideCastChars');
  assert.equal(sel.allCast[0].id, 'char_md_primary');
});

test('Proactive LINE engine respects proactive_line_enabled setting and unread anti-spam guardrail', async () => {
  setSetting('proactive_line_enabled', false);
  const disabledRes = await generateProactiveLineMessages({
    triggerReason: 'multiday_settle',
    maxSenders: 2,
  });
  assert.equal(disabledRes.skipped, true);
  assert.equal(disabledRes.reason, 'disabled');

  setSetting('proactive_line_enabled', true);
  // Mark all unlocked contacts with an existing unread AI message -> auto trigger should cleanly skip with no_eligible_contacts
  const unlockedIds = db.prepare('SELECT id FROM characters WHERE line_unlocked = 1').all().map(r => r.id);
  let ts = Date.now() + 5000;
  for (const cid of unlockedIds) {
    db.prepare(
      `INSERT INTO line_messages (id, character_id, channel, sender, content, is_read, created_at, world_time_ms)
       VALUES (?, ?, 'line', 'ai', '测试未读消息', 0, ?, ?)`
    ).run(`unread_guard_${cid}`, cid, ts++, Date.UTC(2026, 10, 17, 16, 0, 0));
  }
  const guardedRes = await generateProactiveLineMessages({
    triggerReason: 'world_evolve',
    maxSenders: 2,
  });
  assert.equal(guardedRes.skipped, true);
  assert.equal(guardedRes.reason, 'no_eligible_contacts');

  // Mark messages read and verify recent LINE message share weighting
  db.prepare("UPDATE line_messages SET is_read = 1 WHERE COALESCE(channel, 'line') = 'line'").run();
  const baseChatMs = Date.UTC(2026, 10, 17, 10, 0, 0);
  for (let i = 0; i < 40; i++) {
    db.prepare(
      `INSERT INTO line_messages (id, character_id, channel, sender, content, is_read, created_at, world_time_ms)
       VALUES (?, 'char_md_primary', 'line', ?, ?, 1, ?, ?)`
    ).run(`share_p_${i}`, i % 2 === 0 ? 'user' : 'ai', `频繁聊天 ${i}`, ts++, baseChatMs + i * 60_000);
  }
  for (let j = 0; j < 8; j++) {
    db.prepare(
      `INSERT INTO line_messages (id, character_id, channel, sender, content, is_read, created_at, world_time_ms)
       VALUES (?, 'char_md_friend', 'line', ?, ?, 1, ?, ?)`
    ).run(`share_f_${j}`, j % 2 === 0 ? 'user' : 'ai', `偶尔聊天 ${j}`, ts++, baseChatMs + j * 60_000);
  }

  const checkWorldMs = Date.UTC(2026, 10, 17, 15, 0, 0);
  const wOut = computeProactiveLineShareWeights({
    effectiveWorldMs: checkWorldMs,
    minSilenceMinutes: 30,
    windowSize: 100,
  });
  const pItem = wOut.items.find(x => x.char.id === 'char_md_primary');
  const fItem = wOut.items.find(x => x.char.id === 'char_md_friend');
  assert.ok(pItem && fItem);
  assert.ok(pItem.share > fItem.share * 3, `Expected frequent chat partner share (${pItem.share}) >> occasional (${fItem.share})`);
  const sampledTop = sampleWeightedProactiveSenders(wOut.items, 1, () => 0.05);
  assert.equal(sampledTop[0].char.id, 'char_md_primary');
});

test('Offline context pulls all LINE messages during the outing time span regardless of is_read status', () => {
  const outingStartMs = Date.UTC(2026, 10, 17, 19, 50, 0);
  const nowWorldMs = Date.UTC(2026, 10, 17, 22, 32, 0);
  updateWorldClock({ set_world_ms: nowWorldMs, speed: 0 });
  let ts = Date.now() + 20_000;

  // In-scene sister sent a boarding message + photo caption right before outing
  const boardingMs = Date.UTC(2026, 10, 17, 19, 45, 0);
  db.prepare(
    `INSERT INTO line_messages (id, character_id, channel, sender, content, image_caption, is_read, created_at, world_time_ms)
     VALUES (?, 'char_md_primary', 'line', 'ai', '今晚落地羽田你可得准时一个人来接我哦', '', 1, ?, ?)`
  ).run('sister_msg_1', ts++, boardingMs);
  db.prepare(
    `INSERT INTO line_messages (id, character_id, channel, sender, content, image_caption, is_read, created_at, world_time_ms)
     VALUES (?, 'char_md_primary', 'line', 'ai', '', '马上登机啦，东京见哥哥✈️', 1, ?, ?)`
  ).run('sister_photo_1', ts++, boardingMs);

  // Off-scene partner sent a LINE message + photo DURING the outing AND user already read & replied (is_read = 1!)
  const partnerMsgMs = Date.UTC(2026, 10, 17, 22, 10, 0);
  db.prepare(
    `INSERT INTO line_messages (id, character_id, channel, sender, content, image_caption, is_read, created_at, world_time_ms)
     VALUES (?, 'char_md_friend', 'line', 'ai', '阿远回港区到家了吗～桌上还剩半块栗子铜锣烧呢', '', 1, ?, ?)`
  ).run('sana_read_1', ts++, partnerMsgMs);
  db.prepare(
    `INSERT INTO line_messages (id, character_id, channel, sender, content, image_caption, is_read, created_at, world_time_ms)
     VALUES (?, 'char_md_friend', 'line', 'ai', '', '摆在暖灯下的诗集打样函套和热茶余温～', 1, ?, ?)`
  ).run('sana_read_photo', ts++, partnerMsgMs);
  db.prepare(
    `INSERT INTO line_messages (id, character_id, channel, sender, content, image_caption, is_read, created_at, world_time_ms)
     VALUES (?, 'char_md_friend', 'line', 'user', '刚回港区冲完澡准备睡啦', '', 1, ?, ?)`
  ).run('sana_user_reply', ts++, partnerMsgMs + 5 * 60_000);

  const inSceneChar = getCharacter('char_md_primary');
  const inSceneBlock = buildCharacterMemoryPromptBlock(inSceneChar, 'offline');
  assert.match(inSceneBlock, /11月17日 周二 19:45/);
  assert.match(inSceneBlock, /今晚落地羽田你可得准时一个人来接我哦/);
  assert.match(inSceneBlock, /马上登机啦，东京见哥哥✈️/);

  const omniBlock = buildOmniscientWorldContext(['char_md_primary'], {
    mode: 'offline',
    currentLocation: '新宿区·神乐坂',
    sessionStartWorldMs: outingStartMs,
  });
  assert.match(omniBlock, /本场外出期间（11月17日 周二 19:50 ~ 11月17日 周二 22:32）手机收发的场外私信实况/);
  assert.match(omniBlock, /阿远回港区到家了吗～桌上还剩半块栗子铜锣烧呢/);
  assert.match(omniBlock, /摆在暖灯下的诗集打样函套和热茶余温～/);
  assert.match(omniBlock, /用户：「刚回港区冲完澡准备睡啦」/);
});

test('dispatchOfflineSentLineMessages sends parenthesized photo desc + text, triggers natural LINE reply, and bridges into next offline turn', async () => {
  const outingStartMs = Date.UTC(2026, 10, 17, 19, 50, 0);
  const turnWorldMs = Date.UTC(2026, 10, 17, 23, 6, 0);
  updateWorldClock({ set_world_ms: turnWorldMs, speed: 0 });

  // Format check: strips outer parens/prefix cleanly without double-wrapping
  const formatted = formatOfflineSentLineBubbles({
    text: '刚帮妹妹把三个大箱子搬上楼，今晚太晚直接回港区睡啦',
    photo_desc: '（照片：玄关地板上排开的三个二十八寸大行李箱和转换插头）',
  });
  assert.deepEqual(formatted.bubbles, [
    '（照片：玄关地板上排开的三个二十八寸大行李箱和转换插头）',
    '刚帮妹妹把三个大箱子搬上楼，今晚太晚直接回港区睡啦',
  ]);
  assert.equal(formatted.hasPhotoDesc, true);

  // Empty userInputText -> must NOT dispatch anything
  const skipped = dispatchOfflineSentLineMessages({
    sessionId: 'off_test_bridge',
    narratorTurnId: 'turn_empty',
    sentList: [{ char_id: 'char_md_friend', text: '不应该发出去' }],
    userInputText: '',
    excludeCharIds: ['char_md_primary'],
    worldMs: turnWorldMs,
  });
  assert.equal(skipped.length, 0);

  let capturedText = '';
  let capturedHasPhoto = false;
  const mockReplyFn = async (_char, _history, userText, _imgs, opts) => {
    capturedText = userText;
    capturedHasPhoto = Boolean(opts?.hasTextPhotoDesc);
    await new Promise(r => setTimeout(r, 40));
    return {
      messages: ['三个大箱子搬上楼肯定累坏了吧～', '那阿远今晚早点休息哦，改天请妹妹来家里吃饭✨'],
      mood: '温柔体贴',
      state_delta: null,
      photo: null,
    };
  };

  const tasks = dispatchOfflineSentLineMessages({
    sessionId: 'off_test_bridge',
    narratorTurnId: 'turn_send_22',
    sentList: [
      {
        char_id: 'char_md_friend',
        text: '刚帮妹妹把三个大箱子搬上楼，今晚太晚直接回港区睡啦',
        photo_desc: '玄关地板上排开的三个二十八寸大行李箱和转换插头',
      },
    ],
    userInputText: '拍一张门口的箱子发给嫂子，跟她说搬完箱子太晚直接回港区睡啦',
    excludeCharIds: ['char_md_primary'],
    worldMs: turnWorldMs,
    replyFn: mockReplyFn,
  });
  assert.equal(tasks.length, 1);

  // Next offline turn waits cleanly for pending natural LINE reply and sees the whole exchange!
  await awaitPendingSessionLineReplies('off_test_bridge', 5000);
  assert.equal(capturedHasPhoto, true);
  assert.match(capturedText, /（照片：玄关地板上排开的三个二十八寸大行李箱和转换插头）/);

  const nextTurnOmni = buildOmniscientWorldContext(['char_md_primary'], {
    mode: 'offline',
    currentLocation: '新宿区·神乐坂',
    sessionStartWorldMs: outingStartMs,
  });
  assert.match(nextTurnOmni, /（照片：玄关地板上排开的三个二十八寸大行李箱和转换插头）/);
  assert.match(nextTurnOmni, /刚帮妹妹把三个大箱子搬上楼，今晚太晚直接回港区睡啦/);
  assert.match(nextTurnOmni, /三个大箱子搬上楼肯定累坏了吧～/);
  assert.match(nextTurnOmni, /改天请妹妹来家里吃饭✨/);
});

test('World clock flows during foreground heartbeats and freezes across background/idle gaps', () => {
  const baseReal = Date.now();
  const baseWorld = Date.UTC(2026, 10, 17, 22, 50, 0);
  setSetting('world_clock', {
    anchor_real_ms: baseReal,
    anchor_world_ms: baseWorld,
    speed: 60, // 1 real sec = 1 world min
    weather: '晴',
  });

  // 8s foreground poll -> +8 world minutes (22:58)
  const after8s = touchWorldClockHeartbeat({ inForeground: true, nowMs: baseReal + 8_000 });
  assert.equal(after8s.world_ms, baseWorld + 8 * 60_000);

  // Explicit background request 5s later -> frozen at 22:58
  const afterBg = touchWorldClockHeartbeat({ inForeground: false, nowMs: baseReal + 13_000 });
  assert.equal(afterBg.world_ms, baseWorld + 8 * 60_000);

  // App suspended in background for 1 full hour (3,600,000 ms) -> resumes frozen at 22:58 (ZERO 60-hour jump!)
  const afterResume = touchWorldClockHeartbeat({ inForeground: true, nowMs: baseReal + 13_000 + 3_600_000 });
  assert.equal(afterResume.world_ms, baseWorld + 8 * 60_000);

  // Next 6s in foreground after resuming -> flows smoothly again (+6 world minutes -> 23:04)
  const afterNextFg = touchWorldClockHeartbeat({ inForeground: true, nowMs: baseReal + 19_000 + 3_600_000 });
  assert.equal(afterNextFg.world_ms, baseWorld + 14 * 60_000);
});

test('Active promises store target appointment times, fuzzy-match fulfilled promises, and auto-retire past one-off dates', () => {
  // Anchor clock to 2026-10-25 Sun 17:45
  updateWorldClock({ set_iso: '2026-10-25 17:45' });
  upsertCharacter({
    id: 'char_promise_test',
    name: '白石测试',
    age: 24,
    source: 'custom',
    line_unlocked: true,
  });

  // 1) Plain-string promise resolves relative target date/time instead of stamping creation timestamp 10月25日 17:45
  const st1 = patchCharacterState('char_promise_test', {
    new_promise: '周一下午三点书店盘点结束后搭电车回涩谷公寓找他；此后每周二、四下班都过去陪他',
  });
  assert.equal(st1.active_promises.length, 1);
  assert.equal(st1.active_promises[0].world_time, '10月26日 周一 15:00 起');

  // 2) Open-ended promise without a date leaves world_time blank even if model echoed current clock
  const st2 = patchCharacterState('char_promise_test', {
    new_promise: {
      content: '等以后累了收手时一起去区役所登记',
      world_time: '10月25日 周日 17:45',
    },
  });
  assert.equal(st2.active_promises.length, 2);
  assert.equal(st2.active_promises[1].world_time, '');

  // 3) Add a single-occurrence weekend gathering promise for Oct 25 evening
  const st3 = patchCharacterState('char_promise_test', {
    new_promise: {
      content: '周日晚上带好酒和早川诗织去涩谷公寓聚会，把诗织送进影棚陪他',
      world_time: '10月25日 周日 20:00',
    },
  });
  assert.equal(st3.active_promises.length, 3);

  // 4) Paraphrased fulfilled_promises removes the matching promise cleanly
  const st4 = patchCharacterState('char_promise_test', {
    fulfilled_promises: ['带早川诗织来涩谷公寓聚会'],
  });
  assert.equal(st4.active_promises.length, 2);
  assert.ok(!st4.active_promises.some(p => p.content.includes('好酒')));

  // 5) Add another one-off appointment on 10月26日 19:00; advancing clock to 10月28日 auto-retires it while keeping recurring & open-ended ones
  patchCharacterState('char_promise_test', {
    new_promise: { content: '去银座一起挑外套', world_time: '10月26日 周一 19:00' },
  });
  assert.equal(getCharacterState('char_promise_test').active_promises.length, 3);

  updateWorldClock({ set_iso: '2026-10-28 12:00' });
  const afterJump = getCharacterState('char_promise_test');
  assert.equal(afterJump.active_promises.length, 2);
  assert.ok(!afterJump.active_promises.some(p => p.content.includes('挑外套')));
  assert.ok(afterJump.active_promises.some(p => p.content.includes('书店盘点')));
  assert.ok(afterJump.active_promises.some(p => p.content.includes('登记')));
});

test('Cross-character LINE world digest groups up to 80 recent messages by contact while excluding self and unlinked channels', () => {
  updateWorldClock({ set_iso: '2026-10-28 18:30' });
  const baseWorld = Date.UTC(2026, 9, 28, 18, 20, 0);
  const nowTs = Date.now() + 50_000;

  upsertCharacter({ id: 'char_aoi_test', name: '水无月葵', age: 25, source: 'custom', line_unlocked: true });
  upsertCharacter({ id: 'char_shiori_test', name: '早川诗织', age: 26, source: 'custom', line_unlocked: true });
  upsertCharacter({ id: 'char_rin_test', name: '白石凛音', age: 22, source: 'custom', line_unlocked: true });
  upsertCharacter({ id: 'char_anon_pure', name: '未互通路人', age: 23, source: 'custom', line_unlocked: false, apps_enabled: { pure: true } });

  // Interleaved messages across Rin and Shiori, plus many newer messages on Aoi herself (which must NOT eat into the 80-message quota!)
  db.prepare(
    `INSERT INTO line_messages (id, character_id, channel, sender, content, is_read, created_at, world_time_ms)
     VALUES ('cw_1', 'char_rin_test', 'line', 'ai', '那天忘在书房的白色手帕麻烦帮我收起来', 1, ?, ?)`
  ).run(nowTs + 1, baseWorld);
  db.prepare(
    `INSERT INTO line_messages (id, character_id, channel, sender, content, is_read, created_at, world_time_ms)
     VALUES ('cw_2', 'char_shiori_test', 'line', 'user', '我刚到涩谷公寓楼下，葵正在厨房煮面', 1, ?, ?)`
  ).run(nowTs + 2, baseWorld + 60_000);
  db.prepare(
    `INSERT INTO line_messages (id, character_id, channel, sender, content, is_read, created_at, world_time_ms)
     VALUES ('cw_3', 'char_rin_test', 'line', 'user', '已经帮你收进书桌抽屉里了', 1, ?, ?)`
  ).run(nowTs + 3, baseWorld + 90_000);
  db.prepare(
    `INSERT INTO line_messages (id, character_id, channel, sender, content, is_read, created_at, world_time_ms)
     VALUES ('cw_4', 'char_shiori_test', 'line', 'ai', '那我下班顺路买点水果带过去', 1, ?, ?)`
  ).run(nowTs + 4, baseWorld + 120_000);
  db.prepare(
    `INSERT INTO line_messages (id, character_id, channel, sender, content, is_read, created_at, world_time_ms)
     VALUES ('cw_pure_secret', 'char_anon_pure', 'pure', 'ai', '这条匿名Pure私信不应进入全局LINE实况流', 0, ?, ?)`
  ).run(nowTs + 5, baseWorld + 180_000);

  // Insert 120 newer messages on Aoi herself to verify SQL NOT IN prevents self messages from crowding out others
  const insSelf = db.prepare(
    `INSERT INTO line_messages (id, character_id, channel, sender, content, is_read, created_at, world_time_ms)
     VALUES (?, 'char_aoi_test', 'line', 'user', '水无月葵本窗口自己的消息不应混入其他联系人摘要', 1, ?, ?)`
  );
  for (let i = 0; i < 120; i++) {
    insSelf.run(`cw_self_${i}`, nowTs + 100 + i, baseWorld + 200_000 + i * 1000);
  }

  const aoiSys = buildCharacterSystemPrompt(getCharacter('char_aoi_test'), 'LINE', { channel: 'line' });
  assert.match(aoiSys, /其他联系人的最近私信窗口（不含当前角色自己/);
  assert.match(aoiSys, /客观世界互通与严格认知隔离准则（只知道该知道的事）/);
  assert.match(aoiSys, /▸ 与「白石凛音」的独立私聊窗口/);
  assert.match(aoiSys, /▸ 与「早川诗织」的独立私聊窗口/);
  assert.match(aoiSys, /白石凛音：「那天忘在书房的白色手帕麻烦帮我收起来」/);
  assert.match(aoiSys, /用户：「已经帮你收进书桌抽屉里了」/);
  assert.match(aoiSys, /用户：「我刚到涩谷公寓楼下，葵正在厨房煮面」/);
  assert.match(aoiSys, /早川诗织：「那我下班顺路买点水果带过去」/);
  assert.doesNotMatch(aoiSys, /水无月葵本窗口自己的消息不应混入其他联系人摘要/);
  assert.doesNotMatch(aoiSys, /这条匿名Pure私信不应进入全局LINE实况流/);

  // Verify Rin's two messages stay grouped together before Shiori's block (since Shiori's latest message cw_4 is newer than Rin's cw_3)
  const rinHeaderIdx = aoiSys.indexOf('▸ 与「白石凛音」的独立私聊窗口');
  const rinMsg1Idx = aoiSys.indexOf('白色手帕');
  const rinMsg2Idx = aoiSys.indexOf('收进书桌抽屉');
  const shioriHeaderIdx = aoiSys.indexOf('▸ 与「早川诗织」的独立私聊窗口');
  assert.ok(rinHeaderIdx > 0 && rinMsg1Idx > rinHeaderIdx && rinMsg2Idx > rinMsg1Idx && shioriHeaderIdx > rinMsg2Idx);

  // Verify default cap is 80 and excludes self
  const digest = buildGlobalRecentLineWorldDigest(['char_aoi_test']);
  assert.ok(digest.totalCount <= 80);
  assert.ok(digest.blocks.every(b => !b.includes('水无月葵')));
});

test('Time jump of 2 days expires stale inner_thought/activity/outfit from live state and tags 2-day-old chat & experience clearly', () => {
  const day0Ms = updateWorldClock({ set_iso: '2026-10-17 15:30', speed: 0 }).world_ms;
  upsertCharacter({
    id: 'char_jump_test',
    name: '森谷测试',
    age: 22,
    tokyo_ward: '涩谷区',
    occupation: '咖啡师',
    mood: '后怕微羞',
    source: 'custom',
    line_unlocked: true,
  });
  patchCharacterState(
    'char_jump_test',
    {
      current_location: '涩谷道玄坂咖啡馆吧台',
      current_activity: '应对周六午后的手冲高峰',
      current_outfit: '白衬衫配深棕围裙',
      recent_experience: '昨晚首次赴约后今早回咖啡店上白班',
      inner_thought: '昨晚真是太紧张了，趁今天店里忙赶紧把脑子放空',
    },
    { worldTimeMs: day0Ms }
  );
  db.prepare(
    `INSERT INTO line_messages (id, character_id, channel, sender, content, is_read, created_at, world_time_ms)
     VALUES ('jump_msg_1', 'char_jump_test', 'line', 'ai', '锅里留了热汤，今晚早点休息哦', 1, ?, ?)`
  ).run(Date.now() + 90_000, day0Ms);

  // Immediately at t=0: all transient fields are fresh and shown as live state
  const freshPrompt = buildCharacterSystemPrompt(getCharacter('char_jump_test'), 'LINE', { channel: 'line' });
  assert.match(freshPrompt, /【你此刻的实时状态与认知】/);
  assert.match(freshPrompt, /内心想法：昨晚真是太紧张了/);
  assert.match(freshPrompt, /- 当前心情：后怕微羞/);

  // Jump +2 days (+48 hours -> 2026-10-19 15:30)
  updateWorldClock({ add_minutes: 48 * 60 });
  const jumpedPrompt = buildCharacterSystemPrompt(getCharacter('char_jump_test'), 'LINE', { channel: 'line' });

  // Stale 2-day-old inner_thought, activity, outfit, and bar location are NO LONGER injected as current live state!
  assert.doesNotMatch(jumpedPrompt, /【你此刻的实时状态与认知】/);
  assert.doesNotMatch(jumpedPrompt, /昨晚真是太紧张了/);
  assert.doesNotMatch(jumpedPrompt, /应对周六午后的手冲高峰/);
  assert.doesNotMatch(jumpedPrompt, /白衬衫配深棕围裙/);
  assert.match(jumpedPrompt, /已是 2天前的旧记录/);
  assert.match(jumpedPrompt, /过往经历记录（记录于 10月17日 周六 15:30 · 2天前/);
  assert.match(jumpedPrompt, /- 上次记录心情（2天前）：后怕微羞/);

  // Cross-character LINE digest also tags 2-day-old messages with relative gap "· 2天前"
  const digestAfterJump = buildGlobalRecentLineWorldDigest(['other_id']);
  const jumpCharBlock = digestAfterJump.blocks.find(b => b.includes('森谷测试')) || '';
  assert.match(jumpCharBlock, /10月17日 周六 15:30 · 2天前/);
});
