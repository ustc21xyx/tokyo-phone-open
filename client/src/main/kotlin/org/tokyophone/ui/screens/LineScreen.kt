package org.tokyophone.ui.screens

import org.tokyophone.platform.BackHandler
import org.tokyophone.platform.rememberImagePicker
import org.tokyophone.platform.desktopUi
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.tokyophone.ui.components.AsyncImage
import kotlinx.coroutines.launch
import org.tokyophone.data.ApiClient
import org.tokyophone.model.CharacterProfile
import org.tokyophone.model.LineChatPreview
import org.tokyophone.model.LineMessage
import org.tokyophone.model.OfflinePrefill
import org.tokyophone.model.PlatformCard
import org.tokyophone.ui.components.BlurredPhotoSlot
import org.tokyophone.ui.components.LightboxImage
import org.tokyophone.ui.components.CharacterAvatar
import org.tokyophone.ui.components.PhoneHomeGesturePill
import org.tokyophone.ui.components.formatWorldClockHm
import org.tokyophone.ui.theme.AppColors
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.border
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.grid.itemsIndexed
import androidx.compose.ui.composed
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Outline
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathOperation
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import kotlinx.coroutines.delay
import org.tokyophone.ui.components.LineIcons
import org.tokyophone.ui.components.rememberPersistedLazyListState

@OptIn(ExperimentalFoundationApi::class)
@Composable
fun LineScreen(
    api: ApiClient,
    initialCharId: String?,
    hasExternalBack: Boolean = false,
    onBack: () -> Unit = {},
    onBackHome: () -> Unit,
    onOpenImage: (String, String) -> Unit,
    onOpenImageGallery: (List<LightboxImage>, Int) -> Unit = { imgs, idx -> imgs.getOrNull(idx)?.let { onOpenImage(it.url, it.caption) } },
    onToast: (String, String) -> Unit,
    onEditCharacter: (CharacterProfile) -> Unit,
    onActiveCharChanged: (String?) -> Unit = {},
    onOpenPlatform: (String, String, String) -> Unit = { _, _, _ -> },
    onOpenOfflineSession: (String) -> Unit = {},
    onOpenOfflinePrefill: (OfflinePrefill) -> Unit = {},
) {
    val scope = rememberCoroutineScope()
    val dataRev by api.dataVersion.collectAsState()
    val pendingChars by api.pendingLineChars.collectAsState()
    val bufferedCounts by api.bufferedLineCounts.collectAsState()
    val draftsMap by api.lineDrafts.collectAsState()
    val activeRenders by api.activeMediaRenders.collectAsState()
    val expandingList by api.expandingCharacters.collectAsState()
    val expandingIds = remember(expandingList) { expandingList.map { it.id }.toSet() }
    var chats by remember { mutableStateOf(api.cachedLineChats) }
    var allChars by remember { mutableStateOf(api.cachedCharacters) }
    var activeChar by remember { mutableStateOf<CharacterProfile?>(null) }
    var messages by remember { mutableStateOf<List<LineMessage>>(emptyList()) }
    var loadingList by remember { mutableStateOf(api.cachedLineChats.isEmpty()) }
    var searchQuery by remember { mutableStateOf("") }
    val sending = activeChar?.id?.let { pendingChars.contains(it) } == true
    var inputField by remember(activeChar?.id) {
        val saved = activeChar?.id?.let { api.getLineDraft(it) }.orEmpty()
        mutableStateOf(TextFieldValue(text = saved, selection = TextRange(saved.length)))
    }

    val syncedDraft = activeChar?.id?.let { draftsMap[it] }.orEmpty()
    LaunchedEffect(activeChar?.id, syncedDraft) {
        if (api.accountMode && inputField.text != syncedDraft) {
            inputField = TextFieldValue(text = syncedDraft, selection = TextRange(syncedDraft.length))
        }
    }

    LaunchedEffect(dataRev, activeChar?.id) {
        if (api.cachedLineChats.isNotEmpty()) chats = api.cachedLineChats
        if (api.cachedCharacters.isNotEmpty()) allChars = api.cachedCharacters
        activeChar?.id?.let { cid ->
            api.cachedLineMessages[cid]?.let { (cc, mm) ->
                activeChar = api.cachedCharacters.find { it.id == cid } ?: cc
                messages = mm.distinctBy { it.id }
            } ?: api.cachedCharacters.find { it.id == cid }?.let { freshChar ->
                activeChar = freshChar
            }
        }
    }
    var pickedImageUri by remember(activeChar?.id) {
        mutableStateOf<String?>(activeChar?.id?.let { api.getLineDraftImage(it) })
    }
    var showAddFriendSheet by remember { mutableStateOf(false) }
    var showProfileDialog by remember { mutableStateOf(false) }
    var showPlatformSheet by remember { mutableStateOf(false) }
    var renderingMsgIds by remember { mutableStateOf<Set<String>>(emptySet()) }

    val photoPicker = rememberImagePicker { uri ->
        if (uri != null) {
            pickedImageUri = uri
            activeChar?.id?.let { api.setLineDraftImage(it, uri) }
        }
    }

    fun refreshChats() {
        scope.launch {
            runCatching {
                chats = api.getLineChats()
                allChars = api.getCharacters()
            }.onFailure {
                if (it is kotlinx.coroutines.CancellationException) throw it
                onToast("LINE", it.message ?: "网络连接失败")
            }
            loadingList = false
        }
    }

    fun openChat(charId: String) {
        // 0ms instant open from memory cache if already loaded once
        api.cachedLineMessages[charId]?.let { (cachedChar, cachedMsgs) ->
            activeChar = cachedChar
            messages = cachedMsgs
        }
        scope.launch {
            runCatching {
                val (c, msgs) = api.getLineMessages(charId)
                activeChar = c
                messages = msgs
                refreshChats()
            }.onFailure {
                if (it is kotlinx.coroutines.CancellationException) throw it
                onToast("LINE", it.message ?: "打开聊天失败")
            }
        }
    }

    LaunchedEffect(initialCharId) {
        refreshChats()
        if (!initialCharId.isNullOrBlank()) {
            openChat(initialCharId)
        }
    }

    LaunchedEffect(activeChar?.id) {
        onActiveCharChanged(activeChar?.id)
    }

    var leftInitialChatToList by remember(initialCharId) { mutableStateOf(false) }

    fun handleBack() {
        when {
            activeChar != null -> {
                if (hasExternalBack && !leftInitialChatToList && !initialCharId.isNullOrBlank() && activeChar?.id == initialCharId) {
                    onBack()
                } else {
                    leftInitialChatToList = true
                    activeChar = null
                }
            }
            searchQuery.isNotBlank() -> searchQuery = ""
            else -> onBack()
        }
    }

    // Hierarchical back gesture: External jump -> return to caller app; otherwise Chat room -> Chat list -> Home
    BackHandler(enabled = hasExternalBack || activeChar != null || searchQuery.isNotBlank()) {
        handleBack()
    }

    // Overlays that belong to the open chat.
    var callOpen by remember(activeChar?.id) { mutableStateOf(false) }
    var chatMenuOpen by remember(activeChar?.id) { mutableStateOf(false) }
    var photosOpen by remember(activeChar?.id) { mutableStateOf(false) }
    var chatSearchOpen by remember(activeChar?.id) { mutableStateOf(false) }
    var chatQuery by remember(activeChar?.id) { mutableStateOf("") }
    var emojiOpen by remember(activeChar?.id) { mutableStateOf(false) }
    var quickOutingOpen by remember(activeChar?.id) { mutableStateOf(false) }

    val overlayOpen = showAddFriendSheet || showProfileDialog || showPlatformSheet || callOpen ||
        chatMenuOpen || photosOpen || chatSearchOpen || emojiOpen || quickOutingOpen
    BackHandler(enabled = overlayOpen) {
        when {
            callOpen -> callOpen = false
            photosOpen -> photosOpen = false
            quickOutingOpen -> quickOutingOpen = false
            showPlatformSheet -> showPlatformSheet = false
            showProfileDialog -> showProfileDialog = false
            chatMenuOpen -> chatMenuOpen = false
            chatSearchOpen -> { chatSearchOpen = false; chatQuery = "" }
            emojiOpen -> emojiOpen = false
            else -> showAddFriendSheet = false
        }
    }

    fun addFriend(target: CharacterProfile) {
        scope.launch {
            runCatching {
                api.unlockLine(target.id, "LINE ID 添加")
                openChat(target.id)
            }
        }
    }

    if (activeChar == null) {
        // ═══ CHAT LIST AND TABS ═══
        val query = searchQuery.trim()
        val filteredChats = remember(chats, query) {
            if (query.isEmpty()) chats
            else chats.filter {
                it.character.name.contains(query, ignoreCase = true) ||
                    it.lastMessage?.content?.contains(query, ignoreCase = true) == true
            }
        }
        val enabledChars = allChars.filter { it.isEnabled }

        Box(Modifier.fillMaxSize()) {
            Column(modifier = Modifier.fillMaxSize().background(Color.White).statusBarsPadding()) {
                LineListHeader(
                    title = "聊天",
                    showActions = true,
                    onAddFriend = { showAddFriendSheet = true },
                    onRefresh = { refreshChats() },
                )
                LineSearchField(searchQuery, { searchQuery = it }, Modifier.padding(horizontal = 16.dp, vertical = 4.dp))
                Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
                    if (loadingList) {
                        CircularProgressIndicator(
                            color = AppColors.LineGreen,
                            modifier = Modifier.align(Alignment.Center).size(26.dp),
                            strokeWidth = 2.5.dp,
                        )
                    } else {
                        val chatsScrollKey = if (query.isEmpty()) "line:chats" else "line:chats:q:$query"
                        LazyColumn(
                            state = rememberPersistedLazyListState(
                                api = api,
                                scrollKey = chatsScrollKey,
                                itemCount = filteredChats.size,
                            ),
                            modifier = Modifier.fillMaxSize(),
                        ) {
                            items(filteredChats, key = { it.character.id }) { item ->
                                val c = item.character
                                LineChatRow(
                                    item = item,
                                    api = api,
                                    draft = draftsMap[c.id].orEmpty().trim(),
                                    typing = expandingIds.contains(c.id) || c.isExpanding || pendingChars.contains(c.id),
                                    onClick = { openChat(c.id) },
                                )
                            }
                        }
                    }
                }
                PhoneHomeGesturePill(lightTheme = true, onGoHome = onBackHome)
            }

            if (showAddFriendSheet) {
                LineAddFriendPage(
                    candidates = enabledChars.filter { !it.lineUnlocked },
                    api = api,
                    onClose = { showAddFriendSheet = false },
                    onAdd = {
                        showAddFriendSheet = false
                        addFriend(it)
                    },
                    onCreatedMale = { created ->
                        showAddFriendSheet = false
                        refreshChats()
                        openChat(created.id)
                    },
                    onToast = onToast,
                )
            }
        }
        return
    }

    // ═══ CHAT ROOM ═══
    val c = activeChar!!
    // distinctBy keeps LazyColumn keys unique; reversedMessages anchors index 0 at the bottom so IME rise pushes messages up smoothly!
    val uniqueMessages = remember(messages) { messages.distinctBy { it.id } }
    val reversedMessages = remember(uniqueMessages) { uniqueMessages.asReversed() }
    val isTypingVisible = sending || expandingIds.contains(c.id) || c.isExpanding
    val chatListState = remember(c.id) {
        androidx.compose.foundation.lazy.LazyListState(
            firstVisibleItemIndex = 0,
            firstVisibleItemScrollOffset = 0,
        )
    }
    var settledCharId by remember { mutableStateOf("") }
    var prevMsgCount by remember(c.id) { mutableIntStateOf(uniqueMessages.size) }
    LaunchedEffect(c.id, uniqueMessages.size, uniqueMessages.lastOrNull()?.id, isTypingVisible) {
        if (uniqueMessages.isNotEmpty() || isTypingVisible) {
            if (settledCharId != c.id || prevMsgCount == 0) {
                chatListState.scrollToItem(0, 0)
                settledCharId = c.id
            } else if (uniqueMessages.size > prevMsgCount || isTypingVisible) {
                if (chatListState.firstVisibleItemIndex <= 6) {
                    chatListState.animateScrollToItem(0, 0)
                }
            }
            prevMsgCount = uniqueMessages.size
        }
    }

    var editingLineMsg by remember(c.id) { mutableStateOf<LineMessage?>(null) }
    var editingPhotoPromptMsg by remember(c.id) { mutableStateOf<LineMessage?>(null) }

    fun deleteMessage(id: String, cascade: Boolean = false) {
        val target = uniqueMessages.find { it.id == id }
        scope.launch {
            runCatching {
                api.deleteLineMessage(id, cascade = cascade)
                messages = if (cascade && target != null) {
                    messages.filter { it.createdAt < target.createdAt && it.id != id }
                } else {
                    messages.filterNot { it.id == id }
                }
                api.cachedLineMessages[c.id] = c to messages
                runCatching { api.getLineChats() }
            }
        }
    }

    fun regenerateFromMessage(target: LineMessage, editedUserText: String? = null) {
        val anchorUser = if (target.sender == "user") {
            target
        } else {
            uniqueMessages.lastOrNull { it.sender == "user" && it.createdAt <= target.createdAt }
        }
        if (anchorUser == null) {
            onToast("LINE", "前面没有可重新回复的消息")
            return
        }
        val nextText = (editedUserText ?: anchorUser.content).trim()
        if (nextText.isEmpty()) {
            onToast("LINE", "图片或卡片消息请直接重新发送")
            return
        }
        scope.launch {
            runCatching {
                api.deleteLineMessage(anchorUser.id, cascade = true)
                messages = messages.filter { it.createdAt < anchorUser.createdAt && it.id != anchorUser.id }
                api.cachedLineMessages[c.id] = c to messages
                api.sendLineMessageInBackground(
                    char = c,
                    content = nextText,
                    imageUri = null,
                    immediate = true,
                )
            }.onFailure {
                onToast("LINE", "重生成失败：${it.message ?: ""}")
            }
        }
    }

    editingLineMsg?.let { targetMsg ->
        var editTxt by remember(targetMsg.id) { mutableStateOf(targetMsg.content) }
        var savingEdit by remember(targetMsg.id) { mutableStateOf(false) }
        val isUserBubble = targetMsg.sender == "user"
        AlertDialog(
            onDismissRequest = { if (!savingEdit) editingLineMsg = null },
            containerColor = Color.White,
            title = { Text(if (isUserBubble) "编辑已发消息" else "编辑消息内容", color = LineInk, fontWeight = FontWeight.Bold, fontSize = 16.sp) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    OutlinedTextField(
                        value = editTxt,
                        onValueChange = { editTxt = it },
                        minLines = 2,
                        maxLines = 8,
                        colors = OutlinedTextFieldDefaults.colors(
                            focusedTextColor = LineInk,
                            unfocusedTextColor = LineInk,
                            focusedBorderColor = AppColors.LineGreen,
                            unfocusedBorderColor = Color(0xFFD0D4DC),
                        ),
                        modifier = Modifier.fillMaxWidth(),
                    )
                    if (isUserBubble) {
                        TextButton(
                            enabled = !savingEdit && editTxt.isNotBlank(),
                            onClick = {
                                val t = editTxt.trim()
                                editingLineMsg = null
                                regenerateFromMessage(targetMsg, t)
                            },
                            contentPadding = PaddingValues(horizontal = 4.dp, vertical = 0.dp),
                        ) {
                            Text("保存修改并让 ${c.name} 重新回复", color = AppColors.LineGreen, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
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
                            }.onFailure {
                                onToast("LINE", "编辑失败：${it.message ?: ""}")
                            }
                            savingEdit = false
                            editingLineMsg = null
                        }
                    },
                ) { Text("保存修改", color = Color(0xFF4A6EE0), fontWeight = FontWeight.Bold) }
            },
            dismissButton = {
                TextButton(enabled = !savingEdit, onClick = { editingLineMsg = null }) { Text("取消", color = LineSub) }
            },
        )
    }

    val canSend = inputField.text.isNotBlank() || pickedImageUri != null
    fun send() {
        if (!canSend) return
        val txt = inputField.text.trim()
        val img = pickedImageUri
        val sentForCharId = c.id
        inputField = TextFieldValue(text = "")
        pickedImageUri = null
        api.clearLineDraft(sentForCharId)
        scope.launch { runCatching { chatListState.scrollToItem(0, 0) } }
        api.sendLineMessageInBackground(
            char = c,
            content = txt,
            imageUri = img,
            immediate = true,
            onErrorRestore = {
                if (api.getLineDraft(sentForCharId).isBlank()) {
                    api.setLineDraft(sentForCharId, txt)
                    api.setLineDraftImage(sentForCharId, img)
                }
                if (activeChar?.id == sentForCharId && inputField.text.isBlank()) {
                    inputField = TextFieldValue(text = txt, selection = TextRange(txt.length))
                    pickedImageUri = img
                }
            },
        )
    }

    Box(Modifier.fillMaxSize()) {
        Column(modifier = Modifier.fillMaxSize().background(LineRoomBg).statusBarsPadding().imePadding()) {
            if (chatSearchOpen) {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(start = 12.dp, top = 8.dp, bottom = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    LineSearchField(chatQuery, { chatQuery = it }, Modifier.weight(1f))
                    Text(
                        "取消",
                        color = LineInk,
                        fontSize = 15.sp,
                        modifier = Modifier.clickable { chatSearchOpen = false; chatQuery = "" }.padding(horizontal = 14.dp, vertical = 8.dp),
                    )
                }
            } else {
                LineRoomHeader(
                    name = c.name,
                    onBack = { handleBack() },
                    onName = { showProfileDialog = true },
                    onQuickOuting = { quickOutingOpen = true; emojiOpen = false },
                    onSearch = { chatSearchOpen = true; emojiOpen = false },
                    onCall = { callOpen = true },
                    onMenu = { chatMenuOpen = true },
                )
            }

            if (chatSearchOpen) {
                val q = chatQuery.trim()
                val hits = if (q.isEmpty()) emptyList()
                else uniqueMessages.withIndex().filter { it.value.content.contains(q, ignoreCase = true) }.reversed()
                LazyColumn(modifier = Modifier.weight(1f).fillMaxWidth().background(Color.White)) {
                    items(hits, key = { it.value.id }) { hit ->
                        val m = hit.value
                        Column(
                            modifier = Modifier.fillMaxWidth().clickable {
                                chatSearchOpen = false
                                chatQuery = ""
                                val revTarget = (uniqueMessages.lastIndex - hit.index).coerceAtLeast(0) + (if (isTypingVisible) 1 else 0)
                                scope.launch { chatListState.scrollToItem(revTarget) }
                            }.padding(horizontal = 16.dp, vertical = 10.dp),
                        ) {
                            Row(horizontalArrangement = Arrangement.SpaceBetween, modifier = Modifier.fillMaxWidth()) {
                                Text(if (m.sender == "user") "你" else c.name, color = LineInk, fontSize = 13.sp, fontWeight = FontWeight.Bold)
                                Text(lineDayLabel(m, api.currentEstimatedWorldMs()), color = LineSub, fontSize = 12.sp)
                            }
                            Text(m.content, color = Color(0xFF444444), fontSize = 14.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
                        }
                        HorizontalDivider(color = LineHair, thickness = 0.5.dp)
                    }
                    if (q.isNotEmpty() && hits.isEmpty()) item { LineEmpty("没有找到相关消息", Modifier.fillMaxWidth().height(200.dp)) }
                }
            } else {
                LazyColumn(
                    state = chatListState,
                    reverseLayout = true,
                    verticalArrangement = Arrangement.Bottom,
                    modifier = Modifier.weight(1f).fillMaxWidth(),
                    contentPadding = PaddingValues(start = 10.dp, end = 10.dp, top = 6.dp, bottom = 10.dp),
                ) {
                    if (isTypingVisible) {
                        item(key = "__line_typing_row__") {
                            Box(Modifier.padding(top = 8.dp)) {
                                LineTypingRow(c, api)
                            }
                        }
                    }
                    val chatPhotoMsgs = uniqueMessages.filter { it.imageUrl.isNotBlank() }
                    val chatGallery = chatPhotoMsgs.map { msg ->
                        LightboxImage(api.resolveMediaUrl(msg.imageUrl), msg.imageCaption.ifBlank { c.name })
                    }
                    itemsIndexed(reversedMessages, key = { _, m -> m.id }) { revIdx, m ->
                        val chronoIdx = uniqueMessages.lastIndex - revIdx
                        val previous = uniqueMessages.getOrNull(chronoIdx - 1)
                        val day = lineDayLabel(m, api.currentEstimatedWorldMs())
                        val newDay = previous == null || lineDayLabel(previous, api.currentEstimatedWorldMs()) != day
                        LineMessageRow(
                            m = m,
                            c = c,
                            api = api,
                            dayLabel = if (newDay) day else null,
                            firstOfGroup = newDay || previous?.sender != m.sender,
                            isRendering = activeRenders.contains("line:${m.id}") || renderingMsgIds.contains(m.id),
                            onAvatar = { showProfileDialog = true },
                            onOpenImage = { url, cap ->
                                val idx = chatPhotoMsgs.indexOfFirst { it.id == m.id }
                                if (idx >= 0 && chatGallery.isNotEmpty()) {
                                    onOpenImageGallery(chatGallery, idx)
                                } else {
                                    onOpenImage(url, cap)
                                }
                            },
                            onOpenCard = { card -> onOpenPlatform(card.platform, card.charId.ifBlank { c.id }, card.itemId) },
                            onRender = {
                                api.renderMediaInBackground("line:${m.id}", "LINE", "LINE") {
                                    api.renderLinePhoto(m.id)
                                    api.getLineMessages(c.id)
                                }
                            },
                            onEdit = { editingLineMsg = m },
                            onEditPhotoPrompt = { editingPhotoPromptMsg = m },
                            onRegenerate = { regenerateFromMessage(m) },
                            onDelete = { cascade -> deleteMessage(m.id, cascade = cascade) },
                        )
                    }
                }
            }

            pickedImageUri?.let { picked ->
                Row(
                    modifier = Modifier.fillMaxWidth().background(Color.White).padding(start = 14.dp, top = 8.dp),
                    verticalAlignment = Alignment.Top,
                ) {
                    AsyncImage(
                        model = picked,
                        contentDescription = "已选照片",
                        contentScale = ContentScale.Crop,
                        modifier = Modifier.size(68.dp).clip(RoundedCornerShape(10.dp)),
                    )
                    LineIconButton(LineIcons.Close, "移除照片", size = 15.dp) {
                        pickedImageUri = null
                        api.setLineDraftImage(c.id, null)
                    }
                }
            }

            // Composer: the draft is saved per chat, and sending stays available while a reply is pending.
            Row(
                modifier = Modifier.fillMaxWidth().background(Color.White).padding(horizontal = 4.dp, vertical = 6.dp),
                verticalAlignment = Alignment.Bottom,
            ) {
                LineIconButton(LineIcons.Plus, "名片与邀请") { showPlatformSheet = true }
                LineIconButton(LineIcons.Photo, if (desktopUi) "选择图片" else "相册") { photoPicker() }
                Row(
                    modifier = Modifier.weight(1f).heightIn(min = 40.dp).clip(RoundedCornerShape(20.dp)).background(LineField)
                        .padding(start = 14.dp, end = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    androidx.compose.foundation.text.BasicTextField(
                        value = inputField,
                        onValueChange = { next ->
                            inputField = next
                            api.setLineDraft(c.id, next.text)
                        },
                        textStyle = LocalTextStyle.current.copy(color = LineInk, fontSize = 15.5.sp),
                        maxLines = 5,
                        decorationBox = { inner ->
                            Box(modifier = Modifier.padding(vertical = 9.dp)) {
                                if (inputField.text.isEmpty()) Text("Aa", color = Color(0xFFB0B4BA), fontSize = 15.5.sp)
                                inner()
                            }
                        },
                        modifier = Modifier.weight(1f).onFocusChanged { focus ->
                            if (focus.isFocused && chatListState.firstVisibleItemIndex <= 4) {
                                scope.launch { runCatching { chatListState.animateScrollToItem(0, 0) } }
                            }
                        },
                    )
                    LineIconButton(LineIcons.Smile, "表情", size = 22.dp, tint = Color(0xFF6E737A)) { emojiOpen = !emojiOpen }
                }
                if (canSend) {
                    LineIconButton(LineIcons.Send, "发送", tint = Color(0xFF4A6EE0)) { send() }
                } else {
                    LineIconButton(LineIcons.Mic, "语音消息") { onToast("LINE", "麦克风暂时无法使用") }
                }
            }
            if (emojiOpen) {
                LazyVerticalGrid(
                    columns = GridCells.Fixed(8),
                    modifier = Modifier.fillMaxWidth().height(132.dp).background(Color.White).padding(horizontal = 8.dp),
                ) {
                    items(LineEmoji) { emoji ->
                        Box(
                            modifier = Modifier.height(44.dp).clickable {
                                val start = inputField.selection.min
                                val text = inputField.text.replaceRange(start, inputField.selection.max, emoji)
                                inputField = TextFieldValue(text = text, selection = TextRange(start + emoji.length))
                                api.setLineDraft(c.id, text)
                            },
                            contentAlignment = Alignment.Center,
                        ) { Text(emoji, fontSize = 24.sp) }
                    }
                }
            }
            PhoneHomeGesturePill(lightTheme = true, onGoHome = onBackHome)
        }

        if (chatMenuOpen) {
            LineChatMenu(
                name = c.name,
                onDismiss = { chatMenuOpen = false },
                entries = listOf(
                    Triple("个人资料", LineIcons.AddFriend) { chatMenuOpen = false; showProfileDialog = true },
                    Triple("完整档案", Icons.Default.AccountBox) { chatMenuOpen = false; onEditCharacter(c) },
                    Triple("快速出行", LineIcons.Outing) { chatMenuOpen = false; quickOutingOpen = true },
                    Triple("搜索聊天内容", LineIcons.Search) { chatMenuOpen = false; chatSearchOpen = true },
                    Triple("照片", LineIcons.Photo) { chatMenuOpen = false; photosOpen = true },
                    Triple("语音通话", LineIcons.Phone) { chatMenuOpen = false; callOpen = true },
                    Triple("名片与邀请", LineIcons.Plus) { chatMenuOpen = false; showPlatformSheet = true },
                ),
            )
        }

        if (quickOutingOpen) {
            LineQuickOutingSheet(
                c = c,
                api = api,
                onDismiss = { quickOutingOpen = false },
                onGoOfflinePrefill = { loc, prompt, quick ->
                    quickOutingOpen = false
                    onOpenOfflinePrefill(
                        OfflinePrefill(
                            charIds = listOf(c.id),
                            location = loc,
                            openingPrompt = prompt,
                            timePreset = "auto",
                            quickMode = quick,
                        ),
                    )
                },
                onLaunchOuting = { loc, prompt, quick ->
                    if (api.activeOfflineCreating.value) return@LineQuickOutingSheet
                    api.activeOfflineCreating.value = true
                    quickOutingOpen = false
                    api.appScope.launch {
                        runCatching {
                            val detail = api.createOfflineSession(
                                characterIds = listOf(c.id),
                                location = loc,
                                openingPrompt = prompt,
                                timePreset = "auto",
                                asyncMode = true,
                                quickMode = quick,
                            )
                            kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Main) {
                                onOpenOfflineSession(detail.session.id)
                                if (quick) {
                                    onToast("外出", "已开始与 ${c.name} 速通出行，完成后自动结算")
                                }
                            }
                        }.onFailure { err ->
                            kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Main) {
                                onToast("外出", "启动失败：${err.message ?: ""}")
                            }
                        }
                        api.activeOfflineCreating.value = false
                    }
                },
            )
        }

        if (photosOpen) {
            LinePhotosPage(uniqueMessages, api, onClose = { photosOpen = false }, onOpenImageGallery = onOpenImageGallery)
        }

        if (showProfileDialog) {
            LineProfilePage(
                c = c,
                api = api,
                expanding = expandingIds.contains(c.id) || c.isExpanding,
                onClose = { showProfileDialog = false },
                onCall = { showProfileDialog = false; callOpen = true },
                onDossier = { showProfileDialog = false; onEditCharacter(c) },
                onOpenImage = onOpenImage,
                onOpenPlatform = { platform -> showProfileDialog = false; onOpenPlatform(platform, c.id, "") },
                onComplete = {
                    api.expandCharacterInBackground(c.id, c.name)
                    onToast("LINE", "${c.name} 的资料更新中")
                },
                onDeleteContact = if (c.isMale) {
                    {
                        scope.launch {
                            runCatching {
                                api.deleteCharacter(c.id)
                                showProfileDialog = false
                                activeChar = null
                                runCatching { api.getCharacters() }
                                refreshChats()
                                onToast("LINE", "已删除联系人 ${c.name}")
                            }.onFailure { err ->
                                onToast("LINE", "删除失败：${err.message ?: ""}")
                            }
                        }
                    }
                } else null,
            )
        }

        if (showPlatformSheet) {
            LinePlatformSheet(
                c = c,
                onDismiss = { showPlatformSheet = false },
                onPick = { text, sendNow ->
                    showPlatformSheet = false
                    if (sendNow) {
                        api.sendLineMessageInBackground(char = c, content = text, imageUri = null, immediate = true)
                    } else {
                        inputField = TextFieldValue(text = text, selection = TextRange(text.length))
                        api.setLineDraft(c.id, text)
                    }
                },
            )
        }

        editingPhotoPromptMsg?.let { target ->
            var draftTags by remember(target.id) { mutableStateOf(target.imageSceneTags) }
            AlertDialog(
                onDismissRequest = { editingPhotoPromptMsg = null },
                containerColor = Color.White,
                title = { Text("修改画面提示词并重绘", color = LineInk, fontSize = 16.sp, fontWeight = FontWeight.SemiBold) },
                text = {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text(
                            "编辑英文 Danbooru 画面标签（会自动保留原出镜角色锚点）",
                            color = LineSub,
                            fontSize = 12.sp,
                        )
                        OutlinedTextField(
                            value = draftTags,
                            onValueChange = { draftTags = it },
                            minLines = 4,
                            maxLines = 8,
                            modifier = Modifier.fillMaxWidth(),
                            shape = RoundedCornerShape(10.dp),
                            colors = OutlinedTextFieldDefaults.colors(
                                focusedTextColor = LineInk,
                                unfocusedTextColor = LineInk,
                                cursorColor = AppColors.LineGreen,
                                focusedBorderColor = AppColors.LineGreen,
                                unfocusedBorderColor = Color(0xFFD1D5DB),
                                focusedContainerColor = Color(0xFFF9FAFB),
                                unfocusedContainerColor = Color(0xFFF9FAFB),
                            ),
                        )
                    }
                },
                confirmButton = {
                    TextButton(
                        onClick = {
                            val next = draftTags.trim()
                            if (next.isBlank()) {
                                onToast("LINE", "提示词不能为空")
                                return@TextButton
                            }
                            editingPhotoPromptMsg = null
                            api.renderMediaInBackground("line:${target.id}", "LINE", "LINE") {
                                api.renderLinePhoto(target.id, outfitMode = "custom", sceneTags = next)
                                api.getLineMessages(c.id)
                            }
                            onToast("LINE", "已开始按新提示词重绘")
                        },
                    ) {
                        Text("保存并重绘", color = AppColors.LineGreen, fontWeight = FontWeight.SemiBold)
                    }
                },
                dismissButton = {
                    TextButton(onClick = { editingPhotoPromptMsg = null }) {
                        Text("取消", color = LineSub)
                    }
                },
            )
        }

        if (callOpen) LineCallScreen(c, api, onEnd = { callOpen = false })
    }
}

// ───────────────────────── building blocks ─────────────────────────

private val LineInk = Color(0xFF111111)
private val LineSub = Color(0xFF8C9097)
private val LineHair = Color(0xFFEBECEE)
private val LineField = Color(0xFFF3F4F5)
private val LineRoomBg = Color(0xFF8CABD9)
private val LineSelfBubble = Color(0xFF78E37B)
private val LineMeta = Color(0xFF42557A)
private val LineEmoji = listOf(
    "😊", "😂", "🥹", "😳", "😘", "🥰", "😏", "🤔", "😴", "😭", "😤", "🙈",
    "👍", "🙏", "👌", "👋", "❤️", "💕", "✨", "🎉", "☕", "🍰", "🌙", "☔",
)

private fun lineFormat(pattern: String, ms: Long, world: Boolean): String =
    SimpleDateFormat(pattern, Locale.CHINA).apply {
        if (world) timeZone = TimeZone.getTimeZone("UTC")
    }.format(Date(ms))

/** "今天", "昨天" or a date, measured on the in-game clock when the message carries one. */
private fun lineDayLabel(m: LineMessage, worldNow: Long): String {
    val world = m.worldTimeMs > 0L
    val time = if (world) m.worldTimeMs else m.createdAt
    if (time <= 0L) return ""
    val now = if (world && worldNow > 0L) worldNow else System.currentTimeMillis()
    val day = lineFormat("yyyyMMdd", time, world)
    return when (day) {
        lineFormat("yyyyMMdd", now, world) -> "今天"
        lineFormat("yyyyMMdd", now - 86_400_000L, world) -> "昨天"
        else -> lineFormat("M月d日 EEE", time, world)
    }
}

private fun lineListTime(m: LineMessage?, worldNow: Long): String {
    if (m == null) return ""
    return when (val day = lineDayLabel(m, worldNow)) {
        "" -> ""
        "今天" -> formatWorldClockHm(m.worldTimeMs, m.createdAt)
        "昨天" -> day
        else -> lineFormat("M/d", if (m.worldTimeMs > 0L) m.worldTimeMs else m.createdAt, m.worldTimeMs > 0L)
    }
}

@Composable
private fun LineIconButton(
    icon: ImageVector,
    label: String,
    size: Dp = 24.dp,
    tint: Color = LineInk,
    onClick: () -> Unit,
) {
    Box(
        modifier = Modifier.size(40.dp).clip(CircleShape)
            .clickable(onClickLabel = label, role = Role.Button, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Icon(icon, contentDescription = label, tint = tint, modifier = Modifier.size(size))
    }
}

@Composable
private fun LineEmpty(text: String, modifier: Modifier = Modifier.fillMaxSize()) {
    Box(modifier, contentAlignment = Alignment.Center) { Text(text, color = LineSub, fontSize = 14.sp) }
}

@Composable
private fun LineSectionTitle(text: String) {
    Text(
        text,
        color = LineSub,
        fontSize = 13.sp,
        modifier = Modifier.padding(start = 16.dp, top = 14.dp, bottom = 4.dp),
    )
}

@Composable
private fun LineOutlineButton(text: String, onClick: () -> Unit) {
    Box(
        modifier = Modifier.height(30.dp).clip(RoundedCornerShape(6.dp))
            .border(1.dp, Color(0xFFD5D7DB), RoundedCornerShape(6.dp))
            .clickable(role = Role.Button, onClick = onClick).padding(horizontal = 14.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(text, color = LineInk, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
    }
}

@Composable
private fun LineListHeader(title: String, showActions: Boolean, onAddFriend: () -> Unit, onRefresh: () -> Unit) {
    var menu by remember { mutableStateOf(false) }
    Row(
        modifier = Modifier.fillMaxWidth().height(54.dp).padding(start = 16.dp, end = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(title, color = LineInk, fontSize = 21.sp, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
        if (showActions) {
            LineIconButton(LineIcons.AddFriend, "添加好友", onClick = onAddFriend)
            Box {
                Box(
                    modifier = Modifier.size(40.dp).clip(CircleShape).clickable(onClickLabel = "更多") { menu = true },
                    contentAlignment = Alignment.Center,
                ) { Icon(Icons.Default.MoreVert, contentDescription = "更多", tint = LineInk, modifier = Modifier.size(22.dp)) }
                DropdownMenu(expanded = menu, onDismissRequest = { menu = false }, modifier = Modifier.background(Color.White)) {
                    DropdownMenuItem(text = { Text("刷新", color = LineInk) }, onClick = { menu = false; onRefresh() })
                }
            }
        }
    }
}

@Composable
private fun LineSearchField(value: String, onValueChange: (String) -> Unit, modifier: Modifier = Modifier) {
    Row(
        modifier = modifier.fillMaxWidth().height(38.dp).clip(RoundedCornerShape(8.dp)).background(LineField)
            .padding(horizontal = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Icon(LineIcons.Search, contentDescription = null, tint = Color(0xFF9A9EA5), modifier = Modifier.size(18.dp))
        androidx.compose.foundation.text.BasicTextField(
            value = value,
            onValueChange = onValueChange,
            singleLine = true,
            textStyle = LocalTextStyle.current.copy(color = LineInk, fontSize = 14.sp),
            decorationBox = { inner ->
                Box {
                    if (value.isEmpty()) Text("搜索", color = Color(0xFF9A9EA5), fontSize = 14.sp)
                    inner()
                }
            },
            modifier = Modifier.weight(1f),
        )
        if (value.isNotEmpty()) {
            Icon(
                Icons.Default.Cancel,
                contentDescription = "清空",
                tint = Color(0xFFB4B8BE),
                modifier = Modifier.size(17.dp).clickable { onValueChange("") },
            )
        }
    }
}

@Composable
private fun LineContactRow(
    c: CharacterProfile,
    api: ApiClient,
    subtitle: String,
    trailing: @Composable () -> Unit = {},
    onClick: (() -> Unit)? = null,
) {
    Row(
        modifier = Modifier.fillMaxWidth()
            .then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier)
            .padding(horizontal = 16.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        CharacterAvatar(c.name, c.avatarUrl, api, size = 46.dp)
        Column(modifier = Modifier.weight(1f)) {
            Text(c.name, color = LineInk, fontWeight = FontWeight.SemiBold, fontSize = 15.5.sp, maxLines = 1)
            Text(subtitle, color = LineSub, fontSize = 12.5.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        trailing()
    }
}

@Composable
private fun LineChatRow(
    item: LineChatPreview,
    api: ApiClient,
    draft: String,
    typing: Boolean,
    onClick: () -> Unit,
) {
    val c = item.character
    val last = item.lastMessage
    val preview = when {
        draft.isNotEmpty() -> draft
        typing -> "正在输入…"
        last == null -> "已添加为好友"
        last.content.isNotBlank() -> last.content
        last.platformCard != null -> if (last.platformCard.cardKind == "shared_post") {
            "[分享] ${last.platformCard.title.ifBlank { last.platformCard.subtitle }}"
        } else {
            "[名片] ${last.platformCard.title.ifBlank { last.platformCard.platform }}"
        }
        last.imageUrl.isNotBlank() || last.imageSceneTags.isNotBlank() -> "发送了照片"
        else -> ""
    }
    Row(
        modifier = Modifier.fillMaxWidth().clickable(onClick = onClick).padding(horizontal = 16.dp, vertical = 9.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        CharacterAvatar(c.name, c.avatarUrl, api, size = 54.dp)
        Column(modifier = Modifier.weight(1f).padding(top = 3.dp)) {
            Text(c.name, color = LineInk, fontWeight = FontWeight.SemiBold, fontSize = 16.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Row(modifier = Modifier.padding(top = 2.dp)) {
                if (draft.isNotEmpty()) Text("[草稿] ", color = Color(0xFFE0393E), fontSize = 13.5.sp)
                Text(preview, color = LineSub, fontSize = 13.5.sp, lineHeight = 18.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
            }
        }
        Column(horizontalAlignment = Alignment.End, modifier = Modifier.padding(top = 4.dp)) {
            Text(lineListTime(last, api.currentEstimatedWorldMs()), color = Color(0xFFA6AAB1), fontSize = 11.5.sp)
            if (item.unreadCount > 0) {
                Spacer(Modifier.height(6.dp))
                LineBadge(item.unreadCount)
            }
        }
    }
}

@Composable
private fun LineBadge(count: Int, modifier: Modifier = Modifier) {
    Box(
        modifier = modifier.defaultMinSize(minWidth = 19.dp, minHeight = 19.dp).clip(CircleShape)
            .background(AppColors.LineGreen).padding(horizontal = 5.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(if (count > 999) "999+" else count.toString(), color = Color.White, fontSize = 11.sp, fontWeight = FontWeight.Bold)
    }
}

@Composable
private fun LineRoomHeader(
    name: String,
    onBack: () -> Unit,
    onName: () -> Unit,
    onQuickOuting: () -> Unit,
    onSearch: () -> Unit,
    onCall: () -> Unit,
    onMenu: () -> Unit,
) {
    Row(
        modifier = Modifier.fillMaxWidth().height(52.dp).padding(horizontal = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        LineIconButton(LineIcons.Back, "返回", onClick = onBack)
        Text(
            name,
            color = LineInk,
            fontWeight = FontWeight.Bold,
            fontSize = 17.sp,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f).clickable(onClick = onName).padding(vertical = 8.dp),
        )
        LineIconButton(LineIcons.Outing, "快速出行", size = 21.dp, onClick = onQuickOuting)
        LineIconButton(LineIcons.SearchClock, "搜索", onClick = onSearch)
        LineIconButton(LineIcons.Phone, "语音通话", size = 22.dp, onClick = onCall)
        LineIconButton(LineIcons.Menu, "菜单", onClick = onMenu)
    }
}

@Composable
private fun LineQuickOutingSheet(
    c: CharacterProfile,
    api: ApiClient,
    onDismiss: () -> Unit,
    onGoOfflinePrefill: (String, String, Boolean) -> Unit,
    onLaunchOuting: (String, String, Boolean) -> Unit,
) {
    val creating by api.activeOfflineCreating.collectAsState()
    var location by remember(c.id) { mutableStateOf("") }
    var prompt by remember(c.id) { mutableStateOf("") }
    var useQuickSettle by remember(c.id) { mutableStateOf(false) }
    Box(
        Modifier.fillMaxSize().background(Color(0x66000000))
            .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null, onClick = onDismiss),
        contentAlignment = Alignment.BottomCenter,
    ) {
        Column(
            modifier = Modifier.fillMaxWidth()
                .clip(RoundedCornerShape(topStart = 16.dp, topEnd = 16.dp)).background(Color.White)
                .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) {}
                .imePadding()
                .navigationBarsPadding(),
        ) {
            LinePageHeader("与 ${c.name} 出行", onDismiss)
            HorizontalDivider(color = LineHair, thickness = 0.5.dp)
            Column(
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 14.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(10.dp))
                        .background(LineField)
                        .padding(3.dp),
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    listOf(
                        false to "沉浸逐幕",
                        true to "一轮速通",
                    ).forEach { (quickFlag, label) ->
                        val sel = useQuickSettle == quickFlag
                        Box(
                            modifier = Modifier
                                .weight(1f)
                                .clip(RoundedCornerShape(8.dp))
                                .background(if (sel) Color.White else Color.Transparent)
                                .clickable { useQuickSettle = quickFlag }
                                .padding(vertical = 7.dp),
                            contentAlignment = Alignment.Center,
                        ) {
                            Text(
                                label,
                                color = if (sel) AppColors.LineGreen else LineSub,
                                fontSize = 13.sp,
                                fontWeight = if (sel) FontWeight.Bold else FontWeight.Medium,
                            )
                        }
                    }
                }
                Text(
                    if (!useQuickSettle) "留空会自动衔接刚才 LINE 聊好的时间与地点，直接切入多轮面对面互动现场。"
                    else "一次性自动走完本场相处，并同步世界时钟与角色记忆。",
                    color = LineSub,
                    fontSize = 12.5.sp,
                    lineHeight = 18.sp,
                )
                OutlinedTextField(
                    value = location,
                    onValueChange = { location = it },
                    placeholder = { Text("见面地点（选填，留空智能选点）", fontSize = 13.5.sp, color = LineSub) },
                    singleLine = true,
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedTextColor = LineInk,
                        unfocusedTextColor = LineInk,
                        focusedBorderColor = AppColors.LineGreen,
                        unfocusedBorderColor = Color(0xFFD5D7DB),
                    ),
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = prompt,
                    onValueChange = { prompt = it },
                    placeholder = {
                        Text(
                            if (!useQuickSettle) "开场补充（选填，例如在到达出口接她回神乐坂）"
                            else "想怎么过（选填，例如按刚约好的时间去吃饭看夜景）",
                            fontSize = 13.5.sp,
                            color = LineSub,
                        )
                    },
                    minLines = 2,
                    maxLines = 4,
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedTextColor = LineInk,
                        unfocusedTextColor = LineInk,
                        focusedBorderColor = AppColors.LineGreen,
                        unfocusedBorderColor = Color(0xFFD5D7DB),
                    ),
                    modifier = Modifier.fillMaxWidth(),
                )
                Row(
                    modifier = Modifier.fillMaxWidth().padding(top = 2.dp),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    OutlinedButton(
                        onClick = { onGoOfflinePrefill(location.trim(), prompt.trim(), useQuickSettle) },
                        shape = RoundedCornerShape(10.dp),
                        border = androidx.compose.foundation.BorderStroke(1.dp, Color(0xFFD5D7DB)),
                        modifier = Modifier.weight(1f).height(44.dp),
                    ) {
                        Text("去外出页细调", color = LineInk, fontSize = 13.5.sp, fontWeight = FontWeight.SemiBold)
                    }
                    Button(
                        enabled = !creating,
                        onClick = { onLaunchOuting(location.trim(), prompt.trim(), useQuickSettle) },
                        colors = ButtonDefaults.buttonColors(containerColor = AppColors.LineGreen, contentColor = Color.White),
                        shape = RoundedCornerShape(10.dp),
                        modifier = Modifier.weight(1.2f).height(44.dp),
                    ) {
                        Text(
                            if (creating) "切入中…" else if (useQuickSettle) "速通出发" else "立即出发",
                            fontSize = 14.sp,
                            fontWeight = FontWeight.Bold,
                        )
                    }
                }
            }
        }
    }
}

/** Rounded bubble with the small pointed tail LINE puts on the first message of a group. */
private class LineBubbleShape(private val isSelf: Boolean, private val tail: Boolean) : Shape {
    override fun createOutline(size: Size, layoutDirection: LayoutDirection, density: Density): Outline {
        val nub = with(density) { 6.dp.toPx() }
        val radius = with(density) { 18.dp.toPx() }.coerceAtMost(size.height / 2f)
        val left = if (isSelf) 0f else nub
        val right = if (isSelf) size.width - nub else size.width
        val body = Path().apply { addRoundRect(RoundRect(left, 0f, right, size.height, CornerRadius(radius, radius))) }
        if (!tail) return Outline.Generic(body)
        val edge = if (isSelf) right else left
        val out = if (isSelf) 1f else -1f
        val point = Path().apply {
            moveTo(edge - out * radius, 0f)
            quadraticBezierTo(edge + out * nub * 0.2f, nub * 0.1f, edge + out * nub, 0f)
            quadraticBezierTo(edge + out * nub * 0.5f, nub * 1.3f, edge - out * nub * 0.2f, nub * 1.9f)
            lineTo(edge - out * radius, radius)
            close()
        }
        return Outline.Generic(Path.combine(PathOperation.Union, body, point))
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun LineMessageRow(
    m: LineMessage,
    c: CharacterProfile,
    api: ApiClient,
    dayLabel: String?,
    firstOfGroup: Boolean,
    isRendering: Boolean,
    onAvatar: () -> Unit,
    onOpenImage: (String, String) -> Unit,
    onOpenCard: (PlatformCard) -> Unit,
    onRender: () -> Unit,
    onEdit: () -> Unit,
    onEditPhotoPrompt: () -> Unit,
    onRegenerate: () -> Unit,
    onDelete: (Boolean) -> Unit,
) {
    val isSelf = m.sender == "user"
    var menu by remember { mutableStateOf(false) }
    val clipboard = LocalClipboardManager.current
    Column(modifier = Modifier.fillMaxWidth().padding(top = if (firstOfGroup) 10.dp else 3.dp)) {
        if (!dayLabel.isNullOrBlank()) {
            Box(Modifier.fillMaxWidth().padding(bottom = 10.dp), contentAlignment = Alignment.Center) {
                Text(
                    dayLabel,
                    color = Color.White,
                    fontSize = 12.sp,
                    modifier = Modifier.clip(CircleShape).background(Color(0x2E000000)).padding(horizontal = 12.dp, vertical = 3.dp),
                )
            }
        }
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = if (isSelf) Arrangement.End else Arrangement.Start,
        ) {
            if (!isSelf) {
                if (firstOfGroup) {
                    CharacterAvatar(name = c.name, avatarUrl = c.avatarUrl, api = api, size = 36.dp, onClick = onAvatar)
                } else {
                    Spacer(Modifier.width(36.dp))
                }
                Spacer(Modifier.width(3.dp))
            }
            Row(verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                if (isSelf) {
                    Column(horizontalAlignment = Alignment.End) {
                        if (m.isRead) Text("既読", color = LineMeta, fontSize = 10.5.sp, softWrap = false)
                        Text(formatWorldClockHm(m.worldTimeMs, m.createdAt), color = LineMeta, fontSize = 10.5.sp, softWrap = false)
                    }
                }
                Column(
                    horizontalAlignment = if (isSelf) Alignment.End else Alignment.Start,
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                    modifier = Modifier.widthIn(max = 256.dp),
                ) {
                    val photoModifier = Modifier.padding(start = if (isSelf) 0.dp else 6.dp, end = if (isSelf) 6.dp else 0.dp)
                    if (m.imageUrl.isNotBlank()) {
                        val full = api.resolveMediaUrl(m.imageUrl)
                        AsyncImage(
                            model = full,
                            contentDescription = m.imageCaption,
                            contentScale = ContentScale.Crop,
                            modifier = photoModifier.width(212.dp).aspectRatio(0.76f).clip(RoundedCornerShape(16.dp))
                                .combinedClickable(
                                    onClick = { onOpenImage(full, m.imageCaption.ifBlank { c.name }) },
                                    onLongClick = { menu = true },
                                ),
                        )
                    } else if (!isSelf && m.imageSceneTags.isNotBlank()) {
                        Box(modifier = photoModifier.width(212.dp)) {
                            BlurredPhotoSlot(
                                previewImageUrl = api.resolveMediaUrl(c.avatarUrl),
                                aspectRatio = 0.76f,
                                isBusy = isRendering,
                                label = "查看照片",
                                subLabel = m.imageCaption,
                                accentColor = AppColors.LineGreen,
                                cornerRadius = 16.dp,
                                onClick = onRender,
                            )
                        }
                    }
                    m.platformCard?.let { card ->
                        Box(photoModifier) {
                            LinePlatformContactCard(card, api, onClick = { onOpenCard(card) }, onLongClick = { menu = true })
                        }
                    }
                    if (m.content.isNotBlank()) {
                        val shape = LineBubbleShape(isSelf, firstOfGroup)
                        Text(
                            text = m.content,
                            color = LineInk,
                            fontSize = 15.5.sp,
                            lineHeight = 21.sp,
                            modifier = Modifier
                                .clip(shape)
                                .background(if (isSelf) LineSelfBubble else Color.White)
                                .combinedClickable(onClick = {}, onLongClick = { menu = true })
                                .padding(
                                    start = if (isSelf) 13.dp else 19.dp,
                                    end = if (isSelf) 19.dp else 13.dp,
                                    top = 8.dp,
                                    bottom = 8.dp,
                                ),
                        )
                    }
                    Box {
                        DropdownMenu(expanded = menu, onDismissRequest = { menu = false }, modifier = Modifier.background(Color.White)) {
                            if (!isSelf && (m.imageUrl.isNotBlank() || m.imageSceneTags.isNotBlank())) {
                                DropdownMenuItem(
                                    text = { Text("重绘照片", color = LineInk) },
                                    onClick = { menu = false; onRender() },
                                )
                                DropdownMenuItem(
                                    text = { Text("修改提示词并重绘", color = LineInk) },
                                    onClick = { menu = false; onEditPhotoPrompt() },
                                )
                            }
                            if (m.content.isNotBlank()) {
                                DropdownMenuItem(
                                    text = { Text("复制", color = LineInk) },
                                    onClick = { menu = false; clipboard.setText(AnnotatedString(m.content)) },
                                )
                                DropdownMenuItem(
                                    text = { Text("编辑", color = LineInk) },
                                    onClick = { menu = false; onEdit() },
                                )
                            }
                            DropdownMenuItem(
                                text = { Text(if (isSelf) "以此条重新回复" else "重新生成回复", color = LineInk) },
                                onClick = { menu = false; onRegenerate() },
                            )
                            DropdownMenuItem(text = { Text("删除此条", color = LineInk) }, onClick = { menu = false; onDelete(false) })
                            DropdownMenuItem(text = { Text("删除此条及后续", color = Color(0xFFE0393E)) }, onClick = { menu = false; onDelete(true) })
                        }
                    }
                }
                if (!isSelf) {
                    Text(formatWorldClockHm(m.worldTimeMs, m.createdAt), color = LineMeta, fontSize = 10.5.sp, softWrap = false)
                }
            }
        }
    }
}

@Composable
private fun LineTypingRow(c: CharacterProfile, api: ApiClient) {
    val transition = rememberInfiniteTransition(label = "typing")
    val phase by transition.animateFloat(
        initialValue = 0f,
        targetValue = 3f,
        animationSpec = infiniteRepeatable(tween(900, easing = LinearEasing)),
        label = "dots",
    )
    Row(
        modifier = Modifier.fillMaxWidth().padding(start = 10.dp, bottom = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(9.dp),
    ) {
        CharacterAvatar(c.name, c.avatarUrl, api, size = 28.dp)
        Row(
            modifier = Modifier.clip(CircleShape).background(Color.White).padding(horizontal = 13.dp, vertical = 10.dp),
            horizontalArrangement = Arrangement.spacedBy(5.dp),
        ) {
            repeat(3) { i ->
                Box(
                    Modifier.size(6.dp).clip(CircleShape)
                        .background(Color(0xFF6E737A).copy(alpha = if (phase.toInt() == i) 1f else 0.35f)),
                )
            }
        }
    }
}

/** Shared posts and contact cards, drawn like a LINE rich message. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun LinePlatformContactCard(
    card: PlatformCard,
    api: ApiClient,
    onClick: () -> Unit,
    onLongClick: () -> Unit,
) {
    val platform = card.platform.lowercase()
    val (brand, accent) = when (platform) {
        "line" -> "LINE" to AppColors.LineGreen
        "x" -> "X" to Color(0xFF111111)
        "x_alt" -> "X" to Color(0xFF7C3AED)
        "onlyfans" -> "OnlyFans" to AppColors.OfBlue
        "phub" -> "PornHub" to AppColors.PhOrange
        "pure" -> "Pure" to AppColors.PureCrimson
        "velvet" -> "Velvet" to Color(0xFF9C0F42)
        else -> "Tinder" to AppColors.SparkPink
    }
    val isSharedPost = card.cardKind == "shared_post"
    Column(
        modifier = Modifier.width(236.dp).clip(RoundedCornerShape(16.dp)).background(Color.White)
            .combinedClickable(onClick = onClick, onLongClick = onLongClick),
    ) {
        if (isSharedPost && card.previewUrl.isNotBlank()) {
            Box(Modifier.fillMaxWidth().aspectRatio(if (platform == "phub") 16f / 9f else 1.28f).background(LineField)) {
                AsyncImage(
                    model = api.resolveThumbUrl(card.previewUrl, 480),
                    contentDescription = card.title,
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.fillMaxSize(),
                )
                if (platform == "phub") {
                    Box(
                        Modifier.align(Alignment.Center).size(40.dp).clip(CircleShape).background(Color(0xA6000000)),
                        contentAlignment = Alignment.Center,
                    ) { Icon(Icons.Default.PlayArrow, contentDescription = null, tint = Color.White, modifier = Modifier.size(26.dp)) }
                }
            }
        }
        Column(modifier = Modifier.padding(horizontal = 14.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Box(Modifier.size(8.dp).clip(CircleShape).background(accent))
                Text(brand, color = LineSub, fontSize = 11.5.sp, fontWeight = FontWeight.SemiBold)
                if (card.newlyJoined) Text("NEW", color = AppColors.LineGreen, fontSize = 11.sp, fontWeight = FontWeight.Bold)
            }
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                CharacterAvatar(card.charName.ifBlank { brand }, card.avatarUrl, api, size = if (isSharedPost) 32.dp else 44.dp)
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        card.title.ifBlank { card.charName },
                        color = LineInk,
                        fontWeight = FontWeight.Bold,
                        fontSize = 14.sp,
                        lineHeight = 18.sp,
                        maxLines = if (isSharedPost) 2 else 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (card.handle.isNotBlank()) {
                        Text(card.handle, color = LineSub, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
            }
            val desc = card.note.ifBlank { card.subtitle }
            if (desc.isNotBlank()) {
                Text(
                    desc,
                    color = Color(0xFF555A61),
                    fontSize = 12.5.sp,
                    lineHeight = 17.sp,
                    maxLines = if (isSharedPost) 3 else 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        HorizontalDivider(color = LineHair, thickness = 0.5.dp)
        Text(
            when {
                platform == "line" -> "打开私人 LINE"
                isSharedPost -> "查看内容"
                else -> "查看主页"
            },
            color = Color(0xFF42659A),
            fontSize = 14.sp,
            fontWeight = FontWeight.SemiBold,
            textAlign = TextAlign.Center,
            modifier = Modifier.fillMaxWidth().padding(vertical = 11.dp),
        )
    }
}

@Composable
private fun LinePageHeader(title: String, onClose: () -> Unit) {
    Box(Modifier.fillMaxWidth().height(52.dp)) {
        Box(Modifier.align(Alignment.CenterStart).padding(start = 4.dp)) {
            LineIconButton(LineIcons.Close, "关闭", size = 21.dp, onClick = onClose)
        }
        Text(title, color = LineInk, fontSize = 17.sp, fontWeight = FontWeight.Bold, modifier = Modifier.align(Alignment.Center))
    }
}

/** Opaque full-screen layer that swallows touches meant for the screen underneath. */
private fun Modifier.linePage(color: Color): Modifier = composed {
    fillMaxSize().background(color)
        .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) {}
}

@Composable
private fun LineAddFriendPage(
    candidates: List<CharacterProfile>,
    api: ApiClient,
    onClose: () -> Unit,
    onAdd: (CharacterProfile) -> Unit,
    onCreatedMale: (CharacterProfile) -> Unit,
    onToast: (String, String) -> Unit,
) {
    val scope = rememberCoroutineScope()
    var malePrompt by remember { mutableStateOf("") }
    var creatingMale by remember { mutableStateOf(false) }

    Column(Modifier.linePage(Color.White).statusBarsPadding().navigationBarsPadding()) {
        LinePageHeader("添加好友", onClose)
        LazyColumn(Modifier.fillMaxSize()) {
            item {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp, vertical = 10.dp)
                        .clip(RoundedCornerShape(12.dp))
                        .background(LineField)
                        .padding(14.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Column(modifier = Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text("一句话添加男性好友", color = Color(0xFF111111), fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
                        Text("轻量模型带当前世界上下文快速生成，保留完整记忆", color = LineSub, fontSize = 12.sp)
                    }
                    OutlinedTextField(
                        value = malePrompt,
                        onValueChange = { malePrompt = it },
                        placeholder = { Text("例如：好兄弟翔太 / 隔壁研究室的学长健司", fontSize = 13.sp, color = LineSub) },
                        minLines = 2,
                        maxLines = 4,
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(10.dp),
                        colors = OutlinedTextFieldDefaults.colors(
                            focusedTextColor = Color(0xFF111111),
                            unfocusedTextColor = Color(0xFF111111),
                            cursorColor = AppColors.LineGreen,
                            focusedBorderColor = AppColors.LineGreen,
                            unfocusedBorderColor = Color(0xFFD1D5DB),
                            focusedContainerColor = Color.White,
                            unfocusedContainerColor = Color.White,
                        ),
                    )
                    Button(
                        onClick = {
                            val p = malePrompt.trim()
                            if (p.isBlank()) {
                                onToast("LINE", "请先输入一句话描述")
                                return@Button
                            }
                            creatingMale = true
                            scope.launch {
                                runCatching {
                                    api.createMaleLineContact(p)
                                }.onSuccess { saved ->
                                    onCreatedMale(saved)
                                }.onFailure { err ->
                                    onToast("LINE", err.message ?: "生成失败")
                                }
                                creatingMale = false
                            }
                        },
                        enabled = !creatingMale && malePrompt.isNotBlank(),
                        colors = ButtonDefaults.buttonColors(containerColor = AppColors.LineGreen),
                        shape = RoundedCornerShape(10.dp),
                        modifier = Modifier.fillMaxWidth().height(44.dp),
                    ) {
                        if (creatingMale) {
                            CircularProgressIndicator(modifier = Modifier.size(16.dp), color = Color.White, strokeWidth = 2.dp)
                            Spacer(Modifier.width(8.dp))
                            Text("正在结合上下文生成…", color = Color.White, fontWeight = FontWeight.SemiBold)
                        } else {
                            Text("一句话生成并开始聊天", color = Color.White, fontWeight = FontWeight.SemiBold)
                        }
                    }
                }
            }
            if (candidates.isEmpty()) {
                item {
                    Box(Modifier.fillMaxWidth().padding(vertical = 36.dp), contentAlignment = Alignment.Center) {
                        Text("通讯录里的女性角色都已添加为好友", color = LineSub, fontSize = 13.sp)
                    }
                }
            } else {
                item { LineSectionTitle("可能认识的人") }
                items(candidates, key = { it.id }) { c ->
                    LineContactRow(
                        c, api,
                        subtitle = "${c.tokyoWard} · ${c.occupation}",
                        trailing = { LineOutlineButton("添加") { onAdd(c) } },
                    )
                }
            }
        }
    }
}

@Composable
private fun LinePhotosPage(
    messages: List<LineMessage>,
    api: ApiClient,
    onClose: () -> Unit,
    onOpenImageGallery: (List<LightboxImage>, Int) -> Unit,
) {
    val photos = remember(messages) { messages.filter { it.imageUrl.isNotBlank() }.reversed() }
    val gallery = remember(photos) {
        photos.map { LightboxImage(api.resolveMediaUrl(it.imageUrl), it.imageCaption) }
    }
    Column(Modifier.linePage(Color.White).statusBarsPadding().navigationBarsPadding()) {
        LinePageHeader("照片", onClose)
        if (photos.isEmpty()) {
            LineEmpty("还没有照片")
        } else {
            LazyVerticalGrid(
                columns = GridCells.Fixed(3),
                horizontalArrangement = Arrangement.spacedBy(2.dp),
                verticalArrangement = Arrangement.spacedBy(2.dp),
                modifier = Modifier.fillMaxSize(),
            ) {
                itemsIndexed(photos, key = { _, m -> m.id }) { idx, m ->
                    AsyncImage(
                        model = api.resolveThumbUrl(m.imageUrl, 360),
                        contentDescription = m.imageCaption,
                        contentScale = ContentScale.Crop,
                        modifier = Modifier.aspectRatio(1f).background(LineField)
                            .clickable { onOpenImageGallery(gallery, idx) },
                    )
                }
            }
        }
    }
}

@Composable
private fun LineChatMenu(name: String, onDismiss: () -> Unit, entries: List<Triple<String, ImageVector, () -> Unit>>) {
    Box(
        Modifier.fillMaxSize().background(Color(0x66000000))
            .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null, onClick = onDismiss),
    ) {
        Column(
            modifier = Modifier.align(Alignment.CenterEnd).width(288.dp).fillMaxHeight().background(Color.White)
                .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) {}
                .statusBarsPadding(),
        ) {
            LinePageHeader(name, onDismiss)
            HorizontalDivider(color = LineHair, thickness = 0.5.dp)
            entries.forEach { (label, icon, action) ->
                Row(
                    modifier = Modifier.fillMaxWidth().clickable(onClick = action).padding(horizontal = 20.dp, vertical = 15.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(16.dp),
                ) {
                    Icon(icon, contentDescription = null, tint = LineInk, modifier = Modifier.size(22.dp))
                    Text(label, color = LineInk, fontSize = 15.sp)
                }
            }
        }
    }
}

@Composable
private fun LineProfilePage(
    c: CharacterProfile,
    api: ApiClient,
    expanding: Boolean,
    onClose: () -> Unit,
    onCall: () -> Unit,
    onDossier: () -> Unit,
    onOpenImage: (String, String) -> Unit,
    onOpenPlatform: (String) -> Unit,
    onComplete: () -> Unit,
    onDeleteContact: (() -> Unit)? = null,
) {
    var confirmDelete by remember(c.id) { mutableStateOf(false) }
    Column(Modifier.linePage(Color.White).verticalScroll(rememberScrollState())) {
        Box(Modifier.fillMaxWidth().height(440.dp).background(Color(0xFF454C59))) {
            if (c.coverUrl.isNotBlank()) {
                AsyncImage(
                    model = api.resolveMediaUrl(c.coverUrl),
                    contentDescription = null,
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.fillMaxSize(),
                )
                Box(Modifier.fillMaxSize().background(Color(0x66000000)))
            }
            Box(Modifier.align(Alignment.TopStart).statusBarsPadding().padding(4.dp)) {
                LineIconButton(LineIcons.Close, "关闭", tint = Color.White, onClick = onClose)
            }
            Column(
                modifier = Modifier.align(Alignment.BottomCenter).fillMaxWidth(),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                CharacterAvatar(
                    c.name, c.avatarUrl, api, size = 96.dp,
                    onClick = if (c.avatarUrl.isNotBlank()) {
                        { onOpenImage(api.resolveMediaUrl(c.avatarUrl), c.name) }
                    } else null,
                )
                Text(c.name, color = Color.White, fontSize = 22.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 12.dp))
                Text(c.occupation, color = Color(0xCCFFFFFF), fontSize = 13.sp, modifier = Modifier.padding(top = 4.dp, start = 24.dp, end = 24.dp))
                HorizontalDivider(color = Color(0x40FFFFFF), thickness = 0.5.dp, modifier = Modifier.padding(top = 20.dp))
                Row(Modifier.fillMaxWidth().padding(vertical = 14.dp), horizontalArrangement = Arrangement.SpaceEvenly) {
                    listOf(
                        Triple("聊天", LineIcons.Chat, onClose),
                        Triple("语音通话", LineIcons.Phone, onCall),
                        Triple("完整档案", Icons.Default.AccountBox, onDossier),
                    ).forEach { (label, icon, action) ->
                        Column(
                            modifier = Modifier.clickable(onClick = action).padding(horizontal = 12.dp),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            Icon(icon, contentDescription = null, tint = Color.White, modifier = Modifier.size(25.dp))
                            Text(label, color = Color.White, fontSize = 12.sp)
                        }
                    }
                }
            }
        }

        val relation = buildString {
            append(c.intimateStats.relationshipStatus.ifBlank { "单身" })
            if (c.intimateStats.relationshipNote.isNotBlank()) append("（${c.intimateStats.relationshipNote}）")
            if (c.intimateStats.userSexCount > 0) append(" · 与你 ${c.intimateStats.userSexCount} 次")
        }
        listOf(
            "基本资料" to "${c.age}岁 · ${c.nationality} · ${c.tokyoWard}",
            "身材" to "${c.bodySummary} · ${c.weightKg}kg",
            "印象" to c.publicPersona,
            "兴趣" to c.hobbies.joinToString(" · "),
            "感情状态" to relation,
        ).filter { it.second.isNotBlank() }.forEach { (label, value) ->
            Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 12.dp)) {
                Text(label, color = LineSub, fontSize = 12.sp)
                Text(value, color = LineInk, fontSize = 14.5.sp, lineHeight = 21.sp, modifier = Modifier.padding(top = 3.dp))
            }
            HorizontalDivider(color = LineHair, thickness = 0.5.dp)
        }

        val linked = buildList {
            if (c.appsEnabled.x && c.xHandle.isNotBlank()) add("x" to "X · ${c.xHandle}")
            if (c.appsEnabled.x && c.altUnlocked && c.xAltHandle.isNotBlank()) add("x_alt" to "X 小号 · ${c.xAltHandle}")
            if (c.appsEnabled.onlyfans) add("onlyfans" to "OnlyFans · ${c.ofHandle.ifBlank { c.name }}")
            if (c.appsEnabled.phub) add("phub" to "PornHub · ${c.phubChannel.ifBlank { c.name }}")
            if (c.appsEnabled.velvet) add("velvet" to "Velvet 预约页")
        }
        linked.forEach { (platform, label) ->
            Row(
                Modifier.fillMaxWidth().clickable { onOpenPlatform(platform) }.padding(horizontal = 20.dp, vertical = 15.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(label, color = LineInk, fontSize = 14.5.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                Icon(Icons.Default.ChevronRight, contentDescription = null, tint = Color(0xFFB4B8BE), modifier = Modifier.size(20.dp))
            }
            HorizontalDivider(color = LineHair, thickness = 0.5.dp)
        }

        if (expanding || c.source == "ambient") {
            Row(
                Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 14.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                if (expanding) {
                    CircularProgressIndicator(modifier = Modifier.size(14.dp), strokeWidth = 1.8.dp, color = AppColors.LineGreen)
                    Text("资料更新中", color = LineSub, fontSize = 13.sp)
                } else {
                    Text("资料尚不完整", color = LineSub, fontSize = 13.sp, modifier = Modifier.weight(1f))
                    LineOutlineButton("补全", onComplete)
                }
            }
        }
        if (onDeleteContact != null) {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 20.dp, vertical = 16.dp),
            ) {
                OutlinedButton(
                    onClick = { confirmDelete = true },
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(10.dp),
                    border = androidx.compose.foundation.BorderStroke(1.dp, Color(0xFFE0393E)),
                    colors = ButtonDefaults.outlinedButtonColors(contentColor = Color(0xFFE0393E)),
                ) {
                    Text("删除联系人", fontSize = 14.5.sp, fontWeight = FontWeight.Medium)
                }
            }
        }
        Spacer(Modifier.navigationBarsPadding().height(24.dp))
    }
    if (confirmDelete && onDeleteContact != null) {
        AlertDialog(
            onDismissRequest = { confirmDelete = false },
            containerColor = Color.White,
            title = { Text("删除联系人「${c.name}」？", color = LineInk, fontSize = 16.sp, fontWeight = FontWeight.SemiBold) },
            text = { Text("将同时删除该男性联系人及其 LINE 聊天记录与记忆，此操作无法撤销。", color = LineSub, fontSize = 13.5.sp) },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmDelete = false
                        onDeleteContact()
                    },
                ) {
                    Text("确认删除", color = Color(0xFFE0393E), fontWeight = FontWeight.SemiBold)
                }
            },
            dismissButton = {
                TextButton(onClick = { confirmDelete = false }) {
                    Text("取消", color = LineSub)
                }
            },
        )
    }
}

@Composable
private fun LinePlatformSheet(c: CharacterProfile, onDismiss: () -> Unit, onPick: (String, Boolean) -> Unit) {
    val askItems = buildList {
        add("询问她玩哪些其他平台" to "你平时还玩 X、OnlyFans 或者别的平台吗？把联系方式发张名片给我看看呀")
        if (c.appsEnabled.x) add("要她的 X 主号 / 隐秘小号" to "把你的 X 主号发给我呗？要是有私密小号的话……也可以偷偷发我一张名片吗")
        if (c.appsEnabled.onlyfans) add("要她的 OnlyFans 主页" to "你是不是有 OnlyFans 呀？把主页名片发我一下，我去订阅支持你")
        if (c.appsEnabled.phub) add("要她的 PornHub 频道" to "可以把你的 PornHub 频道名片发我吗？想直接点进去看你的作品")
        if (c.appsEnabled.pure) add("要她的 Pure 闪约号" to "你晚上是不是也在玩 Pure 闪约呀？把你的 Pure 名片发我看看？")
    }
    val inviteItems = buildList {
        if (!c.appsEnabled.x) add("邀请开通 X (Twitter)" to "要不要去开个 X 账号呀？平时发发东京日常我每天都去给你点赞评论")
        if (!c.appsEnabled.onlyfans) add("邀请开通 OnlyFans" to "你条件这么好，有没有兴趣开个 OnlyFans 发点专属私密写真？只要你愿意开，我第一个订阅支持你")
        if (!c.appsEnabled.phub) add("邀请开 PornHub 频道" to "说真的，你要不要试试在 PornHub 开一个自己的专属频道？当然全看你愿不愿意，不勉强")
        if (!c.appsEnabled.pure) add("邀请玩 Pure 闪约" to "有个叫 Pure 的同城匿名闪约软件挺刺激的，你要不要也开个号玩玩？")
        if (!c.appsEnabled.velvet) add("邀请入驻 Velvet" to "你这种气质有没有想过挂个 Velvet 私人预约页呀？感觉在上面肯定超抢手")
        if (!c.appsEnabled.dating) add("邀请加入 Tinder" to "你要不要也开个 Tinder 玩玩？说不定我还能在上面刷到你呢")
    }
    Box(
        Modifier.fillMaxSize().background(Color(0x66000000))
            .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null, onClick = onDismiss),
        contentAlignment = Alignment.BottomCenter,
    ) {
        Column(
            modifier = Modifier.fillMaxWidth().heightIn(max = 460.dp)
                .clip(RoundedCornerShape(topStart = 16.dp, topEnd = 16.dp)).background(Color.White)
                .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) {}
                .navigationBarsPadding(),
        ) {
            LinePageHeader("名片与邀请", onDismiss)
            Column(Modifier.verticalScroll(rememberScrollState()).padding(bottom = 12.dp)) {
                listOf("索要名片" to askItems, "邀请开通" to inviteItems).forEach { (title, entries) ->
                    if (entries.isNotEmpty()) {
                        LineSectionTitle(title)
                        entries.forEach { (label, prompt) ->
                            // Tap the row to edit the message first; the button sends it as written.
                            Row(
                                modifier = Modifier.fillMaxWidth().clickable { onPick(prompt, false) }
                                    .padding(horizontal = 16.dp, vertical = 9.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                Text(label, color = LineInk, fontSize = 14.5.sp, modifier = Modifier.weight(1f))
                                LineOutlineButton("发送") { onPick(prompt, true) }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun LineCallScreen(c: CharacterProfile, api: ApiClient, onEnd: () -> Unit) {
    var status by remember { mutableStateOf("正在呼叫…") }
    var muted by remember { mutableStateOf(false) }
    var speaker by remember { mutableStateOf(false) }
    val end by rememberUpdatedState(onEnd)
    LaunchedEffect(c.id) {
        delay(8_000)
        status = "无人接听"
        delay(2_000)
        end()
    }
    Column(
        modifier = Modifier.linePage(Color(0xFF2C313A)).statusBarsPadding().navigationBarsPadding(),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Spacer(Modifier.height(96.dp))
        CharacterAvatar(c.name, c.avatarUrl, api, size = 116.dp)
        Text(c.name, color = Color.White, fontSize = 24.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 18.dp))
        Text(status, color = Color(0xB3FFFFFF), fontSize = 14.sp, modifier = Modifier.padding(top = 8.dp))
        Spacer(Modifier.weight(1f))
        Row(horizontalArrangement = Arrangement.spacedBy(56.dp)) {
            listOf(
                Triple("静音", Icons.Default.MicOff, muted),
                Triple("扬声器", Icons.Default.VolumeUp, speaker),
            ).forEach { (label, icon, on) ->
                Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Box(
                        Modifier.size(58.dp).clip(CircleShape).background(if (on) Color.White else Color(0x26FFFFFF))
                            .clickable(onClickLabel = label) { if (label == "静音") muted = !muted else speaker = !speaker },
                        contentAlignment = Alignment.Center,
                    ) { Icon(icon, contentDescription = label, tint = if (on) LineInk else Color.White) }
                    Text(label, color = Color.White, fontSize = 12.sp)
                }
            }
        }
        Box(
            Modifier.padding(top = 40.dp, bottom = 48.dp).size(68.dp).clip(CircleShape).background(Color(0xFFF0413E))
                .clickable(onClickLabel = "挂断", onClick = onEnd),
            contentAlignment = Alignment.Center,
        ) { Icon(Icons.Default.CallEnd, contentDescription = "挂断", tint = Color.White, modifier = Modifier.size(30.dp)) }
    }
}
