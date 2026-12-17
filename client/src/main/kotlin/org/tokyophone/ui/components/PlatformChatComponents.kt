package org.tokyophone.ui.components

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.Chat
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.*
import androidx.compose.material.icons.outlined.Forum
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.tokyophone.data.ApiClient
import org.tokyophone.model.CharacterProfile
import org.tokyophone.model.LineChatPreview
import org.tokyophone.model.LineMessage
import org.tokyophone.model.OfflinePrefill
import org.tokyophone.model.PlatformCard
import org.tokyophone.model.PureBeacon
import org.tokyophone.platform.BackHandler
import org.tokyophone.platform.desktopUi
import org.tokyophone.platform.rememberImagePicker
import org.tokyophone.ui.theme.AppColors

private data class PlatformDmTheme(
    val title: String,
    val bg: Color,
    val headerBg: Color,
    val surface: Color,
    val fieldBg: Color,
    val ink: Color,
    val sub: Color,
    val border: Color,
    val accent: Color,
    val userBubble: Color,
    val userText: Color,
    val aiBubble: Color,
    val lightTheme: Boolean,
)

private fun resolvePlatformDmTheme(channel: String): PlatformDmTheme = when (channel.lowercase()) {
    "onlyfans", "of" -> PlatformDmTheme(
        title = "OnlyFans 私信",
        bg = Color(0xFFF6F8FA),
        headerBg = Color.White,
        surface = Color.White,
        fieldBg = Color(0xFFEDF1F5),
        ink = Color(0xFF111827),
        sub = Color(0xFF64748B),
        border = Color(0xFFE2E8F0),
        accent = AppColors.OfBlue,
        userBubble = AppColors.OfBlue,
        userText = Color.White,
        aiBubble = Color.White,
        lightTheme = true,
    )
    "phub", "pornhub" -> PlatformDmTheme(
        title = "PornHub 站内私信",
        bg = Color(0xFF0E0E0E),
        headerBg = Color(0xFF141414),
        surface = Color(0xFF1A1A1A),
        fieldBg = Color(0xFF222222),
        ink = Color.White,
        sub = Color(0xFF9CA3AF),
        border = Color(0xFF2A2A2A),
        accent = AppColors.PhOrange,
        userBubble = AppColors.PhOrange,
        userText = Color.Black,
        aiBubble = Color(0xFF202020),
        lightTheme = false,
    )
    "dating", "tinder" -> PlatformDmTheme(
        title = "Tinder 配对私聊",
        bg = Color(0xFF111418),
        headerBg = Color(0xFF161A20),
        surface = Color(0xFF1C2129),
        fieldBg = Color(0xFF232933),
        ink = Color.White,
        sub = Color(0xFF9AA1AE),
        border = Color(0xFF2A313D),
        accent = AppColors.SparkPink,
        userBubble = AppColors.SparkPink,
        userText = Color.White,
        aiBubble = Color(0xFF222832),
        lightTheme = false,
    )
    "pure" -> PlatformDmTheme(
        title = "Pure 匿名私信",
        bg = Color(0xFF0A070B),
        headerBg = Color(0xFF120B13),
        surface = Color(0xFF1A101B),
        fieldBg = Color(0xFF241626),
        ink = Color(0xFFF6F1F5),
        sub = Color(0xFFA99AA8),
        border = Color(0xFF321E35),
        accent = AppColors.PureCrimson,
        userBubble = AppColors.PureCrimson,
        userText = Color.White,
        aiBubble = Color(0xFF211424),
        lightTheme = false,
    )
    "velvet" -> PlatformDmTheme(
        title = "Velvet 预约私信",
        bg = Color(0xFF0A090C),
        headerBg = Color(0xFF141118),
        surface = Color(0xFF1B1721),
        fieldBg = Color(0xFF241F2C),
        ink = Color.White,
        sub = Color(0xFFA69FB2),
        border = Color(0xFF322B3C),
        accent = AppColors.VelvetGold,
        userBubble = AppColors.VelvetGold,
        userText = Color(0xFF141008),
        aiBubble = Color(0xFF211C28),
        lightTheme = false,
    )
    "x_alt" -> PlatformDmTheme(
        title = "X 小号私密私信",
        bg = Color(0xFF000000),
        headerBg = Color(0xFF0A0A0E),
        surface = Color(0xFF16181C),
        fieldBg = Color(0xFF202327),
        ink = Color(0xFFE7E9EA),
        sub = Color(0xFF8B98A5),
        border = Color(0xFF2F3336),
        accent = Color(0xFFBF5AF2),
        userBubble = Color(0xFF9333EA),
        userText = Color.White,
        aiBubble = Color(0xFF202327),
        lightTheme = false,
    )
    else -> PlatformDmTheme(
        title = "X 私信",
        bg = Color(0xFF000000),
        headerBg = Color(0xFF000000),
        surface = Color(0xFF16181C),
        fieldBg = Color(0xFF202327),
        ink = Color(0xFFE7E9EA),
        sub = Color(0xFF71767B),
        border = Color(0xFF2F3336),
        accent = AppColors.XBlue,
        userBubble = AppColors.XBlue,
        userText = Color.White,
        aiBubble = Color(0xFF202327),
        lightTheme = false,
    )
}

@Composable
fun PlatformDmIconBadge(
    unreadCount: Int,
    tint: Color,
    badgeColor: Color = Color(0xFFFF3B30),
    onClick: () -> Unit,
) {
    Box(
        modifier = Modifier
            .size(40.dp)
            .clip(CircleShape)
            .clickable(onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Icon(
            Icons.Outlined.Forum,
            contentDescription = "站内私信",
            tint = tint,
            modifier = Modifier.size(21.dp),
        )
        if (unreadCount > 0) {
            Box(
                modifier = Modifier
                    .align(Alignment.TopEnd)
                    .padding(top = 5.dp, end = 4.dp)
                    .defaultMinSize(minWidth = 15.dp, minHeight = 15.dp)
                    .clip(CircleShape)
                    .background(badgeColor)
                    .padding(horizontal = 3.5.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    if (unreadCount > 99) "99+" else unreadCount.toString(),
                    color = Color.White,
                    fontSize = 9.5.sp,
                    fontWeight = FontWeight.Bold,
                )
            }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
fun PlatformDmOverlay(
    baseChannel: String,
    api: ApiClient,
    initialCharId: String? = null,
    initialSubChannel: String? = null,
    onDismiss: () -> Unit,
    onBackHome: () -> Unit,
    onOpenImage: (String, String) -> Unit,
    onOpenPlatform: (String, String, String) -> Unit,
    onOpenCreatorProfile: ((String) -> Unit)? = null,
    onOpenOfflineHookup: ((OfflinePrefill) -> Unit)? = null,
    onToast: (String, String) -> Unit,
) {
    val scope = rememberCoroutineScope()
    val clipboard = LocalClipboardManager.current
    val dataRev by api.dataVersion.collectAsState()
    val pendingKeys by api.pendingLineChars.collectAsState()
    val bufferedCounts by api.bufferedLineCounts.collectAsState()
    val activeRenders by api.activeMediaRenders.collectAsState()
    val expandingList by api.expandingCharacters.collectAsState()
    val expandingIds = remember(expandingList) { expandingList.map { it.id }.toSet() }

    val normBase = remember(baseChannel) { api.normalizeChannel(baseChannel) }
    val openedDirectlyToChar = remember(initialCharId) { !initialCharId.isNullOrBlank() }

    var activeChannel by remember(initialCharId, initialSubChannel) {
        mutableStateOf(api.normalizeChannel(initialSubChannel ?: normBase))
    }
    var activeCharId by remember(initialCharId) { mutableStateOf(initialCharId?.takeIf { it.isNotBlank() }) }
    var chats by remember(normBase) { mutableStateOf(api.cachedChannelChats[normBase] ?: emptyList()) }
    var loadingInbox by remember(normBase) { mutableStateOf(chats.isEmpty()) }

    val curSessionKey = remember(activeChannel, activeCharId) {
        activeCharId?.let { api.chatSessionKey(activeChannel, it) }.orEmpty()
    }
    var activeChar by remember(curSessionKey) {
        mutableStateOf(
            if (activeCharId == null) null
            else api.cachedLineMessages[curSessionKey]?.first
                ?: api.cachedCharacters.find { it.id == activeCharId }
        )
    }
    var messages by remember(curSessionKey) {
        mutableStateOf(api.cachedLineMessages[curSessionKey]?.second ?: emptyList())
    }
    var pureBeacon by remember(activeCharId, dataRev) {
        mutableStateOf(activeCharId?.let { cid ->
            api.cachedPureBeaconsByChar[cid]
                ?: chats.find { it.character.id == cid }?.pureBeacon
                ?: api.cachedPureFeed?.first?.find { it.characterId == cid }
        })
    }

    var inputField by remember(curSessionKey) {
        val draft = if (curSessionKey.isNotBlank()) api.getLineDraft(curSessionKey) else ""
        mutableStateOf(TextFieldValue(text = draft, selection = TextRange(draft.length)))
    }
    var pickedImageUri by remember(curSessionKey) {
        mutableStateOf(if (curSessionKey.isNotBlank()) api.getLineDraftImage(curSessionKey) else null)
    }
    var showContactSheet by remember { mutableStateOf(false) }
    var actionMenuMsg by remember { mutableStateOf<LineMessage?>(null) }
    var editingMsg by remember { mutableStateOf<LineMessage?>(null) }

    val photoPicker = rememberImagePicker { uri ->
        if (uri != null && curSessionKey.isNotBlank()) {
            pickedImageUri = uri
            api.setLineDraftImage(curSessionKey, uri)
        }
    }

    fun refreshInbox() {
        scope.launch {
            runCatching {
                chats = api.getChannelChats(normBase)
            }
            loadingInbox = false
        }
    }

    fun openRoom(channel: String, charId: String) {
        val ch = api.normalizeChannel(channel)
        val sk = api.chatSessionKey(ch, charId)
        activeChannel = ch
        activeCharId = charId
        api.cachedLineMessages[sk]?.let { (cc, cm) ->
            activeChar = cc
            messages = cm
        }
        if (activeChar == null) {
            activeChar = api.cachedCharacters.find { it.id == charId }
        }
        scope.launch {
            runCatching {
                val (c, msgs) = api.getChannelMessages(ch, charId)
                activeChar = c
                messages = msgs
                pureBeacon = api.cachedPureBeaconsByChar[charId] ?: pureBeacon
                refreshInbox()
            }.onFailure {
                if (it !is kotlinx.coroutines.CancellationException) {
                    onToast("私信", it.message ?: "加载对话失败")
                }
            }
        }
    }

    LaunchedEffect(normBase, initialCharId, initialSubChannel) {
        refreshInbox()
        if (!initialCharId.isNullOrBlank()) {
            openRoom(initialSubChannel ?: normBase, initialCharId)
        }
    }

    LaunchedEffect(dataRev, curSessionKey) {
        api.cachedChannelChats[normBase]?.let { chats = it }
        if (curSessionKey.isNotBlank()) {
            api.cachedLineMessages[curSessionKey]?.let { (cc, cm) ->
                activeChar = cc
                messages = cm
            }
            activeCharId?.let { cid ->
                api.cachedPureBeaconsByChar[cid]?.let { pureBeacon = it }
            }
        }
    }

    // Periodic silent sync when waiting for background opener or reply
    LaunchedEffect(curSessionKey) {
        if (curSessionKey.isBlank()) return@LaunchedEffect
        val cid = activeCharId ?: return@LaunchedEffect
        val ch = activeChannel
        repeat(4) {
            delay(2200L)
            if (messages.isEmpty() || pendingKeys.contains(curSessionKey)) {
                runCatching {
                    val (c, msgs) = api.getChannelMessages(ch, cid)
                    activeChar = c
                    messages = msgs
                }
            }
        }
    }

    fun handleBack() {
        when {
            showContactSheet -> showContactSheet = false
            actionMenuMsg != null -> actionMenuMsg = null
            editingMsg != null -> editingMsg = null
            activeCharId != null && !openedDirectlyToChar -> {
                activeCharId = null
                activeChar = null
                refreshInbox()
            }
            else -> onDismiss()
        }
    }

    BackHandler { handleBack() }

    val theme = resolvePlatformDmTheme(if (activeCharId != null) activeChannel else normBase)

    // ═══ INBOX LIST VIEW ═══
    if (activeCharId == null || activeChar == null) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .background(theme.bg)
                .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) {}
                .statusBarsPadding(),
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(54.dp)
                    .background(theme.headerBg)
                    .padding(horizontal = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                IconButton(onClick = onDismiss) {
                    Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "返回", tint = theme.ink)
                }
                Text(
                    theme.title,
                    color = theme.ink,
                    fontWeight = FontWeight.Bold,
                    fontSize = 17.sp,
                    modifier = Modifier.weight(1f),
                )
                IconButton(onClick = { refreshInbox() }) {
                    Icon(Icons.Default.Refresh, contentDescription = "刷新", tint = theme.sub, modifier = Modifier.size(20.dp))
                }
            }
            HorizontalDivider(color = theme.border, thickness = 0.6.dp)

            if (loadingInbox && chats.isEmpty()) {
                Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
                    CircularProgressIndicator(color = theme.accent, strokeWidth = 2.dp, modifier = Modifier.size(24.dp))
                }
            } else if (chats.isEmpty()) {
                Column(
                    modifier = Modifier.weight(1f).fillMaxWidth().padding(horizontal = 32.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.Center,
                ) {
                    Icon(Icons.Outlined.Forum, contentDescription = null, tint = theme.sub, modifier = Modifier.size(40.dp))
                    Spacer(Modifier.height(10.dp))
                    Text("暂无站内私信会话", color = theme.ink, fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
                    Spacer(Modifier.height(4.dp))
                    Text(
                        "在平台主页、动态或配对卡片点击私信后，对话会独立保存在这里，不会直接跳去私人 LINE",
                        color = theme.sub,
                        fontSize = 12.5.sp,
                        lineHeight = 18.sp,
                        textAlign = TextAlign.Center,
                    )
                }
            } else {
                LazyColumn(
                    modifier = Modifier.weight(1f).fillMaxWidth(),
                    contentPadding = PaddingValues(vertical = 6.dp),
                ) {
                    items(chats, key = { "${it.channel}:${it.character.id}" }) { item ->
                        val c = item.character
                        val pb = item.pureBeacon ?: api.cachedPureBeaconsByChar[c.id]
                        val isPureAnon = item.channel == "pure" && !c.lineUnlocked
                        val displayName = when {
                            isPureAnon -> pb?.alias ?: "匿名夜猫"
                            item.channel == "x_alt" -> c.xAltDisplayName.ifBlank { "${c.name}（里）" }
                            item.channel == "x" -> c.xDisplayName.ifBlank { c.name }
                            item.channel == "phub" -> c.phubChannel.ifBlank { c.name }
                            else -> c.name
                        }
                        val avatar = if (isPureAnon && !pb?.imageUrl.isNullOrBlank()) pb!!.imageUrl else c.avatarUrl
                        val previewText = when {
                            item.lastMessage == null -> "已建立连接，发第一条消息聊聊吧"
                            item.lastMessage.platformCard != null -> "[名片] ${item.lastMessage.platformCard.title}"
                            item.lastMessage.imageUrl.isNotBlank() || item.lastMessage.imageSceneTags.isNotBlank() ->
                                "[照片] ${item.lastMessage.imageCaption}"
                            else -> item.lastMessage.content
                        }
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable { openRoom(item.channel, c.id) }
                                .padding(horizontal = 16.dp, vertical = 11.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            CharacterAvatar(displayName, avatar, api, size = 50.dp)
                            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                    Text(
                                        displayName,
                                        color = theme.ink,
                                        fontWeight = FontWeight.Bold,
                                        fontSize = 15.5.sp,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f, fill = false),
                                    )
                                    if (item.channel == "x_alt") {
                                        Surface(color = Color(0xFF9333EA).copy(alpha = 0.22f), shape = RoundedCornerShape(4.dp)) {
                                            Text("小号", color = Color(0xFFD8B4FE), fontSize = 10.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(horizontal = 5.dp, vertical = 1.dp))
                                        }
                                    }
                                    if (isPureAnon && !pb?.expiresLabel.isNullOrBlank()) {
                                        Text(pb!!.expiresLabel, color = AppColors.PureCrimson, fontSize = 10.5.sp, fontWeight = FontWeight.SemiBold)
                                    }
                                    if (c.lineUnlocked) {
                                        Surface(color = AppColors.LineGreen.copy(alpha = 0.16f), shape = RoundedCornerShape(4.dp)) {
                                            Text("已加LINE", color = AppColors.LineGreen, fontSize = 9.5.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(horizontal = 5.dp, vertical = 1.dp))
                                        }
                                    }
                                }
                                Text(
                                    previewText,
                                    color = theme.sub,
                                    fontSize = 13.sp,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                            if (item.unreadCount > 0) {
                                Box(
                                    modifier = Modifier
                                        .defaultMinSize(minWidth = 20.dp, minHeight = 20.dp)
                                        .clip(CircleShape)
                                        .background(theme.accent)
                                        .padding(horizontal = 6.dp),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    Text(item.unreadCount.toString(), color = theme.userText, fontSize = 11.sp, fontWeight = FontWeight.Bold)
                                }
                            }
                        }
                        HorizontalDivider(color = theme.border, thickness = 0.5.dp, modifier = Modifier.padding(start = 78.dp))
                    }
                }
            }
            PhoneHomeGesturePill(lightTheme = theme.lightTheme, onGoHome = onBackHome)
        }
        return
    }

    // ═══ CHAT ROOM VIEW ═══
    val c = activeChar!!
    val isPureAnon = activeChannel == "pure" && !c.lineUnlocked
    val displayTitle = when {
        isPureAnon -> pureBeacon?.alias ?: "匿名夜猫"
        activeChannel == "x_alt" -> c.xAltDisplayName.ifBlank { "${c.name}（里）" }
        activeChannel == "x" -> c.xDisplayName.ifBlank { c.name }
        activeChannel == "phub" -> c.phubChannel.ifBlank { c.name }
        else -> c.name
    }
    val displaySub = when {
        isPureAnon -> listOfNotNull(
            pureBeacon?.ward?.ifBlank { null } ?: c.tokyoWard,
            pureBeacon?.expiresLabel?.ifBlank { null },
            "未互通私人LINE",
        ).joinToString(" · ")
        activeChannel == "x_alt" -> c.xAltHandle.ifBlank { "私密小号私信" }
        activeChannel == "x" -> c.xHandle.ifBlank { "${c.tokyoWard} · X 私信" }
        activeChannel == "onlyfans" -> c.ofHandle.ifBlank { "OnlyFans 创作者私信" }
        activeChannel == "phub" -> "${c.tokyoWard} · 创作者站内私信"
        activeChannel == "velvet" -> "${c.tokyoWard} · ¥${"%,d".format(c.velvetRateJpy.takeIf { it > 0 } ?: 25000)}〜"
        else -> "${c.age}岁 · ${c.tokyoWard}"
    }
    val roomAvatar = if (isPureAnon && !pureBeacon?.imageUrl.isNullOrBlank()) pureBeacon!!.imageUrl else c.avatarUrl

    val isSending = pendingKeys.contains(curSessionKey)
    val bufferedCount = bufferedCounts[curSessionKey] ?: 0
    val isTypingVisible = isSending || expandingIds.contains(c.id) || c.isExpanding

    val uniqueMessages = remember(messages) { messages.distinctBy { it.id } }
    val reversedMessages = remember(uniqueMessages) { uniqueMessages.asReversed() }
    val chatListState = remember(curSessionKey) { LazyListState(0, 0) }
    var prevCount by remember(curSessionKey) { mutableIntStateOf(uniqueMessages.size) }
    LaunchedEffect(curSessionKey, uniqueMessages.size, isTypingVisible) {
        if (uniqueMessages.size > prevCount || isTypingVisible) {
            if (chatListState.firstVisibleItemIndex <= 5) {
                runCatching { chatListState.animateScrollToItem(0, 0) }
            }
        }
        prevCount = uniqueMessages.size
    }

    fun deleteMsg(msgId: String, cascade: Boolean) {
        scope.launch {
            runCatching {
                val target = messages.find { it.id == msgId }
                api.deleteLineMessage(msgId, cascade = cascade)
                messages = if (cascade && target != null) {
                    messages.filter { it.createdAt < target.createdAt }
                } else {
                    messages.filterNot { it.id == msgId }
                }
                api.cachedLineMessages[curSessionKey] = c to messages
                refreshInbox()
            }.onFailure {
                onToast(theme.title, "删除失败：${it.message ?: ""}")
            }
        }
    }

    fun regenerateFromMsg(target: LineMessage, overrideUserText: String? = null) {
        val idx = uniqueMessages.indexOfFirst { it.id == target.id }
        if (idx < 0) return
        val anchorUserMsg = if (target.sender == "user") {
            target
        } else {
            uniqueMessages.subList(0, idx).lastOrNull { it.sender == "user" }
        } ?: return
        val nextText = (overrideUserText ?: anchorUserMsg.content).trim()
        if (nextText.isEmpty()) return
        scope.launch {
            runCatching {
                api.deleteLineMessage(anchorUserMsg.id, cascade = true)
                messages = uniqueMessages.filter { it.createdAt < anchorUserMsg.createdAt }
                api.cachedLineMessages[curSessionKey] = c to messages
                api.sendChannelMessageInBackground(
                    channel = activeChannel,
                    char = c,
                    content = nextText,
                    imageUri = null,
                    immediate = true,
                )
            }.onFailure {
                onToast(theme.title, "重生成失败：${it.message ?: ""}")
            }
        }
    }

    val canSend = inputField.text.isNotBlank() || pickedImageUri != null
    fun sendCurrent() {
        if (!canSend) return
        val txt = inputField.text.trim()
        val img = pickedImageUri
        inputField = TextFieldValue(text = "")
        pickedImageUri = null
        api.clearLineDraft(curSessionKey)
        scope.launch { runCatching { chatListState.scrollToItem(0, 0) } }
        api.sendChannelMessageInBackground(
            channel = activeChannel,
            char = c,
            content = txt,
            imageUri = img,
            immediate = true,
            onErrorRestore = {
                if (inputField.text.isBlank() && txt.isNotBlank()) {
                    inputField = TextFieldValue(text = txt, selection = TextRange(txt.length))
                    api.setLineDraft(curSessionKey, txt)
                }
            },
        )
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(theme.bg)
            .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) {}
            .statusBarsPadding()
            .imePadding(),
    ) {
        // Header
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .background(theme.headerBg)
                .padding(horizontal = 6.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            IconButton(onClick = { handleBack() }, modifier = Modifier.size(38.dp)) {
                Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "返回", tint = theme.ink)
            }
            CharacterAvatar(
                name = displayTitle,
                avatarUrl = roomAvatar,
                api = api,
                size = 38.dp,
                onClick = {
                    if (isPureAnon) {
                        if (roomAvatar.isNotBlank()) onOpenImage(api.resolveMediaUrl(roomAvatar), displayTitle)
                    } else {
                        onOpenCreatorProfile?.invoke(c.id)
                    }
                },
            )
            Column(
                modifier = Modifier
                    .weight(1f)
                    .clickable(enabled = !isPureAnon && onOpenCreatorProfile != null) {
                        onOpenCreatorProfile?.invoke(c.id)
                    },
            ) {
                Text(
                    displayTitle,
                    color = theme.ink,
                    fontWeight = FontWeight.Bold,
                    fontSize = 15.5.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    displaySub,
                    color = theme.sub,
                    fontSize = 11.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            if (c.lineUnlocked) {
                Surface(
                    color = AppColors.LineGreen.copy(alpha = 0.16f),
                    shape = RoundedCornerShape(99.dp),
                    border = BorderStroke(0.6.dp, AppColors.LineGreen),
                    modifier = Modifier.clickable { onOpenPlatform("line", c.id, "") },
                ) {
                    Text(
                        "去 LINE",
                        color = AppColors.LineGreen,
                        fontSize = 11.5.sp,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
                    )
                }
            }
            if (activeChannel == "pure" && onOpenOfflineHookup != null) {
                Surface(
                    color = AppColors.PureCrimson,
                    shape = RoundedCornerShape(99.dp),
                    modifier = Modifier.clickable {
                        val b = pureBeacon
                        val loc = if (b != null) "${b.ward} · ${b.venuePref}" else "${c.tokyoWard} · 酒店房间"
                        val who = if (c.lineUnlocked) c.name else (b?.alias ?: "匿名夜猫")
                        onOpenOfflineHookup(
                            OfflinePrefill(
                                charIds = listOf(c.id),
                                location = loc,
                                title = "$who · Pure 今夜闪约",
                                openingPrompt = "按刚才在 Pure 私信里聊好的安排，我在「$loc」见到了今晚闪约的「$who」。",
                                timePreset = "night",
                            ),
                        )
                    },
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 9.dp, vertical = 5.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(3.dp),
                    ) {
                        Icon(Icons.Default.Bolt, contentDescription = null, tint = Color.White, modifier = Modifier.size(14.dp))
                        Text("奔现赴约", color = Color.White, fontSize = 11.5.sp, fontWeight = FontWeight.Bold)
                    }
                }
            }
            if (openedDirectlyToChar) {
                IconButton(
                    onClick = {
                        activeCharId = null
                        activeChar = null
                        refreshInbox()
                    },
                    modifier = Modifier.size(36.dp),
                ) {
                    Icon(Icons.Outlined.Forum, contentDescription = "全部会话", tint = theme.sub, modifier = Modifier.size(19.dp))
                }
            }
        }
        HorizontalDivider(color = theme.border, thickness = 0.6.dp)

        // Messages area (reverseLayout = true so IME rises cleanly without overlapping!)
        LazyColumn(
            state = chatListState,
            reverseLayout = true,
            modifier = Modifier.weight(1f).fillMaxWidth(),
            contentPadding = PaddingValues(horizontal = 12.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (isTypingVisible) {
                item(key = "typing_indicator") {
                    PlatformTypingBubble(displayTitle, roomAvatar, api, theme)
                }
            }
            itemsIndexed(reversedMessages, key = { _, m -> m.id }) { _, m ->
                val isUser = m.sender == "user"
                val isRenderBusy = activeRenders.contains("dm:${m.id}") || activeRenders.contains("line:${m.id}")
                PlatformDmBubbleRow(
                    msg = m,
                    senderName = displayTitle,
                    senderAvatar = roomAvatar,
                    isUser = isUser,
                    isRenderBusy = isRenderBusy,
                    api = api,
                    theme = theme,
                    onOpenImage = onOpenImage,
                    onOpenCard = { card ->
                        onOpenPlatform(card.platform, card.charId.ifBlank { c.id }, card.itemId)
                    },
                    onRenderPhoto = {
                        val targetRoute = when (activeChannel) {
                            "x", "x_alt" -> "X"
                            "onlyfans" -> "ONLYFANS"
                            "phub" -> "PHUB"
                            "dating" -> "DATING"
                            "pure" -> "PURE"
                            "velvet" -> "VELVET"
                            else -> "LINE"
                        }
                        api.renderMediaInBackground("dm:${m.id}", theme.title, targetRoute, c.id) {
                            api.renderLinePhoto(m.id)
                            api.getChannelMessages(activeChannel, c.id)
                        }
                    },
                    onLongPress = { actionMenuMsg = m },
                )
            }
            if (uniqueMessages.isEmpty() && !isTypingVisible) {
                item(key = "empty_hint") {
                    Box(
                        modifier = Modifier.fillMaxWidth().padding(vertical = 28.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(
                            if (isPureAnon) "匿名阅后即焚私聊已建立，焚毁倒计时结束前可自由畅聊或索要联系方式"
                            else "站内私信已接通（独立于私人 LINE），发消息开始聊聊吧",
                            color = theme.sub,
                            fontSize = 12.sp,
                            textAlign = TextAlign.Center,
                            modifier = Modifier.padding(horizontal = 24.dp),
                        )
                    }
                }
            }
        }

        // Picked image preview
        pickedImageUri?.let { picked ->
            Row(
                modifier = Modifier.fillMaxWidth().background(theme.headerBg).padding(start = 14.dp, top = 8.dp, bottom = 4.dp),
                verticalAlignment = Alignment.Top,
            ) {
                AsyncImage(
                    model = picked,
                    contentDescription = "已选照片",
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.size(64.dp).clip(RoundedCornerShape(10.dp)),
                )
                IconButton(
                    onClick = {
                        pickedImageUri = null
                        api.setLineDraftImage(curSessionKey, null)
                    },
                    modifier = Modifier.size(28.dp),
                ) {
                    Icon(Icons.Default.Close, contentDescription = "移除", tint = theme.sub, modifier = Modifier.size(16.dp))
                }
            }
        }

        if (bufferedCount > 0 && !isSending) {
            Row(
                modifier = Modifier.fillMaxWidth().background(theme.headerBg).padding(horizontal = 14.dp, vertical = 4.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text("已缓存 $bufferedCount 条消息待合并发送…", color = theme.sub, fontSize = 11.5.sp)
                Text(
                    "立即发送",
                    color = theme.accent,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Bold,
                    modifier = Modifier.clickable { api.flushLineBufferNow(curSessionKey) },
                )
            }
        }

        // Input Composer Bar
        HorizontalDivider(color = theme.border, thickness = 0.6.dp)
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .background(theme.headerBg)
                .padding(horizontal = 6.dp, vertical = 7.dp),
            verticalAlignment = Alignment.Bottom,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            IconButton(onClick = { showContactSheet = true }, modifier = Modifier.size(38.dp)) {
                Icon(Icons.Default.AddCircleOutline, contentDescription = "索要联系方式", tint = theme.accent, modifier = Modifier.size(22.dp))
            }
            IconButton(onClick = { photoPicker() }, modifier = Modifier.size(38.dp)) {
                Icon(Icons.Default.Image, contentDescription = if (desktopUi) "选择图片" else "相册", tint = theme.sub, modifier = Modifier.size(21.dp))
            }
            Box(
                modifier = Modifier
                    .weight(1f)
                    .heightIn(min = 39.dp)
                    .clip(RoundedCornerShape(20.dp))
                    .background(theme.fieldBg)
                    .padding(horizontal = 14.dp, vertical = 9.dp),
                contentAlignment = Alignment.CenterStart,
            ) {
                BasicTextField(
                    value = inputField,
                    onValueChange = { next ->
                        inputField = next
                        api.setLineDraft(curSessionKey, next.text)
                        api.notifyLineTyping(curSessionKey)
                    },
                    textStyle = LocalTextStyle.current.copy(color = theme.ink, fontSize = 15.sp),
                    cursorBrush = SolidColor(theme.accent),
                    maxLines = 5,
                    decorationBox = { inner ->
                        if (inputField.text.isEmpty()) {
                            Text("发送私信…", color = theme.sub, fontSize = 14.5.sp)
                        }
                        inner()
                    },
                    modifier = Modifier.fillMaxWidth().onFocusChanged { st ->
                        if (st.isFocused && chatListState.firstVisibleItemIndex <= 4) {
                            scope.launch { runCatching { chatListState.animateScrollToItem(0, 0) } }
                        }
                    },
                )
            }
            IconButton(
                onClick = { sendCurrent() },
                enabled = canSend,
                modifier = Modifier
                    .size(38.dp)
                    .clip(CircleShape)
                    .background(if (canSend) theme.accent else theme.fieldBg),
            ) {
                Icon(
                    Icons.AutoMirrored.Filled.Send,
                    contentDescription = "发送",
                    tint = if (canSend) theme.userText else theme.sub,
                    modifier = Modifier.size(18.dp),
                )
            }
        }
        PhoneHomeGesturePill(lightTheme = theme.lightTheme, onGoHome = onBackHome)
    }

    // Long-press Message Action Dialog
    actionMenuMsg?.let { m ->
        AlertDialog(
            onDismissRequest = { actionMenuMsg = null },
            containerColor = if (theme.lightTheme) Color.White else Color(0xFF1C1C1E),
            title = { Text("消息操作", color = theme.ink, fontSize = 16.sp, fontWeight = FontWeight.Bold) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    if (m.content.isNotBlank()) {
                        TextButton(
                            onClick = {
                                clipboard.setText(AnnotatedString(m.content))
                                actionMenuMsg = null
                                onToast(theme.title, "已复制消息文字")
                            },
                            modifier = Modifier.fillMaxWidth(),
                        ) { Text("复制文字", color = theme.ink, modifier = Modifier.fillMaxWidth()) }
                        TextButton(
                            onClick = {
                                editingMsg = m
                                actionMenuMsg = null
                            },
                            modifier = Modifier.fillMaxWidth(),
                        ) { Text("编辑此条消息", color = theme.ink, modifier = Modifier.fillMaxWidth()) }
                    }
                    TextButton(
                        onClick = {
                            val target = m
                            actionMenuMsg = null
                            regenerateFromMsg(target)
                        },
                        modifier = Modifier.fillMaxWidth(),
                    ) { Text("从此处重 Roll 回复", color = theme.accent, fontWeight = FontWeight.SemiBold, modifier = Modifier.fillMaxWidth()) }
                    TextButton(
                        onClick = {
                            val id = m.id
                            actionMenuMsg = null
                            deleteMsg(id, cascade = false)
                        },
                        modifier = Modifier.fillMaxWidth(),
                    ) { Text("仅删除此条", color = Color(0xFFFF453A), modifier = Modifier.fillMaxWidth()) }
                    TextButton(
                        onClick = {
                            val id = m.id
                            actionMenuMsg = null
                            deleteMsg(id, cascade = true)
                        },
                        modifier = Modifier.fillMaxWidth(),
                    ) { Text("删除此条及后续记录", color = Color(0xFFFF453A), modifier = Modifier.fillMaxWidth()) }
                }
            },
            confirmButton = {
                TextButton(onClick = { actionMenuMsg = null }) { Text("关闭", color = theme.sub) }
            },
        )
    }

    // Edit Message Dialog
    editingMsg?.let { targetMsg ->
        var editTxt by remember(targetMsg.id) { mutableStateOf(targetMsg.content) }
        var savingEdit by remember(targetMsg.id) { mutableStateOf(false) }
        val isUserBubble = targetMsg.sender == "user"
        AlertDialog(
            onDismissRequest = { if (!savingEdit) editingMsg = null },
            containerColor = if (theme.lightTheme) Color.White else Color(0xFF1C1C1E),
            title = { Text("编辑消息", color = theme.ink, fontSize = 16.sp, fontWeight = FontWeight.Bold) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(
                        value = editTxt,
                        onValueChange = { editTxt = it },
                        minLines = 2,
                        maxLines = 8,
                        colors = OutlinedTextFieldDefaults.colors(
                            focusedTextColor = theme.ink,
                            unfocusedTextColor = theme.ink,
                            focusedBorderColor = theme.accent,
                            unfocusedBorderColor = theme.border,
                        ),
                        modifier = Modifier.fillMaxWidth(),
                    )
                    if (isUserBubble) {
                        TextButton(
                            enabled = !savingEdit && editTxt.isNotBlank(),
                            onClick = {
                                val t = editTxt.trim()
                                editingMsg = null
                                regenerateFromMsg(targetMsg, t)
                            },
                        ) {
                            Text("保存并让对方重新回复", color = theme.accent, fontWeight = FontWeight.Bold)
                        }
                    }
                }
            },
            confirmButton = {
                TextButton(
                    enabled = !savingEdit && editTxt.isNotBlank(),
                    onClick = {
                        val t = editTxt.trim()
                        savingEdit = true
                        scope.launch {
                            runCatching {
                                val updated = api.updateLineMessage(targetMsg.id, t)
                                messages = messages.map { if (it.id == updated.id) updated else it }
                            }
                            savingEdit = false
                            editingMsg = null
                        }
                    },
                ) { Text("保存", color = theme.accent, fontWeight = FontWeight.Bold) }
            },
            dismissButton = {
                TextButton(enabled = !savingEdit, onClick = { editingMsg = null }) { Text("取消", color = theme.sub) }
            },
        )
    }

    // Universal N-to-N Contact Request & Invite Sheet
    if (showContactSheet) {
        PlatformContactRequestSheet(
            char = c,
            currentChannel = activeChannel,
            isPureAnon = isPureAnon,
            theme = theme,
            onDismiss = { showContactSheet = false },
            onPick = { prompt, sendNow ->
                showContactSheet = false
                if (sendNow) {
                    api.sendChannelMessageInBackground(
                        channel = activeChannel,
                        char = c,
                        content = prompt,
                        imageUri = null,
                        immediate = true,
                    )
                } else {
                    inputField = TextFieldValue(text = prompt, selection = TextRange(prompt.length))
                    api.setLineDraft(curSessionKey, prompt)
                }
            },
        )
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun PlatformDmBubbleRow(
    msg: LineMessage,
    senderName: String,
    senderAvatar: String,
    isUser: Boolean,
    isRenderBusy: Boolean,
    api: ApiClient,
    theme: PlatformDmTheme,
    onOpenImage: (String, String) -> Unit,
    onOpenCard: (PlatformCard) -> Unit,
    onRenderPhoto: () -> Unit,
    onLongPress: () -> Unit,
) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = if (isUser) Arrangement.End else Arrangement.Start,
        verticalAlignment = Alignment.Top,
    ) {
        if (!isUser) {
            CharacterAvatar(senderName, senderAvatar, api, size = 32.dp)
            Spacer(Modifier.width(8.dp))
        }
        Column(
            horizontalAlignment = if (isUser) Alignment.End else Alignment.Start,
            verticalArrangement = Arrangement.spacedBy(4.dp),
            modifier = Modifier.widthIn(max = 272.dp),
        ) {
            if (msg.content.isNotBlank()) {
                Surface(
                    color = if (isUser) theme.userBubble else theme.aiBubble,
                    shape = RoundedCornerShape(
                        topStart = if (isUser) 16.dp else 4.dp,
                        topEnd = if (isUser) 4.dp else 16.dp,
                        bottomStart = 16.dp,
                        bottomEnd = 16.dp,
                    ),
                    border = if (!isUser && theme.lightTheme) BorderStroke(0.6.dp, theme.border) else null,
                    modifier = Modifier.combinedClickable(onClick = {}, onLongClick = onLongPress),
                ) {
                    Text(
                        msg.content,
                        color = if (isUser) theme.userText else theme.ink,
                        fontSize = 14.5.sp,
                        lineHeight = 20.sp,
                        modifier = Modifier.padding(horizontal = 13.dp, vertical = 9.dp),
                    )
                }
            }

            if (msg.imageUrl.isNotBlank() || msg.imageSceneTags.isNotBlank()) {
                val resolvedImg = api.resolveMediaUrl(msg.imageUrl)
                if (resolvedImg.isNotBlank()) {
                    AsyncImage(
                        model = api.resolveThumbUrl(msg.imageUrl, 540),
                        contentDescription = msg.imageCaption,
                        contentScale = ContentScale.Crop,
                        modifier = Modifier
                            .width(210.dp)
                            .heightIn(min = 140.dp, max = 280.dp)
                            .clip(RoundedCornerShape(14.dp))
                            .combinedClickable(
                                onClick = { onOpenImage(resolvedImg, msg.imageCaption) },
                                onLongClick = onLongPress,
                            ),
                    )
                } else {
                    Box(modifier = Modifier.width(206.dp)) {
                        BlurredPhotoSlot(
                            previewImageUrl = api.resolveThumbUrl(senderAvatar, 220),
                            aspectRatio = 0.78f,
                            isBusy = isRenderBusy,
                            label = msg.imageCaption.ifBlank { "点击冲印私发照片" },
                            isLocked = false,
                            accentColor = theme.accent,
                            cornerRadius = 14.dp,
                            onClick = onRenderPhoto,
                        )
                    }
                }
            }

            msg.platformCard?.let { card ->
                UniversalPlatformContactCard(
                    card = card,
                    api = api,
                    theme = theme,
                    onClick = { onOpenCard(card) },
                    onLongPress = onLongPress,
                )
            }

            val hm = formatWorldClockHm(msg.worldTimeMs)
            if (hm.isNotBlank()) {
                Text(hm, color = theme.sub.copy(alpha = 0.78f), fontSize = 10.sp)
            }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun UniversalPlatformContactCard(
    card: PlatformCard,
    api: ApiClient,
    theme: PlatformDmTheme,
    onClick: () -> Unit,
    onLongPress: () -> Unit,
) {
    val p = card.platform.lowercase()
    val (brand, accent) = when (p) {
        "line" -> "私人 LINE" to AppColors.LineGreen
        "x" -> "X 主页" to AppColors.XBlue
        "x_alt" -> "X 私密小号" to Color(0xFFBF5AF2)
        "onlyfans" -> "OnlyFans" to AppColors.OfBlue
        "phub" -> "PornHub" to AppColors.PhOrange
        "pure" -> "Pure 闪约" to AppColors.PureCrimson
        "velvet" -> "Velvet" to AppColors.VelvetGold
        else -> "Tinder" to AppColors.SparkPink
    }
    val isSharedPost = card.cardKind == "shared_post"
    val cardBg = if (theme.lightTheme) Color.White else Color(0xFF1D1F24)
    val cardInk = if (theme.lightTheme) Color(0xFF111827) else Color.White
    val cardSub = if (theme.lightTheme) Color(0xFF64748B) else Color(0xFFA1A8B3)

    Surface(
        color = cardBg,
        shape = RoundedCornerShape(15.dp),
        border = BorderStroke(0.8.dp, accent.copy(alpha = 0.45f)),
        modifier = Modifier
            .width(236.dp)
            .combinedClickable(onClick = onClick, onLongClick = onLongPress),
    ) {
        Column {
            if (isSharedPost && card.previewUrl.isNotBlank()) {
                AsyncImage(
                    model = api.resolveThumbUrl(card.previewUrl, 480),
                    contentDescription = card.title,
                    contentScale = ContentScale.Crop,
                    modifier = Modifier
                        .fillMaxWidth()
                        .aspectRatio(if (p == "phub") 16f / 9f else 1.28f),
                )
            }
            Column(modifier = Modifier.padding(horizontal = 13.dp, vertical = 11.dp), verticalArrangement = Arrangement.spacedBy(7.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Box(Modifier.size(8.dp).clip(CircleShape).background(accent))
                    Text(brand, color = accent, fontSize = 11.sp, fontWeight = FontWeight.Bold)
                    if (card.newlyJoined) {
                        Text("NEW", color = AppColors.LineGreen, fontSize = 10.sp, fontWeight = FontWeight.ExtraBold)
                    }
                }
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(9.dp)) {
                    CharacterAvatar(card.charName.ifBlank { brand }, card.avatarUrl, api, size = 38.dp)
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            card.title.ifBlank { card.charName },
                            color = cardInk,
                            fontWeight = FontWeight.Bold,
                            fontSize = 13.5.sp,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                        if (card.handle.isNotBlank()) {
                            Text(card.handle, color = cardSub, fontSize = 11.5.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                    }
                }
                val desc = card.note.ifBlank { card.subtitle }
                if (desc.isNotBlank()) {
                    Text(desc, color = cardSub, fontSize = 12.sp, lineHeight = 16.5.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
                }
            }
            HorizontalDivider(color = accent.copy(alpha = 0.22f), thickness = 0.6.dp)
            Text(
                when {
                    p == "line" -> "打开私人 LINE"
                    isSharedPost -> "查看原帖"
                    else -> "前往该平台主页"
                },
                color = accent,
                fontSize = 13.sp,
                fontWeight = FontWeight.Bold,
                textAlign = TextAlign.Center,
                modifier = Modifier.fillMaxWidth().padding(vertical = 10.dp),
            )
        }
    }
}

@Composable
private fun PlatformTypingBubble(
    senderName: String,
    senderAvatar: String,
    api: ApiClient,
    theme: PlatformDmTheme,
) {
    val inf = rememberInfiniteTransition(label = "dm_typing")
    val phase by inf.animateFloat(
        initialValue = 0f,
        targetValue = 3f,
        animationSpec = infiniteRepeatable(tween(900, easing = LinearEasing)),
        label = "dots",
    )
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        CharacterAvatar(senderName, senderAvatar, api, size = 30.dp)
        Surface(color = theme.aiBubble, shape = RoundedCornerShape(16.dp)) {
            Row(modifier = Modifier.padding(horizontal = 14.dp, vertical = 11.dp), horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                repeat(3) { idx ->
                    Box(
                        Modifier
                            .size(6.dp)
                            .clip(CircleShape)
                            .background(theme.sub.copy(alpha = if (phase.toInt() == idx) 1f else 0.32f)),
                    )
                }
            }
        }
    }
}

@Composable
private fun PlatformContactRequestSheet(
    char: CharacterProfile,
    currentChannel: String,
    isPureAnon: Boolean,
    theme: PlatformDmTheme,
    onDismiss: () -> Unit,
    onPick: (String, Boolean) -> Unit,
) {
    val askItems = buildList {
        if (!char.lineUnlocked) {
            add("要她的私人 LINE" to "在这边聊得挺投缘的，要不要加个私人 LINE 聊呀？")
        }
        add("询问她还玩哪些平台" to "你平时还玩 LINE、X 或者别的平台吗？方便的话发张名片给我呗")
        if (currentChannel != "x" && currentChannel != "x_alt") {
            add("要她的 X 主号 / 小号" to "你有玩 X 吗？把你的 X 账号（或者私密小号）发张名片给我看看呀")
        } else if (currentChannel == "x" && !char.altUnlocked) {
            add("试探要她的 X 私密小号" to "除了这个大号，你是不是还有个偷偷发私密日常的 X 小号呀？发我看看呗")
        }
        if (currentChannel != "onlyfans") {
            add("要她的 OnlyFans" to "你有开 OnlyFans 吗？有的话把主页名片发我，我去订阅支持你")
        }
        if (currentChannel != "phub") {
            add("要她的 PornHub 频道" to "你有自己的 PornHub 频道吗？可以把名片发给我看看吗")
        }
        if (currentChannel != "pure" && !isPureAnon) {
            add("要她的 Pure 闪约号" to "你晚上会不会也在玩 Pure 闪约呀？有的话发我看看？")
        }
    }

    val sheetBg = if (theme.lightTheme) Color.White else Color(0xFF1A1B20)
    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color(0x77000000))
            .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null, onClick = onDismiss),
        contentAlignment = Alignment.BottomCenter,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(max = 440.dp)
                .clip(RoundedCornerShape(topStart = 18.dp, topEnd = 18.dp))
                .background(sheetBg)
                .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) {}
                .navigationBarsPadding()
                .padding(bottom = 12.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text("跨平台联系方式（点击可先改字）", color = theme.ink, fontWeight = FontWeight.Bold, fontSize = 15.5.sp)
                IconButton(onClick = onDismiss, modifier = Modifier.size(28.dp)) {
                    Icon(Icons.Default.Close, contentDescription = "关闭", tint = theme.sub, modifier = Modifier.size(18.dp))
                }
            }
            HorizontalDivider(color = theme.border, thickness = 0.5.dp)
            Column(modifier = Modifier.verticalScroll(rememberScrollState())) {
                askItems.forEach { (label, prompt) ->
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { onPick(prompt, false) }
                            .padding(horizontal = 16.dp, vertical = 11.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(label, color = theme.ink, fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
                            Text(prompt, color = theme.sub, fontSize = 11.5.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                        Surface(
                            color = theme.accent,
                            shape = RoundedCornerShape(99.dp),
                            modifier = Modifier.clickable { onPick(prompt, true) },
                        ) {
                            Text(
                                "直接发",
                                color = theme.userText,
                                fontSize = 12.sp,
                                fontWeight = FontWeight.Bold,
                                modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                            )
                        }
                    }
                    HorizontalDivider(color = theme.border.copy(alpha = 0.5f), thickness = 0.5.dp, modifier = Modifier.padding(horizontal = 16.dp))
                }
            }
        }
    }
}
