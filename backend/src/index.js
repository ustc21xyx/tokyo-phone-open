import path from 'node:path';
import { createAccountApp } from './accounts/app.js';
import { googleIdentity } from './accounts/google.js';
import { openAccountStore } from './accounts/store.js';
import { createWorkers } from './accounts/workers.js';
import { normalizeLoopbackModelUrl } from './accounts/provider-url.js';

process.umask(0o077);
const root = path.resolve(process.env.TOKYO_DATA_DIR || 'data');
const base = new URL(process.env.TOKYO_PUBLIC_BASE_URL || '');
if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash) {
  throw new Error('TOKYO_PUBLIC_BASE_URL must be the HTTPS address for these clients');
}
const publicBaseUrl = base.toString().replace(/\/+$/, '');
const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
if (!clientId || !clientSecret) throw new Error('Configure GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET');
const key = Buffer.from(process.env.TOKYO_SECRETS_KEY || '', 'base64');
const maximum = Number(process.env.TOKYO_MAX_WORKERS || 24);
if (!Number.isSafeInteger(maximum) || maximum < 1) throw new Error('TOKYO_MAX_WORKERS must be a positive integer');
const store = openAccountStore(root, key);
const identity = googleIdentity({ clientId, clientSecret, redirectUri: publicBaseUrl + '/auth/google/callback' });
const ownerEmail = process.env.TOKYO_OWNER_EMAIL?.trim().toLowerCase() || null;
const ownerModelUrl = process.env.TOKYO_OWNER_MODEL_URL
  ? normalizeLoopbackModelUrl(process.env.TOKYO_OWNER_MODEL_URL)
  : null;
const workers = createWorkers({ root, store, maximum, ownerEmail, ownerModelUrl });
const app = createAccountApp({
  publicBaseUrl,
  identity,
  store,
  workers,
  ownerEmail,
  releasesDir: path.join(root, 'releases'),
});
const host = '127.0.0.1';
const port = Number(process.env.PORT || 18793);
const server = app.listen(port, host, () => console.log('Tokyo account service ready'));
server.requestTimeout = 330000;
server.headersTimeout = 335000;

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  server.close();
  await workers.close();
  store.close();
}
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
