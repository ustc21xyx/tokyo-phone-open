import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initializeWorker } from '../src/engine/runtime.js';
import {
  DEFAULT_NAI_NEGATIVE_PROMPT,
  DEFAULT_NAI_STYLE_PREFIX,
  DEFAULT_NAI_V45_NEGATIVE_PROMPT,
  DEFAULT_NAI_V45_STYLE_PREFIX,
} from '../src/engine/drawing-config.js';

test('the selected model and editable illustrator string reach the NovelAI request', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'tokyo-drawing-test-'));
  initializeWorker({ dataDir: directory, providers: { novelai: { token: 'fixture-novelai-key' } } });
  const { db, initSchema, setSetting } = await import('../src/engine/db.js');
  initSchema();
  const { generateNaiImageDirect } = await import('../src/engine/nai_service.js');
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (_url, options) => {
    calls.push(JSON.parse(options.body));
    // Capture the payload without using a real drawing provider or account.
    return new Response(null, { status: 400 });
  };
  t.after(async () => {
    globalThis.fetch = originalFetch;
    db.close();
    await rm(directory, { recursive: true, force: true });
  });
  await assert.rejects(generateNaiImageDirect({ prompt: 'city at dusk', effort: 'high' }), /HTTP 400/);
  assert.equal(calls[0].model, 'nai-diffusion-5-full');
  assert.equal(calls[0].parameters.params_version, 4);
  assert.ok(calls[0].input.startsWith(DEFAULT_NAI_STYLE_PREFIX.slice(0, 60)));
  assert.match(calls[0].parameters.negative_prompt, /^nsfw\b/);
  await assert.rejects(generateNaiImageDirect({ prompt: 'city at dusk', effort: 'high', nsfw: true }), /HTTP 400/);
  assert.match(calls[1].parameters.negative_prompt, /^nsfw\b/);
  await assert.rejects(
    generateNaiImageDirect({
      prompt: '2girls, cafe table',
      characterPrompts: [
        { prompt: 'girl, pink hair, cardigan, 1.25::huge breasts::', uc: '', center: { x: 0.34, y: 0.52 }, enabled: true },
        { prompt: 'girl, twin tails, sweater, 1.05::huge breasts::', uc: '', center: { x: 0.66, y: 0.52 }, enabled: true },
      ],
      useCoords: true,
    }),
    /HTTP 400/
  );
  assert.match(calls[2].parameters.v4_prompt.caption.char_captions[0].char_caption, /-0\.9::cleavage::$/);
  assert.match(calls[2].parameters.v4_prompt.caption.char_captions[1].char_caption, /-0\.9::cleavage::$/);
  setSetting('nai_model', 'v4.5');
  await assert.rejects(generateNaiImageDirect({ prompt: 'city at dusk' }), /HTTP 400/);
  assert.equal(calls[3].model, 'nai-diffusion-4-5-full');
  assert.equal(calls[3].parameters.params_version, 3);
  assert.equal(calls[3].parameters.steps, 28);
  assert.equal(calls[3].parameters.scale, 5.2);
  assert.equal(calls[3].parameters.cfg_rescale, 0.3);
  assert.ok(calls[3].input.startsWith(DEFAULT_NAI_V45_STYLE_PREFIX.slice(0, 60)));
  assert.ok(calls[3].parameters.negative_prompt.startsWith(DEFAULT_NAI_V45_NEGATIVE_PROMPT.slice(0, 60)));

  setSetting('nai_style_prefix', 'custom line art');
  await assert.rejects(generateNaiImageDirect({ prompt: 'city at dusk' }), /HTTP 400/);
  assert.equal(calls[4].model, 'nai-diffusion-4-5-full');
  assert.equal(calls[4].parameters.params_version, 3);
  assert.equal(calls[4].parameters.straight_alpha, undefined);
  assert.equal(calls[4].parameters.v4_prompt.caption.base_caption, 'custom line art, city at dusk');

  // A user-supplied zero must not become a nonzero default or a serialized NaN.
  setSetting('nai_v45_cfg_rescale', 'not-a-number');
  setSetting('nai_v45_negative_prompt', '');
  await assert.rejects(generateNaiImageDirect({ prompt: 'evening clouds' }), /HTTP 400/);
  assert.equal(calls.at(-1).parameters.cfg_rescale, 0.3);
  assert.ok(!calls.at(-1).parameters.negative_prompt.startsWith(DEFAULT_NAI_V45_NEGATIVE_PROMPT.slice(0, 60)));

  setSetting('nai_model', 'v5');
  setSetting('nai_cfg_rescale_high', 0);
  setSetting('nai_steps_high', 26);
  setSetting('nai_v5_style_prefix', '');
  await assert.rejects(generateNaiImageDirect({ prompt: 'evening clouds', effort: 'high' }), /HTTP 400/);
  assert.equal(calls.at(-1).parameters.cfg_rescale, 0);
  assert.equal(calls.at(-1).parameters.steps, 26);
  assert.equal(calls.at(-1).input, 'evening clouds');

  // Simulate a legacy save: an unqualified prompt must follow its original model.
  const { saveSettings, effectiveSettings } = await import('../src/engine/settings.js');
  setSetting('nai_model', 'v4.5');
  const switched = saveSettings({ nai_model: 'v5' });
  assert.equal(switched.nai_style_prefix, '');
  assert.equal(switched.nai_v45_style_prefix, 'custom line art');
  db.exec(`CREATE TEMP TRIGGER simulate_failed_update BEFORE INSERT ON settings
    WHEN NEW.key = 'nai_v45_style_prefix' BEGIN SELECT RAISE(FAIL, 'test write interrupted'); END`);
  assert.throws(() => saveSettings({ nai_model: 'v4.5', nai_v45_style_prefix: 'changed' }), /test write interrupted/);
  db.exec('DROP TRIGGER simulate_failed_update');
  assert.equal(effectiveSettings().nai_model, 'v5');
  assert.equal(effectiveSettings().nai_v45_style_prefix, 'custom line art');

  const { sanitizeCharacterIdentityTags, buildInstantNativeV5Plan, compileNativeV5Scene } = await import('../src/engine/nai_service.js');
  const { upsertCharacter, getCharacter } = await import('../src/engine/db.js');
  const { executeWorldBlueprint } = await import('../src/engine/world_agent_service.js');

  // 1) Base appearance controlled purely by character tag (zero hardcoded Chinese regex overrides, e.g. Selena gradient hair never turns "white hair")
  const selenaChar = {
    id: 'char_test_selena',
    name: '早川凛音',
    cup_size: 'C',
    nai_faceclaim_tag: 'selena (punishing: gray raven)',
    nai_faceclaim_uc: 'official costume, weapon, flute',
    nai_identity_tags: '1girl, 20yo woman',
    hair_eyes_marks: '浅蓝灰色与冷白色渐变的柔顺长卷发，虹膜呈清澈的湖蓝色。',
    body_notes: '象牙白细腻肌肤',
    nai_outfit_everyday: 'tailored silk blouse, pleated skirt',
  };
  assert.equal(sanitizeCharacterIdentityTags(selenaChar.nai_identity_tags, selenaChar.nai_faceclaim_tag), '');

  const avatarPlan = buildInstantNativeV5Plan({
    character: selenaChar,
    outfitMode: 'everyday',
    sceneTags: 'upper body, looking at viewer',
    cast: ['self'],
  });
  const avatarCompiled = compileNativeV5Scene(avatarPlan, selenaChar);
  assert.match(avatarCompiled.basePrompt, /selena \(punishing: gray raven\)/);
  assert.doesNotMatch(avatarCompiled.basePrompt, /\bwhite hair\b/);
  assert.doesNotMatch(avatarCompiled.basePrompt, /\b20yo woman\b/);

  // 2) Temporary / situational appearance changes at draw time pass straight through scene_tags without regex stripping
  const situationalPlan = buildInstantNativeV5Plan({
    character: selenaChar,
    outfitMode: 'custom',
    sceneTags: 'high ponytail, wet hair, purple eyes, colored contacts, white bath towel, mirror selfie',
    cast: ['self'],
  });
  const situationalCompiled = compileNativeV5Scene(situationalPlan, selenaChar);
  assert.match(situationalCompiled.basePrompt, /selena \(punishing: gray raven\)/);
  assert.match(situationalCompiled.basePrompt, /high ponytail/);
  assert.match(situationalCompiled.basePrompt, /wet hair/);
  assert.match(situationalCompiled.basePrompt, /purple eyes/);
  assert.match(situationalCompiled.basePrompt, /colored contacts/);

  // 3) Permanent / baseline special appearance updated via AI Scriptwriter (`nai_identity_tags`)
  upsertCharacter(selenaChar);
  await executeWorldBlueprint({
    character_updates: [
      {
        character_id: selenaChar.id,
        name: selenaChar.name,
        summary: '常态剪短发并常戴黑框眼镜',
        patch: {
          nai_identity_tags: 'short hair, black-framed eyewear',
        },
      },
    ],
  });
  const updatedSelena = getCharacter(selenaChar.id);
  assert.equal(updatedSelena.nai_identity_tags, 'short hair, black-framed eyewear');

  const customBaselinePlan = buildInstantNativeV5Plan({
    character: updatedSelena,
    outfitMode: 'everyday',
    sceneTags: 'upper body, looking at viewer',
    cast: ['self'],
  });
  const customBaselineCompiled = compileNativeV5Scene(customBaselinePlan, updatedSelena);
  assert.match(customBaselineCompiled.basePrompt, /selena \(punishing: gray raven\), short hair, black-framed eyewear/);

  // Clearing permanent special appearance back to default faceclaim look via "CLEAR"
  await executeWorldBlueprint({
    character_updates: [
      {
        character_id: selenaChar.id,
        patch: { nai_identity_tags: 'CLEAR' },
      },
    ],
  });
  assert.equal(getCharacter(selenaChar.id).nai_identity_tags, '');

  // 4) Non-faceclaim OC with explicit eye tags still drops open-eye color when `eyes closed` is in scene_tags
  const mockChar = {
    id: 'char_test_clara',
    name: '克拉拉·霍夫曼',
    cup_size: 'H',
    nai_faceclaim_tag: '',
    nai_faceclaim_uc: '',
    nai_identity_tags: 'platinum blonde hair, very long hair, green eyes',
    nai_outfit_everyday: 'tailored silk blazer, pencil skirt',
  };
  const closedEyesPlan = buildInstantNativeV5Plan({
    character: mockChar,
    outfitMode: 'everyday',
    sceneTags: 'eyes closed, resting head on shoulder',
    cast: ['self'],
  });
  const closedEyesCompiled = compileNativeV5Scene(closedEyesPlan, mockChar);
  assert.doesNotMatch(closedEyesCompiled.basePrompt, /green eyes/);
  assert.match(closedEyesCompiled.basePrompt, /eyes closed/);

  // Multi-word "breasts" noun preservation in cup calibration + preserving shared room tags when cast has explicit detail
  const handGuidePlan = buildInstantNativeV5Plan({
    character: mockChar,
    outfitMode: 'custom',
    sceneTags: 'pov, cozy apartment at night, warm lamp glow',
    cast: ['克拉拉·霍夫曼: nude, guiding viewer hand to her large breasts'],
    includeNsfw: true,
    forcePov: true,
  });
  const handGuideCompiled = compileNativeV5Scene(handGuidePlan, mockChar);
  assert.match(handGuideCompiled.basePrompt, /guiding viewer hand to her breasts/);
  assert.match(handGuideCompiled.basePrompt, /cozy apartment at night/);

  const { canonicalizeFaceclaimKey, extractCanonicalSeriesTags } = await import('../src/engine/faceclaim_service.js');
  assert.equal(canonicalizeFaceclaimKey('the shorekeeper (wuthering waves)'), 'shorekeeper (wuthering waves)');
  assert.equal(canonicalizeFaceclaimKey('zanni_(wuthering_waves)'), 'zani (wuthering waves)');
  assert.equal(canonicalizeFaceclaimKey('rover (wuthering waves)'), 'female rover (wuthering waves)');
  assert.deepEqual(
    extractCanonicalSeriesTags('1girl, the shorekeeper (wuthering waves), alternate costume'),
    ['shorekeeper (wuthering waves)']
  );
});
