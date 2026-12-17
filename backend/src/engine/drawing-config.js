export const DEFAULT_NAI_STYLE_PREFIX = "1.5::semi-realistic anime::,1.35::cinematic illustration::, year 2025, year 2026, 100-layer, 1.2::artist:kurono_mitsuki::,1.1::artist:ahonoko::,0.7::artist:ogipote::,::artist:inoitoh::,1.2::artist:zhiyan_li::,1.05::artist:boninit::,0.75::artist:kyokucho::,0.7::artist:xiujia_yihuizi::,0.58::artist:nixeu::,::artist:da_mao_banlangen::,0.9::artist:inoue_kiyoshirou::,0.7::artist:ogre_(illustogre)::, canvas (medium),::oekaki::,::illustration::,1.4::blender (medium)::, 1.1::clean lineart, sharp lineart, ultra fine lineart, delicate linework, detailed linework, variable line weight::, 1.2::masterpiece, best quality, amazing quality, very aesthetic::,{ultra-detailed, absurdres},::detailed face, perfect face::, 1.4::detailed skin, realistic skin texture, natural skin texture, smooth skin::, soft skin glow,::soft shading, gentle shading::,0.3::glowing, rim lighting::, {{depthness, enhanced visuals, depth of field}}, [dynamic perspective, dynamic angle, dynamic pose], -1.1::flat color::,-1.5::3D face, realistic face::, -0.9::cleavage::,";

export const DEFAULT_NAI_NEGATIVE_PROMPT = "nsfw, lowres, artistic error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, dithering, halftone, screentone, multiple views, logo, too many watermarks, negative space, blank page, bad anatomy, bad proportions, bad hands, extra fingers, missing fingers, fused fingers, too many fingers, fewer fingers, poorly drawn hands, bad feet, extra toes, missing toes, fused toes, poorly drawn feet, extra limbs, missing limbs, fused limbs, malformed limbs, disconnected limbs, low detail, blurry, flat face, simple face, round childish face, overly wide face, square jaw, large nose, thick lips, chibi, cartoonish proportions, western comic style, american cartoon, flat eyes, empty eyes, triangle nose, dot nose, button nose, flat nose, pig nose, disproportional philtrum, out of focus, low sharpness, compression artifacts, buck teeth, Big Mouth, noise, deformed face, poorly drawn face, asymmetrical eyes, blurry face, bad face, distorted face, mutated face, extra eyes, cross-eyed, neck abnormality, long neck, plastic skin, doll-like skin, oily skin, shiny skin, glossy skin, photorealistic, 3D, 3D render, plastic hair, synthetic hair, wig, unnatural hair, waxy skin, airbrushed, muted colors, pale colors, flat colors, desaturated, washed out, dull colors, grayscale, monochrome, sepia, overexposed, blown highlights, harsh lighting, oversaturated, fluorescent colors, neon colors, flat lighting, subsurface scattering error, messy lineart, sketch lines, noisy lines, rough sketch, artist:nameo_(judgemasterkou), artist:gaoo_(frpjx283), artist:kanon_(kurogane_knights), artist:mizuki_hitoshi, multiple phones, two phones, holding two phones, animal ears, fox ears, cat ears, wolf ears, dog ears, horse ears, rabbit ears, kemonomimi_mode, tail, fox tail, cat tail, wolf tail, demon tail, horns, demon horns, dragon horns, antlers, wings, angel wings, demon wings, bat wings, halo, pointy ears, elf, monster girl, mechanical parts, robot joints";

export const DEFAULT_NAI_V45_STYLE_PREFIX = "2::masterpiece, very aesthetic, best quality, absurdres, newest::, 1.55::ie_(raarami)::,1.4::xiaoluo_xl::,1.3::omone_hokoma_agm::,1.2::ratatatat74 ::, 1.15::misaka_12003-gou::,::hntbk_333 ::,0.9::kuook::,0.8::zer0.zer0 ::,0.7::zynxy::, 0.6::shexyo::,0.5::rororo::,oni-noboru,0.5::alp::,ogipote, -6::artist collaboration::, year2024, year2025, ::detailed skin, realistic rendering, detailed textures, intricate details::, 0.9::depth of field, sharp focus, location::, 0.5::chiaroscuro::,{clean lines}, {beautiful detailed eyes, perfect anatomy},";

export const DEFAULT_NAI_V45_NEGATIVE_PROMPT = "lowres, worst quality, low quality, bad quality, normal quality, jpeg artifacts, compression artifacts, blurry, out of focus, motion blur, depth of field, scan artifacts, unfinished, incomplete, upscaled, interpolated, text, logo, watermark, signature, username, bad anatomy, distorted anatomy, anatomical errors, bad proportions, bad limb, bad legs, bad feet, bad hands, mutated hands, extra fingers, missing fingers, fused fingers, extra limbs, missing limbs, amputee, mutation, deformed, disfigured, fused body, deformed face, asymmetrical face, deformed eyes, bad eyes, blank eyes, cloudy eyes, cross-eyed, lazy eye, uneven eyes, low detail eyes, unnatural pupils, unnatural hair, messy hair, oily skin, messy lines, sketch lines, rough lines, style mix, xinzoruo, milkpanda, artist collaboration, mixed styles, inconsistent style, conflicting styles, cropped, bad composition, distorted composition, bad perspective, multiple views, split screen, animation error, chromatic aberration, film grain, vertical banding, moire pattern, halftone, dithering, screentones, monochrome, greyscale, variant set, large variant set, character sheet, turnaround, reference sheet, comic, toon, oekaki, chibi, dated, 1990s (style), big anal, neck abnormality, long neck, shy, blush, sweat, 2::extra characters::,";

export const DEFAULT_NAI_V45_PARAMS = {
  steps: 28,
  scale: 5.2,
  cfgRescale: 0.3,
};

export const DEFAULT_DRAWING_MODEL = 'v5';
export const DRAWING_MODELS = new Set(['v5', 'v4.5']);

export function defaultStyleForModel(model) {
  return model === 'v4.5' ? DEFAULT_NAI_V45_STYLE_PREFIX : DEFAULT_NAI_STYLE_PREFIX;
}

export function defaultNegativeForModel(model) {
  return model === 'v4.5' ? DEFAULT_NAI_V45_NEGATIVE_PROMPT : DEFAULT_NAI_NEGATIVE_PROMPT;
}

export function drawingModelId(model, highEffort) {
  if (model === 'v4.5') return 'nai-diffusion-4-5-full';
  return highEffort ? 'nai-diffusion-5-full' : 'nai-diffusion-5-full-medium';
}

const PROMPTS = [
  ['style_prefix', defaultStyleForModel],
  ['negative_prompt', defaultNegativeForModel],
];
const promptKey = (model, name) => `nai_${model.replace('.', '')}_${name}`;
const MAX_PROMPT_LENGTH = 12_000;
const PARAMS = {
  nai_scale: [6.5, positive],
  nai_steps_high: [23, steps],
  nai_steps_medium: [14, steps],
  nai_cfg_rescale_high: [0.1, rescale],
  nai_v45_scale: [DEFAULT_NAI_V45_PARAMS.scale, positive],
  nai_v45_steps: [DEFAULT_NAI_V45_PARAMS.steps, steps],
  nai_v45_cfg_rescale: [DEFAULT_NAI_V45_PARAMS.cfgRescale, rescale],
};

function positive(n) { return Number.isFinite(n) && n > 0; }
function steps(n) { return Number.isSafeInteger(n) && n > 0; }
function rescale(n) { return Number.isFinite(n) && n >= 0; }

function numberValue(value) {
  if (typeof value === 'number') return value;
  return typeof value === 'string' && value.trim() ? Number(value) : NaN;
}

// This is the only resolver for both the settings response and the image request.
// An explicitly empty string is meaningful; only missing settings use defaults.
export function drawingSettings(raw) {
  const active = DRAWING_MODELS.has(raw.nai_model) ? raw.nai_model : DEFAULT_DRAWING_MODEL;
  const result = {
    nai_model: active,
    nai_effort: String(raw.nai_effort).toLowerCase() === 'high' ? 'high' : 'medium',
    nai_use_style: raw.nai_use_style !== false,
  };
  for (const [key, [fallback, valid]] of Object.entries(PARAMS)) {
    const n = numberValue(raw[key]);
    result[key] = valid(n) ? n : fallback;
  }
  for (const [name, defaultFor] of PROMPTS) {
    const alias = `nai_${name}`;
    const legacy = raw[alias];
    for (const model of DRAWING_MODELS) {
      const key = promptKey(model, name);
      const fallback = defaultFor(model);
      // Some old clients sent the other model's default while switching models.
      const useLegacy = model === active && typeof legacy === 'string' &&
        ![...DRAWING_MODELS].some(other => other !== model && legacy.trim() === defaultFor(other).trim());
      result[`default_${key}`] = fallback;
      result[key] = typeof raw[key] === 'string' ? raw[key] : useLegacy ? legacy : fallback;
    }
    result[alias] = result[promptKey(active, name)];
  }
  return result;
}

export function drawingSettingsPatch(raw, body) {
  const patch = {};
  const before = drawingSettings(raw);
  const previous = before.nai_model;
  if (Object.hasOwn(body, 'nai_model')) {
    if (!DRAWING_MODELS.has(body.nai_model)) throw new RangeError('请选择 V5 或 V4.5 Full');
    patch.nai_model = body.nai_model;
  }
  const active = patch.nai_model ?? previous;
  const switched = active !== previous;
  for (const key of ['nai_scale', 'nai_steps_high', 'nai_cfg_rescale_high']) {
    if (!Object.hasOwn(body, key)) continue;
    const value = numberValue(body[key]);
    if (!PARAMS[key][1](value)) throw new RangeError(`绘图参数 ${key} 无效`);
    patch[key] = value;
  }
  for (const [name, defaultFor] of PROMPTS) {
    const alias = `nai_${name}`;
    const oldKey = promptKey(previous, name);
    const targetKey = promptKey(active, name);
    for (const key of [alias, ...[...DRAWING_MODELS].map(model => promptKey(model, name))]) {
      if (!Object.hasOwn(body, key)) continue;
      if (typeof body[key] !== 'string' || body[key].length > MAX_PROMPT_LENGTH) {
        throw new RangeError(`画师串与负面词必须是长度不超过 ${MAX_PROMPT_LENGTH} 的文本`);
      }
      if (key !== alias) patch[key] = body[key];
    }
    // Preserve a legacy-only custom setting under its old model before reassigning the alias.
    if (switched && typeof raw[alias] === 'string' && typeof raw[oldKey] !== 'string') {
      patch[oldKey] ??= before[oldKey];
    }
    if (Object.hasOwn(body, alias) && !Object.hasOwn(patch, targetKey)) {
      const value = body[alias];
      const stale = switched && value !== '' && (value === before[oldKey] || value.trim() === defaultFor(previous).trim());
      if (!stale) patch[targetKey] = value;
    }
    if (switched || Object.hasOwn(patch, targetKey)) patch[alias] = patch[targetKey] ?? before[targetKey];
  }
  return patch;
}
