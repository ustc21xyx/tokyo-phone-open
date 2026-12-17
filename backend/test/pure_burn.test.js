import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tokyo-pure-burn-test-'));
process.chdir(tmpDir);

const { initializeWorker } = await import('../src/engine/runtime.js');
initializeWorker({ dataDir: tmpDir });
const { db, getCharacter, initSchema, setSetting, upsertCharacter } = await import('../src/engine/db.js');
initSchema();
setSetting('pure_initial_seeded', true);

const { getWorldClock, updateWorldClock } = await import('../src/engine/memory_service.js');
const { formatPureBurnRemainingLabel, listPureBeacons, parsePureBurnDurationMs } = await import('../src/engine/pure_service.js');

test('Pure beacons dynamically tick down with world clock, delete expired unmatched beacons & orphan stubs, and archive matched beacons', () => {
  assert.equal(parsePureBurnDurationMs('01:45 后焚毁'), 105 * 60 * 1000);
  assert.equal(formatPureBurnRemainingLabel(75 * 60 * 1000), '01:15 后焚毁');

  const startMs = Date.UTC(2026, 10, 1, 22, 0, 0);
  updateWorldClock({ set_world_ms: startMs, speed: 0 });

  // 1) Untouched Pure stub + unmatched beacon expiring in 60 min
  upsertCharacter({
    id: 'char_pure_orphan1',
    name: '雾岛美咲',
    age: 24,
    source: 'ambient',
    line_unlocked: false,
    is_locked: false,
    apps_enabled: { pure: true },
  });
  db.prepare(
    `INSERT INTO pure_beacons (id, character_id, alias, craving_text, matched, expires_label, expires_world_ms, burned, created_at)
     VALUES ('pure_u1', 'char_pure_orphan1', '雨夜微醺', '想找人喝一杯', 0, '01:00 后焚毁', ?, 0, ?)`
  ).run(startMs + 60 * 60 * 1000, Date.now());

  // 2) Matched character + matched beacon expiring in 90 min
  upsertCharacter({
    id: 'char_pure_matched1',
    name: '白石玲奈',
    age: 25,
    source: 'ambient',
    line_unlocked: true,
    is_locked: true,
    apps_enabled: { line: true, pure: true },
  });
  db.prepare(
    `INSERT INTO pure_beacons (id, character_id, alias, craving_text, matched, expires_label, expires_world_ms, burned, created_at)
     VALUES ('pure_m1', 'char_pure_matched1', '银座丝绒夜', '今晚不想一个人', 1, '01:30 后焚毁', ?, 0, ?)`
  ).run(startMs + 90 * 60 * 1000, Date.now());

  // Advance 30 minutes -> both still active with live reduced countdown!
  updateWorldClock({ add_minutes: 30 });
  const feed30 = listPureBeacons({});
  assert.equal(feed30.beacons.length, 2);
  assert.equal(feed30.unmatched_count, 1);
  assert.equal(feed30.beacons.find(b => b.id === 'pure_u1')?.expires_label, '00:30 后焚毁');
  assert.equal(feed30.beacons.find(b => b.id === 'pure_m1')?.expires_label, '01:00 后焚毁');

  // Advance another 40 minutes (total +70m) -> pure_u1 burns & orphan stub is cleaned; pure_m1 has 20m left
  updateWorldClock({ add_minutes: 40 });
  const feed70 = listPureBeacons({});
  assert.equal(feed70.beacons.length, 1);
  assert.equal(feed70.beacons[0].id, 'pure_m1');
  assert.equal(feed70.beacons[0].expires_label, '00:20 后焚毁');
  assert.equal(getCharacter('char_pure_orphan1'), null); // untouched Pure stub freed!

  // Advance another 30 minutes (total +100m) -> pure_m1 also leaves main feed, but remains in personal archive & pure_aliases!
  updateWorldClock({ add_minutes: 30 });
  const feed100 = listPureBeacons({});
  assert.equal(feed100.beacons.length, 0);
  assert.equal(feed100.unmatched_count, 0);

  const personalArchive = listPureBeacons({ charId: 'char_pure_matched1' });
  assert.equal(personalArchive.beacons.length, 1);
  assert.equal(personalArchive.beacons[0].burned, true);
  assert.equal(personalArchive.beacons[0].expires_label, '已焚毁');
  assert.deepEqual(getCharacter('char_pure_matched1')?.pure_aliases, ['银座丝绒夜']);
});
