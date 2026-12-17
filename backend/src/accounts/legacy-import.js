import { backup, DatabaseSync } from 'node:sqlite';
import fs from 'node:fs/promises';
import path from 'node:path';

const worldDb = 'tokyo_phone.db';
const settingsFiles = ['faceclaim_pool.json', 'st_offline_preset.json'];
const namePattern = /^[A-Za-z0-9_.-]+$/;

function quote(identifier) {
  return '"' + identifier.replaceAll('"', '""') + '"';
}

function tables(db) {
  return new Map(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all().map(({ name }) => [name, new Set(db.prepare(`PRAGMA table_info(${quote(name)})`).all().map(column => column.name))]));
}

function parseList(raw) {
  try {
    const value = JSON.parse(raw);
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

function normalizeTag(value) {
  return String(value || '').trim().toLowerCase();
}

async function copyDatabase(source, destination) {
  const info = await fs.lstat(source);
  if (!info.isFile()) throw new Error('Legacy database must be a regular file');
  const reader = new DatabaseSync(source, { readOnly: true });
  try {
    await backup(reader, destination);
  } finally {
    reader.close();
  }
}

function cleanDatabase(filename, tags, media) {
  const db = new DatabaseSync(filename);
  try {
    const schema = tables(db);
    const characterColumns = schema.get('characters');
    if (!characterColumns?.has('id')) throw new Error('Legacy database is missing characters');
    const field = (name) => characterColumns.has(name) ? quote(name) : "''";
    const source = db.prepare(`
      SELECT id, ${field('cast_pack')} AS cast_pack, ${field('nai_faceclaim_tag')} AS faceclaim FROM characters
    `).all();
    const keep = new Set();
    let wuwa = 0;
    let derivatives = 0;
    for (const row of source) {
      const isWuwa = row.cast_pack === 'wuwa' || row.id.startsWith('char_wuwa_');
      if (isWuwa) wuwa++;
      else if (tags.has(normalizeTag(row.faceclaim))) derivatives++;
      else continue;
      keep.add(row.id);
    }
    const discard = new Set(source.filter(row => !keep.has(row.id)).map(row => row.id));

    db.exec('PRAGMA foreign_keys = ON; BEGIN IMMEDIATE;');
    try {
      const deleteCharacter = db.prepare('DELETE FROM characters WHERE id = ?');
      const nonForeignTables = ['x_posts', 'x_comments', 'media_items'];
      for (const id of discard) {
        for (const table of nonForeignTables) {
          if (schema.get(table)?.has('character_id')) {
            db.prepare(`DELETE FROM ${quote(table)} WHERE character_id = ?`).run(id);
          }
        }
        deleteCharacter.run(id);
      }
      for (const [table, column] of [['offline_sessions', 'character_ids'], ['phub_videos', 'co_character_ids']]) {
        if (!schema.get(table)?.has(column)) continue;
        for (const row of db.prepare(`SELECT id, ${quote(column)} AS ids FROM ${quote(table)}`).all()) {
          const previous = parseList(row.ids);
          const updated = previous.filter(id => !discard.has(id));
          if (updated.length === previous.length) continue;
          if (table === 'offline_sessions' && !updated.length) {
            db.prepare('DELETE FROM offline_sessions WHERE id = ?').run(row.id);
          } else {
            db.prepare(`UPDATE ${quote(table)} SET ${quote(column)} = ? WHERE id = ?`)
              .run(JSON.stringify(updated), row.id);
          }
        }
      }
      if (schema.has('settings')) {
        const erase = db.prepare('DELETE FROM settings WHERE key = ?');
        for (const row of db.prepare('SELECT key FROM settings').all()) {
          if (/(?:api[_-]?key|api[_-]?token|novelai[_-]?token|nai[_-]?token|app[_-]?token|client[_-]?secret)/i.test(row.key)) {
            erase.run(row.key);
          }
        }
      }
      db.exec('COMMIT;');
    } catch (error) {
      db.exec('ROLLBACK;');
      throw error;
    }
    for (const table of schema.keys()) {
      for (const row of db.prepare(`SELECT * FROM ${quote(table)}`).iterate()) {
        for (const value of Object.values(row)) {
          if (typeof value !== 'string' || !value.includes('/media/')) continue;
          for (const match of value.matchAll(/\/media\/([A-Za-z0-9_.-]+)/g)) {
            if (match[1] !== '.' && match[1] !== '..') media.add(match[1]);
          }
        }
      }
    }
    const count = (table) => schema.has(table) ? db.prepare(`SELECT count(*) AS total FROM ${quote(table)}`).get().total : 0;
    db.exec('PRAGMA wal_checkpoint(TRUNCATE); VACUUM;');
    return {
      wuwa,
      derivatives,
      dropped: discard.size,
      characters_count: keep.size,
      line_messages_count: count('line_messages'),
      bookings_count: count('velvet_bookings'),
    };
  } finally {
    db.close();
  }
}

async function maybeList(directory) {
  try { return await fs.readdir(directory, { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
}

async function copyRegular(source, destination, required = false) {
  let info;
  try { info = await fs.lstat(source); }
  catch (error) { if (error.code === 'ENOENT' && !required) return false; throw error; }
  if (!info.isFile()) throw new Error('Legacy import encountered a non-regular file');
  await fs.copyFile(source, destination);
  return true;
}

export async function stageLegacyImport(legacy, destination) {
  const source = await fs.realpath(legacy);
  const target = path.resolve(destination);
  if (target === source || target.startsWith(source + path.sep)) throw new Error('Choose a separate migration directory');
  await fs.mkdir(target, { mode: 0o700 });

  try {
    const poolFile = path.join(source, 'faceclaim_pool.json');
    await copyRegular(poolFile, path.join(target, 'faceclaim_pool.json'), true);
    const pool = JSON.parse(await fs.readFile(path.join(target, 'faceclaim_pool.json'), 'utf8'));
    const poolEntries = Array.isArray(pool) ? pool : (pool.entries || pool.characters);
    if (!Array.isArray(poolEntries) || poolEntries.length === 0) throw new Error('Legacy faceclaim pool was not recognized');
    const tags = new Set(poolEntries.map(item => normalizeTag(item.nai_char_tag)).filter(Boolean));
    if (!tags.size) throw new Error('Legacy faceclaim pool contains no importable tags');
    for (const name of settingsFiles) {
      if (name !== 'faceclaim_pool.json') await copyRegular(path.join(source, name), path.join(target, name));
    }

    const media = new Set();
    await copyDatabase(path.join(source, worldDb), path.join(target, worldDb));
    const retained = cleanDatabase(path.join(target, worldDb), tags, media);
    const savedFrom = path.join(source, 'saves');
    const savedTo = path.join(target, 'saves');
    await fs.mkdir(savedTo, { mode: 0o700 });
    let snapshots = 0;
    for (const item of await maybeList(savedFrom)) {
      if (!item.isFile() || !/^[A-Za-z0-9_-]+\.db$/.test(item.name)) continue;
      const name = path.join(savedTo, item.name);
      const metadataName = item.name.replace(/\.db$/, '.json');
      const originalMeta = path.join(savedFrom, metadataName);
      const metaTarget = path.join(savedTo, metadataName);
      if (!await copyRegular(originalMeta, metaTarget)) continue;
      await copyDatabase(path.join(savedFrom, item.name), name);
      const stats = cleanDatabase(name, tags, media);
      const metadata = JSON.parse(await fs.readFile(metaTarget, 'utf8'));
      await fs.writeFile(metaTarget, JSON.stringify({ ...metadata, ...stats }, null, 2), { mode: 0o600 });
      snapshots++;
    }

    await fs.mkdir(path.join(target, 'media'), { mode: 0o700 });
    let mediaFiles = 0;
    for (const file of media) {
      if (!namePattern.test(file)) continue;
      if (await copyRegular(path.join(source, 'media', file), path.join(target, 'media', file))) mediaFiles++;
    }
    return { ...retained, poolEntries: poolEntries.length, snapshots, mediaFiles };
  } catch (error) {
    await fs.rm(target, { recursive: true, force: true });
    throw error;
  }
}
