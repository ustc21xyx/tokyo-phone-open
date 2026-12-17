import { fork } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomToken } from './keys.js';

const workerEntry = fileURLToPath(new URL('../engine/worker.js', import.meta.url));
const incomingHeaders = ['accept', 'content-type', 'content-length', 'range', 'if-none-match', 'if-modified-since'];
const outgoingHeaders = ['content-type', 'content-length', 'content-encoding', 'content-range', 'etag',
  'last-modified', 'accept-ranges'];

export function createWorkers({ root, store, maximum = 24, ownerEmail = null, ownerModelUrl = null }) {
  const workers = new Map();
  let closing = false;
  const workspace = id => path.join(root, 'workspaces', id);

  function providersFor(id) {
    const providers = store.providers(id);
    if (providers.model?.managed === true) {
      if (ownerModelUrl && store.accountById(id)?.email === ownerEmail) {
        providers.model = { ...providers.model, baseUrl: ownerModelUrl };
      } else {
        delete providers.model;
      }
    }
    return providers;
  }

  async function start(id) {
    if (closing) throw new Error('The account service is shutting down');
    if (workers.has(id)) return workers.get(id).ready;
    if (workers.size >= maximum) throw new Error('Account worker capacity reached');
    const dataDir = workspace(id);
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    const internalToken = randomToken();
    const providers = providersFor(id);
    // An engine only receives credentials for its own workspace.
    const child = fork(workerEntry, [], {
      cwd: dataDir,
      env: { PATH: process.env.PATH, LANG: process.env.LANG || 'C.UTF-8' },
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      execArgv: [],
    });
    const ready = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error('Workspace engine startup timed out'));
      }, 15000);
      function clear() {
        clearTimeout(timeout);
        child.off('message', onMessage);
      }
      function onMessage(message) {
        if (message?.type === 'failed') {
          clear();
          reject(new Error('Workspace engine could not start'));
        } else if (message?.type === 'ready' && Number.isInteger(message.port) && message.port > 0) {
          clear();
          resolve({ child, port: message.port, internalToken });
        }
      }
      child.on('message', onMessage);
      child.once('error', () => {
        clear();
        reject(new Error('Workspace engine could not start'));
      });
      child.once('exit', () => {
        clear();
        workers.delete(id);
        reject(new Error('Workspace engine stopped'));
      });
      child.send({ type: 'initialize', dataDir, internalToken, providers }, error => {
        if (error) {
          clear();
          reject(new Error('Workspace engine initialization was unavailable'));
        }
      });
    });
    workers.set(id, { child, ready });
    return ready;
  }

  function updateProviders(id) {
    const worker = workers.get(id);
    if (!worker) return Promise.resolve();
    const requestId = randomToken();
    const { child } = worker;
    return new Promise((resolve, reject) => {
      function clean() {
        clearTimeout(timer);
        child.off('message', onMessage);
        child.off('exit', onExit);
      }
      function onExit() {
        clean();
        resolve(); // A new worker loads the current vault values at startup.
      }
      function onMessage(message) {
        if (message?.type === 'providers-applied' && message.id === requestId) {
          clean();
          resolve();
        }
      }
      const timer = setTimeout(() => {
        clean();
        reject(new Error('Workspace provider update did not complete'));
      }, 5000);
      child.on('message', onMessage);
      child.once('exit', onExit);
      child.send({ type: 'providers', id: requestId, providers: providersFor(id) }, error => {
        if (error) onExit();
      });
    });
  }

  async function forward(req, res, id) {
    const target = new URL(req.originalUrl, 'http://worker.invalid');
    const segments = target.pathname.split('/').slice(1);
    let validPath = false;
    try {
      validPath = segments.every(segment => {
        const decoded = decodeURIComponent(segment);
        return !/[\\/\x00-\x1f]/.test(decoded) && decoded !== '.' && decoded !== '..';
      });
      validPath &&= target.pathname.startsWith('/api/') ||
        /^\/media\/[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(target.pathname);
    } catch {
      // Invalid encodings are rejected before starting a worker.
    }
    if (!validPath) return res.status(400).json({ ok: false, error: '请求路径无效' });
    const { port, internalToken } = await start(id);
    if (req.aborted || res.destroyed) return;
    target.searchParams.delete('token');
    const headers = Object.fromEntries(incomingHeaders
      .filter(name => req.headers[name] !== undefined).map(name => [name, req.headers[name]]));
    headers['x-app-token'] = internalToken;
    await new Promise((resolve, reject) => {
      const upstream = http.request({
        hostname: '127.0.0.1',
        port,
        path: target.pathname + target.search,
        method: req.method,
        headers,
        timeout: 335000,
      }, from => {
        res.statusCode = from.statusCode;
        for (const name of outgoingHeaders) {
          if (from.headers[name] !== undefined) res.setHeader(name, from.headers[name]);
        }
        if (target.pathname.startsWith('/media/') && (from.statusCode === 200 || from.statusCode === 206 || from.statusCode === 304)) {
          res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
        } else {
          res.setHeader('Cache-Control', 'private, no-store');
        }
        from.on('error', error => res.destroy(error));
        from.pipe(res);
      });
      upstream.once('error', reject);
      upstream.once('timeout', () => upstream.destroy(new Error('Workspace request timed out')));
      res.once('finish', resolve);
      res.once('close', () => {
        upstream.destroy();
        resolve();
      });
      req.on('error', error => upstream.destroy(error));
      req.pipe(upstream);
    });
  }

  async function close() {
    closing = true;
    await Promise.all([...workers.values()].map(({ child }) => new Promise(resolve => {
      if (child.exitCode !== null || child.signalCode !== null) return resolve();
      const timer = setTimeout(() => child.kill('SIGKILL'), 36000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      child.kill('SIGTERM');
    })));
  }

  function legacyReady(id) {
    return existsSync(path.join(workspace(id), '.legacy-imported'));
  }

  return { forward, updateProviders, legacyReady, close };
}
