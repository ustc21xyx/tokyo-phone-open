import { describeUser, getUserProfile, userNameInMemory } from './user_profile.js';
import fs from 'node:fs';
import path from 'node:path';
import { v4 as uuidv4 } from 'uuid';
import { LIVE_STATE_HOURS, liveStateAt, liveStateFieldWorldMs } from './live_state.js';
import { DATA_DIR, db, getCharacter, getSetting, listActiveCharacters, setSetting, upsertCharacter } from './db.js';
import {
  callLlm,
  callLlmStreamWithAutoContinue,
  expandAmbientCharacter,
  extractJsonFromLlm,
  generateLineReply,
  getProProfileModel,
  normalizeCast,
} from './ai_service.js';
import { pickFaceclaim } from './faceclaim_service.js';
import {
  compressedSceneMemories,
  discardOfflineCompression,
  holdOfflineCompression,
  reconcileOfflineCompression,
  scheduleOfflineCompression,
  visibleOfflineTurns,
} from './offline_compression.js';
import { applySceneContacts, beginSceneSettlement, OfflineSceneConflict } from './offline_settlement.js';
import { sceneMemoryGroups, timedSceneMemories } from './offline_memories.js';
import { enqueueNaiRender } from './nai_service.js';
import {
  formatWorldTime,
  formatRelativeWorldGap,
  nextWorldSlot,
  parseIsoLocalToWorldMs,
  worldTimeFromParts,
} from './world_time.js';
import { getWorldClock, updateWorldClock, formatChatTimestampTag } from './world_clock.js';
import {
  formatCharacterMoodLine,
  buildCharacterMemoryPromptBlock,
  buildOmniscientWorldContext,
  summarizeUnsettledOfflineTurns,
  applyRelationshipUpdate,
  getCharacterState,
  patchCharacterState,
  removeFulfilledPromises,
  recordCharacterMemory,
  applyIntimateDelta,
  getIntimateStats,
  CHAT_CHANNEL_LABELS,
  grantPlatformContact,
  linkCharacterChannelsOnFaceToFace,
  upsertBilateralPeerTie,
  evolveOffscreenWorld,
  generateProactiveLineMessages,
  maybeScheduleLineCompression,
  getUserMemoryLabel,
  getUserMemoryPromptRule,
} from './memory_service.js';

// ═══════════════════════════════════════════════════════════════
// OFFLINE WORLD (线下世界) — NATIVE SILLYTAVERN PRESET ENGINE
// Loads and compiles the user's active SillyTavern OpenAI preset
// verbatim (all enabled prompts, {{setvar}}/{{getvar}} macros,
// Tet <draft> COT, 抢话, 慢速推进, 日轻文风, 情色词例与呻吟指导,
// 角色心声, 6项行动选项), bridged seamlessly into Tokyo Phone's
// Flowing World Clock, Character Memory Engine, NovelAI V5, and
// once-per-scene Intimate Ledger Settlement!
// ═══════════════════════════════════════════════════════════════

const ST_PRESET_PATHS = [
  path.join(DATA_DIR, 'st_offline_preset.json'),
  path.resolve(DATA_DIR, '..', '..', 'shared', 'st_offline_preset.json'),
  path.resolve(DATA_DIR, '..', 'shared', 'st_offline_preset.json'),
];

let cachedPreset = null;
let cachedPresetMtime = 0;

function loadSillyTavernPreset() {
  for (const p of ST_PRESET_PATHS) {
    try {
      if (!fs.existsSync(p)) continue;
      const stat = fs.statSync(p);
      if (cachedPreset && cachedPresetMtime === stat.mtimeMs) return cachedPreset;
      const raw = JSON.parse(fs.readFileSync(p, 'utf-8'));
      cachedPreset = raw;
      cachedPresetMtime = stat.mtimeMs;
      return raw;
    } catch (e) {
      console.warn('[offline_preset] Failed to load preset at', p, e?.message || e);
    }
  }
  return null;
}

// Parse balanced {{setvar::key::value}} / {{getvar::key}} macros faithfully (supports nested newlines!)
function processStMacros(text, vars, { userName, charNames }) {
  let s = String(text || '');
  // Replace {{user}} / {{char}}
  s = s.replace(/\{\{user\}\}/gi, userName || '你');
  s = s.replace(/\{\{char\}\}/gi, charNames || '角色');
  // Strip ST comments {{// ...}} and {{trim}}
  s = s.replace(/\{\{\/\/[\s\S]*?\}\}/g, '');
  s = s.replace(/\{\{trim\}\}/gi, '');

  // Evaluate {{setvar::name::value}} (walk left-to-right supporting multi-line values)
  let out = '';
  let i = 0;
  while (i < s.length) {
    const start = s.indexOf('{{setvar::', i);
    if (start < 0) {
      out += s.slice(i);
      break;
    }
    out += s.slice(i, start);
    const keyStart = start + '{{setvar::'.length;
    const sep = s.indexOf('::', keyStart);
    if (sep < 0) {
      out += s.slice(start);
      break;
    }
    const key = s.slice(keyStart, sep).trim();
    // Find matching closing }} (handling nested {{...}} if any)
    let depth = 1;
    let j = sep + 2;
    while (j < s.length - 1 && depth > 0) {
      if (s[j] === '{' && s[j + 1] === '{') {
        depth++;
        j += 2;
      } else if (s[j] === '}' && s[j + 1] === '}') {
        depth--;
        if (depth === 0) break;
        j += 2;
      } else {
        j++;
      }
    }
    if (depth !== 0) {
      out += s.slice(start);
      break;
    }
    const val = s.slice(sep + 2, j);
    vars.set(key, val);
    i = j + 2;
  }

  // Evaluate {{getvar::name}} (two passes in case a var references another var)
  for (let pass = 0; pass < 2; pass++) {
    out = out.replace(/\{\{getvar::([^}]+)\}\}/gi, (_m, k) => {
      const key = String(k || '').trim();
      return vars.has(key) ? String(vars.get(key) || '') : '';
    });
  }
  return out.replace(/\n{4,}/g, '\n\n\n').trim();
}

const sessionStrangerSeeds = new Map();

function getOrPickSessionStrangerSeed(sessionId) {
  if (sessionId && sessionStrangerSeeds.has(sessionId)) {
    return sessionStrangerSeeds.get(sessionId);
  }
  const picked = pickFaceclaim();
  if (sessionId && picked) {
    sessionStrangerSeeds.set(sessionId, picked);
  }
  return picked;
}

function buildCharDescriptionBlock(chars, location = '', sessionId = '') {
  if (!chars.length) {
    const fcPick = getOrPickSessionStrangerSeed(sessionId);
    const fc = fcPick?.entry;
    const seedHint = fc
      ? `- 【本场预备「全新陌生人」外貌种子（仅当剧情自然邂逅档案库之外、从未见过的新女性并展开互动时采用；纯独处看景时无需强行出场）】：年龄 ${fc.age_range?.[0] || 20}~${fc.age_range?.[1] || 27}岁区间｜身高 ${fc.height_cm}cm / ${fc.weight_kg}kg / ${fc.cup_size}杯（B${fc.bust_cm}-W${fc.waist_cm}-H${fc.hip_cm}）｜体态：${fc.body_notes}｜五官发色瞳色特征：${fc.hair_eyes_marks}。一旦这位新女性正式登场与你搭话/互动，请严格按上述发色、瞳色与体态描写她，并在本幕末尾 <scene_ill> 中填写 "new_stranger" 对象（哪怕正文中双方还没互报姓名，也在 new_stranger.name 里定好她的真实姓名供系统建档绑定立绘）且 cast 填 ["self"]！`
      : `- 若剧情中自然邂逅了档案库之外的新女性，请在 <scene_ill> 填写 "new_stranger" 对象以便系统自动为她建档。`;
    return [
      `═══ 本场模式：独自外出 / 东京自由漫步（开场暂无指定同行角色）═══`,
      `- 当前用户独自一人在东京「${location || '街头'}」自由探索。请重点刻画东京当下时辰的真实光影、街道与室内氛围、环境音、路人烟火气与用户的自由行动。`,
      `- 【三种自然展开方向（顺着用户意图与东京街头偶发性自然推进）】：`,
      `  1) 安静独处探索：若用户只是想逛街、看景、吃拉面或小酌放空，完全尊重独处节奏，行动选项里也可以提供1~2个可能触发街头小插曲/搭话的探索方向；`,
      `  2) 偶遇已认识/同城的常驻人物：若用户在对应街区自然撞见下方【东京常驻人物 Lite 世界书】中的人物或如约碰面，在 <scene_ill> 填 "join_char_ids":["该角色id"] 即可无缝入场；`,
      `  3) 邂逅从未见过的全新人物（完全支持！）：在书店角落、避雨屋檐、咖啡馆吧台、唱片行、便利店、公园长椅等场景，完全有机会偶然邂逅一位此前从未在任何软件上见过的全新东京女性！`,
      seedHint,
    ].join('\n');
  }
  return chars
    .map(char => {
      const pro = char.pro_profile && typeof char.pro_profile === 'object' ? char.pro_profile : {};
      const nsfw = char.nsfw_preferences || {};
      const memBlock = buildCharacterMemoryPromptBlock(char, 'offline', { excludeSessionId: sessionId });
      const parts = [
        `═══ 本场已载入角色档案【${char.name}】（id="${char.id}"，${char.english_name || ''}，${char.age}岁，${char.nationality}，常驻东京${char.tokyo_ward}，${char.occupation}）═══`,
        `- 外貌身材：${char.height_cm}cm / ${char.weight_kg}kg / ${char.cup_size}杯（B${char.bust_cm}-W${char.waist_cm}-H${char.hip_cm}）；${char.body_notes}；${char.hair_eyes_marks}`,
        char.style_marks ? `- 妆造饰品与个人标志：${char.style_marks}` : '',
        char.platform_persona ? `- 平台公域形象与网感：${char.platform_persona}` : '',
        char.creator_niche ? `- 平台创作赛道与尺度偏好：${char.creator_niche}` : '',
        `- 对外印象：${char.public_persona}`,
        `- 私下真实：${char.private_persona}${char.secret_side ? ` ｜ 私下侧面：${char.secret_side}` : ''}`,
        `- 说话风格：${char.speech_style}`,
        pro.relationship ? `- 与你的既定关系：${pro.relationship}` : '',
        formatCharacterMoodLine(char),
        char.backstory ? `- 人生履历与过往经历：\n${char.backstory}` : '',
        pro.self_narration ? `- 内心独白底色：\n${pro.self_narration}` : '',
        Array.isArray(pro.voice_social) && pro.voice_social.length ? `- 对外语感参考：${pro.voice_social.join(' / ')}` : '',
        Array.isArray(pro.voice_inner) && pro.voice_inner.length ? `- 私密语感参考：${pro.voice_inner.join(' / ')}` : '',
        Array.isArray(pro.voice_others) && pro.voice_others.length ? `- 旁人评价参考：${pro.voice_others.join(' / ')}` : '',
        pro.author_notes ? `- 作者防OOC校准底色：${pro.author_notes}` : '',
        Array.isArray(pro.life_anchors) && pro.life_anchors.length
          ? `- 生活感官锚点（自然生发勿复读）：${pro.life_anchors.map(a => (typeof a === 'string' ? a : `${a.title}:${a.detail}`)).join('；')}`
          : '',
        `- 成人 18+ 亲密与癖好档案：风格=${nsfw.style || ''} ｜ 主被动=${nsfw.dynamics || ''} ｜ 敏感点=${(nsfw.turn_ons || []).join('、')} ｜ XP=${(nsfw.fetish_tags || []).join('/')} ｜ 节奏=${nsfw.pacing || ''} ｜ 底线=${nsfw.limits || char.boundaries || ''}`,
        (() => {
          const apps = char.apps_enabled || {};
          const owned = [
            `私人LINE(${char.line_unlocked ? '对方已有' : '对方未有'})`,
            apps.x ? `X主号(${char.x_handle || '@' + char.id})` : '',
            apps.x && char.x_alt_handle ? `X小号(${char.x_alt_handle}·${char.alt_unlocked ? '对方已知' : '对方未知'})` : '',
            apps.onlyfans ? `OnlyFans(${char.of_handle || '@' + char.id})` : '',
            apps.phub ? `PornHub(${char.phub_channel || char.name})` : '',
            apps.dating ? 'Tinder' : '',
            apps.pure ? 'Pure闪约' : '',
            apps.velvet ? 'Velvet' : '',
          ].filter(Boolean);
          return `- 手机平台账号现状：${owned.join(' / ')}`;
        })(),
        memBlock,
      ];
      return parts.filter(Boolean).join('\n');
    })
    .join('\n\n');
}

function buildScenarioBridgeBlock(session, chars, wc, historyTurns = [], { loaded = [], mentioned = [] } = {}) {
  const label = list => list.map(c => `${c.name}(id="${c.id}")`).join('、');
  const loadedIds = new Set(loaded.map(c => c.id));
  const already = mentioned.filter(c => !loadedIds.has(c.id));
  // @ 只负责「点名」和「载入档案」：名单（character_ids）就是「上下文里加载了谁」，被 @ 的人进名单，但不等于叫她到场。
  const mentionNote = mentioned.length
    ? [
        `【本轮 @ 点名】用户在本轮输入里 @ 了：${label(mentioned)}。输入里的「@名字」只是点名标记，不是台词原文，不要原样念出「@」；它表示用户这句话在提到或指向对方。`,
        already.length ? `其中 ${label(already)} 的档案早已载入：这句话指向对方，若对方此刻在场请让对方作出回应。` : '',
        loaded.length
          ? `其中 ${label(loaded)} 的完整档案与记忆因这次 @ 已载入（见上方「登场角色」），供你准确写出与对方有关的内容——比如回忆、谈起对方、查看对方的消息、让在场角色议论对方。@ 只表示调阅档案，不代表对方此刻就在现场：对方是否出场完全按剧情与对方的现状自然决定，不要因为被 @ 就强行让对方出现。对方知道什么仍严格按她自己的档案与记忆，在场角色也不会因为用户 @ 了谁而知道什么。`
          : '',
      ]
        .filter(Boolean)
        .join('\n')
    : '';
  const globalExtra = String(getSetting('llm_system_extra', '') || '').trim();
  const gateNote =
    '【关系与情感节奏自然演绎】请依据每位角色与你的既定关系、眼中的你、已生效的深层认知/心理刻印、过往记忆以及她本人的性格与处境顺其自然地演绎：不套生硬的阶段标签或道德说教，同时尊重成年人真实的情感惯性与现实分寸——好感、信任与长久心结的松动需要真实相处沉淀，往往伴随试探、顾虑、体面距离或事后回神，单次善意或一场越界未必等同于深层依恋或心防尽除。';

  const weekdayMap = { 周日: '星期日', 周一: '星期一', 周二: '星期二', 周三: '星期三', 周四: '星期四', 周五: '星期五', 周六: '星期六' };
  const periodChar = wc.hour < 9 ? '朝' : wc.hour < 17 ? '昼' : wc.hour < 19 ? '暮' : '夜';
  const exactSceneTimeSample = `${wc.iso_local.replace(' ', 'T')}|${weekdayMap[wc.weekday_str] || wc.weekday_str}|${periodChar}|${wc.weather}`;
  // Active scene characters already have their full Pro + full memory timeline loaded above,
  // so every OTHER resident (preset/custom/locked) character stays loaded as a permanent Lite card + shared memory!
  const worldTruthBlock = buildOmniscientWorldContext(chars.map(c => c.id), {
    mode: 'offline',
    currentLocation: session.location,
    excludeSessionId: session.id,
    sessionStartWorldMs: Number(session.started_world_ms) || 0,
    sessionCreatedAt: Number(session.created_at) || 0,
  });

  return [
    `【当前东京线下世界时空锚点（必须严格承接，不可自行乱改年份日期）】`,
    `- 场景标题：${session.title}`,
    `- 当前基准地点（指「你」此刻所在的镜头位置；若开场补充说明或本轮行动使你身在别处，以实际剧情为准并在 <scene_ill>.location 同步更新）：${session.location}`,
    `- 当前基准时间（<scene_time> 按本轮角色实际发生的对话与动作物理耗时自然推进，不要把慢镜头描写字数当成流逝时长：哪怕正文细腻写了一两千字，若实际只是当面接几句话、一个动作神态或连续互动中的一问一答，现实里往往只过去十几秒到半分钟，<scene_time> 保持同一分钟不变（+0 分钟）或仅 +1 分钟最为自然，不必每轮往 5~10 分钟累加；平行切镜头写同时刻另一边时对准该处实际时间；当用户提出「跳转到」某处时，镜头与时间直接落在目标那一刻，省去中间过渡，用之后的描写侧面暗示即可）：${exactSceneTimeSample}（${wc.full_label}，天气：${wc.weather}）`,
    `- 时间跨度留白分寸：记忆与聊天仅收录重点片段；若当前日期距上一场记录跨过了较长空白期，不要机械地因为“没留记录”就一律脑补成突然失踪断联——期间双方是否有过日常交集、联系多寡，完全按各位角色与你的当前关系深浅、生活距离（如同居/邻里/恋人 vs 普通低频熟人 vs 冷战疏远）与性格合理对待即可，作为自然背景无需刻意提起或解释这段空白期。`,
    `- 本场已载入档案角色：${
      chars.length
        ? `${chars.map(c => `${c.name}(id="${c.id}")`).join('、')}（注：勾选或载入角色仅代表将其完整档案与记忆纳入本场上下文，不等于所有人开场或同一时刻都与你在同一地点碰面；此刻谁在「${session.location}」与你当面相处、谁仍在各自原本所在位置，请结合用户的开场/补充说明、已有约定以及上方每位角色的「当前所在 / 此刻状态」自然判定，切勿把未到场的角色强行归拢到同一地点）`
        : '独自外出中（若剧情中正式遇见世界书里的常驻人物，在 <scene_ill> 填 "join_char_ids":["角色id"] 即可无缝入场并升格 Pro）'
    }`,
    gateNote,
    mentionNote,
    worldTruthBlock,
    `【对白引号偏好】所有口语对白一律使用日文直角引号「……」（嵌套引用用『……』），不使用中文弯引号“……”。`,
    (() => {
      const lastNarrWithTags = [...(historyTurns || [])].reverse().find(t => t.role === 'narrator' && t.image_scene_tags);
      const castSample = chars.length ? `"${chars[0].name}: English pose, expression & outfit tags"` : '';
      return [
        `【东京手机插画与状态同步小尾巴（放在 </action> 之后最末尾，不影响正文与选项）】`,
        `请在 </action> 闭合标签之后，另起一行附带一段极简 JSON 用于手机端按需生成 16:9 第一人称 POV 场景插画与更新地点穿着：`,
        lastNarrWithTags
          ? `- 上一幕插画已用的英文穿搭与画面词参考（若本幕未换衣或未脱衣，请直接沿用相同的英文衣物词以保持前后服装一致；若发生换装/褪衣则如实更新）：${String(lastNarrWithTags.image_scene_tags).slice(0, 260)}`
          : '',
        `- 外貌与临场状态：角色常态底模外貌已由底层角色 tag 自动绑定，平时无需重复默认发色瞳色；若本幕剧情出现扎发/盘发、出浴湿发、凌乱发丝、戴摘眼镜/墨镜、特殊妆造或假发美瞳等临时外貌变化，请直接在对应角色 cast 槽位或单人 scene_tags 中写出对应英文 Danbooru 词。`,
        `- 焦点优先，不必强行全员出镜：镜头就是「你」自己的双眼！哪怕本场有多位角色在场，也只选当前最贴近你视线焦点的角色出镜——当某一幕重点是与其中一位角色的近景/贴身互动（例如某人闭眼靠在你肩窝抓着你衣摆、贴耳低语或坐你腿上，而另一人在一旁拍照/说话/走开），cast 只填焦点那一位角色（格式 ["角色姓名: 她的英文动作、表情与穿搭"]），拍干净纯粹的单人近景特写，不要为了凑齐人数硬把所有人塞进同一张图导致动作错位！`,
        `- 真正多人并排同框时必须分槽写动作：只有当两位角色真的同时处在你的视线正前方（如并排坐在桌对面或同床看向你）才填多人，且每位都必须写成 "角色姓名: 该角色专属的英文动作、表情与穿搭"，公共环境光影写在 scene_tags（切勿把原创中英文人名写进英文标签，也绝不要写 "male: ..." 或 "faceless male"）！`,
        `- 谨慎使用 pov hands：scene_tags 开头带 pov；仅当你的手正在画面前景捏脸、擦嘴角、握住手腕等明确手部局部动作时才加 pov hands（普通对坐、靠肩、看人说话时只写 pov，避免画面两侧冒出悬空双手）；下身亲密交合可用 pov crotch, penis；不写 faceless male 或 1boy。`,
        `- 第一人称镜头物理原则（防画反）：镜头就是「你」自己的双眼，画面里不画男主头部！因此：① 景别与部位要一致——若本幕拍上半身/贴脸近景（close-up / upper body），就只写镜头框内能看到的上半身动作（不要同时塞入镜头外的下身 pov crotch / penis / vaginal sex 以免模型在脸旁错画躯干）；② 当剧情是「你亲吻/含吸她的胸部」或「她把胸乳凑到你嘴边」时，由于画面里只有她一张嘴，不要写 breast sucking / viewer's mouth（扩散模型会把 sucking 安到她自己嘴上画反！），请直接按你双眼此刻看到的真实构图描写她当前的实际姿势（如她搂着你脖颈俯身贴近镜头、胸乳在近景前景、低头羞赧垂眸看你：presenting breasts, breasts close-up, wet nipples, looking down at viewer + 她双手在剧情中的真实位置）。`,
        chars.length === 0
          ? `- 若本幕正式邂逅了档案库之外的【全新女性角色】并产生互动，务必在 <scene_ill> 里附上 "new_stranger":{"name":"中文全名","english_name":"English Name","age":22,"nationality":"日本","ward":"常驻街区","occupation":"具体职业或学校","style_marks":"妆造饰品标志","public_persona":"外在气质性格","private_persona":"私下真实侧面","speech_style":"说话口吻","current_outfit":"本幕穿着(中文)","outfit_en":"English clothing tags","line_exchanged":false,"shared_platforms":[]}（若本幕给了某平台联系方式如 line/x/x_alt/onlyfans/phub/dating/pure/velvet 可填进 shared_platforms），并将 cast 设为 ["self"]（未邂逅新人则 new_stranger 填 null 或省略）！`
          : `- 若本幕剧情中某位角色把自己的任意平台联系方式（line / x / x_alt / onlyfans / phub / dating / pure / velvet）给了你，在 <scene_ill> 填 "shared_contacts":[{"char_id":"角色id","platform":"平台名"}]（没给则填 []）。`,
        `- 只有本轮全程独处、未与角色发生任何互动（包括私信、电话和交换联系方式）时，solo 才填 true、cast 填 []。仅仅想起或 @ 调阅档案不算互动。不确定填 false。`,
        `- join_char_ids 只填写本轮真正与用户当面见面的角色 id，已经载入档案的角色初次到场也要填。仅仅 @、提起名字、电话或私信、远处的平行镜头都不算见面。`,
        `- 若用户本轮要给某位场外人物发/回 LINE（无论是逐字指定还是交代大意由你在正文里代为打出，或拍张照发过去），正文写到发出为止（不要在正文里编造对方回信），并务必把正文里实际发出的完整消息同步填入 <scene_ill> 的 "sent_line_messages":[{"char_id":"对方id或姓名","text":"正文里实际发出的文字内容","photo_desc":"若拍了照填画面文字描述，没拍留空"}]（本轮确实未向场外人物发消息时才填 []）。`,
        `<scene_ill>{"location":"当前镜头所在具体地点","solo":false,"join_char_ids":[],"shared_contacts":[],"line_unlocked_ids":[],"sent_line_messages":[],"new_stranger":null,"location_updates":{"角色id":"若该角色所在位置变化才填"},"outfit_updates":{"角色id":"若穿着变化才填"},"mood_updates":{"角色id":"2~4字心情"},"nsfw":false,"cast":[${castSample}],"outfit_mode":"custom","scene_tags":"pov, shared setting, lighting & camera framing tags only when multi-char, or full single-char POV pose/outfit/lighting tags (NO OC names / NO faceless male / NO 1boy / NO gratuitous pov hands)"}</scene_ill>`,
      ].filter(Boolean).join('\n');
    })(),
    globalExtra ? `【补充世界设定】\n${globalExtra}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

// ═══ @角色：在外出输入里写「@名字」，把她的完整档案与记忆载入上下文（Lite -> Pro）═══
// 名单（character_ids）维护的就是「上下文里加载了谁」：被 @ 的人直接进名单，之后每一轮都带着她的档案，顶部条也显示她。
// @ 不代表叫她到场，是否出场由剧情决定；旁白用 join_char_ids 载入没被 @ 的人，走的是同一份名单。
const MENTION_LOAD_PER_TURN = 3;

// 一个角色可以被怎么称呼：全名、名字分段（「·」「・」空格）、英文名及其分段、id；三到四个汉字的名字再加后两字（名）。
function mentionVariants(char) {
  const out = new Set();
  const add = s => {
    const v = String(s || '').trim().toLowerCase();
    if (v.length >= 2) out.add(v);
  };
  const name = String(char.name || '').trim();
  add(name);
  add(name.replace(/\s+/g, ''));
  for (const part of name.split(/[·・•\s]+/)) add(part);
  if (/^[㐀-鿿]{3,4}$/.test(name)) add(name.slice(-2));
  const english = String(char.english_name || '').trim();
  add(english);
  for (const part of english.split(/\s+/)) if (part.length >= 3) add(part);
  add(char.id);
  return [...out];
}

// 从输入里找出被 @ 的角色（按出现顺序、去重）。「@小夏你好」这种紧贴着写的也能认：取最长的名字前缀；
// 两个不同角色同样长地匹配上时视为有歧义，不猜。邮箱里的 @ 不算。
export function resolveOfflineMentions(text, candidates = []) {
  const src = String(text || '').replace(/＠/g, '@');
  if (!src.includes('@')) return [];
  const table = candidates.map(char => ({ char, variants: mentionVariants(char) }));
  const found = [];
  for (const m of src.matchAll(/(^|[^A-Za-z0-9_.])@/g)) {
    const from = m.index + m[0].length;
    const tail = src.slice(from, from + 40).split(/\n/)[0].toLowerCase();
    let bestLen = 0;
    let best = [];
    for (const { char, variants } of table) {
      for (const v of variants) {
        if (v.length < bestLen || !tail.startsWith(v)) continue;
        // 英文名要在单词边界结束，免得 @ann 抓走 @annabel
        if (/^[a-z0-9 .'-]+$/.test(v) && /[a-z0-9]/.test(tail[v.length] || '')) continue;
        if (v.length > bestLen) {
          bestLen = v.length;
          best = [char];
        } else if (!best.includes(char)) {
          best.push(char);
        }
      }
    }
    if (best.length === 1 && !found.some(c => c.id === best[0].id)) found.push(best[0]);
  }
  return found;
}

// 这一轮的名单：chars 是上下文里已经加载的人加上这轮新被 @ 到的人（新载入的立刻写进 character_ids，之后每轮都带着）；
// loaded 是这轮新载入的，mentioned 是这轮被 @ 到的所有人。
function buildTurnCast(session, userText) {
  const castIds = JSON.parse(session.character_ids || '[]');
  const cast = castIds.map(id => getCharacter(id)).filter(Boolean);
  const inCast = new Set(cast.map(c => c.id));
  const pool = [...listActiveCharacters().filter(c => c.source !== 'ambient' && !inCast.has(c.id)), ...cast];
  const mentioned = resolveOfflineMentions(userText, pool);
  const loaded = mentioned.filter(c => !inCast.has(c.id)).slice(0, MENTION_LOAD_PER_TURN);
  if (loaded.length) {
    db.prepare('UPDATE offline_sessions SET character_ids = ?, updated_at = ? WHERE id = ?').run(
      JSON.stringify([...castIds, ...loaded.map(c => c.id)]),
      Date.now(),
      session.id
    );
  }
  const loadedIds = new Set(loaded.map(c => c.id));
  return {
    chars: [...cast, ...loaded],
    loaded,
    mentioned: mentioned.filter(c => inCast.has(c.id) || loadedIds.has(c.id)),
  };
}

function resolveSessionSceneBaseClock(session, prevTurns = null) {
  const wc = getWorldClock();
  if (!session) return wc;
  let lastSceneMs = Number(session.last_world_ms) || 0;
  if (Array.isArray(prevTurns) && prevTurns.length > 0) {
    const lastNarr = [...prevTurns].reverse().find(t => t.role === 'narrator' && Number(t.world_ms) > 0);
    if (lastNarr) lastSceneMs = Number(lastNarr.world_ms);
    else if (Number(prevTurns[prevTurns.length - 1]?.world_ms) > 0) {
      lastSceneMs = Number(prevTurns[prevTurns.length - 1].world_ms);
    }
  } else if (!lastSceneMs && Number(session.started_world_ms) > 0) {
    lastSceneMs = Number(session.started_world_ms);
  }
  if (!lastSceneMs) return wc;

  const latestChatRow = db
    .prepare('SELECT MAX(world_time_ms) AS max_ms FROM line_messages WHERE world_time_ms > 0')
    .get();
  const latestChatMs = Number(latestChatRow?.max_ms) || 0;
  const minRequiredMs = Math.max(lastSceneMs, latestChatMs);

  // Pin scene baseline to the previous turn's clock when world_clock only drifted slightly during reading/polling.
  if (wc.world_ms >= minRequiredMs && wc.world_ms - minRequiredMs <= 20 * 60_000) {
    return { ...wc, ...formatWorldTime(minRequiredMs) };
  }
  if (wc.world_ms < lastSceneMs && lastSceneMs - wc.world_ms <= 20 * 60_000) {
    return { ...wc, ...formatWorldTime(lastSceneMs) };
  }
  return wc;
}

// Compile the full message array directly from the user's active SillyTavern preset!
export function compileOfflineMessages(session, chars, historyTurns, latestUserContent, { loaded = [], mentioned = [] } = {}) {
  const preset = loadSillyTavernPreset();
  const wc = resolveSessionSceneBaseClock(session, historyTurns);
  const userProfile = getUserProfile();
  const userName = userProfile.name;
  const charNames = chars.length ? chars.map(c => c.name).join('、') : '东京都市与同行者';

  const charDesc = buildCharDescriptionBlock(chars, session.location, session.id);
  const personaDesc = `用户（<user> / 「你」）：${userName}${userProfile.ward ? `，常驻东京${userProfile.ward}` : ''}。${userProfile.bio}`;
  const scenarioDesc = buildScenarioBridgeBlock(session, chars, wc, historyTurns, { loaded, mentioned });
  const { compressed, turns: visibleTurns } = visibleOfflineTurns(session.id, historyTurns);
  const compressedNote = compressed
    ? '【本场更早的剧情已整理进各登场角色的个人时间线记忆，下面只保留尚未整理的原文；请结合记忆连贯续写】'
    : '';

  if (!preset || !Array.isArray(preset.prompts)) {
    // Safety fallback if preset file somehow missing
    const msgs = [
      { role: 'system', content: [charDesc, personaDesc, scenarioDesc, compressedNote].filter(Boolean).join('\n\n') },
    ];
    for (const t of visibleTurns) {
      msgs.push({
        role: t.role === 'user' ? 'user' : 'assistant',
        content: t.role === 'user' ? t.content : `<now_plot>\n${t.content}\n</now_plot>`,
      });
    }
    msgs.push({ role: 'user', content: `<latest_input>\n${latestUserContent}\n</latest_input>` });
    return { messages: msgs, temperature: 1.0 };
  }

  const orderEntry =
    (preset.prompt_order || []).find(x => x.character_id === 100001) ||
    (preset.prompt_order || [])[0] ||
    { order: [] };
  const promptMap = new Map(preset.prompts.map(p => [p.identifier, p]));
  const vars = new Map();
  const rawMessages = [];

  const pushMsg = (role, content) => {
    const clean = String(content || '').trim();
    if (!clean) return;
    const normRole = role === 'user' || role === 'assistant' ? role : 'system';
    rawMessages.push({ role: normRole, content: clean });
  };

  for (const item of orderEntry.order || []) {
    if (!item.enabled) continue;
    const pr = promptMap.get(item.identifier);
    if (!pr) continue;

    if (pr.marker) {
      if (item.identifier === 'charDescription') {
        pushMsg('system', charDesc);
      } else if (item.identifier === 'personaDescription') {
        pushMsg('system', personaDesc);
      } else if (item.identifier === 'scenario') {
        pushMsg('system', scenarioDesc);
      } else if (item.identifier === 'chatHistory') {
        pushMsg('system', compressedNote);
        for (const t of visibleTurns) {
          if (t.role === 'user') {
            pushMsg('user', `[${t.scene_time_label || ''}]\n${t.content}`);
          } else {
            let stStr = t.scene_time_label || '';
            if (Number(t.world_ms) > 0) {
              const tf = formatWorldTime(Number(t.world_ms));
              stStr = `${tf.iso_local.replace(' ', 'T')}|${tf.weekday_str.replace('周', '星期')}`;
            }
            const stHeader = stStr ? `<scene_time>\n${stStr}\n</scene_time>\n` : '';
            pushMsg('assistant', `${stHeader}<now_plot>\n${t.content}\n</now_plot>`);
          }
        }
        if (latestUserContent) {
          pushMsg(
            'user',
            `<latest_input>\n[当前基准时间 ${wc.short_label} · 地点 ${session.location}]\n${latestUserContent}\n</latest_input>`
          );
        }
      }
      continue;
    }

    const processed = processStMacros(pr.content || '', vars, { userName, charNames });
    if (processed) {
      pushMsg(pr.role || 'system', processed);
    }
  }

  // Merge consecutive same-role messages cleanly (matches SillyTavern squash/post-processing for Gemini/OpenAI APIs!)
  const merged = [];
  for (const m of rawMessages) {
    if (merged.length > 0 && merged[merged.length - 1].role === m.role) {
      merged[merged.length - 1].content += '\n\n' + m.content;
    } else {
      merged.push({ ...m });
    }
  }

  const presetTemp = Number(preset.temperature);
  const presetReasoningEffort = String(preset.reasoning_effort || 'low').trim().toLowerCase() || 'low';
  return {
    messages: merged,
    temperature: Number.isFinite(presetTemp) ? presetTemp : 1.0,
    reasoningEffort: presetReasoningEffort,
  };
}

function parseOfflineResponse(raw) {
  const text = String(raw || '').trim();
  let meta = {};

  // Parse <scene_ill> or legacy <scene_meta>
  const illMatch = text.match(/<scene_ill>([\s\S]*?)<\/scene_ill>/i) || text.match(/<scene_meta>([\s\S]*?)<\/scene_meta>/i) || text.match(/<scene_ill>([\s\S]+)$/i);
  if (illMatch) {
    try {
      meta = extractJsonFromLlm(illMatch[1]);
    } catch {}
  }

  // Parse SillyTavern <scene_time>YYYY-MM-DDTHH:mm|星期X|...|天气</scene_time>
  let sceneTimeRaw = '';
  const stMatch = text.match(/<scene_time>([\s\S]*?)<\/scene_time>/i);
  if (stMatch) {
    sceneTimeRaw = stMatch[1].trim();
  }

  // Extract ALL <now_plot>...</now_plot> blocks (preserving clean narrative prose)
  const plotBlocks = [];
  const plotRe = /<now_plot>([\s\S]*?)<\/now_plot>/gi;
  let pm;
  while ((pm = plotRe.exec(text)) !== null) {
    const body = pm[1].trim();
    if (body) plotBlocks.push(body);
  }
  let plot = plotBlocks.join('\n\n');
  if (!plot) {
    // Graceful fallback if <now_plot> was unclosed (e.g., after max auto-continue) or omitted
    const openIdx = text.search(/<now_plot>/i);
    if (openIdx >= 0) {
      plot = text
        .slice(openIdx + '<now_plot>'.length)
        .replace(/<action>[\s\S]*$/gi, '')
        .replace(/<scene_ill>[\s\S]*$/gi, '')
        .replace(/<\/now_plot>/gi, '')
        .trim();
    } else {
      plot = text
        .replace(/<draft>[\s\S]*?<\/draft>/gi, '')
        .replace(/<scene_time>[\s\S]*?<\/scene_time>/gi, '')
        .replace(/<scene_meta>[\s\S]*?<\/scene_meta>/gi, '')
        .replace(/<scene_ill>[\s\S]*?<\/scene_ill>/gi, '')
        .replace(/<action>[\s\S]*?<\/action>/gi, '')
        .trim();
    }
  }
  // Convert any stray curly quotes to crisp Japanese corner brackets
  plot = plot.replace(/“/g, '「').replace(/”/g, '」');

  const actions = [];
  const actionMatch = text.match(/<action>([\s\S]*?)<\/action>/i);
  if (actionMatch) {
    for (const line of actionMatch[1].split(/\r?\n/)) {
      const m = line.trim().match(/^\[Opt(\d+):([^\]]+)\]\s*(.+)$/);
      if (m) {
        actions.push({
          index: Number(m[1]),
          emoji: m[2].trim(),
          text: m[3].trim(),
        });
      }
    }
  }

  return {
    meta: meta && typeof meta === 'object' ? meta : {},
    sceneTimeRaw,
    plot: plot || text.slice(0, 1200),
    actions: actions.slice(0, 6),
  };
}

const generatingSessions = new Set();
const settlingSessions = new Set();
const stoppableGenerations = new Map(); // sid -> handle, only while the story can still be stopped
const sessionLastErrors = new Map();
const sessionStreamState = new Map(); // sid -> { text, status, continueCount }

// Lets the player stop a story that is being written. `lock` ends that window once the text is complete;
// `end` also releases whoever is waiting for the stop to take effect.
function beginStoppable(sessionId) {
  const prev = stoppableGenerations.get(sessionId);
  if (prev) {
    prev.superseded = true;
    try { prev.controller.abort(); } catch {}
  }
  const controller = new AbortController();
  let release;
  const handle = {
    controller,
    signal: controller.signal,
    superseded: false,
    outcome: {},
    finished: new Promise(resolve => { release = resolve; }),
    lock() {
      if (stoppableGenerations.get(sessionId) === handle) stoppableGenerations.delete(sessionId);
    },
    end() {
      handle.lock();
      release();
    },
    // Resolves with the promise, or immediately when stopped.
    async unlessStopped(promise) {
      let onAbort;
      const stopped = new Promise(resolve => {
        onAbort = resolve;
        controller.signal.addEventListener('abort', onAbort, { once: true });
      });
      try {
        await Promise.race([promise, stopped]);
      } finally {
        controller.signal.removeEventListener('abort', onAbort);
      }
      controller.signal.throwIfAborted();
    },
  };
  stoppableGenerations.set(sessionId, handle);
  return handle;
}

export async function stopOfflineGeneration(sessionId) {
  const handle = stoppableGenerations.get(sessionId);
  if (!handle) return { stopped: false };
  handle.controller.abort();
  await handle.finished;
  return { stopped: Boolean(handle.outcome.stopped), ...handle.outcome };
}

// A stopped reply keeps whatever prose had arrived, as SillyTavern does; its options and state changes are not applied.
function saveStoppedNarration(sessionId, turnIndex, liveRaw) {
  const plot = extractLivePlotPreview(liveRaw).trim();
  if (!plot) return false;
  const wc = getWorldClock();
  db.prepare(
    `INSERT INTO offline_turns (id, session_id, turn_index, role, content, scene_time_label, world_ms, actions_json, created_at)
     VALUES (?, ?, ?, 'narrator', ?, ?, ?, '[]', ?)`
  ).run(uuidv4(), sessionId, turnIndex, plot, wc.short_label, wc.world_ms, Date.now());
  db.prepare('UPDATE offline_sessions SET updated_at = ? WHERE id = ?').run(Date.now(), sessionId);
  scheduleOfflineCompression(sessionId);
  return true;
}

export function getActiveOfflineGenerationCount({ includeSettlements = true } = {}) {
  return generatingSessions.size + (includeSettlements ? settlingSessions.size : 0);
}

function extractLivePlotPreview(raw) {
  const s = String(raw || '');
  if (!s.trim()) return '';
  const openIdx = s.search(/<now_plot>/i);
  if (openIdx >= 0) {
    let body = s.slice(openIdx + '<now_plot>'.length);
    const closeIdx = body.search(/<\/now_plot>|<action>|<scene_ill>/i);
    if (closeIdx >= 0) body = body.slice(0, closeIdx);
    // Avoid flashing partial closing tags like "</now" at the tail
    body = body.replace(/<\/?[a-z_]*$/i, '');
    return body.replace(/“/g, '「').replace(/”/g, '」').trimStart();
  }
  // Still inside Tet <draft> COT or <scene_time>? Hide cleanly until <now_plot> starts!
  if (/<draft>|呀~欢迎欢迎|<scene_time>|<scene_meta>/i.test(s)) {
    return '';
  }
  return '';
}

// The outing preset explicitly means tomorrow, unlike the home shortcut.
const OUTING_PRESETS = new Map([
  ['evening', { hour: 18, minute: 30 }],
  ['night', { hour: 21, minute: 0 }],
  ['late_night', { hour: 23, minute: 30 }],
  ['next_morning', { hour: 9, minute: 30, tomorrow: true }],
]);

function applyStartTimeSelection({ startIso, timePreset, weather } = {}) {
  const wc = getWorldClock();
  const cleanWeather = String(weather || '').trim();
  const slot = OUTING_PRESETS.get(String(timePreset || '').trim().toLowerCase());
  const ms = parseIsoLocalToWorldMs(startIso) ?? (slot ? nextWorldSlot(wc.world_ms, slot) : null);
  const patch = {};
  if (cleanWeather && cleanWeather !== '保持当前') patch.weather = cleanWeather;
  if (ms !== null) patch.set_world_ms = ms;
  return Object.keys(patch).length ? updateWorldClock(patch) : wc;
}

function suggestedStartMs(iso, now) {
  const ms = parseIsoLocalToWorldMs(iso, { embedded: true });
  return ms !== null && ms >= now && ms - now <= 7 * 86_400_000 ? ms : null;
}

function hydrateSession(row) {
  if (!row) return null;
  let charIds = [];
  try {
    charIds = JSON.parse(row.character_ids || '[]');
  } catch {}
  const characters = charIds.map(id => getCharacter(id)).filter(Boolean);
  const { settle_clock_json: _settleClock, compressed_history_json: _compressed, ...publicRow } = row;
  const settling = settlingSessions.has(row.id);
  const turnCount = db.prepare('SELECT COUNT(*) as c FROM offline_turns WHERE session_id = ?').get(row.id)?.c || 0;
  return {
    ...publicRow,
    character_ids: charIds,
    characters: characters.map(c => ({
      id: c.id,
      name: c.name,
      avatar_url: c.avatar_url,
      tokyo_ward: c.tokyo_ward,
      occupation: c.occupation,
      mood: c.mood,
    })),
    turn_count: turnCount,
    generating: generatingSessions.has(row.id),
    settling,
    awaiting_settlement: row.status === 'active' && Boolean(_settleClock) && !settling,
    last_error: sessionLastErrors.get(row.id) || '',
  };
}

function hydrateTurn(row) {
  if (!row) return null;
  let actions = [];
  try {
    actions = JSON.parse(row.actions_json || '[]');
  } catch {}
  return {
    ...row,
    actions,
    image_nsfw: Boolean(row.image_nsfw),
  };
}

export function listOfflineSessions() {
  const rows = db.prepare('SELECT * FROM offline_sessions ORDER BY updated_at DESC LIMIT 40').all();
  return rows.map(hydrateSession);
}

export async function resumeOrphanedOpeningTurn(sessionId) {
  if (!sessionId || generatingSessions.has(sessionId) || settlingSessions.has(sessionId)) return;
  const sessionRow = db.prepare('SELECT * FROM offline_sessions WHERE id = ?').get(sessionId);
  if (!sessionRow || sessionRow.status !== 'active' || sessionRow.settle_clock_json) return;
  const existingTurns = db
    .prepare('SELECT * FROM offline_turns WHERE session_id = ? ORDER BY turn_index ASC, created_at ASC')
    .all(sessionId);
  if (existingTurns.some(t => t.role === 'narrator')) return;

  generatingSessions.add(sessionId);
  sessionLastErrors.delete(sessionId);
  sessionStreamState.set(sessionId, {
    text: '',
    status: '正在为你续上开场地点与第一幕剧情…',
    continueCount: 0,
  });
  const stop = beginStoppable(sessionId);
  let liveText = '';
  let openingTurnIdx = 0;

  try {
    let charIds = [];
    try {
      charIds = JSON.parse(sessionRow.character_ids || '[]');
    } catch {}
    const chars = charIds.map(id => getCharacter(id)).filter(Boolean);
    let activeWc = getWorldClock();
    let activeLoc = String(sessionRow.location || '').trim();
    const needSmartLoc = !activeLoc || activeLoc.includes('智能选点中');
    const needSmartTime = !Number(sessionRow.started_world_ms) || sessionRow.started_world_ms <= 0;

    if (needSmartLoc || needSmartTime) {
      const userTurn = existingTurns.find(t => t.role === 'user');
      const resolved = await resolveSmartOfflineStartContext({
        chars,
        location: needSmartLoc ? '' : activeLoc,
        needSmartTime,
        needSmartLocation: needSmartLoc,
        openingPrompt: userTurn?.content || '',
        signal: stop.signal,
      });
      stop.signal.throwIfAborted();
      activeWc = resolved.worldClock;
      activeLoc = resolved.location;
      const resolvedTitle = chars.length
        ? `${activeLoc} · ${chars.map(c => c.name).join(' & ')}`
        : `${activeLoc} · 独自漫步`;
      db.prepare(
        'UPDATE offline_sessions SET title = ?, location = ?, started_world_ms = ?, last_world_ms = ?, updated_at = ? WHERE id = ?'
      ).run(
        resolvedTitle,
        activeLoc,
        activeWc.world_ms,
        activeWc.world_ms,
        Date.now(),
        sessionId
      );
    }

    const refreshedSession = db.prepare('SELECT * FROM offline_sessions WHERE id = ?').get(sessionId);
    if (!refreshedSession) return;
    const userTurn = existingTurns.find(t => t.role === 'user');
    const turnIdx = existingTurns.length ? existingTurns[existingTurns.length - 1].turn_index + 1 : 0;
    openingTurnIdx = turnIdx;
    const openingText = userTurn?.content
      ? userTurn.content
      : chars.length === 1
        ? `（现在是 ${activeWc.full_label}，天气${activeWc.weather}。我此刻在「${activeLoc}」；请结合我与 ${chars[0].name} 的约定、近期私信与她当前的实际所在位置自然展开开场第一幕——若我们已有碰面约定或同在一处则顺势相见，若尚在赴约途中或分处两地也按真实空间位置自然铺陈。）`
        : chars.length > 1
          ? `（现在是 ${activeWc.full_label}，天气${activeWc.weather}。我此刻在「${activeLoc}」（本场已载入档案角色：${chars.map(c => c.name).join('、')}）。请结合各自的待兑现约定、近期私信与每位角色当前的实际所在位置自然展开开场第一幕——只有确实约在同一处或此刻同地相见的角色才在现场登场，其余尚未碰面的角色请保留在她们各自原本的位置，切勿把所有人强行凑到同一地点。）`
          : `（现在是 ${activeWc.full_label}，天气${activeWc.weather}。我独自一人来到了东京「${activeLoc}」。请以东京真实都市氛围、光影与烟火气自然展开独自外出的开场第一幕。）`;

    const { messages, temperature, reasoningEffort } = compileOfflineMessages(refreshedSession, chars, [], openingText);
    const { text: raw } = await callLlmStreamWithAutoContinue(messages, {
      model: getProProfileModel(),
      temperature,
      reasoningEffort: reasoningEffort || 'low',
      idleTimeoutMs: 90000,
      maxTotalMs: 300000,
      maxContinues: 10,
      requireClosingTag: '</action>',
      completeCheck: raw => /<\/scene_ill>/i.test(raw),
      signal: stop.signal,
      onUpdate: ({ raw: liveRaw, continueCount, status }) => {
        liveText = liveRaw || liveText;
        const preview = extractLivePlotPreview(liveRaw);
        sessionStreamState.set(sessionId, {
          text: preview,
          status: preview ? status : continueCount > 0 ? status : '特图正在铺陈开场第一幕…',
          continueCount,
        });
      },
    });
    stop.lock();
    const parsed = parseOfflineResponse(raw);
    const latestSess = db.prepare('SELECT * FROM offline_sessions WHERE id = ?').get(sessionId);
    if (!latestSess) return;
    const freshChars = charIds.map(id => getCharacter(id)).filter(Boolean);
    const openingNarrTurnId = uuidv4();
    const applied = applyTurnMeta(latestSess, freshChars, parsed.meta, parsed.sceneTimeRaw, {
      userInputText: userTurn?.content || '',
      narratorTurnId: openingNarrTurnId,
      plot: parsed.plot,
      baseWorldMs: activeWc.world_ms,
    });
    const updatedIds = JSON.parse(
      db.prepare('SELECT character_ids FROM offline_sessions WHERE id = ?').get(sessionId)?.character_ids || '[]'
    );
    const postChars = updatedIds.map(id => getCharacter(id)).filter(Boolean);
    if (!applied.sceneTags) {
      const synth = await synthesizeMissingSceneIll(parsed.plot, postChars, applied.location, '');
      applied.sceneTags = synth.sceneTags;
      applied.castJson = JSON.stringify({ cast: synth.cast, outfit_mode: synth.outfitMode });
      applied.nsfw = synth.nsfw;
    }
    db.prepare(
      `INSERT INTO offline_turns (id, session_id, turn_index, role, content, scene_time_label, world_ms, actions_json, image_url, image_scene_tags, image_cast_json, image_nsfw, created_at)
       VALUES (?, ?, ?, 'narrator', ?, ?, ?, ?, '', ?, ?, ?, ?)`
    ).run(
      openingNarrTurnId,
      sessionId,
      turnIdx,
      parsed.plot,
      applied.worldClock.short_label,
      applied.worldClock.world_ms,
      JSON.stringify(parsed.actions),
      applied.sceneTags,
      applied.castJson,
      applied.nsfw ? 1 : 0,
      Date.now()
    );
  } catch (err) {
    if (stop.signal.aborted) {
      if (!stop.superseded) {
        const keptPartial = saveStoppedNarration(sessionId, openingTurnIdx, liveText);
        // The recorded error also keeps the empty opening from being regenerated on the next view.
        if (!keptPartial) sessionLastErrors.set(sessionId, '已终止生成');
        stop.outcome = { stopped: true, kept_partial: keptPartial };
      }
    } else {
      sessionLastErrors.set(sessionId, String(err?.message || err));
      console.error(`[offline:resume:${sessionId}] failed:`, err?.message || err);
    }
  } finally {
    stop.end();
    if (!stop.superseded) {
      generatingSessions.delete(sessionId);
      sessionStreamState.delete(sessionId);
    }
  }
}

export function getOfflineSessionDetail(sessionId) {
  const row = db.prepare('SELECT * FROM offline_sessions WHERE id = ?').get(sessionId);
  if (!row) return null;
  const turns = db
    .prepare('SELECT * FROM offline_turns WHERE session_id = ? ORDER BY turn_index ASC, created_at ASC')
    .all(sessionId)
    .map(hydrateTurn);
  // Auto-heal if a newly created active session had its opening turn interrupted by a server restart!
  if (
    row.status === 'active' &&
    !turns.some(t => t.role === 'narrator') &&
    !generatingSessions.has(sessionId) &&
    !sessionLastErrors.has(sessionId)
  ) {
    void resumeOrphanedOpeningTurn(sessionId);
  }
  const freshRow = db.prepare('SELECT * FROM offline_sessions WHERE id = ?').get(sessionId) || row;
  const stream = sessionStreamState.get(sessionId);
  return {
    session: hydrateSession(freshRow),
    turns,
    world_clock: getWorldClock(),
    generating: generatingSessions.has(sessionId),
    last_error: sessionLastErrors.get(sessionId) || '',
    streaming_text: stream?.text || '',
    streaming_status: stream?.status || '',
    continue_count: stream?.continueCount || 0,
  };
}

async function synthesizeMissingSceneIll(plotText, chars = [], location = '', prevSceneTags = '') {
  const cleanPlot = String(plotText || '').trim();
  const fallbackCast = chars.length ? ['self'] : [];
  const fallbackTags =
    String(prevSceneTags || '').trim() ||
    'cinematic tokyo indoor warm evening lighting, upper body, expressive gaze, atmospheric visual novel illustration';
  if (!cleanPlot) {
    return { sceneTags: fallbackTags, cast: fallbackCast, outfitMode: 'custom', nsfw: false };
  }
  try {
    const charList = chars.map(c => c.name).join('、');
    const raw = await callLlm(
      [
        {
          role: 'system',
          content:
            '你是 NovelAI V5 第一人称 POV 插画分镜提取器。镜头即「你」自己的双眼：即使多人在场，也请按焦点优先决定谁出镜——若本幕焦点是与某一位女生的近距离贴身/靠肩/特写互动（另一人在旁拍照或说话），cast 只填焦点那一位女生（格式 ["角色姓名: English pose, expression & outfit tags"]）；仅当两人真正并排同框面对你的视线时才填两人并各自用 "角色姓名: 专属动作表情穿搭" 分槽写！scene_tags 开头带 pov，只写环境光影构图（仅明确手部局部触碰时才用 pov hands，勿乱加悬空手；不写原创人名、faceless male 或 1boy）。只输出严格 JSON：{"nsfw":false,"cast":["角色姓名: ..."],"outfit_mode":"custom","scene_tags":"pov, ..."}',
        },
        {
          role: 'user',
          content: [
            `地点：${location || '东京'}`,
            charList ? `登场角色：${charList}` : '独自一人',
            prevSceneTags ? `上一幕英文穿搭与画面词参考：${String(prevSceneTags).slice(0, 260)}` : '',
            `本幕剧情（重点看后半段定格画面）：\n${cleanPlot.slice(-1400)}`,
          ].filter(Boolean).join('\n'),
        },
      ],
      { temperature: 0.25, idleTimeoutMs: 20000, maxTotalMs: 30000, retries: 0 }
    );
    const parsed = extractJsonFromLlm(raw);
    const tags = String(parsed?.scene_tags || '').trim();
    if (tags) {
      return {
        sceneTags: tags,
        cast: normalizeCast(parsed?.cast) || fallbackCast,
        outfitMode: ['everyday', 'private', 'glam', 'custom'].includes(String(parsed?.outfit_mode || '').toLowerCase())
          ? String(parsed.outfit_mode).toLowerCase()
          : 'custom',
        nsfw: Boolean(parsed?.nsfw),
      };
    }
  } catch (err) {
    console.warn('[offline:synth-ill] fallback:', err?.message || err);
  }
  return { sceneTags: fallbackTags, cast: fallbackCast, outfitMode: 'custom', nsfw: false };
}

const pendingSessionLineReplies = new Map(); // sessionId -> Set<Promise>
const turnDispatchedLineRecords = new Map(); // narratorTurnId -> Array<{ charId, sinceCreatedAt, cancelled }>

export function hasPendingSessionLineReplies(sessionId) {
  const set = pendingSessionLineReplies.get(sessionId);
  return Boolean(set && set.size > 0);
}

export async function awaitPendingSessionLineReplies(sessionId, maxWaitMs = 28000) {
  const set = pendingSessionLineReplies.get(sessionId);
  if (!set || set.size === 0) return;
  const pending = [...set];
  await Promise.race([
    Promise.allSettled(pending),
    new Promise(resolve => setTimeout(resolve, Math.max(500, Number(maxWaitMs) || 28000))),
  ]);
}

function rollbackTurnDispatchedLineMessages(turnIds = []) {
  for (const tid of turnIds) {
    const records = turnDispatchedLineRecords.get(tid);
    if (!records || !records.length) continue;
    for (const rec of records) {
      rec.cancelled = true;
      if (rec.charId && rec.sinceCreatedAt > 0) {
        db.prepare(
          "DELETE FROM line_messages WHERE character_id = ? AND COALESCE(channel, 'line') = 'line' AND created_at >= ?"
        ).run(rec.charId, rec.sinceCreatedAt);
      }
    }
    turnDispatchedLineRecords.delete(tid);
  }
}

export function formatOfflineSentLineBubbles(sm) {
  if (!sm || typeof sm !== 'object') return { bubbles: [], hasPhotoDesc: false };
  const rawText = String(sm.text || sm.content || '').trim();
  const rawPhoto = String(sm.photo_desc || sm.photo || sm.image_desc || '').trim();
  let cleanPhoto = rawPhoto
    .replace(/^[（(]\s*/, '')
    .replace(/\s*[）)]$/, '')
    .replace(/^(?:照片|图片|拍照|附图)[:：]\s*/, '')
    .trim();
  const bubbles = [];
  let hasPhotoDesc = false;
  if (cleanPhoto) {
    hasPhotoDesc = true;
    if (!rawText.includes(cleanPhoto)) {
      bubbles.push(`（照片：${cleanPhoto.slice(0, 320)}）`);
    }
  } else if (/[（(]\s*(?:照片|图片|拍了?[一张]*照)/.test(rawText)) {
    hasPhotoDesc = true;
  }
  if (rawText) {
    bubbles.push(rawText.slice(0, 500));
  }
  return { bubbles, hasPhotoDesc };
}

// Text inside a message is not an instruction (e.g. 回复「先别发照片」).
const lineQuote = /[「『“"]([^」』”"\n]+)[」』”"]/g;
const lineAction = text => String(text || '').replace(lineQuote, '').replace(/\s+/g, '');
const cancelledSend = /(?:不|没有?|未|别|取消|放弃)[^。，！？；]{0,6}(?:发(?:送|出|给)|回(?:复|信|她|他)|[发回](?:消息|了|[。，！？；]|$))|撤回|发送失败|未送达|存入草稿/;

function wantsLineDelivery(input, plot) {
  const action = lineAction(input);
  if (cancelledSend.test(action) || cancelledSend.test(lineAction(plot))) return false;
  return /发(?:给(?!我)|送|去|过去|出)|(?:给|向)(?!我)[^。，！？；]{1,24}(?:发|回)|(?:发|回)(?:一?[个条张]|一下)?(?:消息|信息|LINE|私信|照片|图)|回(?:复|信|她|他)/i.test(action);
}

function namedLineContacts(text, roster) {
  const action = lineAction(text);
  const names = roster.filter(c => c.name && action.includes(c.name.replace(/\s+/g, '')));
  // Prefer “给小樱和由美发…” over unrelated names elsewhere in the sentence.
  const recipients = Array.from(action.matchAll(/(?:给|向|回复|回)([^。，！？；]*?)(?=[发回说问。，！？；]|$)/g), m => m[1]);
  const addressed = names.filter(c => recipients.some(part => part.includes(c.name.replace(/\s+/g, ''))));
  return addressed.length ? addressed : names;
}

export function dispatchOfflineSentLineMessages({
  sessionId = '',
  narratorTurnId = '',
  sentList = [],
  userInputText = '',
  plot = '',
  excludeCharIds = [],
  worldMs = 0,
  replyFn = generateLineReply,
} = {}) {
  if (!Array.isArray(sentList) || !sentList.length || !wantsLineDelivery(userInputText, plot)) return [];

  const excluded = new Set((Array.isArray(excludeCharIds) ? excludeCharIds : []).map(String));
  const allActive = listActiveCharacters();
  const addressed = namedLineContacts(userInputText, allActive);
  const effectiveWorldMs = Number(worldMs) > 0 ? Number(worldMs) : getWorldClock().world_ms;
  let msgTs = Date.now();
  const launchedPromises = [];

  for (const sm of sentList.slice(0, 3)) {
    if (!sm || typeof sm !== 'object') continue;
    const cidRaw = String(sm.char_id || sm.character_id || sm.name || '').trim();
    if (!cidRaw) continue;
    const byId = allActive.find(c => c.id === cidRaw);
    const matches = byId ? [byId] : allActive.filter(c => c.name.replace(/\s+/g, '') === cidRaw.replace(/\s+/g, ''));
    if (matches.length !== 1) continue; // Never choose the first of two namesakes.
    const [targetC] = matches;
    if (!targetC.line_unlocked || excluded.has(targetC.id)) continue;
    if (addressed.length && !addressed.includes(targetC)) continue;

    const { bubbles, hasPhotoDesc } = formatOfflineSentLineBubbles(sm);
    if (!bubbles.length) continue;

    const lastBubble = bubbles[bubbles.length - 1];
    const dup = db
      .prepare(
        "SELECT 1 FROM line_messages WHERE character_id = ? AND COALESCE(channel, 'line') = 'line' AND sender = 'user' AND content = ? AND created_at > ? LIMIT 1"
      )
      .get(targetC.id, lastBubble, Date.now() - 30_000);
    if (dup) continue;

    db.prepare("UPDATE line_messages SET is_read = 1 WHERE character_id = ? AND COALESCE(channel, 'line') = 'line' AND sender = 'ai' AND is_read = 0").run(
      targetC.id
    );

    const sinceCreatedAt = msgTs;
    const savedUserIds = [];
    for (const b of bubbles) {
      const uid = uuidv4();
      db.prepare(
        `INSERT INTO line_messages (id, character_id, channel, sender, content, image_url, image_caption, image_scene_tags, outfit_mode, v5_shot_json, is_read, created_at, world_time_ms)
         VALUES (?, ?, 'line', 'user', ?, '', '', '', 'everyday', '', 0, ?, ?)`
      ).run(uid, targetC.id, b, msgTs++, effectiveWorldMs);
      savedUserIds.push(uid);
    }
    db.prepare('UPDATE characters SET updated_at = ? WHERE id = ?').run(msgTs++, targetC.id);

    const trackRecord = { charId: targetC.id, sinceCreatedAt, cancelled: false };
    if (narratorTurnId) {
      if (!turnDispatchedLineRecords.has(narratorTurnId)) {
        turnDispatchedLineRecords.set(narratorTurnId, []);
      }
      turnDispatchedLineRecords.get(narratorTurnId).push(trackRecord);
    }

    const excludeHistoryIds = new Set(savedUserIds);
    const history = db
      .prepare("SELECT * FROM line_messages WHERE character_id = ? AND COALESCE(channel, 'line') = 'line' ORDER BY created_at DESC LIMIT 95")
      .all(targetC.id)
      .filter(m => !excludeHistoryIds.has(m.id))
      .slice(0, 80)
      .reverse();
    const combinedUserText = bubbles.join('\n');

    const replyTask = (async () => {
      try {
        const freshTarget = getCharacter(targetC.id) || targetC;
        const aiRes = await replyFn(freshTarget, history, combinedUserText, null, {
          channel: 'line',
          hasTextPhotoDesc: hasPhotoDesc,
        });
        if (!aiRes || trackRecord.cancelled) return;

        const latestChar = getCharacter(targetC.id) || freshTarget;
        const nextMood = String(aiRes.mood || latestChar.mood || '平静').slice(0, 12);
        db.prepare('UPDATE characters SET mood = ?, updated_at = ? WHERE id = ?').run(nextMood, Date.now(), targetC.id);
        if (aiRes.state_delta) {
          try {
            patchCharacterState(targetC.id, aiRes.state_delta);
          } catch {}
        }

        const replyWorldMs = Math.max(effectiveWorldMs + 60_000, getWorldClock().world_ms);
        let rTs = Math.max(Date.now(), msgTs + 1);
        const replyBubbles = Array.isArray(aiRes.messages) ? aiRes.messages.map(x => String(x || '').trim()).filter(Boolean) : [];
        const hasPhotoReply = Boolean(aiRes.photo && String(aiRes.photo.scene_tags || '').trim());
        if (replyBubbles.length > 0 || hasPhotoReply || aiRes.read_no_reply === true) {
          db.prepare("UPDATE line_messages SET is_read = 1 WHERE character_id = ? AND COALESCE(channel, 'line') = 'line' AND sender = 'user' AND is_read = 0").run(
            targetC.id
          );
        }
        for (const rb of replyBubbles) {
          if (trackRecord.cancelled) return;
          db.prepare(
            `INSERT INTO line_messages (id, character_id, channel, sender, content, image_url, image_caption, image_scene_tags, outfit_mode, v5_shot_json, is_read, created_at, world_time_ms)
             VALUES (?, ?, 'line', 'ai', ?, '', '', '', 'everyday', '', 0, ?, ?)`
          ).run(uuidv4(), targetC.id, rb, rTs++, replyWorldMs);
        }

        if (aiRes.photo && String(aiRes.photo.scene_tags || '').trim() && !trackRecord.cancelled) {
          const photoMsgId = uuidv4();
          const shotJson = Array.isArray(aiRes.photo.cast) ? JSON.stringify({ cast: aiRes.photo.cast }) : '';
          const outfitMode = String(aiRes.photo.outfit_mode || 'custom');
          db.prepare(
            `INSERT INTO line_messages (id, character_id, channel, sender, content, image_url, image_caption, image_scene_tags, outfit_mode, v5_shot_json, is_read, created_at, world_time_ms)
             VALUES (?, ?, 'line', 'ai', '', '', ?, ?, ?, ?, 0, ?, ?)`
          ).run(
            photoMsgId,
            targetC.id,
            String(aiRes.photo.caption || ''),
            String(aiRes.photo.scene_tags).trim(),
            outfitMode,
            shotJson,
            rTs++,
            replyWorldMs
          );
          enqueueNaiRender({
            characterId: targetC.id,
            appSource: 'line',
            refId: photoMsgId,
            title: `${targetC.name} · 私聊照片`,
            outfitMode,
            sceneTags: String(aiRes.photo.scene_tags).trim(),
            contextText: `用户刚发：${combinedUserText}\n角色回复：${replyBubbles.join(' / ')}`,
            cast: aiRes.photo.cast,
            nsfw: Boolean(aiRes.photo.nsfw),
            onComplete: r => {
              db.prepare('UPDATE line_messages SET image_url = ? WHERE id = ?').run(r.fileUrl, photoMsgId);
            },
          });
        }

        db.prepare('UPDATE characters SET updated_at = ? WHERE id = ?').run(rTs++, targetC.id);
        setImmediate(() => maybeScheduleLineCompression(targetC.id));
      } catch (err) {
        console.warn(`[offline:line-dispatch:${targetC.id}] auto-reply failed:`, err?.message || err);
      }
    })();

    if (sessionId) {
      if (!pendingSessionLineReplies.has(sessionId)) {
        pendingSessionLineReplies.set(sessionId, new Set());
      }
      const sessionSet = pendingSessionLineReplies.get(sessionId);
      sessionSet.add(replyTask);
      replyTask.finally(() => {
        sessionSet.delete(replyTask);
        if (sessionSet.size === 0) pendingSessionLineReplies.delete(sessionId);
      });
    }
    launchedPromises.push(replyTask);
  }

  return launchedPromises;
}

export function extractFallbackSentLineMessagesFromPlot(plot = '', userInputText = '', excludeCharIds = [], allCharsInput = null) {
  // Legacy replies may lack structured output. Typing, reading, or opening a
  // chat is not delivery. Require one completed send, one quote and one recipient.
  if (!wantsLineDelivery(userInputText, plot)) return [];
  const roster = allCharsInput ?? listActiveCharacters();
  const requested = namedLineContacts(userInputText, roster);
  const parts = String(plot || '').split(/\n+/).map(p => p.trim()).filter(Boolean);
  const sent = /发(?:出|去|过去|送了|给)|回(?:了|复了)|(?:按下|点击|点下|点)了?发送/;
  const indices = parts.flatMap((p, i) => sent.test(lineAction(p)) ? [i] : []);
  if (indices.length !== 1) return [];
  const [i] = indices;
  const delivered = lineAction(parts[i]);
  if (/[给向][你我]|发来|收到/.test(delivered)) return [];
  const local = namedLineContacts(parts[i], roster);
  const recipients = local.length ? local : namedLineContacts(plot, roster);
  if (recipients.length !== 1) return [];
  const [target] = recipients;
  if (excludeCharIds.includes(target.id) || (requested.length && !requested.includes(target))) return [];

  const quotes = Array.from(parts[i].matchAll(lineQuote), m => m[1].trim());
  if (!quotes.length) {
    for (const neighbor of [parts[i - 1], parts[i + 1]]) {
      const match = neighbor?.match(/^[「『“"]([^」』”"]+)[」』”"]$/);
      if (match) quotes.push(match[1].trim());
    }
  }
  return quotes.length === 1 && quotes[0] ? [{ char_id: target.id, text: quotes[0], photo_desc: '' }] : [];
}

function applyTurnMeta(
  session,
  chars,
  meta,
  sceneTimeRaw = '',
  { userInputText = '', narratorTurnId = '', plot = '', baseWorldMs = 0 } = {}
) {
  let wc = getWorldClock();
  const anchorMs =
    Number(baseWorldMs) > 0
      ? Number(baseWorldMs)
      : Number(session?.last_world_ms) > 0
        ? Number(session.last_world_ms)
        : wc.world_ms;
  const anchorFmt = formatWorldTime(anchorMs);
  const latestChatMs =
    Number(db.prepare('SELECT MAX(world_time_ms) AS max_ms FROM line_messages WHERE world_time_ms > 0').get()?.max_ms) || 0;
  const sessionFloorMs = Math.min(anchorMs, Number(session?.started_world_ms) || anchorMs) - 6 * 3600_000;

  let resolvedTurnMs = null;
  let nextWeather = '';

  // Sync Flowing World Clock from SillyTavern <scene_time>YYYY-MM-DDTHH:mm|星期X|夜|天气</scene_time> (anchored to scene base time, not post-stream real-time drift!)
  if (sceneTimeRaw) {
    const parts = sceneTimeRaw.split('|').map(s => s.trim());
    const head = parts[0] || '';
    let targetMs = parseIsoLocalToWorldMs(head, { embedded: true });
    if (targetMs === null) {
      const zhMatch = head.match(/(\d{1,2})月(\d{1,2})日[^\d]*(\d{1,2}):(\d{2})/);
      if (zhMatch) {
        const [mo, dy, hh, mm] = zhMatch.slice(1).map(Number);
        const yr = anchorFmt.year + (mo < anchorFmt.month - 6 ? 1 : 0);
        targetMs = worldTimeFromParts(yr, mo, dy, hh, mm);
      }
    }
    if (targetMs !== null && targetMs >= sessionFloorMs && targetMs - anchorMs <= 2628000 * 60_000) {
      resolvedTurnMs = targetMs;
    }
    if (parts[3] && parts[3].length <= 12) {
      nextWeather = parts[3];
    }
  }

  if (resolvedTurnMs === null) {
    const rawAdv = Number(meta?.advance_minutes);
    const advMin = Math.max(0, Math.round(Number.isFinite(rawAdv) ? rawAdv : 1));
    resolvedTurnMs = anchorMs + advMin * 60_000;
  }
  if (!nextWeather && typeof meta?.weather === 'string' && meta.weather.trim()) {
    nextWeather = meta.weather.trim();
  }
  const nextGlobalWorldMs = Math.max(resolvedTurnMs, latestChatMs);
  wc = updateWorldClock({
    set_world_ms: nextGlobalWorldMs,
    ...(nextWeather ? { weather: nextWeather } : {}),
  });
  const turnClock = resolvedTurnMs === wc.world_ms ? wc : { ...wc, ...formatWorldTime(resolvedTurnMs) };

  const nextLocation =
    typeof meta?.location === 'string' && meta.location.trim() ? meta.location.trim().slice(0, 100) : session.location;

  // Dynamic mid-scene cast join (Lite -> Pro hot-swap when a resident character joins a solo/multi outing!)
  const currentCharIds = chars.map(c => c.id);
  const joinIds = Array.isArray(meta?.join_char_ids)
    ? meta.join_char_ids.map(x => String(x || '').trim()).filter(Boolean)
    : [];
  const nextChars = [...chars];
  const nextCharIds = [...currentCharIds];
  for (const jid of joinIds) {
    if (nextCharIds.includes(jid)) continue;
    const found = getCharacter(jid);
    if (found) {
      nextChars.push(found);
      nextCharIds.push(found.id);
    }
  }

  // Materialize a brand-new never-seen-before stranger encountered during an offline walk!
  if (meta?.new_stranger && typeof meta.new_stranger === 'object' && String(meta.new_stranger.name || '').trim()) {
    const ns = meta.new_stranger;
    const cleanName = String(ns.name).trim().slice(0, 24);
    const alreadyExists = nextChars.find(c => c.name === cleanName) || db.prepare('SELECT id FROM characters WHERE name = ? LIMIT 1').get(cleanName);
    if (alreadyExists && alreadyExists.id && !nextCharIds.includes(alreadyExists.id)) {
      const existingChar = getCharacter(alreadyExists.id);
      if (existingChar) {
        nextChars.push(existingChar);
        nextCharIds.push(existingChar.id);
      }
    } else if (!alreadyExists) {
      const fcPick = getOrPickSessionStrangerSeed(session.id) || pickFaceclaim({ cupSize: ns.cup_size || '' });
      sessionStrangerSeeds.delete(session.id);
      const fc = fcPick?.entry;
      const newId = `char_met_${uuidv4().slice(0, 8)}`;
      const ageMin = fc?.age_range?.[0] || 20;
      const ageMax = fc?.age_range?.[1] || 29;
      const rawAge = Number(ns.age) || 23;
      const finalAge = Math.max(19, Math.max(ageMin, Math.min(ageMax, rawAge)));
      const wardGuess = String(ns.ward || '').trim() || String(nextLocation.split(/[·\s]+/)[0] || '涩谷').slice(0, 12);
      const outfitEn = String(ns.outfit_en || 'stylish casual tokyo street outfit').trim();
      const created = upsertCharacter({
        id: newId,
        name: cleanName,
        english_name: String(ns.english_name || '').trim() || 'Tokyo Stranger',
        age: finalAge,
        nationality: String(ns.nationality || '日本').trim(),
        tokyo_ward: wardGuess,
        occupation: String(ns.occupation || '东京自由职业者').trim(),
        height_cm: fc?.height_cm || 163,
        weight_kg: fc?.weight_kg || 49,
        cup_size: fc?.cup_size || String(ns.cup_size || 'D').toUpperCase().slice(0, 1),
        bust_cm: fc?.bust_cm || 86,
        waist_cm: fc?.waist_cm || 58,
        hip_cm: fc?.hip_cm || 88,
        body_notes: fc?.body_notes || '匀称灵动的都市女性体态',
        hair_eyes_marks: fc?.hair_eyes_marks || '',
        style_marks: String(ns.style_marks || '').trim(),
        public_persona: String(ns.public_persona || '在线下街头偶然邂逅的东京女性。').trim(),
        private_persona: String(ns.private_persona || '').trim(),
        speech_style: String(ns.speech_style || '自然鲜活的日常口吻').trim(),
        nai_faceclaim_tag: fc?.nai_char_tag || '',
        nai_faceclaim_uc: fc?.nai_strip_uc || fc?.strip_uc || '',
        nai_identity_tags: fc?.nai_char_tag ? '' : 'young adult woman',
        nai_outfit_everyday: outfitEn,
        apps_enabled: { line: true, x: true, onlyfans: false, phub: false, dating: false, velvet: false },
        line_unlocked: Boolean(ns.line_exchanged),
        is_locked: true,
        mood: '初见微怔',
        source: 'ambient',
      });
      patchCharacterState(created.id, {
        current_location: nextLocation,
        current_activity: `在「${nextLocation}」与你相处`,
        current_outfit: String(ns.current_outfit || '').trim(),
        recent_experience: `在「${nextLocation}」与你相见`,
      });
      recordCharacterMemory({
        characterId: created.id,
        source: 'offline',
        kind: 'event',
        importance: 4,
        summary: `我在「${nextLocation}」与${getUserMemoryLabel()}初遇${ns.line_exchanged ? '并互换了 LINE' : ''}`,
        worldTimeMs: wc.world_ms,
      });
      if (Array.isArray(ns.shared_platforms)) {
        for (const plat of ns.shared_platforms) {
          if (plat) grantPlatformContact(created.id, plat, { fromChannel: 'offline', worldTimeMs: wc.world_ms });
        }
      }
      nextChars.push(getCharacter(created.id) || created);
      nextCharIds.push(created.id);
      if (String(session.title || '').includes('独自漫步')) {
        db.prepare('UPDATE offline_sessions SET title = ? WHERE id = ?').run(`${nextLocation} · 邂逅 ${created.name}`, session.id);
      }
      // Render her avatar & expand her full 7-module Pro dossier asynchronously in the background!
      void (async () => {
        try {
          enqueueNaiRender({
            characterId: created.id,
            appSource: 'avatar',
            refId: created.id,
            title: `${created.name} · 头像`,
            outfitMode: 'everyday',
            sceneTags: `${outfitEn}, upper body, looking at viewer, natural expression, soft tokyo daylight`,
            cast: ['self'],
            width: 832,
            height: 1216,
            nsfw: false,
            onComplete: r => {
              db.prepare('UPDATE characters SET avatar_url = ?, updated_at = ? WHERE id = ?').run(r.fileUrl, Date.now(), created.id);
            },
          });
          const closeWorldMems = [];
          try {
            for (const other of listActiveCharacters()) {
              if (!other || other.id === created.id) continue;
              const oStats = getIntimateStats(other);
              const oRel = String(other.pro_profile?.relationship || '');
              const isClose =
                oStats.relationship_status === '与你交往中' ||
                /女友|女朋友|恋人|老婆|伴侣|前女友|妹妹/.test(oRel) ||
                (Boolean(other.line_unlocked) && Number(oStats.user_sex_count) > 0);
              if (!isClose) continue;
              const mems = listCharacterMemories(other.id, { limit: 3 });
              for (const m of mems) {
                if (m?.summary) {
                  closeWorldMems.push(`- [${other.name}（${oRel || '亲密联系人'}） · ${m.world_time_label || ''}] ${String(m.summary).slice(0, 180)}`);
                }
              }
              if (closeWorldMems.length >= 6) break;
            }
          } catch {}
          const offlineContext = [
            userInputText ? `用户开场/指令：${String(userInputText).trim()}` : '',
            `场景地点：${nextLocation}`,
            closeWorldMems.length ? `相关既有世界背景（用户亲密联系人的近期核心记忆摘要，仅作事实背景参考，严禁与已发生事实冲突）：\n${closeWorldMems.join('\n')}` : '',
            plot ? `本幕剧情原文：\n${String(plot).trim().slice(0, 3000)}` : '',
          ]
            .filter(Boolean)
            .join('\n\n');
          const proPatch = await expandAmbientCharacter(getCharacter(created.id) || created, { offlineContext });
          if (proPatch && typeof proPatch === 'object') {
            const freshC = getCharacter(created.id) || created;
            upsertCharacter({
              ...freshC,
              ...proPatch,
              id: created.id,
              line_unlocked: Boolean(freshC.line_unlocked),
              is_locked: true,
              source: 'offline_met',
            });
          }
        } catch (e) {
          console.warn('[offline new_stranger bg expand] failed:', e?.message || e);
        }
      })();
    }
  }

  const sharedContactEntries = [];
  if (Array.isArray(meta?.shared_contacts)) {
    for (const item of meta.shared_contacts) {
      if (!item || typeof item !== 'object') continue;
      const cid = String(item.char_id || item.character_id || '').trim();
      if (cid && item.platform) sharedContactEntries.push({ cid, plat: item.platform });
    }
  }
  const unlockIds = Array.isArray(meta?.line_unlocked_ids)
    ? meta.line_unlocked_ids.map(x => String(x || '').trim()).filter(Boolean)
    : [];
  for (const uid of unlockIds) {
    sharedContactEntries.push({ cid: uid, plat: 'line' });
  }
  const linkedThisTurn = new Set(joinIds);
  for (const { cid, plat } of sharedContactEntries) {
    const targetC = getCharacter(cid) || nextChars.find(x => x.id === cid || x.name === cid);
    if (targetC && grantPlatformContact(targetC.id, plat, { fromChannel: 'offline', worldTimeMs: turnClock.world_ms })) {
      linkedThisTurn.add(targetC.id);
    }
  }
  // The cast lists loaded profiles, not eyewitnesses. A name or a cutaway
  // clothing/location change must never merge a distant person's identities.
  for (const c of nextChars) {
    if (linkedThisTurn.has(c.id)) linkCharacterChannelsOnFaceToFace(c.id);
  }

  // An explicit empty array means "nothing sent", not "try to guess from prose".
  const sentList = Object.hasOwn(meta || {}, 'sent_line_messages')
    ? meta.sent_line_messages
    : extractFallbackSentLineMessagesFromPlot(plot, userInputText, nextCharIds);
  dispatchOfflineSentLineMessages({
    sessionId: session.id, narratorTurnId, sentList, userInputText, plot, worldMs: turnClock.world_ms,
  });

  let nextTitle = String(session.title || '');
  const oldLocPrefix = session.location ? `${session.location} · ` : '';
  if (
    nextLocation &&
    nextLocation !== session.location &&
    oldLocPrefix &&
    nextTitle.startsWith(oldLocPrefix)
  ) {
    const hasPriorNarrator = Boolean(
      db.prepare("SELECT 1 FROM offline_turns WHERE session_id = ? AND role = 'narrator' LIMIT 1").get(session.id)
    );
    if (!hasPriorNarrator) {
      nextTitle = `${nextLocation} · ${nextTitle.slice(oldLocPrefix.length)}`;
    }
  }

  db.prepare('UPDATE offline_sessions SET title = ?, location = ?, character_ids = ?, last_world_ms = ?, updated_at = ? WHERE id = ?').run(
    nextTitle,
    nextLocation,
    JSON.stringify(nextCharIds),
    turnClock.world_ms,
    Date.now(),
    session.id
  );

  const primaryChar = nextChars[0];
  for (const c of nextChars) {
    const explicitMood = String(
      meta?.mood_updates?.[c.id] || meta?.mood_updates?.[c.name] || (nextChars.length === 1 ? meta?.mood : '') || ''
    )
      .trim()
      .slice(0, 12);
    if (explicitMood) {
      db.prepare('UPDATE characters SET mood = ?, updated_at = ? WHERE id = ?').run(explicitMood, Date.now(), c.id);
    }
    const loc = String(meta?.location_updates?.[c.id] || meta?.location_updates?.[c.name] || '').trim().slice(0, 100);
    const outfit = String(meta?.outfit_updates?.[c.id] || meta?.outfit_updates?.[c.name] || '').trim();
    if (loc || outfit) {
      patchCharacterState(
        c.id,
        {
          ...(loc ? { current_location: loc } : {}),
          ...(outfit ? { current_outfit: outfit } : {}),
        },
        { worldTimeMs: turnClock.world_ms }
      );
    }
  }

  const ill = meta?.illustration && typeof meta.illustration === 'object' ? meta.illustration : meta;
  const sceneTags = ill?.scene_tags ? String(ill.scene_tags).trim() : '';
  const cast = ill?.cast ? normalizeCast(ill.cast) : primaryChar ? ['self'] : [];
  const outfitMode = ['everyday', 'private', 'glam', 'custom'].includes(String(ill?.outfit_mode || '').toLowerCase())
    ? String(ill.outfit_mode).toLowerCase()
    : 'custom';
  // Retain affirmative solo evidence only. An empty camera frame alone says
  // nothing about a phone call or an encounter outside the shot.
  const solo = meta?.solo === true && !meta.new_stranger &&
    [ill?.cast, meta.join_char_ids, meta.shared_contacts, meta.line_unlocked_ids, meta.sent_line_messages]
      .every(list => Array.isArray(list) && list.length === 0);
  return {
    worldClock: turnClock,
    location: nextLocation,
    sceneTags,
    castJson: JSON.stringify({ cast, outfit_mode: outfitMode, solo: solo || undefined }),
    nsfw: Boolean(ill?.nsfw),
  };
}

async function resolveSmartOfflineStartContext({
  chars = [],
  location = '',
  needSmartTime = false,
  needSmartLocation = false,
  openingPrompt = '',
  weather = '',
  excludeSessionId = '',
  signal = null,
} = {}) {
  const wc = getWorldClock();
  const explicitWeather = String(weather || '').trim();
  const keepWeatherOpen = !explicitWeather || explicitWeather === '保持当前';
  const explicitLoc = String(location || '').trim();

  const recentSessions = db
    .prepare(
      'SELECT id, title, location, status, last_world_ms, scene_summary FROM offline_sessions WHERE id != ? ORDER BY updated_at DESC LIMIT 3'
    )
    .all(String(excludeSessionId || ''));
  const prevSession = recentSessions.find(s => {
    if (s.status === 'settled') return true;
    const hasTurns = db.prepare('SELECT 1 FROM offline_turns WHERE session_id = ? LIMIT 1').get(s.id);
    return Boolean(hasTurns);
  });
  const prevDesc = prevSession
    ? String(
        prevSession.scene_summary ||
          (prevSession.status === 'active' ? summarizeUnsettledOfflineTurns(prevSession.id, { oneLine: true }) : '') ||
          prevSession.title ||
          ''
      ).slice(0, 200)
    : '';
  const prevOutingNote =
    prevSession &&
    prevSession.last_world_ms &&
    wc.world_ms - prevSession.last_world_ms >= -600_000 &&
    wc.world_ms - prevSession.last_world_ms <= 8 * 3600 * 1000
      ? `用户刚刚结束/正在收尾的上一场线下行程：[${formatWorldTime(prevSession.last_world_ms).short_label}${prevSession.status === 'active' ? ' 未结算实况' : ' 散场'}] 地点「${prevSession.location}」—— ${prevDesc}`
      : '';

  const charBriefs = chars.map(c => {
    const st = getCharacterState(c);
    const stats = getIntimateStats(c);
    const recentLine = db
      .prepare(
        "SELECT COALESCE(channel, 'line') as channel, sender, content, image_caption, world_time_ms FROM line_messages WHERE character_id = ? AND sender != 'system' AND (trim(content) != '' OR trim(image_caption) != '') ORDER BY created_at DESC LIMIT 32"
      )
      .all(c.id)
      .reverse()
      .map(m => {
        const ts = formatChatTimestampTag(m.world_time_ms, wc.world_ms);
        const chTag = m.channel && m.channel !== 'line' ? `[${CHAT_CHANNEL_LABELS[m.channel] || m.channel}] ` : '';
        const who = m.sender === 'user' ? '用户' : c.name;
        const body = String(m.content || '').trim() || (m.image_caption ? `[照片: ${m.image_caption}]` : '');
        return `${ts}${chTag}${who}：${String(body).slice(0, 160)}`;
      })
      .join('\n');
    const live = liveStateAt(st, wc.world_ms, LIVE_STATE_HOURS.scene);
    const expMs = liveStateFieldWorldMs(st, 'recent_experience');
    const expLabel = expMs ? formatRelativeWorldGap(expMs, wc.world_ms) : '旧档·时间未记录';
    return [
      `角色：${c.name}（常驻：${c.tokyo_ward}｜职业：${c.occupation}｜感情状态：${stats.relationship_status || '单身'}｜关系设定：${c.pro_profile?.relationship || '熟人/初识'}｜作息：${c.daily_schedule || '常规都市作息'}）`,
      live.current_location ? `此刻所在：${live.current_location}` : '',
      live.inner_thought ? `此刻内心惦记：${live.inner_thought}` : '',
      st.active_promises.length
        ? `待兑现约定：${st.active_promises.map(p => `${p.world_time ? `[${p.world_time}] ` : ''}${p.content}`).join('；')}`
        : '',
      live.recent_experience ? `近期经历：${live.recent_experience}` : '',
      st.recent_experience && !live.recent_experience && expLabel ? `过往经历（${expLabel}）：${st.recent_experience}` : '',
      recentLine ? `最近 LINE 聊天记录（含早些时候的约定）：\n${recentLine}` : '最近 LINE 聊天记录：（暂无）',
    ]
      .filter(Boolean)
      .join('\n');
  });

  const sys = `你是东京都市时空调度器。请结合用户的补充开场说明、当前世界时间、刚结束的上一场行程、已载入角色的实时位置、待兑现约定、最近聊天记录与生活作息，自然推演出本次线下开场的「${needSmartTime && needSmartLocation ? '起始时间与用户开场所在地点' : needSmartTime ? '起始时间' : '用户开场所在地点'}」。
1. 补充说明优先与分处原则：用户勾选的角色只是本场预先载入档案的相关人物，不代表所有人开场就在同一地点碰面！若「用户补充开场情境」交代了用户此刻身在何处、先见谁或独自在做什么，必须优先按补充情境确定开场时间与用户所在地点，切勿强行把所有已选角色凑到一起。
2. 时间单向顺延与即时切入：start_iso 不早于当前世界时间（${wc.iso_local}），跨度在 7 天以内；若补充说明或刚聊完的消息描述的就是当下这一刻正在发生的事（无需赶路或等待稍后约定的钟点），start_iso 直接保持在当前时间（${wc.iso_local}）附近即可，不要无故往后空跳半小时。${needSmartTime ? '' : '（当前时间已由用户指定，start_iso 原样返回当前时间即可）'}
3. 连续时空与约定自然承接：若无补充说明，把「上一场行程落点」「角色此刻所在位置」「待兑现约定」与「最近聊天记录」放在同一条连续时间轴上通盘考量——优先承接当前时段最临近的碰面约定或同处一地的日常交集；若多位角色分处不同地点且无同场约定，只以开场最先发生交集的那一处（或用户自身合理的出发/独处落点）作为开场 location，其余角色仍留在各自原本位置。
只输出严格合法 JSON（不要 markdown 代码块）：
{"start_iso":"YYYY-MM-DD HH:mm","location":"具体东京地点","weather":"4字天气，例如 晴朗午后 / 秋夜微风 / 细雨夜色","reason":"15字以内简短理由"}`;

  const userMsg = [
    `当前世界时间：${wc.full_label}（ISO: ${wc.iso_local}）｜当前天气：${wc.weather}`,
    prevOutingNote,
    explicitLoc
      ? `用户已指定开场地点：${explicitLoc}`
      : '开场地点：请智能选点（优先遵照用户补充开场情境；未说明时优先对齐最临近的明确约定，或贴合角色当前所在、作息与关系自然决定用户开场落点）',
    openingPrompt ? `用户补充开场情境（最高优先级）：${openingPrompt}` : '',
    charBriefs.length
      ? `本场已载入档案角色信息（未必开场全部在场，请查看各自此刻所在与约定）：\n${charBriefs.join('\n---\n')}`
      : '本次模式：独自外出漫步（无指定同行角色，可从港区/表参道/涩谷/新宿/银座/代官山挑最有氛围的地点）',
  ]
    .filter(Boolean)
    .join('\n\n');

  let finalWc = wc;
  let finalLoc = explicitLoc;
  let reason = '';

  try {
    const raw = await callLlm(
      [
        { role: 'system', content: sys },
        { role: 'user', content: userMsg },
      ],
      {
        model: getProProfileModel(),
        reasoningEffort: 'low',
        temperature: 0.15,
        idleTimeoutMs: 35000,
        maxTotalMs: 55000,
        retries: 1,
        signal,
      }
    );
    const parsed = extractJsonFromLlm(raw);
    reason = String(parsed?.reason || '').trim();

    if (needSmartLocation && String(parsed?.location || '').trim()) {
      finalLoc = String(parsed.location).trim().slice(0, 60);
    }

    if (needSmartTime) {
      const targetMs = suggestedStartMs(parsed?.start_iso, wc.world_ms);
      if (targetMs !== null) {
        const nextWeather = keepWeatherOpen ? String(parsed?.weather || '').trim().slice(0, 12) : explicitWeather;
        finalWc = updateWorldClock({ set_world_ms: targetMs, weather: nextWeather });
      }
    }
    console.log(`[offline:smart-ctx] time=${finalWc.iso_local} loc="${finalLoc}" (${reason})`);
  } catch (err) {
    signal?.throwIfAborted();
    console.warn('[offline:smart-ctx] fallback to heuristic:', err?.message || err);
  }

  if (!finalLoc) {
    const live = chars[0] && liveStateAt(getCharacterState(chars[0]), finalWc.world_ms, LIVE_STATE_HOURS.scene);
    const liveLoc = live?.current_location?.trim().slice(0, 60);
    const cleanWard = chars[0]
      ? String(chars[0].tokyo_ward || '东京')
          .replace(/[（(][^）)]*[）)]/g, '')
          .trim() || '东京'
      : '';
    finalLoc = liveLoc || cleanWard || '东京';
  }

  // Deterministic safe heuristic fallback for time if LLM failed or returned unchanged bad hour
  if (needSmartTime && finalWc.world_ms === wc.world_ms) {
    const d = new Date(wc.world_ms);
    const h = d.getUTCHours();
    const isNightSpot = /酒吧|bar|lounge|酒店|套房|歌舞伎町|夜|过夜|安达仕|君悦|半岛/i.test(finalLoc);
    const fallbackPatch = {};
    if (!isNightSpot && h >= 0 && h < 8) {
      d.setUTCHours(10, 30, 0, 0);
      fallbackPatch.set_world_ms = d.getTime();
    } else if (isNightSpot && h >= 2 && h < 17) {
      d.setUTCHours(20, 30, 0, 0);
      fallbackPatch.set_world_ms = d.getTime();
    }
    if (!keepWeatherOpen) fallbackPatch.weather = explicitWeather;
    if (Object.keys(fallbackPatch).length) finalWc = updateWorldClock(fallbackPatch);
  }

  return { worldClock: finalWc, location: finalLoc, reason };
}

function collectOtherPendingTonightNotes(excludeCharIds = [], refWorldMs = 0) {
  const excluded = new Set((Array.isArray(excludeCharIds) ? excludeCharIds : [excludeCharIds]).map(String));
  const sameNightRe = /今晚|今夜|待会|一会|做完.{0,10}(来|回|找|见)|结束.{0,10}(来|回|找|见)|忙完.{0,10}(来|回|找|见)|在家里等|在家等|等你回来|等你过来/;
  const notes = [];
  for (const c of listActiveCharacters()) {
    if (!c || excluded.has(c.id) || !c.line_unlocked) continue;
    const st = getCharacterState(c);
    const matchingPromise = (st.active_promises || []).find(p => sameNightRe.test(String(p?.content || '')));
    if (matchingPromise) {
      notes.push(`${c.name}（待兑现约定：${String(matchingPromise.content).slice(0, 80)}）`);
      continue;
    }
    const recentMsgs = db
      .prepare("SELECT sender, content, world_time_ms FROM line_messages WHERE character_id = ? AND sender != 'system' ORDER BY created_at DESC LIMIT 6")
      .all(c.id);
    const hitMsg = recentMsgs.find(m => {
      const gap = refWorldMs && m.world_time_ms ? refWorldMs - m.world_time_ms : 0;
      return gap >= -600_000 && gap <= 12 * 3600_000 && sameNightRe.test(String(m.content || ''));
    });
    if (hitMsg) {
      notes.push(`${c.name}（近期 LINE 约定：${String(hitMsg.content).slice(0, 80)}）`);
    }
  }
  return {
    hasTonightFollowup: notes.length > 0,
    notes: notes.slice(0, 3),
  };
}

export function computeNextNaturalSoloWorldMs({
  baseMs,
  startMs = null,
  settleIso = '',
  overnightSleep = false,
  endingText = '',
  timeMode = 'auto',
  isQuickMode = false,
  hasTonightFollowup = false,
} = {}) {
  const mode = ['auto', 'next_morning', 'keep'].includes(String(timeMode || '').toLowerCase())
    ? String(timeMode).toLowerCase()
    : 'auto';
  const safeBaseMs = Number(baseMs) || Date.now();
  if (mode === 'keep') {
    return { worldMs: safeBaseMs, crossedSleep: false };
  }

  const floorMs = Math.max(safeBaseMs, Number(startMs) || safeBaseMs);
  const candMs = parseIsoLocalToWorldMs(settleIso, { embedded: true });

  const sleepCueRe = /入眠|入睡|睡着|睡去|沉沉睡|相拥而眠|抱着.{0,10}睡|闭上眼.{0,10}睡|进入梦乡|一觉到|睡到天亮|洗漱休息|回房睡觉|上床睡觉|闹钟改到|安眠|酣睡|熟睡/i;
  const noonWakeRe = /闹钟改到中午|睡到中午|一觉到中午|醒来已是正午/i;
  const baseDate = new Date(floorMs);
  const baseHourFrac = baseDate.getUTCHours() + baseDate.getUTCMinutes() / 60;
  const hasSleepCue = sleepCueRe.test(String(endingText || ''));
  const preferNoonWake = noonWakeRe.test(String(endingText || ''));
  const forceSleep =
    mode === 'next_morning' ||
    Boolean(overnightSleep) ||
    (hasSleepCue && (baseHourFrac >= 18.5 || baseHourFrac < 9.5));

  const wakeSoloMsFrom = fromMs => {
    const jitterMin = 5 + (Math.abs(Math.floor(fromMs / 60000)) % 9) * 5; // 5..45 in 5-min steps
    const d = new Date(fromMs);
    const h = d.getUTCHours();
    if (preferNoonWake) {
      if (h >= 11) d.setUTCDate(d.getUTCDate() + 1);
      d.setUTCHours(11, 30 + (jitterMin % 45), 0, 0);
    } else {
      if (h >= 8) d.setUTCDate(d.getUTCDate() + 1);
      const isWeekend = d.getUTCDay() === 0 || d.getUTCDay() === 6;
      const startMin = (isWeekend ? 9 * 60 + 15 : 8 * 60 + 40) + jitterMin;
      d.setUTCHours(Math.floor(startMin / 60), startMin % 60, 0, 0);
    }
    // If going to bed late in the wee hours (e.g. 03:30~07:59), guarantee at least ~6h rest + wash-up
    const minSleepMs = fromMs + (360 + jitterMin) * 60000;
    if (d.getTime() < minSleepMs && h >= 3 && h < 10) {
      const rested = new Date(minSleepMs);
      rested.setUTCSeconds(0, 0);
      return rested.getTime();
    }
    if (d.getTime() <= fromMs) {
      d.setUTCDate(d.getUTCDate() + 1);
    }
    return d.getTime();
  };

  // In interactive settlement (!isQuickMode), whenever the LLM explicitly reasoned out a valid forward settle_iso
  // (within 36h, whether same-day parting OR overnight sleep + morning routine + parting), trust the LLM's exact solo timestamp!
  if (!isQuickMode && (mode === 'auto' || mode === 'next_morning') && candMs !== null && candMs > floorMs && candMs - floorMs <= 36 * 3600_000) {
    if (mode === 'next_morning' && candMs < floorMs + 180 * 60000) {
      return { worldMs: wakeSoloMsFrom(floorMs), crossedSleep: true };
    }
    return { worldMs: candMs, crossedSleep: Boolean(forceSleep) };
  }

  if (forceSleep) {
    if (candMs !== null && candMs >= floorMs + 180 * 60000 && candMs - floorMs <= 30 * 3600_000) {
      const ch = new Date(candMs).getUTCHours() + new Date(candMs).getUTCMinutes() / 60;
      const enoughWeeHourRest = !(baseHourFrac >= 3 && baseHourFrac < 9) || candMs >= floorMs + 330 * 60000;
      if (ch >= 7.5 && ch <= 14.5 && enoughWeeHourRest) {
        return { worldMs: candMs, crossedSleep: true };
      }
    }
    return { worldMs: wakeSoloMsFrom(floorMs), crossedSleep: true };
  }

  const validCand = candMs !== null && candMs >= floorMs && candMs - floorMs <= 18 * 3600_000 ? candMs : null;
  let rawTarget = validCand !== null ? validCand : floorMs + 20 * 60000;
  if (rawTarget === floorMs) {
    rawTarget = floorMs + 15 * 60000;
  }
  const targetDate = new Date(rawTarget);
  const targetHourFrac = targetDate.getUTCHours() + targetDate.getUTCMinutes() / 60;
  const inWeeHours = targetHourFrac >= 23.85 || targetHourFrac < 7.5;

  if (inWeeHours) {
    // Only stay in late-night / wee hours if another character has an active same-night promise waiting right now
    if (hasTonightFollowup && !hasSleepCue && (targetHourFrac >= 23.5 || targetHourFrac < 2.5)) {
      const followupMs = validCand !== null && validCand > floorMs ? validCand : floorMs + 15 * 60000;
      return { worldMs: followupMs, crossedSleep: false };
    }
    if (isQuickMode || !hasTonightFollowup || (targetHourFrac >= 2.5 && targetHourFrac < 7.5)) {
      return { worldMs: wakeSoloMsFrom(rawTarget), crossedSleep: true };
    }
  }

  return { worldMs: rawTarget, crossedSleep: false };
}

function extractLiveChroniclePreview(raw, { allowUntaggedFallback = false } = {}) {
  const s = String(raw || '').replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi, '');
  if (!s.trim()) return '';
  const openMatch = s.match(/<chronicle>/i);
  if (openMatch && openMatch.index !== undefined) {
    let body = s.slice(openMatch.index + openMatch[0].length);
    const closeIdx = body.search(/<\/chronicle>/i);
    if (closeIdx >= 0) body = body.slice(0, closeIdx);
    body = body.replace(/<\/?[a-z_]*$/i, '');
    return body.replace(/“/g, '「').replace(/”/g, '」').trimStart();
  }
  if (/<think(?:ing)?>|<draft>/i.test(s)) {
    return '';
  }
  if (allowUntaggedFallback || s.trim().length > 24) {
    return s
      .replace(/^<chronicle[^>]*>/i, '')
      .replace(/<\/chronicle>\s*$/i, '')
      .replace(/<\/?[a-z_]*$/i, '')
      .replace(/“/g, '「')
      .replace(/”/g, '」')
      .trimStart();
  }
  return '';
}

export function selectMultiDayEnsembleCast({ explicitIds = [], trimmedOpening = '' } = {}) {
  const cleanExplicit = [...new Set((Array.isArray(explicitIds) ? explicitIds : [explicitIds]).map(String).filter(Boolean))];
  const activeAll = listActiveCharacters();
  let primaryChars = cleanExplicit.map(id => getCharacter(id)).filter(Boolean);

  if (trimmedOpening) {
    for (const ac of activeAll) {
      if (ac.name && trimmedOpening.includes(ac.name) && !primaryChars.some(x => x.id === ac.id)) {
        primaryChars.push(ac);
      }
    }
  }
  primaryChars = primaryChars.slice(0, 6);
  const primaryIdSet = new Set(primaryChars.map(c => c.id));
  const primaryPeerIds = new Set();
  for (const pc of primaryChars) {
    for (const t of getCharacterState(pc).peer_ties || []) {
      if (t?.char_id) primaryPeerIds.add(String(t.char_id));
    }
  }

  const countMsgStmt = db.prepare(
    "SELECT COUNT(*) AS cnt FROM line_messages WHERE character_id = ? AND sender != 'system' AND trim(content) != ''"
  );
  const countMemStmt = db.prepare(
    "SELECT COUNT(*) AS cnt FROM character_memories WHERE character_id = ? AND archived = 0 AND kind != 'social_post'"
  );

  const scoredPool = activeAll
    .filter(c => c.source !== 'ambient' && !primaryIdSet.has(c.id))
    .map(c => {
      const msgCount = Number(countMsgStmt.get(c.id)?.cnt || 0);
      const memCount = Number(countMemStmt.get(c.id)?.cnt || 0);
      const st = getCharacterState(c);
      const hasPromises = (st.active_promises || []).length > 0;
      const tiedToPrimary = primaryPeerIds.has(c.id) || (st.peer_ties || []).some(t => primaryIdSet.has(String(t?.char_id || '')));
      const hasPeerTies = (st.peer_ties || []).length > 0;
      const isFamiliar = Boolean(
        c.line_unlocked ||
          c.dating_matched ||
          c.of_subscribed ||
          c.velvet_booked ||
          msgCount > 0 ||
          memCount > 0 ||
          hasPromises ||
          tiedToPrimary ||
          c.is_locked ||
          c.source === 'seed' ||
          c.source === 'studio'
      );
      const score =
        (hasPromises ? 120 : 0) +
        (tiedToPrimary ? 90 : 0) +
        (c.line_unlocked ? 75 : 0) +
        (msgCount > 0 ? Math.min(60, 18 + msgCount * 2) : 0) +
        (memCount > 0 ? Math.min(45, 15 + memCount * 5) : 0) +
        (c.dating_matched || c.of_subscribed || c.velvet_booked ? 28 : 0) +
        (c.is_locked ? 20 : 0) +
        (hasPeerTies ? 15 : 0);
      return { char: c, isFamiliar, score };
    })
    .sort((a, b) => b.score - a.score);

  const familiarCandidates = scoredPool.filter(x => x.isFamiliar).map(x => x.char);

  if (!primaryChars.length) {
    const ensemble = (familiarCandidates.length ? familiarCandidates : scoredPool.map(x => x.char)).slice(0, 5);
    return {
      primaryChars: ensemble,
      sideCastChars: [],
      allCast: ensemble,
      explicitPrimarySelected: false,
    };
  }

  const sideCap = Math.max(0, Math.min(4, 6 - primaryChars.length));
  const sideCastChars = familiarCandidates.slice(0, sideCap);
  return {
    primaryChars,
    sideCastChars,
    allCast: [...primaryChars, ...sideCastChars],
    explicitPrimarySelected: true,
  };
}

export async function createOfflineSession({
  characterIds = [],
  location = '',
  title = '',
  openingPrompt = '',
  startIso = '',
  timePreset = '',
  weather = '',
  async: runAsync = false,
  quickMode = false,
  multiDayMode = false,
  advanceDays = 3,
  charDirectives = {},
  allowSocialPosts = true,
  allowProactiveLine = true,
} = {}) {
  const isMultiDay = Boolean(multiDayMode);
  const daysToAdvance = Math.max(1, Math.min(30, Math.round(Number(advanceDays) || 3)));
  const cleanDirectives =
    charDirectives && typeof charDirectives === 'object' && !Array.isArray(charDirectives) ? charDirectives : {};
  const directiveCharIds = Object.entries(cleanDirectives)
    .filter(([, v]) => String(v || '').trim().length > 0)
    .map(([k]) => String(k));

  const cleanIds = [
    ...new Set([
      ...(Array.isArray(characterIds) ? characterIds : [characterIds]).map(String).filter(Boolean),
      ...(isMultiDay ? directiveCharIds : []),
    ]),
  ];
  const trimmedOpening = String(openingPrompt || '').trim();
  let chars = cleanIds.map(id => getCharacter(id)).filter(Boolean);
  let multiDayPrimaryChars = chars;
  let multiDaySideChars = [];
  let explicitPrimarySelected = chars.length > 0;

  if (isMultiDay) {
    const ensembleSel = selectMultiDayEnsembleCast({
      explicitIds: cleanIds,
      trimmedOpening,
    });
    multiDayPrimaryChars = ensembleSel.primaryChars;
    multiDaySideChars = ensembleSel.sideCastChars;
    explicitPrimarySelected = ensembleSel.explicitPrimarySelected;
    chars = ensembleSel.allCast;
  }

  const rawLoc = String(location || '').trim();
  const useSmartLocation = !rawLoc || rawLoc === 'auto' || rawLoc === '智能选点';
  const useSmartAutoTime = isMultiDay || (!String(startIso || '').trim() && (timePreset === 'auto' || !timePreset));
  const wc = useSmartAutoTime
    ? weather && weather !== '保持当前'
      ? updateWorldClock({ weather })
      : getWorldClock()
    : applyStartTimeSelection({ startIso, timePreset, weather });

  const initialLoc = isMultiDay
    ? rawLoc || '东京多日日程推演'
    : useSmartLocation
      ? chars[0]
        ? `${chars[0].tokyo_ward} · 智能选点中…`
        : '东京 · 智能选点中…'
      : rawLoc;
  const explicitTitle = String(title || '').trim();
  const initialTitle =
    explicitTitle ||
    (isMultiDay
      ? multiDayPrimaryChars.length
        ? multiDaySideChars.length
          ? `🗓️ ${daysToAdvance}日推演 · ${multiDayPrimaryChars.map(c => c.name).join(' & ')} 等群像`
          : `🗓️ ${daysToAdvance}日推演 · ${multiDayPrimaryChars.map(c => c.name).join(' & ')}`
        : `🗓️ 东京 ${daysToAdvance} 日推演`
      : chars.length
        ? `${useSmartLocation ? chars[0].tokyo_ward : initialLoc} · ${chars.map(c => c.name).join(' & ')}`
        : `${useSmartLocation ? '东京街头' : initialLoc} · 独自漫步`);
  const sid = `off_${uuidv4().slice(0, 10)}`;
  const now = Date.now();

  db.prepare(
    `INSERT INTO offline_sessions (id, title, location, character_ids, status, started_world_ms, last_world_ms, scene_summary, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'active', ?, ?, '', ?, ?)`
  ).run(sid, initialTitle, initialLoc, JSON.stringify(chars.map(c => c.id)), wc.world_ms, wc.world_ms, now, now);

  let openingUserTurnId = null;
  const perCharDirectiveLines = isMultiDay
    ? chars
        .map(c => {
          const note = String(cleanDirectives[c.id] || '').trim();
          return note ? `· ${c.name}：${note}` : '';
        })
        .filter(Boolean)
    : [];
  const combinedOpeningDisplay = isMultiDay
    ? [
        `【推进 ${daysToAdvance} 天】`,
        trimmedOpening || '',
        ...perCharDirectiveLines,
      ]
        .filter(Boolean)
        .join('\n')
    : trimmedOpening;

  if (combinedOpeningDisplay && (!isMultiDay || trimmedOpening || perCharDirectiveLines.length > 0)) {
    openingUserTurnId = uuidv4();
    db.prepare(
      `INSERT INTO offline_turns (id, session_id, turn_index, role, content, scene_time_label, world_ms, actions_json, created_at)
       VALUES (?, ?, 0, 'user', ?, ?, ?, '[]', ?)`
    ).run(openingUserTurnId, sid, combinedOpeningDisplay, wc.short_label, wc.world_ms, now);
  }

  const turnIdx = openingUserTurnId ? 1 : 0;

  const runQuickOuting = async () => {
    generatingSessions.add(sid);
    sessionLastErrors.delete(sid);
    sessionStreamState.set(sid, {
      text: '',
      status: '正在快速推演整场相处并同步时间、记忆与履历…',
      continueCount: 0,
    });
    const stop = beginStoppable(sid);
    try {
      const userProfile = getUserProfile();
      const explicitWeather = String(weather || '').trim();
      const keepWeatherOpen = !explicitWeather || explicitWeather === '保持当前';

      const charBriefs = chars.map(c => {
        const st = getCharacterState(c);
        const stats = getIntimateStats(c);
        const nsfw = c.nsfw_preferences || {};
        const recentLine = db
          .prepare(
            "SELECT sender, content, image_caption, world_time_ms FROM line_messages WHERE character_id = ? AND sender != 'system' AND (trim(content) != '' OR trim(image_caption) != '') ORDER BY created_at DESC LIMIT 28"
          )
          .all(c.id)
          .reverse()
          .map(m => {
            const ts = m.world_time_ms ? `[${formatWorldTime(m.world_time_ms).short_label}] ` : '';
            const body = String(m.content || '').trim() || (m.image_caption ? `[照片: ${m.image_caption}]` : '');
            return `${ts}${m.sender === 'user' ? '用户' : c.name}：${String(body).slice(0, 150)}`;
          })
          .join('\n');
        const recentMems = db
          .prepare('SELECT world_time_label, summary FROM character_memories WHERE character_id = ? AND archived = 0 ORDER BY created_at DESC LIMIT 5')
          .all(c.id)
          .map(m => `- [${m.world_time_label}] ${m.summary}`)
          .join('\n');
        return [
          `角色：${c.name}（id="${c.id}"，${c.age}岁，${c.nationality}，常驻${c.tokyo_ward}，${c.occupation}）`,
          `性格与关系：对外=${c.public_persona} ｜ 私下=${c.private_persona} ｜ 关系=${c.pro_profile?.relationship || '熟人/初识'} ｜ 心情=${c.mood}`,
          `私密档案：处女=${stats.is_virgin} ｜ 感情状态=${stats.relationship_status} ｜ 偏好=${nsfw.style || ''} / ${(nsfw.fetish_tags || []).join('/')}`,
          st.user_impression ? `当前眼中的用户：${st.user_impression}` : '',
          st.active_promises.length ? `待兑现约定：${st.active_promises.map(p => `${p.world_time ? `[${p.world_time}] ` : ''}${p.content}`).join('；')}` : '',
          recentMems ? `近期记忆：\n${recentMems}` : '',
          recentLine ? `最近 LINE 聊天：\n${recentLine}` : '',
        ].filter(Boolean).join('\n');
      });

      const otherPending = collectOtherPendingTonightNotes(
        chars.map(c => c.id),
        wc.world_ms
      );

      const sys = `你是东京都市模拟世界的「一键速通相处引擎」。用户希望快速完整地陪同行角色走完这一场线下相处（不用多轮慢推），请一次性产出有画面感、忠于角色性格与关系的完整相处实录，并同步给出精准结算数据。
当前世界时间：${wc.full_label}（ISO: ${wc.iso_local}，天气：${wc.weather}）。
用户：${describeUser(userProfile)}。
尺度说明：请直接依据每位角色的性格、双方既定关系、眼中的你、已生效的深层认知/心理刻印与过往记忆自然演绎。
${otherPending.notes.length ? `其他角色当晚待续约定提醒：${otherPending.notes.join('；')}（若本场在深夜结束且仍有其他角色的当晚待赴约定，切勿过夜睡到次日，应在当晚散场独处时刻结束以便用户继续赴约）。` : ''}
要求：
1. 若用户未写具体情境或选了智能选点/时间，优先自然承接最近 LINE 聊天或待兑现约定/Velvet 预约；若无约定则结合角色身份、关系与当下时段安排一场贴合她的东京相处。
2. start_iso 必须晚于或等于当前时间（${wc.iso_local}），最多往后推 7 天；duration_minutes 填本场互动本身的耗时（60~540 分钟）。
3. 【结算时间铁律：结算点 = 下一个用户自然的清醒独处时间点】
   - 返回 settle_iso（格式 YYYY-MM-DD HH:mm）与 overnight_sleep（布尔值），代表本场彻底结束、且用户处于清醒、独处、可以自然拿出手机自由行动的下一个时间点！
   - 若本场在白天或前半夜较早结束（散场返程安顿后仍在 23:30 之前，且未入睡过夜），overnight_sleep 填 false，settle_iso 设为道别返程后用户独处的时刻（比互动结束晚 15~35 分钟）。
   - 若本场包含留宿过夜/同床入眠，或者互动结束/返程已跨入深夜与凌晨（23:50 至次日 07:30，且无其他角色的当晚待赴约定——正常人半夜回家必然睡觉而非停在凌晨一两点大街上！），必须设 overnight_sleep 为 true，将整晚睡眠与次日晨间洗漱/告别一并跨过，settle_iso 直接落到【次日早晨/上午（08:30~10:15）用户睡醒且恢复独处的自然时刻】，同时将每位角色的 state_patch 更新为次日清晨/上午她所在的位置与日常状态！
4. story 写 450~750 字精炼生动的完整相处实录（有具体东京场景细节、人物神态与自然对白，对白用日文直角引号「……」，完整覆盖相见、互动高潮与收尾）。
5. met_user_in_person 只在本场确实与用户当面见过时为 true；未见面、仅远程联系填 false，未参与也不知情者 memory_summary 留空。
6. intimate_delta 严格只统计本场【实质发生并完成】的次数（纯牵手拥抱接吻填 0；有实质发生再按真实回数填 sex/oral/paizuri/anal）。
只输出一个严格合法 JSON 对象（不要 markdown 代码块）：
{
  "start_iso": "YYYY-MM-DD HH:mm",
  "duration_minutes": 180,
  "overnight_sleep": false,
  "settle_iso": "YYYY-MM-DD HH:mm（下一个用户自然的清醒独处时间点，禁停在无约定的凌晨 00:00~07:30）",
  "location": "具体东京地点（10~24字）",
  "weather": "4字天气",
  "story": "450~750字精炼完整的本次相处实录",
  "scene_summary": "40~95字本场总览摘要",
  "illustration": {
    "nsfw": false,
    "cast": [${chars.length ? '"self"' : ''}],
    "outfit_mode": "custom",
    "scene_tags": "pov, 12-18 English Danbooru tags strictly from the user's first-person eye-level view depicting the most memorable moment of this outing (outfit/undress state, pose & expression facing/near viewer, Tokyo setting & lighting; NO faceless male / NO 1boy)"
  },
  "characters": [
    {
      "character_id": "原样返回角色id",
      "met_user_in_person": true,
      "mood": "2~4字散场心情",
      "memory_summary": "45~100字严格站在该角色第一人称视角（「我…」）书写的线下记忆（${getUserMemoryPromptRule()}，禁写第三人称自称，保留具体事件与约定）",
      "state_patch": {
        "current_location": "散场后所在地点",
        "current_activity": "散场后在做什么",
        "current_outfit": "穿着（有变化才填）",
        "recent_experience": "一句话概括刚经历的事",
        "inner_thought": "散场后脑海里自然闪过的一句 OS 心里话（默认省略主语「我/我觉得」，不要写成句句带「我」的汇报腔）",
        "mental_imprints": ["仅当本场明确植入催眠暗示/认知改写/永久服从规则时填写，没有填[]"],
        "user_impression": "平实更新此刻对${getUserMemoryLabel()}的整体主观印象（30~90字，不带昨晚/今晚等时间词；如实保留她基于自身处境的距离感、现实顾虑或分寸，不把单次善意直接拔高成深层依赖）",
        "new_promise": {"content": "本场新立下的待兑现邀约或计划（常态规矩不填，没有则留空）", "world_time": "约定的目标时间（如 10月26日 周一 15:00，未定具体时间留空，勿填当下时间）"},
        "fulfilled_promises": ["本场已兑现、取消或已被新安排取代的旧约定，没有填[]"],
        "relationship_update": "仅当双方客观关系定位确实改变时用平实一句话写清（保留原有现实顾虑与分寸），普通相处留空"
      },
      "shared_platforms": ["若本场角色把某平台联系方式给了对方则填 line/x/x_alt/onlyfans/phub/dating/pure/velvet，否则填[]"],
      "intimate_delta": {"partner": "你", "sex": 0, "oral": 0, "paizuri": 0, "anal": 0}
    }
  ]
}`;

      const userPayload = [
        useSmartLocation ? '地点：智能选点（优先对齐约定，否则贴合角色与关系）' : `指定地点：${rawLoc}`,
        useSmartAutoTime ? '出发时间：智能对齐约定或合理近时' : `出发时间已固定：${wc.iso_local}`,
        trimmedOpening ? `用户期望的相处方向：${trimmedOpening}` : '用户未指定具体安排：请完全顺着最近聊天约定、角色性格与当下关系自由安排一场自然完整的相处。',
        charBriefs.length ? `本次同行角色：\n${charBriefs.join('\n---\n')}` : '本次模式：独自外出快速漫步。',
      ].join('\n\n');

      const raw = await callLlm(
        [
          { role: 'system', content: sys },
          { role: 'user', content: userPayload },
        ],
        { temperature: 0.85, idleTimeoutMs: 75000, maxTotalMs: 180000, signal: stop.signal }
      );
      stop.signal.throwIfAborted();
      stop.lock();
      const parsed = extractJsonFromLlm(raw);

      // Compute start & next natural solo world clock safely (strictly moving forward, never stranding in wee hours!)
      const startMs = useSmartAutoTime ? suggestedStartMs(parsed?.start_iso, wc.world_ms) ?? wc.world_ms : wc.world_ms;
      const durMin = Math.max(30, Math.min(720, Math.round(Number(parsed?.duration_minutes) || 150)));
      const rawActivityEndMs = startMs + durMin * 60000;
      const storyTail = String(parsed?.story || '').slice(-500);
      const { worldMs: endMs, crossedSleep } = computeNextNaturalSoloWorldMs({
        baseMs: rawActivityEndMs,
        startMs,
        settleIso: parsed?.settle_iso || '',
        overnightSleep: Boolean(parsed?.overnight_sleep),
        endingText: `${storyTail}\n${parsed?.scene_summary || ''}`,
        timeMode: 'auto',
        isQuickMode: true,
        hasTonightFollowup: otherPending.hasTonightFollowup,
      });
      const finalWeather = keepWeatherOpen ? String(parsed?.weather || '').trim().slice(0, 12) : explicitWeather;
      const endWc = updateWorldClock({
        set_world_ms: endMs,
        ...(finalWeather ? { weather: finalWeather } : {}),
      });
      const startFmt = formatWorldTime(startMs);
      const startLabel = startFmt.short_label;
      const endSpanLabel =
        startFmt.date_str === endWc.date_str ? `${startLabel} → ${endWc.time_str}` : `${startLabel} → 次日 ${endWc.time_str}`;
      const finalLoc = (!useSmartLocation && rawLoc)
        ? rawLoc
        : String(parsed?.location || '').trim().slice(0, 60) || (chars[0] ? `${chars[0].tokyo_ward} · 约会现场` : '东京街头');
      const finalTitle = explicitTitle || (chars.length ? `⚡ ${finalLoc} · ${chars.map(c => c.name).join(' & ')}` : `⚡ ${finalLoc} · 快速漫步`);
      const storyText = String(parsed?.story || parsed?.scene_summary || '两人一起在东京度过了一段充实而愉快的时光。')
        .replace(/“/g, '「')
        .replace(/”/g, '」')
        .trim();
      const sceneSummary = String(parsed?.scene_summary || storyText.slice(0, 90)).trim();

      const ill = parsed?.illustration && typeof parsed.illustration === 'object' ? parsed.illustration : {};
      const illTags = String(ill.scene_tags || '').trim();
      const illCast = ill.cast ? normalizeCast(ill.cast) : chars.length ? ['self'] : [];
      const illOutfitMode = ['everyday', 'private', 'glam', 'custom'].includes(String(ill.outfit_mode || '').toLowerCase())
        ? String(ill.outfit_mode).toLowerCase()
        : 'custom';

      if (openingUserTurnId) {
        db.prepare('UPDATE offline_turns SET scene_time_label = ?, world_ms = ? WHERE id = ?').run(startLabel, startMs, openingUserTurnId);
      }
      db.prepare(
        `INSERT INTO offline_turns (id, session_id, turn_index, role, content, scene_time_label, world_ms, actions_json, image_url, image_scene_tags, image_cast_json, image_nsfw, created_at)
         VALUES (?, ?, ?, 'narrator', ?, ?, ?, '[]', '', ?, ?, ?, ?)`
      ).run(
        uuidv4(),
        sid,
        turnIdx,
        storyText,
        endSpanLabel,
        endWc.world_ms,
        illTags,
        JSON.stringify({ cast: illCast, outfit_mode: illOutfitMode }),
        ill.nsfw ? 1 : 0,
        Date.now()
      );

      // Settle every participating character atomically!
      const charEntries = Array.isArray(parsed?.characters) ? parsed.characters : [];
      for (const c of chars) {
        const entry = charEntries.find(x => x?.character_id === c.id) || (chars.length === 1 ? charEntries[0] : null);
        if (!entry) continue;
        const metInPerson = applySceneContacts(c.id, entry, endWc.world_ms);
        if (!metInPerson && !String(entry.memory_summary || '').trim()) continue;
        const nextMood = String(entry.mood || c.mood || '满足').slice(0, 12);
        db.prepare('UPDATE characters SET mood = ?, last_sim_world_ms = ?, updated_at = ? WHERE id = ?').run(nextMood, endWc.world_ms, Date.now(), c.id);
        const memText = String(entry.memory_summary || `我在「${finalLoc}」与${getUserMemoryLabel()}度过了一段线下时光。`)
          .replace(/\s*\n+\s*/g, ' ')
          .trim();
        if (memText) {
          recordCharacterMemory({
            characterId: c.id,
            source: 'offline',
            kind: 'offline',
            summary: memText,
            importance: 4,
            worldTimeMs: endWc.world_ms,
          });
        }
        if (entry.state_patch && typeof entry.state_patch === 'object') {
          const sp = { ...entry.state_patch };
          if (crossedSleep && /洗漱休息|准备睡|卸妆沐浴|刚送走|刚乘车回到/.test(String(sp.current_activity || ''))) {
            sp.current_activity = '昨晚安睡一夜，清晨起床整理完毕开启白天的日常';
          }
          if (Array.isArray(sp.fulfilled_promises) && sp.fulfilled_promises.length) {
            const curSt = getCharacterState(c);
            if (curSt.active_promises.length) {
              sp.active_promises = removeFulfilledPromises(curSt.active_promises, sp.fulfilled_promises);
            }
          }
          patchCharacterState(c.id, sp);
          if (sp.relationship_update) {
            applyRelationshipUpdate(c.id, { relationship: sp.relationship_update });
          }
        }
        const d = entry.intimate_delta;
        if (metInPerson && d && typeof d === 'object') {
          const sum = (Number(d.sex) || 0) + (Number(d.oral) || 0) + (Number(d.paizuri) || 0) + (Number(d.anal) || 0);
          if (sum > 0) {
            applyIntimateDelta(c.id, {
              partner: String(d.partner || '你').trim(),
              sex: Math.min(5, Number(d.sex) || 0),
              oral: Math.min(5, Number(d.oral) || 0),
              paizuri: Math.min(5, Number(d.paizuri) || 0),
              anal: Math.min(5, Number(d.anal) || 0),
              world_time_label: endWc.short_label,
            });
          }
        }
      }

      db.prepare("UPDATE offline_sessions SET title = ?, location = ?, status = 'settled', scene_summary = ?, started_world_ms = ?, last_world_ms = ?, updated_at = ? WHERE id = ?").run(
        finalTitle,
        finalLoc,
        sceneSummary,
        startMs,
        endWc.world_ms,
        Date.now(),
        sid
      );
      console.log(`[offline:quick:${sid}] settled (${chars.map(c => c.name).join('+') || 'solo'}) +${durMin}m -> ${endWc.short_label}`);
    } catch (err) {
      if (stop.signal.aborted) {
        removeOfflineSession(sid);
        stop.outcome = { stopped: true, removed_session: true };
      } else {
        sessionLastErrors.set(sid, String(err?.message || err));
        console.error(`[offline:quick:${sid}] failed:`, err?.message || err);
        if (!runAsync) throw err;
      }
    } finally {
      stop.end();
      generatingSessions.delete(sid);
      sessionStreamState.delete(sid);
    }
  };

  const runOpening = async () => {
    generatingSessions.add(sid);
    sessionLastErrors.delete(sid);
    const needSmartCtx = useSmartAutoTime || useSmartLocation;
    sessionStreamState.set(sid, {
      text: '',
      status: needSmartCtx
        ? '正在结合最近 LINE 约定与角色作息智能校准时间与地点…'
        : '特图正在规划本幕节奏与开场细节…',
      continueCount: 0,
    });
    const stop = beginStoppable(sid);
    let liveText = '';
    try {
      let activeWc = wc;
      let activeLoc = initialLoc;
      let smartReason = '';
      if (needSmartCtx) {
        const resolved = await resolveSmartOfflineStartContext({
          chars,
          location: useSmartLocation ? '' : rawLoc,
          needSmartTime: useSmartAutoTime,
          needSmartLocation: useSmartLocation,
          openingPrompt: trimmedOpening,
          weather,
          excludeSessionId: sid,
          signal: stop.signal,
        });
        activeWc = resolved.worldClock;
        activeLoc = resolved.location;
        smartReason = resolved.reason;
        const resolvedTitle =
          explicitTitle ||
          (chars.length ? `${activeLoc} · ${chars.map(c => c.name).join(' & ')}` : `${activeLoc} · 独自漫步`);
        db.prepare('UPDATE offline_sessions SET title = ?, location = ?, started_world_ms = ?, last_world_ms = ?, updated_at = ? WHERE id = ?').run(
          resolvedTitle,
          activeLoc,
          activeWc.world_ms,
          activeWc.world_ms,
          Date.now(),
          sid
        );
        if (openingUserTurnId) {
          db.prepare('UPDATE offline_turns SET scene_time_label = ?, world_ms = ? WHERE id = ?').run(
            activeWc.short_label,
            activeWc.world_ms,
            openingUserTurnId
          );
        }
        sessionStreamState.set(sid, {
          text: '',
          status: smartReason
            ? `已智能定位至 ${activeWc.short_label} · ${activeLoc}（${smartReason}），特图正在铺陈开场…`
            : `已定位至 ${activeWc.short_label} · ${activeLoc}，特图正在铺陈开场…`,
          continueCount: 0,
        });
      }

      stop.signal.throwIfAborted();
      const sessionRow = db.prepare('SELECT * FROM offline_sessions WHERE id = ?').get(sid);
      if (!sessionRow) return;
      const openingText = trimmedOpening
        ? trimmedOpening
        : chars.length === 1
          ? `（现在是 ${activeWc.full_label}，天气${activeWc.weather}。我此刻在「${activeLoc}」；请结合我与 ${chars[0].name} 的约定、近期私信与她当前的实际所在位置自然展开开场第一幕——若我们已有碰面约定或同在一处则顺势相见，若尚在赴约途中或分处两地也按真实空间位置自然铺陈。）`
          : chars.length > 1
            ? `（现在是 ${activeWc.full_label}，天气${activeWc.weather}。我此刻在「${activeLoc}」（本场已载入档案角色：${chars.map(c => c.name).join('、')}）。请结合各自的待兑现约定、近期私信与每位角色当前的实际所在位置自然展开开场第一幕——只有确实约在同一处或此刻同地相见的角色才在现场登场，其余尚未碰面的角色请保留在她们各自原本的位置，切勿把所有人强行凑到同一地点。）`
            : `（现在是 ${activeWc.full_label}，天气${activeWc.weather}。我独自一人来到了东京「${activeLoc}」。请以东京真实都市氛围、光影与烟火气自然展开独自外出的开场第一幕。）`;

      const { messages, temperature, reasoningEffort } = compileOfflineMessages(sessionRow, chars, [], openingText);
      const { text: raw } = await callLlmStreamWithAutoContinue(messages, {
        model: getProProfileModel(),
        temperature,
        reasoningEffort: reasoningEffort || 'low',
        idleTimeoutMs: 90000,
        maxTotalMs: 300000,
        maxContinues: 10,
        requireClosingTag: '</action>',
        completeCheck: raw => /<\/scene_ill>/i.test(raw),
        signal: stop.signal,
        onUpdate: ({ raw: liveRaw, continueCount, status }) => {
          liveText = liveRaw || liveText;
          const preview = extractLivePlotPreview(liveRaw);
          sessionStreamState.set(sid, {
            text: preview,
            status: preview
              ? status
              : continueCount > 0
                ? status
                : '特图正在构思本幕时间线、排重与角色心声…',
            continueCount,
          });
        },
      });
      stop.lock();
      const parsed = parseOfflineResponse(raw);
      const freshSession = db.prepare('SELECT * FROM offline_sessions WHERE id = ?').get(sid);
      if (!freshSession) return;
      const freshChars = cleanIds.map(id => getCharacter(id)).filter(Boolean);
      const openingNarrId = uuidv4();
      const applied = applyTurnMeta(freshSession, freshChars, parsed.meta, parsed.sceneTimeRaw, {
        userInputText: trimmedOpening,
        narratorTurnId: openingNarrId,
        plot: parsed.plot,
        baseWorldMs: activeWc.world_ms,
      });
      if (!applied.sceneTags) {
        const synth = await synthesizeMissingSceneIll(parsed.plot, freshChars, applied.location, '');
        applied.sceneTags = synth.sceneTags;
        applied.castJson = JSON.stringify({ cast: synth.cast, outfit_mode: synth.outfitMode });
        applied.nsfw = synth.nsfw;
      }
      db.prepare(
        `INSERT INTO offline_turns (id, session_id, turn_index, role, content, scene_time_label, world_ms, actions_json, image_url, image_scene_tags, image_cast_json, image_nsfw, created_at)
         VALUES (?, ?, ?, 'narrator', ?, ?, ?, ?, '', ?, ?, ?, ?)`
      ).run(
        openingNarrId,
        sid,
        turnIdx,
        parsed.plot,
        applied.worldClock.short_label,
        applied.worldClock.world_ms,
        JSON.stringify(parsed.actions),
        applied.sceneTags,
        applied.castJson,
        applied.nsfw ? 1 : 0,
        Date.now()
      );
    } catch (err) {
      if (stop.signal.aborted) {
        const keptPartial = saveStoppedNarration(sid, turnIdx, liveText);
        if (!keptPartial) sessionLastErrors.set(sid, '已终止生成');
        stop.outcome = { stopped: true, kept_partial: keptPartial };
      } else {
        sessionLastErrors.set(sid, String(err?.message || err));
        console.error(`[offline:create:${sid}] failed:`, err?.message || err);
        if (!runAsync) throw err;
      }
    } finally {
      stop.end();
      generatingSessions.delete(sid);
      sessionStreamState.delete(sid);
    }
  };

  const runMultiDayGuidedProgression = async () => {
    generatingSessions.add(sid);
    sessionLastErrors.delete(sid);
    sessionStreamState.set(sid, {
      text: '',
      status: `正在编排这 ${daysToAdvance} 天的时间线与同期东京群像切面…`,
      continueCount: 0,
    });
    const stop = beginStoppable(sid);
    try {
      const userProfile = getUserProfile();
      const globalExtra = String(getSetting('llm_system_extra', '') || '').trim();
      const explicitWeather = String(weather || '').trim();
      const keepWeatherOpen = !explicitWeather || explicitWeather === '保持当前';

      const startMs = wc.world_ms;
      const defaultEndDate = new Date(startMs + daysToAdvance * 86_400_000);
      if (defaultEndDate.getUTCHours() < 8 || defaultEndDate.getUTCHours() >= 23) {
        defaultEndDate.setUTCHours(10, 15, 0, 0);
      }
      const targetRefFmt = formatWorldTime(defaultEndDate.getTime());

      const dayCalendarLines = [];
      const calStep = daysToAdvance <= 10 ? 1 : Math.max(1, Math.floor(daysToAdvance / 8));
      for (let d = 1; d <= daysToAdvance; d += calStep) {
        const df = formatWorldTime(startMs + d * 86_400_000);
        dayCalendarLines.push(`第 ${d} 日：${df.date_str} ${df.weekday_str}`);
      }
      if (daysToAdvance > 1 && !dayCalendarLines[dayCalendarLines.length - 1]?.startsWith(`第 ${daysToAdvance} 日：`)) {
        dayCalendarLines.push(`第 ${daysToAdvance} 日（落点日）：${targetRefFmt.date_str} ${targetRefFmt.weekday_str}`);
      }

      const primaryIdSet = new Set(multiDayPrimaryChars.map(c => c.id));
      const buildCharBrief = (c, { isSide = false } = {}) => {
        const st = getCharacterState(c);
        const live = liveStateAt(st, startMs, LIVE_STATE_HOURS.scene);
        const stats = getIntimateStats(c);
        const pro = c.pro_profile && typeof c.pro_profile === 'object' ? c.pro_profile : {};
        const nsfw = c.nsfw_preferences || {};
        const apps = c.apps_enabled || {};
        const isMale = String(c.gender || 'female').toLowerCase() === 'male';
        const specificDirective = String(cleanDirectives[c.id] || '').trim();
        const lineLimit = isSide ? 12 : 20;
        const memLimit = isSide ? 16 : 28;
        const userIntimateTotal =
          (Number(stats.user_sex_count) || 0) +
          (Number(stats.user_oral_count) || 0) +
          (Number(stats.user_paizuri_count) || 0) +
          (Number(stats.user_anal_count) || 0);
        const canShowNsfwPrefs =
          !isMale &&
          !isSide &&
          (userIntimateTotal > 0 || stats.relationship_status === '与你交往中');
        const hardLimits = String(nsfw.limits || c.boundaries || '').trim();
        const recentLine = db
          .prepare(
            `SELECT COALESCE(channel, 'line') as channel, sender, content, image_caption, world_time_ms FROM line_messages WHERE character_id = ? AND sender != 'system' AND (trim(content) != '' OR trim(image_caption) != '') ORDER BY created_at DESC LIMIT ${lineLimit}`
          )
          .all(c.id)
          .reverse()
          .map(m => {
            const ts = m.world_time_ms ? `[${formatWorldTime(m.world_time_ms).short_label}] ` : '';
            const chTag = m.channel && m.channel !== 'line' ? `[${CHAT_CHANNEL_LABELS[m.channel] || m.channel}] ` : '';
            const body = String(m.content || '').trim() || (m.image_caption ? `[照片: ${m.image_caption}]` : '');
            return `${ts}${chTag}${m.sender === 'user' ? userNameInMemory(userProfile) || '男主' : c.name}：${String(body).slice(0, 140)}`;
          })
          .join('\n');
        const recentMems = db
          .prepare(
            `SELECT world_time_label, summary FROM character_memories WHERE character_id = ? AND archived = 0 AND kind != 'social_post' ORDER BY world_time_ms DESC, created_at DESC LIMIT ${memLimit}`
          )
          .all(c.id)
          .reverse()
          .map(m => `- [${m.world_time_label}] ${m.summary}`)
          .join('\n');
        return [
          `角色：${c.name}（id="${c.id}"，${isMale ? '男性' : '女性'}，${c.age}岁，${c.nationality}，常驻${c.tokyo_ward}，${c.occupation}）`,
          `性格与说话习惯：对外=${c.public_persona} ｜ 私下=${c.private_persona}${c.secret_side ? ` ｜ 私下侧面=${c.secret_side}` : ''}${c.speech_style ? ` ｜ 口吻=${c.speech_style}` : ''}`,
          `与男主的既定关系：${pro.relationship || '熟人/初识'} ｜ 当前心情=${c.mood}`,
          pro.author_notes ? `作者防OOC校准底色：${pro.author_notes}` : '',
          c.backstory ? `生平前史与关系脉络：\n${c.backstory}` : '',
          pro.self_narration && !isSide ? `内心独白底色：\n${pro.self_narration}` : '',
          !isMale
            ? `情感与亲密实绩：感情状态=${stats.relationship_status} ｜ 处女=${stats.is_virgin} ｜ 与男主实质亲密次数（做爱=${stats.user_sex_count} / 口交=${stats.user_oral_count} / 乳交=${stats.user_paizuri_count} / 肛交=${stats.user_anal_count}）${canShowNsfwPrefs ? ` ｜ 亲密偏好=${nsfw.style || ''} / ${(nsfw.fetish_tags || []).join('/')}` : ''}`
            : '',
          hardLimits ? `关系底线：${hardLimits}` : '',
          (st.mental_imprints || []).length ? `已生效深层认知与长期刻印：${st.mental_imprints.join('；')}` : '',
          `已开平台：X=${Boolean(apps.x)}${c.x_alt_handle ? '(含小号)' : ''} / OF=${Boolean(apps.onlyfans)} / PHub=${Boolean(apps.phub)} / Tinder=${Boolean(apps.dating)} / Pure=${Boolean(apps.pure)} / Velvet=${Boolean(apps.velvet)}`,
          specificDirective ? `【针对 ${c.name} 的专属行为指导】：${specificDirective}` : '',
          live.current_location || live.current_activity ? `起始状态：${[live.current_location, live.current_activity].filter(Boolean).join(' · ')}` : '',
          st.user_impression ? `当前对男主的印象：${st.user_impression}` : '',
          st.active_promises.length ? `待兑现约定：${st.active_promises.map(p => `${p.world_time ? `[${p.world_time}] ` : ''}${p.content}`).join('；')}` : '',
          (st.peer_ties || []).length ? `与其他人物的当前关系：${st.peer_ties.map(t => `${t.name}(${t.stage}${t.note ? `：${t.note}` : ''})`).join('；')}` : '',
          recentMems ? `近期核心记忆（按时间先后排列）：\n${recentMems}` : '',
          recentLine ? `最近聊天记录：\n${recentLine}` : '',
        ]
          .filter(Boolean)
          .join('\n');
      };

      const primaryBriefs = multiDayPrimaryChars.map(c => buildCharBrief(c, { isSide: false }));
      const sideCastBriefs = multiDaySideChars.map(c => buildCharBrief(c, { isSide: true }));

      const [minTargetChars, maxTargetChars] =
        daysToAdvance === 1
          ? [2000, 3000]
          : daysToAdvance === 2
            ? [2600, 3800]
            : daysToAdvance <= 5
              ? [3200, 4800]
              : [3800, 5600];

      // ───────────────────────────────────────────────────────────────
      // PHASE 1: Live-Streamed Long-Form Multi-Day Chronicle & Ensemble
      // ───────────────────────────────────────────────────────────────
      const chronicleSys = `你是东京都市模拟世界的长篇多日纪要与群像执笔者。
当前起始世界时间：${wc.full_label}（ISO: ${wc.iso_local}，起始天气：${wc.weather}）。
本次推进跨度：向后推进 ${daysToAdvance} 天，跨越日历：
${dayCalendarLines.join('\n')}
目标落点日期：${targetRefFmt.date_str} ${targetRefFmt.weekday_str}（白天至傍晚的自然清醒时分）。
用户（男主）：${describeUser(userProfile)}。
${globalExtra ? `\n${globalExtra}\n` : ''}
【写作与叙事脉络引导】
1. 充沛长篇质感与逐日铺陈（告别摘要式流水账）：
   - 全文总字数请充分舒展在 ${minTargetChars}~${maxTargetChars} 字左右，写出真正的都市轻小说/电影长镜头质感。
   - 顺着时间流自然分章立节（例如以「【第一日 · ${formatWorldTime(startMs + 86_400_000).date_str}】」或带具体时辰街区的小标题推进），每一阶段挑选最有呼吸感的具体生活切面写深写细：季节风物、街区光影、餐桌热气、衣料与指尖的触感、欲言又止的眼神微动作，以及贴合每个人真实口吻的多轮日文直角引号「……」对白。
2. 主线行为指导与群像切面：
   - 严格遵循用户的总体行为指导与单人专属指导来安排剧情走向、关系边界与戏份比重。
   - 对平行生活的其他熟识角色，自然穿插她们的工作、学业、家庭日常或符合设定分寸的交集；尊重每个人的性格边界、既定关系与排他性。
3. 不留悬空未读私信的情境默契：
   - 跨越多日时不要写成给你发了悬空几天未回的私信；想念或日常分享请落在当面互动、独处细节或公开社交动态上。
4. 输出包裹格式：
   - 直接以 <chronicle> 开头撰写多日纪要正文，全部写完后以 </chronicle> 收尾；标签内部只写纯粹的文学纪要正文，不输出 JSON 或任何解释。`;

      const chronicleUser = [
        `推进跨度：${daysToAdvance} 天（${wc.full_label} → ${targetRefFmt.date_str} ${targetRefFmt.weekday_str}）`,
        rawLoc ? `用户指定主要场景/去处：${rawLoc}` : '场景/去处：结合行为指导、约定与东京生活轨迹自由展开',
        trimmedOpening ? `【用户总体行为指导与安排】：\n${trimmedOpening}` : '',
        perCharDirectiveLines.length ? `【用户按角色分别下达的行为指导】：\n${perCharDirectiveLines.join('\n')}` : '',
        !trimmedOpening && !perCharDirectiveLines.length
          ? `用户未填写额外硬性指导：请结合全局设定、待兑现约定、各位角色与用户的真实关系及各自生活节奏，自然饱满地铺陈这 ${daysToAdvance} 天。`
          : '',
        primaryBriefs.length
          ? `【${explicitPrimarySelected ? '主线聚焦角色（重点展开）' : '本次多日东京群像角色'}】：\n${primaryBriefs.join('\n---\n')}`
          : '本次模式：用户独自在东京度过这几天。',
        sideCastBriefs.length
          ? `【同期东京熟识群像（顺便兼顾的其他人——在多日时间流中自然穿插她们这几天的平行东京生活切片或合理交集）】：\n${sideCastBriefs.join('\n---\n')}`
          : '',
      ]
        .filter(Boolean)
        .join('\n\n');

      const { text: rawChronicle } = await callLlmStreamWithAutoContinue(
        [
          { role: 'system', content: chronicleSys },
          { role: 'user', content: chronicleUser },
        ],
        {
          model: getProProfileModel(),
          temperature: 0.78,
          reasoningEffort: 'high',
          idleTimeoutMs: 120000,
          maxTotalMs: 360000,
          maxContinues: 10,
          requireClosingTag: '</chronicle>',
          signal: stop.signal,
          continuationPrompt:
            '你的上一段多日纪要在半途中断了。请严格从刚才停下的最后一个字后面无缝接着往下写，不要重复已写过的句子或小标题，不要解释说明，最后以 </chronicle> 收尾。',
          onUpdate: ({ raw: liveRaw, continueCount, status }) => {
            const preview = extractLiveChroniclePreview(liveRaw);
            sessionStreamState.set(sid, {
              text: preview,
              status: preview
                ? continueCount > 0
                  ? status
                  : `正在流式撰写 ${daysToAdvance} 日纪要与同期群像…`
                : continueCount > 0
                  ? status
                  : `正在编排这 ${daysToAdvance} 天的时间线与东京群像切面…`,
              continueCount,
            });
          },
        }
      );

      stop.lock();
      const storyText = (
        extractLiveChroniclePreview(rawChronicle, { allowUntaggedFallback: true }).trim() ||
        `时间向后推进了 ${daysToAdvance} 天。`
      );

      // Keep the finished chronicle visible on screen while Phase 2 computes structured DB settlement!
      sessionStreamState.set(sid, {
        text: storyText,
        status: '多日纪要已成稿，正在同步全员记忆、关系账本与世界时钟…',
        continueCount: 0,
      });

      // ───────────────────────────────────────────────────────────────
      // PHASE 2: Fast Structured Multi-Character & World Settlement
      // ───────────────────────────────────────────────────────────────
      const settleRoster = chars.map(c => {
        const st = getCharacterState(c);
        const stats = getIntimateStats(c);
        const pro = c.pro_profile && typeof c.pro_profile === 'object' ? c.pro_profile : {};
        const apps = c.apps_enabled || {};
        return {
          character_id: c.id,
          name: c.name,
          cast_role: primaryIdSet.has(c.id) ? 'primary' : 'side_cast',
          home_ward: c.tokyo_ward,
          occupation: c.occupation,
          mood: c.mood,
          is_virgin: stats.is_virgin,
          relationship_status: stats.relationship_status,
          current_relationship: pro.relationship || '',
          apps_enabled: {
            x: Boolean(apps.x),
            x_alt: Boolean(c.x_alt_handle),
            onlyfans: Boolean(apps.onlyfans),
            phub: Boolean(apps.phub),
          },
          active_promises: (st.active_promises || []).map(p => p.content),
        };
      });

      const settleSys = `你是东京都市模拟世界的「多日纪要结构化结算器」。
请仔细阅读下方刚刚成稿的 ${daysToAdvance} 日纪要正文与参演角色名册（含 primary 主线角色与 side_cast 同期兼顾角色），忠实提取落点时间、场景摘要、纪念插画标签，以及【名册中每一位角色】在这 ${daysToAdvance} 天后的真实第一人称记忆、状态更新、亲密账本增量、同伴交集与可选社交动态。

【结算核对准则】
1. 落点时间（settle_iso）：
   - 返回第 ${daysToAdvance} 天（日期落在 ${targetRefFmt.date_str}）白天或傍晚的自然清醒时间点（格式 YYYY-MM-DD HH:mm，避开凌晨 00:00~07:45）。
2. 全员逐一结算（characters 数组须覆盖名册中的全部 ${chars.length} 位角色）：
   - met_user_in_person：只有在这篇纪要正文里确实与男主线下面对面相处/见面的角色才填 true；仅作为同期平行东京群像各自生活、未与男主当面见面的角色必须填 false！
   - memories：按这 ${daysToAdvance} 天里的独立事件节点拆分为 1~6 条短小清晰的【第一人称记忆】（每条 35~90 字，站在该角色自己的视角用「我…」书写，${getUserMemoryPromptRule()}，严禁用第三人称自称，不要把整段揉成一大段长文；只挂该角色亲历或知情的事，按时间先后填好 occurred_iso）。
   - 亲密账本（intimate_delta）：严格依据纪要正文中实际发生的亲密事实统计累计次数（没发生则全填 0；台下独处的专一/排他/处女角色保持全 0）。
3. 零未读私信 & 可选公开动态（social_posts）：
   - ${allowSocialPosts !== false ? `可从主线角色与同期群像角色中挑选 0~4 条最贴合她们这 ${daysToAdvance} 天真实经历的新动态（x / x_alt / onlyfans / phub），无合适契机可少填或填 []。` : '本次无需生成社交动态，social_posts 填 []。'}

只输出一个严格合法 JSON 对象（不要 markdown 代码块）：
{
  "settle_iso": "${targetRefFmt.iso_local}",
  "location": "这几天的核心场景或第${daysToAdvance}天落点地点（8~24字）",
  "weather": "第${daysToAdvance}天的4字天气",
  "title": "10~22字精炼纪要标题",
  "scene_summary": "65~130字本次${daysToAdvance}日主线与同期群像总览摘要",
  "illustration": {
    "nsfw": false,
    "cast": [${chars.length ? `"${chars[0].name}: English pose, expression & outfit tags"` : ''}],
    "outfit_mode": "custom",
    "scene_tags": "pov, 12-18 English Danbooru tags depicting the single most memorable scene from the chronicle (NO OC names / NO faceless male / NO 1boy)"
  },
  "characters": [
    {
      "character_id": "原样返回角色id",
      "met_user_in_person": true,
      "mood": "2~4字当前心情",
      "memories": [
        {"summary": "35~90字第一人称（我…）单节点核心记忆（按这${daysToAdvance}天里的实际事件拆成1~6条短记忆）", "occurred_iso": "YYYY-MM-DD HH:mm"}
      ],
      "state_patch": {
        "current_location": "第${daysToAdvance}天此刻所在的具体地点",
        "current_activity": "此刻正在做的事",
        "current_outfit": "当前穿着（有变化才填）",
        "recent_experience": "一句话概括这${daysToAdvance}天刚经历的事",
        "inner_thought": "此刻脑海里自然闪过的一句 OS 心里话（用贴身脑内闪念视角，默认省略主语「我/我觉得」，不要照搬 memories 的「我…」汇报句式）",
        "user_impression": "若这几天与${getUserMemoryLabel()}有实质深入交集则平实更新30~90字对他的主观印象（如实保留距离感与现实顾虑，无明显变化留空字符串）",
        "new_promise": {"content": "若这几天立下了尚未兑现的后续约定则填写，常态规矩不填，否则留空", "world_time": "约定的目标时间（如 10月26日 周一 15:00，未定具体时间留空）"},
        "fulfilled_promises": ["这几天已兑现、过期或被新安排取代的旧约定，没有填[]"],
        "relationship_update": "仅当双方客观关系定位确实发生改变时平实填写（保留现实分寸与顾虑），否则留空"
      },
      "shared_platforms": [],
      "intimate_delta": {"partner": "你", "partner_new": 0, "sex": 0, "oral": 0, "paizuri": 0, "anal": 0}
    }
  ],
  "peer_events": [
    {
      "char_a_id": "若纪要中两位角色有真实碰面或互动才填，否则顶层peer_events填[]",
      "char_b_id": "角色B的id",
      "stage_for_a": "A视角关系阶段",
      "note_for_a": "A对B的最新印象",
      "memory_for_a": "站在角色A第一人称视角（「我和…」）写30~75字具体交集事实",
      "stage_for_b": "B视角关系阶段",
      "note_for_b": "B对A的最新印象",
      "memory_for_b": "站在角色B第一人称视角（「我和…」）写30~75字具体交集事实"
    }
  ],
  "social_posts": [
    {
      "character_id": "发帖角色id",
      "platform": "x 或 x_alt 或 onlyfans 或 phub",
      "title": "phub必填视频标题，其他可留空",
      "content": "贴合这几天经历的推文/OF写真配文/视频简介",
      "is_ppv": false,
      "ppv_price_usd": 18,
      "nsfw": false,
      "scene_tags": "12-16 English Danbooru tags for the post photo/thumbnail (NO OC names)"
    }
  ]
}`;

      let parsed = {};
      try {
        const rawSettle = await callLlm(
          [
            { role: 'system', content: settleSys },
            {
              role: 'user',
              content: `参演角色名册（共 ${chars.length} 人）：\n${JSON.stringify(settleRoster, null, 2)}\n\n已成稿的 ${daysToAdvance} 日纪要正文：\n${storyText.slice(0, 60000)}`,
            },
          ],
          {
            model: getProProfileModel(),
            reasoningEffort: 'high',
            temperature: 0.2,
            idleTimeoutMs: 120000,
            maxTotalMs: 240000,
          }
        );
        parsed = extractJsonFromLlm(rawSettle) || {};
      } catch (settleErr) {
        console.warn(`[offline:multiday:${sid}] settlement parse fallback:`, settleErr?.message || settleErr);
      }

      // Compute clean end timestamp on Day + daysToAdvance (never stranding in 00:00~07:45)
      let endMs = defaultEndDate.getTime();
      const candMs = parseIsoLocalToWorldMs(parsed?.settle_iso, { embedded: true });
      const minAllowed = startMs + Math.max(16, daysToAdvance * 24 - 10) * 3600_000;
      const maxAllowed = startMs + (daysToAdvance * 24 + 16) * 3600_000;
      if (candMs !== null && candMs >= minAllowed && candMs <= maxAllowed) endMs = candMs;
      const endDateCheck = new Date(endMs);
      const endHourFrac = endDateCheck.getUTCHours() + endDateCheck.getUTCMinutes() / 60;
      if (endHourFrac < 7.75 || endHourFrac >= 23.8) {
        endDateCheck.setUTCHours(9, 40, 0, 0);
        if (endDateCheck.getTime() <= startMs) {
          endDateCheck.setUTCDate(endDateCheck.getUTCDate() + 1);
        }
        endMs = endDateCheck.getTime();
      }

      const finalWeather = keepWeatherOpen ? String(parsed?.weather || '').trim().slice(0, 12) : explicitWeather;
      const endWc = updateWorldClock({
        set_world_ms: endMs,
        ...(finalWeather ? { weather: finalWeather } : {}),
      });

      const startFmt = formatWorldTime(startMs);
      const spanLabel = `${startFmt.date_str} → ${endWc.date_str} ${endWc.time_str}`;
      const finalLoc = rawLoc || String(parsed?.location || '').trim().slice(0, 60) || '东京日程推演';
      const parsedTitle = String(parsed?.title || '').trim().slice(0, 42);
      const finalTitle =
        explicitTitle ||
        (parsedTitle
          ? `🗓️ ${daysToAdvance}日 · ${parsedTitle}`
          : `🗓️ ${daysToAdvance}日推演 · ${multiDayPrimaryChars.map(c => c.name).join(' & ') || finalLoc}`);
      const sceneSummary = String(parsed?.scene_summary || storyText.replace(/\s+/g, ' ').slice(0, 110)).trim();

      const ill = parsed?.illustration && typeof parsed.illustration === 'object' ? parsed.illustration : {};
      const illTags = String(ill.scene_tags || '').trim();
      const illCast = ill.cast ? normalizeCast(ill.cast) : chars.length ? ['self'] : [];
      const illOutfitMode = ['everyday', 'private', 'glam', 'custom'].includes(String(ill.outfit_mode || '').toLowerCase())
        ? String(ill.outfit_mode).toLowerCase()
        : 'custom';

      if (openingUserTurnId) {
        db.prepare('UPDATE offline_turns SET scene_time_label = ?, world_ms = ? WHERE id = ?').run(startFmt.short_label, startMs, openingUserTurnId);
      }
      db.prepare(
        `INSERT INTO offline_turns (id, session_id, turn_index, role, content, scene_time_label, world_ms, actions_json, image_url, image_scene_tags, image_cast_json, image_nsfw, created_at)
         VALUES (?, ?, ?, 'narrator', ?, ?, ?, '[]', '', ?, ?, ?, ?)`
      ).run(
        uuidv4(),
        sid,
        turnIdx,
        storyText,
        spanLabel,
        endWc.world_ms,
        illTags,
        JSON.stringify({ cast: illCast, outfit_mode: illOutfitMode }),
        ill.nsfw ? 1 : 0,
        Date.now()
      );

      // Settle all participating characters (both primary focus & side-cast ensemble!)
      const charEntries = Array.isArray(parsed?.characters) ? parsed.characters : [];
      const maxMultiIntimate = Math.min(30, Math.max(6, daysToAdvance * 4));
      const metInPersonPrimaryIds = [];
      for (const c of chars) {
        const isPrimary = primaryIdSet.has(c.id);
        const entry = charEntries.find(x => x?.character_id === c.id) || (chars.length === 1 ? charEntries[0] : null) || {};
        const metInPerson = applySceneContacts(c.id, entry, endWc.world_ms, isPrimary && !cleanDirectives[c.id]);
        if (metInPerson && isPrimary) {
          metInPersonPrimaryIds.push(c.id);
        }
        const nextMood = String(entry.mood || c.mood || '平静').slice(0, 12);
        db.prepare('UPDATE characters SET mood = ?, last_sim_world_ms = ?, updated_at = ? WHERE id = ?').run(nextMood, endWc.world_ms, Date.now(), c.id);
        const fallbackMem = metInPerson
          ? `这${daysToAdvance}天我与${getUserMemoryLabel()}在东京共度了一段时光。`
          : `这${daysToAdvance}天我在东京度过了自己的日常。`;
        const raw = Array.isArray(entry.memories)
          ? entry.memories.filter(m => typeof m?.summary === 'string' && m.summary.trim())
          : [];
        if (!raw.length) raw.push({ summary: String(entry.memory_summary || '').trim() || fallbackMem });
        for (const { summary, worldTimeMs } of timedSceneMemories(raw, startMs, endWc.world_ms)) {
          recordCharacterMemory({
            characterId: c.id,
            source: metInPerson ? 'offline' : 'milestone',
            kind: metInPerson ? 'offline' : 'guided_days',
            summary,
            importance: isPrimary || metInPerson ? 4 : 3,
            worldTimeMs,
          });
        }
        if (entry.state_patch && typeof entry.state_patch === 'object') {
          const sp = { ...entry.state_patch };
          if (!String(sp.user_impression || '').trim()) {
            delete sp.user_impression;
          }
          if (Array.isArray(sp.fulfilled_promises) && sp.fulfilled_promises.length) {
            const curSt = getCharacterState(c);
            if (curSt.active_promises.length) {
              sp.active_promises = removeFulfilledPromises(curSt.active_promises, sp.fulfilled_promises);
            }
          }
          patchCharacterState(c.id, sp);
          if (sp.relationship_update) {
            applyRelationshipUpdate(c.id, { relationship: sp.relationship_update });
          }
        }

        const d = entry.intimate_delta;
        if (d && typeof d === 'object') {
          const stats = getIntimateStats(c);
          const partnerName = String(d.partner || (metInPerson ? '你' : '')).trim();
          const isWithUser = metInPerson && (!partnerName || partnerName === '你' || partnerName === userProfile.name);
          const explicitDirectiveText = `${trimmedOpening} ${cleanDirectives[c.id] || ''}`;
          const allowOffscreenOther =
            !isWithUser &&
            ((stats.relationship_status !== '与你交往中' && !stats.is_virgin) ||
              (isPrimary && /(?:接单|伴游|拍片|合演|别人|其他男人|客人)/.test(explicitDirectiveText)));
          if (isWithUser || allowOffscreenOther) {
            const sum = (Number(d.sex) || 0) + (Number(d.oral) || 0) + (Number(d.paizuri) || 0) + (Number(d.anal) || 0);
            if (sum > 0) {
              applyIntimateDelta(c.id, {
                partner: isWithUser ? '你' : partnerName || '其他伴侣',
                partner_new: isWithUser ? 0 : Math.min(4, Math.max(0, Number(d.partner_new) || 0)),
                sex: Math.min(maxMultiIntimate, Math.max(0, Number(d.sex) || 0)),
                oral: Math.min(maxMultiIntimate, Math.max(0, Number(d.oral) || 0)),
                paizuri: Math.min(maxMultiIntimate, Math.max(0, Number(d.paizuri) || 0)),
                anal: Math.min(maxMultiIntimate, Math.max(0, Number(d.anal) || 0)),
                world_time_label: endWc.short_label,
              });
            }
          }
        }
      }

      // Apply bilateral peer-to-peer events if any
      const peerEvents = Array.isArray(parsed?.peer_events) ? parsed.peer_events : [];
      for (const pe of peerEvents.slice(0, 4)) {
        const charA = getCharacter(pe?.char_a_id);
        const charB = getCharacter(pe?.char_b_id);
        if (!charA || !charB || charA.id === charB.id) continue;
        upsertBilateralPeerTie(charA.id, charB.id, {
          stageA: pe.stage_for_a || '熟络朋友',
          noteA: pe.note_for_a || '',
          stageB: pe.stage_for_b || pe.stage_for_a || '熟络朋友',
          noteB: pe.note_for_b || '',
          worldTimeLabel: endWc.short_label,
        });
        if (pe.memory_for_a) {
          recordCharacterMemory({
            characterId: charA.id,
            source: 'milestone',
            kind: 'social_interact',
            summary: String(pe.memory_for_a).trim(),
            importance: 3,
            worldTimeMs: endWc.world_ms,
          });
        }
        if (pe.memory_for_b) {
          recordCharacterMemory({
            characterId: charB.id,
            source: 'milestone',
            kind: 'social_interact',
            summary: String(pe.memory_for_b).trim(),
            importance: 3,
            worldTimeMs: endWc.world_ms,
          });
        }
      }

      // Optional lazy-rendered timeline posts (strictly NO unread DMs!)
      if (allowSocialPosts !== false && Array.isArray(parsed?.social_posts)) {
        let postTs = Date.now();
        for (const sp of parsed.social_posts.slice(0, 4)) {
          const pc = getCharacter(sp?.character_id);
          const plat = String(sp?.platform || '').trim().toLowerCase();
          const content = String(sp?.content || '').trim();
          if (!pc || !content) continue;
          const slug = String(pc.english_name || pc.id || 'tokyo')
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '_')
            .replace(/^_+|_+$/g, '')
            .slice(0, 16) || 'tokyo_user';
          const scene = String(sp?.scene_tags || '').trim();
          const shotJson = JSON.stringify({ cast: ['self'], outfit_mode: 'custom' });

          if (plat === 'x' || plat === 'x_alt') {
            const isAlt = plat === 'x_alt';
            if (!pc.apps_enabled?.x) {
              upsertCharacter({
                id: pc.id,
                apps_enabled: { ...(pc.apps_enabled || {}), line: true, x: true },
                x_handle: pc.x_handle || `@${slug}`,
                x_display_name: pc.x_display_name || pc.name,
              });
            }
            const freshPc = getCharacter(pc.id) || pc;
            const authorName = isAlt ? (freshPc.x_alt_display_name || `${freshPc.name}（里）`) : (freshPc.x_display_name || freshPc.name);
            const handle = isAlt ? (freshPc.x_alt_handle || `@${slug}_priv`) : (freshPc.x_handle || `@${slug}`);
            const hasPhoto = Boolean(scene);
            db.prepare(
              `INSERT INTO x_posts (id, character_id, is_alt, author_name, handle, verified, content, topic, has_photo, scene_tags, outfit_mode, v5_shot_json, image_url, likes, reposts, views, liked_by_user, reposted_by_user, created_at, world_time_ms)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'custom', ?, '', ?, ?, ?, 0, 0, ?, ?)`
            ).run(
              uuidv4(),
              freshPc.id,
              isAlt ? 1 : 0,
              authorName,
              handle,
              freshPc.x_verified ? 1 : 0,
              content,
              '东京日常',
              hasPhoto ? 1 : 0,
              scene,
              shotJson,
              Math.floor(15 + Math.random() * 240),
              Math.floor(2 + Math.random() * 32),
              Math.floor(240 + Math.random() * 3600),
              postTs++,
              endWc.world_ms
            );
            recordCharacterMemory({
              characterId: freshPc.id,
              source: isAlt ? 'x_alt' : 'x',
              kind: 'social_post',
              importance: 2,
              summary: `我在 ${isAlt ? 'X 隐秘小号' : 'X 主号'} 发布了动态：「${content.slice(0, 60)}」`,
              worldTimeMs: endWc.world_ms,
            });
          } else if (plat === 'onlyfans') {
            if (!pc.apps_enabled?.onlyfans) {
              upsertCharacter({
                id: pc.id,
                apps_enabled: { ...(pc.apps_enabled || {}), line: true, onlyfans: true },
                of_handle: pc.of_handle || `@of_${slug}`,
              });
            }
            const freshPc = getCharacter(pc.id) || pc;
            const isPpv = Boolean(sp.is_ppv);
            const ppvPrice = isPpv ? Math.max(5, Math.min(50, Number(sp.ppv_price_usd) || 18)) : 0;
            const unlocked = isPpv && !freshPc.of_subscribed ? 0 : 1;
            db.prepare(
              `INSERT INTO of_posts (id, character_id, caption, is_ppv, ppv_price_usd, unlocked, scene_tags, outfit_mode, v5_shot_json, image_url, likes, liked_by_user, tips_usd, created_at, world_time_ms)
               VALUES (?, ?, ?, ?, ?, ?, ?, 'custom', ?, '', ?, 0, 0, ?, ?)`
            ).run(
              uuidv4(),
              freshPc.id,
              content,
              isPpv ? 1 : 0,
              ppvPrice,
              unlocked,
              scene || 'nsfw, seductive boudoir pose, sheer lingerie, warm bedroom lighting, looking at camera',
              shotJson,
              Math.floor(28 + Math.random() * 260),
              postTs++,
              endWc.world_ms
            );
            recordCharacterMemory({
              characterId: freshPc.id,
              source: 'onlyfans',
              kind: 'social_post',
              importance: 2,
              summary: `我在 OnlyFans 发布了新写真：「${content.slice(0, 60)}」`,
              worldTimeMs: endWc.world_ms,
            });
          } else if (plat === 'phub') {
            if (!pc.apps_enabled?.phub) {
              upsertCharacter({
                id: pc.id,
                apps_enabled: { ...(pc.apps_enabled || {}), line: true, phub: true },
                phub_channel: pc.phub_channel || `${pc.name} Official`,
              });
            }
            const freshPc = getCharacter(pc.id) || pc;
            const vidTitle = String(sp.title || content.slice(0, 42) || `${freshPc.name} 最新录像`).trim();
            db.prepare(
              `INSERT INTO phub_videos (id, character_id, channel_name, title, description, duration, views, rating_pct, category, tags, scene_tags, outfit_mode, v5_shot_json, co_character_ids, thumbnail_url, bookmarked, created_at, world_time_ms)
               VALUES (?, ?, ?, ?, ?, '19:40', ?, ?, 'POV', ?, ?, 'custom', ?, '[]', '', 0, ?, ?)`
            ).run(
              uuidv4(),
              freshPc.id,
              freshPc.phub_channel || `${freshPc.name} Official`,
              vidTitle,
              content,
              Math.floor(900 + Math.random() * 16000),
              96 + Math.floor(Math.random() * 4),
              JSON.stringify(['Tokyo', 'POV', '4K', 'NSFW']),
              scene || 'nsfw, cinematic widescreen 16:9 adult video still, seductive gaze at camera, bedroom lighting',
              shotJson,
              postTs++,
              endWc.world_ms
            );
            recordCharacterMemory({
              characterId: freshPc.id,
              source: 'phub',
              kind: 'social_post',
              importance: 2,
              summary: `我在 PornHub 频道上传了新视频：「${vidTitle.slice(0, 60)}」`,
              worldTimeMs: endWc.world_ms,
            });
          }
        }
      }

      db.prepare("UPDATE offline_sessions SET title = ?, location = ?, status = 'settled', scene_summary = ?, started_world_ms = ?, last_world_ms = ?, updated_at = ? WHERE id = ?").run(
        finalTitle,
        finalLoc,
        sceneSummary,
        startMs,
        endWc.world_ms,
        Date.now(),
        sid
      );

      // Always anchor autonomous tick to endWc.world_ms first so a multi-day jump never causes /api/home to replay or double-fire!
      setSetting('proactive_line_tick_state', { last_world_ms: endWc.world_ms, last_real_ms: Date.now() });

      // At the landing moment (endWc.world_ms), roll a natural probability for 1-2 frequently chatted LINE contacts to send a fresh message!
      const multiDayProactiveProb = Math.min(0.65, 0.28 + daysToAdvance * 0.10);
      if (allowProactiveLine !== false && getSetting('proactive_line_enabled', true) !== false && Math.random() < multiDayProactiveProb) {
        sessionStreamState.set(sid, {
          text: storyText,
          status: '正在同步落点时刻的通讯状态…',
          continueCount: 0,
        });
        try {
          await generateProactiveLineMessages({
            excludeCharIds: metInPersonPrimaryIds,
            maxSenders: daysToAdvance >= 4 && Math.random() < 0.5 ? 2 : 1,
            worldTimeMs: endWc.world_ms,
            triggerReason: 'multiday_settle',
            contextNote: `时间刚推进了 ${daysToAdvance} 天来到 ${endWc.full_label}。`,
          });
        } catch (proErr) {
          console.warn(`[offline:multiday:${sid}] proactive line skipped:`, proErr?.message || proErr);
        }
      }

      // Quietly let other familiar background characters catch up to the new date without double-sending DMs
      void evolveOffscreenWorld({ force: false, minElapsedHours: 18, allowProactiveLine: false }).catch(() => {});
      console.log(`[offline:multiday:${sid}] settled +${daysToAdvance}d (${chars.map(c => c.name).join('+') || 'solo'}) -> ${endWc.short_label}`);
    } catch (err) {
      if (stop.signal.aborted) {
        removeOfflineSession(sid);
        stop.outcome = { stopped: true, removed_session: true };
      } else {
        sessionLastErrors.set(sid, String(err?.message || err));
        console.error(`[offline:multiday:${sid}] failed:`, err?.message || err);
        if (!runAsync) throw err;
      }
    } finally {
      stop.end();
      generatingSessions.delete(sid);
      sessionStreamState.delete(sid);
    }
  };

  const runner = isMultiDay ? runMultiDayGuidedProgression : quickMode ? runQuickOuting : runOpening;
  if (runAsync) {
    generatingSessions.add(sid);
    void runner();
    return getOfflineSessionDetail(sid);
  }

  await runner();
  return getOfflineSessionDetail(sid);
}

export async function sendOfflineTurn(sessionId, userInput, { async: runAsync = false } = {}) {
  const text = String(userInput || '').trim();
  if (!text) throw new Error('请输入行动或对话');

  const session = db.prepare('SELECT * FROM offline_sessions WHERE id = ?').get(sessionId);
  assertSceneOpen(session);

  const charIds = JSON.parse(session.character_ids || '[]');
  const chars = charIds.map(id => getCharacter(id)).filter(Boolean);

  const prevTurns = db
    .prepare('SELECT * FROM offline_turns WHERE session_id = ? ORDER BY turn_index ASC, created_at ASC')
    .all(sessionId);
  const nextIdx = prevTurns.length ? prevTurns[prevTurns.length - 1].turn_index + 1 : 0;
  const wcBefore = resolveSessionSceneBaseClock(session, prevTurns);
  const userTurnId = uuidv4();

  db.prepare(
    `INSERT INTO offline_turns (id, session_id, turn_index, role, content, scene_time_label, world_ms, actions_json, created_at)
     VALUES (?, ?, ?, 'user', ?, ?, ?, '[]', ?)`
  ).run(userTurnId, sessionId, nextIdx, text, wcBefore.short_label, wcBefore.world_ms, Date.now());

  const runTurn = async () => {
    generatingSessions.add(sessionId);
    sessionLastErrors.delete(sessionId);
    sessionStreamState.set(sessionId, { text: '', status: '特图正在规划本幕剧情与角色反应…', continueCount: 0 });
    const stop = beginStoppable(sessionId);
    let liveText = '';
    try {
      if (hasPendingSessionLineReplies(sessionId)) {
        sessionStreamState.set(sessionId, { text: '', status: '正在接收手机那头的 LINE 自然回信…', continueCount: 0 });
        await stop.unlessStopped(awaitPendingSessionLineReplies(sessionId, 28000));
        sessionStreamState.set(sessionId, { text: '', status: '特图正在规划本幕剧情与角色反应…', continueCount: 0 });
      }
      const curSession = db.prepare('SELECT * FROM offline_sessions WHERE id = ?').get(sessionId) || session;
      const turnCast = buildTurnCast(curSession, text);
      const { messages, temperature, reasoningEffort } = compileOfflineMessages(curSession, turnCast.chars, prevTurns, text, turnCast);

      const { text: raw } = await callLlmStreamWithAutoContinue(messages, {
        model: getProProfileModel(),
        temperature,
        reasoningEffort: reasoningEffort || 'low',
        idleTimeoutMs: 90000,
        maxTotalMs: 300000,
        maxContinues: 10,
        requireClosingTag: '</action>',
        completeCheck: raw => /<\/scene_ill>/i.test(raw),
        signal: stop.signal,
        onUpdate: ({ raw: liveRaw, continueCount, status }) => {
          liveText = liveRaw || liveText;
          const preview = extractLivePlotPreview(liveRaw);
          sessionStreamState.set(sessionId, {
            text: preview,
            status: preview
              ? status
              : continueCount > 0
                ? status
                : '特图正在构思本幕动作、抢话与心声…',
            continueCount,
          });
        },
      });
      stop.lock();
      const parsed = parseOfflineResponse(raw);
      const freshSession = db.prepare('SELECT * FROM offline_sessions WHERE id = ?').get(sessionId);
      if (!freshSession) return;
      const freshChars = turnCast.chars.map(c => getCharacter(c.id)).filter(Boolean);
      const narratorTurnId = uuidv4();
      const applied = applyTurnMeta(freshSession, freshChars, parsed.meta, parsed.sceneTimeRaw, {
        userInputText: text,
        narratorTurnId,
        plot: parsed.plot,
        baseWorldMs: wcBefore.world_ms,
      });
      if (!applied.sceneTags) {
        const prevWithTags = [...prevTurns].reverse().find(t => t.role === 'narrator' && t.image_scene_tags);
        const synth = await synthesizeMissingSceneIll(
          parsed.plot,
          freshChars,
          applied.location,
          prevWithTags?.image_scene_tags || ''
        );
        applied.sceneTags = synth.sceneTags;
        applied.castJson = JSON.stringify({ cast: synth.cast, outfit_mode: synth.outfitMode });
        applied.nsfw = synth.nsfw;
      }

      db.prepare(
        `INSERT INTO offline_turns (id, session_id, turn_index, role, content, scene_time_label, world_ms, actions_json, image_url, image_scene_tags, image_cast_json, image_nsfw, created_at)
         VALUES (?, ?, ?, 'narrator', ?, ?, ?, ?, '', ?, ?, ?, ?)`
      ).run(
        narratorTurnId,
        sessionId,
        nextIdx + 1,
        parsed.plot,
        applied.worldClock.short_label,
        applied.worldClock.world_ms,
        JSON.stringify(parsed.actions),
        applied.sceneTags,
        applied.castJson,
        applied.nsfw ? 1 : 0,
        Date.now()
      );
      scheduleOfflineCompression(sessionId);
    } catch (err) {
      if (stop.signal.aborted) {
        if (!stop.superseded) {
          // Stopping only stops: the action stays sent and whatever prose had already arrived stays too.
          const keptPartial = saveStoppedNarration(sessionId, nextIdx + 1, liveText);
          stop.outcome = { stopped: true, kept_partial: keptPartial };
        }
      } else {
        sessionLastErrors.set(sessionId, String(err?.message || err));
        console.error(`[offline:act:${sessionId}] failed:`, err?.message || err);
        if (!runAsync) throw err;
      }
    } finally {
      stop.end();
      if (!stop.superseded) {
        generatingSessions.delete(sessionId);
        sessionStreamState.delete(sessionId);
      }
    }
  };

  if (runAsync) {
    generatingSessions.add(sessionId);
    void runTurn();
    return getOfflineSessionDetail(sessionId);
  }

  await runTurn();
  return getOfflineSessionDetail(sessionId);
}

function assertSceneIdle(id) {
  if (generatingSessions.has(id)) throw new OfflineSceneConflict('本场剧情生成中，请先等待或停止生成');
  if (settlingSessions.has(id)) throw new OfflineSceneConflict('本场正在结算中，请稍后再试');
}

function assertSceneOpen(session) {
  if (!session) throw new Error('线下场景不存在');
  assertSceneIdle(session.id);
  if (session.status === 'settled') throw new OfflineSceneConflict('本场已结束结算，无法继续改动；如需重来请在存档管理回档');
  if (session.settle_clock_json) throw new OfflineSceneConflict('本场结算时间已定，请点「结束」把结算做完');
}

// Reads the settlement clock fields from a partially streamed reply; null until all of them are complete.
export function extractEarlySettleClock(partialRaw) {
  const text = String(partialRaw || '').replace(/<(think|thinking|thought)>[\s\S]*?<\/\1>/gi, '');
  if (/<(think|thinking|thought)>/i.test(text)) return null;
  const iso = text.match(/"settle_iso"\s*:\s*"(\d{4}-\d{1,2}-\d{1,2}[T\s]+\d{1,2}:\d{2}[^"]*)"/);
  const overnight = text.match(/"overnight_sleep"\s*:\s*(true|false)/);
  if (!iso || !overnight) return null;
  const weather = text.match(/"weather"\s*:\s*"((?:[^"\\]|\\.)*)"/);
  // Weather is optional: stop waiting for it once the body of the settlement has started.
  if (!weather && !/"(?:scene_summary|characters)"\s*:/.test(text.slice(iso.index))) return null;
  return { settleIso: iso[1], overnightSleep: overnight[1] === 'true', weather: weather?.[1] || '' };
}

// onClockReady fires as soon as the settlement time is applied, while memories are still being generated.
export async function settleOfflineSession(sessionId, options = {}) {
  assertSceneIdle(sessionId);
  settlingSessions.add(sessionId);
  const releaseCompression = holdOfflineCompression(sessionId);
  try {
    return await runOfflineSettlement(sessionId, options);
  } finally {
    releaseCompression();
    settlingSessions.delete(sessionId);
  }
}

// An @ lookup loads a profile into a solo outing without necessarily giving
// anyone a memory. Never infer this from the settlement model's reply alone.
function canSettleSoloLookup(session, turns, roster) {
  if (hasPendingSessionLineReplies(session.id) || turns.at(-1)?.role !== 'narrator') return false;
  for (const { entry } of roster) {
    const patch = entry.state_patch;
    const promise = patch?.new_promise;
    if (entry.met_user_in_person !== false || entry.shared_platforms?.length || patch?.fulfilled_promises?.length ||
        patch?.relationship_update || (typeof promise === 'string' ? promise : promise?.content) ||
        Object.values(entry.intimate_delta || {}).some(value => Number(value) > 0)) return false;
  }
  const userInputs = [];
  for (const turn of turns) {
    if (turn.role === 'user') userInputs.push(turn.content);
    else {
      try {
        if (JSON.parse(turn.image_cast_json)?.solo !== true) return false;
      } catch { return false; }
    }
  }
  const characters = roster.map(group => group.character);
  if (resolveOfflineMentions(userInputs.join('\n'), characters).length !== characters.length) return false;

  // The phone may have been used outside the narrator (including on another
  // device). Historical conversations before this outing are not evidence.
  const contact = db.prepare(`
    SELECT 1 FROM line_messages WHERE character_id = ? AND created_at >= ?
    UNION ALL SELECT 1 FROM character_memories WHERE character_id = ? AND created_at >= ? LIMIT 1
  `);
  return !characters.some(c => contact.get(c.id, session.created_at, c.id, session.created_at));
}

async function runOfflineSettlement(sessionId, { timeMode = 'auto', onClockReady = null } = {}) {
  const normalizedTimeMode = ['auto', 'next_morning', 'keep'].includes(String(timeMode || '').toLowerCase())
    ? String(timeMode).toLowerCase()
    : 'auto';
  const session = db.prepare('SELECT * FROM offline_sessions WHERE id = ?').get(sessionId);
  if (!session) throw new Error('线下场景不存在');
  // A lost response (or a second device) can replay "End" long after the first job finished.
  if (session.status === 'settled') {
    return {
      ok: true,
      already_settled: true,
      session_id: sessionId,
      summary: session.scene_summary || '本场已结束',
      settled: [],
      time_jumped_minutes: 0,
      world_clock: getWorldClock(),
    };
  }
  const charIds = JSON.parse(session.character_ids || '[]');
  const chars = charIds.map(id => getCharacter(id)).filter(Boolean);
  const turns = db
    .prepare('SELECT * FROM offline_turns WHERE session_id = ? ORDER BY turn_index ASC, created_at ASC')
    .all(sessionId);

  if (!turns.length) {
    db.prepare("UPDATE offline_sessions SET status = 'settled', settle_clock_json = '', updated_at = ? WHERE id = ?").run(Date.now(), sessionId);
    return { ok: true, settled: [], summary: '空场景已结束', world_clock: getWorldClock() };
  }

  const settlement = beginSceneSettlement(session, chars, onClockReady);
  const { base: baseWc, current: pending } = settlement;
  if (!chars.length) {
    const soloTranscript = turns
      .map(t => `[${t.scene_time_label || ''}] ${t.role === 'user' ? '用户行动' : '线下剧情'}：\n${t.content}`)
      .join('\n\n')
      .slice(-80000);
    let soloSummary = `${session.title} 已完成独自外出漫步。`;
    settlement.publish(computeNextNaturalSoloWorldMs({
      baseMs: baseWc.world_ms,
      endingText: soloTranscript.slice(-600),
      timeMode: normalizedTimeMode,
    }));
    try {
      const rawSolo = await callLlm(
        [
          { role: 'system', content: '请用一句话（35~85字）精准概括这段东京独自外出经历，只输出纯文本，不要 JSON 或引号。' },
          { role: 'user', content: soloTranscript },
        ],
        { temperature: 0.2, reasoningEffort: 'low', idleTimeoutMs: 40000, maxTotalMs: 90000 }
      );
      if (String(rawSolo || '').trim()) soloSummary = String(rawSolo).trim().slice(0, 140);
    } catch {}
    return settlement.finish(soloSummary, []);
  }

  const otherPending = collectOtherPendingTonightNotes(
    chars.map(c => c.id),
    baseWc.world_ms
  );
  const formattedTurns = turns.map((t, idx) => ({
    idx,
    role: t.role,
    text: `[${t.scene_time_label || ''}] ${t.role === 'user' ? '用户行动' : '线下剧情'}：\n${t.content}`,
  }));
  const fullTranscript = formattedTurns.map(x => x.text).join('\n\n');
  let transcript = fullTranscript;
  if (fullTranscript.length > 200000) {
    // Keep 100% of ALL user turns intact + full head & tail, only condensing long middle narrator paragraphs!
    transcript = formattedTurns
      .map((item, i) => {
        if (item.role === 'user' || i < 6 || i >= formattedTurns.length - 12) return item.text;
        if (item.text.length > 1800) {
          return `${item.text.slice(0, 900)}\n……（中段描写已压缩）……\n${item.text.slice(-700)}`;
        }
        return item.text;
      })
      .join('\n\n');
    if (transcript.length > 260000) {
      transcript = `${transcript.slice(0, 60000)}\n\n……（超长中段已略去）……\n\n${transcript.slice(-200000)}`;
    }
  }

  const charRoster = chars.map(c => {
    const st = getCharacterState(c);
    const live = liveStateAt(st, baseWc.world_ms, LIVE_STATE_HOURS.scene);
    return {
      character_id: c.id,
      name: c.name,
      home_ward: c.tokyo_ward || '',
      occupation: c.occupation || '',
      daily_schedule: c.daily_schedule || '',
      current_location: live.current_location || '',
      current_activity: live.current_activity || '',
      current_mood: c.mood,
      current_user_impression: st.user_impression || '',
      active_promises: st.active_promises || [],
      mental_imprints: st.mental_imprints || [],
      current_intimate_stats: getIntimateStats(c),
      recorded_this_scene: compressedSceneMemories(sessionId, c.id),
    };
  });

  const timeModeDirective = pending
    ? `【结算时间已确定】世界时间已经推进完毕：settle_iso 原样填 ${pending.clock.iso_local}，overnight_sleep 填 ${pending.crossedSleep}。`
    : normalizedTimeMode === 'next_morning'
      ? '【用户已指定：入睡过夜】请将本场结尾视为顺势睡下过夜，overnight_sleep 填 true。注意若两人同床留宿，次日刚睁眼醒来时两人还在一起并不算独处——请把整晚睡眠连同次日晨起洗漱、温存道别直到双方真正分开（对方出门上班/上学/回家，或用户离开对方住处）一并跨过，将 settle_iso 定在次日真正恢复一个人清醒独处的自然时刻！'
      : normalizedTimeMode === 'keep'
        ? `【用户已指定：保持当前时钟不变】settle_iso 原样填 ${baseWc.iso_local}，overnight_sleep 填 false。`
        : [
            '【结算时间推演：智能独处（由你结合完整情境自主推算）】',
            `当前最后一幕停在 ${baseWc.full_label}（ISO: ${baseWc.iso_local}）。用户点击结算后本场面对面互动即告完结、无法再回场内继续，时间应当推进到「本次相处彻底走完、双方真正分开、只剩用户一个人清醒独处可以自由看手机」的下一个自然时间点：`,
            '- 请完全顺着整场剧情的真实脉络自己把后续想明白，不要套死板的固定分钟数：若最后一幕停在半途（如还在床上缠绵、还在喝酒用餐或泡澡），先把未完的事尽兴做完，再顺延温存平复、洗漱收拾等真实过程；',
            '- 至于接下来是当晚道别分开（若分开时尚早、夜晚还有余暇就停在当晚分开后；若送别后已是深夜凌晨且无其他当晚约定，用户独自洗漱睡一觉到次日醒来也很合常理），还是两人顺势留宿同眠过夜——全由你结合双方关系、场地、作息与情境自然判断，如实设置 overnight_sleep（跨睡眠填 true，未跨填 false）；',
            '- 尤其注意「刚睡醒 ≠ 独处」：如果两人是一起留宿过夜的，第二天早上刚醒来时两个人还在同一个房间/同一张床上，那还不叫独处！要一直推算到晨起洗漱、早安温存或简单早饭之后，对方真正出门去上班/上学/回家（或用户离开对方住处）、真正只剩用户一个人独处的那一刻，才是 settle_iso！',
            otherPending.notes.length ? `参考信息（其他角色近期动态/约定）：${otherPending.notes.join('；')}` : '',
          ]
            .filter(Boolean)
            .join('\n   ');

  const sys = `你是东京都市模拟世界的「线下场次结算引擎」。
请通读下面完整的一场线下世界互动记录，做一次精准、不重复计数的场次结算：
1. 生成一句面向总览的「场次摘要」（40~110字）；
2. ${timeModeDirective}
3. characters 中必须逐一列出名单里的每位角色，保留原始 character_id，不得遗漏、重复或新增。为每位登场角色提炼：
   - met_user_in_person 只在本场确实与用户当面见过时填 true。仅调阅档案、提及、远程联系或平行镜头填 false；远程收到的消息和约定只记本人实际知情的内容，未参与且不知情时 memories 填 []。
   - 若她带有非空的 recorded_this_scene（本场进行中已分段压缩写入的记忆），memories 只补充其中尚未覆盖的后续部分，不要重复；场次摘要、状态和各项增量仍按整场计算；
   - 按事件节点拆分为多条短小清晰的【第一人称线下记忆】（每条 35~90 字，不要把整场揉成一大段长文；同一角色可按时间顺序写多条，只挂该角色亲历或知情的部分，本场完全未出场者填 []）；每条 memories[].summary 必须站在该角色自己的视角用「我…」书写（提及在场其他角色直呼其名），${getUserMemoryPromptRule()}，严禁用「某某…」「她…」等第三人称写自己！完整保留具体动作与亲密进展、催眠/心理暗示/认知改写、称呼与主从阶序变化、是否留宿同眠至天亮、约定与新暴露的秘密，确保回到 LINE / X / OnlyFans 后 100% 无缝衔接；
   - 更新她在【settle_iso 这一结算独处时间点】的「实时认知状态」（此时的地点、正在做的事、穿着、近期经历、此刻内心想法、对男主的主观印象、新待兑现约定；若某位已载入角色本场全程未出场也未知情，state_patch 按 settle_iso 时段保持或自然顺延她原本的日常所在与状态即可，recent_experience / user_impression / relationship_update 保持原状不凭空改写）；
   - 【深层认知与催眠刻印铁律】如果整场互动中用户对该角色使用了催眠 app、精神暗示、常识改写或确立了不可逆的主从/绝对服从/身份等级规则，必须明确、具体地写入 state_patch.mental_imprints（例如写清她被改写后的自我定位、对用户的绝对服从方式、是否仍受原职业/平台规矩约束、与其他角色的位阶关系），同时把对应的真实定位写入 state_patch.relationship_update，绝不能把催眠改写轻描淡写成普通情趣 Play！
   - 【独处时间点的角色落位原则】在 settle_iso 时刻用户已进入自己的独处时段：若本场在酒店/餐厅/街头，角色此时必须已退房或告别离开（回到常驻街区住所、工作室、学校、公司或通勤途中，穿好合乎该时段的日常服饰，绝不能还停在刚才的酒店房间或被窝里）；若在角色自己家中或同居公寓过夜，到次日早上独处时刻她也应处于起床洗漱后忙日常工作/出门采买或在你离开后居家整理的自然清醒状态。
   - 【预约/约定核销与更新】对照每位角色的 active_promises：凡是本场已经赴约兑现、当面完成、取消或已被新约定覆盖的旧约定（含对应 Velvet 预约），请写入 fulfilled_promises 以便核销；只有尚未发生、等待未来某次见面或行动去履行的具体邀约/行程才写入 new_promise（world_time 填约定的目标时间如「10月26日 周一 15:00」，未定具体时间留空，不要填本场发生或散场时的时间；常态化的相处规则或分房习惯记入 memories / mental_imprints 即可）。
   - 【精准私密履历增量 intimate_delta】：严格按整场剧情里【真正实质发生并完成的次数】统计（纯亲吻拥抱抚摸不算！只算真正发生的：阴道做爱 sex、口交 oral、乳交 paizuri、肛交 anal；同一回合写了 5 轮只算 1 次，明确第二回合才算 2 次；没发生则全填 0）。
只输出严格合法 JSON（不要 markdown 代码块）。字段必须按下面模板的顺序输出：最先输出 overnight_sleep、settle_iso、weather 这三项（系统读到后立即推进世界时间），然后才是其余内容：
{
  "overnight_sleep": false,
  "settle_iso": "YYYY-MM-DD HH:mm（下一个用户自然的清醒独处时间点）",
  "weather": "若跨夜到了次日清晨/上午可填自然的新时段4字天气，同日短时顺延填空字符串",
  "scene_summary": "本场线下互动总览摘要",
  "characters": [
    {
      "character_id": "原样返回",
      "met_user_in_person": false,
      "mood": "2~4字此刻心情",
      "memories": [{"summary": "35~90字第一人称（我…）单节点角色记忆（可按实际事件输出多条）", "occurred_iso": "YYYY-MM-DD HH:mm（该事件在上方互动记录里实际发生的那一幕时间，按时间先后顺序排列，切勿填散场后的时间）", "kind": "offline", "importance": 4}],
      "state_patch": {
        "current_location": "在 settle_iso 时刻角色所在的具体东京地点（酒店/外出场地必须已离开）",
        "current_activity": "在 settle_iso 时刻正在做什么",
        "current_outfit": "在 settle_iso 时刻穿好衣服后的日常/晨间穿着",
        "recent_experience": "一句话概括刚在线下经历的事",
        "inner_thought": "此刻脑海里自然闪过的一句 OS 心里话（用贴身脑内闪念视角，默认省略主语「我/我觉得」，不要照搬 memories 的「我…」汇报句式）",
        "mental_imprints": ["仅当本场明确植入催眠暗示/认知改写/永久服从规则时填写具体生效条款，没有填[]"],
        "user_impression": "结合 current_user_impression 与本场相处，平实更新此刻对${getUserMemoryLabel()}的主观印象与评价（30~95字，具体事件已记入 memories，不带昨晚/今晚等时间词；如实保留她基于自身处境的距离感、现实顾虑、纠结或分寸，不把单次善意或刚起步的交集直接拔高成深层依赖与眷恋）",
        "new_promise": {"content": "本场新立下的待兑现邀约或计划（常态规矩不填，没有留空）", "world_time": "约定的目标时间（换算为具体日期时段如 10月26日 周一 15:00；未定具体时间留空，勿填当下散场时间）"},
        "fulfilled_promises": ["本场已经兑现完毕、取消或被新约定取代的旧约定（填原句或核心短语，如 Velvet 预约），没有填[]"],
        "relationship_update": "仅当本场互动确实改变了双方客观关系定位（如初识互留联系方式、达成某种私下约定、正式确立交往、被植入深层认知改写、或分手断联等）时，用平实克制的一句话写清当前真实关系与尚存的顾虑分寸（如：互留私人联系方式的咖啡店员与熟客，共享秘密但仍顾忌多方处境而保持分寸）；日常普通相处或仅有浅层好感波动时留空字符串，不把单场互动直接拔高成热恋依恋或长期心结尽消"
      },
      "shared_platforms": ["若本场角色明确给出了某平台联系方式则填 line/x/x_alt/onlyfans/phub/dating/pure/velvet，没有填[]"],
      "intimate_delta": {"partner": "你", "sex": 0, "oral": 0, "paizuri": 0, "anal": 0}
    }
  ]
}`;

  const endingTail = formattedTurns
    .slice(-3)
    .map(t => t.text)
    .join('\n')
    .slice(-900);
  const applySettleClock = ({ settleIso = '', overnightSleep = false, weather = '' } = {}) => {
    if (settlement.current) return;
    const next = computeNextNaturalSoloWorldMs({
      baseMs: baseWc.world_ms,
      settleIso,
      overnightSleep,
      endingText: endingTail,
      timeMode: normalizedTimeMode,
      hasTonightFollowup: otherPending.hasTonightFollowup,
    });
    settlement.publish(next, weather);
  };
  if (normalizedTimeMode === 'keep') applySettleClock();

  try {
    const response = await callLlm(
      [
        { role: 'system', content: sys },
        {
          role: 'user',
          content: `场景：${session.title}（${session.location}）｜最后一幕时间：${baseWc.full_label}（ISO: ${baseWc.iso_local}）\n登场角色：${JSON.stringify(charRoster)}\n\n完整线下互动记录：\n${transcript}`,
        },
      ],
      {
        temperature: 0.2,
        reasoningEffort: 'low',
        idleTimeoutMs: 150000,
        maxTotalMs: 240000,
        returnMeta: true,
        onChunk: (_piece, soFar) => {
          if (settlement.current) return;
          const early = extractEarlySettleClock(soFar);
          if (early) applySettleClock(early);
        },
      }
    );
    if (response.interrupted) throw new Error(response.errorMessage || `结算回复中断（${response.finishReason}）`);
    const parsed = extractJsonFromLlm(response.text);
    const firstTurnMs = Number(turns[0].world_ms) || Number(session.started_world_ms) || baseWc.world_ms;
    const lastTurnMs = Number(turns.at(-1).world_ms) || Number(session.last_world_ms) || baseWc.world_ms;
    const roster = sceneMemoryGroups(parsed?.characters, chars, firstTurnMs, lastTurnMs);
    const groups = roster.filter(g => g.memories.length || compressedSceneMemories(sessionId, g.character.id).length);
    if (!groups.length && !canSettleSoloLookup(session, turns, roster)) throw new Error('没有可保存的角色记忆');
    applySettleClock({
      settleIso: parsed.settle_iso,
      overnightSleep: parsed.overnight_sleep === true,
      weather: parsed.weather,
    });
    const summary = String(parsed.scene_summary || '').trim() || `${session.title} 已完成线下互动`;
    return settlement.finish(summary, groups, lastTurnMs);
  } catch (err) {
    if (!settlement.current || err instanceof OfflineSceneConflict) throw err;
    throw new Error(`结算时间已定，但回忆没整理完，请回到场景再点一次「结束」（${err?.message || err}）`, { cause: err });
  }
}

export function updateOfflineTurn(turnId, { content, sceneTimeLabel } = {}) {
  const turn = db.prepare('SELECT * FROM offline_turns WHERE id = ?').get(turnId);
  if (!turn) throw new Error('未找到该段剧情');
  assertSceneOpen(db.prepare('SELECT * FROM offline_sessions WHERE id = ?').get(turn.session_id));
  const nextContent = content !== undefined ? String(content || '').trim() : turn.content;
  if (!nextContent) throw new Error('内容不能为空');
  const nextLabel = sceneTimeLabel !== undefined ? String(sceneTimeLabel || '').trim().slice(0, 60) : turn.scene_time_label;
  if (nextContent !== turn.content) {
    // Edited text can introduce an interaction that was absent at generation.
    db.prepare(`UPDATE offline_turns SET image_cast_json = json_remove(image_cast_json, '$.solo')
      WHERE session_id = ? AND role = 'narrator' AND turn_index >= ?
        AND json_valid(image_cast_json) AND json_extract(image_cast_json, '$.solo') = 1`).run(turn.session_id, turn.turn_index);
  }
  db.prepare('UPDATE offline_turns SET content = ?, scene_time_label = ? WHERE id = ?').run(nextContent, nextLabel, turnId);
  db.prepare('UPDATE offline_sessions SET updated_at = ? WHERE id = ?').run(Date.now(), turn.session_id);
  reconcileOfflineCompression(turn.session_id);
  return getOfflineSessionDetail(turn.session_id);
}

export function deleteOfflineTurn(turnId, { cascade = false } = {}) {
  const turn = db.prepare('SELECT * FROM offline_turns WHERE id = ?').get(turnId);
  if (!turn) throw new Error('未找到该段剧情');
  const session = db.prepare('SELECT * FROM offline_sessions WHERE id = ?').get(turn.session_id);
  assertSceneOpen(session);
  const doomedIds = cascade
    ? db
        .prepare('SELECT id FROM offline_turns WHERE session_id = ? AND turn_index >= ?')
        .all(turn.session_id, turn.turn_index)
        .map(r => r.id)
    : [turnId];
  rollbackTurnDispatchedLineMessages(doomedIds);
  if (cascade) {
    db.prepare('DELETE FROM offline_turns WHERE session_id = ? AND turn_index >= ?').run(turn.session_id, turn.turn_index);
  } else {
    db.prepare('DELETE FROM offline_turns WHERE id = ?').run(turnId);
  }
  // Re-index remaining turns cleanly (0, 1, 2, ...)
  const remaining = db
    .prepare('SELECT id, world_ms FROM offline_turns WHERE session_id = ? ORDER BY turn_index ASC, created_at ASC')
    .all(turn.session_id);
  for (let i = 0; i < remaining.length; i++) {
    db.prepare('UPDATE offline_turns SET turn_index = ? WHERE id = ?').run(i, remaining[i].id);
  }
  reconcileOfflineCompression(turn.session_id);
  const latestMs = Number(remaining.at(-1)?.world_ms) || Number(session.started_world_ms) || 0;
  db.prepare('UPDATE offline_sessions SET last_world_ms = ?, updated_at = ? WHERE id = ?').run(
    latestMs || session.last_world_ms,
    Date.now(),
    session.id
  );
  if (cascade && latestMs > 0) updateWorldClock({ set_world_ms: latestMs });
  return getOfflineSessionDetail(turn.session_id);
}

export async function regenerateOfflineTurn(turnId, { content = null, async: runAsync = true } = {}) {
  const turn = db.prepare('SELECT * FROM offline_turns WHERE id = ?').get(turnId);
  if (!turn) throw new Error('未找到该段剧情');
  const session = db.prepare('SELECT * FROM offline_sessions WHERE id = ?').get(turn.session_id);
  assertSceneOpen(session);
  const sessionId = session.id;
  const charIds = JSON.parse(session.character_ids || '[]');
  const chars = charIds.map(id => getCharacter(id)).filter(Boolean);

  let anchorUserText = '';
  let explicitUserInput = '';
  let prevTurns = [];
  let narratorNextIdx = 0;

  if (turn.role === 'user') {
    const edited = content !== null && content !== undefined ? String(content).trim() : turn.content;
    if (!edited) throw new Error('内容不能为空');
    const doomedIds = db
      .prepare('SELECT id FROM offline_turns WHERE session_id = ? AND turn_index > ?')
      .all(sessionId, turn.turn_index)
      .map(r => r.id);
    rollbackTurnDispatchedLineMessages(doomedIds);
    db.prepare('UPDATE offline_turns SET content = ? WHERE id = ?').run(edited, turn.id);
    db.prepare('DELETE FROM offline_turns WHERE session_id = ? AND turn_index > ?').run(sessionId, turn.turn_index);
    if (Number(turn.world_ms) > 0) {
      updateWorldClock({ set_world_ms: Number(turn.world_ms) });
    }
    prevTurns = db
      .prepare('SELECT * FROM offline_turns WHERE session_id = ? AND turn_index < ? ORDER BY turn_index ASC')
      .all(sessionId, turn.turn_index);
    anchorUserText = edited;
    explicitUserInput = edited;
    narratorNextIdx = turn.turn_index + 1;
  } else {
    // Narrator turn: find preceding user turn if any
    const before = db
      .prepare('SELECT * FROM offline_turns WHERE session_id = ? AND turn_index < ? ORDER BY turn_index DESC LIMIT 1')
      .get(sessionId, turn.turn_index);
    const doomedIds = db
      .prepare('SELECT id FROM offline_turns WHERE session_id = ? AND turn_index >= ?')
      .all(sessionId, turn.turn_index)
      .map(r => r.id);
    rollbackTurnDispatchedLineMessages(doomedIds);
    db.prepare('DELETE FROM offline_turns WHERE session_id = ? AND turn_index >= ?').run(sessionId, turn.turn_index);
    if (before && before.role === 'user') {
      if (Number(before.world_ms) > 0) {
        updateWorldClock({ set_world_ms: Number(before.world_ms) });
      }
      prevTurns = db
        .prepare('SELECT * FROM offline_turns WHERE session_id = ? AND turn_index < ? ORDER BY turn_index ASC')
        .all(sessionId, before.turn_index);
      anchorUserText = before.content;
      explicitUserInput = before.content;
      narratorNextIdx = before.turn_index + 1;
    } else {
      const startMs = Number(session.started_world_ms) || getWorldClock().world_ms;
      if (startMs > 0) updateWorldClock({ set_world_ms: startMs });
      const activeWc = getWorldClock();
      prevTurns = [];
      anchorUserText =
        chars.length === 1
          ? `（现在是 ${activeWc.full_label}，天气${activeWc.weather}。我此刻在「${session.location}」；请结合我与 ${chars[0].name} 的约定、近期私信与她当前的实际所在位置自然展开开场第一幕——若我们已有碰面约定或同在一处则顺势相见，若尚在赴约途中或分处两地也按真实空间位置自然铺陈。）`
          : chars.length > 1
            ? `（现在是 ${activeWc.full_label}，天气${activeWc.weather}。我此刻在「${session.location}」（本场已载入档案角色：${chars.map(c => c.name).join('、')}）。请结合各自的待兑现约定、近期私信与每位角色当前的实际所在位置自然展开开场第一幕——只有确实约在同一处或此刻同地相见的角色才在现场登场，其余尚未碰面的角色请保留在她们各自原本的位置，切勿把所有人强行凑到同一地点。）`
            : `（现在是 ${activeWc.full_label}，天气${activeWc.weather}。我独自一人来到了东京「${session.location}」。请以东京真实都市氛围、光影与烟火气自然展开独自外出的开场第一幕。）`;
      explicitUserInput = '';
      narratorNextIdx = before ? before.turn_index + 1 : 0;
    }
  }

  reconcileOfflineCompression(sessionId);

  const runRegen = async () => {
    generatingSessions.add(sessionId);
    sessionLastErrors.delete(sessionId);
    sessionStreamState.set(sessionId, { text: '', status: '特图正在重新构思本幕剧情…', continueCount: 0 });
    const stop = beginStoppable(sessionId);
    let liveText = '';
    try {
      if (hasPendingSessionLineReplies(sessionId)) {
        sessionStreamState.set(sessionId, { text: '', status: '正在接收手机那头的 LINE 自然回信…', continueCount: 0 });
        await stop.unlessStopped(awaitPendingSessionLineReplies(sessionId, 28000));
        sessionStreamState.set(sessionId, { text: '', status: '特图正在重新构思本幕剧情…', continueCount: 0 });
      }
      const curSession = db.prepare('SELECT * FROM offline_sessions WHERE id = ?').get(sessionId) || session;
      const turnCast = buildTurnCast(curSession, anchorUserText);
      const { messages, temperature, reasoningEffort } = compileOfflineMessages(curSession, turnCast.chars, prevTurns, anchorUserText, turnCast);

      const { text: raw } = await callLlmStreamWithAutoContinue(messages, {
        model: getProProfileModel(),
        temperature,
        reasoningEffort: reasoningEffort || 'low',
        idleTimeoutMs: 90000,
        maxTotalMs: 300000,
        maxContinues: 10,
        requireClosingTag: '</action>',
        completeCheck: raw => /<\/scene_ill>/i.test(raw),
        signal: stop.signal,
        onUpdate: ({ raw: liveRaw, continueCount, status }) => {
          liveText = liveRaw || liveText;
          const preview = extractLivePlotPreview(liveRaw);
          sessionStreamState.set(sessionId, {
            text: preview,
            status: preview ? status : continueCount > 0 ? status : '特图正在重新构思本幕动作、抢话与心声…',
            continueCount,
          });
        },
      });
      stop.lock();
      const parsed = parseOfflineResponse(raw);
      const freshSession = db.prepare('SELECT * FROM offline_sessions WHERE id = ?').get(sessionId);
      if (!freshSession) return;
      const freshChars = turnCast.chars.map(c => getCharacter(c.id)).filter(Boolean);
      const regenBaseClock = resolveSessionSceneBaseClock(freshSession, prevTurns);
      const regenNarrId = uuidv4();
      const applied = applyTurnMeta(freshSession, freshChars, parsed.meta, parsed.sceneTimeRaw, {
        userInputText: explicitUserInput,
        narratorTurnId: regenNarrId,
        plot: parsed.plot,
        baseWorldMs: regenBaseClock.world_ms,
      });
      if (!applied.sceneTags) {
        const prevWithTags = [...prevTurns].reverse().find(t => t.role === 'narrator' && t.image_scene_tags);
        const synth = await synthesizeMissingSceneIll(parsed.plot, freshChars, applied.location, prevWithTags?.image_scene_tags || '');
        applied.sceneTags = synth.sceneTags;
        applied.castJson = JSON.stringify({ cast: synth.cast, outfit_mode: synth.outfitMode });
        applied.nsfw = synth.nsfw;
      }
      db.prepare(
        `INSERT INTO offline_turns (id, session_id, turn_index, role, content, scene_time_label, world_ms, actions_json, image_url, image_scene_tags, image_cast_json, image_nsfw, created_at)
         VALUES (?, ?, ?, 'narrator', ?, ?, ?, ?, '', ?, ?, ?, ?)`
      ).run(
        regenNarrId,
        sessionId,
        narratorNextIdx,
        parsed.plot,
        applied.worldClock.short_label,
        applied.worldClock.world_ms,
        JSON.stringify(parsed.actions),
        applied.sceneTags,
        applied.castJson,
        applied.nsfw ? 1 : 0,
        Date.now()
      );
      scheduleOfflineCompression(sessionId);
    } catch (err) {
      if (stop.signal.aborted) {
        if (!stop.superseded) {
          const keptPartial = saveStoppedNarration(sessionId, narratorNextIdx, liveText);
          stop.outcome = { stopped: true, kept_partial: keptPartial };
        }
      } else {
        sessionLastErrors.set(sessionId, String(err?.message || err));
        console.error(`[offline:regen:${sessionId}] failed:`, err?.message || err);
        if (!runAsync) throw err;
      }
    } finally {
      stop.end();
      if (!stop.superseded) {
        generatingSessions.delete(sessionId);
        sessionStreamState.delete(sessionId);
      }
    }
  };

  if (runAsync) {
    generatingSessions.add(sessionId);
    void runRegen();
    return getOfflineSessionDetail(sessionId);
  }
  await runRegen();
  return getOfflineSessionDetail(sessionId);
}

export function deleteOfflineSession(sessionId) {
  assertSceneIdle(sessionId);
  return removeOfflineSession(sessionId);
}

// Cancellation owns the in-flight generation and can discard its own unfinished scene.
function removeOfflineSession(sessionId) {
  discardOfflineCompression(sessionId);
  db.prepare('DELETE FROM offline_sessions WHERE id = ?').run(sessionId);
  return { ok: true, deleted: sessionId };
}
