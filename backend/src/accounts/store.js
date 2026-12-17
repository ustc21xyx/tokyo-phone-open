import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createVault, digest, randomToken } from './keys.js';

const LOGIN_AGE = 10 * 60 * 1000;
const SESSION_AGE = 30 * 24 * 60 * 60 * 1000;

function identity(row) {
  return row && { id: row.id, email: row.email, name: row.name };
}

function entry(row) {
  return {
    scope: row.scope,
    key: row.entry_key,
    value: row.value,
    revision: row.revision,
    updated_at: row.updated_at,
  };
}

export function openAccountStore(directory, key, { now = Date.now } = {}) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path.join(directory, 'accounts.db'));
  const vault = createVault(key);
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY,
      google_sub TEXT NOT NULL UNIQUE,
      email TEXT NOT NULL,
      name TEXT NOT NULL,
      created_at INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS login_attempts (
      id TEXT PRIMARY KEY,
      challenge TEXT NOT NULL,
      nonce TEXT NOT NULL,
      oauth_state TEXT UNIQUE,
      oauth_verifier TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      account_id TEXT REFERENCES accounts(id),
      expires_at INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS providers (
      account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      provider TEXT NOT NULL CHECK (provider IN ('model', 'novelai')),
      sealed TEXT NOT NULL,
      PRIMARY KEY (account_id, provider)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS sync_entries (
      account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      scope TEXT NOT NULL,
      entry_key TEXT NOT NULL,
      value TEXT,
      revision INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (account_id, scope, entry_key)
    ) STRICT;
  `);

  function transaction(callback) {
    db.exec('BEGIN IMMEDIATE;');
    try {
      const result = callback();
      db.exec('COMMIT;');
      return result;
    } catch (error) {
      db.exec('ROLLBACK;');
      throw error;
    }
  }

  function issueSession(id) {
    const token = randomToken();
    const expires_at = now() + SESSION_AGE;
    db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(digest(token), id, expires_at);
    const account = identity(db.prepare('SELECT * FROM accounts WHERE id = ?').get(id));
    return { token, expires_at, account };
  }

  return {
    close: () => db.close(),
    accountById(id) {
      return identity(db.prepare('SELECT * FROM accounts WHERE id = ?').get(id));
    },
    listAccounts() {
      return db.prepare('SELECT id, email, name FROM accounts ORDER BY created_at').all();
    },
    // Both login routes verify the Google identity first. Use its stable subject across devices.
    accountForIdentity(google) {
      return transaction(() => {
        const existing = db.prepare('SELECT * FROM accounts WHERE google_sub = ?').get(google.sub);
        if (existing) {
          db.prepare('UPDATE accounts SET email = ?, name = ? WHERE id = ?')
            .run(google.email, google.name, existing.id);
          return { id: existing.id, email: google.email, name: google.name };
        }
        const id = randomUUID();
        db.prepare('INSERT INTO accounts VALUES (?, ?, ?, ?, ?)')
          .run(id, google.sub, google.email, google.name, now());
        return { id, email: google.email, name: google.name };
      });
    },
    beginLogin(challenge) {
      const started = now();
      db.prepare('DELETE FROM login_attempts WHERE expires_at <= ?').run(started);
      db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(started);
      if (db.prepare('SELECT count(*) AS count FROM login_attempts').get().count >= 1000) return null;
      const attempt = { id: randomToken(), nonce: randomToken(), expires_at: started + LOGIN_AGE };
      db.prepare('INSERT INTO login_attempts (id, challenge, nonce, expires_at) VALUES (?, ?, ?, ?)')
        .run(attempt.id, challenge, attempt.nonce, attempt.expires_at);
      return attempt;
    },
    setBrowserState(id, state, verifier) {
      return db.prepare(`
        UPDATE login_attempts SET oauth_state = ?, oauth_verifier = ?
        WHERE id = ? AND status = 'pending' AND oauth_state IS NULL AND expires_at > ?
        RETURNING *
      `).get(state, verifier, id, now());
    },
    lockBrowserAttempt(state) {
      return db.prepare(`
        UPDATE login_attempts SET status = 'verifying'
        WHERE oauth_state = ? AND status = 'pending' AND expires_at > ?
        RETURNING *
      `).get(state, now());
    },
    lockAndroidAttempt(id, challenge) {
      return db.prepare(`
        UPDATE login_attempts SET status = 'verifying'
        WHERE id = ? AND challenge = ? AND status = 'pending' AND expires_at > ?
        RETURNING *
      `).get(id, challenge, now());
    },
    finishLogin(id, accountId) {
      db.prepare(`
        UPDATE login_attempts
        SET account_id = ?, status = ?, oauth_state = NULL, oauth_verifier = NULL
        WHERE id = ? AND status = 'verifying'
      `).run(accountId, accountId ? 'ready' : 'denied', id);
    },
    pollLogin(id, challenge) {
      return transaction(() => {
        const attempt = db.prepare('SELECT * FROM login_attempts WHERE id = ? AND challenge = ? AND expires_at > ?')
          .get(id, challenge, now());
        if (!attempt) return { status: 'expired' };
        if (attempt.status === 'pending' || attempt.status === 'verifying') return { status: 'pending' };
        db.prepare('DELETE FROM login_attempts WHERE id = ?').run(id);
        if (attempt.status === 'denied') return { status: 'denied' };
        return { status: 'ready', ...issueSession(attempt.account_id) };
      });
    },
    sessionAccount(token) {
      return identity(db.prepare(`
        SELECT accounts.* FROM sessions JOIN accounts ON sessions.account_id = accounts.id
        WHERE token_hash = ? AND expires_at > ?
      `).get(digest(token), now()));
    },
    revokeSession(token) {
      db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(digest(token));
    },
    providers(account) {
      const rows = db.prepare('SELECT provider, sealed FROM providers WHERE account_id = ?').all(account);
      return Object.fromEntries(rows.map(row => [row.provider, vault.open(account, row.provider, row.sealed)]));
    },
    saveProvider(account, provider, value) {
      if (value == null) {
        db.prepare('DELETE FROM providers WHERE account_id = ? AND provider = ?').run(account, provider);
      } else {
        db.prepare(`
          INSERT INTO providers VALUES (?, ?, ?)
          ON CONFLICT (account_id, provider) DO UPDATE SET sealed = excluded.sealed
        `).run(account, provider, vault.seal(account, provider, value));
      }
    },
    listSync(account) {
      return db.prepare('SELECT * FROM sync_entries WHERE account_id = ? ORDER BY scope, entry_key')
        .all(account).map(entry);
    },
    saveSync(account, { scope, key: entryKey, value, expectedRevision }) {
      return transaction(() => {
        const existing = db.prepare('SELECT * FROM sync_entries WHERE account_id = ? AND scope = ? AND entry_key = ?')
          .get(account, scope, entryKey);
        if ((existing?.revision || 0) !== expectedRevision) {
          if (existing?.value === value) return { conflict: false, record: entry(existing) };
          return { conflict: true, record: existing ? entry(existing) : null };
        }
        const record = db.prepare(`
          INSERT INTO sync_entries VALUES (?, ?, ?, ?, 1, ?)
          ON CONFLICT(account_id, scope, entry_key)
          DO UPDATE SET value = excluded.value, revision = sync_entries.revision + 1, updated_at = excluded.updated_at
          RETURNING *
        `).get(account, scope, entryKey, value, now());
        return { conflict: false, record: entry(record) };
      });
    },
  };
}
