import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initializeWorker } from '../src/engine/runtime.js';

const directory = await mkdtemp(path.join(tmpdir(), 'tokyo-profile-'));
initializeWorker({ dataDir: directory, providers: {} });
const { db, getCharacter, getSetting, initSchema, setSetting, upsertCharacter } = await import('../src/engine/db.js');
initSchema();
const { effectiveSettings, saveSettings } = await import('../src/engine/settings.js');
const { getUserMemoryLabel, getUserMemoryPromptRule } = await import('../src/engine/memory_service.js');
const { buildCharacterSystemPrompt } = await import('../src/engine/ai_service.js');
const { compileOfflineMessages } = await import('../src/engine/offline_service.js');
const { executeWorldBlueprint } = await import('../src/engine/world_agent_service.js');
test.after(async () => {
  db.close();
  await rm(directory, { recursive: true, force: true });
});

upsertCharacter({ id: 'fixture', name: '小夏', age: 25, source: 'custom', line_unlocked: true });
const line = () => buildCharacterSystemPrompt(getCharacter('fixture'), 'LINE');
const outing = () => compileOfflineMessages({ id: 's', location: '车站' }, [], [], '散步').messages[0].content;
const defaults = { name: '你', ward: '港区 / 涩谷', bio: '' };

test('a missing profile matches the client defaults and reading it does not write an invented profile', () => {
  assert.equal(getSetting('user_profile'), null);
  assert.deepEqual(effectiveSettings().user_profile, defaults);
  for (const prompt of [line(), outing()]) {
    assert.ok(prompt.includes(defaults.ward));
    assert.doesNotMatch(prompt, /住在东京的成年男性/);
  }
  assert.equal(getSetting('user_profile'), null);
});

test('legacy placeholders and malformed saved values never become a name in first-person memories', () => {
  for (const raw of [defaults, { name: ' 用户 ' }, { name: '我' }, { name: {} }, { name: '  ' }, null]) {
    setSetting('user_profile', raw);
    assert.equal(getUserMemoryLabel(), '他');
    assert.match(getUserMemoryPromptRule(), /^称呼男主为「他」/);
    const displayName = typeof raw?.name === 'string' && raw.name.trim() || '你';
    assert.ok(line().includes(`用户）叫「${displayName}」`));
    assert.doesNotMatch(outing(), /\[object Object\]/);
  }
});

test('names and biographies stay aligned across chat, travel, settings and incremental world edits', async () => {
  saveSettings({ user_profile: { name: ' 小林 ', ward: ' 文京 ', bio: ' 开了一家书店 ' } });
  assert.deepEqual(effectiveSettings().user_profile, { name: '小林', ward: '文京', bio: '开了一家书店' });
  assert.equal(getUserMemoryLabel(), '小林');
  assert.match(getUserMemoryPromptRule(), /称呼男主为「小林」或「他」/);
  for (const prompt of [line(), outing()]) assert.match(prompt, /小林.*文京.*开了一家书店/);
  const independent = buildCharacterSystemPrompt(getCharacter('fixture'), 'X 私信', { channel: 'x' });
  assert.doesNotMatch(independent, /小林|开了一家书店/);
  await executeWorldBlueprint({ user_profile: { name: '  ', ward: ' 品川 ', bio: '' } });
  assert.deepEqual(getSetting('user_profile'), { name: '小林', ward: '品川', bio: '' });
  saveSettings({ llm_model: 'fixture' });
  assert.equal(getUserMemoryLabel(), '小林');
  for (const malformed of [null, [], 'name', { name: {} }]) {
    assert.throws(() => saveSettings({ user_profile: malformed, llm_model: 'discard' }), /档案/);
  }
  assert.equal(getUserMemoryLabel(), '小林');
  assert.equal(getSetting('llm_model'), 'fixture');
  // The settings client replaces the whole object, whereas world edits above patch it.
  assert.deepEqual(saveSettings({ user_profile: {} }).user_profile, defaults);
});

test('cleared fields stay blank in storage; narration uses a pronoun, not a made-up district or biography', async () => {
  const cleared = { name: '', ward: '', bio: '' };
  assert.deepEqual(saveSettings({ user_profile: cleared }).user_profile, cleared);
  assert.deepEqual(getSetting('user_profile'), cleared);
  assert.equal(getUserMemoryLabel(), '他');
  assert.match(line(), /对方（用户）叫「你」。/);
  assert.match(outing(), /用户（<user> \/ 「你」）：你。/);
  await executeWorldBlueprint({ user_profile: { bio: '新介绍' } });
  assert.deepEqual(getSetting('user_profile'), { ...cleared, bio: '新介绍' });
});
