import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initializeWorker } from '../src/engine/runtime.js';

test('checkModelConnection returns latency, model count, and target model availability', async t => {
  const server = http.createServer((req, res) => {
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'gemini-2.5-pro' }, null, {}, { id: '  ' }, { id: 'gemini-2.5-flash' }] }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  const directory = await mkdtemp(path.join(tmpdir(), 'tokyo-model-conn-test-'));
  initializeWorker({
    dataDir: directory,
    providers: {
      model: { baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: 'test-key', managed: true },
    },
  });
  const { db, initSchema } = await import('../src/engine/db.js');
  initSchema();
  const { checkModelConnection, listAvailableModels } = await import('../src/engine/ai_service.js');
  const { prewarmFullWebp, shutdownWebpWorker } = await import('../src/engine/nai_media.js');

  t.after(async () => {
    shutdownWebpWorker();
    db.close();
    await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });

  const info = await checkModelConnection({ model: 'gemini-2.5-pro' });
  assert.equal(info.ok, true);
  assert.equal(info.model_count, 2);
  assert.equal(info.target_model, 'gemini-2.5-pro');
  assert.equal(info.model_found, true);
  assert.ok(info.latency_ms >= 0);
  assert.deepEqual(await listAvailableModels(), info.sample_models);

  const miss = await checkModelConnection({ model: 'nonexistent-model' });
  assert.equal(miss.ok, true);
  assert.equal(miss.model_found, false);

  // Verify persistent WebP prewarm worker encodes a valid 1x1 PNG to WebP without spawning per-call python3
  const tinyPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64'
  );
  const samplePng = path.join(directory, 'sample.png');
  fs.writeFileSync(samplePng, tinyPng);
  const webpPath = await prewarmFullWebp(samplePng, 'sample.png');
  assert.ok(fs.existsSync(webpPath), 'Expected prewarmed WebP file to exist');
  assert.ok(fs.statSync(webpPath).size > 0);
});
