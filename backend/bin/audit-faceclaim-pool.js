#!/usr/bin/env node
/**
 * Audit faceclaim_pool.json against NovelAI's suggest-tags API (V4.5 + V5).
 * Usage:
 *   node bin/audit-faceclaim-pool.js [path/to/faceclaim_pool.json] [--apply]
 */
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const poolPath = args.find(a => !a.startsWith('--')) || path.join(process.env.TOKYO_DATA_DIR || 'data', 'shared', 'faceclaim_pool.json');

const norm = s => String(s || '').toLowerCase().replace(/_/g, ' ').replace(/\s+/g, ' ').trim();

async function queryTag(model, tag) {
  const url = `https://image.novelai.net/ai/generate-image/suggest-tags?model=${model}&prompt=${encodeURIComponent(tag)}`;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(10000) });
      if (r.status === 429) {
        await new Promise(res => setTimeout(res, 1000 * attempt));
        continue;
      }
      if (!r.ok) return -1;
      const data = await r.json();
      const tags = Array.isArray(data?.tags) ? data.tags : [];
      const exact = tags.find(t => norm(t.tag) === norm(tag));
      return exact ? Number(exact.count) || 0 : 0;
    } catch {
      await new Promise(res => setTimeout(res, 500 * attempt));
    }
  }
  return -1;
}

const pool = JSON.parse(fs.readFileSync(poolPath, 'utf8'));
let cursor = 0;
const unindexed = [];

async function worker() {
  while (true) {
    const idx = cursor++;
    if (idx >= pool.length) break;
    const item = pool[idx];
    if (!item?.nai_char_tag) continue;
    const v5Count = await queryTag('nai-diffusion-5-full', item.nai_char_tag);
    if (v5Count === 0) {
      const v45Count = await queryTag('nai-diffusion-4-5-full', item.nai_char_tag);
      if (v45Count === 0) unindexed.push(item);
    }
  }
}

await Promise.all(Array.from({ length: 10 }, () => worker()));
console.log(`Checked ${pool.length} entries in ${path.resolve(poolPath)}: ${unindexed.length} unindexed in both V4.5 & V5.`);

if (apply && unindexed.length > 0) {
  const backup = `${poolPath}.bak.${Date.now()}`;
  fs.copyFileSync(poolPath, backup);
  const badIds = new Set(unindexed.map(x => x.id));
  for (const item of pool) {
    if (badIds.has(item.id)) {
      item.skip = true;
      item.skip_reason = 'nai_unindexed_v45_v5';
    }
  }
  fs.writeFileSync(poolPath, JSON.stringify(pool, null, 2) + '\n', 'utf8');
  console.log(`Marked ${unindexed.length} entries with skip: true. Backup saved to ${backup}.`);
}
