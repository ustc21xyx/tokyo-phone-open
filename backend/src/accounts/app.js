import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { digest, equal, randomToken } from './keys.js';
import { normalizeModelUrl } from './provider-url.js';

const opaque = /^[A-Za-z0-9_-]{43}$/;
const scopes = new Set(['line_draft', 'offline_draft', 'resume']);
const proofCookie = 'tokyo_google_state';

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve().then(() => handler(req, res)).catch(next);
}

function cookie(req, name) {
  return (req.headers.cookie || '').split(';').map(item => item.trim())
    .find(item => item.startsWith(name + '='))?.slice(name.length + 1) || '';
}

function safeCredential(value) {
  return typeof value === 'string' && /^[!-~]{1,4096}$/.test(value.trim()) ? value.trim() : null;
}

function jsonError(res, status, message) {
  return res.status(status).json({ ok: false, error: message });
}

function providerStatus(providers) {
  return {
    model: {
      configured: Boolean(providers.model),
      base_url: providers.model?.managed === true ? '' : providers.model?.baseUrl || '',
    },
    novelai: { configured: Boolean(providers.novelai) },
  };
}

export function createAccountApp({ publicBaseUrl, identity, store, workers, ownerEmail = null, releasesDir = null }) {
  const app = express();
  const json = express.json({ limit: '80kb' });
  const cookieOptions = {
    httpOnly: true,
    sameSite: 'lax',
    secure: true,
    path: new URL(publicBaseUrl).pathname.replace(/\/$/, '') + '/auth/google',
  };

  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });

  function accountInfo(account) {
    return { ...account, legacy_import_allowed: ownerEmail !== null && ownerEmail === account.email };
  }

  function loginResponse(res, data) {
    return res.json({ ok: true, ...data, ...(data.account ? { account: accountInfo(data.account) } : {}) });
  }

  function session(req, res, next) {
    const match = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization || '');
    if (!match) return jsonError(res, 401, '请先登录');
    const account = store.sessionAccount(match[1]);
    if (!account) return jsonError(res, 401, '登录已过期，请重新登录');
    req.account = account;
    req.sessionToken = match[1];
    next();
  }

  app.get('/api/health', (_req, res) => res.json({ ok: true, service: 'tokyo-phone-accounts' }));
  app.get('/api/app-update/latest', session, (_req, res) => {
    if (!releasesDir) return res.json({ ok: true, available: false, version_code: 0, version_name: '' });
    const manifestPath = path.join(releasesDir, 'latest.json');
    if (!fs.existsSync(manifestPath)) {
      return res.json({ ok: true, available: false, version_code: 0, version_name: '' });
    }
    try {
      const meta = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      const fname = path.basename(String(meta.apk_filename || ''));
      const apkExists = Boolean(fname && /^TokyoPhone-v[0-9A-Za-z._-]+\.apk$/.test(fname) && fs.existsSync(path.join(releasesDir, fname)));
      return res.json({
        ok: true,
        available: apkExists,
        version_code: Number(meta.version_code) || 0,
        version_name: String(meta.version_name || ''),
        notes: String(meta.notes || ''),
        apk_size: Number(meta.apk_size) || 0,
        apk_sha256: String(meta.apk_sha256 || '').toLowerCase(),
        download_url: apkExists ? `${publicBaseUrl}/api/app-update/apk` : '',
        github_release_url: String(meta.github_release_url || ''),
        published_at: String(meta.published_at || ''),
      });
    } catch {
      return res.json({ ok: true, available: false, version_code: 0, version_name: '' });
    }
  });
  app.get('/api/app-update/apk', session, (_req, res) => {
    if (!releasesDir) return res.sendStatus(404);
    const manifestPath = path.join(releasesDir, 'latest.json');
    if (!fs.existsSync(manifestPath)) return res.sendStatus(404);
    try {
      const meta = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      const fname = path.basename(String(meta.apk_filename || ''));
      if (!fname || !/^TokyoPhone-v[0-9A-Za-z._-]+\.apk$/.test(fname)) return res.sendStatus(404);
      const apkPath = path.join(releasesDir, fname);
      if (!fs.existsSync(apkPath)) return res.sendStatus(404);
      res.setHeader('Content-Type', 'application/vnd.android.package-archive');
      res.setHeader('Content-Disposition', `attachment; filename="${fname}"`);
      return res.sendFile(apkPath);
    } catch {
      return res.sendStatus(404);
    }
  });
  app.get('/api/auth/config', (_req, res) => res.json({
    ok: true, mode: 'accounts', google_client_id: identity.clientId, browser_enabled: identity.browserEnabled,
  }));

  app.post('/api/auth/start', json, (req, res) => {
    const challenge = req.body?.challenge;
    if (typeof challenge !== 'string' || !opaque.test(challenge)) {
      return jsonError(res, 400, '登录请求无效');
    }
    const attempt = store.beginLogin(challenge);
    if (!attempt) return jsonError(res, 429, '登录请求较多，请稍后重试');
    return res.status(201).json({
      ok: true, ...attempt,
      browser_url: identity.browserEnabled ? `${publicBaseUrl}/auth/google/start?attempt=${attempt.id}` : '',
    });
  });

  app.get('/auth/google/start', (req, res) => {
    if (!identity.browserEnabled) return res.sendStatus(404);
    const id = req.query.attempt;
    if (typeof id !== 'string' || !opaque.test(id)) return res.status(400).send('登录请求无效。');
    const state = randomToken();
    const verifier = randomToken();
    const attempt = store.setBrowserState(id, state, verifier);
    if (!attempt) return res.status(400).send('登录已使用或过期，请在应用内重试。');
    res.cookie(proofCookie, state, { ...cookieOptions, maxAge: 10 * 60 * 1000 });
    return res.redirect(303, identity.url({ state, verifier, nonce: attempt.nonce }));
  });

  app.get('/auth/google/callback', asyncRoute(async (req, res) => {
    const { state, code } = req.query;
    if (typeof state !== 'string' || !opaque.test(state) || !equal(cookie(req, proofCookie), state)) {
      return res.status(400).send('登录会话无效，请在应用内重试。');
    }
    res.clearCookie(proofCookie, cookieOptions);
    const attempt = store.lockBrowserAttempt(state);
    if (!attempt) return res.status(400).send('登录会话已过期，请在应用内重试。');
    let account = null;
    try {
      if (typeof code === 'string' && code) {
        account = store.accountForIdentity(await identity.exchange(code, attempt.oauth_verifier, attempt.nonce));
      }
    } catch {
      // The response must not expose provider setup or tokens.
    }
    store.finishLogin(attempt.id, account?.id || null);
    return res.type('text').send(account ? '登录成功，可以回到应用。' : '登录未完成。请回到应用，重新完成 Google 验证。');
  }));

  app.post('/api/auth/android', json, asyncRoute(async (req, res) => {
    const { id, verifier, id_token: idToken } = req.body || {};
    if (typeof id !== 'string' || !opaque.test(id) || typeof verifier !== 'string' ||
        !opaque.test(verifier) || typeof idToken !== 'string' || idToken.length > 8192) {
      return jsonError(res, 400, '登录请求无效');
    }
    const challenge = digest(verifier);
    const attempt = store.lockAndroidAttempt(id, challenge);
    if (!attempt) return jsonError(res, 400, '登录已使用或过期');
    let account = null;
    try {
      account = store.accountForIdentity(await identity.verify(idToken, attempt.nonce));
    } catch {
      // A failure stays bound to this login attempt.
    }
    store.finishLogin(attempt.id, account?.id || null);
    return loginResponse(res, store.pollLogin(id, challenge));
  }));

  app.post('/api/auth/poll', json, (req, res) => {
    const { id, verifier } = req.body || {};
    if (typeof id !== 'string' || !opaque.test(id) || typeof verifier !== 'string' || !opaque.test(verifier)) {
      return jsonError(res, 400, '登录请求无效');
    }
    return loginResponse(res, store.pollLogin(id, digest(verifier)));
  });
  app.get('/api/auth/me', session, (req, res) => res.json({ ok: true, account: accountInfo(req.account) }));
  app.post('/api/auth/signout', session, (req, res) => {
    store.revokeSession(req.sessionToken);
    res.json({ ok: true });
  });

  app.get('/api/providers', session, (req, res) => {
    res.json({ ok: true, ...providerStatus(store.providers(req.account.id)) });
  });
  app.put('/api/providers/model', session, json, asyncRoute(async (req, res) => {
    let baseUrl;
    try {
      baseUrl = normalizeModelUrl(req.body?.base_url);
    } catch (error) {
      return jsonError(res, 400, error.message);
    }
    const previous = store.providers(req.account.id).model;
    const input = req.body?.api_key;
    if (input != null && !safeCredential(input)) return jsonError(res, 400, '请输入有效的模型 API Key');
    const apiKey = safeCredential(input) || (baseUrl === previous?.baseUrl ? previous.apiKey : null);
    if (!apiKey) return jsonError(res, 400, '首次配置或更换 API 地址时请填写 API Key');
    store.saveProvider(req.account.id, 'model', { baseUrl, apiKey });
    await workers.updateProviders(req.account.id);
    return res.json({ ok: true, ...providerStatus(store.providers(req.account.id)) });
  }));
  app.put('/api/providers/novelai', session, json, asyncRoute(async (req, res) => {
    const token = safeCredential(req.body?.token);
    if (!token) return jsonError(res, 400, '请输入有效的 NovelAI Token');
    store.saveProvider(req.account.id, 'novelai', { token });
    await workers.updateProviders(req.account.id);
    return res.json({ ok: true, ...providerStatus(store.providers(req.account.id)) });
  }));
  app.delete('/api/providers/:provider', session, asyncRoute(async (req, res) => {
    if (!['model', 'novelai'].includes(req.params.provider)) return res.sendStatus(404);
    store.saveProvider(req.account.id, req.params.provider, null);
    await workers.updateProviders(req.account.id);
    return res.json({ ok: true, ...providerStatus(store.providers(req.account.id)) });
  }));

  app.get('/api/sync', session, (req, res) => res.json({ ok: true, records: store.listSync(req.account.id) }));
  app.put('/api/sync', session, json, (req, res) => {
    const { scope, key, value, base_revision: expectedRevision } = req.body || {};
    if (!scopes.has(scope) || typeof key !== 'string' || !/^[^\x00-\x1F]{1,256}$/.test(key) ||
        (value !== null && (typeof value !== 'string' || value.length > 16000)) ||
        !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
      return jsonError(res, 400, '同步数据格式无效');
    }
    const result = store.saveSync(req.account.id, { scope, key, value, expectedRevision });
    return res.status(result.conflict ? 409 : 200).json({ ok: !result.conflict, record: result.record });
  });

  app.use(['/api/auth', '/api/providers', '/api/sync'], (_req, res) => res.sendStatus(404));
  app.use(['/api', '/media'], session, asyncRoute((req, res) => {
    if (ownerEmail !== null && req.account.email === ownerEmail && !workers.legacyReady(req.account.id)) {
      return jsonError(res, 409, '个人旧档等待导入');
    }
    return workers.forward(req, res, req.account.id);
  }));
  app.use((_req, res) => res.sendStatus(404));
  app.use((err, _req, res, _next) => {
    if (res.headersSent) return res.destroy();
    if (err.status === 400 || err.status === 413) return jsonError(res, err.status, '请求格式无效');
    return jsonError(res, 503, '东京服务暂不可用，请稍后重试');
  });
  return app;
}
