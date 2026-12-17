import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initializeWorker } from '../src/engine/runtime.js';
import { DEFAULT_WORLD_ORIGIN, parseIsoLocalToWorldMs } from '../src/engine/world_time.js';

test('User and generated world times share calendar validation, including leap days', () => {
  const valid = '2028-02-29T08:29:59';
  const stamp = Date.UTC(2028, 1, 29, 8, 29, 59);
  assert.equal(parseIsoLocalToWorldMs(valid), stamp);
  assert.equal(parseIsoLocalToWorldMs(`出发：${valid} 周二`), null);
  assert.equal(parseIsoLocalToWorldMs(`出发：${valid} 周二`, { embedded: true }), stamp);
  for (const invalid of ['2027-02-29 08:30', '2028-02-30 08:30', '2028-01-01 09:10:60', '2028-12-31 24:00']) {
    assert.equal(parseIsoLocalToWorldMs(invalid, { embedded: true }), null, invalid);
  }
});

test('Historical posts use the same world origin as a fresh or restored clock', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'tokyo-world-clock-'));
  initializeWorker({ dataDir: directory });
  const { db, initSchema, setSetting } = await import('../src/engine/db.js');
  const { getWorldClock } = await import('../src/engine/world_clock.js');
  t.after(async () => {
    db.close();
    await rm(directory, { recursive: true, force: true });
  });

  initSchema();
  const legacyPost = db.prepare("INSERT INTO x_posts (id, author_name, handle, content, created_at) VALUES (?, 'Y', 'y', 'test', ?)");
  const posted = db.prepare('SELECT world_time_ms FROM x_posts WHERE id = ?');
  legacyPost.run('default', 100);
  initSchema();
  assert.equal(posted.get('default').world_time_ms, DEFAULT_WORLD_ORIGIN.anchor_world_ms);

  setSetting('world_origin_clock', { iso_local: '2031-04-05 12:35', speed: 0, weather: '晴' });
  legacyPost.run('origin', 200);
  initSchema();
  assert.equal(posted.get('origin').world_time_ms, Date.UTC(2031, 3, 5, 12, 35));
  assert.equal(getWorldClock().world_ms, posted.get('origin').world_time_ms);
  assert.equal(posted.get('default').world_time_ms, DEFAULT_WORLD_ORIGIN.anchor_world_ms);
});
