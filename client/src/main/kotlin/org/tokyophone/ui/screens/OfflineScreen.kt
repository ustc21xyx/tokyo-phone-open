package org.tokyophone.ui.screens

import org.tokyophone.platform.BackHandler
import org.tokyophone.platform.rememberDateTimePicker
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.ArrowForward
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import org.tokyophone.ui.components.AsyncImage
import kotlinx.coroutines.launch
import org.tokyophone.data.ApiClient
import org.tokyophone.data.ServerHttpException
import org.tokyophone.model.*
import org.tokyophone.ui.components.CharacterAvatar
import org.tokyophone.ui.components.PhoneHomeGesturePill
import org.tokyophone.ui.theme.AppColors
import java.time.LocalDateTime
import java.util.Locale

private val OffBg = Color(0xFF000000)
private val OffCard = Color(0xFF1C1C1E)
private val OffCardElev = Color(0xFF1C1C1E)
private val OffBorder = Color(0xFF2C2C2E)
private val OffAccent = Color(0xFFFF375F)
private val OffGold = Color(0xFFFF9F0A)
private val OffText = Color(0xFFF2F2F7)
private val OffSub = Color(0xFF8E8E93)

private val TOKYO_VENUE_PRESETS = listOf(
    "港区高空酒店套房",
    "六本木威士忌隐秘酒吧",
    "惠比寿私密和室",
    "代官山深夜公寓",
    "新宿歌舞伎町霓虹街角",
    "涩谷深夜咖啡馆",
    "表参道落地窗餐厅",
    "台场海滨夜景步道",
)

private val TIME_PRESETS = listOf(
    "auto" to "智能时间",
    "now" to "就现在",
    "evening" to "傍晚 18:30",
    "night" to "今晚 21:00",
    "late_night" to "深夜 23:30",
    "next_morning" to "次日 09:30",
    "custom" to "自定义",
)

private val WEATHER_PRESETS = listOf(
    "保持当前",
    "秋夜微风",
    "细雨霓虹",
    "晴朗午后",
    "微寒夜雾",
    "深夜雷雨",
)

private data class TokyoMapDistrict(
    val id: String,
    val label: String,
    val subLabel: String,
    val xFrac: Float,
    val yFrac: Float,
    val wardTokens: List<String>,
    val spots: List<String>,
)

private val TOKYO_MAP_DISTRICTS = listOf(
    TokyoMapDistrict("ikebukuro", "池袋", "丰岛区", 0.41f, 0.12f, listOf("池袋"), listOf("池袋西口 · 深夜咖啡馆", "池袋 · 艺术剧场广场", "池袋东口 · 隐秘清酒吧", "南池袋公园 · 傍晚草坪")),
    TokyoMapDistrict("akihabara", "秋叶原", "千代田", 0.77f, 0.25f, listOf("秋叶原", "末广町"), listOf("秋叶原 · 末广町高空工作室", "秋叶原 · 电气街霓虹步道", "秋叶原 · 万世桥河岸露台", "秋叶原 · 深夜女仆咖啡巷")),
    TokyoMapDistrict("nakano", "中野", "东中野", 0.14f, 0.30f, listOf("中野", "东中野"), listOf("东中野 · 安静居民巷公寓", "中野百老汇 · 复古唱片店", "东中野 · 樱花木桥步道", "中野北口 · 深夜居酒屋小馆")),
    TokyoMapDistrict("shinjuku", "新宿", "歌舞伎町", 0.34f, 0.34f, listOf("新宿", "歌舞伎町"), listOf("新宿歌舞伎町 · 霓虹巷口", "新宿 · 顶楼爵士威士忌吧", "新宿南口 · 精品设计酒店", "新宿黄金街 · 深夜小酒馆")),
    TokyoMapDistrict("otemachi", "大手町", "东京站", 0.76f, 0.43f, listOf("大手町", "丸之内", "东京站"), listOf("大手町 · 金融大厦楼下咖啡厅", "丸之内 · 仲通夜灯林荫道", "东京站 · 皇居护城河畔", "大手町 · 高空景观酒廊")),
    TokyoMapDistrict("harajuku", "原宿", "新大久保", 0.31f, 0.48f, listOf("原宿", "新大久保"), listOf("原宿 · 猫街潮牌买手店", "新大久保 · 深夜韩式烤肉店", "代代木公园 · 树荫长椅", "原宿 · 练舞室附近街角")),
    TokyoMapDistrict("omotesando", "表参道", "南青山", 0.47f, 0.50f, listOf("表参道", "南青山", "青山"), listOf("表参道 · 落地窗咖啡餐厅", "表参道 · 高端私立诊所附近", "南青山 · 静谧私人公寓", "青山 · 深夜微醺鸡尾酒吧")),
    TokyoMapDistrict("roppongi", "六本木", "港区", 0.61f, 0.56f, listOf("六本木", "港区"), listOf("六本木 · 君悦酒店高空套房", "六本木 · 威士忌隐秘酒吧", "六本木新城 · 东京塔展望台", "六本木 · 深夜会员制 Lounge")),
    TokyoMapDistrict("ginza", "银座", "中央区", 0.81f, 0.58f, listOf("银座", "中央区"), listOf("银座 · 半岛酒店高层套房", "银座 · 当代艺术画廊", "银座 · 隐秘会员制爵士吧", "银座六丁目 · 晚间步行街")),
    TokyoMapDistrict("shimokitazawa", "下北泽", "世田谷", 0.14f, 0.59f, listOf("下北泽"), listOf("下北泽 · 地下 Livehouse 巷口", "下北泽 · 古着店与复古咖啡", "下北泽 · 深夜咖喱小酒馆", "下北泽 · 铁道旁晚风台阶")),
    TokyoMapDistrict("shibuya", "涩谷", "道玄坂", 0.31f, 0.63f, listOf("涩谷", "涉谷"), listOf("涩谷 · 深夜景观咖啡馆", "涩谷 Sky · 屋顶夜景露台", "涩谷道玄坂 · 隐秘精品酒店", "涩谷中心街 · 霓虹十字路口")),
    TokyoMapDistrict("azabu", "麻布十番", "港区", 0.65f, 0.69f, listOf("麻布", "港区"), listOf("港区 · 东京安达仕高空套房", "麻布十番 · 隐秘红酒餐吧", "麻布十番 · 石板路夜景商店街", "元麻布 · 静谧私密公寓")),
    TokyoMapDistrict("ebisu", "惠比寿", "涩谷区", 0.47f, 0.70f, listOf("惠比寿"), listOf("惠比寿 · 私密微光和室餐吧", "惠比寿花园广场 · 红砖夜景", "惠比寿西 · 深夜梅酒小馆", "惠比寿 · 温馨公寓玄关")),
    TokyoMapDistrict("daikanyama", "代官山", "目黑区", 0.31f, 0.77f, listOf("代官山", "自由之丘"), listOf("代官山 · 鸢屋书店夜光露台", "代官山 · 独立香氛与买手公寓", "代官山 · 深夜洋风小酒馆", "自由之丘 · 甜品街拐角")),
    TokyoMapDistrict("shirokanedai", "白金台", "港区", 0.54f, 0.83f, listOf("白金台", "港区"), listOf("白金台 · 铂金大道林荫咖啡", "白金台 · 高级私人宅邸", "白金台 · 静谧温泉私汤套房", "品川 · 高层湾景酒店")),
    TokyoMapDistrict("odaiba", "台场", "东京湾", 0.83f, 0.85f, listOf("台场", "东京湾"), listOf("台场 · 海滨彩虹大桥夜景步道", "台场 · 湾景落地窗酒店套房", "丰洲 · 临海晚风长堤", "东京湾 · 夜间游艇码头")),
)

private val CUSTOM_HOUR_PRESETS = listOf(
    8 to 0,
    12 to 0,
    15 to 0,
    18 to 30,
    21 to 0,
    23 to 30,
    1 to 30,
)

private val INNER_THOUGHT_REGEX = Regex("^[（(]([^）)：:]{1,20})[：:]\\s*\\*?([^*）)]+)\\*?\\s*[）)]$")
private val SFX_LINE_REGEX = Regex("^\\*{1,2}([^*]+)\\*{1,2}$")
private val DIALOGUE_SPAN_REGEX = Regex("(「[^」]*」|『[^』]*』|“[^”]*”)")
private val INLINE_MARKDOWN_REGEX = Regex("(\\*\\*([^*]+)\\*\\*|\\*([^*\\n]+)\\*)")

private fun normalizeToJapaneseQuotes(raw: String): String =
    raw.replace('“', '「').replace('”', '」')

private fun androidx.compose.ui.text.AnnotatedString.Builder.appendInlineMarkdownSegment(
    segment: String,
    baseColor: Color,
    baseWeight: FontWeight = FontWeight.Normal,
) {
    var cursor = 0
    for (m in INLINE_MARKDOWN_REGEX.findAll(segment)) {
        if (m.range.first > cursor) {
            withStyle(SpanStyle(color = baseColor, fontWeight = baseWeight)) {
                append(segment.substring(cursor, m.range.first))
            }
        }
        val boldInner = m.groupValues[2]
        val italicInner = m.groupValues[3]
        if (boldInner.isNotEmpty()) {
            withStyle(SpanStyle(color = Color.White, fontWeight = FontWeight.Bold)) {
                append(boldInner)
            }
        } else if (italicInner.isNotEmpty()) {
            withStyle(
                SpanStyle(
                    color = OffAccent.copy(alpha = 0.92f),
                    fontStyle = FontStyle.Italic,
                    fontWeight = FontWeight.Medium,
                ),
            ) {
                append(italicInner)
            }
        }
        cursor = m.range.last + 1
    }
    if (cursor < segment.length) {
        withStyle(SpanStyle(color = baseColor, fontWeight = baseWeight)) {
            append(segment.substring(cursor))
        }
    }
}

private fun buildHighlightedNovelLine(rawLine: String) = buildAnnotatedString {
    val text = normalizeToJapaneseQuotes(rawLine)
    var last = 0
    for (m in DIALOGUE_SPAN_REGEX.findAll(text)) {
        if (m.range.first > last) {
            appendInlineMarkdownSegment(text.substring(last, m.range.first), Color(0xFFC7C7CC))
        }
        val segment = m.value
        if (segment.length >= 2) {
            val open = segment.first().toString()
            val close = segment.last().toString()
            val inner = segment.substring(1, segment.length - 1)
            withStyle(SpanStyle(color = Color(0xFFFF375F), fontWeight = FontWeight.SemiBold)) { append(open) }
            appendInlineMarkdownSegment(inner, Color(0xFFF2F2F7), FontWeight.Medium)
            withStyle(SpanStyle(color = Color(0xFFFF375F), fontWeight = FontWeight.SemiBold)) { append(close) }
        } else {
            append(segment)
        }
        last = m.range.last + 1
    }
    if (last < text.length) {
        appendInlineMarkdownSegment(text.substring(last), Color(0xFFC7C7CC))
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun OfflineScreen(
    api: ApiClient,
    initialSessionId: String? = null,
    prefill: OfflinePrefill? = null,
    onConsumePrefill: () -> Unit = {},
    onActiveSessionChanged: (String?) -> Unit = {},
    onBack: () -> Unit = {},
    onBackHome: () -> Unit,
    onOpenLineChat: (String) -> Unit,
    onOpenCreatorProfile: (String) -> Unit = {},
    onOpenImage: (String, String) -> Unit,
    onToast: (String, String) -> Unit,
    onWorldTimeChanged: () -> Unit = {},
) {
    val scope = rememberCoroutineScope()
    val dataRev by api.dataVersion.collectAsState()
    val pendingSessions by api.pendingOfflineSessions.collectAsState()
    val settlingSessions by api.settlingOfflineSessions.collectAsState()
    val activeMediaRenders by api.activeMediaRenders.collectAsState()
    val creatingSession by api.activeOfflineCreating.collectAsState()
    val expandingList by api.expandingCharacters.collectAsState()
    val expandingIds = remember(expandingList) { expandingList.map { it.id }.toSet() }

    var sessions by remember { mutableStateOf(api.cachedOfflineSessions) }
    var characters by remember { mutableStateOf(api.cachedCharacters) }
    var worldClock by remember { mutableStateOf(WorldClock()) }
    var loadingLobby by remember { mutableStateOf(api.cachedOfflineSessions.isEmpty()) }

    var activeSessionId by remember(initialSessionId) {
        mutableStateOf(
            when {
                prefill != null -> null
                initialSessionId != null -> initialSessionId
                else -> api.lastOfflineSessionId
            },
        )
    }
    var activeDetail by remember(activeSessionId) {
        mutableStateOf(activeSessionId?.let { api.cachedOfflineDetails[it] })
    }
    var loadingDetail by remember { mutableStateOf(false) }

    var activeTab by remember { mutableIntStateOf(if (prefill != null) 0 else api.lastOfflineTab) }
    var activePrefill by remember { mutableStateOf(prefill) }
    var showSettleDialog by remember { mutableStateOf(false) }
    var deleteConfirmId by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(prefill) {
        if (prefill != null) {
            activePrefill = prefill
            activeSessionId = null
            activeTab = 0
            api.setLastOfflineLocation(null, 0)
            onConsumePrefill()
        }
    }

    fun reloadLobby() {
        scope.launch {
            runCatching {
                sessions = api.getOfflineSessions()
                if (characters.isEmpty()) characters = api.getCharacters()
                worldClock = api.getWorldClock()
                runCatching { api.getVelvetAddresses() }
            }
            loadingLobby = false
        }
    }

    fun leaveMissingScene(sid: String) {
        if (activeSessionId != sid) return
        api.cachedOfflineDetails.remove(sid)
        activeSessionId = null
        activeDetail = null
        showSettleDialog = false
        deleteConfirmId = null
        activeTab = 1
        api.setLastOfflineLocation(null, activeTab)
        reloadLobby()
    }

    fun reloadDetail(sid: String) {
        scope.launch {
            loadingDetail = activeDetail == null
            runCatching {
                val d = api.getOfflineSessionDetail(sid)
                if (activeSessionId != sid) return@launch
                activeDetail = d
                worldClock = d.worldClock
                if (d.generating) {
                    api.watchOfflineGeneration(sid, isOpening = d.turns.none { it.role == "narrator" })
                }
            }.onFailure { err ->
                if (err is kotlinx.coroutines.CancellationException) throw err
                if (activeSessionId != sid) return@launch
                if (err is ServerHttpException && err.code == 404) {
                    leaveMissingScene(sid)
                } else {
                    onToast("线下世界", err.message.orEmpty().ifBlank { "读取场景失败" })
                }
            }
            loadingDetail = false
        }
    }

    LaunchedEffect(Unit) {
        reloadLobby()
    }

    LaunchedEffect(activeSessionId) {
        onActiveSessionChanged(activeSessionId)
        val sid = activeSessionId
        if (sid != null) {
            api.setLastOfflineLocation(sid, activeTab)
            activeDetail = api.cachedOfflineDetails[sid]
            reloadDetail(sid)
        }
    }

    DisposableEffect(Unit) {
        onDispose { onActiveSessionChanged(null) }
    }

    LaunchedEffect(dataRev) {
        sessions = api.cachedOfflineSessions
        if (api.cachedCharacters.isNotEmpty()) characters = api.cachedCharacters
        api.cachedWorldClock?.let { worldClock = it }
        val sid = activeSessionId
        if (sid != null) {
            api.cachedOfflineDetails[sid]?.let {
                activeDetail = it
                worldClock = it.worldClock
            }
        }
        onWorldTimeChanged()
    }

    fun phaseOf(session: OfflineSession, generating: Boolean = false) = session.phase(
        localGeneration = generating || session.id in pendingSessions,
        localSettlement = session.id in settlingSessions,
    )
    val activePhase = activeDetail?.let { phaseOf(it.session, it.generating) }

    // Another device may have started settlement. Stop polling as soon as it finishes or we leave.
    val remoteSettlement = activeSessionId?.takeIf {
        activePhase == OfflinePhase.SETTLING && it !in settlingSessions
    }
    LaunchedEffect(remoteSettlement) {
        val sid = remoteSettlement ?: return@LaunchedEffect
        val pollInterval = 3_000L
        var waitMillis = pollInterval
        while (activeSessionId == sid) {
            kotlinx.coroutines.delay(waitMillis)
            api.awaitForegroundIfSuspended()
            val latest = try {
                api.getOfflineSessionDetail(sid)
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                if (e is ServerHttpException && e.code == 404) {
                    leaveMissingScene(sid)
                    break
                }
                waitMillis = (waitMillis * 2).coerceAtMost(30_000L)
                continue
            }
            waitMillis = pollInterval
            if (latest.session.settling) continue
            activeDetail = latest
            worldClock = latest.worldClock
            api.bumpVersion()
            reloadLobby()
            break
        }
    }

    BackHandler(enabled = showSettleDialog || deleteConfirmId != null || activeSessionId != null) {
        when {
            showSettleDialog -> showSettleDialog = false
            deleteConfirmId != null -> deleteConfirmId = null
            activeSessionId != null -> onBackHome()
        }
    }

    // ─── DELETE CONFIRM DIALOG ───
    deleteConfirmId?.let { targetId ->
        val target = sessions.firstOrNull { it.id == targetId }
        AlertDialog(
            onDismissRequest = { deleteConfirmId = null },
            containerColor = OffCardElev,
            title = { Text("删除该线下场景？", color = Color.White, fontWeight = FontWeight.Bold) },
            text = {
                Text(
                    if (target?.awaitingSettlement == true) "删除后无法继续结算，已经推进的世界时间不会回退。"
                    else "删除后将移除本场文字记录（已结算写入角色记忆与履历的数据仍保留）。",
                    color = OffSub, fontSize = 13.sp,
                )
            },
            confirmButton = {
                TextButton(
                    enabled = target != null && phaseOf(target).canDelete,
                    onClick = {
                        val id = targetId
                        deleteConfirmId = null
                        scope.launch {
                            runCatching {
                                api.deleteOfflineSession(id)
                                api.setOfflineDraft(id, "")
                                sessions = api.cachedOfflineSessions
                                if (activeSessionId == id) {
                                    activeSessionId = null
                                    activeDetail = null
                                }
                                onToast("线下世界", "已删除该场景记录")
                            }.onFailure { error ->
                                if (error is kotlinx.coroutines.CancellationException) throw error
                                onToast("删除失败", error.message ?: "稍后重试")
                                reloadLobby()
                            }
                        }
                    },
                ) { Text("删除", color = Color(0xFFFF453A), fontWeight = FontWeight.Bold) }
            },
            dismissButton = {
                TextButton(onClick = { deleteConfirmId = null }) { Text("取消", color = OffSub) }
            },
        )
    }

    // ─── SETTLEMENT CONFIRMATION DIALOG ───
    if (showSettleDialog && activeDetail != null) {
        val sess = activeDetail!!.session
        val resuming = activePhase == OfflinePhase.AWAITING_SETTLEMENT
        var settleTimeMode by remember(sess.id) { mutableStateOf("auto") }
        val modeOptions = listOf(
            "auto" to "智能独处",
            "next_morning" to "一觉睡醒",
            "keep" to "不跳时间",
        )
        val modeHint = when (settleTimeMode) {
            "next_morning" -> "就此入眠过夜，跨过睡眠推进到次日睡醒后的独处时间"
            "keep" -> "保持当前世界时钟不变，仅同步记忆与角色状态"
            else -> "推进到下一个自然的清醒独处时刻（入睡或凌晨散场会自动睡到次日）"
        }
        AlertDialog(
            onDismissRequest = { showSettleDialog = false },
            containerColor = OffCardElev,
            title = { Text(if (resuming) "继续上次结算？" else "结束并结算本场线下经历？", color = Color.White, fontWeight = FontWeight.Bold) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text(
                        if (sess.characters.isNotEmpty()) {
                            "结算后会为 ${sess.characters.joinToString("、") { it.name }} 更新："
                        } else {
                            "结算后整理成回忆："
                        },
                        color = OffText,
                        fontSize = 13.sp,
                    )
                    Text(
                        "• 本场回忆与最新状态\n• 关系与约定\n• 亲密记录",
                        color = OffSub,
                        fontSize = 13.sp,
                        lineHeight = 18.sp,
                    )
                    if (resuming) {
                        Text("上一次已确定世界时间，本次只完成剩余结算，不会再次推进。", color = OffGold, fontSize = 13.sp)
                    } else Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text("结算后世界时间", color = OffText, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            modeOptions.forEach { (key, label) ->
                                val selected = settleTimeMode == key
                                Box(
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(8.dp))
                                        .background(if (selected) OffAccent.copy(alpha = 0.22f) else OffBg.copy(alpha = 0.45f))
                                        .border(
                                            1.dp,
                                            if (selected) OffAccent else OffBorder,
                                            RoundedCornerShape(8.dp),
                                        )
                                        .clickable { settleTimeMode = key }
                                        .padding(horizontal = 10.dp, vertical = 6.dp),
                                ) {
                                    Text(
                                        label,
                                        color = if (selected) Color.White else OffSub,
                                        fontSize = 12.sp,
                                        fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                                    )
                                }
                            }
                        }
                        Text(modeHint, color = OffSub, fontSize = 11.sp, lineHeight = 15.sp)
                    }
                }
            },
            confirmButton = {
                Button(
                    enabled = activePhase?.canSettle == true,
                    colors = ButtonDefaults.buttonColors(containerColor = OffAccent),
                    onClick = {
                        val chosenMode = if (resuming) "auto" else settleTimeMode
                        showSettleDialog = false
                        api.settleOfflineSessionInBackground(sess.id, timeMode = chosenMode) { onWorldTimeChanged() }
                        onToast("后台结算中", if (resuming) "正在继续整理本场回忆" else "时间一算好就提醒你，可以先去聊天")
                    },
                ) { Text(if (resuming) "继续结算" else "确认后台结算", fontWeight = FontWeight.Bold) }
            },
            dismissButton = {
                TextButton(onClick = { showSettleDialog = false }) {
                    Text("继续玩", color = OffSub)
                }
            },
        )
    }

    // ─── ACTIVE STAGE VIEW ───
    if (activeSessionId != null) {
        OfflineStageView(
            api = api,
            sessionId = activeSessionId!!,
            detail = activeDetail,
            loading = loadingDetail,
            phase = activePhase,
            activeMediaRenders = activeMediaRenders,
            onBack = {
                activeSessionId = null
                activeDetail = null
                activeTab = 1
                api.setLastOfflineLocation(null, 1)
                reloadLobby()
            },
            onOpenSettle = { if (activePhase?.canSettle == true) showSettleDialog = true },
            onOpenLineChat = onOpenLineChat,
            onOpenCreatorProfile = onOpenCreatorProfile,
            onOpenImage = onOpenImage,
            onToast = onToast,
            onBackHome = onBackHome,
        )
        return
    }

    // ─── DIRECT TWO-TAB FULLSCREEN VIEW (Tab 0: 外出见面 | Tab 1: 场景记录) ───
    val activeList = remember(sessions) { sessions.filter { it.status == "active" } }
    val settledList = remember(sessions) { sessions.filter { it.status != "active" } }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(OffBg)
            .statusBarsPadding(),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth().height(48.dp).padding(horizontal = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            IconButton(onClick = onBack) {
                Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "返回", tint = Color.White)
            }
        }
        Column(modifier = Modifier.padding(start = 16.dp, end = 16.dp, bottom = 10.dp)) {
            Text("外出", color = Color.White, fontSize = 34.sp, fontWeight = FontWeight.Bold)
            Text(
                if (worldClock.timeStr.isBlank()) "等待同步世界时间" else "${worldClock.dateStr} ${worldClock.weekdayStr} ${worldClock.timeStr} · ${worldClock.weather}",
                color = OffSub,
                fontSize = 13.sp,
            )
        }

        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 4.dp)
                .clip(RoundedCornerShape(10.dp))
                .background(Color(0xFF1C1C1E))
                .padding(2.dp),
        ) {
            val recordLabel = if (sessions.isEmpty()) "场景记录" else "场景记录 (${sessions.size})"
            listOf("外出见面", recordLabel).forEachIndexed { idx, label ->
                val sel = activeTab == idx
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .clip(RoundedCornerShape(8.dp))
                        .background(if (sel) Color(0xFF48484A) else Color.Transparent)
                        .clickable {
                            activeTab = idx
                            api.setLastOfflineLocation(null, idx)
                        }
                        .padding(vertical = 8.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                        Text(
                            label,
                            color = Color.White,
                            fontSize = 13.sp,
                            fontWeight = if (sel) FontWeight.SemiBold else FontWeight.Normal,
                        )
                        if (idx == 1 && activeList.isNotEmpty()) {
                            Box(Modifier.size(6.dp).clip(CircleShape).background(OffAccent))
                        }
                    }
                }
            }
        }

        if (activeTab == 0) {
            CreateOfflineScenePane(
                api = api,
                characters = characters.filter { it.isEnabled },
                expandingIds = expandingIds,
                worldClock = worldClock,
                prefill = activePrefill,
                creating = creatingSession,
                activeOngoingSession = activeList.firstOrNull(),
                onResumeOngoing = { sid -> activeSessionId = sid },
                onCreate = { req ->
                    if (api.activeOfflineCreating.value) return@CreateOfflineScenePane
                    api.activeOfflineCreating.value = true
                    api.appScope.launch {
                        runCatching {
                            val detail = api.createOfflineSession(
                                characterIds = req.charIds,
                                location = req.location,
                                title = req.title,
                                openingPrompt = req.openingPrompt,
                                startIso = if (req.timePreset == "custom") req.customIso else "",
                                timePreset = if (req.timePreset == "custom") "" else req.timePreset,
                                weather = req.weather,
                                asyncMode = true,
                                quickMode = req.sceneMode == "quick",
                                multiDayMode = req.sceneMode == "multi_day",
                                advanceDays = req.advanceDays,
                                charDirectives = req.charDirectives,
                                allowSocialPosts = req.allowSocialPosts,
                                allowProactiveLine = req.allowProactiveLine,
                            )
                            kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Main) {
                                activePrefill = null
                                activeSessionId = detail.session.id
                                activeDetail = detail
                                worldClock = detail.worldClock
                                sessions = api.cachedOfflineSessions
                                onWorldTimeChanged()
                                when (req.sceneMode) {
                                    "multi_day" -> onToast("日程推进", "正在按指导推演这 ${req.advanceDays} 天，完成后自动结算")
                                    "quick" -> onToast("外出", "快速模式已开始，完成后自动结算")
                                }
                            }
                        }.onFailure { err ->
                            kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Main) {
                                onToast("线下世界", "开场失败：${err.message ?: ""}")
                            }
                        }
                        api.activeOfflineCreating.value = false
                    }
                },
                modifier = Modifier.weight(1f).fillMaxWidth(),
            )
        } else if (loadingLobby && sessions.isEmpty()) {
            Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
                CircularProgressIndicator(color = OffAccent)
            }
        } else if (sessions.isEmpty()) {
            Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
                Text("暂无进行中或已结算的场景记录", color = OffSub, fontSize = 13.sp)
            }
        } else {
            LazyColumn(
                state = org.tokyophone.ui.components.rememberPersistedLazyListState(
                    api = api,
                    scrollKey = "offline:lobby",
                    itemCount = sessions.size,
                ),
                modifier = Modifier.weight(1f).fillMaxWidth(),
                contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                if (activeList.isNotEmpty()) {
                    item {
                        Text(
                            "进行中（${activeList.size}）",
                            color = OffGold,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier.padding(top = 4.dp, start = 2.dp),
                        )
                    }
                    items(activeList, key = { it.id }) { sess ->
                        OfflineSessionCard(
                            api = api,
                            session = sess,
                            phase = phaseOf(sess),
                            onOpen = { activeSessionId = sess.id },
                            onOpenCreatorProfile = onOpenCreatorProfile,
                            onDelete = { deleteConfirmId = sess.id },
                        )
                    }
                }

                if (settledList.isNotEmpty()) {
                    item {
                        Text(
                            "已结算回忆录（${settledList.size}）",
                            color = OffSub,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier.padding(top = 8.dp, start = 2.dp),
                        )
                    }
                    items(settledList, key = { it.id }) { sess ->
                        OfflineSessionCard(
                            api = api,
                            session = sess,
                            phase = phaseOf(sess),
                            onOpen = { activeSessionId = sess.id },
                            onOpenCreatorProfile = onOpenCreatorProfile,
                            onDelete = { deleteConfirmId = sess.id },
                        )
                    }
                }
            }
        }

        PhoneHomeGesturePill(lightTheme = false, onGoHome = onBackHome)
    }
}

@Composable
private fun OfflineSessionCard(
    api: ApiClient,
    session: OfflineSession,
    phase: OfflinePhase,
    onOpen: () -> Unit,
    onOpenCreatorProfile: (String) -> Unit = {},
    onDelete: () -> Unit,
) {
    val isActive = session.status == "active"
    val offlineDraftMap by api.offlineDrafts.collectAsState()
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(14.dp))
            .background(OffCard)
            .clickable { onOpen() }
            .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            if (session.characters.isEmpty()) {
                Box(
                    modifier = Modifier.size(46.dp).clip(CircleShape).background(Color(0xFF2C2C2E)),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(Icons.Default.Explore, contentDescription = null, tint = Color.White, modifier = Modifier.size(22.dp))
                }
            } else {
                Row(horizontalArrangement = Arrangement.spacedBy((-10).dp)) {
                    session.characters.take(3).forEach { p ->
                        Box(modifier = Modifier.border(2.dp, OffCard, CircleShape).clip(CircleShape)) {
                            CharacterAvatar(
                                name = p.name,
                                avatarUrl = p.avatarUrl,
                                api = api,
                                size = 46.dp,
                                onClick = { onOpenCreatorProfile(p.id) },
                            )
                        }
                    }
                }
            }
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    session.title,
                    color = Color.White,
                    fontWeight = FontWeight.SemiBold,
                    fontSize = 16.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    "${session.location} · ${session.turnCount} 幕 · ${
                        if (session.characters.isEmpty()) "独自漫步" else session.characters.joinToString("、") { it.name }
                    }",
                    color = OffSub,
                    fontSize = 13.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                val state = when (phase) {
                    OfflinePhase.ACTIVE -> "进行中"
                    OfflinePhase.GENERATING -> "生成中"
                    OfflinePhase.SETTLING -> "结算中"
                    OfflinePhase.AWAITING_SETTLEMENT -> "待继续结算"
                    OfflinePhase.ARCHIVED -> "已结算"
                }
                Text(state, color = if (isActive) OffAccent else OffSub, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
            }
            IconButton(onClick = onDelete, enabled = phase.canDelete, modifier = Modifier.size(36.dp)) {
                Icon(Icons.Default.DeleteOutline, contentDescription = "删除", tint = if (phase.canDelete) OffSub else OffBorder, modifier = Modifier.size(19.dp))
            }
        }
        val sessDraft = offlineDraftMap[session.id].orEmpty()
        if (isActive && sessDraft.isNotBlank()) {
            Text(
                buildAnnotatedString {
                    withStyle(SpanStyle(color = Color(0xFFFF453A))) { append("[草稿] ") }
                    append(sessDraft.replace('\n', ' '))
                },
                color = OffSub,
                fontSize = 13.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        if (session.sceneSummary.isNotBlank()) {
            Text(
                session.sceneSummary,
                color = Color(0xFFC7C7CC),
                fontSize = 13.sp,
                lineHeight = 19.sp,
                maxLines = 3,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

private data class OfflineCreateRequest(
    val charIds: List<String>,
    val location: String,
    val title: String,
    val openingPrompt: String,
    val timePreset: String,
    val customIso: String,
    val weather: String,
    val sceneMode: String, // "interactive" | "quick" | "multi_day"
    val advanceDays: Int = 3,
    val charDirectives: Map<String, String> = emptyMap(),
    val allowSocialPosts: Boolean = true,
    val allowProactiveLine: Boolean = true,
)

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun CreateOfflineScenePane(
    api: ApiClient,
    characters: List<CharacterProfile>,
    expandingIds: Set<String> = emptySet(),
    worldClock: WorldClock,
    prefill: OfflinePrefill?,
    creating: Boolean,
    activeOngoingSession: OfflineSession? = null,
    onResumeOngoing: (String) -> Unit = {},
    onCreate: (OfflineCreateRequest) -> Unit,
    modifier: Modifier = Modifier,
) {
    val picker = rememberDateTimePicker()
    var selectedIds by remember(prefill) {
        mutableStateOf(prefill?.charIds?.takeIf { it.isNotEmpty() } ?: emptyList())
    }
    var location by remember(prefill) { mutableStateOf(prefill?.location?.trim().orEmpty()) }
    var title by remember(prefill) { mutableStateOf(prefill?.title.orEmpty()) }
    var openingPrompt by remember(prefill) { mutableStateOf(prefill?.openingPrompt.orEmpty()) }
    var timePreset by remember(prefill) { mutableStateOf(prefill?.timePreset?.ifBlank { "auto" } ?: "auto") }
    val baseTime = remember(worldClock) { worldClock.localDateTime(System.currentTimeMillis()) }
    var selectedTime by remember(prefill) { mutableStateOf<LocalDateTime?>(null) }
    val customTime = selectedTime ?: baseTime
    var weather by remember { mutableStateOf("保持当前") }
    var showMapPicker by remember { mutableStateOf(false) }
    var sceneMode by remember(prefill) {
        mutableStateOf(
            when {
                prefill?.multiDayMode == true -> "multi_day"
                prefill?.quickMode == true -> "quick"
                else -> "interactive"
            },
        )
    }
    var advanceDays by remember { mutableIntStateOf(3) }
    var charDirectives by remember { mutableStateOf<Map<String, String>>(emptyMap()) }
    var allowSocialPosts by remember { mutableStateOf(true) }
    var allowProactiveLine by remember { mutableStateOf(true) }
    val isMultiDay = sceneMode == "multi_day"
    val isQuick = sceneMode == "quick"
    val MultiDayBlue = Color(0xFF0A84FF)

    fun openNativeDatePicker() {
        picker.pickDate(customTime ?: return) { selectedTime = it }
    }

    fun openNativeTimePicker() {
        picker.pickTime(customTime ?: return) { selectedTime = it }
    }

    if (showMapPicker) {
        TokyoMapPickerDialog(
            api = api,
            characters = characters,
            savedAddresses = api.cachedVelvetAddresses,
            currentLocation = location,
            selectedCharIds = selectedIds,
            onToggleChar = { cid ->
                selectedIds = if (selectedIds.contains(cid)) selectedIds - cid else selectedIds + cid
            },
            onConfirmLocation = { picked ->
                location = picked
                showMapPicker = false
            },
            onDismiss = { showMapPicker = false },
        )
    }

    Column(
        modifier = modifier
            .verticalScroll(rememberScrollState())
            .imePadding()
            .padding(horizontal = 16.dp, vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(13.dp),
    ) {
        if (activeOngoingSession != null) {
            Surface(
                color = OffAccent.copy(alpha = 0.16f),
                shape = RoundedCornerShape(12.dp),
                border = BorderStroke(0.5.dp, Color(0xFF38383A)),
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable { onResumeOngoing(activeOngoingSession.id) },
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text("进行中：${activeOngoingSession.title}", color = Color.White, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text("${activeOngoingSession.location} · 点此回到现场继续互动", color = OffGold, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                    Icon(Icons.AutoMirrored.Filled.ArrowForward, contentDescription = null, tint = OffAccent, modifier = Modifier.size(18.dp))
                }
            }
        }

        // Top 3-mode selector: Interactive vs Quick Outing vs Multi-Day Guided Progression
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(12.dp))
                .background(OffCard)
                .border(1.dp, OffBorder, RoundedCornerShape(12.dp))
                .padding(3.dp),
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            listOf(
                Triple("interactive", "沉浸逐幕", OffAccent),
                Triple("quick", "快速模式", Color(0xFF30D158)),
                Triple("multi_day", "推进日程", MultiDayBlue),
            ).forEach { (modeKey, modeLabel, accent) ->
                val sel = sceneMode == modeKey
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .clip(RoundedCornerShape(9.dp))
                        .background(if (sel) accent.copy(alpha = 0.24f) else Color.Transparent)
                        .then(if (sel) Modifier.border(1.dp, accent, RoundedCornerShape(9.dp)) else Modifier)
                        .clickable { sceneMode = modeKey }
                        .padding(vertical = 8.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        modeLabel,
                        color = if (sel) (if (modeKey == "interactive") Color.White else accent) else OffSub,
                        fontSize = 13.sp,
                        fontWeight = if (sel) FontWeight.Bold else FontWeight.Medium,
                    )
                }
            }
        }

        if (isMultiDay) {
            val targetDate = baseTime?.plusDays(advanceDays.toLong())?.worldClockDate()
            Surface(
                color = OffCard,
                shape = RoundedCornerShape(14.dp),
                border = BorderStroke(1.dp, MultiDayBlue.copy(alpha = 0.45f)),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(
                    modifier = Modifier.padding(12.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Text("推进天数", color = Color.White, fontSize = 14.sp, fontWeight = FontWeight.Bold)
                            Text(
                                if (targetDate != null) "${worldClock.dateStr} → $targetDate" else "等待同步世界时间",
                                color = MultiDayBlue,
                                fontSize = 12.sp,
                                fontWeight = FontWeight.SemiBold,
                            )
                        }
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Surface(
                                color = Color(0xFF2C2C2E),
                                shape = CircleShape,
                                modifier = Modifier.size(30.dp).clickable { advanceDays = (advanceDays - 1).coerceAtLeast(1) },
                            ) {
                                Box(contentAlignment = Alignment.Center) { Text("−", color = Color.White, fontSize = 16.sp, fontWeight = FontWeight.Bold) }
                            }
                            Text(
                                "$advanceDays 天",
                                color = Color.White,
                                fontSize = 17.sp,
                                fontWeight = FontWeight.Bold,
                            )
                            Surface(
                                color = Color(0xFF2C2C2E),
                                shape = CircleShape,
                                modifier = Modifier.size(30.dp).clickable { advanceDays = (advanceDays + 1).coerceAtMost(30) },
                            ) {
                                Box(contentAlignment = Alignment.Center) { Text("+", color = Color.White, fontSize = 16.sp, fontWeight = FontWeight.Bold) }
                            }
                        }
                    }
                    Row(
                        modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        listOf(1, 2, 3, 5, 7, 14).forEach { d ->
                            val active = advanceDays == d
                            Surface(
                                color = if (active) MultiDayBlue.copy(alpha = 0.24f) else Color(0xFF2C2C2E),
                                shape = RoundedCornerShape(10.dp),
                                border = BorderStroke(1.dp, if (active) MultiDayBlue else OffBorder),
                                modifier = Modifier.clickable { advanceDays = d },
                            ) {
                                Text(
                                    "${d}天",
                                    color = if (active) Color.White else OffSub,
                                    fontSize = 12.5.sp,
                                    fontWeight = if (active) FontWeight.Bold else FontWeight.Normal,
                                    modifier = Modifier.padding(horizontal = 11.dp, vertical = 5.dp),
                                )
                            }
                        }
                    }
                }
            }
        }

        Text(
            if (isMultiDay) "重点涉及角色（可多选；不选则自动演进熟识角色）"
            else "同行角色（不选即独自外出，也可多选同场）",
            color = OffText,
            fontSize = 13.sp,
            fontWeight = FontWeight.SemiBold,
        )
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(7.dp),
                    verticalArrangement = Arrangement.spacedBy(7.dp),
                ) {
                    val isSolo = selectedIds.isEmpty()
                    Surface(
                        color = if (isSolo) OffGold.copy(alpha = 0.22f) else OffCard,
                        shape = RoundedCornerShape(20.dp),
                        border = BorderStroke(1.dp, if (isSolo) OffGold else OffBorder),
                        modifier = Modifier.clickable { selectedIds = emptyList() },
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(5.dp),
                        ) {
                            Icon(Icons.Default.Explore, contentDescription = null, tint = if (isSolo) OffGold else OffSub, modifier = Modifier.size(16.dp))
                            Text(
                                if (isMultiDay) "不指定特定角色" else "独自外出",
                                color = if (isSolo) OffGold else OffSub,
                                fontSize = 13.sp,
                                fontWeight = if (isSolo) FontWeight.Bold else FontWeight.Normal,
                            )
                        }
                    }
                    characters.forEach { ch ->
                        val sel = selectedIds.contains(ch.id)
                        Surface(
                            color = if (sel) OffAccent.copy(alpha = 0.24f) else OffCard,
                            shape = RoundedCornerShape(20.dp),
                            border = BorderStroke(1.dp, if (sel) OffAccent else OffBorder),
                            modifier = Modifier.clickable {
                                selectedIds = if (sel) selectedIds - ch.id else selectedIds + ch.id
                            },
                        ) {
                            Row(
                                modifier = Modifier.padding(horizontal = 8.dp, vertical = 5.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                val isChExpanding = expandingIds.contains(ch.id) || ch.isExpanding
                                CharacterAvatar(name = ch.name, avatarUrl = ch.avatarUrl, api = api, size = 22.dp)
                                Text(
                                    if (isChExpanding) "${ch.name} · 细化中" else ch.name,
                                    color = if (sel) Color.White else if (isChExpanding) Color(0xFF64D2FF) else OffSub,
                                    fontSize = 13.sp,
                                    fontWeight = if (sel) FontWeight.SemiBold else FontWeight.Normal,
                                )
                            }
                        }
                    }
                }

                if (isMultiDay && selectedIds.size >= 2) {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        selectedIds.mapNotNull { id -> characters.find { it.id == id } }.forEach { ch ->
                            OutlinedTextField(
                                value = charDirectives[ch.id].orEmpty(),
                                onValueChange = { txt ->
                                    charDirectives = if (txt.isBlank()) charDirectives - ch.id else charDirectives + (ch.id to txt)
                                },
                                label = { Text("给 ${ch.name} 的单独指导（选填）", fontSize = 12.sp) },
                                singleLine = true,
                                colors = OutlinedTextFieldDefaults.colors(
                                    focusedTextColor = Color.White,
                                    unfocusedTextColor = OffText,
                                    focusedBorderColor = MultiDayBlue,
                                    unfocusedBorderColor = OffBorder,
                                    focusedLabelColor = MultiDayBlue,
                                    unfocusedLabelColor = OffSub,
                                ),
                                modifier = Modifier.fillMaxWidth(),
                            )
                        }
                    }
                }

                if (!isMultiDay) {
                Text(
                    if (timePreset == "auto") "出发时间（默认按约定推算）"
                    else "出发时间（同步拨动东京世界时钟）",
                    color = OffText,
                    fontSize = 13.sp,
                    fontWeight = FontWeight.SemiBold,
                )
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    TIME_PRESETS.forEach { (key, label) ->
                        val active = timePreset == key
                        Surface(
                            color = if (active) OffGold.copy(alpha = 0.22f) else OffCard,
                            shape = RoundedCornerShape(14.dp),
                            border = BorderStroke(1.dp, if (active) OffGold else OffBorder),
                            modifier = Modifier.clickable { timePreset = key },
                        ) {
                            Text(
                                label,
                                color = if (active) OffGold else OffSub,
                                fontSize = 12.sp,
                                fontWeight = if (active) FontWeight.SemiBold else FontWeight.Normal,
                                modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
                            )
                        }
                    }
                }
                if (timePreset == "custom" && customTime == null) {
                    Text("尚未同步世界时间，请选择其他出发方式或刷新后重试。", color = OffSub, fontSize = 13.sp)
                }
                if (timePreset == "custom" && customTime != null) {
                    if (!customTime.isSelectableWorldMinute()) {
                        Text(WorldTimeRangeError, color = OffGold, fontSize = 13.sp)
                    }
                    val prettyDate = customTime.worldClockDate()
                    val prettyTime = customTime.worldClockTime()
                    Surface(
                        color = OffCard,
                        shape = RoundedCornerShape(14.dp),
                        border = BorderStroke(0.5.dp, Color(0xFF38383A)),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Column(
                            modifier = Modifier.padding(10.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Column {
                                    Text(prettyDate, color = OffSub, fontSize = 12.sp)
                                    Text(prettyTime, color = Color.White, fontSize = 22.sp, fontWeight = FontWeight.Bold)
                                }
                                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                    Surface(
                                        color = Color(0xFF2C2C2E),
                                        shape = RoundedCornerShape(12.dp),
                                        border = BorderStroke(0.5.dp, Color(0xFF38383A)),
                                        modifier = Modifier.clickable { openNativeDatePicker() },
                                    ) {
                                        Row(
                                            modifier = Modifier.padding(horizontal = 9.dp, vertical = 6.dp),
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(4.dp),
                                        ) {
                                            Icon(Icons.Default.CalendarMonth, contentDescription = null, tint = OffGold, modifier = Modifier.size(14.dp))
                                            Text("选日期", color = OffGold, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                                        }
                                    }
                                    Surface(
                                        color = OffAccent.copy(alpha = 0.22f),
                                        shape = RoundedCornerShape(12.dp),
                                        border = BorderStroke(0.5.dp, Color(0xFF38383A)),
                                        modifier = Modifier.clickable { openNativeTimePicker() },
                                    ) {
                                        Row(
                                            modifier = Modifier.padding(horizontal = 9.dp, vertical = 6.dp),
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(4.dp),
                                        ) {
                                            Icon(Icons.Default.Schedule, contentDescription = null, tint = OffAccent, modifier = Modifier.size(14.dp))
                                            Text("选时间", color = OffAccent, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                                        }
                                    }
                                }
                            }
                            FlowRow(
                                horizontalArrangement = Arrangement.spacedBy(5.dp),
                                verticalArrangement = Arrangement.spacedBy(5.dp),
                            ) {
                                listOf(
                                    "-1天" to -1440L, "+1天" to 1440L,
                                    "-1时" to -60L, "+1时" to 60L,
                                    "-15分" to -15L, "+15分" to 15L,
                                ).forEach { (lbl, minutes) ->
                                    Surface(
                                        color = Color(0xFF2C2C2E),
                                        shape = RoundedCornerShape(8.dp),
                                        modifier = Modifier.clickable { selectedTime = customTime.plusMinutes(minutes) },
                                    ) {
                                        Text(
                                            lbl,
                                            color = OffText,
                                            fontSize = 12.sp,
                                            fontWeight = FontWeight.Medium,
                                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                                        )
                                    }
                                }
                            }
                            Row(
                                modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                                horizontalArrangement = Arrangement.spacedBy(5.dp),
                            ) {
                                CUSTOM_HOUR_PRESETS.forEach { (hh, mm) ->
                                    val lbl = String.format(Locale.US, "%02d:%02d", hh, mm)
                                    val isCur = prettyTime == lbl
                                    Surface(
                                        color = if (isCur) OffGold.copy(alpha = 0.22f) else Color(0xFF1C1C1E),
                                        shape = RoundedCornerShape(8.dp),
                                        border = BorderStroke(1.dp, if (isCur) OffGold else OffBorder),
                                        modifier = Modifier.clickable {
                                            selectedTime = customTime.withHour(hh).withMinute(mm)
                                        },
                                    ) {
                                        Text(
                                            lbl,
                                            color = if (isCur) OffGold else OffSub,
                                            fontSize = 12.sp,
                                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                                        )
                                    }
                                }
                            }
                        }
                    }
                }

                Row(
                    modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    WEATHER_PRESETS.forEach { w ->
                        val active = weather == w
                        Surface(
                            color = if (active) Color(0xFF38383A) else OffCard,
                            shape = RoundedCornerShape(12.dp),
                            border = BorderStroke(1.dp, if (active) Color(0xFF0A84FF) else OffBorder),
                            modifier = Modifier.clickable { weather = w },
                        ) {
                            Text(
                                w,
                                color = if (active) Color(0xFF0A84FF) else OffSub,
                                fontSize = 12.sp,
                                modifier = Modifier.padding(horizontal = 9.dp, vertical = 4.dp),
                            )
                        }
                    }
                }
                }

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        if (isMultiDay) "主要去处 / 场景（选填）" else "外出地点",
                        color = OffText,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                    Surface(
                        color = Color(0xFF2C2C2E),
                        shape = RoundedCornerShape(12.dp),
                        border = BorderStroke(0.5.dp, Color(0xFF38383A)),
                        modifier = Modifier.clickable { showMapPicker = true },
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 9.dp, vertical = 4.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            Icon(Icons.Default.Map, contentDescription = null, tint = Color(0xFF64D2FF), modifier = Modifier.size(13.dp))
                            Text("东京地图选点", color = Color(0xFF64D2FF), fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                        }
                    }
                }
                val allVenues = remember(api.cachedVelvetAddresses) {
                    (api.cachedVelvetAddresses + TOKYO_VENUE_PRESETS).distinct()
                }
                Row(
                    modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    val isAutoLoc = location.isBlank()
                    Surface(
                        color = if (isAutoLoc) OffGold.copy(alpha = 0.24f) else OffCard,
                        shape = RoundedCornerShape(14.dp),
                        border = BorderStroke(1.dp, if (isAutoLoc) OffGold else OffBorder),
                        modifier = Modifier.clickable { location = "" },
                    ) {
                        Text(
                            "智能选点",
                            color = if (isAutoLoc) OffGold else OffSub,
                            fontSize = 12.sp,
                            fontWeight = if (isAutoLoc) FontWeight.Bold else FontWeight.Normal,
                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
                        )
                    }
                    allVenues.forEach { preset ->
                        val active = location == preset
                        Surface(
                            color = if (active) OffGold.copy(alpha = 0.22f) else OffCard,
                            shape = RoundedCornerShape(14.dp),
                            border = BorderStroke(1.dp, if (active) OffGold else OffBorder),
                            modifier = Modifier.clickable { location = preset },
                        ) {
                            Text(
                                preset,
                                color = if (active) OffGold else OffSub,
                                fontSize = 12.sp,
                                modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
                            )
                        }
                    }
                }
                OutlinedTextField(
                    value = location,
                    onValueChange = { location = it },
                    label = { Text("留空＝智能选点，也可地图选点或手输", fontSize = 12.sp) },
                    singleLine = true,
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedTextColor = Color.White,
                        unfocusedTextColor = OffText,
                        focusedBorderColor = OffAccent,
                        unfocusedBorderColor = OffBorder,
                        focusedLabelColor = OffAccent,
                        unfocusedLabelColor = OffSub,
                    ),
                    modifier = Modifier.fillMaxWidth(),
                )

                OutlinedTextField(
                    value = title,
                    onValueChange = { title = it },
                    label = { Text("场景标题（选填）", fontSize = 12.sp) },
                    singleLine = true,
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedTextColor = Color.White,
                        unfocusedTextColor = OffText,
                        focusedBorderColor = OffAccent,
                        unfocusedBorderColor = OffBorder,
                        focusedLabelColor = OffAccent,
                        unfocusedLabelColor = OffSub,
                    ),
                    modifier = Modifier.fillMaxWidth(),
                )

                OutlinedTextField(
                    value = openingPrompt,
                    onValueChange = { openingPrompt = it },
                    label = {
                        Text(
                            when {
                                isMultiDay -> "这几天的行为指导与安排（选填：可写共同行程，或指导角色各自去做什么）"
                                isQuick -> "想怎么过（选填）"
                                else -> "开场情境（选填）"
                            },
                            fontSize = 12.sp,
                        )
                    },
                    minLines = if (isMultiDay) 3 else 2,
                    maxLines = if (isMultiDay) 6 else 4,
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedTextColor = Color.White,
                        unfocusedTextColor = OffText,
                        focusedBorderColor = when {
                            isMultiDay -> MultiDayBlue
                            isQuick -> Color(0xFF30D158)
                            else -> OffAccent
                        },
                        unfocusedBorderColor = OffBorder,
                        focusedLabelColor = when {
                            isMultiDay -> MultiDayBlue
                            isQuick -> Color(0xFF30D158)
                            else -> OffAccent
                        },
                        unfocusedLabelColor = OffSub,
                    ),
                    modifier = Modifier.fillMaxWidth(),
                )

                if (isMultiDay) {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Surface(
                            color = OffCard,
                            shape = RoundedCornerShape(12.dp),
                            border = BorderStroke(1.dp, OffBorder),
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable { allowSocialPosts = !allowSocialPosts },
                        ) {
                            Row(
                                modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                    Text("顺带更新社交动态（X / OF / PHub）", color = OffText, fontSize = 13.sp, fontWeight = FontWeight.Medium)
                                    Text("贴合这几天的主线与同期群像经历自然发帖", color = OffSub, fontSize = 11.5.sp)
                                }
                                Switch(
                                    checked = allowSocialPosts,
                                    onCheckedChange = { allowSocialPosts = it },
                                    colors = SwitchDefaults.colors(
                                        checkedThumbColor = Color.White,
                                        checkedTrackColor = MultiDayBlue,
                                    ),
                                )
                            }
                        }

                        Surface(
                            color = OffCard,
                            shape = RoundedCornerShape(12.dp),
                            border = BorderStroke(1.dp, OffBorder),
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable { allowProactiveLine = !allowProactiveLine },
                        ) {
                            Row(
                                modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                    Text("落点收到熟人主动 LINE 来信", color = OffText, fontSize = 13.sp, fontWeight = FontWeight.Medium)
                                    Text("在推进结束的那一刻刚刚发来，不会出现几天没回的尴尬", color = OffSub, fontSize = 11.5.sp)
                                }
                                Switch(
                                    checked = allowProactiveLine,
                                    onCheckedChange = { allowProactiveLine = it },
                                    colors = SwitchDefaults.colors(
                                        checkedThumbColor = Color.White,
                                        checkedTrackColor = MultiDayBlue,
                                    ),
                                )
                            }
                        }
                    }
                } else if (isQuick) {
                    Text(
                        "自动走完一整场相处并同步时间与记忆",
                        color = Color(0xFF30D158),
                        fontSize = 12.sp,
                        lineHeight = 15.sp,
                    )
                }

        Button(
            enabled = !creating && (isMultiDay || timePreset != "custom" || customTime?.isSelectableWorldMinute() == true),
            colors = ButtonDefaults.buttonColors(
                containerColor = when {
                    isMultiDay -> MultiDayBlue
                    isQuick -> Color(0xFF30D158)
                    selectedIds.isEmpty() -> OffGold
                    else -> OffAccent
                },
            ),
            shape = RoundedCornerShape(12.dp),
            modifier = Modifier.fillMaxWidth().height(48.dp),
            onClick = {
                onCreate(
                    OfflineCreateRequest(
                        charIds = selectedIds,
                        location = location,
                        title = title,
                        openingPrompt = openingPrompt,
                        timePreset = if (isMultiDay) "auto" else timePreset,
                        customIso = customTime?.toWorldClockInput().orEmpty(),
                        weather = weather,
                        sceneMode = sceneMode,
                        advanceDays = advanceDays,
                        charDirectives = charDirectives.filterKeys { selectedIds.contains(it) },
                        allowSocialPosts = allowSocialPosts,
                        allowProactiveLine = allowProactiveLine,
                    ),
                )
            },
        ) {
            if (creating) {
                CircularProgressIndicator(modifier = Modifier.size(17.dp), color = Color.White, strokeWidth = 2.dp)
                Spacer(Modifier.width(8.dp))
                Text(
                    when {
                        isMultiDay -> "推进 ${advanceDays} 天中…"
                        isQuick -> "速通中…"
                        else -> "切入现场…"
                    },
                    fontSize = 15.sp,
                    fontWeight = FontWeight.Bold,
                )
            } else {
                Text(
                    when {
                        isMultiDay -> "开始推进 $advanceDays 天"
                        isQuick -> "快速开始"
                        selectedIds.isEmpty() -> "独自出发探索"
                        else -> "立即出发赴约"
                    },
                    color = if (!isMultiDay && !isQuick && selectedIds.isEmpty()) Color(0xFF000000) else Color.White,
                    fontWeight = FontWeight.Bold,
                    fontSize = 15.sp,
                )
            }
        }
        Spacer(Modifier.height(10.dp))
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun TokyoMapPickerDialog(
    api: ApiClient,
    characters: List<CharacterProfile>,
    savedAddresses: List<String>,
    currentLocation: String,
    selectedCharIds: List<String>,
    onToggleChar: (String) -> Unit,
    onConfirmLocation: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    val initialDistrict = remember(currentLocation) {
        TOKYO_MAP_DISTRICTS.firstOrNull { d -> d.wardTokens.any { currentLocation.contains(it) } }
            ?: TOKYO_MAP_DISTRICTS.first { it.id == "roppongi" }
    }
    var selectedDistrict by remember { mutableStateOf(initialDistrict) }
    var draftLocation by remember(currentLocation) { mutableStateOf(currentLocation) }

    val residentsByDistrict = remember(characters) {
        TOKYO_MAP_DISTRICTS.associate { d ->
            d.id to characters.filter { ch ->
                d.wardTokens.any { tok -> ch.tokyoWard.contains(tok) }
            }
        }
    }
    val curResidents = residentsByDistrict[selectedDistrict.id].orEmpty()

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false),
    ) {
        Surface(
            color = OffCardElev,
            shape = RoundedCornerShape(20.dp),
            border = BorderStroke(1.dp, Color(0xFF38383A)),
            modifier = Modifier
                .fillMaxWidth(0.94f)
                .heightIn(max = 670.dp),
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(14.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column {
                        Text("东京地图选点", color = Color.White, fontSize = 17.sp, fontWeight = FontWeight.Bold)
                        Text("点选地标", color = OffSub, fontSize = 12.sp)
                    }
                    IconButton(onClick = onDismiss, modifier = Modifier.size(30.dp)) {
                        Icon(Icons.Default.Close, contentDescription = "关闭", tint = OffSub, modifier = Modifier.size(18.dp))
                    }
                }

                // Stylized Interactive Tokyo Metro / Ward Neon Map
                BoxWithConstraints(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(275.dp)
                        .clip(RoundedCornerShape(14.dp))
                        .background(Color(0xFF000000))
                        .border(1.dp, Color(0xFF2C2C2E), RoundedCornerShape(14.dp)),
                ) {
                    val mapW = maxWidth
                    val mapH = maxHeight

                    Canvas(modifier = Modifier.fillMaxSize()) {
                        val w = size.width
                        val h = size.height

                        // Subtle coordinate grid
                        for (i in 1..5) {
                            drawLine(
                                color = Color(0xFF1C1C1E),
                                start = Offset(w * i / 6f, 0f),
                                end = Offset(w * i / 6f, h),
                                strokeWidth = 1f,
                            )
                        }
                        for (i in 1..4) {
                            drawLine(
                                color = Color(0xFF1C1C1E),
                                start = Offset(0f, h * i / 5f),
                                end = Offset(w, h * i / 5f),
                                strokeWidth = 1f,
                            )
                        }

                        // Tokyo Bay glowing water zone (bottom-right)
                        val bayPath = Path().apply {
                            moveTo(w * 0.66f, h)
                            cubicTo(w * 0.72f, h * 0.80f, w * 0.84f, h * 0.72f, w, h * 0.64f)
                            lineTo(w, h)
                            close()
                        }
                        drawPath(bayPath, color = Color(0xFF1C1C1E))
                        drawPath(bayPath, color = Color(0xFF0A84FF).copy(alpha = 0.28f), style = Stroke(width = 2f))

                        // Subtle Sumida River line (east)
                        val riverPath = Path().apply {
                            moveTo(w * 0.88f, 0f)
                            cubicTo(w * 0.86f, h * 0.26f, w * 0.89f, h * 0.45f, w * 0.84f, h * 0.70f)
                        }
                        drawPath(riverPath, color = Color(0xFF0A84FF).copy(alpha = 0.55f), style = Stroke(width = 4f))

                        // Iconic Yamanote Line emerald loop
                        val yamanotePts = listOf(
                            Offset(w * 0.41f, h * 0.12f), // Ikebukuro
                            Offset(w * 0.34f, h * 0.34f), // Shinjuku
                            Offset(w * 0.31f, h * 0.48f), // Harajuku
                            Offset(w * 0.31f, h * 0.63f), // Shibuya
                            Offset(w * 0.47f, h * 0.70f), // Ebisu
                            Offset(w * 0.62f, h * 0.84f), // Shinagawa area
                            Offset(w * 0.76f, h * 0.43f), // Tokyo/Otemachi
                            Offset(w * 0.77f, h * 0.25f), // Akihabara
                        )
                        val loopPath = Path().apply {
                            moveTo(yamanotePts.first().x, yamanotePts.first().y)
                            for (idx in 1 until yamanotePts.size) {
                                lineTo(yamanotePts[idx].x, yamanotePts[idx].y)
                            }
                            close()
                        }
                        drawPath(loopPath, color = Color(0xFF30D158).copy(alpha = 0.22f), style = Stroke(width = 3.5f))

                        // Chuo Line horizontal west-east glow (Nakano -> Shinjuku -> Tokyo)
                        drawLine(
                            color = Color(0xFFFF9F0A).copy(alpha = 0.20f),
                            start = Offset(w * 0.05f, h * 0.29f),
                            end = Offset(w * 0.76f, h * 0.43f),
                            strokeWidth = 2.5f,
                        )
                    }

                    // Watermark labels
                    Text(
                        "山手线环线",
                        color = Color(0xFF30D158).copy(alpha = 0.35f),
                        fontSize = 11.sp,
                        modifier = Modifier.align(Alignment.TopCenter).padding(top = 6.dp),
                    )
                    Text(
                        "TOKYO BAY",
                        color = Color(0xFF64D2FF).copy(alpha = 0.28f),
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier.align(Alignment.BottomEnd).padding(end = 10.dp, bottom = 6.dp),
                    )

                    // Tappable Ward Pins
                    TOKYO_MAP_DISTRICTS.forEach { d ->
                        val isSel = selectedDistrict.id == d.id
                        val hasResidents = !residentsByDistrict[d.id].isNullOrEmpty()
                        val pinX = (mapW * d.xFrac - 34.dp).coerceIn(2.dp, mapW - 68.dp)
                        val pinY = (mapH * d.yFrac - 15.dp).coerceIn(2.dp, mapH - 30.dp)
                        Surface(
                            color = if (isSel) OffAccent.copy(alpha = 0.92f) else Color(0xDD1C1C1E),
                            shape = RoundedCornerShape(12.dp),
                            border = BorderStroke(
                                width = if (isSel) 1.4.dp else 0.8.dp,
                                color = if (isSel) Color.White else if (hasResidents) OffAccent.copy(alpha = 0.55f) else Color(0xFF38383A),
                            ),
                            modifier = Modifier
                                .offset(x = pinX, y = pinY)
                                .clickable {
                                    selectedDistrict = d
                                    draftLocation = d.spots.first()
                                },
                        ) {
                            Row(
                                modifier = Modifier.padding(horizontal = 6.dp, vertical = 3.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(3.dp),
                            ) {
                                Box(
                                    modifier = Modifier
                                        .size(5.5.dp)
                                        .clip(CircleShape)
                                        .background(
                                            when {
                                                isSel -> Color.White
                                                hasResidents -> OffAccent
                                                else -> Color(0xFF0A84FF)
                                            },
                                        ),
                                )
                                Text(
                                    d.label,
                                    color = if (isSel) Color.White else Color(0xFF0A84FF),
                                    fontSize = 11.sp,
                                    fontWeight = if (isSel) FontWeight.Bold else FontWeight.Medium,
                                    maxLines = 1,
                                    softWrap = false,
                                )
                            }
                        }
                    }
                }

                // Selected Ward Details + Resident Roster + Curated Sub-Venues
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .weight(1f, fill = false)
                        .verticalScroll(rememberScrollState()),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            "${selectedDistrict.label} · ${selectedDistrict.subLabel}",
                            color = OffGold,
                            fontSize = 14.sp,
                            fontWeight = FontWeight.Bold,
                        )
                        if (curResidents.isNotEmpty()) {
                            Text("点击头像可顺手勾选同行", color = OffSub, fontSize = 11.sp)
                        }
                    }

                    if (curResidents.isNotEmpty()) {
                        Row(
                            modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            curResidents.forEach { ch ->
                                val picked = selectedCharIds.contains(ch.id)
                                Surface(
                                    color = if (picked) OffAccent.copy(alpha = 0.25f) else OffCard,
                                    shape = RoundedCornerShape(14.dp),
                                    border = BorderStroke(1.dp, if (picked) OffAccent else OffBorder),
                                    modifier = Modifier.clickable { onToggleChar(ch.id) },
                                ) {
                                    Row(
                                        modifier = Modifier.padding(horizontal = 7.dp, vertical = 4.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                                    ) {
                                        CharacterAvatar(name = ch.name, avatarUrl = ch.avatarUrl, api = api, size = 18.dp)
                                        Text(
                                            ch.name,
                                            color = if (picked) Color.White else OffText,
                                            fontSize = 12.sp,
                                            fontWeight = if (picked) FontWeight.SemiBold else FontWeight.Normal,
                                        )
                                    }
                                }
                            }
                        }
                    }

                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        val spotOptions = remember(selectedDistrict, savedAddresses) {
                            val matchingSaved = savedAddresses.filter { addr ->
                                selectedDistrict.wardTokens.any { addr.contains(it) }
                            }
                            (matchingSaved + selectedDistrict.spots).distinct()
                        }
                        spotOptions.forEach { sp ->
                            val active = draftLocation == sp
                            Surface(
                                color = if (active) OffGold.copy(alpha = 0.22f) else OffCard,
                                shape = RoundedCornerShape(12.dp),
                                border = BorderStroke(1.dp, if (active) OffGold else OffBorder),
                                modifier = Modifier.clickable { draftLocation = sp },
                            ) {
                                Text(
                                    sp,
                                    color = if (active) OffGold else OffText,
                                    fontSize = 12.sp,
                                    modifier = Modifier.padding(horizontal = 9.dp, vertical = 5.dp),
                                )
                            }
                        }
                    }

                    OutlinedTextField(
                        value = draftLocation,
                        onValueChange = { draftLocation = it },
                        label = { Text("已选地点（支持直接修改房号或手动输入）", fontSize = 12.sp) },
                        singleLine = true,
                        colors = OutlinedTextFieldDefaults.colors(
                            focusedTextColor = Color.White,
                            unfocusedTextColor = OffText,
                            focusedBorderColor = OffAccent,
                            unfocusedBorderColor = OffBorder,
                            focusedLabelColor = OffAccent,
                            unfocusedLabelColor = OffSub,
                        ),
                        modifier = Modifier.fillMaxWidth(),
                    )
                }

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.End,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    TextButton(onClick = onDismiss) {
                        Text("取消", color = OffSub)
                    }
                    Spacer(Modifier.width(6.dp))
                    Button(
                        enabled = draftLocation.isNotBlank(),
                        colors = ButtonDefaults.buttonColors(containerColor = OffAccent),
                        onClick = { onConfirmLocation(draftLocation.trim()) },
                    ) {
                        Text("确认此地点", fontWeight = FontWeight.Bold)
                    }
                }
            }
        }
    }
}

// 光标前最近的「@」到光标之间没有空白时，返回 @ 后面已经输入的部分（可能是空串）；否则返回 null。
private fun activeMentionQuery(field: TextFieldValue): String? {
    if (!field.selection.collapsed) return null
    val cursor = field.selection.start.coerceIn(0, field.text.length)
    val head = field.text.substring(0, cursor)
    val at = maxOf(head.lastIndexOf('@'), head.lastIndexOf('＠'))
    if (at < 0) return null
    val query = head.substring(at + 1)
    if (query.length > 24 || query.any { it.isWhitespace() }) return null
    // 紧贴在字母数字后面的 @（比如邮箱）不算点名，规则和后端一致
    if (at > 0 && head[at - 1].let { it in 'a'..'z' || it in 'A'..'Z' || it in '0'..'9' || it == '_' || it == '.' }) return null
    return query
}

// 把光标前正在输入的「@xx」换成「@完整名字 」，光标落在空格后面。
private fun insertMention(field: TextFieldValue, name: String): TextFieldValue {
    val cursor = field.selection.start.coerceIn(0, field.text.length)
    val head = field.text.substring(0, cursor)
    val at = maxOf(head.lastIndexOf('@'), head.lastIndexOf('＠'))
    if (at < 0) return field
    val inserted = "@$name "
    return TextFieldValue(
        text = head.substring(0, at) + inserted + field.text.substring(cursor),
        selection = TextRange(at + inserted.length),
    )
}

// 输入「@」后在输入框上方弹出的选人面板：选中的角色只是被调阅档案，不会被强制叫到场。
@Composable
private fun OfflineMentionPicker(
    api: ApiClient,
    query: String,
    sceneIds: Set<String>,
    onPick: (CharacterProfile) -> Unit,
) {
    var pool by remember { mutableStateOf(api.cachedCharacters) }
    LaunchedEffect(Unit) {
        if (pool.isEmpty()) pool = runCatching { api.getCharacters() }.getOrDefault(emptyList())
    }
    val q = query.trim().lowercase(Locale.ROOT)
    val picks = remember(pool, q, sceneIds) {
        pool.asSequence()
            .filter { it.isEnabled && it.source != "ambient" }
            .filter { q.isEmpty() || it.name.lowercase(Locale.ROOT).contains(q) || it.englishName.lowercase(Locale.ROOT).contains(q) }
            .sortedBy { if (it.id in sceneIds) 0 else 1 }
            .take(8)
            .toList()
    }
    if (picks.isEmpty()) return
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp)
            .clip(RoundedCornerShape(16.dp))
            .background(Color(0xFF1C1C1E)),
    ) {
        Text(
            "@ 调阅档案：只载入对方的资料，不强制出场",
            color = OffSub,
            fontSize = 11.5.sp,
            modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp),
        )
        Column(Modifier.heightIn(max = 240.dp).verticalScroll(rememberScrollState())) {
            picks.forEach { ch ->
                Row(
                    modifier = Modifier.fillMaxWidth().clickable { onPick(ch) }.padding(horizontal = 14.dp, vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    CharacterAvatar(name = ch.name, avatarUrl = ch.avatarUrl, api = api, size = 28.dp)
                    Text(ch.name, color = Color.White, fontSize = 14.sp, modifier = Modifier.weight(1f))
                    if (ch.id in sceneIds) Text("在场", color = OffAccent, fontSize = 11.5.sp)
                }
            }
        }
    }
}

@Composable
private fun OfflineStageView(
    api: ApiClient,
    sessionId: String,
    detail: OfflineSessionDetail?,
    loading: Boolean,
    phase: OfflinePhase?,
    activeMediaRenders: Set<String>,
    onBack: () -> Unit,
    onOpenSettle: () -> Unit,
    onOpenLineChat: (String) -> Unit,
    onOpenCreatorProfile: (String) -> Unit = {},
    onOpenImage: (String, String) -> Unit,
    onToast: (String, String) -> Unit,
    onBackHome: () -> Unit,
) {
    var composerField by remember(sessionId) {
        val savedDraft = api.getOfflineDraft(sessionId)
        mutableStateOf(TextFieldValue(text = savedDraft, selection = TextRange(savedDraft.length)))
    }
    var optionsExpanded by remember { mutableStateOf(false) }

    val turns = detail?.turns.orEmpty()
    val session = detail?.session
    val sid = session?.id?.ifBlank { sessionId } ?: sessionId
    val draftMap by api.offlineDrafts.collectAsState()
    val syncedDraft = draftMap[sid].orEmpty()
    LaunchedEffect(sid, syncedDraft) {
        if (api.accountMode && composerField.text != syncedDraft) {
            composerField = TextFieldValue(text = syncedDraft, selection = TextRange(syncedDraft.length))
        }
    }
    val isActive = session?.status == "active"
    val sending = phase == OfflinePhase.GENERATING
    val canEdit = phase?.canEdit == true
    val canSettle = phase?.canSettle == true
    val latestActions = remember(turns) {
        turns.lastOrNull { it.role == "narrator" }?.actions.orEmpty()
    }

    val streamingText = detail?.streamingText.orEmpty()
    val streamingStatus = detail?.streamingStatus.orEmpty()
    val continueCount = detail?.continueCount ?: 0

    // Restore exact item index + pixel offset where the user last left off (stable across streaming -> saved turn!)
    val stageScope = rememberCoroutineScope()
    val detailLoaded = detail != null
    val savedPos = remember(sid, detailLoaded) {
        if (sid.isNotBlank() && detailLoaded) api.getOfflineScrollPosition(sid) else null
    }
    val listState = key(sid, detailLoaded) {
        val maxIdx = (turns.size - 1).coerceAtLeast(0)
        val defaultIdx = if (isActive) maxIdx else 0
        rememberLazyListState(
            initialFirstVisibleItemIndex = (savedPos?.first ?: defaultIdx).coerceIn(0, maxIdx),
            initialFirstVisibleItemScrollOffset = if (savedPos != null) savedPos.second.coerceAtLeast(0) else 0,
        )
    }

    LaunchedEffect(sid, detailLoaded, listState) {
        if (sid.isBlank() || !detailLoaded) return@LaunchedEffect
        snapshotFlow {
            Triple(
                listState.isScrollInProgress,
                listState.firstVisibleItemIndex,
                listState.firstVisibleItemScrollOffset,
            )
        }.collect { (scrolling, idx, off) ->
            if (scrolling && listState.layoutInfo.totalItemsCount > 0) {
                api.saveOfflineScrollPosition(sid, idx, off)
            }
        }
    }

    DisposableEffect(sid) {
        onDispose {
            api.flushOfflineScrollPrefs()
        }
    }

    var editingTurn by remember(sid) { mutableStateOf<OfflineTurn?>(null) }

    editingTurn?.let { targetTurn ->
        var editContent by remember(targetTurn.id) { mutableStateOf(targetTurn.content) }
        var busyAction by remember(targetTurn.id) { mutableStateOf(false) }
        val isUserTurn = targetTurn.role == "user"
        var editError by remember(targetTurn.id) { mutableStateOf<String?>(null) }

        fun changeTurn(action: suspend () -> Unit) {
            if (busyAction || !canEdit) return
            busyAction = true
            editError = null
            stageScope.launch {
                try {
                    action()
                    editingTurn = null
                } catch (e: kotlinx.coroutines.CancellationException) {
                    throw e
                } catch (e: Exception) {
                    editError = e.message ?: "操作失败，请稍后重试"
                    runCatching { api.getOfflineSessionDetail(sid) }.onSuccess { api.bumpVersion() }
                } finally {
                    busyAction = false
                }
            }
        }

        AlertDialog(
            onDismissRequest = { if (!busyAction) editingTurn = null },
            containerColor = OffCardElev,
            title = {
                Text(
                    if (isUserTurn) "编辑行动与对话" else "编辑剧情正文",
                    color = Color.White,
                    fontWeight = FontWeight.Bold,
                    fontSize = 16.sp,
                )
            },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    OutlinedTextField(
                        value = editContent,
                        onValueChange = { editContent = it },
                        readOnly = busyAction || !canEdit,
                        minLines = if (isUserTurn) 3 else 6,
                        maxLines = 12,
                        colors = OutlinedTextFieldDefaults.colors(
                            focusedTextColor = Color.White,
                            unfocusedTextColor = Color.White,
                            focusedBorderColor = OffAccent,
                            unfocusedBorderColor = OffBorder,
                            cursorColor = OffAccent,
                        ),
                        modifier = Modifier.fillMaxWidth(),
                    )
                    val issue = if (canEdit) editError else "场景状态已变化，暂时无法修改。可先复制上方文字。"
                    if (issue != null) Text(issue, color = OffGold, fontSize = 13.sp)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                        OutlinedButton(
                            enabled = !busyAction && canEdit,
                            border = BorderStroke(1.dp, OffBorder),
                            onClick = {
                                val curSid = session?.id ?: sessionId
                                val txt = editContent.trim()
                                if (isUserTurn && txt.isEmpty()) return@OutlinedButton
                                editingTurn = null
                                api.regenerateOfflineTurnInBackground(
                                    turnId = targetTurn.id,
                                    sessionId = curSid,
                                    content = if (isUserTurn) txt else null,
                                )
                            },
                            modifier = Modifier.weight(1f),
                        ) {
                            Text(
                                if (isUserTurn) "保存并重跑" else "重新生成本段",
                                color = OffGold,
                                fontSize = 12.sp,
                                fontWeight = FontWeight.SemiBold,
                            )
                        }
                        OutlinedButton(
                            enabled = !busyAction && canEdit,
                            border = BorderStroke(1.dp, Color(0xFFFF453A).copy(alpha = 0.5f)),
                            onClick = { changeTurn { api.deleteOfflineTurn(targetTurn.id, sid, cascade = true) } },
                            modifier = Modifier.weight(1f),
                        ) {
                            Text("删此段及后续", color = Color(0xFFFF453A), fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                        }
                    }
                    TextButton(
                        enabled = !busyAction && canEdit,
                        onClick = { changeTurn { api.deleteOfflineTurn(targetTurn.id, sid, cascade = false) } },
                        contentPadding = PaddingValues(horizontal = 4.dp, vertical = 0.dp),
                    ) {
                        Text("仅删除当前这一段", color = OffSub, fontSize = 12.sp)
                    }
                }
            },
            confirmButton = {
                Button(
                    enabled = !busyAction && canEdit && editContent.isNotBlank(),
                    colors = ButtonDefaults.buttonColors(containerColor = OffAccent),
                    onClick = { changeTurn { api.updateOfflineTurn(targetTurn.id, sid, editContent.trim()) } },
                ) { Text("保存修改", fontWeight = FontWeight.Bold) }
            },
            dismissButton = {
                TextButton(enabled = !busyAction, onClick = { editingTurn = null }) {
                    Text("取消", color = OffSub)
                }
            },
        )
    }

    fun stopGeneration() {
        val targetSid = session?.id?.ifBlank { sessionId } ?: sessionId
        api.stopOfflineGenerationInBackground(
            sessionId = targetSid,
            onRestoreInput = { text ->
                if (composerField.text.isBlank()) {
                    composerField = TextFieldValue(text = text, selection = TextRange(text.length))
                    api.setOfflineDraft(targetSid, text)
                }
            },
            onRemoved = onBack,
        )
    }

    fun submitInput(raw: String) {
        val text = raw.trim()
        val targetSid = session?.id?.ifBlank { sessionId } ?: sessionId
        if (text.isEmpty() || !canEdit) return
        val backup = composerField.text
        composerField = TextFieldValue("")
        api.setOfflineDraft(targetSid, "")
        optionsExpanded = false
        api.sendOfflineActInBackground(
            sessionId = targetSid,
            content = text,
            onErrorRestore = {
                if (composerField.text.isBlank()) {
                    val restored = backup.ifBlank { text }
                    composerField = TextFieldValue(text = restored, selection = TextRange(restored.length))
                    api.setOfflineDraft(targetSid, restored)
                }
            },
        )
        val submittedItemIdx = turns.size
        stageScope.launch {
            kotlinx.coroutines.delay(90)
            val total = listState.layoutInfo.totalItemsCount
            val targetIdx = submittedItemIdx.coerceIn(0, (total - 1).coerceAtLeast(0))
            if (total > 0) {
                listState.animateScrollToItem(targetIdx, 0)
                api.saveOfflineScrollPosition(targetSid, targetIdx, 0)
            }
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(OffBg)
            .statusBarsPadding()
            .imePadding(),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(start = 4.dp, end = 12.dp, top = 6.dp, bottom = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            IconButton(onClick = onBack) {
                Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "返回", tint = Color.White)
            }
            Column(modifier = Modifier.weight(1f).padding(horizontal = 4.dp)) {
                Text(
                    session?.title ?: "加载中",
                    color = Color.White,
                    fontWeight = FontWeight.Bold,
                    fontSize = 16.sp,
                    lineHeight = 21.sp,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                if (session != null) {
                    Text(
                        "${session.location} · ${detail.worldClock.dateStr} ${detail.worldClock.timeStr} · ${detail.worldClock.weather}",
                        color = OffSub,
                        fontSize = 12.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
            if (session != null && session.characters.size == 1) {
                val soloId = session.characters.first().id
                val hasPrivateLine = api.cachedCharacters.find { it.id == soloId }?.lineUnlocked == true
                if (hasPrivateLine) {
                    IconButton(onClick = { onOpenLineChat(soloId) }) {
                        Icon(Icons.Default.ChatBubbleOutline, contentDescription = "LINE", tint = AppColors.LineGreen, modifier = Modifier.size(21.dp))
                    }
                }
            }
            if (session != null) {
                Text(
                    when (phase) {
                        OfflinePhase.ARCHIVED -> "已结算"
                        OfflinePhase.SETTLING -> "结算中"
                        OfflinePhase.AWAITING_SETTLEMENT -> "继续结算"
                        else -> "结束"
                    },
                    color = if (canSettle) Color.White else OffSub,
                    fontSize = 13.sp,
                    fontWeight = FontWeight.Bold,
                    modifier = Modifier.clip(CircleShape)
                        .background(if (canSettle) OffAccent else Color(0xFF2C2C2E))
                        .clickable(enabled = canSettle) { onOpenSettle() }
                        .padding(horizontal = 14.dp, vertical = 8.dp),
                )
            }
        }

        if (session != null && session.characters.isNotEmpty()) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(Color(0xFF000000))
                    .horizontalScroll(rememberScrollState())
                    .padding(horizontal = 14.dp, vertical = 6.dp),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                val stageExpandingList by api.expandingCharacters.collectAsState()
                val stageExpandingIds = remember(stageExpandingList) { stageExpandingList.map { it.id }.toSet() }
                session.characters.forEach { p ->
                    val isPExpanding = stageExpandingIds.contains(p.id) || api.cachedCharacters.find { it.id == p.id }?.isExpanding == true
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        modifier = Modifier
                            .clip(RoundedCornerShape(14.dp))
                            .background(OffCard)
                            .clickable { onOpenCreatorProfile(p.id) }
                            .padding(horizontal = 8.dp, vertical = 4.dp),
                    ) {
                        CharacterAvatar(
                            name = p.name,
                            avatarUrl = p.avatarUrl,
                            api = api,
                            size = 22.dp,
                            onClick = { onOpenCreatorProfile(p.id) },
                        )
                        Text(p.name, color = Color.White, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                        Text(
                            if (isPExpanding) "资料更新中" else p.mood.ifBlank { "专注" },
                            color = if (isPExpanding) Color(0xFF64D2FF) else OffSub,
                            fontSize = 11.sp,
                        )
                    }
                }
            }
        }

        if (detail == null) {
            Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
                CircularProgressIndicator(color = OffAccent)
            }
        } else {
            val nextTurnIdx = (turns.lastOrNull()?.turnIndex ?: -1) + 1
            LazyColumn(
                state = listState,
                modifier = Modifier.weight(1f).fillMaxWidth(),
                contentPadding = PaddingValues(horizontal = 14.dp, vertical = 14.dp),
                verticalArrangement = Arrangement.spacedBy(14.dp),
            ) {
                items(turns, key = { "turn_${it.turnIndex}" }) { turn ->
                    val edit: (() -> Unit)? = if (canEdit) ({ editingTurn = turn }) else null
                    if (turn.role == "user") {
                        UserActionBubble(turn = turn, onEdit = edit)
                    } else {
                        val renderKey = "offline_${turn.id}"
                        NarratorEditorialCard(
                            api = api,
                            turn = turn,
                            isRendering = activeMediaRenders.contains(renderKey),
                            onRenderIllustration = {
                                val curSid = session?.id ?: return@NarratorEditorialCard
                                api.renderMediaInBackground(
                                    key = renderKey,
                                    appLabel = "线下世界",
                                    targetApp = "OFFLINE",
                                    charId = curSid,
                                ) {
                                    api.renderOfflineTurnIllustration(turn.id, curSid)
                                }
                            },
                            onOpenImage = onOpenImage,
                            onEdit = edit,
                        )
                    }
                }

                if (sending && streamingText.isNotBlank()) {
                    item(key = "turn_$nextTurnIdx") {
                        NarratorEditorialCard(
                            api = api,
                            turn = OfflineTurn(
                                id = "live_stream",
                                sessionId = session?.id.orEmpty(),
                                turnIndex = nextTurnIdx,
                                role = "narrator",
                                content = streamingText,
                                sceneTimeLabel = "",
                            ),
                            isRendering = false,
                            onRenderIllustration = {},
                            onOpenImage = onOpenImage,
                        )
                    }
                }

                if (sending) {
                    item(key = "offline_generating_footer") {
                        Row(
                            modifier = Modifier.fillMaxWidth().padding(vertical = 6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.Center,
                        ) {
                            CircularProgressIndicator(modifier = Modifier.size(14.dp), color = OffAccent, strokeWidth = 1.8.dp)
                            Spacer(Modifier.width(8.dp))
                            Text(
                                streamingStatus.ifBlank { if (continueCount > 0) "续写中" else "剧情生成中" },
                                color = OffSub,
                                fontSize = 13.sp,
                            )
                        }
                    }
                }

                if (!sending && detail?.lastError?.isNotBlank() == true) {
                    item(key = "offline_last_error") {
                        Text(
                            "生成中断：${detail.lastError}",
                            color = Color(0xFFFF453A),
                            fontSize = 13.sp,
                            textAlign = TextAlign.Center,
                            modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp),
                        )
                    }
                }

                if (!isActive && session?.sceneSummary?.isNotBlank() == true) {
                    item(key = "settled_summary_footer") {
                        Column(
                            modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(Color(0xFF1C1C1E))
                                .padding(14.dp),
                            verticalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            Text("本场回忆", color = OffSub, fontSize = 12.sp)
                            Text(session.sceneSummary, color = Color.White, fontSize = 14.sp, lineHeight = 22.sp)
                        }
                    }
                }
            }
        }

        if (canEdit && latestActions.isNotEmpty()) {
            Column(modifier = Modifier.fillMaxWidth()) {
                HorizontalDivider(color = OffBorder, thickness = 0.5.dp)
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable { optionsExpanded = !optionsExpanded }
                        .padding(horizontal = 18.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text("行动选项", color = OffSub, fontSize = 13.sp, modifier = Modifier.weight(1f))
                    Icon(
                        if (optionsExpanded) Icons.Default.KeyboardArrowDown else Icons.Default.KeyboardArrowUp,
                        contentDescription = if (optionsExpanded) "收起" else "展开",
                        tint = OffSub,
                        modifier = Modifier.size(20.dp),
                    )
                }
                AnimatedVisibility(visible = optionsExpanded) {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(max = 230.dp)
                            .verticalScroll(rememberScrollState())
                            .padding(start = 12.dp, end = 12.dp, bottom = 6.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        latestActions.forEachIndexed { number, opt ->
                            // Tap to send as written; the pencil puts it in the field for editing.
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(RoundedCornerShape(14.dp))
                                    .background(Color(0xFF1C1C1E))
                                    .clickable { submitInput(opt.text) }
                                    .padding(start = 12.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                Box(
                                    Modifier.size(22.dp).clip(CircleShape).background(Color(0xFF3A2430)),
                                    contentAlignment = Alignment.Center,
                                ) { Text("${number + 1}", color = Color(0xFFF2A7BB), fontSize = 12.sp, fontWeight = FontWeight.Bold) }
                                Text(
                                    opt.text,
                                    color = Color.White,
                                    fontSize = 14.sp,
                                    lineHeight = 20.sp,
                                    modifier = Modifier.weight(1f).padding(vertical = 11.dp),
                                )
                                IconButton(
                                    onClick = {
                                        composerField = TextFieldValue(text = opt.text, selection = TextRange(opt.text.length))
                                        api.setOfflineDraft(sid, opt.text)
                                        optionsExpanded = false
                                    },
                                    modifier = Modifier.size(42.dp),
                                ) {
                                    Icon(Icons.Default.Edit, contentDescription = "填入编辑", tint = OffSub, modifier = Modifier.size(16.dp))
                                }
                            }
                        }
                    }
                }
            }
        }

        if (phase == OfflinePhase.AWAITING_SETTLEMENT || phase == OfflinePhase.SETTLING) {
            Text(
                if (phase == OfflinePhase.SETTLING) "正在结算本场回忆，可以先去其他应用。"
                else "上次结算中断。点「继续结算」完成剩余内容，世界时间不会再次推进。",
                color = OffSub, fontSize = 13.sp, modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp),
            )
        }
        if (canEdit || sending) {
            val mentionQuery = if (sending) null else activeMentionQuery(composerField)
            if (mentionQuery != null) {
                OfflineMentionPicker(
                    api = api,
                    query = mentionQuery,
                    sceneIds = session?.characters.orEmpty().map { it.id }.toSet(),
                    onPick = { ch ->
                        val next = insertMention(composerField, ch.name)
                        composerField = next
                        api.setOfflineDraft(sid, next.text)
                    },
                )
            }
            Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
                verticalAlignment = Alignment.Bottom,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                androidx.compose.foundation.text.BasicTextField(
                    value = composerField,
                    onValueChange = {
                        composerField = it
                        api.setOfflineDraft(sid, it.text)
                    },
                    textStyle = LocalTextStyle.current.copy(color = Color.White, fontSize = 15.sp),
                    cursorBrush = SolidColor(OffAccent),
                    maxLines = 5,
                    decorationBox = { inner ->
                        Box(
                            Modifier.heightIn(min = 44.dp).clip(RoundedCornerShape(22.dp)).background(Color(0xFF1C1C1E))
                                .padding(horizontal = 16.dp, vertical = 11.dp),
                            contentAlignment = Alignment.CenterStart,
                        ) {
                            if (composerField.text.isEmpty()) {
                                Text(
                                    "说点什么，或写个动作",
                                    color = OffSub,
                                    fontSize = 15.sp,
                                )
                            }
                            inner()
                        }
                    },
                    modifier = Modifier.weight(1f),
                )
                val ready = !sending && composerField.text.isNotBlank()
                Box(
                    modifier = Modifier
                        .size(44.dp)
                        .clip(CircleShape)
                        .background(
                            when {
                                sending -> OffAccent
                                ready -> OffAccent
                                else -> Color(0xFF2C2C2E)
                            },
                        )
                        .clickable(enabled = ready || sending, onClickLabel = if (sending) "终止生成" else "发送") {
                            if (sending) stopGeneration() else submitInput(composerField.text)
                        },
                    contentAlignment = Alignment.Center,
                ) {
                    if (sending) {
                        Box(
                            modifier = Modifier
                                .size(14.dp)
                                .clip(RoundedCornerShape(3.dp))
                                .background(Color.White),
                        )
                    } else {
                        Icon(
                            Icons.AutoMirrored.Filled.Send,
                            contentDescription = "发送",
                            tint = if (ready) Color.White else OffSub,
                            modifier = Modifier.size(20.dp),
                        )
                    }
                }
            }
        }

        PhoneHomeGesturePill(lightTheme = false, onGoHome = onBackHome)
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun UserActionBubble(turn: OfflineTurn, onEdit: (() -> Unit)? = null) {
    Column(modifier = Modifier.fillMaxWidth(), horizontalAlignment = Alignment.End) {
        Text(
            turn.content,
            color = Color.White,
            fontSize = 15.sp,
            lineHeight = 22.sp,
            modifier = Modifier.widthIn(max = 300.dp)
                .clip(RoundedCornerShape(topStart = 18.dp, topEnd = 4.dp, bottomStart = 18.dp, bottomEnd = 18.dp))
                .background(Color(0xFF3A2430))
                .then(
                    if (onEdit != null) {
                        Modifier.combinedClickable(onClick = {}, onLongClick = onEdit)
                    } else {
                        Modifier
                    },
                )
                .padding(horizontal = 14.dp, vertical = 10.dp),
        )
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            modifier = Modifier.padding(top = 3.dp),
        ) {
            if (turn.sceneTimeLabel.isNotBlank()) {
                Text(turn.sceneTimeLabel, color = OffSub, fontSize = 11.sp)
            }
            if (onEdit != null) {
                Icon(
                    Icons.Default.Edit,
                    contentDescription = "编辑",
                    tint = OffSub.copy(alpha = 0.7f),
                    modifier = Modifier.size(13.dp).clickable { onEdit() },
                )
            }
        }
    }
}

/** One narrated scene, set as running text with a small time mark above it. */
@Composable
private fun NarratorEditorialCard(
    api: ApiClient,
    turn: OfflineTurn,
    isRendering: Boolean,
    onRenderIllustration: () -> Unit,
    onOpenImage: (String, String) -> Unit,
    onEdit: (() -> Unit)? = null,
) {
    val lines = remember(turn.content) {
        turn.content.split("\n").map { it.trim() }.filter { it.isNotEmpty() }
    }

    Column(modifier = Modifier.fillMaxWidth().padding(horizontal = 4.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        if (turn.sceneTimeLabel.isNotBlank() || onEdit != null) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.Center,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (turn.sceneTimeLabel.isNotBlank()) {
                    Text(
                        turn.sceneTimeLabel,
                        color = OffSub,
                        fontSize = 12.sp,
                        textAlign = TextAlign.Center,
                    )
                }
                if (onEdit != null && turn.id != "live_stream") {
                    Spacer(Modifier.width(6.dp))
                    Icon(
                        Icons.Default.Edit,
                        contentDescription = "编辑本段",
                        tint = OffSub.copy(alpha = 0.72f),
                        modifier = Modifier.size(14.dp).clickable { onEdit() },
                    )
                }
            }
        }

        lines.forEach { rawLine ->
            val thoughtMatch = INNER_THOUGHT_REGEX.matchEntire(rawLine)
            val sfxMatch = SFX_LINE_REGEX.matchEntire(rawLine)
            when {
                thoughtMatch != null -> {
                    val speaker = thoughtMatch.groupValues[1].trim()
                    val thought = thoughtMatch.groupValues[2].trim()
                    Column(modifier = Modifier.padding(horizontal = 14.dp)) {
                        Text("$speaker 的心声", color = OffSub, fontSize = 12.sp)
                        Text(
                            thought,
                            color = Color(0xFFF2A7BB),
                            fontSize = 15.sp,
                            fontStyle = FontStyle.Italic,
                            lineHeight = 24.sp,
                        )
                    }
                }

                sfxMatch != null -> {
                    Text(
                        sfxMatch.groupValues[1].trim(),
                        color = OffSub,
                        fontSize = 14.sp,
                        fontStyle = FontStyle.Italic,
                        textAlign = TextAlign.Center,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }

                else -> {
                    val annotated = remember(rawLine) { buildHighlightedNovelLine(rawLine) }
                    Text(annotated, fontSize = 16.sp, lineHeight = 28.sp)
                }
            }
        }

        if (turn.imageUrl.isNotBlank()) {
            AsyncImage(
                model = api.resolveMediaUrl(turn.imageUrl),
                contentDescription = "本幕插画",
                contentScale = ContentScale.Crop,
                modifier = Modifier
                    .fillMaxWidth()
                    .aspectRatio(16f / 9f)
                    .clip(RoundedCornerShape(14.dp))
                    .clickable {
                        onOpenImage(api.resolveMediaUrl(turn.imageUrl), "线下世界 · ${turn.sceneTimeLabel}")
                    },
            )
        } else if (turn.imageSceneTags.isNotBlank()) {
            Row(
                modifier = Modifier
                    .align(Alignment.CenterHorizontally)
                    .clip(CircleShape)
                    .background(Color(0xFF1C1C1E))
                    .clickable(enabled = !isRendering) { onRenderIllustration() }
                    .padding(horizontal = 16.dp, vertical = 9.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                if (isRendering) {
                    CircularProgressIndicator(modifier = Modifier.size(14.dp), color = OffAccent, strokeWidth = 1.8.dp)
                    Text("绘制中", color = OffSub, fontSize = 13.sp)
                } else {
                    Icon(Icons.Default.Image, contentDescription = null, tint = Color.White, modifier = Modifier.size(16.dp))
                    Text("查看插画", color = Color.White, fontSize = 13.sp)
                }
            }
        }
    }
}
