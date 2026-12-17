import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tokyo-casting-test-'));
process.chdir(tmpDir);
const { initializeWorker, updateProviders } = await import('../src/engine/runtime.js');
initializeWorker({ dataDir: tmpDir });

fs.writeFileSync(
  path.join(tmpDir, 'faceclaim_pool.json'),
  JSON.stringify([
    {
      id: 'fc_t1',
      nai_char_tag: 'alpha_girl (series_a)',
      nai_strip_uc: 'official costume',
      age_range: [19, 20],
      height_cm: 154,
      weight_kg: 44,
      cup_size: 'F',
      bust_cm: 92,
      waist_cm: 56,
      hip_cm: 88,
      hair_eyes_marks: '银白色长直发，红宝石瞳色，佩戴金属细圆框眼镜。',
      body_notes: '娇小丰满沙漏体态，冷白肤色。',
    },
    {
      id: 'fc_t2',
      nai_char_tag: 'beta_lady (series_b)',
      nai_strip_uc: 'official costume',
      age_range: [25, 29],
      height_cm: 172,
      weight_kg: 55,
      cup_size: 'B',
      bust_cm: 82,
      waist_cm: 58,
      hip_cm: 88,
      hair_eyes_marks: '乌黑顺滑高马尾，琥珀金色虹膜。',
      body_notes: '高挑紧致运动线条，小麦色健康肌肤。',
    },
    {
      id: 'fc_t3',
      nai_char_tag: 'gamma_muse (series_c)',
      nai_strip_uc: 'official costume',
      age_range: [24, 28],
      height_cm: 168,
      weight_kg: 56,
      cup_size: 'F',
      bust_cm: 94,
      waist_cm: 60,
      hip_cm: 93,
      hair_eyes_marks: '深酒红色波浪长发，翠绿色虹膜。',
      body_notes: '高挑丰腴曲线，暖白肤色。',
    },
  ]),
  'utf8'
);

const { filterFaceclaimByCupOnly, filterFaceclaimCandidates, pickFaceclaim } = await import('../src/engine/faceclaim_service.js');
const { db, initSchema, setSetting } = await import('../src/engine/db.js');
initSchema();
const { callJsonLlmWithAutoContinue, getCastingModel } = await import('../src/engine/ai_service.js');

test('filterFaceclaimByCupOnly strictly hard-filters standard cup letter while leaving body/vibe untouched', () => {
  const fOnly = filterFaceclaimByCupOnly({ cupSize: 'F', existingCharacters: [] });
  assert.deepEqual(fOnly.candidates.map(c => c.id), ['fc_t1', 'fc_t3']);
  assert.equal(fOnly.allUnused.length, 3);

  const customCupText = filterFaceclaimByCupOnly({ cupSize: '平胸反差', existingCharacters: [] });
  assert.equal(customCupText.candidates.length, 3); // non-letter custom cup text is left for Argon AI judgment
});

test('filterFaceclaimCandidates hard-filters cup and Studio body archetypes accurately', () => {
  const fOnly = filterFaceclaimCandidates({ cupSize: 'F', existingCharacters: [] });
  assert.deepEqual(fOnly.candidates.map(c => c.id), ['fc_t1', 'fc_t3']);

  const petiteBusty = filterFaceclaimCandidates({ bodyType: '娇小反差大胸', existingCharacters: [] });
  assert.deepEqual(petiteBusty.candidates.map(c => c.id), ['fc_t1']);

  const athletic = filterFaceclaimCandidates({ bodyType: '172cm 紧致运动芭蕾感', existingCharacters: [] });
  assert.deepEqual(athletic.candidates.map(c => c.id), ['fc_t2']);
});

test('pickFaceclaim in appearanceOnly random mode ignores persona/age archetypes while keeping explicit visual traits', () => {
  // Pure persona hint ("甜妹学妹") should NOT bias toward young fc_t1 when appearanceOnly=true -> both F-cup entries can be drawn
  const seenIds = new Set();
  for (let i = 0; i < 40; i++) {
    const p = pickFaceclaim({
      cupSize: 'F',
      customHint: '超级粘人撒娇的大一甜妹学妹',
      existingCharacters: [],
      appearanceOnly: true,
    });
    seenIds.add(p.entry.id);
  }
  assert.equal(seenIds.has('fc_t1'), true);
  assert.equal(seenIds.has('fc_t3'), true);

  // Explicit physical trait ("白发眼镜") still matches fc_t1 in appearanceOnly mode
  const vis = pickFaceclaim({
    cupSize: 'F',
    customHint: '白发戴圆框眼镜的高冷毒舌女上司',
    existingCharacters: [],
    appearanceOnly: true,
  });
  assert.equal(vis.entry.id, 'fc_t1');
});

test('getCastingModel defaults to the same model as getProProfileModel', () => {
  setSetting('pro_profile_model', 'aistudio/gemini-4-carbon-hybrid-image-only');
  assert.equal(getCastingModel(), 'aistudio/gemini-4-carbon-hybrid-image-only');

  setSetting('pro_profile_model', 'deepseek/deepseek-chat');
  assert.equal(getCastingModel(), 'deepseek/deepseek-chat');
});

test('callJsonLlmWithAutoContinue seamlessly stitches truncated JSON across PROHIBITED_CONTENT cuts', async t => {
  const http = await import('node:http');
  let callIndex = 0;
  const receivedBodies = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', chunk => { raw += chunk; });
    req.on('end', () => {
      receivedBodies.push(JSON.parse(raw));
      callIndex++;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (callIndex === 1) {
        // Cut off mid-string with PROHIBITED_CONTENT + trailing dangling backslash
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '```json\n{"name":"神崎 凛","backstory":"从小在东京长大，偏爱温柔\\' } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ error: { message: 'PROHIBITED_CONTENT' } })}\n\n`);
        res.end();
      } else if (callIndex === 2) {
        // Continues from exact point (with small 4-char overlap "偏爱温柔") and cuts off again
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '偏爱温柔耳语与拥抱","nsfw_preferences":{"style":"慢热细腻' } }] })}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
      } else {
        // Finishes closing the JSON object
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '投入"},"age":24}' }, finish_reason: 'stop' }] })}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
      }
    });
  });

  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const { port } = server.address();
  updateProviders({ model: { managed: true, baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: 'test-key' } });

  const progressLogs = [];
  const out = await callJsonLlmWithAutoContinue(
    [
      { role: 'system', content: 'output json' },
      { role: 'user', content: 'generate character' },
    ],
    {
      model: 'aistudio/gemini-4-carbon-hybrid-image-only',
      label: '角色人设',
      onProgress: msg => progressLogs.push(msg),
    }
  );

  assert.equal(out.continueCount, 2);
  assert.equal(out.parsed.name, '神崎 凛');
  assert.equal(out.parsed.backstory, '从小在东京长大，偏爱温柔耳语与拥抱');
  assert.equal(out.parsed.nsfw_preferences.style, '慢热细腻投入');
  assert.equal(out.parsed.age, 24);
  assert.equal(progressLogs.length, 2);
  assert.match(progressLogs[0], /自动无缝续写角色人设中/);
  assert.equal(receivedBodies.length, 3);
});
