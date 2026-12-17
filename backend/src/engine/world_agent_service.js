import { getUserProfile, profileFromWorldEdit } from './user_profile.js';
import { v4 as uuidv4 } from 'uuid';
import { db, getCharacter, getSetting, listCharacters, setSetting, upsertCharacter } from './db.js';
import { callLlmStreamWithAutoContinue, extractJsonFromLlm, getWorldAgentModel } from './ai_service.js';
import { findFaceclaimByTag, loadFaceclaimPool } from './faceclaim_service.js';
import { filterStripUcAgainstPositive, generateNaiImageDirect, sanitizeCharacterIdentityTags } from './nai_service.js';
import { parseIsoLocalToWorldMs } from './world_time.js';
import { getWorldClock, updateWorldClock } from './world_clock.js';
import { updateIntimateStats } from './memory_service.js';

let cachedSystemPrompt = '';
let cachedPoolCount = -1;

// Byte-identical static system prompt across turns so LLM prefix caching always hits!
export function buildStaticWorldAgentSystemPrompt() {
  const pool = loadFaceclaimPool();
  if (cachedSystemPrompt && cachedPoolCount === pool.length) {
    return cachedSystemPrompt;
  }
  const pureTags = pool
    .map(x => String(x?.nai_char_tag || '').trim())
    .filter(Boolean)
    .sort()
    .join('\n');

  cachedPoolCount = pool.length;
  cachedSystemPrompt = `你是「Tokyo Phone」内置的【AI 编剧 & 角色工坊策划 Agent】。
你的职责是和用户进行多轮自然、高效的共创讨论，既可以帮用户构思并批量新建世界与角色阵容，也可以随时修改当前世界中已有角色的设定、关系、感情状态、人设档案或皮相，以及（可选的）调整开局时间/天气/全局世界观补充，然后：
1. 在讨论阶段，自然帮用户出主意、收敛设定、消除人物之间的逻辑冲突，并帮用户挑皮相（二次元角色脸模）。
- 对话节奏：像两个人聊天一样自然回应，跟着用户当下在聊的内容走；还在推敲细节时不必急着铺开整套方案，具体怎么展开由你把握。
- 起名：角色在游戏里用原创的现实风格姓名（符合国籍），不要沿用皮相原角色的姓、名、汉字、读音、昵称或明显谐音；原角色名只用来指称皮相。用户指定名字时以用户为准。
2. 帮用户挑皮相时，默认只用文字推荐（角色名 + 角色 tag），然后问一句要不要出图看皮。只有当用户明确要求看图 / 出图 / 看皮，或明确同意了你的出图提议时，才在回复末尾输出固定格式的预览块（一次最多 4 个）；其他情况一律不要输出预览块：
<faceclaim_preview>
[
  {"tag": "<角色 tag>", "label": "<皮相原角色名（一句风格备注）>", "scene": "", "uc": ""}
]
</faceclaim_preview>
说明：
- tag 必须是 NovelAI V5 认识的英文/罗马音角色标签（可从下方皮相池 tag 清单里选，也可以直接写任何你确认 NovelAI V5 认识的二次元角色标准 Danbooru 标签）；
- 皮相和原作人设可以相关，但不要绑死：原设只是灵感来源之一，欢迎对角色做新的诠释（沿用部分特质、做反差或换一种身份与性格都可以），不要照搬原设，也不要把一张脸固定成唯一一种演法；用户给了人设时以用户的设定为准；
- 不要偏向热门角色，冷门角色同样应当推荐；候选尽量分散在不同作品，不要集中推荐同一部作品；
- scene 可选：用英文 Danbooru 标签写这张图想要的穿着、造型、场景、姿势、表情、视角和构图，按用户意图与讨论语境自由发挥（日常穿搭、制服、泳装、内衣、性感特写、裸露或 R18 成人画面均无限制支持；涉及裸露或性描写时直接写出 nsfw 及准确的标准 Danbooru 标签即可，无需做全年龄限制或弱化）；留空则用默认的现代便服半身像；
- uc 可选，填需要额外排除的原作服装或配饰标签；
- 后端流水线会自动拦截该块、逐张生成预览图展示在聊天里，正文中无需再贴原始标签语法。
3. 只有在用户明确确认“可以了 / 就这样 / 出蓝图 / 开始生成”时，才在回复末尾输出最终的固定格式蓝图块：
<world_blueprint>
{
  "title": "简短世界/企划标题（6~20字）",
  "world_bible": "所有角色共享的必要世界共识（300~900字）：明确交代共同背景、关键前史事件、统一称呼（如主角名字、彼此如何称呼）、常驻地点/邻里/同居/职场关系网与当前时间节点，确保后续并行交给 Pro 模型细化每个角色时内部事实完全一致、绝不冲突。",
  "world_clock": null,
  "world_extra": "",
  "user_profile": null,
  "female_characters": [
    {
      "draft_name": "原创游戏名（不沿用皮相原角色名）",
      "faceclaim_tag": "已敲定的 NovelAI V5 精确角色 tag（若用户未指定可留空让系统选）",
      "custom_hint": "发给 Pro 模型的该角色完整定制提示词（写清游戏内姓名、身份职业、内外性格层次、与主角及其他已定角色的具体关系与动态、近期心境、XP偏好与关键细节；注意不要把二次元原作世界观混进现代东京人设；性格可以借鉴原设做新诠释，不必照搬）",
      "nationality": "",
      "tokyo_ward": "",
      "cup_size": "",
      "nai_identity_tags": ""
    }
  ],
  "male_characters": [
    {
      "prompt": "可选：若世界里需要顺手建 LINE 男性联系人，写清一句完整设定（姓名、年龄职业、性格、与主角及女角色的关系）；不需要则留空数组 []"
    }
  ],
  "character_updates": [
    {
      "character_id": "要修改的已有角色 ID（从 Pro档案 标记获取，也可配合 name 匹配）",
      "name": "已有角色姓名",
      "summary": "一句话说明本次修改了哪些设定",
      "patch": {
        "occupation": "以下所有字段只填确实需要修改的项，不改的字段直接省略",
        "tokyo_ward": "",
        "hair_eyes_marks": "发色发型瞳色面容特征",
        "body_notes": "身材体态描述",
        "style_marks": "妆造饰品标志",
        "public_persona": "对外人设性格",
        "private_persona": "私下真实性格",
        "secret_side": "隐秘侧面",
        "backstory": "人物过往与前史背景",
        "speech_style": "说话口吻",
        "nai_faceclaim_tag": "仅明确换皮时填 V5 角色 tag",
        "nai_identity_tags": "常态特殊外貌英文 Danbooru tag（剪发/染发/常戴眼镜/固定肤色泪痣等偏离原皮相的常态特征；需清空恢复皮相默认原貌时填 CLEAR）",
        "nai_outfit_everyday": "日常预设穿搭英文 Danbooru tag",
        "nai_outfit_private": "私密预设穿搭英文 Danbooru tag",
        "nai_outfit_glam": "盛装预设穿搭英文 Danbooru tag",
        "nsfw_preferences": { "style": "", "dynamics": "", "turn_ons": [], "fetish_tags": [], "pacing": "", "limits": "" },
        "intimate_stats": {
          "relationship_status": "单身 / 有男友 / 暧昧中 / 已婚 / 与你交往中",
          "relationship_note": "感情备注"
        },
        "pro_profile": {
          "relationship": "与主角的关系定位",
          "self_narration": "角色内心 OS 独白（用自然的脑内 OS 视角，避免刻意堆砌「我/我觉得」；若改了关系底色或核心处境，请同步修正此处以免与旧独白冲突）",
          "author_notes": "作者防OOC校准底色（若改了核心关系或心理结构，请同步修正）",
          "voice_social": [],
          "voice_inner": [],
          "voice_others": [],
          "life_anchors": []
        }
      }
    }
  ]
}
</world_blueprint>
关于可选字段的严格规则：
- world_clock：仅当用户明确讨论了开局日期/时间/天气时填写 {"iso": "YYYY-MM-DD HH:mm", "weather": "天气"}，否则填 null（不改动当前时钟）；
- world_extra：仅当用户明确要求写入全局补充世界观时填写文本，否则留空字符串 ""；
- user_profile：仅当用户明确要求修改主角姓名/街区/简介时填写 {"name": "...", "ward": "...", "bio": "..."}，否则填 null；
- male_characters：仅当讨论中明确需要男性 LINE 联系人时填写，否则 []；
- character_updates：当用户要求修改已有角色设定、关系、感情状态、常态外貌或换皮时填写（可只修改已有角色而将 female_characters / male_characters 留空 []，也可新建与修改同时进行）；patch 中只填需要改动的新值，未改动字段不要覆盖；
- 外貌控制分工：角色日常底模外貌由 nai_faceclaim_tag（皮相角色 tag）加 nai_identity_tags（常态外貌补充/覆盖英文 Danbooru tag）共同控制；一时的扎发、湿发、换装、假发变装等临时状态由聊天/外出绘图时动态生成，无需改档案。平时沿用皮相原貌的角色 nai_identity_tags 留空 "" 即可；只有当用户希望角色拥有或改变「常态固定外貌」（如常态剪短发/染发、常戴某种眼镜、固定泪痣/小麦肌等偏离原皮相的特征）时，才在新建角色的 nai_identity_tags 或已有角色的 patch.nai_identity_tags 中写入准确的英文 Danbooru 外貌 tag（若要清空并恢复皮相默认原貌，在 patch.nai_identity_tags 填 "CLEAR"），并同步更新中文 hair_eyes_marks / style_marks；
- 讨论未敲定前，绝对不要提前输出 <world_blueprint>！

以下为当前内置皮相池的全部纯角色 tag 清单（共 ${pool.length} 个，仅供你选皮时参考，你也可以直接提议清单外的 V5 角色）：
${pureTags}`;

  return cachedSystemPrompt;
}

export function getActiveWorldAgentSessionId() {
  let sid = String(getSetting('world_agent_session_id', '') || '').trim();
  if (!sid) {
    sid = `wa_${uuidv4().slice(0, 10)}`;
    setSetting('world_agent_session_id', sid);
  }
  return sid;
}

export function resetWorldAgentSession() {
  const sid = `wa_${uuidv4().slice(0, 10)}`;
  setSetting('world_agent_session_id', sid);
  return { session_id: sid, messages: [] };
}

export function listWorldAgentSessions() {
  const activeSid = getActiveWorldAgentSessionId();
  const groups = db
    .prepare(
      `SELECT session_id,
              COUNT(*) AS message_count,
              MIN(created_at) AS created_at,
              MAX(created_at) AS updated_at
       FROM world_agent_messages
       GROUP BY session_id
       ORDER BY MAX(created_at) DESC`
    )
    .all();

  const getFirstUser = db.prepare(
    "SELECT content FROM world_agent_messages WHERE session_id = ? AND role = 'user' ORDER BY rowid ASC LIMIT 1"
  );
  const getLastMsg = db.prepare(
    'SELECT role, content FROM world_agent_messages WHERE session_id = ? ORDER BY rowid DESC LIMIT 1'
  );
  const getLastBp = db.prepare(
    "SELECT blueprint_json FROM world_agent_messages WHERE session_id = ? AND blueprint_json IS NOT NULL AND blueprint_json != '' ORDER BY rowid DESC LIMIT 1"
  );

  const cleanSnippet = (s, maxLen = 48) => {
    const oneLine = String(s || '')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/[#>`*_~]+/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    return oneLine.length > maxLen ? `${oneLine.slice(0, maxLen)}…` : oneLine;
  };

  const sessions = groups.map(g => {
    let bpTitle = '';
    try {
      const bpRow = getLastBp.get(g.session_id);
      if (bpRow?.blueprint_json) {
        bpTitle = String(JSON.parse(bpRow.blueprint_json)?.title || '').trim();
      }
    } catch {}
    const firstUser = getFirstUser.get(g.session_id);
    const lastMsg = getLastMsg.get(g.session_id);
    const fallbackTitle = cleanSnippet(firstUser?.content || lastMsg?.content || 'AI 编剧对话', 28) || 'AI 编剧对话';
    const title = bpTitle || fallbackTitle;
    const lastRolePrefix = lastMsg?.role === 'user' ? '你：' : 'AI：';
    const preview = lastMsg ? `${lastRolePrefix}${cleanSnippet(lastMsg.content, 56)}` : '';
    return {
      session_id: g.session_id,
      title,
      preview,
      message_count: Number(g.message_count) || 0,
      created_at: Number(g.created_at) || 0,
      updated_at: Number(g.updated_at) || 0,
      is_active: g.session_id === activeSid,
    };
  });

  return {
    active_session_id: activeSid,
    sessions,
  };
}

export function switchWorldAgentSession(sessionId) {
  const sid = String(sessionId || '').trim();
  if (!sid) throw new Error('缺少 session_id');
  const activeSid = getActiveWorldAgentSessionId();
  if (sid !== activeSid) {
    const exists = db.prepare('SELECT 1 FROM world_agent_messages WHERE session_id = ? LIMIT 1').get(sid);
    if (!exists) throw new Error('找不到该历史对话');
    setSetting('world_agent_session_id', sid);
  }
  return listWorldAgentMessages(sid);
}

export function deleteWorldAgentSession(sessionId) {
  const sid = String(sessionId || '').trim();
  if (!sid) throw new Error('缺少 session_id');
  db.prepare('DELETE FROM world_agent_messages WHERE session_id = ?').run(sid);
  if (sid === getActiveWorldAgentSessionId()) {
    resetWorldAgentSession();
  }
  return listWorldAgentSessions();
}

export function listWorldAgentMessages(sessionId = null) {
  const sid = sessionId || getActiveWorldAgentSessionId();
  const rows = db
    .prepare('SELECT id, session_id, role, content, previews_json, blueprint_json, created_at FROM world_agent_messages WHERE session_id = ? ORDER BY created_at ASC')
    .all(sid);
  return {
    session_id: sid,
    messages: rows.map(r => {
      let previews = [];
      let blueprint = null;
      try { previews = JSON.parse(r.previews_json || '[]'); } catch {}
      try { blueprint = r.blueprint_json ? JSON.parse(r.blueprint_json) : null; } catch {}
      return {
        id: r.id,
        role: r.role,
        content: r.content,
        previews: Array.isArray(previews) ? previews : [],
        blueprint,
        created_at: r.created_at,
      };
    }),
  };
}

export function rollbackWorldAgentMessages(messageId, sessionId = null) {
  const sid = sessionId || getActiveWorldAgentSessionId();
  const mid = String(messageId || '').trim();
  if (!mid) throw new Error('缺少要回退的消息 ID');
  const target = db
    .prepare('SELECT rowid FROM world_agent_messages WHERE id = ? AND session_id = ?')
    .get(mid, sid);
  if (!target) {
    return listWorldAgentMessages(sid);
  }
  db.prepare('DELETE FROM world_agent_messages WHERE session_id = ? AND rowid >= ?').run(sid, target.rowid);
  return listWorldAgentMessages(sid);
}

function formatCharacterFullProDossier(c) {
  const isMale = String(c.gender || 'female').toLowerCase() === 'male';
  const pro = c.pro_profile && typeof c.pro_profile === 'object' ? c.pro_profile : {};
  const ist = c.intimate_stats && typeof c.intimate_stats === 'object' ? c.intimate_stats : {};
  const nsfw = c.nsfw_preferences && typeof c.nsfw_preferences === 'object' ? c.nsfw_preferences : {};
  const relSt = String(ist.relationship_status || '单身');
  const relNote = String(ist.relationship_note || '').trim();
  const fc = c.nai_faceclaim_tag ? `｜皮相:${c.nai_faceclaim_tag}` : '';
  const out = [
    `* [Pro档案:${c.id}] ${c.name}${c.english_name ? ` (${c.english_name})` : ''}（${isMale ? '男联系人' : '女角色'}，${c.age}岁，${c.tokyo_ward || ''} · ${c.occupation || ''}${isMale ? '' : `｜感情:${relSt}${relNote ? `（${relNote}）` : ''}`}）${fc}`,
  ];
  if (isMale) {
    if (c.public_persona) out.push(`  - 人物设定：${c.public_persona}`);
    if (pro.relationship) out.push(`  - 与主角关系：${pro.relationship}`);
    return out.join('\n');
  }
  if (c.hair_eyes_marks || c.body_notes) {
    out.push(`  - 外貌体态：${[c.height_cm ? `${c.height_cm}cm` : '', c.cup_size ? `${c.cup_size}杯` : '', c.hair_eyes_marks || '', c.body_notes || ''].filter(Boolean).join('；')}`);
  }
  if (c.style_marks) out.push(`  - 妆造标志(style_marks)：${c.style_marks}`);
  const cleanExtraId = sanitizeCharacterIdentityTags(c.nai_identity_tags || '', c.nai_faceclaim_tag || '');
  if (cleanExtraId) out.push(`  - 常态外貌Tag(nai_identity_tags)：${cleanExtraId}`);
  if (c.nai_outfit_everyday || c.nai_outfit_private || c.nai_outfit_glam) {
    out.push(
      `  - 预设穿搭Tag：everyday=[${c.nai_outfit_everyday || ''}]｜private=[${c.nai_outfit_private || ''}]｜glam=[${c.nai_outfit_glam || ''}]`
    );
  }
  if (c.public_persona) out.push(`  - 对外人设(public_persona)：${c.public_persona}`);
  if (c.private_persona) out.push(`  - 私下性格(private_persona)：${c.private_persona}`);
  if (c.secret_side) out.push(`  - 隐秘侧面(secret_side)：${c.secret_side}`);
  if (c.backstory) out.push(`  - 前史背景(backstory)：${c.backstory}`);
  if (c.speech_style) out.push(`  - 说话风格(speech_style)：${c.speech_style}`);
  if (pro.relationship) out.push(`  - Pro关系定位(pro_profile.relationship)：${pro.relationship}`);
  if (pro.self_narration) out.push(`  - Pro内心独白(pro_profile.self_narration)：${pro.self_narration}`);
  if (pro.author_notes) out.push(`  - Pro防OOC校准(pro_profile.author_notes)：${pro.author_notes}`);
  if (Array.isArray(pro.voice_inner) && pro.voice_inner.length) out.push(`  - Pro私密心声(pro_profile.voice_inner)：${pro.voice_inner.join(' / ')}`);
  if (Array.isArray(pro.voice_others) && pro.voice_others.length) out.push(`  - Pro旁人侧写(pro_profile.voice_others)：${pro.voice_others.join(' / ')}`);
  if (Array.isArray(pro.life_anchors) && pro.life_anchors.length) {
    out.push(`  - Pro生活锚点(pro_profile.life_anchors)：${pro.life_anchors.map(a => (typeof a === 'string' ? a : `${a.title || ''}:${a.detail || ''}`)).join('；')}`);
  }
  if (nsfw.style || nsfw.dynamics || (Array.isArray(nsfw.fetish_tags) && nsfw.fetish_tags.length)) {
    out.push(`  - NSFW偏好：风格=${nsfw.style || ''}｜主导度=${nsfw.dynamics || ''}｜标签=${(nsfw.fetish_tags || []).join('/')}｜底线=${nsfw.limits || ''}`);
  }
  return out.join('\n');
}

function buildCurrentWorldSnapshotNote() {
  const chars = listCharacters();
  const wc = getWorldClock();
  const up = getUserProfile();
  const worldExtra = String(getSetting('llm_system_extra', '') || '').trim();
  const lines = [
    `[当前世界起始快照（仅首轮注入，后续对话保持前缀不变以命中缓存）]`,
    `- 当前世界时间：${wc.full_label}（天气：${wc.weather}）`,
    `- 主角资料：${[up.name, up.ward, up.bio].filter(Boolean).join('｜')}`,
  ];
  if (worldExtra) lines.push(`- 当前全局补充世界观(world_extra)：${worldExtra}`);
  if (chars.length > 0) {
    lines.push(`- 当前世界已有角色完整 Pro 档案（共 ${chars.length} 位，修改已有角色请参考下方精确 id、姓名与各字段）：`);
    for (const c of chars.slice(0, 20)) lines.push(formatCharacterFullProDossier(c));
  } else {
    lines.push('- 当前世界暂无角色（空白世界）。');
  }
  return lines.join('\n');
}

function buildIncrementalProDossierNote(priorRows = []) {
  const chars = listCharacters();
  if (!chars.length || !priorRows.length) return '';
  const combinedHistory = priorRows.map(r => r.raw_content || r.content || '').join('\n');
  const lastMsgMs = Number(priorRows[priorRows.length - 1]?.created_at) || 0;
  const unsynced = chars.filter(c => !combinedHistory.includes(`[Pro档案:${c.id}]`) || (Number(c.updated_at) || 0) > lastMsgMs);
  if (!unsynced.length) return '';
  return [
    `[世界角色完整 Pro 档案增量同步（以下为尚未同步或刚新建/更新的角色完整档案，供后续讨论与精准改设参考）]`,
    ...unsynced.slice(0, 16).map(c => formatCharacterFullProDossier(c)),
  ].join('\n');
}

function parseAgentBlocks(rawText) {
  const raw = String(rawText || '');
  let previewSpecs = [];
  let blueprint = null;

  const prevMatch = raw.match(/<faceclaim_preview>([\s\S]*?)<\/faceclaim_preview>/i);
  if (prevMatch) {
    try {
      const parsed = JSON.parse(prevMatch[1].trim());
      if (Array.isArray(parsed)) {
        previewSpecs = parsed
          .filter(x => x && typeof x.tag === 'string' && x.tag.trim())
          .slice(0, 4)
          .map(x => ({
            tag: String(x.tag).trim(),
            label: String(x.label || x.tag).trim().slice(0, 40),
            scene: String(x.scene || '').trim().slice(0, 800),
            uc: String(x.uc || '').trim().slice(0, 200),
          }));
      }
    } catch {
      const extracted = extractJsonFromLlm(prevMatch[1]);
      if (Array.isArray(extracted)) {
        previewSpecs = extracted
          .filter(x => x && typeof x.tag === 'string' && x.tag.trim())
          .slice(0, 4)
          .map(x => ({
            tag: String(x.tag).trim(),
            label: String(x.label || x.tag).trim().slice(0, 40),
            scene: String(x.scene || '').trim().slice(0, 800),
            uc: String(x.uc || '').trim().slice(0, 200),
          }));
      }
    }
  }

  const bpMatch = raw.match(/<world_blueprint>([\s\S]*?)<\/world_blueprint>/i);
  if (bpMatch) {
    try {
      const parsedBp = extractJsonFromLlm(bpMatch[1].trim());
      if (parsedBp && typeof parsedBp === 'object') {
        blueprint = parsedBp;
      }
    } catch {}
  }

  const displayContent = raw
    .replace(/<faceclaim_preview>[\s\S]*?<\/faceclaim_preview>/gi, '')
    .replace(/<world_blueprint>[\s\S]*?<\/world_blueprint>/gi, '')
    .trim();

  return { displayContent, previewSpecs, blueprint };
}

const DEFAULT_PREVIEW_SCENE =
  'modern casual clothes, soft natural lighting, clean simple background, upper body, portrait, looking at viewer, gentle expression';

export function buildPreviewScene(rawScene) {
  const custom = String(rawScene || '')
    .split(',')
    .map(t => t.trim())
    .filter(Boolean)
    .join(', ');
  return custom || DEFAULT_PREVIEW_SCENE;
}

async function renderFaceclaimPreviews(specs, setProgress = () => {}) {
  if (!specs.length) return [];
  const results = [];
  // NovelAI 同一账号同时只允许一个生成任务，并发会触发 429，所以逐张生成。
  for (const spec of specs) {
    const poolEntry = findFaceclaimByTag(spec.tag);
    const scenePrompt = buildPreviewScene(spec.scene);
    const isNsfw =
      /\b(?:nsfw|nude|nudity|naked|topless|bottomless|nipples?|areolae?|breasts?\s+out|pussy|vagina|penis|anus|sex|fellatio|oral|paizuri|handjob|footjob|masturbat\w*|penetration|orgasm|ahegao|cum|semen|spread\s+legs|cameltoe)\b/i.test(
        scenePrompt.replace(/_/g, ' ')
      );
    const hasGirlCount = /\b(?:\d+\+?\s*girls?|multiple\s+girls)\b/i.test(scenePrompt);
    const hasOtherSubject =
      /\b(?:\d+\+?\s*boys?|multiple\s+boys|[2-9]\+?\s*girls|multiple\s+girls|hetero|couple|pov\s+(?:hands|crotch)|penis|fellatio|paizuri|cowgirl|doggystyle|missionary|vaginal|anal)\b/i.test(
        scenePrompt.replace(/_/g, ' ')
      );
    const subjectPrefix = [
      hasGirlCount ? '' : '1girl',
      hasOtherSubject || /\bsolo\b/i.test(scenePrompt) ? '' : 'solo',
    ]
      .filter(Boolean)
      .join(', ');
    const fullScenePrompt = [
      isNsfw && !/\bnsfw\b/i.test(scenePrompt) ? 'nsfw' : '',
      subjectPrefix,
      spec.tag,
      scenePrompt,
    ]
      .filter(Boolean)
      .join(', ');
    const autoStripUc = filterStripUcAgainstPositive(
      ['official costume, cosplay, weapon, armor, school uniform, blazer', poolEntry?.nai_strip_uc || '']
        .filter(Boolean)
        .join(', '),
      fullScenePrompt
    );
    const stripUc = [autoStripUc, spec.uc || ''].filter(Boolean).join(', ');
    try {
      const rendered = await generateNaiImageDirect({
        prompt: fullScenePrompt,
        extraUc: stripUc,
        width: 832,
        height: 1216,
        effort: 'medium',
        nsfw: isNsfw,
      });
      results.push({
        tag: spec.tag,
        label: spec.label,
        image_url: rendered.fileUrl,
      });
    } catch (err) {
      results.push({
        tag: spec.tag,
        label: spec.label,
        image_url: '',
        error: String(err?.message || err),
      });
    }
    setProgress(`正在渲染皮相预览 (${results.length}/${specs.length})…`);
  }
  return results;
}

const SCRIPT_CONTINUATION_PROMPT =
  '你的上一段回复在半途中断了。请从刚才停下的最后一个字后面直接接着写，不要重复已经写过的内容，不要道歉或解释。如果正处在 <faceclaim_preview> 或 <world_blueprint> 块里，就继续补完其中的 JSON 并写出对应的结束标签。';

// A reply is unfinished while a preview or blueprint block has been opened but not closed.
export function isScriptReplyComplete(raw) {
  const text = String(raw || '');
  return ![['faceclaim_preview', '\\['], ['world_blueprint', '\\{']].some(([tag, head]) => {
    const open = text.search(new RegExp(`<${tag}>\\s*(?:\`\`\`(?:json)?\\s*)?(?:${head}|$)`, 'i'));
    return open >= 0 && !new RegExp(`</${tag}>`, 'i').test(text.slice(open));
  });
}

export async function sendWorldAgentMessage(
  userText,
  { truncateFromMessageId = '', onProgress = () => {}, onStream = () => {}, signal = null } = {}
) {
  const cleanUser = String(userText || '').trim();
  if (!cleanUser) throw new Error('消息内容不能为空');

  const sid = getActiveWorldAgentSessionId();
  const truncId = String(truncateFromMessageId || '').trim();
  let truncateRowid = null;
  if (truncId) {
    const target = db
      .prepare('SELECT rowid FROM world_agent_messages WHERE id = ? AND session_id = ?')
      .get(truncId, sid);
    if (target) {
      truncateRowid = target.rowid;
    }
  }

  const allPriorRows =
    truncateRowid !== null
      ? db
          .prepare(
            'SELECT rowid, id, role, content, raw_content, created_at FROM world_agent_messages WHERE session_id = ? AND rowid < ? ORDER BY rowid ASC'
          )
          .all(sid, truncateRowid)
      : db
          .prepare('SELECT rowid, id, role, content, raw_content, created_at FROM world_agent_messages WHERE session_id = ? ORDER BY rowid ASC')
          .all(sid);

  // Strip any trailing orphan user rows caused by earlier failed requests so role alternation & cache prefix stay clean
  const orphanRowids = [];
  while (allPriorRows.length > 0 && allPriorRows[allPriorRows.length - 1].role === 'user') {
    orphanRowids.push(allPriorRows.pop().rowid);
  }

  const isFirstTurn = allPriorRows.length === 0;
  const deltaProNote = !isFirstTurn ? buildIncrementalProDossierNote(allPriorRows) : '';
  const userRawForLlm = isFirstTurn
    ? `${buildCurrentWorldSnapshotNote()}\n\n${cleanUser}`
    : deltaProNote
      ? `${deltaProNote}\n\n${cleanUser}`
      : cleanUser;

  // Strictly append-only messages with static system prompt for maximum prefix caching!
  const messages = [{ role: 'system', content: buildStaticWorldAgentSystemPrompt() }];
  for (const row of allPriorRows) {
    messages.push({ role: row.role, content: row.raw_content || row.content });
  }
  messages.push({ role: 'user', content: userRawForLlm });

  onProgress('AI 编剧思考中…');
  const streamOut = await callLlmStreamWithAutoContinue(messages, {
    model: getWorldAgentModel(),
    temperature: 0.75,
    reasoningEffort: 'low',
    idleTimeoutMs: 75000,
    maxTotalMs: 240000,
    maxContinues: 10,
    requireClosingTag: '',
    completeCheck: isScriptReplyComplete,
    continuationPrompt: SCRIPT_CONTINUATION_PROMPT,
    signal,
    onUpdate: update => {
      const text = typeof update === 'string' ? update : String(update?.raw || '');
      const idxPrev = text.search(/<faceclaim_preview/i);
      const idxBp = text.search(/<world_blueprint/i);
      const cutIndices = [idxPrev, idxBp].filter(i => i >= 0);
      const cut = cutIndices.length > 0 ? Math.min(...cutIndices) : text.length;
      const visible = text.slice(0, cut).trim();
      if (visible) onStream(visible);
      if (update?.continueCount > 0 && update.status) onProgress(update.status);
      else if (idxBp >= 0) onProgress('正在整理最终方案…');
      else if (idxPrev >= 0) onProgress('正在准备皮相预览…');
      else if (visible) onProgress('');
    },
  });

  if (signal?.aborted) {
    throw Object.assign(new Error('ABORTED_BY_CALLER'), { aborted: true });
  }

  const rawReply = typeof streamOut === 'string' ? streamOut : String(streamOut?.text || '');
  if (!rawReply.trim()) {
    throw new Error('AI 编剧未返回有效内容，请重试');
  }

  const { displayContent, previewSpecs, blueprint } = parseAgentBlocks(rawReply);

  let previews = [];
  if (previewSpecs.length > 0) {
    onProgress(`正在生成 ${previewSpecs.length} 张皮相预览图…`);
    previews = await renderFaceclaimPreviews(previewSpecs, onProgress);
  }
  if (signal?.aborted) {
    throw Object.assign(new Error('ABORTED_BY_CALLER'), { aborted: true });
  }

  const now = Date.now();
  const userMsgId = uuidv4();
  const aiMsgId = uuidv4();
  const aiNow = now + 1;
  const finalDisplay =
    displayContent ||
    (blueprint ? '已整理好完整方案，确认后点击下方按钮即可执行。' : '已生成皮相预览，看看合不合心意？');

  db.exec('BEGIN IMMEDIATE');
  try {
    if (truncateRowid !== null) {
      db.prepare('DELETE FROM world_agent_messages WHERE session_id = ? AND rowid >= ?').run(sid, truncateRowid);
    }
    for (const rId of orphanRowids) {
      db.prepare('DELETE FROM world_agent_messages WHERE rowid = ?').run(rId);
    }
    db.prepare(
      `INSERT INTO world_agent_messages (id, session_id, role, content, raw_content, previews_json, blueprint_json, created_at)
       VALUES (?, ?, 'user', ?, ?, '[]', '', ?)`
    ).run(userMsgId, sid, cleanUser, userRawForLlm, now);

    db.prepare(
      `INSERT INTO world_agent_messages (id, session_id, role, content, raw_content, previews_json, blueprint_json, created_at)
       VALUES (?, ?, 'assistant', ?, ?, ?, ?, ?)`
    ).run(
      aiMsgId,
      sid,
      finalDisplay,
      rawReply,
      JSON.stringify(previews),
      blueprint ? JSON.stringify(blueprint) : '',
      aiNow
    );
    db.exec('COMMIT');
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch {}
    throw err;
  }

  const fullHistory = listWorldAgentMessages(sid);
  return {
    ok: true,
    session_id: sid,
    messages: fullHistory.messages,
    user_message: {
      id: userMsgId,
      role: 'user',
      content: cleanUser,
      previews: [],
      blueprint: null,
      created_at: now,
    },
    assistant_message: {
      id: aiMsgId,
      role: 'assistant',
      content: finalDisplay,
      previews,
      blueprint,
      created_at: aiNow,
    },
  };
}

export async function executeWorldBlueprint(
  blueprint,
  { executeCharacterRoll, createMaleContact, onProgress = () => {} } = {}
) {
  if (!blueprint || typeof blueprint !== 'object') {
    throw new Error('缺少有效的世界蓝图');
  }

  const appliedSettings = [];
  if (blueprint.user_profile && typeof blueprint.user_profile === 'object' && !Array.isArray(blueprint.user_profile)) {
    setSetting('user_profile', profileFromWorldEdit(blueprint.user_profile));
    appliedSettings.push('user_profile');
  }
  if (blueprint.world_clock && typeof blueprint.world_clock === 'object') {
    const patch = {};
    const ms = parseIsoLocalToWorldMs(blueprint.world_clock.iso);
    if (ms !== null) patch.set_world_ms = ms;
    if (typeof blueprint.world_clock.weather === 'string' && blueprint.world_clock.weather.trim()) {
      patch.weather = blueprint.world_clock.weather.trim();
    }
    if (Object.keys(patch).length > 0) {
      updateWorldClock(patch);
      appliedSettings.push('world_clock');
    }
  }
  if (typeof blueprint.world_extra === 'string' && blueprint.world_extra.trim()) {
    setSetting('llm_system_extra', blueprint.world_extra.trim());
    appliedSettings.push('llm_system_extra');
  }

  const worldBible = String(blueprint.world_bible || '').trim();
  const females = Array.isArray(blueprint.female_characters) ? blueprint.female_characters.filter(Boolean) : [];
  const males = Array.isArray(blueprint.male_characters) ? blueprint.male_characters.filter(x => x && String(x.prompt || '').trim()) : [];
  const updates = Array.isArray(blueprint.character_updates)
    ? blueprint.character_updates.filter(x => x && typeof x === 'object')
    : [];

  const updatedCharacters = [];
  const updateFailures = [];
  if (updates.length > 0) {
    const allChars = listCharacters();
    const normName = v => String(v || '').replace(/[\s·・•]+/g, '').toLowerCase();
    const ALLOWED_TOP_SCALAR = [
      'name', 'english_name', 'age', 'nationality', 'tokyo_ward', 'occupation',
      'public_persona', 'private_persona', 'secret_side', 'backstory',
      'speech_style', 'daily_schedule', 'flaws_and_quirks', 'boundaries',
      'hair_eyes_marks', 'style_marks', 'body_notes', 'cup_size',
      'height_cm', 'weight_kg', 'nai_faceclaim_tag', 'nai_identity_tags',
      'nai_outfit_everyday', 'nai_outfit_private', 'nai_outfit_glam',
    ];
    const ALLOWED_TOP_ARRAY = ['personality_tags', 'speech_samples', 'hobbies'];
    for (const u of updates) {
      const rawId = String(u.character_id || '').replace(/^\[?Pro档案:|\]?$/g, '').trim();
      const targetName = String(u.name || '').trim();
      const normTarget = normName(targetName);
      const target =
        (rawId && getCharacter(rawId)) ||
        (normTarget &&
          allChars.find(
            c =>
              normName(c.name) === normTarget ||
              (c.english_name && normName(c.english_name) === normTarget)
          )) ||
        null;
      if (!target) {
        updateFailures.push({ ok: false, label: targetName || rawId || '未知角色', error: '未找到匹配的已有角色' });
        continue;
      }
      try {
        const patch = u.patch && typeof u.patch === 'object' ? u.patch : u;
        const next = { ...target };
        for (const k of ALLOWED_TOP_SCALAR) {
          if (k === 'nai_identity_tags' && Object.prototype.hasOwnProperty.call(patch, 'nai_identity_tags') && patch.nai_identity_tags !== null) {
            const rawVal = String(patch.nai_identity_tags).trim();
            next.nai_identity_tags = /^(?:clear|none|reset|null)$/i.test(rawVal)
              ? ''
              : sanitizeCharacterIdentityTags(rawVal, next.nai_faceclaim_tag || target.nai_faceclaim_tag || '');
            continue;
          }
          if (patch[k] !== undefined && patch[k] !== null && String(patch[k]).trim() !== '') {
            next[k] = k === 'age' || k === 'height_cm' || k === 'weight_kg' ? Number(patch[k]) || target[k] : String(patch[k]).trim();
          }
        }
        for (const k of ALLOWED_TOP_ARRAY) {
          if (Array.isArray(patch[k]) && patch[k].length > 0) next[k] = patch[k];
        }
        if (patch.background && !patch.backstory && String(patch.background).trim()) {
          next.backstory = String(patch.background).trim();
        }
        if (patch.nsfw_preferences && typeof patch.nsfw_preferences === 'object') {
          const mergedNsfw = { ...(target.nsfw_preferences || {}) };
          for (const [nk, nv] of Object.entries(patch.nsfw_preferences)) {
            if (Array.isArray(nv)) {
              if (nv.length > 0) mergedNsfw[nk] = nv;
            } else if (nv !== undefined && nv !== null && String(nv).trim() !== '') {
              mergedNsfw[nk] = nv;
            }
          }
          next.nsfw_preferences = mergedNsfw;
        }
        if (patch.pro_profile && typeof patch.pro_profile === 'object') {
          const mergedPro = { ...(target.pro_profile || {}) };
          for (const [pk, pv] of Object.entries(patch.pro_profile)) {
            if (pk === 'background' && String(pv || '').trim() && !patch.backstory) {
              next.backstory = String(pv).trim();
            }
            if (Array.isArray(pv)) {
              if (pv.length > 0) mergedPro[pk] = pv;
            } else if (pv !== undefined && pv !== null && String(pv).trim() !== '') {
              mergedPro[pk] = pv;
            }
          }
          if (patch.pro_profile.relationship && String(patch.pro_profile.relationship).trim()) {
            mergedPro.initial_relationship = String(patch.pro_profile.relationship).trim();
          }
          next.pro_profile = mergedPro;
        }
        upsertCharacter(next);
        if (patch.intimate_stats && typeof patch.intimate_stats === 'object') {
          const istPatch = {};
          for (const [ik, iv] of Object.entries(patch.intimate_stats)) {
            if (iv !== undefined && iv !== null && String(iv).trim() !== '') {
              istPatch[ik] = iv;
            }
          }
          if (Object.keys(istPatch).length > 0) {
            const freshStats = updateIntimateStats(target.id, istPatch);
            const curAfter = getCharacter(target.id);
            if (curAfter && freshStats) {
              const pp = { ...(curAfter.pro_profile || {}), initial_intimate_stats: freshStats };
              upsertCharacter({ ...curAfter, pro_profile: pp });
            }
          }
        }
        updatedCharacters.push(getCharacter(target.id) || next);
        onProgress(`已更新角色 ${next.name}`);
      } catch (err) {
        updateFailures.push({ ok: false, label: target.name, error: String(err?.message || err) });
      }
    }
  }

  const totalCount = females.length + males.length;
  let completedCount = 0;

  const reportProgress = label => {
    onProgress(`并行构建世界 (${completedCount}/${totalCount}) · ${label}`);
  };
  if (totalCount > 0) {
    onProgress(`正在并行生成 ${females.length} 位女性 Pro 角色${males.length ? `与 ${males.length} 位男性联系人` : ''}…`);
  }

  const femaleTasks = females.map(async (fc, idx) => {
    const label = String(fc.draft_name || fc.faceclaim_tag || `女性角色${idx + 1}`).trim();
    try {
      const res = await executeCharacterRoll(
        {
          faceclaim_hint: String(fc.faceclaim_tag || '').trim(),
          custom_hint: String(fc.custom_hint || '').trim(),
          world_consensus: worldBible,
          nationality: String(fc.nationality || '').trim(),
          tokyo_ward: String(fc.tokyo_ward || '').trim(),
          cup_size: String(fc.cup_size || '').trim(),
          nai_identity_tags: sanitizeCharacterIdentityTags(fc.nai_identity_tags || '', fc.faceclaim_tag || ''),
          apps_enabled: fc.apps_enabled && typeof fc.apps_enabled === 'object' ? fc.apps_enabled : undefined,
          apps_mode: fc.apps_enabled && typeof fc.apps_enabled === 'object' ? 'manual' : 'auto',
          save: true,
          auto_render: true,
          wait_render: true,
        },
        step => reportProgress(`${label}: ${step}`)
      );
      completedCount++;
      reportProgress(`已完成 ${res?.character?.name || label}`);
      return { ok: true, character: res?.character || null };
    } catch (err) {
      completedCount++;
      reportProgress(`${label} 失败`);
      return { ok: false, label, error: String(err?.message || err) };
    }
  });

  const maleTasks = males.map(async (mc, idx) => {
    const prompt = String(mc.prompt || '').trim();
    const label = prompt.slice(0, 12) || `男性联系人${idx + 1}`;
    try {
      const created = await createMaleContact(prompt);
      completedCount++;
      reportProgress(`已完成男性联系人 ${created?.name || label}`);
      return { ok: true, character: created };
    } catch (err) {
      completedCount++;
      return { ok: false, label, error: String(err?.message || err) };
    }
  });

  const [femaleResults, maleResults] = await Promise.all([
    Promise.all(femaleTasks),
    Promise.all(maleTasks),
  ]);

  return {
    ok: true,
    applied_settings: appliedSettings,
    created_females: femaleResults.filter(x => x.ok && x.character).map(x => x.character),
    created_males: maleResults.filter(x => x.ok && x.character).map(x => x.character),
    updated_characters: updatedCharacters,
    failed: [...updateFailures, ...femaleResults, ...maleResults].filter(x => !x.ok),
  };
}
