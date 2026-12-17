import { v4 as uuidv4 } from 'uuid';
import { db, getAllSettings, getCharacter } from './db.js';
import { configuredNovelAi } from './runtime.js';
import { drawingModelId, drawingSettings } from './drawing-config.js';
import { extractPngFromZip, saveGeneratedPng } from './nai_media.js';
import {
  UNIVERSAL_NONHUMAN_ANATOMY_UC,
  buildInstantNativeV5Plan,
  compileNativeV5Scene,
  dedupeCsvTerms,
  filterStripUcAgainstPositive,
  sanitizeStylePrefixForScenery,
} from './nai_prompt.js';

export {
  UNIVERSAL_NONHUMAN_ANATOMY_UC,
  buildCharacterNaiPrompt,
  buildFallbackNativePlan,
  buildInstantNativeV5Plan,
  compileNativeV5Scene,
  filterStripUcAgainstPositive,
  getCupNegativeUc,
  normalizeCosplayTags,
  sanitizeCharacterIdentityTags,
  sanitizePresetOutfit,
  sanitizeStylePrefixForScenery,
  sceneDescribesOutfitOrNudity,
  sceneImpliesAttireSpecificSetting,
  stripCharacterCountTags,
  stripHairForCosplayWig,
} from './nai_prompt.js';
export { extractPngFromZip, prewarmFullWebp, shutdownWebpWorker } from './nai_media.js';

const NAI_IMAGE_URL = 'https://image.novelai.net/ai/generate-image';
const NAI_SUB_URL = 'https://image.novelai.net/user/subscription';

// Sequential FIFO queue so concurrent taps never trigger NAI 429 rate-limits
const renderQueue = [];
const recentJobs = [];
const inFlightByRef = new Map();
let queueRunning = false;

export async function getNaiToken() {
  return configuredNovelAi();
}

export async function checkNaiAccount() {
  const token = await getNaiToken();
  const resp = await fetch(NAI_SUB_URL, {
    method: 'GET',
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!resp.ok) throw new Error(`NovelAI subscription HTTP ${resp.status}`);
  const sub = await resp.json();
  const tierMap = { 0: 'Paper (Free)', 1: 'Tablet', 2: 'Scroll', 3: 'Opus' };
  const fixed = sub?.trainingStepsLeft?.fixedTrainingStepsLeft || 0;
  const purchased = sub?.trainingStepsLeft?.purchasedTrainingSteps || 0;
  const usage = sub?.usage || {};
  return {
    ok: true,
    tier: sub.tier,
    tier_name: tierMap[sub.tier] || String(sub.tier),
    active: Boolean(sub.active),
    anlas_fixed: fixed,
    anlas_purchased: purchased,
    anlas_total: fixed + purchased,
    energy_percent: typeof usage.percent === 'number' ? usage.percent : -1,
    energy_purchased_percent: typeof usage.purchasedPercent === 'number' ? usage.purchasedPercent : 0,
    energy_is_negative: Boolean(usage.isNegative),
    energy_next_sec: typeof usage.timeUntilNextPercent === 'number' ? usage.timeUntilNextPercent : 0,
  };
}

export async function generateNaiImageDirect({
  prompt,
  characterPrompts = [],
  useCoords = false,
  isZeroChar = false,
  extraUc = '',
  width = 832,
  height = 1216,
  effort = null,
  seed = null,
  nsfw = false,
}) {
  const token = await getNaiToken();
  const cfg = drawingSettings(getAllSettings('nai_'));
  const isHigh = String(effort || cfg.nai_effort).toLowerCase() === 'high';
  const isV45 = cfg.nai_model === 'v4.5';
  const model = drawingModelId(cfg.nai_model, isHigh);
  const withNegative = isHigh || isV45;
  const useStyle = cfg.nai_use_style;
  const stylePrefix = isZeroChar ? sanitizeStylePrefixForScenery(cfg.nai_style_prefix) : cfg.nai_style_prefix;
  const baseNeg = cfg.nai_negative_prompt;
  const scale = isV45 ? cfg.nai_v45_scale : cfg.nai_scale;
  const steps = isV45 ? cfg.nai_v45_steps : isHigh ? cfg.nai_steps_high : cfg.nai_steps_medium;
  const cfgRescale = isV45 ? cfg.nai_v45_cfg_rescale : cfg.nai_cfg_rescale_high;
  const finalSeed = seed ?? Math.floor(Math.random() * 4294967290) + 1;

  const fullPrompt = useStyle && stylePrefix ? `${stylePrefix}, ${prompt}`.replace(/,\s*,+/g, ', ').trim() : String(prompt).trim();
  const universalNonHumanUc = isZeroChar ? '' : filterStripUcAgainstPositive(UNIVERSAL_NONHUMAN_ANATOMY_UC, fullPrompt);
  const fullNeg = dedupeCsvTerms([baseNeg, universalNonHumanUc, extraUc].filter(Boolean).join(', '));

  const injectSlotCleavageGuard = useStyle && /-0\.9::cleavage::/i.test(stylePrefix);
  const activeChars = (Array.isArray(characterPrompts) ? characterPrompts : [])
    .filter(c => c && c.enabled !== false && String(c.prompt || '').trim())
    .slice(0, 6)
    .map(c => {
      let slotPrompt = String(c.prompt).trim();
      const isMaleSlot = /^\s*(?:1?boy|man|male)\b/i.test(slotPrompt) && !/\b(?:girl|woman|female)\b/i.test(slotPrompt);
      if (injectSlotCleavageGuard && !isMaleSlot && !/\bcleavage\b/i.test(slotPrompt)) {
        slotPrompt = `${slotPrompt.replace(/,\s*$/, '')}, -0.9::cleavage::`;
      }
      return {
        prompt: slotPrompt,
        uc: withNegative ? String(c.uc || '').trim() : '',
        center: {
          x: typeof c.center?.x === 'number' ? c.center.x : 0.5,
          y: typeof c.center?.y === 'number' ? c.center.y : 0.5,
        },
        enabled: true,
      };
    });

  const effectiveUseCoords = Boolean(useCoords && activeChars.length > 1);

  const parameters = {
    params_version: isV45 ? 3 : 4,
    width,
    height,
    scale,
    sampler: 'k_euler_ancestral',
    steps,
    n_samples: 1,
    autoSmea: false,
    dynamic_thresholding: false,
    controlnet_strength: 1.0,
    legacy: false,
    add_original_image: true,
    noise_schedule: 'karras',
    legacy_v3_extend: false,
    legacy_uc: false,
    normalize_reference_strength_multiple: true,
    prefer_brownian: true,
    deliberate_euler_ancestral_bug: false,
    ...(!isV45 ? { straight_alpha: true } : {}),
    image_format: 'png',
    use_coords: effectiveUseCoords,
    seed: finalSeed,
    negative_prompt: withNegative ? fullNeg : '',
    v4_prompt: {
      caption: {
        base_caption: fullPrompt,
        char_captions: activeChars.map(c => ({
          char_caption: c.prompt,
          centers: [c.center],
        })),
      },
      use_coords: effectiveUseCoords,
      use_order: true,
    },
    v4_negative_prompt: {
      caption: {
        base_caption: withNegative ? fullNeg : '',
        char_captions: withNegative
          ? activeChars.map(c => ({
              char_caption: c.uc,
              centers: [c.center],
            }))
          : [],
      },
      legacy_uc: false,
    },
  };
  if (activeChars.length > 0) {
    parameters.characterPrompts = activeChars;
  }
  if (withNegative) {
    parameters.cfg_rescale = cfgRescale;
  }

  const reqBody = JSON.stringify({
    input: fullPrompt,
    model,
    action: 'generate',
    parameters,
  });

  // Auto-retry transient HTTP 429 ("Concurrent generation is locked") up to 3 attempts
  let resp = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    resp = await fetch(NAI_IMAGE_URL, {
      redirect: 'error',
      signal: AbortSignal.timeout(120000),
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/zip, image/png, */*',
      },
      body: reqBody,
    });
    if (resp.ok) break;
    await resp.body?.cancel().catch(() => {});
    if (resp.status === 429 && attempt < 3) {
      const waitMs = attempt === 1 ? 2600 : 4500;
      console.warn(`[nai] HTTP 429 on attempt ${attempt}, retrying in ${waitMs}ms...`);
      await new Promise(r => setTimeout(r, waitMs));
      continue;
    }
    throw new Error(`NovelAI 绘图请求失败（HTTP ${resp.status}）`);
  }

  const zipBuf = Buffer.from(await resp.arrayBuffer());
  const pngBuf = extractPngFromZip(zipBuf);
  // Save PNG and pre-encode crisp full-res WebP (~110KB vs 2MB PNG) via persistent worker so 4G loads immediately!
  const { filename, fileUrl } = await saveGeneratedPng(pngBuf);

  return {
    filename,
    fileUrl,
    model,
    seed: finalSeed,
    width,
    height,
    prompt: fullPrompt,
    slotCount: activeChars.length,
  };
}

function recordRecentJob(jobSummary) {
  const idx = recentJobs.findIndex(j => j.id === jobSummary.id);
  if (idx >= 0) recentJobs[idx] = { ...recentJobs[idx], ...jobSummary };
  else recentJobs.unshift(jobSummary);
  if (recentJobs.length > 30) recentJobs.length = 30;
}

export function getQueueStatus() {
  const active = recentJobs.filter(j => j.status === 'queued' || j.status === 'running');
  return {
    active_count: active.length,
    running: active.find(j => j.status === 'running') || null,
    jobs: recentJobs.slice(0, 20),
  };
}

export function enqueueNaiRender({
  characterId = '',
  appSource = 'studio',
  refId = '',
  title = 'NovelAI 绘图',
  prompt = '',
  outfitMode = 'everyday',
  sceneTags = '',
  contextText = '',
  cast = null,
  preplannedShot = null,
  skipDirector = false,
  characterPrompts = null,
  useCoords = false,
  width = 832,
  height = 1216,
  effort = null,
  nsfw = false,
  forcePov = false,
  onComplete = null,
}) {
  // Deduplicate concurrent taps on the exact same post/video/message!
  const dedupKey = refId && appSource !== 'studio' ? `${appSource}:${refId}` : '';
  if (dedupKey && inFlightByRef.has(dedupKey)) {
    return inFlightByRef.get(dedupKey);
  }

  const char = characterId ? getCharacter(characterId) : null;
  const jobId = uuidv4();
  // Offline World (线下世界) is ALWAYS pure first-person POV ("你" = the camera lens)
  const effectiveForcePov = Boolean(forcePov || appSource === 'offline');

  const summary = {
    id: jobId,
    status: 'queued',
    title,
    app_source: appSource,
    character_id: characterId,
    ref_id: refId,
    file_url: '',
    error: '',
    created_at: Date.now(),
  };
  recordRecentJob(summary);

  // 0ms ZERO-LLM native V5 shot compilation! Goes straight to NovelAI V5 GPU (~4s flat)!
  let compiled;
  if (prompt && String(prompt).trim()) {
    const explicitChars = Array.isArray(characterPrompts) ? characterPrompts : [];
    const isZero = explicitChars.length === 0 && /\bno\s+humans?\b/i.test(prompt);
    compiled = {
      nsfw: Boolean(nsfw),
      isZeroChar: isZero,
      basePrompt: String(prompt).trim(),
      characterPrompts: explicitChars,
      useCoords: Boolean(useCoords),
      baseExtraUc: isZero ? '1girl, 1boy, people, human, person, portrait, face' : (char?.nai_extra_uc || ''),
      displayPrompt: String(prompt).trim(),
      slotCount: explicitChars.length,
      slotSummary: explicitChars.length ? `${explicitChars.length} explicit` : 'raw',
    };
  } else {
    const effectiveCast = Array.isArray(cast)
      ? cast
      : Array.isArray(preplannedShot?.cast)
        ? preplannedShot.cast
        : skipDirector && char
          ? ['self']
          : null;
    const plan =
      preplannedShot && typeof preplannedShot === 'object' && preplannedShot.base_caption
        ? { ...preplannedShot, is_pov: Boolean(preplannedShot.is_pov || effectiveForcePov) }
        : buildInstantNativeV5Plan({
            character: char,
            outfitMode,
            sceneTags,
            contextText,
            cast: effectiveCast,
            includeNsfw: nsfw,
            forcePov: effectiveForcePov,
          });
    compiled = compileNativeV5Scene(plan, char);
  }

  const promise = new Promise((resolve, reject) => {
    renderQueue.push({
      id: jobId,
      run: async () => {
        recordRecentJob({ id: jobId, status: 'running' });
        try {
          console.log(
            `[nai_render] app=${appSource} slots=${compiled.slotCount} (${compiled.slotSummary || '0-char'}) coords=${compiled.useCoords} nsfw=${compiled.nsfw}`
          );

          const result = await generateNaiImageDirect({
            prompt: compiled.basePrompt,
            characterPrompts: compiled.characterPrompts,
            useCoords: compiled.useCoords,
            isZeroChar: compiled.isZeroChar,
            extraUc: compiled.baseExtraUc,
            width,
            height,
            effort,
            nsfw: compiled.nsfw,
          });
          const mediaId = uuidv4();
          db.prepare(
            `INSERT INTO media_items (id, character_id, app_source, ref_id, title, prompt, model, seed, file_url, width, height, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(
            mediaId, characterId, appSource, refId, title, compiled.displayPrompt || result.prompt,
            result.model, result.seed, result.fileUrl, width, height, Date.now()
          );
          if (typeof onComplete === 'function') {
            await onComplete(result);
          }
          recordRecentJob({ id: jobId, status: 'done', file_url: result.fileUrl, model: result.model, seed: result.seed });
          resolve({ media_id: mediaId, ...result, slots: compiled.slotCount });
        } catch (err) {
          reject(err);
        } finally {
          if (dedupKey) inFlightByRef.delete(dedupKey);
        }
      },
    });
    void pumpQueue();
  });

  // Background callers (avatars, incoming photos) may never await the job. Observe
  // errors here, but return the original promise so explicit requests still reject.
  void promise.catch(err => recordRecentJob({ id: jobId, status: 'error', error: String(err?.message || err) }));
  const handle = { jobId, promise };
  if (dedupKey) inFlightByRef.set(dedupKey, handle);
  return handle;
}

async function pumpQueue() {
  if (queueRunning) return;
  queueRunning = true;
  try {
    while (renderQueue.length > 0) {
      const next = renderQueue.shift();
      await next.run();
      // Small breather between consecutive renders
      if (renderQueue.length > 0) {
        await new Promise(r => setTimeout(r, 800));
      }
    }
  } finally {
    queueRunning = false;
  }
}
