import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createAccountApp } from '../src/accounts/app.js';
import { digest, randomToken } from '../src/accounts/keys.js';
import { normalizeModelUrl, publicLookup } from '../src/accounts/provider-url.js';
import { openAccountStore } from '../src/accounts/store.js';
import { createWorkers } from '../src/accounts/workers.js';
import {
  DEFAULT_NAI_STYLE_PREFIX,
  DEFAULT_NAI_V45_STYLE_PREFIX,
  drawingModelId,
} from '../src/engine/drawing-config.js';

async function fixture(t, ownerEmail = null, ownerModelUrl = null) {
  const root = await mkdtemp(path.join(tmpdir(), 'tokyo-accounts-test-'));
  const store = openAccountStore(root, Buffer.alloc(32, 6));
  const workers = createWorkers({ root, store, ownerEmail, ownerModelUrl });
  const googleProfile = (email) => ({ sub: 'subject-' + email, email, name: email.split('@')[0] });
  const identity = {
    clientId: 'fixture.apps.googleusercontent.com',
    browserEnabled: true,
    url: ({ state, nonce }) => `https://google.example/signin?state=${state}&nonce=${nonce}`,
    async exchange(code) {
      if (code !== 'valid-fixture-code') throw new Error('invalid code');
      return googleProfile('browser@example.com');
    },
    async verify(token, nonce) {
      const presented = JSON.parse(token);
      if (presented.nonce !== nonce) throw new Error('invalid nonce');
      return googleProfile(presented.email);
    },
  };
  const app = createAccountApp({
    publicBaseUrl: 'https://tokyo.example/app',
    identity,
    store,
    workers,
    ownerEmail,
    releasesDir: path.join(root, 'releases'),
  });
  const server = await new Promise(resolve => {
    const value = app.listen(0, '127.0.0.1', () => resolve(value));
  });
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await workers.close();
    store.close();
    await rm(root, { recursive: true, force: true });
  });

  async function request(method, endpoint, { token, body, headers } = {}) {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${endpoint}`, {
      method,
      redirect: 'manual',
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const type = response.headers.get('content-type') || '';
    const payload = type.includes('application/json') ? await response.json() : await response.text();
    return { status: response.status, headers: response.headers, body: payload };
  }

  async function begin() {
    const verifier = randomToken();
    const response = await request('POST', '/api/auth/start', { body: { challenge: digest(verifier) } });
    assert.equal(response.status, 201);
    return { ...response.body, verifier };
  }

  async function android(email) {
    const attempt = await begin();
    const reply = await request('POST', '/api/auth/android', {
      body: { id: attempt.id, verifier: attempt.verifier, id_token: JSON.stringify({ email, nonce: attempt.nonce }) },
    });
    assert.equal(reply.status, 200);
    return reply.body;
  }

  return { root, store, request, begin, android };
}

test('Google browser flow requires the browser cookie and exchanges only with the initiating client', async t => {
  const { store, request, begin, android } = await fixture(t);
  const attempt = await begin();
  assert.ok(attempt.browser_url.startsWith('https://tokyo.example/app/auth/google/start?attempt='));
  const redirect = await request('GET', `/auth/google/start?attempt=${attempt.id}`);
  assert.equal(redirect.status, 303);
  const redirectUrl = new URL(redirect.headers.get('location'));
  assert.equal(redirectUrl.searchParams.get('nonce'), attempt.nonce);
  const state = redirectUrl.searchParams.get('state');
  const callback = `/auth/google/callback?state=${state}&code=valid-fixture-code`;
  assert.equal((await request('GET', callback)).status, 400);
  const browserCookie = redirect.headers.get('set-cookie').split(';')[0];
  assert.match((await request('GET', callback, { headers: { Cookie: browserCookie } })).body, /登录成功/);
  const notInitiator = await request('POST', '/api/auth/poll', {
    body: { id: attempt.id, verifier: randomToken() },
  });
  assert.equal(notInitiator.body.status, 'expired');
  const session = await request('POST', '/api/auth/poll', { body: { id: attempt.id, verifier: attempt.verifier } });
  assert.equal(session.body.status, 'ready');
  const person = await android('browser@example.com');
  assert.equal(person.account.id, session.body.account.id);
  assert.equal((await request('POST', '/api/auth/poll', {
    body: { id: attempt.id, verifier: attempt.verifier },
  })).body.status, 'expired');
  await request('POST', '/api/auth/signout', { token: session.body.token });
  assert.equal((await request('GET', '/api/auth/me', { token: session.body.token })).status, 401);
  assert.equal((await request('GET', '/api/auth/me', { token: person.token })).status, 200);
  assert.equal(store.listAccounts().length, 1);
});

test('first verified Android login creates a workspace and subsequent logins reuse it', async t => {
  const { store, request, android } = await fixture(t);
  assert.deepEqual(store.listAccounts(), []);
  const first = await android('new@example.com');
  assert.equal(first.status, 'ready');
  assert.equal(first.account.legacy_import_allowed, false);
  assert.equal((await request('GET', '/api/home', { token: first.token })).status, 200);
  assert.equal((await android('new@example.com')).account.id, first.account.id);
  assert.equal(store.listAccounts().length, 1);
});

test('failed Google verification never provisions an account', async t => {
  const { store, request, begin } = await fixture(t);
  const { id, verifier } = await begin();
  const result = await request('POST', '/api/auth/android', {
    body: { id, verifier, id_token: 'invalid-fixture' },
  });
  assert.equal(result.body.status, 'denied');
  assert.equal(result.body.token, undefined);
  assert.deepEqual(store.listAccounts(), []);
  assert.equal((await request('GET', '/api/home')).status, 401);
});

test('different accounts isolate world data, media, providers, and sync revisions', async t => {
  const { root, request, android } = await fixture(t);
  const a = await android('first@example.com');
  const b = await android('second@example.com');
  assert.notEqual(a.account.id, b.account.id);
  const userA = { token: a.token };
  const userB = { token: b.token };

  const first = await request('GET', '/api/settings', userA);
  assert.equal(first.status, 200);
  assert.equal(first.body.settings.llm_model ?? '', '');
  assert.equal(first.body.settings.nai_model, 'v5');
  assert.deepEqual(first.body.settings.user_profile, { name: '你', ward: '港区 / 涩谷', bio: '' });
  const profile = { name: '林', ward: '', bio: '' };
  assert.equal((await request('PUT', '/api/settings', { ...userA, body: { user_profile: profile } })).status, 200);
  assert.equal((await request('PUT', '/api/settings', { ...userA, body: { user_profile: null } })).status, 400);
  assert.equal(first.body.settings.nai_style_prefix, DEFAULT_NAI_STYLE_PREFIX);
  assert.equal(first.body.settings.nai_v45_style_prefix, DEFAULT_NAI_V45_STYLE_PREFIX);
  assert.equal((await request('PUT', '/api/settings', { ...userA, body: { nai_model: 'unsupported' } })).status, 400);
  const switchedToV45Default = await request('PUT', '/api/settings', {
    ...userA,
    body: { nai_model: 'v4.5' },
  });
  assert.equal(switchedToV45Default.body.settings.nai_model, 'v4.5');
  assert.equal(switchedToV45Default.body.settings.nai_style_prefix, DEFAULT_NAI_V45_STYLE_PREFIX);
  const draw = await request('PUT', '/api/settings', {
    ...userA,
    body: { nai_model: 'v4.5', nai_style_prefix: 'my hand-drawn illustration' },
  });
  assert.deepEqual(draw.body.settings.user_profile, profile);
  assert.equal(draw.body.settings.nai_model, 'v4.5');
  assert.equal(draw.body.settings.nai_style_prefix, 'my hand-drawn illustration');
  assert.equal(draw.body.settings.nai_v5_style_prefix, DEFAULT_NAI_STYLE_PREFIX);
  const newWorld = await request('GET', '/api/settings', userB);
  assert.deepEqual(newWorld.body.settings.user_profile, first.body.settings.user_profile);
  assert.equal(newWorld.body.settings.nai_model, 'v5');
  assert.equal(newWorld.body.settings.nai_style_prefix, DEFAULT_NAI_STYLE_PREFIX);

  const actor = await request('POST', '/api/characters', { ...userA, body: { name: 'Account A original test character' } });
  assert.equal(actor.status, 200);
  const chars = await request('GET', '/api/characters', userA);
  assert.ok(chars.body.characters.some(char => char.name === 'Account A original test character'));
  assert.equal((await request('GET', '/api/characters', userB)).body.characters.length, 0);
  const pathA = path.join(root, 'workspaces', a.account.id, 'media', 'sample.png');
  await writeFile(pathA, 'first private media');
  assert.equal((await request('GET', '/media/sample.png?orig=1', userA)).body, 'first private media');
  assert.equal((await request('GET', '/media/sample.png?orig=1', userB)).status, 404);
  assert.equal((await request('GET', `/media/sample.png?orig=1&token=${a.token}`)).status, 401);

  const modelKey = 'fixture-private-model-key';
  const novelKey = 'fixture-private-drawing-key';
  const model = await request('PUT', '/api/providers/model', {
    ...userA, body: { base_url: 'https://api.example.com/v1', api_key: modelKey },
  });
  assert.equal(model.status, 200);
  assert.deepEqual(model.body.model, { configured: true, base_url: 'https://api.example.com/v1' });
  assert.equal((await request('PUT', '/api/providers/model', {
    ...userA, body: { base_url: 'https://other.example.com/v1' },
  })).status, 400);
  const novel = await request('PUT', '/api/providers/novelai', { ...userA, body: { token: novelKey } });
  assert.equal(novel.body.novelai.configured, true);
  assert.equal(JSON.stringify(novel.body).includes(modelKey) || JSON.stringify(novel.body).includes(novelKey), false);
  assert.equal((await request('GET', '/api/providers', userB)).body.model.configured, false);
  assert.equal((await request('GET', '/api/providers', userB)).body.novelai.configured, false);
  const wal = await readFile(path.join(root, 'accounts.db-wal'));
  assert.equal(wal.includes(modelKey) || wal.includes(novelKey), false);

  const draft = { scope: 'line_draft', key: 'same-character-id', value: 'First draft', base_revision: 0 };
  const write = await request('PUT', '/api/sync', { ...userA, body: draft });
  assert.equal(write.body.record.revision, 1);
  assert.equal((await request('PUT', '/api/sync', { ...userA, body: draft })).body.record.revision, 1);
  const stale = await request('PUT', '/api/sync', { ...userA, body: { ...draft, value: 'Stale write' } });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.record.value, 'First draft');
  assert.deepEqual((await request('GET', '/api/sync', userB)).body.records, []);
  const mobile = await android('first@example.com');
  assert.equal((await request('GET', '/api/sync', { token: mobile.token })).body.records[0].value, 'First draft');
  const removed = await request('PUT', '/api/sync', { ...userA, body: { ...draft, value: null, base_revision: 1 } });
  assert.equal(removed.body.record.value, null);
  assert.equal(removed.body.record.revision, 2);
});

test('model DNS resolution rejects private destinations and round trips both drawing models', async () => {
  assert.equal(normalizeModelUrl('https://api.example.com/v1/'), 'https://api.example.com/v1');
  for (const url of ['http://api.example.com/v1', 'https://127.0.0.1/v1', 'https://[::1]/v1',
    'https://[::ffff:10.0.0.3]/v1', 'https://api.example.com/v1?api_key=fixture', 'https://host.internal/v1']) {
    assert.throws(() => normalizeModelUrl(url));
  }
  const resolve = publicLookup(async () => [{ address: '198.18.0.2', family: 4 }]);
  await assert.rejects(new Promise((done, failed) => resolve('local.example', {}, failure => failure ? failed(failure) : done())));
  assert.equal(drawingModelId('v5', true), 'nai-diffusion-5-full');
  assert.equal(drawingModelId('v5', false), 'nai-diffusion-5-full-medium');
  assert.equal(drawingModelId('v4.5', true), 'nai-diffusion-4-5-full');
});

test('only the verified owner can import local drafts and its world waits for the legacy import', async t => {
  const owner = 'owner@example.com';
  const { root, request, android } = await fixture(t, owner);
  const own = await android(owner);
  const guest = await android('guest@example.com');
  assert.equal(own.account.legacy_import_allowed, true);
  assert.equal(guest.account.legacy_import_allowed, false);
  assert.equal((await request('GET', '/api/home', { token: own.token })).status, 409);
  assert.equal((await request('GET', '/api/home', { token: guest.token })).status, 200);
  const directory = path.join(root, 'workspaces', own.account.id);
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, '.legacy-imported'), '');
  assert.equal((await request('GET', '/api/home', { token: own.token })).status, 200);
});

test('the managed model API is available only to the owner without publishing its route', async t => {
  const modelKey = 'fixture-local-model-key';
  let modelRequests = 0;
  const upstream = createServer((req, res) => {
    modelRequests++;
    if (req.url !== '/v1/models' || req.headers.authorization !== `Bearer ${modelKey}`) {
      res.writeHead(401).end();
      return;
    }
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ data: [{ id: 'fixture-model' }] }));
  });
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => upstream.close(resolve)));

  const ownerEmail = 'owner@example.com';
  const ownerModelUrl = `http://127.0.0.1:${upstream.address().port}/v1`;
  const { root, store, request, android } = await fixture(t, ownerEmail, ownerModelUrl);
  const owner = await android(ownerEmail);
  const guest = await android('guest@example.com');
  const workspace = path.join(root, 'workspaces', owner.account.id);
  await mkdir(workspace, { recursive: true });
  await writeFile(path.join(workspace, '.legacy-imported'), '');
  store.saveProvider(owner.account.id, 'model', { managed: true, apiKey: modelKey });

  const ownerSession = { token: owner.token };
  const guestSession = { token: guest.token };
  const status = await request('GET', '/api/providers', ownerSession);
  assert.deepEqual(status.body.model, { configured: true, base_url: '' });
  assert.deepEqual((await request('GET', '/api/models', ownerSession)).body.models, ['fixture-model']);
  assert.equal((await request('PUT', '/api/providers/model', {
    ...guestSession, body: { base_url: ownerModelUrl, api_key: modelKey, managed: true },
  })).status, 400);
  assert.equal((await request('GET', '/api/providers', guestSession)).body.model.configured, false);
  assert.equal((await request('GET', '/api/models', guestSession)).status, 500);
  assert.equal(modelRequests, 1);

  // Verify direct in-app APK update endpoints
  assert.equal((await request('GET', '/api/app-update/latest')).status, 401);
  assert.equal((await request('GET', '/api/app-update/apk')).status, 401);
  assert.equal((await request('GET', '/api/app-update/latest', ownerSession)).body.available, false);
  const releasesDir = path.join(root, 'releases');
  await mkdir(releasesDir, { recursive: true });
  await writeFile(path.join(releasesDir, 'TokyoPhone-v1.7.8.apk'), 'fake-signed-apk-binary');
  await writeFile(
    path.join(releasesDir, 'latest.json'),
    JSON.stringify({
      version_code: 61,
      version_name: '1.7.8',
      notes: 'In-app update test',
      apk_filename: 'TokyoPhone-v1.7.8.apk',
      apk_size: 22,
      apk_sha256: 'abc123',
    })
  );
  const latestRes = await request('GET', '/api/app-update/latest', guestSession);
  assert.equal(latestRes.status, 200);
  assert.equal(latestRes.body.available, true);
  assert.equal(latestRes.body.version_code, 61);
  assert.equal(latestRes.body.download_url, 'https://tokyo.example/app/api/app-update/apk');
  const apkRes = await request('GET', '/api/app-update/apk', guestSession);
  assert.equal(apkRes.status, 200);
  assert.equal(apkRes.body, 'fake-signed-apk-binary');
});

test('World clock shortcuts land on the next exact slot and reject invalid dates without mutating the clock', async t => {
  const { request, android } = await fixture(t);
  const { token } = await android('clock@example.com');
  const put = body => request('PUT', '/api/world/clock', { token, body });
  const cases = [
    ['2028-02-29 08:29:59', 'next_morning', '2028-02-29 08:30'],
    ['2028-02-29 08:30', 'next_morning', '2028-03-01 08:30'],
    ['2028-03-01 14:59', 'next_afternoon', '2028-03-01 15:00'],
    ['2028-03-01 15:00', 'next_afternoon', '2028-03-02 15:00'],
    ['2028-03-01 20:59', 'next_evening', '2028-03-01 21:00'],
    ['2028-12-31 21:00', 'next_evening', '2029-01-01 21:00'],
  ];
  for (const [set_iso, preset, expected] of cases) {
    const result = await put({ set_iso, preset, speed: 0 });
    assert.equal(result.status, 200);
    assert.equal(result.body.clock.iso_local, expected, set_iso);
  }
  for (const set_iso of ['2029-02-29 08:00', '2029-12-31 24:10', '2029-11-31 10:30', '2029-01-01 10:60']) {
    assert.equal((await put({ set_iso })).status, 400, set_iso);
  }
  const after = await request('GET', '/api/world/clock', { token });
  assert.equal(after.body.clock.iso_local, '2029-01-01 21:00');
});

test('Partial settings preserve per-model prompts, support empty strings and survive legacy switches', async t => {
  const { request, android } = await fixture(t);
  const { token } = await android('drawing-settings@example.com');
  const get = async () => (await request('GET', '/api/settings', { token })).body.settings;
  const save = async body => {
    const result = await request('PUT', '/api/settings', { token, body });
    assert.equal(result.status, 200);
    return result.body.settings;
  };
  const original = await get();
  await save({ nai_style_prefix: 'v5 only', nai_negative_prompt: 'reject v5', llm_model: 'talk' });
  const switched = await save({ nai_model: 'v4.5' });
  assert.equal(switched.nai_style_prefix, original.default_nai_v45_style_prefix);
  assert.equal(switched.nai_negative_prompt, original.default_nai_v45_negative_prompt);
  assert.equal(switched.nai_v5_style_prefix, 'v5 only');
  assert.equal(switched.nai_steps_medium, 14);
  assert.equal(switched.nai_steps_high, 23);
  assert.equal(switched.nai_v45_steps, 28);
  assert.equal(switched.nai_v45_scale, 5.2);
  assert.equal(switched.nai_v45_cfg_rescale, 0.3);

  // An older client sends the outgoing model's text back during a switch.
  await save({ nai_v45_style_prefix: 'v45 only', nai_style_prefix: 'stale alias', nai_v45_negative_prompt: '' });
  const restored = await save({ nai_model: 'v5', nai_style_prefix: 'v45 only' });
  assert.equal(restored.nai_style_prefix, 'v5 only');
  assert.equal(restored.nai_negative_prompt, 'reject v5');
  assert.equal(restored.nai_v45_style_prefix, 'v45 only');
  assert.equal(restored.nai_v45_negative_prompt, '');

  // Two clients may edit different fields without sending each other's stale values.
  await save({ nai_v5_style_prefix: '', nai_cfg_rescale_high: 0, llm_temperature: 0 });
  const changed = await save({ nai_v45_style_prefix: original.default_nai_v45_style_prefix });
  assert.equal(changed.llm_model, 'talk');
  assert.equal(changed.llm_temperature, 0);
  assert.equal(changed.nai_style_prefix, '');
  assert.equal(changed.nai_cfg_rescale_high, 0);
  assert.equal(changed.nai_v45_style_prefix, original.default_nai_v45_style_prefix);
  assert.equal(changed.nai_v45_negative_prompt, '');

  const invalid = await request('PUT', '/api/settings', {
    token, body: { llm_model: 'discard', nai_model: 'v4.5', nai_v45_negative_prompt: 'x'.repeat(12001) },
  });
  assert.equal(invalid.status, 400);
  const after = await get();
  assert.equal(after.llm_model, 'talk');
  assert.equal(after.nai_model, 'v5');
  assert.equal(after.nai_style_prefix, '');
});

test('a second client receives JSON conflicts when editing, settling or deleting a generating scene', async t => {
  const model = createServer((req, res) => {
    req.resume();
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write('data: {"choices":[{"delta":{"content":"<draft>"}}]}\n\n'); // held until stopped
  });
  await new Promise(resolve => model.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    model.closeAllConnections();
    model.close();
  });
  const email = 'scene-owner@example.com';
  const { root, store, request, android } = await fixture(t, email, `http://127.0.0.1:${model.address().port}/v1`);
  const owner = await android(email);
  const other = await android(email);
  const workspace = path.join(root, 'workspaces', owner.account.id);
  await mkdir(workspace, { recursive: true });
  await writeFile(path.join(workspace, '.legacy-imported'), '');
  store.saveProvider(owner.account.id, 'model', { managed: true, apiKey: 'fixture' });
  const token = owner.token;
  await request('PUT', '/api/settings', { token, body: { llm_model: 'test' } });
  const created = await request('POST', '/api/offline/sessions', {
    token, body: { async: true, opening_prompt: '在车站等车', location: '新宿' },
  });
  assert.equal(created.status, 200);
  assert.equal(created.body.session.generating, true);
  const scene = `/api/offline/sessions/${created.body.session.id}`;
  const turn = `/api/offline/turns/${created.body.turns[0].id}`;
  try {
    for (const [method, url] of [['PUT', turn], ['DELETE', turn], ['POST', scene + '/settle'], ['DELETE', scene]]) {
      const result = await request(method, url, { token: other.token, body: { content: '修改' } });
      assert.equal(result.status, 409, url);
      assert.equal(result.body.ok, false);
      assert.match(result.body.error, /生成中/);
    }
  } finally {
    await request('POST', scene + '/stop', { token });
  }
  assert.equal((await request('DELETE', scene, { token: other.token })).status, 200);
});
