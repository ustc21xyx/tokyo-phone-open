import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { openAccountStore } from '../src/accounts/store.js';
import { stageLegacyImport } from '../src/accounts/legacy-import.js';

process.umask(0o077);
const root = path.resolve(process.env.TOKYO_DATA_DIR || 'data');
const [command, ...args] = process.argv.slice(2);
const key = Buffer.from(process.env.TOKYO_SECRETS_KEY || '', 'base64');

async function run() {
  if (command === 'import' && args.length === 1) {
    const temporary = await fs.mkdtemp(path.join(tmpdir(), 'tokyo-import-check-'));
    try {
      console.log(JSON.stringify(await stageLegacyImport(args[0], path.join(temporary, 'world')), null, 2));
    } finally {
      await fs.rm(temporary, { recursive: true, force: true });
    }
    return;
  }

  const store = openAccountStore(root, key);
  try {
    if (command === 'accounts' && args.length === 0) {
      console.table(store.listAccounts());
      return;
    }
    if (command === 'import' && args.length === 3 && args[2] === '--apply') {
      const [legacy, accountId] = args;
      const owner = process.env.TOKYO_OWNER_EMAIL?.trim().toLowerCase();
      const account = store.accountById(accountId);
      if (!owner || !account || account.email !== owner) {
        throw new Error('The verified account must match TOKYO_OWNER_EMAIL');
      }
      const directory = path.join(root, 'workspaces');
      await fs.mkdir(directory, { recursive: true, mode: 0o700 });
      const destination = path.join(directory, account.id);
      try {
        await fs.lstat(destination);
        throw new Error('The target workspace already exists; import requires an unused account workspace');
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      const staging = path.join(directory, '.import-' + randomUUID());
      const summary = await stageLegacyImport(legacy, staging);
      try {
        await fs.writeFile(path.join(staging, '.legacy-imported'), '', { mode: 0o600, flag: 'wx' });
        await fs.rename(staging, destination);
      } catch (error) {
        await fs.rm(staging, { recursive: true, force: true });
        throw error;
      }
      console.log(JSON.stringify(summary, null, 2));
      return;
    }
    throw new Error('Use accounts, import LEGACY_DATA_DIR, or import LEGACY_DATA_DIR ACCOUNT_ID --apply');
  } finally {
    store.close();
  }
}

try { await run(); }
catch (error) { console.error(error.message); process.exitCode = 1; }
