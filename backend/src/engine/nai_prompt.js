import { getCharacter, listCharacters } from './db.js';

// Strip portrait/human-bias tags from style prefix when 0 characters are in the scene,
// while preserving the exact same anime-cinematic artist & lighting aesthetic.
export function sanitizeStylePrefixForScenery(stylePrefix) {
  const humanBiasRe = /\b(?:face|skin|half-closed eyes|curvy|anatomy|proportions|plump|dynamic pose|portrait|cleavage)\b/i;
  // Walk paired [weight]::content:: blocks strictly left-to-right so we never match across delimiters
  let s = String(stylePrefix || '').replace(
    /(?:[+-]?\d+(?:\.\d+)?)?::((?:(?!::).)*?)::/g,
    (full, inner) => (humanBiasRe.test(inner) ? '' : full)
  );
  // Remove bracketed dynamic pose phrases cleanly
  s = s.replace(/\[([^\]]*?)\]/g, (full, inner) => {
    const kept = inner
      .split(',')
      .map(x => x.trim())
      .filter(x => x && !humanBiasRe.test(x));
    return kept.length ? `[${kept.join(', ')}]` : '';
  });
  // Remove standalone human-bias / portrait background tags
  const dropPatterns = [
    /\bsoft skin glow\b/gi,
    /\bdark simple background\b/gi,
    /\bdetailed face\b/gi,
    /\bperfect face\b/gi,
    /\bhalf-closed eyes\b/gi,
    /\bdetailed skin\b/gi,
    /\brealistic skin texture\b/gi,
    /\bnatural skin texture\b/gi,
    /\bsmooth skin\b/gi,
    /\bcurvy\b/gi,
    /\bperfect anatomy\b/gi,
    /\bperfect proportions\b/gi,
    /\bplump\b/gi,
    /\b3d face\b/gi,
    /\brealistic face\b/gi,
  ];
  for (const re of dropPatterns) s = s.replace(re, '');
  return s
    .replace(/(?:,\s*){2,}/g, ', ')
    .replace(/^[\s,]+|[\s,]+$/g, '')
    .trim();
}

// Official Danbooru-verified A–G cup ladder (bumped +0.5 anime aesthetic step, zero fake tags, zero forced cleavage!)
// Full +1-step bumped anime cup calibration ladder (verified against real Danbooru V5 tag priors):
// Counteracts loose clothing / high-angle foreshortening and delivers rich anime fullness across A-H+.
const CUP_TAG_LADDER = {
  A: { pos: '1.05::small breasts::, 0.35::medium breasts::', neg: 'large breasts, huge breasts, gigantic breasts', negWeight: -1.2 },
  B: { pos: '1.05::medium breasts::, 0.35::small breasts::', neg: 'large breasts, huge breasts, gigantic breasts', negWeight: -1.15 },
  C: { pos: '0.75::medium breasts::, 0.85::large breasts::', neg: 'huge breasts, gigantic breasts', negWeight: -1.15 },
  D: { pos: '1.2::large breasts::, 0.45::huge breasts::, -1.1::gigantic breasts::', neg: 'gigantic breasts', negWeight: null },
  E: { pos: '1.05::huge breasts::, 0.85::large breasts::, -0.95::gigantic breasts::', neg: '', negWeight: null },
  F: { pos: '1.25::huge breasts::, 0.5::large breasts::, -0.55::gigantic breasts::', neg: '', negWeight: null },
  G: { pos: '1.35::huge breasts::, 0.35::gigantic breasts::', neg: '', negWeight: null },
  H: { pos: '1.2::huge breasts::, 0.75::gigantic breasts::', neg: '', negWeight: null },
};

function getCupTier(cupSizeRaw) {
  const cup = String(cupSizeRaw || '').trim().toUpperCase().replace(/[^A-Z]/g, '').slice(0, 1);
  if (!cup) return null;
  if (['I', 'J', 'K'].includes(cup)) return CUP_TAG_LADDER.H;
  return CUP_TAG_LADDER[cup] || null;
}

export function getCupNegativeUc(cupSizeRaw) {
  return getCupTier(cupSizeRaw)?.neg || '';
}

function calibrateCupTags(promptText, cupSizeRaw) {
  const cup = String(cupSizeRaw || '').trim().toUpperCase().replace(/[^A-Z]/g, '').slice(0, 1);
  const tier = getCupTier(cup);
  if (!tier) return promptText;
  let s = String(promptText || '');

  const isBusty = ['D', 'E', 'F', 'G', 'H', 'I', 'J', 'K'].includes(cup);
  if (isBusty) {
    s = s.replace(/\b(?:lace\s+)?bralette\b/gi, 'underwire lace bra');
    s = s.replace(/\bpetite\b/gi, 'short stature');
  }
  // Strip standalone comma-delimited size tags completely, while preserving the noun "breasts" inside multi-word action phrases
  // (e.g. "pressing large breasts toward camera" -> "pressing breasts toward camera", never mangling into "pressing  toward camera"!)
  s = s.replace(/(?:^|,\s*)(?:flat\s+chest|(?:small|medium|large|huge|gigantic)\s+breasts)(?=\s*(?:,|$))/gi, '');
  s = s.replace(/\b(?:small|medium|large|huge|gigantic|[a-k]-cup)\s+(breasts\b)/gi, '$1');
  s = s.replace(/(?<![:\w.-])\bflat\s+chest\b(?!::)/gi, 'chest');

  const boostTag = tier.negWeight !== null ? `${tier.pos}, ${tier.negWeight}::${tier.neg}::` : tier.pos;
  const combined = [s, boostTag].filter(Boolean).join(', ');
  return combined
    .replace(/(?:,\s*){2,}/g, ', ')
    .replace(/^[\s,]+|[\s,]+$/g, '')
    .trim();
}

// Universal modern-world human anatomy guard (prevents anime/game faceclaims from leaking kemonomimi ears, tails, horns, wings, halos, or elf ears unless explicitly requested in cosplay/props!)
export const UNIVERSAL_NONHUMAN_ANATOMY_UC =
  'animal ears, fox ears, cat ears, wolf ears, dog ears, horse ears, rabbit ears, kemonomimi_mode, ' +
  'tail, fox tail, cat tail, wolf tail, demon tail, horns, demon horns, dragon horns, antlers, ' +
  'wings, angel wings, demon wings, bat wings, halo, pointy ears, elf, monster girl, mechanical parts, robot joints';

const INLINE_NONHUMAN_GUARD =
  'animal ears, fox ears, cat ears, wolf ears, horse ears, kemonomimi_mode, tail, horns, wings, halo, pointy ears';

export function dedupeCsvTerms(csv) {
  const seen = new Set();
  const out = [];
  for (const raw of String(csv || '').split(',')) {
    const t = raw.trim();
    if (!t) continue;
    const low = t.toLowerCase();
    if (seen.has(low)) continue;
    seen.add(low);
    out.push(t);
  }
  return out.join(', ');
}

// Dynamic Positive-Priority Yield: if the current shot's positive outfit/scene explicitly mentions a term
// (e.g. "school uniform", "hat", "glasses", "cosplay"), automatically exempt it from strip_uc for this shot!
export function filterStripUcAgainstPositive(stripUcStr, positiveContextStr) {
  if (!stripUcStr) return '';
  const posLower = String(positiveContextStr || '').toLowerCase();
  const posTokens = new Set(posLower.split(/[^a-z0-9_-]+/).filter(Boolean));
  return String(stripUcStr)
    .split(',')
    .map(t => t.trim())
    .filter(term => {
      if (!term) return false;
      const low = term.toLowerCase();
      if (posLower.includes(low)) return false;
      if (low === 'cosplay' && /\b(?:cosplay|costume)\b/.test(posLower)) return false;
      if (low === 'official costume' && /\b(?:official\s+costume|cosplay)\b/.test(posLower)) return false;
      if (/\bears\b/.test(low) && /\b(?:animal\s+ears|cat\s+ears|fox\s+ears|bunny\s+ears|rabbit\s+ears|dog\s+ears|wolf\s+ears|fake\s+animal\s+ears|ear\s+headband)\b/.test(posLower)) return false;
      if (/\btail\b/.test(low) && /\btail\b/.test(posLower)) return false;
      if (/\bhorns\b/.test(low) && /\bhorns\b/.test(posLower)) return false;
      if (/\bwings\b/.test(low) && /\bwings\b/.test(posLower)) return false;
      if (/\bhalo\b/.test(low) && /\bhalo\b/.test(posLower)) return false;
      if (/\bhat\b/.test(low) && posTokens.has('hat')) return false;
      if (/\bglasses\b/.test(low) && (posTokens.has('glasses') || posTokens.has('sunglasses'))) return false;
      return true;
    })
    .join(', ');
}

// Strip subject-count / solo tags from a character prompt when placing into a native V5 char_caption slot
export function stripCharacterCountTags(tags, stripSoloOnly = false) {
  const parts = String(tags || '')
    .split(',')
    .map(t => t.trim())
    .filter(Boolean);
  const dropRe = stripSoloOnly
    ? /^(?:solo|solo focus|no humans)$/i
    : /^(?:\d+\+?\s*(?:girl|girls|boy|boys|other|others)|multiple\s+(?:girls|boys|others)|solo|solo focus|couple|hetero|no humans)$/i;
  return parts.filter(t => !dropRe.test(t)).join(', ');
}

function stripMalePovFromFemaleSlot(tags) {
  return String(tags || '')
    .split(',')
    .map(t => t.trim())
    .filter(
      t =>
        t &&
        !/^(?:faceless\s+male|faceless\s+man|pov|pov\s+hands|pov\s+crotch|male\s+hands|male\s+focus|dark\s+short\s+hair|masculine\s+build|solo\s+focus)$/i.test(
          t
        )
    )
    .join(', ');
}

// On Danbooru/NovelAI V5, "faceless male" specifically requires the male's HEAD to be drawn inside the frame!
// For true first-person camera POV (seeing through the viewer's own eyes), strip "faceless male" so no random guy's head enters the shot.
function sanitizeFirstPersonPovTags(tags) {
  return String(tags || '')
    .split(',')
    .map(t => t.trim())
    .filter(t => t && !/^(?:faceless\s+male|faceless\s+man|male\s+focus|1boy)$/i.test(t))
    .join(', ');
}

const OUTFIT_OR_NUDITY_RE = new RegExp(
  [
    // Nudity / undress / exposed states
    '\\b(?:completely\\s+nude|fully\\s+nude|semi-nude|half-naked|nude|naked|topless|bottomless|undressing|undressed|unbuttoned|unzipped|skinny\\s+dipping|nipples|areolae?|pussy|no\\s+bra|no\\s+panties|bare\\s+breasts|bare\\s+chest|bare\\s+shoulders|exposed\\s+breasts|uncovered\\s+breasts|breasts\\s+out|wrapped\\s+in\\s+(?:towel|sheet)|naked\\s+(?:towel|apron|ribbon|shirt|sweater)|clothes\\s+aside|panties\\s+aside|bikini\\s+aside|(?:ripped|torn)\\s+(?:clothes|pantyhose|stockings|shirt|skirt|dress))\\b',
    // Swimwear / bath / traditional
    '\\b(?:micro\\s+bikini|sling\\s+bikini|bikini|one-piece\\s+swimsuit|swimsuit|swimwear|bathing\\s+suit|rash\\s+guard|wetsuit|bath\\s+towel|towel|bathrobe|robe|yukata|kimono|cheongsam|qipao|china\\s+dress|sarong)\\b',
    // Lingerie / sleepwear / cosplay / costumes / bodysuits
    '\\b(?:cosplay|costume|wig|miko|shrine\\s+maiden|hanfu|cloak|cape|capelet|detached\\s+sleeves|arm\\s+sleeves|armour|armor|mandarin\\s+collar|nun(?:\\s+habit)?|witch\\s+hat|race\\s+queen|santa\\s+costume|idol\\s+outfit|stage\\s+outfit|magical\\s+girl|outfit|uniform|lingerie|bralette|sports\\s+bra|underwire\\s+(?:lace\\s+)?bra|bra|panties|thong|g-string|briefs|boyshorts|corset|bustier|garter(?:\\s+belt)?|babydoll|negligee|chemise|nightgown|sleepwear|pajamas|pyjamas|loungewear|slip\\s+dress|camisole|bodysuit|leotard|catsuit|plugsuit|bunny\\s+suit|maid\\s+(?:dress|outfit|uniform|apron)|apron|(?:school|sailor|nurse|police|office|military|cheerleader)\\s+uniform|serafuku|sailor\\s+collar)\\b',
    // Tops / dresses / outerwear (compound "* top" only so "rooftop"/"on top" never false-trigger)
    '\\b(?:(?:tank|crop|cropped|tube|halter|knit|mesh|lace|silk|satin|ribbed|off-shoulder|sleeveless|strappy|athletic|gym|yoga|workout|bikini)\\s+top|t-shirt|tee\\s+shirt|band\\s+tee|graphic\\s+tee|shirt|dress\\s+shirt|blouse|sweater|knitwear|turtleneck|cardigan|hoodie|sweatshirt|pullover|halterneck|sundress|dress|gown|evening\\s+gown|blazer|business\\s+suit|pant\\s*suit|track\\s*suit|jumpsuit|playsuit|romper|suit|waistcoat|vest|jacket|trench\\s+coat|overcoat|raincoat|lab\\s+coat|coat|parka|windbreaker|poncho)\\b',
    // Bottoms / activewear / legwear
    '\\b(?:miniskirt|microskirt|skirt|jeans|denim\\s+shorts|gym\\s+shorts|bike\\s+shorts|athletic\\s+shorts|tight\\s+shorts|booty\\s+shorts|shorts|trousers|pants|slacks|leggings|yoga\\s+pants|sweatpants|joggers|culottes|overalls|bloomers|buruma|gym\\s+wear|sportswear|activewear|workout\\s+(?:clothes|wear|outfit)|athletic\\s+wear|stockings|pantyhose|thighhighs|thigh-highs|thigh-high\\s+socks|knee-high\\s+socks|fishnets|fishnet\\s+(?:stockings|pantyhose|tights)|tights)\\b',
  ].join('|'),
  'i'
);

const ATTIRE_SPECIFIC_SETTING_RE =
  /\b(?:onsen|hot\s+spring|bathhouse|public\s+bath|open-air\s+bath|outdoor\s+bath|sento|sauna|shower|taking\s+a\s+bath|bathtub|beach|seaside|ocean\s+waves|poolside|swimming\s+pool|waterpark|swimsuit|swimwear|bikini|nude|naked|topless|bottomless|completely\s+nude|skinny\s+dipping)\b/i;

const OUTFIT_POLLUTION_SEGMENT_RE = new RegExp(
  [
    '\\b(?:morning\\s+light|evening\\s+light|afternoon\\s+light|night\\s+lights?|window\\s+light|lamp\\s+light|candlelight|candlelit|studio\\s+spotlight|spotlight|ring\\s+light|rim\\s+lighting|rim\\s+light|neon\\s+(?:rim\\s+)?lighting|neon\\s+glow|fairy\\s+lights|warm\\s+lighting|dim\\s+(?:warm\\s+)?.*lighting|indoor\\s+.*lighting|rooftop\\s+bar\\s+lighting|bar\\s+lighting|sunlight|sunlit|golden\\s+hour|backlight|bokeh|studio\\s+shadows|warm\\s+shadows|ambiance|ambience)\\b',
    '\\b(?:background|bedroom|hotel\\s+(?:bed|lounge|room|suite)|luxury\\s+.*(?:lounge|suite|bar)|(?:rooftop|wine|cocktail)\\s+bar|apartment|gallery\\s+interior|street\\s+(?:vibe|style|fashion)|stage\\s+vibe|subculture\\s+fashion|office\\s+lady|florist\\s+aesthetic|night\\s+view|city\\s+lights|tokyo\\s+(?:residential\\s+)?street|sitting\\s+on\\s+(?:hotel\\s+)?bed)\\b',
    '\\b(?:handbag|tote(?:\\s+bag)?|office\\s+tote|shoulder\\s+bag|clutch(?:\\s+bag)?|evening\\s+clutch|purse|backpack|briefcase|smartphone|cellphone|mobile\\s+phone|camera(?:\\s+strap)?|leica|studio\\s+headphones|whisky\\s+glass|wine\\s+glass|champagne\\s+(?:flute|glass)|holding\\s+\\w+|glasses\\s+off|blindfold)\\b',
  ].join('|'),
  'i'
);

export function sceneDescribesOutfitOrNudity(tags) {
  const s = String(tags || '').trim();
  if (!s) return false;
  return OUTFIT_OR_NUDITY_RE.test(s);
}

export function sceneImpliesAttireSpecificSetting(tags) {
  const s = String(tags || '').trim();
  if (!s) return false;
  return ATTIRE_SPECIFIC_SETTING_RE.test(s);
}

export function sanitizePresetOutfit(outfitStr) {
  if (!outfitStr) return '';
  const cleaned = stripCharacterCountTags(outfitStr, false)
    .split(',')
    .map(part => part.trim())
    .filter(part => part && !OUTFIT_POLLUTION_SEGMENT_RE.test(part))
    .join(', ');
  return cleaned
    .replace(/(?:,\s*){2,}/g, ', ')
    .replace(/^[\s,]+|[\s,]+$/g, '')
    .trim();
}

function buildExpectedCountTags(
  compiledChars,
  { isPov = false, hasExplicitMaleInteraction = false, extraMaleCount = 0 } = {}
) {
  const girls = compiledChars.filter(c => c.gender !== 'male').length;
  const visibleBoys = compiledChars.filter(c => c.gender === 'male').length + (Number(extraMaleCount) || 0);
  const totalVisible = girls + visibleBoys;
  if (totalVisible === 0) {
    return isPov ? 'no humans, pov, first-person view' : 'no humans';
  }
  const parts = [];
  if (girls === 1) parts.push('1girl');
  else if (girls === 2) parts.push('2girls');
  else if (girls > 2) parts.push(`${girls}girls`);
  if (visibleBoys === 1) parts.push('1boy');
  else if (visibleBoys === 2) parts.push('2boys');
  else if (visibleBoys > 2) parts.push(`${visibleBoys}boys`);

  if (isPov) {
    if (girls === 1 && visibleBoys === 0) {
      if (hasExplicitMaleInteraction) {
        parts.push('solo focus', 'pov', 'hetero');
      } else {
        parts.push('solo', 'pov');
      }
    } else {
      parts.push('pov');
      if (girls >= 1 && (visibleBoys >= 1 || hasExplicitMaleInteraction)) {
        parts.push('hetero');
      }
    }
    return parts.join(', ');
  }

  if (girls === 1 && visibleBoys === 1) parts.push('hetero');
  if (totalVisible === 1) parts.push('solo');
  return parts.join(', ');
}

const HAIR_SEGMENT_RE =
  /\b(?:hair|hairstyle|bangs|twintails?|twin\s+tails?|ponytail|braids?|bob\s+cut|short\s+bob|wolf\s+cut|hime[- ]cut|sidelocks|ahoge|hair\s+bun|low\s+bun|high\s+bun|double\s+bun|chignon|ringlets|hair\s+ends|hair\s+ornament)\b/i;

// Normalize cosplay Danbooru syntax & distinguish "real girl cosplaying X" from "literally being character X":
// - Fixes malformed "eula (genshin impact) cosplay" -> "cosplay, eula (genshin impact) (cosplay)"
// - When in a cosplay prompt, converts bare "ganyu (genshin impact)" -> "ganyu (genshin impact) (cosplay)"
//   UNLESS that exact character tag is already the character's own canonical identity (e.g. WuWa cast)!
export function normalizeCosplayTags(tagsStr, dbChar = null, forceCosplayContext = false) {
  let s = String(tagsStr || '').trim();
  if (!s) return '';
  const idLower = `${dbChar?.nai_identity_tags || ''} ${dbChar?.nai_faceclaim_tag || ''}`.toLowerCase();

  // Fix malformed "<name> (<series>) cosplay" -> "cosplay, <name> (<series>) (cosplay)"
  let touchedCosplay = false;
  s = s.replace(
    /\b([a-z0-9][a-z0-9_.'\s-]{1,36}?)\s*\(([^()]{2,40})\)\s+cosplay\b/gi,
    (_m, chName, series) => {
      touchedCosplay = true;
      return `cosplay, ${chName.trim()} (${series.trim()}) (cosplay)`;
    }
  );

  const isCosContext = forceCosplayContext || touchedCosplay || /\b(?:cosplay|costume|cosplayer)\b/i.test(s);
  if (isCosContext) {
    // Convert bare "<char> (<series>)" into "<char> (<series>) (cosplay)" when it's NOT this character's own canonical tag
    s = s.replace(
      /(^|,\s*)([a-z0-9][a-z0-9_.'\s-]{1,34}?)\s*\(([^()]{2,40})\)(?!\s*\(\s*cosplay\s*\))(?=\s*(?:,|$))/gi,
      (full, prefix, chName, series) => {
        const cleanChar = chName.trim();
        const cleanSeries = series.trim();
        if (/^(?:cosplay|alternate costume|variant|ver\.?|outfit)$/i.test(cleanSeries)) return full;
        const canonical = `${cleanChar} (${cleanSeries})`.toLowerCase();
        if (idLower && idLower.includes(canonical)) return full;
        touchedCosplay = true;
        return `${prefix}${cleanChar} (${cleanSeries}) (cosplay)`;
      }
    );
  }

  // Deduplicate repeated bare "cosplay" tokens while keeping "(cosplay)" intact
  const parts = s
    .split(',')
    .map(p => p.trim())
    .filter(Boolean);
  let hasBareCosplay = false;
  const deduped = [];
  for (const part of parts) {
    if (/^cosplay$/i.test(part)) {
      if (hasBareCosplay) continue;
      hasBareCosplay = true;
    }
    deduped.push(part);
  }
  if ((touchedCosplay || /\(cosplay\)/i.test(s)) && !hasBareCosplay) {
    deduped.unshift('cosplay');
  }
  return deduped.join(', ');
}

// Only when a character explicitly wears a cosplay wig, strip ONLY her natural hair segments from identity
// while strictly preserving her own face, eyes, age, nationality, skin, beauty marks, body & cup size!
export function stripHairForCosplayWig(identityTags) {
  const parts = String(identityTags || '')
    .split(',')
    .map(p => p.trim())
    .filter(Boolean);
  return parts
    .filter(part => {
      // Never drop canonical franchise identity tags like "aemeath (wuthering waves)"
      if (/\([^()]+\)/.test(part)) return true;
      // Never drop negative weight modifiers like "-1.8::hair ornament::"
      if (/^-\d/.test(part)) return true;
      return !HAIR_SEGMENT_RE.test(part);
    })
    .join(', ');
}

// Clean character-level baseline appearance tags (`nai_identity_tags`):
// strips subject-count tokens, legacy placeholder strings ("20yo woman"), and duplicates of `nai_faceclaim_tag`.
export function sanitizeCharacterIdentityTags(identityTags, faceclaimTag = '') {
  const normTag = s =>
    String(s || '')
      .toLowerCase()
      .replace(/_/g, ' ')
      .replace(/\s*\(\s*/g, ' (')
      .replace(/\s*\)\s*/g, ')')
      .replace(/\s+/g, ' ')
      .trim();
  const fcNorm = normTag(faceclaimTag);
  const stripped = stripCharacterCountTags(identityTags, false);
  const kept = stripped
    .split(',')
    .map(t => t.trim())
    .filter(t => {
      if (!t) return false;
      if (/^\d+\s*yo\s+(?:woman|girl|female|man|male)$/i.test(t)) return false;
      if (fcNorm && normTag(t) === fcNorm) return false;
      return true;
    });
  return dedupeCsvTerms(kept.join(', '));
}

// Keep personal single-character cosplay/wig tags out of base_caption in multi-character shots to prevent bleed
function stripPersonalCosplayFromMultiBase(baseStr) {
  const parts = String(baseStr || '')
    .split(',')
    .map(p => p.trim())
    .filter(Boolean);
  return parts
    .filter(part => !/\(cosplay\)|\bcosplay\s+wig\b|\bwig\b|\([^()]+\)\s+cosplay\b/i.test(part))
    .join(', ');
}

// Ultra-fast 0ms deterministic V5 Cast & Character-Binding Compiler!
// ZERO extra LLM calls at render time!
// Recognizes cast from lightweight cast array (["self"], [], ["self: <outfit/pose>", "角色名: <outfit/pose>", "male: ..."])
// OR infers cleanly from contextText + sceneTags for legacy/seed items.
export function buildInstantNativeV5Plan({
  character = null,
  outfitMode = 'everyday',
  sceneTags = '',
  contextText = '',
  cast = null,
  includeNsfw = false,
  forcePov = false,
}) {
  const cleanScene = String(sceneTags || '').trim();
  const ctx = String(contextText || '');
  const mode = String(outfitMode || 'everyday').toLowerCase();
  const dbChars = listCharacters();
  const allChars = character && !dbChars.some(c => c.id === character.id) ? [character, ...dbChars] : dbChars;

  const femaleChars = allChars.filter(c => String(c.gender || 'female').toLowerCase() !== 'male');
  const isSenderMale = Boolean(character && String(character.gender || 'female').toLowerCase() === 'male');
  const findDbCharByToken = token => {
    const t = String(token || '').trim();
    if (!t) return null;
    if (t === 'self' || t === 'author') return isSenderMale ? null : character;
    const lower = t.toLowerCase();
    return (
      femaleChars.find(c => c.id === t) ||
      femaleChars.find(c => c.name === t || c.name.replace(/\s+/g, '') === t.replace(/\s+/g, '')) ||
      femaleChars.find(c => c.english_name && c.english_name.toLowerCase() === lower) ||
      femaleChars.find(c => t.length >= 2 && (c.name.includes(t) || (c.english_name && c.english_name.toLowerCase().includes(lower)))) ||
      null
    );
  };

  let isPov = Boolean(forcePov || /\bpov\b/i.test(cleanScene));

  // Determine cast list (0..6 entries) with 0ms deterministic logic
  let resolvedCast = Array.isArray(cast) ? cast : null;
  if (resolvedCast === null) {
    const looksNoHuman =
      mode === 'scenery' ||
      mode === 'no_char' ||
      mode === 'object' ||
      /\bno\s+humans?\b/i.test(cleanScene) ||
      /(?:不要自拍|不用自拍|别自拍|不出镜|不要出镜|纯风景|纯夜景)/.test(ctx);

    if (looksNoHuman || !character) {
      resolvedCast = [];
    } else if (isSenderMale) {
      resolvedCast = [];
      for (const other of femaleChars) {
        const compactName = other.name.replace(/\s+/g, '');
        if ((compactName.length >= 2 && ctx.includes(compactName)) || (other.name.length >= 2 && ctx.includes(other.name))) {
          resolvedCast.push(other.id);
          if (resolvedCast.length >= 2) break;
        }
      }
    } else {
      resolvedCast = ['self'];
      const hasMaleInteraction =
        /\b(1boy|2boys|hetero|paizuri|fellatio|deepthroat|blowjob|cowgirl|doggystyle|sex|penis|boyfriend|male partner|faceless male|pov hands|pov crotch|male hands)\b/i.test(
          cleanScene
        ) || /(?:乳交|深喉|口交|后入|骑乘|抽插|颜射|双人实战|男友|男伴|被按着|跨坐)/.test(ctx);
      if (hasMaleInteraction && !/\b(?:solo only|masturbation only)\b/i.test(cleanScene)) {
        isPov = true;
      }
      // Recognize if another known female character from the roster is explicitly named in contextText!
      for (const other of allChars) {
        if (character && other.id === character.id) continue;
        const compactName = other.name.replace(/\s+/g, '');
        const firstName = other.name.split(/\s+/).pop() || '';
        if (
          (compactName.length >= 2 && ctx.includes(compactName)) ||
          (other.name.length >= 2 && ctx.includes(other.name)) ||
          (firstName.length >= 2 && ctx.includes(firstName) && /(?:合照|一起|偶遇|同框|闺蜜)/.test(ctx))
        ) {
          resolvedCast.push(other.id);
          break;
        }
      }
    }
  }

  // Build native V5 character slots from resolvedCast:
  // In POV, the viewer ("你") IS the camera lens — NEVER open a V5 character slot for the POV viewer!
  // Only add a male slot if an explicit MMF scene has a 2nd extra male (povMaleCount > 1) or a non-POV visible male character.
  // Pre-count distinct female characters in resolvedCast so 2+ girl shots never dump the entire shared scene into Slot 1 alone!
  const precountedFemaleIds = new Set();
  let precountedAnonFemales = 0;
  for (const entry of resolvedCast.slice(0, 6)) {
    const raw = String(entry || '').trim();
    if (!raw || /^(?:male(?:_partner|\d+)?|boy(?:_partner|\d+)?)\s*[:：]?/i.test(raw)) continue;
    if (/^(?:female(?:_partner|\d+)?|girl(?:_partner|\d+)?)\s*[:：]/i.test(raw)) {
      precountedAnonFemales += 1;
      continue;
    }
    const cm = raw.match(/^([^:：]{1,36})[:：]\s*(.+)$/);
    const tp = cm ? cm[1].trim() : raw;
    if (isSenderMale && /^(?:self|author)$/i.test(tp)) continue;
    const mCh = findDbCharByToken(tp) || (cm ? null : findDbCharByToken(raw));
    if (mCh) precountedFemaleIds.add(mCh.id);
    else if (character && !isSenderMale && precountedFemaleIds.size === 0 && precountedAnonFemales === 0) precountedFemaleIds.add(character.id);
    else precountedAnonFemales += 1;
  }
  const isMultiFemaleShot = precountedFemaleIds.size + precountedAnonFemales >= 2;

  // Strip original OC English/Chinese names from Danbooru tag strings so V5 doesn't get confused by non-Danbooru names
  const ocNamePatterns = allChars
    .flatMap(c => [c.english_name, c.name, c.name?.replace(/\s+/g, '')])
    .filter(n => n && String(n).trim().length >= 3)
    .map(n => new RegExp(`\\b${String(n).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi'));
  const stripOcNames = s => {
    let out = String(s || '');
    for (const re of ocNamePatterns) out = out.replace(re, '');
    return out.replace(/\s{2,}/g, ' ').replace(/,\s*,+/g, ', ').replace(/^[\s,]+|[\s,]+$/g, '').trim();
  };

  const slots = [];
  let povMaleCount = 0;
  const seenCharIds = new Set();
  for (const entry of resolvedCast.slice(0, 6)) {
    const raw = String(entry || '').trim();
    if (!raw) continue;
    if (/^(?:male(?:_partner|\d+)?|boy(?:_partner|\d+)?)\s*[:：]?/i.test(raw)) {
      const desc = raw.replace(/^(?:male(?:_partner|\d+)?|boy(?:_partner|\d+)?)\s*[:：]?\s*/i, '').trim();
      const entryIsPovOrFaceless =
        forcePov ||
        !desc ||
        /\b(?:pov|faceless)\b/i.test(desc) ||
        (/\bpov\b/i.test(cleanScene) && !/\b(?:handsome|glasses|beard|blonde|silver\s+hair)\b/i.test(desc));
      if (entryIsPovOrFaceless) {
        isPov = true;
        povMaleCount += 1;
        if (povMaleCount > 1 && !forcePov) {
          slots.push({
            character_id: null,
            gender: 'male',
            outfit_mode: 'custom',
            prompt: 'muscular male torso, out-of-frame head',
            uc: 'feminine, girl, breasts',
            x: null,
            y: null,
          });
        }
        continue;
      }
      slots.push({
        character_id: null,
        gender: 'male',
        outfit_mode: 'custom',
        prompt: desc,
        uc: 'feminine, girl, breasts',
        x: null,
        y: null,
      });
      continue;
    }
    if (/^(?:female(?:_partner|\d+)?|girl(?:_partner|\d+)?)\s*[:：]/i.test(raw)) {
      const desc = raw.replace(/^(?:female(?:_partner|\d+)?|girl(?:_partner|\d+)?)\s*[:：]\s*/i, '').trim() || 'young adult woman, charming expression';
      slots.push({
        character_id: null,
        gender: 'female',
        outfit_mode: 'custom',
        prompt: desc,
        uc: '',
        x: null,
        y: null,
      });
      continue;
    }
    // Support per-slot attire/cosplay/pose on BOTH "self: ..." AND "<known char name>: ..."!
    const colonMatch = raw.match(/^([^:：]{1,36})[:：]\s*(.+)$/);
    const tokenPart = colonMatch ? colonMatch[1].trim() : raw;
    const detailPart = colonMatch ? colonMatch[2].trim() : '';
    if (isSenderMale && /^(?:self|author)$/i.test(tokenPart)) continue;
    const matched = findDbCharByToken(tokenPart) || (colonMatch ? null : findDbCharByToken(raw));
    if (matched) {
      if (seenCharIds.has(matched.id)) continue;
      seenCharIds.add(matched.id);
      const hasSelfInCast = resolvedCast.some(e => /^(?:self|author)(?:\s*[:：]|$)/i.test(String(e || '').trim()));
      const isFirstFemaleSlot = !slots.some(sl => sl.gender === 'female');
      const isMain = Boolean((character && matched.id === character.id) || (!hasSelfInCast && isFirstFemaleSlot));
      const explicitDetail = detailPart ? stripOcNames(stripMalePovFromFemaleSlot(stripCharacterCountTags(detailPart, false))) : '';
      const mainAction = explicitDetail || stripOcNames(stripMalePovFromFemaleSlot(stripCharacterCountTags(cleanScene, false)));
      const slotAction = explicitDetail
        ? explicitDetail
        : isMultiFemaleShot
          ? includeNsfw
            ? 'flushed cheeks, seductive expression'
            : 'natural expression'
          : isMain
            ? mainAction
            : includeNsfw
              ? 'flushed cheeks, seductive expression, intimate pose'
              : 'smiling, looking at viewer';
      const resolvedOutfitMode = explicitDetail
        ? sceneDescribesOutfitOrNudity(explicitDetail)
          ? 'custom'
          : isMain && ['everyday', 'private', 'glam', 'custom'].includes(mode)
            ? mode
            : includeNsfw
              ? 'private'
              : 'everyday'
        : isMultiFemaleShot
          ? sceneImpliesAttireSpecificSetting(cleanScene)
            ? 'custom'
            : includeNsfw
              ? 'private'
              : 'everyday'
          : isMain
            ? sceneDescribesOutfitOrNudity(mainAction)
              ? 'custom'
              : ['everyday', 'private', 'glam', 'custom'].includes(mode)
                ? mode
                : 'everyday'
            : sceneImpliesAttireSpecificSetting(cleanScene)
              ? 'custom'
              : includeNsfw
                ? 'private'
                : 'everyday';
      slots.push({
        character_id: matched.id,
        gender: 'female',
        outfit_mode: resolvedOutfitMode,
        prompt: slotAction,
        hasExplicitDetail: Boolean(explicitDetail),
        uc: '',
        x: null,
        y: null,
      });
    } else if (character && !isSenderMale && slots.length === 0) {
      if (seenCharIds.has(character.id)) continue;
      seenCharIds.add(character.id);
      const mainAction = stripMalePovFromFemaleSlot(stripCharacterCountTags(cleanScene, false));
      slots.push({
        character_id: character.id,
        gender: 'female',
        outfit_mode: sceneDescribesOutfitOrNudity(mainAction)
          ? 'custom'
          : ['everyday', 'private', 'glam', 'custom'].includes(mode)
            ? mode
            : 'everyday',
        prompt: mainAction,
        hasExplicitDetail: false,
        uc: '',
        x: null,
        y: null,
      });
    } else {
      // Unrecognized co-star name/description -> keep as isolated female/companion slot instead of dropping!
      slots.push({
        character_id: null,
        gender: 'female',
        outfit_mode: 'custom',
        prompt: `girl, young woman, ${detailPart || raw}`,
        hasExplicitDetail: Boolean(detailPart),
        uc: '',
        x: null,
        y: null,
      });
    }
  }

  // Side-by-side non-intimate duo gets balanced left/right coords; intimate/POV duo lets V5 compose contact naturally!
  const isIntimateOrPov =
    Boolean(includeNsfw) ||
    /\b(pov|hug|hugging|kiss|kissing|straddling|cowgirl|doggystyle|paizuri|fellatio|sex|bed|embrace)\b/i.test(cleanScene);
  let useCoords = false;
  if (slots.length === 2 && !isIntimateOrPov) {
    slots[0].x = 0.34;
    slots[0].y = 0.52;
    slots[1].x = 0.66;
    slots[1].y = 0.52;
    useCoords = true;
  }

  let baseScene = slots.length === 0
    ? (cleanScene || 'no humans, cinematic Tokyo night street view, moody bokeh, smartphone photo')
    : stripOcNames(stripCharacterCountTags(cleanScene));
  // In multi-character shots (e.g. 2-girl cosplay duo or 1girl+1boy), keep per-character cosplay/wig tags
  // isolated inside their own char_caption slots so outfits/wigs never bleed across characters!
  if (slots.length > 1) {
    baseScene = stripPersonalCosplayFromMultiBase(baseScene);
  }

  return {
    nsfw: Boolean(includeNsfw),
    base_caption: baseScene || 'cinematic Tokyo lighting, candid smartphone photo',
    use_coords: useCoords,
    is_pov: isPov,
    pov_male_count: povMaleCount,
    characters: slots,
  };
}

// Legacy alias kept for compatibility
export function buildFallbackNativePlan(character, outfitMode = 'everyday', sceneTags = '', includeNsfw = false) {
  return buildInstantNativeV5Plan({ character, outfitMode, sceneTags, includeNsfw });
}

// Compile a Native V5 Scene Plan by auto-binding DB character identities into their isolated slots!
export function compileNativeV5Scene(plan, fallbackChar = null) {
  const nsfw = Boolean(plan?.nsfw);
  const rawChars = Array.isArray(plan?.characters) ? plan.characters.slice(0, 6) : [];
  const isMulti = rawChars.length > 1;

  const compiledChars = [];
  const compiledCharIds = new Set();
  const globalBaseCaption = String(plan?.base_caption || '').trim();
  for (let slotIdx = 0; slotIdx < rawChars.length; slotIdx++) {
    const slot = rawChars[slotIdx];
    const gender = String(slot?.gender || 'female').toLowerCase() === 'male' ? 'male' : 'female';
    const dbChar = slot?.character_id
      ? getCharacter(slot.character_id) || (fallbackChar && fallbackChar.id === slot.character_id ? fallbackChar : null)
      : null;
    if (dbChar) {
      if (compiledCharIds.has(dbChar.id)) continue;
      compiledCharIds.add(dbChar.id);
    }

    let slotPrompt = '';
    let slotUc = String(slot?.uc || '').trim();
    let label = gender === 'male' ? 'male' : 'female';

    if (dbChar) {
      label = dbChar.name;
      const rawAction = gender === 'female'
        ? stripMalePovFromFemaleSlot(stripCharacterCountTags(slot?.prompt || '', false))
        : stripCharacterCountTags(slot?.prompt || '', false);
      const baseMentionsCosplay = /\b(?:cosplay|costume)\b/i.test(globalBaseCaption);
      const action = normalizeCosplayTags(rawAction, dbChar, baseMentionsCosplay && slotIdx === 0);
      const wearingWig = /\bwig\b/i.test(action);
      const faceclaimTag = String(dbChar.nai_faceclaim_tag || '').trim();
      let extraId = sanitizeCharacterIdentityTags(dbChar.nai_identity_tags || '', faceclaimTag);
      if (wearingWig && extraId) {
        extraId = stripHairForCosplayWig(extraId);
      }
      const isCosplayShot = /\b(?:cosplay|costume)\b|\(cosplay\)/i.test(`${action}, ${globalBaseCaption}`);
      const wearingContacts = /\b(?:colored\s+contacts?|contact\s+lens(?:es)?)\b/i.test(`${action}, ${globalBaseCaption}`);
      const eyesClosedInShot = /(?<![-\w])(?:eyes\s+closed|closed\s+eyes)\b/i.test(`${action}, ${globalBaseCaption}`);
      if ((eyesClosedInShot || (isCosplayShot && wearingContacts)) && extraId) {
        extraId = extraId
          .replace(/\b(?:[a-z-]+\s+)?eyes\b/gi, '')
          .replace(/\bheterochromia\b/gi, '')
          .replace(/,\s*,+/g, ', ')
          .replace(/^[\s,]+|[\s,]+$/g, '')
          .trim();
      }
      const cleanId = faceclaimTag
        ? [faceclaimTag, extraId].filter(Boolean).join(', ')
        : extraId || 'young adult woman';
      const mode = String(slot?.outfit_mode || 'everyday').toLowerCase();
      const isSecondarySlot = slotIdx > 0 || Boolean(fallbackChar && dbChar.id !== fallbackChar.id);
      const skipPresetOutfit =
        mode === 'custom' ||
        sceneDescribesOutfitOrNudity(action) ||
        (isSecondarySlot && !sceneDescribesOutfitOrNudity(action) && sceneImpliesAttireSpecificSetting(globalBaseCaption));

      let outfit = '';
      if (!skipPresetOutfit) {
        if (mode === 'private') outfit = sanitizePresetOutfit(dbChar.nai_outfit_private || '');
        else if (mode === 'glam') outfit = sanitizePresetOutfit(dbChar.nai_outfit_glam || '');
        else if (mode === 'everyday') outfit = sanitizePresetOutfit(dbChar.nai_outfit_everyday || '');
      }
      const positiveCtx = [outfit, action, globalBaseCaption].filter(Boolean).join(', ');
      const mergedFaceStrip = dedupeCsvTerms([dbChar.nai_faceclaim_uc || '', INLINE_NONHUMAN_GUARD].filter(Boolean).join(', '));
      const effectiveFaceUc = filterStripUcAgainstPositive(mergedFaceStrip, positiveCtx);
      const effectiveExtraUc = filterStripUcAgainstPositive(dbChar.nai_extra_uc || '', positiveCtx);
      const prefix = /^(?:girl|woman|female)\b/i.test(cleanId) ? '' : 'girl';
      const rawSlotPrompt = [prefix, cleanId, outfit, action].filter(Boolean).join(', ');
      const cupCalibrated = gender === 'female' ? calibrateCupTags(rawSlotPrompt, dbChar.cup_size) : rawSlotPrompt;
      slotPrompt = effectiveFaceUc ? `${cupCalibrated}, -1.6::${effectiveFaceUc}::` : cupCalibrated;
      slotUc = dedupeCsvTerms([
        effectiveFaceUc,
        gender === 'female' ? getCupNegativeUc(dbChar.cup_size) : '',
        effectiveExtraUc,
        slotUc,
      ]
        .filter(Boolean)
        .join(', '));
    } else {
      const cleanedRaw = stripCharacterCountTags(slot?.prompt || '', false);
      const cleaned = gender === 'female' ? normalizeCosplayTags(cleanedRaw, null, false) : cleanedRaw;
      if (!cleaned) continue;
      const hasGenderPrefix =
        gender === 'male'
          ? /^(?:boy|man|male)\b/i.test(cleaned)
          : /^(?:girl|woman|female)\b/i.test(cleaned);
      slotPrompt = hasGenderPrefix ? cleaned : `${gender === 'male' ? 'boy' : 'girl'}, ${cleaned}`;
      if (gender === 'male' && !slotUc) {
        slotUc = 'feminine, girl, breasts';
      }
    }

    const hasValidCoord =
      typeof slot?.x === 'number' &&
      typeof slot?.y === 'number' &&
      Number.isFinite(slot.x) &&
      Number.isFinite(slot.y);
    const center = hasValidCoord
      ? {
          x: Math.max(0.05, Math.min(0.95, Number(slot.x.toFixed(2)))),
          y: Math.max(0.05, Math.min(0.95, Number(slot.y.toFixed(2)))),
        }
      : { x: 0.5, y: 0.5 };

    compiledChars.push({
      label,
      gender,
      prompt: slotPrompt,
      uc: slotUc,
      center,
      hasExplicitCoord: hasValidCoord,
    });
  }

  const isZeroChar = compiledChars.length === 0;
  let baseCaption = String(plan?.base_caption || '').trim();
  const hasBustyChar = rawChars.some(slot => {
    const ch = slot?.character_id ? getCharacter(slot.character_id) || (fallbackChar?.id === slot.character_id ? fallbackChar : null) : null;
    const cup = String(ch?.cup_size || '').trim().toUpperCase().replace(/[^A-Z]/g, '').slice(0, 1);
    return ['E', 'F', 'G', 'H', 'I', 'J', 'K'].includes(cup);
  });
  if (hasBustyChar) {
    baseCaption = baseCaption.replace(/\bpetite\b/gi, 'short stature, curvy').replace(/\b(?:lace\s+)?bralette\b/gi, 'underwire lace bra');
  }

  // Strip conflicting count tags, normalize any cosplay syntax in baseCaption (never touching a DB char's own canonical tag!),
  // and rebuild accurate canonical subject count from actual slots
  const dbIdentityJoined = rawChars
    .map(sl => {
      const ch = sl?.character_id
        ? getCharacter(sl.character_id) || (fallbackChar?.id === sl.character_id ? fallbackChar : null)
        : null;
      return [ch?.nai_faceclaim_tag || '', ch?.nai_identity_tags || ''].filter(Boolean).join(', ');
    })
    .filter(Boolean)
    .join(', ');
  const povMaleCount = Math.max(0, Number(plan?.pov_male_count) || 0);
  const isPov = Boolean(plan?.is_pov || povMaleCount > 0 || /\bpov\b/i.test(baseCaption));
  const combinedSceneSignal = `${baseCaption}, ${compiledChars.map(c => c.prompt).join(', ')}`;
  const hasExplicitMaleInteraction =
    povMaleCount > 0 ||
    /\b(?:hetero|penis|paizuri|fellatio|deepthroat|blowjob|cowgirl|doggystyle|missionary|spooning\s+sex|vaginal|anal|pov\s+crotch|cum\s+inside|internal\s+cumshot)\b/i.test(
      combinedSceneSignal
    );

  let strippedBase = normalizeCosplayTags(
    stripCharacterCountTags(baseCaption),
    { nai_identity_tags: dbIdentityJoined },
    false
  );
  if (isPov) {
    strippedBase = sanitizeFirstPersonPovTags(strippedBase);
    // Remove redundant standalone "pov" inside strippedBase because countPrefix already places "pov" up front
    strippedBase = strippedBase
      .split(',')
      .map(t => t.trim())
      .filter(t => t && !/^pov$/i.test(t))
      .join(', ');
  }
  const countPrefix = buildExpectedCountTags(compiledChars, {
    isPov,
    hasExplicitMaleInteraction,
    extraMaleCount: 0,
  });

  // SINGLE-CHARACTER UNIFIED STREAM (compiledChars.length === 1):
  // When there is only 1 visible character on screen (including 100% of 1v1 first-person POV scenes and solo portraits),
  // merge directly into a single unified basePrompt with characterPrompts = [] (zero V5 regional slot splitting,
  // zero base_caption + char_caption duplication, and zero need for anti-clone negative hacks!).
  if (compiledChars.length === 1) {
    const onlyChar = compiledChars[0];
    let singleBody = onlyChar.prompt.replace(/^(?:girl|woman|female|boy|man|male)\s*,\s*/i, '');
    if (isPov) {
      singleBody = sanitizeFirstPersonPovTags(singleBody)
        .split(',')
        .map(t => t.trim())
        .filter(t => t && !/^(?:pov|nsfw)$/i.test(t))
        .join(', ');
    }
    const extraRoomTags =
      rawChars[0]?.hasExplicitDetail && strippedBase
        ? strippedBase
            .split(',')
            .map(t => t.trim())
            .filter(t => t && !/^(?:pov|nsfw)$/i.test(t) && !singleBody.toLowerCase().includes(t.toLowerCase()))
        : [];
    const singlePrompt = [
      nsfw && !/\bnsfw\b/i.test(singleBody) ? 'nsfw' : '',
      countPrefix,
      singleBody,
      extraRoomTags.join(', '),
    ]
      .filter(Boolean)
      .join(', ');

    return {
      nsfw,
      isZeroChar: false,
      basePrompt: singlePrompt,
      characterPrompts: [],
      useCoords: false,
      baseExtraUc: onlyChar.uc || '',
      displayPrompt: singlePrompt,
      slotCount: 1,
      slotSummary: `${onlyChar.label}(${onlyChar.gender}${isPov ? ',pov-1slot' : ',1slot'})`,
    };
  }

  // ZERO-CHARACTER OR MULTI-CHARACTER (2+ visible characters on screen -> native V5 isolated char_captions slots!)
  const baseParts = [
    nsfw && !/\bnsfw\b/i.test(strippedBase) ? 'nsfw' : '',
    countPrefix,
    strippedBase,
  ].filter(Boolean);
  baseCaption = baseParts.join(', ');

  const useCoords =
    Boolean(plan?.use_coords) &&
    compiledChars.length > 1 &&
    compiledChars.some(c => c.hasExplicitCoord);

  const baseExtraUc = isZeroChar
    ? '1girl, 1boy, people, human, person, portrait, face, character'
    : '';

  const displayPrompt = compiledChars.length
    ? `${baseCaption} || ${compiledChars.map((c, i) => `[Char${i + 1}:${c.label}] ${c.prompt}`).join(' | ')}`
    : baseCaption;

  return {
    nsfw,
    isZeroChar,
    basePrompt: baseCaption,
    characterPrompts: compiledChars.map(c => ({
      prompt: c.prompt,
      uc: c.uc,
      center: c.center,
      enabled: true,
    })),
    useCoords,
    baseExtraUc,
    displayPrompt,
    slotCount: compiledChars.length,
    slotSummary: compiledChars.map(c => `${c.label}(${c.gender})`).join('+'),
  };
}

// Legacy helper kept for compatibility
export function buildCharacterNaiPrompt(character, outfitMode = 'everyday', sceneTags = '', includeNsfw = false) {
  const plan = buildFallbackNativePlan(character, outfitMode, sceneTags, includeNsfw);
  const compiled = compileNativeV5Scene(plan, character);
  return compiled.displayPrompt;
}
