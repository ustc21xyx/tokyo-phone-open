package org.tokyophone.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import org.tokyophone.data.ApiClient
import org.tokyophone.model.WorldAgentMessage
import org.tokyophone.model.WorldAgentSessionSummary
import org.tokyophone.ui.components.AsyncImage

private val WaGroup = Color(0xFF1C1C1E)
private val WaField = Color(0xFF2C2C2E)
private val WaBlue = Color(0xFF0A84FF)
private val WaSub = Color(0xFF8E8E93)

private val MdTokenRegex = Regex("""(\*\*[^*\n]+?\*\*|`[^`\n]+?`)""")

internal fun renderAgentMarkdown(raw: String): AnnotatedString = buildAnnotatedString {
    val lines = raw.split("\n")
    lines.forEachIndexed { lineIdx, origLine ->
        val headerMatch = Regex("""^(#{1,3})\s+(.+)$""").matchEntire(origLine)
        val line = headerMatch?.groupValues?.get(2) ?: origLine
        val isHeader = headerMatch != null
        var cursor = 0
        for (m in MdTokenRegex.findAll(line)) {
            if (m.range.first > cursor) {
                val plain = line.substring(cursor, m.range.first)
                if (isHeader) {
                    withStyle(SpanStyle(fontWeight = FontWeight.Bold, color = Color.White)) { append(plain) }
                } else {
                    append(plain)
                }
            }
            val token = m.value
            if (token.startsWith("**") && token.endsWith("**") && token.length > 4) {
                withStyle(SpanStyle(fontWeight = FontWeight.Bold, color = Color.White)) {
                    append(token.substring(2, token.length - 2))
                }
            } else if (token.startsWith("`") && token.endsWith("`") && token.length > 2) {
                withStyle(SpanStyle(fontFamily = FontFamily.Monospace, color = Color(0xFF98C1FF), background = Color(0xFF2C2C2E))) {
                    append(" ${token.substring(1, token.length - 1)} ")
                }
            } else {
                append(token)
            }
            cursor = m.range.last + 1
        }
        if (cursor < line.length) {
            val tail = line.substring(cursor)
            if (isHeader) {
                withStyle(SpanStyle(fontWeight = FontWeight.Bold, color = Color.White)) { append(tail) }
            } else {
                append(tail)
            }
        }
        if (lineIdx < lines.lastIndex) append("\n")
    }
}

private val MdListRegex = Regex("""^(\s*)([-*+•]|\d{1,2}[.)])\s+(.+)$""")
private val MdRuleRegex = Regex("""^\s*([-*_])(\s*\1){2,}\s*$""")

internal sealed interface AgentMdBlock {
    data class Plain(val text: String) : AgentMdBlock
    data class ListItem(val level: Int, val marker: String, val text: String) : AgentMdBlock
    data object Rule : AgentMdBlock
}

internal fun splitAgentMarkdown(raw: String): List<AgentMdBlock> {
    val blocks = mutableListOf<AgentMdBlock>()
    val plain = mutableListOf<String>()
    fun flushPlain() {
        if (plain.isNotEmpty()) blocks += AgentMdBlock.Plain(plain.joinToString("\n"))
        plain.clear()
    }
    raw.split("\n").forEach { rawLine ->
        val line = rawLine.trimEnd()
        val isRule = MdRuleRegex.matches(line)
        val item = if (isRule) null else MdListRegex.matchEntire(line)
        val open = blocks.lastOrNull() as? AgentMdBlock.ListItem
        val indented = line.startsWith("  ") || line.startsWith("\t")
        if (isRule) {
            flushPlain()
            blocks += AgentMdBlock.Rule
        } else if (item != null) {
            flushPlain()
            val (indent, marker, text) = item.destructured
            val level = when {
                indent.length >= 6 -> 2
                indent.length >= 2 -> 1
                else -> 0
            }
            blocks += AgentMdBlock.ListItem(level, if (marker.first().isDigit()) marker else "•", text)
        } else if (open != null && indented && plain.all { it.isBlank() }) {
            // Indented text under a list item belongs to it, so every wrapped line stays aligned.
            val body = (listOf(open.text) + plain + line.trimStart()).joinToString("\n")
            blocks[blocks.lastIndex] = open.copy(text = body)
            plain.clear()
        } else {
            // Stray leading spaces would indent only the first visual line of a wrapped paragraph.
            plain += line.trimStart(' ', '\t')
        }
    }
    flushPlain()
    return blocks
}

@Composable
private fun AgentMarkdownText(raw: String, modifier: Modifier = Modifier) {
    val color = Color(0xFFE5E5EA)
    Column(modifier = modifier) {
        splitAgentMarkdown(raw).forEach { block ->
            when (block) {
                is AgentMdBlock.Plain ->
                    Text(renderAgentMarkdown(block.text), color = color, fontSize = 14.sp, lineHeight = 20.sp)
                AgentMdBlock.Rule ->
                    HorizontalDivider(color = Color(0xFF38383A), modifier = Modifier.padding(vertical = 8.dp))
                is AgentMdBlock.ListItem -> Row(
                    modifier = Modifier.padding(start = (block.level * 14).dp),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Text(block.marker, color = color, fontSize = 14.sp, lineHeight = 20.sp)
                    Text(renderAgentMarkdown(block.text), color = color, fontSize = 14.sp, lineHeight = 20.sp)
                }
            }
        }
    }
}

@Composable
internal fun WorldAgentTab(
    api: ApiClient,
    modifier: Modifier = Modifier,
    resetRequested: Boolean = false,
    onResetRequestHandled: () -> Unit = {},
    historyRequested: Boolean = false,
    onHistoryRequestHandled: () -> Unit = {},
    onOpenImage: (String, String) -> Unit,
    onWorldGenerated: () -> Unit,
    onToast: (String, String) -> Unit,
) {
    val scope = rememberCoroutineScope()
    val listState = rememberLazyListState()
    var history by remember { mutableStateOf(api.cachedWorldAgentHistory) }
    var historyReplaced by remember { mutableStateOf(false) }
    var loadingHistory by remember { mutableStateOf(api.cachedWorldAgentHistory.isEmpty()) }
    var input by remember { mutableStateOf("") }
    val turn by api.worldAgentTurn.collectAsState()
    val running = turn?.takeIf { it.isRunning }
    val sending = running != null
    val sendStatus = running?.status.orEmpty()
    val streamingText = running?.streamingText.orEmpty()
    // The server saves a turn only once it is complete, so until then show it from the app state.
    val messages = turn?.result ?: running?.let { it.priorMessages + it.userMessage } ?: history
    val reversedMessages = remember(messages) { messages.asReversed() }
    val build by api.worldAgentBuild.collectAsState()
    val executingId = build?.takeIf { it.isRunning }?.messageId
    val executeStatus = build?.status.orEmpty()
    val executedIds by api.executedWorldAgentIds.collectAsState()
    var showResetConfirm by remember { mutableStateOf(false) }
    var showHistoryDialog by remember { mutableStateOf(false) }
    var sessions by remember { mutableStateOf<List<WorldAgentSessionSummary>>(emptyList()) }
    var loadingSessions by remember { mutableStateOf(false) }
    var switchingSession by remember { mutableStateOf(false) }
    var confirmDeleteSid by remember { mutableStateOf<String?>(null) }
    var editingMsg by remember { mutableStateOf<WorldAgentMessage?>(null) }
    var rollingBack by remember { mutableStateOf(false) }

    LaunchedEffect(Unit) {
        if (history.isEmpty()) loadingHistory = true
        runCatching {
            val (_, list) = api.getWorldAgentHistory()
            // A reply that finished while this request was in flight is newer than its answer.
            if (!historyReplaced) history = list
        }.onFailure {
            if (history.isEmpty()) onToast("加载失败", it.message ?: "无法获取 AI 编剧对话记录")
        }
        loadingHistory = false
    }

    LaunchedEffect(turn?.userMessage?.id, turn?.isRunning) {
        val done = turn ?: return@LaunchedEffect
        if (done.isRunning) return@LaunchedEffect
        if (done.result != null) {
            history = done.result
            api.cachedWorldAgentHistory = done.result
            historyReplaced = true
        } else if (done.cancelled) {
            if (input.isBlank()) input = done.draft
            onToast("AI 编剧", "已终止生成")
        } else {
            if (input.isBlank()) input = done.draft
            onToast("发送失败", done.error ?: "请求失败")
        }
        api.finishWorldAgentTurn(done)
    }

    LaunchedEffect(build?.messageId, build?.isRunning) {
        val done = build ?: return@LaunchedEffect
        if (done.isRunning) return@LaunchedEffect
        val res = done.result
        if (res != null) {
            val fCnt = res.optJSONArray("created_females")?.length() ?: 0
            val mCnt = res.optJSONArray("created_males")?.length() ?: 0
            val uCnt = res.optJSONArray("updated_characters")?.length() ?: 0
            val failCnt = res.optJSONArray("failed")?.length() ?: 0
            onWorldGenerated()
            val parts = buildList {
                if (fCnt > 0) add("新建女角色 ${fCnt} 位")
                if (mCnt > 0) add("新建男联系人 ${mCnt} 位")
                if (uCnt > 0) add("修改已有角色 ${uCnt} 位")
                if (failCnt > 0) add("${failCnt} 项失败")
            }
            onToast("方案已执行", if (parts.isEmpty()) "世界设定已更新" else parts.joinToString("、"))
        } else {
            onToast("执行失败", done.error ?: "执行方案失败")
        }
        api.finishWorldAgentBuild(done)
    }

    // reverseLayout = true 天然锚定在底部 (index=0, offset=0)；往上翻超过一定距离时显示右下角「回到底部」按钮。
    val showJumpToBottom by remember {
        derivedStateOf {
            listState.canScrollBackward &&
                (listState.firstVisibleItemIndex > 1 || listState.firstVisibleItemScrollOffset > 140)
        }
    }

    LaunchedEffect(resetRequested) {
        if (resetRequested) {
            if (sending || rollingBack || executingId != null) {
                onToast("AI 编剧", "当前任务完成后才能开启新对话")
            } else if (messages.isNotEmpty()) {
                showResetConfirm = true
            } else {
                onToast("AI 编剧", "当前已是空白新对话")
            }
            onResetRequestHandled()
        }
    }

    LaunchedEffect(historyRequested) {
        if (historyRequested) {
            confirmDeleteSid = null
            showHistoryDialog = true
            loadingSessions = true
            runCatching {
                val (_, list) = api.getWorldAgentSessions()
                sessions = list
            }.onFailure {
                onToast("加载失败", it.message ?: "无法读取历史对话列表")
            }
            loadingSessions = false
            onHistoryRequestHandled()
        }
    }

    fun doSend(text: String, truncateFromMsgId: String = "") {
        val clean = text.trim()
        if (clean.isEmpty() || sending || rollingBack) return
        if (truncateFromMsgId.isBlank()) input = ""
        val keptPrefix = if (truncateFromMsgId.isNotBlank()) {
            val idx = messages.indexOfFirst { it.id == truncateFromMsgId }
            if (idx >= 0) messages.subList(0, idx) else messages
        } else messages
        api.startWorldAgentTurn(clean, truncateFromMsgId, keptPrefix)
        scope.launch { runCatching { listState.scrollToItem(0, 0) } }
    }

    Column(modifier = modifier) {
        if (loadingHistory && !sending && messages.isEmpty()) {
            Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
                CircularProgressIndicator(color = WaBlue, modifier = Modifier.size(28.dp), strokeWidth = 2.5.dp)
            }
        } else {
            Box(Modifier.weight(1f).fillMaxWidth()) {
                LazyColumn(
                    state = listState,
                    reverseLayout = true,
                    modifier = Modifier.fillMaxSize().padding(horizontal = 16.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp, Alignment.Bottom),
                    contentPadding = PaddingValues(top = 8.dp, bottom = 6.dp),
                ) {
                    item(key = "bottom") { Spacer(Modifier.height(1.dp)) }
                    if (sending) {
                        item(key = "streaming") {
                            Column(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalAlignment = Alignment.Start,
                                verticalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                if (streamingText.isNotBlank()) {
                                    Surface(
                                        color = WaGroup,
                                        shape = RoundedCornerShape(topStart = 16.dp, topEnd = 16.dp, bottomStart = 4.dp, bottomEnd = 16.dp),
                                        modifier = Modifier.widthIn(max = 640.dp).fillMaxWidth(),
                                    ) {
                                        AgentMarkdownText(streamingText, Modifier.padding(horizontal = 12.dp, vertical = 9.dp))
                                    }
                                }
                                if (streamingText.isBlank() || sendStatus.isNotBlank()) {
                                    Surface(color = WaGroup, shape = RoundedCornerShape(14.dp), modifier = Modifier.widthIn(max = 320.dp)) {
                                        Row(modifier = Modifier.padding(horizontal = 12.dp, vertical = 9.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                            CircularProgressIndicator(color = WaBlue, modifier = Modifier.size(14.dp), strokeWidth = 2.dp)
                                            Text(sendStatus.ifBlank { "AI 编剧思考中..." }, color = Color(0xFFD1D1D6), fontSize = 13.sp)
                                        }
                                    }
                                }
                            }
                        }
                    }
                    itemsIndexed(reversedMessages, key = { _, it -> it.id }) { revIdx, msg ->
                        val chronoIdx = messages.lastIndex - revIdx
                        val canAct = !sending && !rollingBack && executingId == null && !msg.id.startsWith("temp_")
                        val prevUserMsg = if (msg.role != "user" && chronoIdx > 0) {
                            messages.subList(0, chronoIdx).lastOrNull { it.role == "user" && !it.id.startsWith("temp_") }
                        } else null
                        WorldAgentMessageItem(
                            api = api,
                            msg = msg,
                            isExecuting = executingId == msg.id,
                            anyExecuting = executingId != null,
                            executeStatus = if (executingId == msg.id) executeStatus else "",
                            alreadyExecuted = msg.id in executedIds,
                            onOpenImage = onOpenImage,
                            onEditUserMessage = if (msg.role == "user" && canAct) ({ editingMsg = msg }) else null,
                            onRegenerateReply = if (prevUserMsg != null && canAct) ({ doSend(prevUserMsg.content, truncateFromMsgId = prevUserMsg.id) }) else null,
                            onConfirmBlueprint = { api.startWorldAgentBuild(msg.id, msg.blueprintJson) },
                        )
                    }
                    if (messages.isEmpty()) {
                        item(key = "welcome") { WorldAgentWelcomeCard(onPickPrompt = { doSend(it) }) }
                    }
                }

                if (showJumpToBottom) {
                    Surface(
                        color = Color(0xEB2C2C2E),
                        shape = CircleShape,
                        border = BorderStroke(0.6.dp, Color(0xFF48484A)),
                        shadowElevation = 4.dp,
                        modifier = Modifier
                            .align(Alignment.BottomEnd)
                            .padding(end = 20.dp, bottom = 10.dp)
                            .size(38.dp)
                            .clip(CircleShape)
                            .clickable {
                                scope.launch { runCatching { listState.scrollToItem(0, 0) } }
                            },
                    ) {
                        Box(contentAlignment = Alignment.Center) {
                            Icon(
                                Icons.Default.KeyboardArrowDown,
                                contentDescription = "回到底部",
                                tint = WaBlue,
                                modifier = Modifier.size(22.dp),
                            )
                        }
                    }
                }
            }
        }
        Row(modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp), verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Surface(color = WaGroup, shape = RoundedCornerShape(20.dp), border = BorderStroke(0.5.dp, Color(0xFF38383A)), modifier = Modifier.weight(1f)) {
                BasicTextField(
                    value = input,
                    onValueChange = { input = it },
                    textStyle = LocalTextStyle.current.copy(color = Color.White, fontSize = 14.sp, lineHeight = 20.sp),
                    cursorBrush = SolidColor(WaBlue),
                    maxLines = 5,
                    decorationBox = { inner ->
                        Box(modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp)) {
                            if (input.isEmpty()) Text("聊新角色、改设定、出图看皮…", color = WaSub, fontSize = 14.sp, lineHeight = 20.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            inner()
                        }
                    },
                )
            }
            val canSend = input.isNotBlank() && !sending && !rollingBack
            Surface(
                color = when {
                    sending -> Color(0xFFFF453A)
                    canSend -> WaBlue
                    else -> WaField
                },
                shape = CircleShape,
                modifier = Modifier
                    .size(40.dp)
                    .clickable(enabled = sending || canSend, onClickLabel = if (sending) "终止生成" else "发送") {
                        if (sending) api.stopWorldAgentTurn() else doSend(input)
                    },
            ) {
                Box(contentAlignment = Alignment.Center) {
                    if (sending) {
                        Box(
                            modifier = Modifier
                                .size(13.dp)
                                .clip(RoundedCornerShape(3.dp))
                                .background(Color.White),
                        )
                    } else {
                        Icon(Icons.AutoMirrored.Filled.Send, contentDescription = "发送", tint = if (canSend) Color.White else WaSub, modifier = Modifier.size(18.dp))
                    }
                }
            }
        }
    }

    editingMsg?.let { targetMsg ->
        var editTxt by remember(targetMsg.id) { mutableStateOf(targetMsg.content) }
        AlertDialog(
            onDismissRequest = { if (!rollingBack) editingMsg = null },
            containerColor = WaGroup,
            title = { Text("编辑并回退消息", color = Color.White, fontWeight = FontWeight.SemiBold, fontSize = 16.sp) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    OutlinedTextField(
                        value = editTxt,
                        onValueChange = { editTxt = it },
                        minLines = 2,
                        maxLines = 8,
                        colors = OutlinedTextFieldDefaults.colors(
                            focusedTextColor = Color.White,
                            unfocusedTextColor = Color.White,
                            focusedBorderColor = WaBlue,
                            unfocusedBorderColor = Color(0xFF48484A),
                            cursorColor = WaBlue,
                        ),
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Text(
                        "将撤回此条及之后的对话记录，保留此前轮次的前缀缓存。",
                        color = WaSub,
                        fontSize = 12.sp,
                        lineHeight = 16.sp,
                    )
                    TextButton(
                        enabled = !rollingBack,
                        onClick = {
                            val draft = editTxt
                            rollingBack = true
                            scope.launch {
                                runCatching {
                                    history = api.rollbackWorldAgentTo(targetMsg.id)
                                    input = draft
                                    editingMsg = null
                                    listState.scrollToItem(0, 0)
                                }.onFailure { onToast("撤回失败", it.message ?: "请稍后重试") }
                                rollingBack = false
                            }
                        },
                        contentPadding = PaddingValues(horizontal = 2.dp, vertical = 0.dp),
                    ) {
                        Text("仅撤回到输入框（暂不发送）", color = Color(0xFFFF9F0A), fontSize = 13.sp)
                    }
                }
            },
            confirmButton = {
                TextButton(
                    enabled = !rollingBack && editTxt.isNotBlank(),
                    onClick = {
                        val nextText = editTxt.trim()
                        val mid = targetMsg.id
                        editingMsg = null
                        doSend(nextText, truncateFromMsgId = mid)
                    },
                ) {
                    Text("修改并重发", color = WaBlue, fontWeight = FontWeight.SemiBold)
                }
            },
            dismissButton = {
                TextButton(enabled = !rollingBack, onClick = { editingMsg = null }) {
                    Text("取消", color = WaSub)
                }
            },
        )
    }

    if (showResetConfirm) {
        AlertDialog(
            onDismissRequest = { showResetConfirm = false },
            containerColor = WaGroup,
            title = { Text("开启新对话？", color = Color.White) },
            text = { Text("将开启一段新的 AI 编剧对话并刷新世界快照（当前对话会自动保留在「历史」中，可随时切回，也不会删除已生成的角色）。", color = Color(0xFFD1D1D6)) },
            confirmButton = {
                TextButton(onClick = {
                    showResetConfirm = false
                    scope.launch {
                        runCatching {
                            api.resetWorldAgent()
                            history = emptyList()
                            api.executedWorldAgentIds.value = emptySet()
                            onToast("已开启新对话", "旧对话已自动保存在右上角「历史」中")
                        }.onFailure { onToast("重置失败", it.message ?: "请稍后重试") }
                    }
                }) { Text("确定", color = Color(0xFFFF453A)) }
            },
            dismissButton = { TextButton(onClick = { showResetConfirm = false }) { Text("取消", color = WaSub) } },
        )
    }

    if (showHistoryDialog) {
        val timeFmt = remember { SimpleDateFormat("MM-dd HH:mm", Locale.getDefault()) }
        val busy = sending || rollingBack || executingId != null || switchingSession
        AlertDialog(
            onDismissRequest = { if (!switchingSession) showHistoryDialog = false },
            containerColor = WaGroup,
            title = {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Text("AI 编剧历史对话", color = Color.White, fontWeight = FontWeight.SemiBold, fontSize = 17.sp)
                    if (sessions.isNotEmpty()) {
                        Text("${sessions.size} 段", color = WaSub, fontSize = 13.sp)
                    }
                }
            },
            text = {
                if (loadingSessions) {
                    Box(
                        modifier = Modifier.fillMaxWidth().height(160.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        CircularProgressIndicator(color = WaBlue, modifier = Modifier.size(26.dp), strokeWidth = 2.4.dp)
                    }
                } else if (sessions.isEmpty()) {
                    Box(
                        modifier = Modifier.fillMaxWidth().padding(vertical = 28.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text("暂无已保存的历史对话", color = WaSub, fontSize = 14.sp)
                    }
                } else {
                    LazyColumn(
                        modifier = Modifier.fillMaxWidth().heightIn(max = 420.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        items(sessions, key = { it.sessionId }) { item ->
                            val isConfirmingDel = confirmDeleteSid == item.sessionId
                            val timeLabel = if (item.updatedAt > 0L) timeFmt.format(Date(item.updatedAt)) else ""
                            Surface(
                                color = if (item.isActive) Color(0xFF263345) else WaField,
                                shape = RoundedCornerShape(12.dp),
                                border = BorderStroke(
                                    width = 0.7.dp,
                                    color = if (item.isActive) WaBlue.copy(alpha = 0.75f) else Color(0xFF3A3A3C),
                                ),
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(RoundedCornerShape(12.dp))
                                    .clickable(enabled = !busy) {
                                        if (isConfirmingDel) {
                                            confirmDeleteSid = null
                                            return@clickable
                                        }
                                        if (item.isActive && messages.isNotEmpty()) {
                                            showHistoryDialog = false
                                            return@clickable
                                        }
                                        switchingSession = true
                                        scope.launch {
                                            runCatching {
                                                val list = api.switchWorldAgentSession(item.sessionId)
                                                history = list
                                                historyReplaced = true
                                                input = ""
                                                showHistoryDialog = false
                                                listState.scrollToItem(0, 0)
                                                onToast("已切换对话", item.title)
                                            }.onFailure {
                                                onToast("切换失败", it.message ?: "请稍后重试")
                                            }
                                            switchingSession = false
                                        }
                                    },
                            ) {
                                Column(
                                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
                                    verticalArrangement = Arrangement.spacedBy(5.dp),
                                ) {
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                                    ) {
                                        if (item.isActive) {
                                            Surface(
                                                color = WaBlue.copy(alpha = 0.22f),
                                                shape = RoundedCornerShape(5.dp),
                                            ) {
                                                Text(
                                                    "当前",
                                                    color = WaBlue,
                                                    fontSize = 11.sp,
                                                    fontWeight = FontWeight.SemiBold,
                                                    modifier = Modifier.padding(horizontal = 5.dp, vertical = 1.dp),
                                                )
                                            }
                                        }
                                        Text(
                                            item.title,
                                            color = Color.White,
                                            fontSize = 14.sp,
                                            fontWeight = FontWeight.SemiBold,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                            modifier = Modifier.weight(1f),
                                        )
                                        if (isConfirmingDel) {
                                            Surface(
                                                color = Color(0xFFFF453A),
                                                shape = RoundedCornerShape(6.dp),
                                                modifier = Modifier
                                                    .clip(RoundedCornerShape(6.dp))
                                                    .clickable(enabled = !busy) {
                                                        val wasActive = item.isActive
                                                        switchingSession = true
                                                        scope.launch {
                                                            runCatching {
                                                                val (_, nextList) = api.deleteWorldAgentSession(item.sessionId)
                                                                sessions = nextList
                                                                confirmDeleteSid = null
                                                                if (wasActive) {
                                                                    history = emptyList()
                                                                    api.executedWorldAgentIds.value = emptySet()
                                                                }
                                                            }.onFailure {
                                                                onToast("删除失败", it.message ?: "请稍后重试")
                                                            }
                                                            switchingSession = false
                                                        }
                                                    },
                                            ) {
                                                Text(
                                                    "确认删除",
                                                    color = Color.White,
                                                    fontSize = 11.sp,
                                                    fontWeight = FontWeight.SemiBold,
                                                    modifier = Modifier.padding(horizontal = 7.dp, vertical = 3.dp),
                                                )
                                            }
                                        } else {
                                            Icon(
                                                Icons.Default.Delete,
                                                contentDescription = "删除此对话",
                                                tint = WaSub,
                                                modifier = Modifier
                                                    .size(18.dp)
                                                    .clickable(enabled = !busy) { confirmDeleteSid = item.sessionId },
                                            )
                                        }
                                    }
                                    if (item.preview.isNotBlank()) {
                                        Text(
                                            item.preview,
                                            color = Color(0xFFC7C7CC),
                                            fontSize = 12.sp,
                                            lineHeight = 16.sp,
                                            maxLines = 2,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                    }
                                    Text(
                                        buildString {
                                            append("${item.messageCount} 条消息")
                                            if (timeLabel.isNotBlank()) append(" · $timeLabel")
                                        },
                                        color = WaSub,
                                        fontSize = 11.sp,
                                    )
                                }
                            }
                        }
                    }
                }
            },
            confirmButton = {
                TextButton(enabled = !switchingSession, onClick = { showHistoryDialog = false }) {
                    Text("关闭", color = WaBlue)
                }
            },
        )
    }
}

@Composable
private fun WorldAgentWelcomeCard(onPickPrompt: (String) -> Unit) {
    Surface(color = WaGroup, shape = RoundedCornerShape(14.dp), border = BorderStroke(0.5.dp, Color(0xFF38383A)), modifier = Modifier.fillMaxWidth()) {
        Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("怎么用 AI 编剧？", color = Color.White, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
            Text(
                "1. 聊你想追加的新角色、关系网与背景，或直接让它修改已有角色的设定、关系与感情状态。\n2. 选皮时可以让它直接出图“看皮”，确认风格后再拍板；发过的消息可随时长按或点铅笔编辑回退。\n3. 聊定后让它输出最终方案，点确认即可并行交给 Pro 模型建档或批量落盘修改。",
                color = Color(0xFFD1D1D6), fontSize = 13.sp, lineHeight = 19.sp,
            )
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                listOf("我想先聊聊新角色和选皮", "帮我调整已有角色的设定与关系").forEach { hint ->
                    Surface(color = WaField, shape = RoundedCornerShape(10.dp), modifier = Modifier.weight(1f).clickable { onPickPrompt(hint) }) {
                        Text(hint, color = WaBlue, fontSize = 12.sp, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp))
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun WorldAgentMessageItem(
    api: ApiClient,
    msg: WorldAgentMessage,
    isExecuting: Boolean,
    anyExecuting: Boolean,
    executeStatus: String,
    alreadyExecuted: Boolean,
    onOpenImage: (String, String) -> Unit,
    onEditUserMessage: (() -> Unit)? = null,
    onRegenerateReply: (() -> Unit)? = null,
    onConfirmBlueprint: () -> Unit,
) {
    val isUser = msg.role == "user"
    Column(
        modifier = Modifier.fillMaxWidth(),
        horizontalAlignment = if (isUser) Alignment.End else Alignment.Start,
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        if (msg.content.isNotBlank()) {
            val bubbleShape = RoundedCornerShape(topStart = 16.dp, topEnd = 16.dp, bottomStart = if (isUser) 16.dp else 4.dp, bottomEnd = if (isUser) 4.dp else 16.dp)
            Surface(
                color = if (isUser) WaBlue else WaGroup,
                shape = bubbleShape,
                modifier = Modifier
                    .then(if (isUser) Modifier.widthIn(max = 310.dp) else Modifier.widthIn(max = 640.dp).fillMaxWidth())
                    .clip(bubbleShape)
                    .then(
                        if (isUser && onEditUserMessage != null) {
                            Modifier.combinedClickable(onClick = {}, onLongClick = onEditUserMessage)
                        } else if (!isUser && onRegenerateReply != null) {
                            Modifier.combinedClickable(onClick = {}, onLongClick = onRegenerateReply)
                        } else {
                            Modifier
                        }
                    ),
            ) {
                if (isUser) {
                    Text(msg.content, color = Color.White, fontSize = 14.sp, lineHeight = 20.sp, modifier = Modifier.padding(horizontal = 12.dp, vertical = 9.dp))
                } else {
                    AgentMarkdownText(msg.content, Modifier.padding(horizontal = 12.dp, vertical = 9.dp))
                }
            }
        }
        if (isUser && onEditUserMessage != null) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(3.dp),
                modifier = Modifier
                    .clip(RoundedCornerShape(6.dp))
                    .clickable { onEditUserMessage() }
                    .padding(horizontal = 4.dp, vertical = 2.dp),
            ) {
                Icon(Icons.Default.Edit, contentDescription = "编辑回退", tint = WaSub.copy(alpha = 0.8f), modifier = Modifier.size(12.dp))
                Text("编辑/回退", color = WaSub.copy(alpha = 0.85f), fontSize = 11.sp)
            }
        }
        if (!isUser && msg.previews.isNotEmpty()) {
            LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                items(msg.previews) { prev ->
                    val resolved = if (prev.imageUrl.isNotBlank()) api.resolveMediaUrl(prev.imageUrl) else ""
                    Surface(
                        color = WaGroup,
                        shape = RoundedCornerShape(12.dp),
                        border = BorderStroke(0.5.dp, Color(0xFF38383A)),
                        modifier = Modifier.width(126.dp).clickable(enabled = resolved.isNotBlank()) {
                            onOpenImage(resolved, prev.label.ifBlank { prev.tag })
                        },
                    ) {
                        Column {
                            Box(modifier = Modifier.fillMaxWidth().height(166.dp).background(WaField), contentAlignment = Alignment.Center) {
                                if (resolved.isNotBlank()) {
                                    AsyncImage(model = resolved, contentDescription = prev.label, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
                                } else {
                                    Text(prev.error.ifBlank { "生成失败" }, color = Color(0xFFFF453A), fontSize = 11.sp, modifier = Modifier.padding(8.dp))
                                }
                            }
                            Column(modifier = Modifier.padding(horizontal = 8.dp, vertical = 6.dp)) {
                                Text(prev.label.ifBlank { prev.tag }, color = Color.White, fontSize = 12.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                if (prev.tag.isNotBlank()) {
                                    Text(prev.tag, color = WaSub, fontSize = 10.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                }
                            }
                        }
                    }
                }
            }
        }
        val bp = if (!isUser) msg.blueprintObj else null
        if (bp != null) {
            WorldBlueprintCard(
                bp = bp,
                isExecuting = isExecuting,
                anyExecuting = anyExecuting,
                executeStatus = executeStatus,
                alreadyExecuted = alreadyExecuted,
                onConfirm = onConfirmBlueprint,
            )
        }
        if (!isUser && onRegenerateReply != null) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(3.dp),
                modifier = Modifier
                    .clip(RoundedCornerShape(6.dp))
                    .clickable { onRegenerateReply() }
                    .padding(horizontal = 4.dp, vertical = 2.dp),
            ) {
                Icon(Icons.Default.Refresh, contentDescription = "重新生成", tint = WaSub.copy(alpha = 0.8f), modifier = Modifier.size(12.dp))
                Text("重新生成", color = WaSub.copy(alpha = 0.85f), fontSize = 11.sp)
            }
        }
    }
}

@Composable
private fun WorldBlueprintCard(
    bp: JSONObject,
    isExecuting: Boolean,
    anyExecuting: Boolean,
    executeStatus: String,
    alreadyExecuted: Boolean,
    onConfirm: () -> Unit,
) {
    val title = bp.optString("title", "编剧方案").ifBlank { "编剧方案" }
    val worldBible = bp.optString("world_bible", "")
    val clockObj = bp.optJSONObject("world_clock")
    val worldExtra = bp.optString("world_extra", "")
    val userProfile = bp.optJSONObject("user_profile")
    val females = bp.optJSONArray("female_characters")
    val males = bp.optJSONArray("male_characters")
    val updates = bp.optJSONArray("character_updates")
    val fCount = females?.length() ?: 0
    val mCount = males?.length() ?: 0
    val uCount = updates?.length() ?: 0
    val badgeText = buildList {
        if (fCount > 0) add("新建女 ${fCount}")
        if (mCount > 0) add("新建男 ${mCount}")
        if (uCount > 0) add("改设 ${uCount}")
    }.joinToString(" · ").ifBlank { "世界设定" }
    var expanded by rememberSaveable { mutableStateOf(false) }
    fun lines(collapsed: Int) = if (expanded) Int.MAX_VALUE else collapsed

    Surface(color = Color(0xFF151C28), shape = RoundedCornerShape(14.dp), border = BorderStroke(1.dp, WaBlue.copy(alpha = 0.65f)), modifier = Modifier.fillMaxWidth()) {
        Column(modifier = Modifier.clickable { expanded = !expanded }.padding(13.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                Text("方案 · $title", color = Color.White, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                Text(badgeText, color = WaBlue, fontSize = 12.sp, fontWeight = FontWeight.Medium)
            }
            Text(if (expanded) "收起 ▴" else "点开看完整方案 ▾", color = WaBlue, fontSize = 12.sp)
            if (worldBible.isNotBlank()) {
                Text(worldBible, color = Color(0xFFD1D1D6), fontSize = 12.sp, lineHeight = 17.sp, maxLines = lines(6), overflow = TextOverflow.Ellipsis)
            }
            val optLines = buildList {
                if (clockObj != null) {
                    val s = listOf(clockObj.optString("iso", ""), clockObj.optString("date", ""), clockObj.optString("time", ""), clockObj.optString("weather", "")).filter { it.isNotBlank() }.joinToString(" · ")
                    if (s.isNotBlank()) add("开局时间：$s")
                }
                if (worldExtra.isNotBlank()) add("世界观补充：${if (expanded) worldExtra else worldExtra.take(48)}")
                if (userProfile != null) {
                    val fields = listOf("name", "ward") + if (expanded) listOf("bio") else emptyList()
                    val s = fields.map { userProfile.optString(it, "") }.filter { it.isNotBlank() }.joinToString(" / ")
                    if (s.isNotBlank()) add("主角设定：$s")
                }
            }
            if (optLines.isNotEmpty()) {
                Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    optLines.forEach { Text(it, color = Color(0xFF98C1FF), fontSize = 11.sp, maxLines = lines(1), overflow = TextOverflow.Ellipsis) }
                }
            }
            if (updates != null && uCount > 0) {
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text("待修改的已有角色", color = WaSub, fontSize = 11.sp)
                    for (i in 0 until uCount) {
                        val u = updates.optJSONObject(i) ?: continue
                        val name = u.optString("name", "").ifBlank { u.optString("character_id", "已有角色") }
                        val summary = u.optString("summary", "更新角色设定")
                        Surface(color = WaGroup, shape = RoundedCornerShape(8.dp), modifier = Modifier.fillMaxWidth()) {
                            Column(modifier = Modifier.padding(horizontal = 9.dp, vertical = 6.dp)) {
                                Text(name, color = Color(0xFFFFD60A), fontSize = 13.sp, fontWeight = FontWeight.Medium)
                                if (summary.isNotBlank()) Text(summary, color = Color(0xFFAEAEB2), fontSize = 11.sp, maxLines = lines(2), overflow = TextOverflow.Ellipsis)
                                val patch = u.optJSONObject("patch")
                                if (expanded && patch != null) {
                                    patch.keys().forEach { key ->
                                        Text("$key：${patch.opt(key)}", color = Color(0xFF8E8E93), fontSize = 11.sp)
                                    }
                                }
                            }
                        }
                    }
                }
            }
            if (females != null && fCount > 0) {
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text("待并行 Pro 细化的女性角色", color = WaSub, fontSize = 11.sp)
                    for (i in 0 until fCount) {
                        val fc = females.optJSONObject(i) ?: continue
                        val name = fc.optString("draft_name", "").ifBlank { fc.optString("name", "角色${i + 1}") }
                        val tag = fc.optString("faceclaim_tag", "").ifBlank { fc.optString("faceclaim_hint", "") }
                        val summary = fc.optString("custom_hint", "").ifBlank { fc.optString("prompt", "") }
                        Surface(color = WaGroup, shape = RoundedCornerShape(8.dp), modifier = Modifier.fillMaxWidth()) {
                            Column(modifier = Modifier.padding(horizontal = 9.dp, vertical = 6.dp)) {
                                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                    Text(name, color = Color.White, fontSize = 13.sp, fontWeight = FontWeight.Medium)
                                    if (tag.isNotBlank()) Text(tag, color = WaSub, fontSize = 11.sp, maxLines = lines(1), overflow = TextOverflow.Ellipsis)
                                }
                                if (summary.isNotBlank()) Text(summary, color = Color(0xFFAEAEB2), fontSize = 11.sp, maxLines = lines(2), overflow = TextOverflow.Ellipsis)
                            }
                        }
                    }
                }
            }
            if (males != null && mCount > 0) {
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text("男性 LINE 联系人", color = WaSub, fontSize = 11.sp)
                    for (i in 0 until mCount) {
                        val prompt = males.optJSONObject(i)?.optString("prompt", "") ?: ""
                        if (prompt.isNotBlank()) Text("• $prompt", color = Color(0xFFAEAEB2), fontSize = 12.sp, maxLines = lines(2), overflow = TextOverflow.Ellipsis)
                    }
                }
            }
            val btnLabel = when {
                alreadyExecuted -> "已执行（可再次执行）"
                fCount == 0 && mCount == 0 && uCount > 0 -> "确认并应用角色修改"
                else -> "确认并并行执行方案"
            }
            Button(
                onClick = onConfirm,
                enabled = !anyExecuting,
                colors = ButtonDefaults.buttonColors(containerColor = if (alreadyExecuted) Color(0xFF2C6E49) else WaBlue),
                shape = RoundedCornerShape(10.dp),
                modifier = Modifier.fillMaxWidth().height(42.dp),
            ) {
                if (isExecuting) {
                    CircularProgressIndicator(color = Color.White, modifier = Modifier.size(16.dp), strokeWidth = 2.dp)
                    Spacer(Modifier.width(8.dp))
                    Text(executeStatus.ifBlank { "执行中..." }, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                } else {
                    Text(btnLabel, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                }
            }
        }
    }
}
