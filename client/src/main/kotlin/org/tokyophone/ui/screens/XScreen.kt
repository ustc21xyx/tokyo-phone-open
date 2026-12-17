package org.tokyophone.ui.screens

import org.tokyophone.platform.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.tokyophone.ui.components.AsyncImage
import kotlinx.coroutines.launch
import org.tokyophone.data.ApiClient
import org.tokyophone.model.CharacterProfile
import org.tokyophone.model.ShareablePostPayload
import org.tokyophone.model.XPost
import org.tokyophone.ui.components.*
import org.tokyophone.ui.theme.AppColors
import androidx.compose.foundation.border
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import org.tokyophone.model.XComment

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun XScreen(
    api: ApiClient,
    initialCharId: String? = null,
    initialPostId: String? = null,
    hasExternalBack: Boolean = false,
    onBack: () -> Unit = {},
    onBackHome: () -> Unit,
    onOpenLineChat: (String) -> Unit,
    onOpenCreatorProfile: (String) -> Unit = {},
    onOpenPlatform: (String, String, String) -> Unit = { _, _, _ -> },
    onOpenImage: (String, String) -> Unit,
    onToast: (String, String) -> Unit,
) {
    val scope = rememberCoroutineScope()
    val dataRev by api.dataVersion.collectAsState()
    var dmOpen by remember { mutableStateOf(false) }
    var dmTargetCharId by remember { mutableStateOf<String?>(null) }
    var dmSubChannel by remember { mutableStateOf("x") }
    val xUnreadCount = remember(dataRev) {
        (api.cachedChannelChats["x"] ?: emptyList()).sumOf { it.unreadCount }
    }
    LaunchedEffect(Unit) {
        runCatching { api.getChannelChats("x") }
    }
    val activeRenders by api.activeMediaRenders.collectAsState()
    val isPullRefreshing by api.activeXRefreshing.collectAsState()
    val isLoadingOlder by api.activeXOlderLoading.collectAsState()
    val expandingList by api.expandingCharacters.collectAsState()
    val expandingIds = remember(expandingList) { expandingList.map { it.id }.toSet() }
    val savedXTab = remember { api.getUiState("x:tab", "for_you") }
    val savedXCharId = remember {
        if (initialCharId.isNullOrBlank() && initialPostId.isNullOrBlank()) api.getUiState("x:profileCharId", "") else ""
    }
    var tab by remember { mutableStateOf(savedXTab) }
    var posts by remember { mutableStateOf(api.cachedXFeed["$savedXTab|$savedXCharId"] ?: emptyList()) }
    var characters by remember { mutableStateOf(api.cachedCharacters.associateBy { it.id }) }
    var loading by remember { mutableStateOf(api.cachedXFeed["$savedXTab|$savedXCharId"].isNullOrEmpty()) }
    var pullSpinner by remember { mutableStateOf(false) }
    var prevRefreshing by remember { mutableStateOf(false) }
    var searchExpanded by remember { mutableStateOf(false) }
    var searchQuery by remember { mutableStateOf("") }
    var searchedPosts by remember { mutableStateOf<List<XPost>?>(null) }
    var activeThread by remember { mutableStateOf<XPost?>(null) }
    var profileChar by remember {
        mutableStateOf(savedXCharId.takeIf { it.isNotBlank() }?.let { cid -> api.cachedCharacters.find { it.id == cid } })
    }
    var shareTargetPost by remember { mutableStateOf<XPost?>(null) }
    var profileTab by remember(profileChar?.id) { mutableStateOf("posts") }
    var bookmarks by remember {
        mutableStateOf(api.getUiState("x:bookmarks").split(',').filter { it.isNotBlank() }.toSet())
    }
    LaunchedEffect(tab) { api.setUiState("x:tab", tab) }
    LaunchedEffect(profileChar?.id) { api.setUiState("x:profileCharId", profileChar?.id.orEmpty()) }

    fun toSharePayload(p: XPost) = ShareablePostPayload(
        itemType = if (p.isAlt) "x_alt" else "x",
        itemId = p.id,
        authorCharId = p.characterId.orEmpty(),
        authorName = p.authorName,
        authorAvatar = p.avatarUrl,
        handle = p.handle,
        title = "${p.authorName} 的 ${if (p.isAlt) "X 小号推文" else "X 推文"}",
        subtitle = p.content,
        previewUrl = p.imageUrl,
    )

    LaunchedEffect(searchQuery, tab, profileChar?.id, dataRev) {
        val q = searchQuery.trim()
        if (q.isEmpty()) {
            searchedPosts = null
        } else {
            kotlinx.coroutines.delay(220)
            runCatching {
                searchedPosts = api.getXFeed(tab = tab, charId = profileChar?.id ?: "", query = q)
            }
        }
    }

    val displayedPosts = remember(posts, searchedPosts, searchQuery) {
        val q = searchQuery.trim().lowercase()
        if (q.isEmpty()) posts
        else {
            val localMatches = posts.filter { p ->
                p.content.lowercase().contains(q) ||
                    p.topic.lowercase().contains(q) ||
                    p.authorName.lowercase().contains(q) ||
                    p.handle.lowercase().contains(q)
            }
            val remote = searchedPosts
            if (remote == null) localMatches else (localMatches + remote).distinctBy { it.id }
        }
    }

    val mediaOnly = profileChar != null && profileTab == "media"
    val visiblePosts = if (mediaOnly) displayedPosts.filter { it.imageUrl.isNotBlank() || it.hasPhoto } else displayedPosts

    val feedScrollKey = buildString {
        append(if (profileChar != null) "x:profile:${profileChar!!.id}:$tab" else "x:feed:$tab")
        if (mediaOnly) append(":media")
        if (searchQuery.isNotBlank()) append(":q:${searchQuery.trim()}")
    }
    val feedListState = rememberPersistedLazyListState(
        api = api,
        scrollKey = feedScrollKey,
        itemCount = visiblePosts.size + (if (profileChar != null) 1 else 0),
    )

    LaunchedEffect(dataRev, tab, profileChar?.id) {
        val cacheKey = "$tab|${profileChar?.id ?: ""}"
        api.cachedXFeed[cacheKey]?.let { cached ->
            posts = cached
            activeThread?.let { cur ->
                cached.find { it.id == cur.id }?.let { activeThread = it }
            }
        }
    }
    var showCompose by remember { mutableStateOf(false) }
    var composeText by remember { mutableStateOf("") }
    var replyText by remember { mutableStateOf("") }
    var replying by remember { mutableStateOf(false) }

    fun reload() {
        scope.launch {
            runCatching {
                posts = api.getXFeed(tab = tab, charId = profileChar?.id ?: "")
                characters = api.getCharacters().associateBy { it.id }
                activeThread?.let { cur ->
                    posts.find { it.id == cur.id }?.let { activeThread = it }
                }
            }.onFailure {
                if (it is kotlinx.coroutines.CancellationException) throw it
                onToast("X", "刷新失败，请稍后重试")
            }
            loading = false
        }
    }

    fun openAuthorProfile(charId: String?) {
        if (charId.isNullOrBlank()) return
        val hit = characters[charId] ?: api.cachedCharacters.find { it.id == charId }
        if (hit != null) {
            activeThread = null
            profileChar = hit
        } else {
            scope.launch {
                val all = runCatching { api.getCharacters() }.getOrDefault(emptyList())
                characters = all.associateBy { it.id }
                characters[charId]?.let {
                    activeThread = null
                    profileChar = it
                }
            }
        }
    }

    fun pullRefreshTimeline(customQuery: String = searchQuery) {
        val q = if (profileChar == null) customQuery.trim() else ""
        pullSpinner = true
        api.saveUiScrollPosition(feedScrollKey, 0, 0)
        scope.launch {
            kotlinx.coroutines.delay(760)
            pullSpinner = false
            if (!feedListState.isScrollInProgress) feedListState.scrollToItem(0)
        }
        api.refreshXFeedInBackground(tab = tab, charId = profileChar?.id ?: "", query = q)
    }

    LaunchedEffect(isPullRefreshing) {
        if (isPullRefreshing) {
            prevRefreshing = true
            if (!feedListState.isScrollInProgress) feedListState.scrollToItem(0)
        } else if (prevRefreshing) {
            prevRefreshing = false
            kotlinx.coroutines.delay(60)
            if (!feedListState.isScrollInProgress) feedListState.scrollToItem(0)
        }
    }

    LaunchedEffect(initialCharId, initialPostId) {
        if (!initialPostId.isNullOrBlank()) {
            val cachedHit = api.cachedXFeed.values.flatten().find { it.id == initialPostId }
            if (cachedHit != null) {
                activeThread = cachedHit
            } else {
                val allPosts = runCatching { api.getXFeed("for_you", "") }.getOrDefault(emptyList()) +
                    runCatching { api.getXFeed("alt", "") }.getOrDefault(emptyList())
                allPosts.find { it.id == initialPostId }?.let { activeThread = it }
            }
        } else if (!initialCharId.isNullOrBlank()) {
            openAuthorProfile(initialCharId)
        }
    }

    LaunchedEffect(tab, profileChar?.id) {
        val cacheKey = "$tab|${profileChar?.id ?: ""}"
        api.cachedXFeed[cacheKey]?.let { posts = it }
        loading = posts.isEmpty()
        reload()
    }

    fun like(id: String) {
        scope.launch { runCatching { api.toggleXLike(id); reload() } }
    }

    fun repost(id: String) {
        scope.launch { runCatching { api.toggleXRepost(id); reload() } }
    }

    fun toggleBookmark(id: String) {
        bookmarks = if (id in bookmarks) bookmarks - id else bookmarks + id
        api.setUiState("x:bookmarks", bookmarks.joinToString(","))
    }

    fun renderPhoto(id: String) {
        api.renderMediaInBackground("x:$id", "X", "X") {
            api.renderXPostPhoto(id)
            api.getXFeed(tab = tab, charId = profileChar?.id ?: "")
            if (tab != "for_you" || profileChar != null) api.getXFeed("for_you", "")
        }
    }

    fun messageCharacter(target: CharacterProfile, useAlt: Boolean = (tab == "alt")) {
        dmSubChannel = if (useAlt && target.altUnlocked) "x_alt" else "x"
        dmTargetCharId = target.id
        dmOpen = true
    }

    fun closeSearch() {
        searchExpanded = false
        searchQuery = ""
    }

    fun handleBack() {
        when {
            showCompose -> showCompose = false
            hasExternalBack && !initialPostId.isNullOrBlank() && activeThread?.id == initialPostId -> {
                activeThread = null
                onBack()
            }
            hasExternalBack && !initialCharId.isNullOrBlank() && activeThread == null && profileChar?.id == initialCharId -> {
                api.setUiState("x:profileCharId", "")
                onBack()
            }
            activeThread != null -> activeThread = null
            profileChar != null -> profileChar = null
            searchQuery.isNotBlank() -> searchQuery = ""
            searchExpanded -> searchExpanded = false
            else -> onBack()
        }
    }

    BackHandler(enabled = showCompose || hasExternalBack || activeThread != null || profileChar != null || searchExpanded || searchQuery.isNotBlank()) {
        handleBack()
    }

    if (dmOpen) {
        PlatformDmOverlay(
            baseChannel = "x",
            api = api,
            initialCharId = dmTargetCharId,
            initialSubChannel = dmSubChannel,
            onDismiss = {
                dmOpen = false
                dmTargetCharId = null
            },
            onBackHome = onBackHome,
            onOpenImage = onOpenImage,
            onOpenPlatform = { plat, cid, itemId ->
                dmOpen = false
                dmTargetCharId = null
                onOpenPlatform(plat, cid, itemId)
            },
            onOpenCreatorProfile = onOpenCreatorProfile,
            onToast = onToast,
        )
        return
    }

    // ═══ THREAD DETAIL ═══
    if (activeThread != null) {
        val post = activeThread!!
        val replyFocus = remember { FocusRequester() }
        Column(
            modifier = Modifier
                .fillMaxSize()
                .background(AppColors.XBg)
                .statusBarsPadding()
                .imePadding(),
        ) {
            XThreadTopBar(
                onBack = { handleBack() },
                menu = buildList<Pair<String, () -> Unit>> {
                    add("转发到 LINE" to { shareTargetPost = post })
                    if (!post.characterId.isNullOrBlank()) {
                        add("查看主页" to { openAuthorProfile(post.characterId) })
                        add("查看档案" to { post.characterId?.let(onOpenCreatorProfile); Unit })
                    }
                },
            )

            LazyColumn(
                state = rememberPersistedLazyListState(
                    api = api,
                    scrollKey = "x:thread:${post.id}",
                    itemCount = 1 + post.comments.size,
                ),
                modifier = Modifier.weight(1f).fillMaxWidth(),
                contentPadding = PaddingValues(bottom = 16.dp),
            ) {
                item {
                    XFocalPost(
                        post = post,
                        api = api,
                        isRendering = activeRenders.contains("x:${post.id}"),
                        bookmarked = post.id in bookmarks,
                        onOpenProfile = { openAuthorProfile(post.characterId) },
                        onReply = { replyFocus.requestFocus() },
                        onRepost = { repost(post.id) },
                        onLike = { like(post.id) },
                        onBookmark = { toggleBookmark(post.id) },
                        onShare = { shareTargetPost = post },
                        onRenderPhoto = { renderPhoto(post.id) },
                        onOpenImage = onOpenImage,
                    )
                }
                items(post.comments, key = { it.id }) { cm ->
                    val author = cm.characterId?.let { characters[it] }
                    XReplyItem(
                        comment = cm,
                        avatarUrl = author?.avatarUrl.orEmpty(),
                        verified = author?.xVerified == true,
                        replyingTo = post.handle,
                        api = api,
                        onOpenProfile = { openAuthorProfile(cm.characterId) },
                        onReply = { replyFocus.requestFocus() },
                    )
                }
            }

            XDivider()
            Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .heightIn(min = 40.dp)
                        .clip(RoundedCornerShape(20.dp))
                        .background(XField)
                        .padding(horizontal = 16.dp, vertical = 9.dp),
                    contentAlignment = Alignment.CenterStart,
                ) {
                    XTextInput(
                        value = replyText,
                        onValueChange = { replyText = it },
                        placeholder = "发布你的回复",
                        modifier = Modifier.fillMaxWidth().focusRequester(replyFocus),
                    )
                }
                if (replyText.isNotBlank() || replying) {
                    XPill(
                        text = if (replying) "发送中" else "回复",
                        style = XPillStyle.Primary,
                        enabled = !replying && replyText.isNotBlank(),
                    ) {
                        val txt = replyText.trim()
                        if (txt.isNotEmpty() && !replying) {
                            replyText = ""
                            replying = true
                            scope.launch {
                                runCatching {
                                    api.commentXPost(post.id, txt, aiReply = true)
                                    reload()
                                }
                                replying = false
                            }
                        }
                    }
                }
            }
            PhoneHomeGesturePill(lightTheme = false, onGoHome = onBackHome)
        }
        shareTargetPost?.let { sp ->
            XShareSheet(
                payload = toSharePayload(sp),
                api = api,
                onDismiss = { shareTargetPost = null },
                onToast = onToast,
                onOpenLineChat = onOpenLineChat,
                onOpenPlatformDm = { cid, ch ->
                    dmSubChannel = ch
                    dmTargetCharId = cid
                    dmOpen = true
                },
            )
        }
        return
    }

    // ═══ PROFILE VIEW OR MAIN TIMELINE ═══
    val collapseAt = with(LocalDensity.current) { 150.dp.roundToPx() }
    val showCollapsedBar by remember(feedListState, collapseAt) {
        derivedStateOf {
            feedListState.firstVisibleItemIndex > 0 || feedListState.firstVisibleItemScrollOffset > collapseAt
        }
    }
    val showTrends = profileChar == null && searchExpanded && searchQuery.isBlank()
    val curProfileMeta = profileChar?.id?.let { api.cachedXProfileMeta[it] }
    val curProfileTotal = maxOf(posts.size, curProfileMeta?.first ?: posts.size)
    val curHasMoreOlder = profileChar != null && searchQuery.isBlank() && (curProfileMeta?.second ?: false)

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(AppColors.XBg)
            .statusBarsPadding(),
    ) {
        Column(modifier = Modifier.fillMaxSize()) {
                if (searchExpanded) {
                    XSearchHeader(
                        query = searchQuery,
                        onQueryChange = { searchQuery = it },
                        onSubmit = { if (searchQuery.isNotBlank()) pullRefreshTimeline(searchQuery) },
                        onCancel = { closeSearch() },
                    )
                    XDivider()
                } else if (profileChar == null) {
                    XTimelineHeader(
                        tab = tab,
                        unreadCount = xUnreadCount,
                        onTab = { tab = it },
                        onAvatar = onBack,
                        onOpenDm = {
                            dmSubChannel = "x"
                            dmTargetCharId = null
                            dmOpen = true
                        },
                        onSearch = { searchExpanded = true },
                        onRefresh = { pullRefreshTimeline() },
                    )
                }

                DeliberatePullRefreshBox(
                    isRefreshing = pullSpinner,
                    onRefresh = { pullRefreshTimeline() },
                    enabled = !isPullRefreshing && !showTrends,
                    accentColor = AppColors.XBlue,
                    lightTheme = false,
                    onLoadOlder = if (profileChar != null && searchQuery.isBlank()) {
                        { api.loadOlderXForCreatorInBackground(tab = tab, charId = profileChar!!.id) }
                    } else null,
                    canLoadOlder = curHasMoreOlder,
                    isLoadingOlder = isLoadingOlder,
                    reachedOlderEnd = profileChar != null && searchQuery.isBlank() && !curHasMoreOlder && curProfileMeta != null,
                    modifier = Modifier.weight(1f).fillMaxWidth(),
                ) {
                    if (showTrends) {
                        XTrends { kw ->
                            searchQuery = kw
                            pullRefreshTimeline(kw)
                        }
                    } else if (loading && posts.isEmpty()) {
                        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                            CircularProgressIndicator(color = AppColors.XBlue, modifier = Modifier.size(26.dp), strokeWidth = 2.5.dp)
                        }
                    } else {
                        LazyColumn(
                            state = feedListState,
                            modifier = Modifier.fillMaxSize(),
                            contentPadding = PaddingValues(bottom = 88.dp),
                        ) {
                            // The profile header stays first, so refresh skeletons appear below it.
                            if (profileChar != null) {
                                item(key = "x_profile_card_${profileChar!!.id}") {
                                    val pc = characters[profileChar!!.id]
                                        ?: api.cachedCharacters.find { it.id == profileChar!!.id }
                                        ?: profileChar!!
                                    XProfileHeader(
                                        pc = pc,
                                        api = api,
                                        expanding = expandingIds.contains(pc.id) || pc.isExpanding,
                                        onBack = { handleBack() },
                                        onSearch = { searchExpanded = true },
                                        onOpenImage = onOpenImage,
                                        onMessage = { messageCharacter(pc) },
                                        onOpenDossier = { onOpenCreatorProfile(pc.id) },
                                        onFollow = {
                                            scope.launch { runCatching { api.toggleXFollow(pc.id); reload() } }
                                        },
                                    )
                                    XProfileTabs(selected = profileTab, onSelect = { profileTab = it })
                                    XDivider()
                                }
                            }
                            // Desktop has no search key, so fetching new results is also a row to click.
                            if (searchExpanded && searchQuery.isNotBlank() && profileChar == null) {
                                item(key = "x_search_fetch") {
                                    Row(
                                        modifier = Modifier.fillMaxWidth().clickable { pullRefreshTimeline(searchQuery) }
                                            .padding(horizontal = 16.dp, vertical = 14.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(14.dp),
                                    ) {
                                        Icon(XIcons.Search, contentDescription = null, tint = XText, modifier = Modifier.size(20.dp))
                                        Text("搜索“$searchQuery”", color = XText, fontSize = 15.sp)
                                    }
                                    XDivider()
                                }
                            }
                            if (isPullRefreshing && !pullSpinner) {
                                items(if (profileChar == null) 3 else 2, key = { idx -> "x_refresh_skeleton_$idx" }) {
                                    XSkeletonPost(withMedia = true)
                                }
                            }
                            if (visiblePosts.isEmpty() && !isPullRefreshing) {
                                if (searchQuery.isNotBlank()) {
                                    item(key = "x_search_empty") {
                                        if (profileChar != null) {
                                            XEmptyState(
                                                title = "该账号没有相关帖子",
                                                body = "可以在全站继续搜索“$searchQuery”。",
                                                action = "在全站搜索",
                                                onAction = { profileChar = null },
                                            )
                                        } else {
                                            XEmptyState(
                                                title = "没有“$searchQuery”的结果",
                                                body = "换个关键词，或刷新看看新帖子。",
                                                action = "刷新结果",
                                                onAction = { pullRefreshTimeline(searchQuery) },
                                            )
                                        }
                                    }
                                } else if (mediaOnly) {
                                    item(key = "x_media_empty") {
                                        XEmptyState(title = "还没有照片", body = "发布带照片的帖子后，会显示在这里。")
                                    }
                                }
                            }
                            items(visiblePosts, key = { it.id }) { post ->
                                XPostItem(
                                    post = post,
                                    api = api,
                                    isRendering = activeRenders.contains("x:${post.id}"),
                                    bookmarked = post.id in bookmarks,
                                    onOpen = { activeThread = post },
                                    onOpenProfile = { openAuthorProfile(post.characterId) },
                                    onRepost = { repost(post.id) },
                                    onLike = { like(post.id) },
                                    onBookmark = { toggleBookmark(post.id) },
                                    onShare = { shareTargetPost = post },
                                    onDossier = { post.characterId?.let(onOpenCreatorProfile) },
                                    onRenderPhoto = { renderPhoto(post.id) },
                                    onOpenImage = onOpenImage,
                                )
                            }
                            if (profileChar != null && searchQuery.isBlank()) {
                                if (isLoadingOlder) {
                                    items(2, key = { idx -> "x_older_skeleton_$idx" }) { XSkeletonPost(withMedia = false) }
                                } else if (curHasMoreOlder) {
                                    item(key = "x_older_footer_${profileChar!!.id}") {
                                        Text(
                                            "显示更多帖子",
                                            color = AppColors.XBlue,
                                            fontSize = 15.sp,
                                            textAlign = TextAlign.Center,
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .clickable {
                                                    api.loadOlderXForCreatorInBackground(tab = tab, charId = profileChar!!.id)
                                                }
                                                .padding(vertical = 18.dp),
                                        )
                                    }
                                }
                            }
                        }
                    }
                    if (profileChar != null && !searchExpanded && showCollapsedBar) {
                        val pc = characters[profileChar!!.id] ?: profileChar!!
                        XCollapsedProfileBar(
                            name = pc.xDisplayName.ifBlank { pc.name },
                            total = curProfileTotal,
                            onBack = { handleBack() },
                            modifier = Modifier.align(Alignment.TopCenter),
                        )
                    }
                }

            PhoneHomeGesturePill(lightTheme = false, onGoHome = onBackHome)
        }

        Box(
            modifier = Modifier
                .align(Alignment.BottomEnd)
                .navigationBarsPadding()
                .padding(end = 16.dp, bottom = 34.dp)
                .size(56.dp)
                .clip(CircleShape)
                .background(AppColors.XBlue)
                .clickable(onClickLabel = "发帖", role = Role.Button) { showCompose = true },
            contentAlignment = Alignment.Center,
        ) {
            Icon(Icons.Default.Add, contentDescription = "发帖", tint = Color.White, modifier = Modifier.size(28.dp))
        }

        if (showCompose) {
            XComposer(
                text = composeText,
                onTextChange = { composeText = it },
                onCancel = { showCompose = false },
                onPost = {
                    val txt = composeText.trim()
                    if (txt.isNotEmpty()) {
                        composeText = ""
                        showCompose = false
                        scope.launch { runCatching { api.createXPost(txt); reload() } }
                    }
                },
            )
        }
    }

    shareTargetPost?.let { sp ->
        XShareSheet(
            payload = toSharePayload(sp),
            api = api,
            onDismiss = { shareTargetPost = null },
            onToast = onToast,
            onOpenLineChat = onOpenLineChat,
            onOpenPlatformDm = { cid, ch ->
                dmSubChannel = ch
                dmTargetCharId = cid
                dmOpen = true
            },
        )
    }
}

// ───────────────────────── building blocks ─────────────────────────

private val XText = Color(0xFFE7E9EA)
private val XSub = AppColors.XSub
private val XField = Color(0xFF202327)
private val XOutline = Color(0xFF536471)
private val XPlaceholder = Color(0xFF333639)
private val XMediaShape = RoundedCornerShape(16.dp)
private val XLinkRegex = Regex("(#\\S+|@\\w+)")
private val XTrendKeywords = listOf("涩谷", "深夜", "微醺", "黑丝", "穿搭", "咖啡", "自拍", "吐槽")

private fun xTime(worldMs: Long, nowWorldMs: Long, fallbackRealMs: Long = 0L): String =
    formatWorldSocialRelative(worldMs = worldMs, nowWorldMs = nowWorldMs, fallbackRealMs = fallbackRealMs, compact = true)

@Composable
private fun rememberXText(content: String): AnnotatedString = remember(content) {
    buildAnnotatedString {
        var last = 0
        XLinkRegex.findAll(content).forEach { match ->
            append(content.substring(last, match.range.first))
            withStyle(SpanStyle(color = AppColors.XBlue)) { append(match.value) }
            last = match.range.last + 1
        }
        append(content.substring(last))
    }
}

@Composable
private fun XDivider() = HorizontalDivider(color = AppColors.XBorder, thickness = 0.5.dp)

@Composable
private fun XIconButton(
    icon: ImageVector,
    label: String,
    modifier: Modifier = Modifier,
    iconSize: Dp = 22.dp,
    onClick: () -> Unit,
) {
    Box(
        modifier = modifier
            .size(44.dp)
            .clip(CircleShape)
            .clickable(onClickLabel = label, role = Role.Button, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Icon(icon, contentDescription = label, tint = XText, modifier = Modifier.size(iconSize))
    }
}

/** Round translucent button that sits on top of a profile banner. */
@Composable
private fun XBannerButton(icon: ImageVector, label: String, modifier: Modifier = Modifier, onClick: () -> Unit) {
    Box(
        modifier = modifier
            .size(44.dp)
            .clip(CircleShape)
            .clickable(onClickLabel = label, role = Role.Button, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Box(
            modifier = Modifier.size(34.dp).clip(CircleShape).background(Color(0xA60F1419)),
            contentAlignment = Alignment.Center,
        ) {
            Icon(icon, contentDescription = label, tint = Color.White, modifier = Modifier.size(19.dp))
        }
    }
}

private enum class XPillStyle { Primary, Light, Outline }

@Composable
private fun XPill(
    text: String,
    style: XPillStyle,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    onClick: () -> Unit,
) {
    val fill = when (style) {
        XPillStyle.Primary -> AppColors.XBlue
        XPillStyle.Light -> Color(0xFFEFF3F4)
        XPillStyle.Outline -> Color.Transparent
    }
    val ink = if (style == XPillStyle.Light) Color(0xFF0F1419) else Color.White
    Box(
        modifier = modifier
            .height(36.dp)
            .clip(CircleShape)
            .background(if (enabled || style == XPillStyle.Outline) fill else fill.copy(alpha = 0.5f))
            .then(if (style == XPillStyle.Outline) Modifier.border(1.dp, XOutline, CircleShape) else Modifier)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(horizontal = 18.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text,
            color = if (enabled) ink else ink.copy(alpha = 0.6f),
            fontSize = 14.sp,
            fontWeight = FontWeight.Bold,
            maxLines = 1,
        )
    }
}

@Composable
private fun XTextInput(
    value: String,
    onValueChange: (String) -> Unit,
    placeholder: String,
    modifier: Modifier = Modifier,
    fontSize: Int = 15,
    singleLine: Boolean = false,
    onSearch: (() -> Unit)? = null,
) {
    BasicTextField(
        value = value,
        onValueChange = onValueChange,
        singleLine = singleLine,
        cursorBrush = SolidColor(AppColors.XBlue),
        textStyle = LocalTextStyle.current.copy(color = XText, fontSize = fontSize.sp),
        keyboardOptions = KeyboardOptions(imeAction = if (onSearch != null) ImeAction.Search else ImeAction.Default),
        keyboardActions = KeyboardActions(onSearch = { onSearch?.invoke() }),
        decorationBox = { inner ->
            Box {
                if (value.isEmpty()) Text(placeholder, color = XSub, fontSize = fontSize.sp, maxLines = 1)
                inner()
            }
        },
        modifier = modifier,
    )
}

@Composable
private fun XMoreMenu(
    entries: List<Pair<String, () -> Unit>>,
    modifier: Modifier = Modifier,
    trigger: @Composable (open: () -> Unit) -> Unit,
) {
    var expanded by remember { mutableStateOf(false) }
    Box(modifier) {
        trigger { expanded = true }
        DropdownMenu(
            expanded = expanded,
            onDismissRequest = { expanded = false },
            modifier = Modifier.background(Color(0xFF16181C)),
        ) {
            entries.forEach { (label, action) ->
                DropdownMenuItem(
                    text = { Text(label, color = XText, fontSize = 15.sp, fontWeight = FontWeight.Bold) },
                    onClick = {
                        expanded = false
                        action()
                    },
                )
            }
        }
    }
}

@Composable
private fun XSelfAvatar(size: Dp, modifier: Modifier = Modifier, onClick: (() -> Unit)? = null) {
    Box(
        modifier = modifier
            .size(size)
            .clip(CircleShape)
            .background(XPlaceholder)
            .then(if (onClick != null) Modifier.clickable(onClickLabel = "返回", onClick = onClick) else Modifier),
        contentAlignment = Alignment.Center,
    ) {
        Text("你", color = XText, fontSize = (size.value * 0.4f).sp, fontWeight = FontWeight.Bold)
    }
}

@Composable
private fun XTimelineHeader(
    tab: String,
    unreadCount: Int = 0,
    onTab: (String) -> Unit,
    onAvatar: () -> Unit,
    onOpenDm: () -> Unit = {},
    onSearch: () -> Unit,
    onRefresh: () -> Unit,
) {
    Box(modifier = Modifier.fillMaxWidth().height(52.dp)) {
        XSelfAvatar(32.dp, Modifier.align(Alignment.CenterStart).padding(start = 16.dp), onAvatar)
        XLogoGlyph(color = XText, modifier = Modifier.size(22.dp).align(Alignment.Center))
        Row(
            modifier = Modifier.align(Alignment.CenterEnd).padding(end = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            PlatformDmIconBadge(unreadCount = unreadCount, tint = XText, badgeColor = AppColors.XBlue, onClick = onOpenDm)
            XIconButton(XIcons.Search, "搜索", onClick = onSearch)
            XIconButton(Icons.Default.Refresh, "刷新", onClick = onRefresh)
        }
    }
    Row(
        modifier = Modifier.fillMaxWidth().height(44.dp).padding(horizontal = 16.dp),
        horizontalArrangement = Arrangement.spacedBy(28.dp),
    ) {
        listOf("for_you" to "为你推荐", "following" to "正在关注").forEach { (id, label) ->
            val selected = tab == id
            Column(modifier = Modifier.width(IntrinsicSize.Max).fillMaxHeight().clickable { onTab(id) }) {
                Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
                    Text(
                        label,
                        color = if (selected) XText else XSub,
                        fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium,
                        fontSize = 15.sp,
                        maxLines = 1,
                    )
                }
                Box(
                    Modifier.fillMaxWidth().height(3.dp).clip(CircleShape)
                        .background(if (selected) XText else Color.Transparent),
                )
            }
        }
    }
    XDivider()
}

@Composable
private fun XSearchHeader(
    query: String,
    onQueryChange: (String) -> Unit,
    onSubmit: () -> Unit,
    onCancel: () -> Unit,
) {
    Row(
        modifier = Modifier.fillMaxWidth().height(56.dp).padding(start = 16.dp, end = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Row(
            modifier = Modifier
                .weight(1f)
                .height(40.dp)
                .clip(CircleShape)
                .background(XField)
                .padding(horizontal = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Icon(XIcons.Search, contentDescription = null, tint = XSub, modifier = Modifier.size(18.dp))
            XTextInput(
                value = query,
                onValueChange = onQueryChange,
                placeholder = "搜索",
                singleLine = true,
                onSearch = onSubmit,
                modifier = Modifier.weight(1f),
            )
            if (query.isNotBlank()) {
                Icon(
                    Icons.Default.Cancel,
                    contentDescription = "清空",
                    tint = AppColors.XBlue,
                    modifier = Modifier.size(18.dp).clickable { onQueryChange("") },
                )
            }
        }
        Text(
            "取消",
            color = XText,
            fontSize = 15.sp,
            modifier = Modifier.clickable(onClick = onCancel).padding(horizontal = 12.dp, vertical = 12.dp),
        )
    }
}

@Composable
private fun XTrends(onPick: (String) -> Unit) {
    LazyColumn(modifier = Modifier.fillMaxSize()) {
        item {
            Text(
                "东京的趋势",
                color = XText,
                fontSize = 20.sp,
                fontWeight = FontWeight.ExtraBold,
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 14.dp),
            )
        }
        items(XTrendKeywords) { keyword ->
            Column(
                modifier = Modifier.fillMaxWidth().clickable { onPick(keyword) }
                    .padding(horizontal = 16.dp, vertical = 11.dp),
                verticalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                Text("东京的趋势", color = XSub, fontSize = 13.sp)
                Text(keyword, color = XText, fontSize = 15.sp, fontWeight = FontWeight.Bold)
            }
        }
    }
}

@Composable
private fun XAuthorLine(
    name: String,
    verified: Boolean,
    locked: Boolean,
    meta: String,
    modifier: Modifier = Modifier,
) {
    Row(modifier = modifier, verticalAlignment = Alignment.CenterVertically) {
        Text(
            name,
            color = XText,
            fontWeight = FontWeight.Bold,
            fontSize = 15.sp,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.widthIn(max = 164.dp),
        )
        if (verified) {
            Spacer(Modifier.width(2.dp))
            Icon(Icons.Default.Verified, contentDescription = "已认证", tint = AppColors.XBlue, modifier = Modifier.size(17.dp))
        }
        if (locked) {
            Spacer(Modifier.width(2.dp))
            Icon(Icons.Default.Lock, contentDescription = "受保护的帖子", tint = XText, modifier = Modifier.size(14.dp))
        }
        if (meta.isNotBlank()) {
            Spacer(Modifier.width(4.dp))
            Text(
                meta,
                color = XSub,
                fontSize = 15.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f, fill = false),
            )
        }
    }
}

@Composable
private fun XPostMedia(
    post: XPost,
    api: ApiClient,
    isRendering: Boolean,
    onRenderPhoto: () -> Unit,
    onOpenImage: (String, String) -> Unit,
    modifier: Modifier = Modifier,
) {
    if (post.imageUrl.isNotBlank()) {
        val full = api.resolveMediaUrl(post.imageUrl)
        AsyncImage(
            model = full,
            contentDescription = post.authorName,
            contentScale = ContentScale.Crop,
            modifier = modifier
                .fillMaxWidth()
                .aspectRatio(0.8f)
                .clip(XMediaShape)
                .background(XField)
                .border(0.5.dp, AppColors.XBorder, XMediaShape)
                .clickable { onOpenImage(full, "${post.authorName} · ${post.content.take(40)}") },
        )
    } else if (post.hasPhoto) {
        Box(modifier) {
            BlurredPhotoSlot(
                previewImageUrl = api.resolveMediaUrl(post.avatarUrl),
                aspectRatio = 0.88f,
                isBusy = isRendering,
                label = if (post.isAlt) "敏感内容 · 点击查看" else "点击加载原图",
                accentColor = AppColors.XBlue,
                cornerRadius = 16.dp,
                onClick = onRenderPhoto,
            )
        }
    }
}

@Composable
private fun XAction(
    icon: ImageVector,
    label: String,
    count: Int,
    tint: Color,
    iconSize: Dp,
    modifier: Modifier = Modifier,
    onClick: (() -> Unit)? = null,
) {
    Box(modifier = modifier) {
        Row(
            modifier = Modifier
                .height(34.dp)
                .clip(CircleShape)
                .then(
                    if (onClick != null) Modifier.clickable(onClickLabel = label, role = Role.Button, onClick = onClick)
                    else Modifier,
                )
                .padding(end = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(icon, contentDescription = label, tint = tint, modifier = Modifier.size(iconSize))
            if (count > 0) {
                Spacer(Modifier.width(4.dp))
                Text(formatCount(count), color = tint, fontSize = 13.sp, maxLines = 1)
            }
        }
    }
}

/** Reply, repost, like, views, bookmark and share, in the order the real app uses. */
@Composable
private fun XActionRow(
    post: XPost,
    bookmarked: Boolean,
    iconSize: Dp,
    showViews: Boolean,
    onReply: () -> Unit,
    onRepost: () -> Unit,
    onLike: () -> Unit,
    onBookmark: () -> Unit,
    onShare: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Row(modifier = modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        XAction(XIcons.Reply, "回复", post.comments.size, XSub, iconSize, Modifier.weight(1f), onReply)
        XAction(
            XIcons.Repost, "转帖", post.reposts,
            if (post.repostedByUser) AppColors.XRepost else XSub, iconSize, Modifier.weight(1f), onRepost,
        )
        XAction(
            if (post.likedByUser) XIcons.LikeFilled else XIcons.Like, "喜欢", post.likes,
            if (post.likedByUser) AppColors.XHeart else XSub, iconSize, Modifier.weight(1f), onLike,
        )
        if (showViews) XAction(XIcons.Views, "查看次数", post.views, XSub, iconSize, Modifier.weight(1f))
        XAction(
            if (bookmarked) XIcons.BookmarkFilled else XIcons.Bookmark, "书签", 0,
            if (bookmarked) AppColors.XBlue else XSub, iconSize, Modifier.padding(end = 6.dp), onBookmark,
        )
        XAction(XIcons.Share, "分享到 LINE", 0, XSub, iconSize, Modifier, onShare)
    }
}

@Composable
private fun XPostItem(
    post: XPost,
    api: ApiClient,
    isRendering: Boolean,
    bookmarked: Boolean,
    onOpen: () -> Unit,
    onOpenProfile: () -> Unit,
    onRepost: () -> Unit,
    onLike: () -> Unit,
    onBookmark: () -> Unit,
    onShare: () -> Unit,
    onDossier: () -> Unit,
    onRenderPhoto: () -> Unit,
    onOpenImage: (String, String) -> Unit,
) {
    val hasAuthor = !post.characterId.isNullOrBlank()
    Row(
        modifier = Modifier.fillMaxWidth().clickable(onClick = onOpen)
            .padding(start = 16.dp, end = 12.dp, top = 12.dp, bottom = 4.dp),
    ) {
        CharacterAvatar(
            name = post.authorName,
            avatarUrl = post.avatarUrl,
            api = api,
            size = 40.dp,
            onClick = onOpenProfile,
        )
        Spacer(Modifier.width(10.dp))
        Column(modifier = Modifier.weight(1f)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                XAuthorLine(
                    name = post.authorName,
                    verified = post.verified,
                    locked = post.isAlt,
                    meta = listOf(post.handle, xTime(post.worldTimeMs, api.currentEstimatedWorldMs(), post.createdAt)).filter { it.isNotBlank() }.joinToString(" · "),
                    modifier = Modifier.weight(1f)
                        .then(if (hasAuthor) Modifier.clickable(onClick = onOpenProfile) else Modifier),
                )
                XMoreMenu(
                    entries = buildList<Pair<String, () -> Unit>> {
                        add("转发到 LINE" to onShare)
                        if (hasAuthor) add("查看主页" to onOpenProfile)
                        if (hasAuthor) add("查看档案" to onDossier)
                    },
                ) { open ->
                    Box(
                        modifier = Modifier.size(width = 28.dp, height = 22.dp).clip(CircleShape)
                            .clickable(onClickLabel = "更多", role = Role.Button, onClick = open),
                        contentAlignment = Alignment.CenterEnd,
                    ) {
                        Icon(XIcons.More, contentDescription = "更多", tint = XSub, modifier = Modifier.size(17.dp))
                    }
                }
            }
            if (post.content.isNotBlank()) {
                Text(rememberXText(post.content), color = XText, fontSize = 15.sp, lineHeight = 20.sp)
            }
            XPostMedia(post, api, isRendering, onRenderPhoto, onOpenImage, Modifier.padding(top = 10.dp))
            XActionRow(
                post = post,
                bookmarked = bookmarked,
                iconSize = 18.dp,
                showViews = true,
                onReply = onOpen,
                onRepost = onRepost,
                onLike = onLike,
                onBookmark = onBookmark,
                onShare = onShare,
                modifier = Modifier.padding(top = 4.dp),
            )
        }
    }
    XDivider()
}

@Composable
private fun XThreadTopBar(onBack: () -> Unit, menu: List<Pair<String, () -> Unit>>) {
    Box(modifier = Modifier.fillMaxWidth().height(52.dp)) {
        XIconButton(XIcons.Back, "返回", Modifier.align(Alignment.CenterStart).padding(start = 4.dp), onClick = onBack)
        Text(
            "帖子",
            color = XText,
            fontSize = 17.sp,
            fontWeight = FontWeight.Bold,
            modifier = Modifier.align(Alignment.Center),
        )
        XMoreMenu(menu, Modifier.align(Alignment.CenterEnd).padding(end = 4.dp)) { open ->
            XIconButton(XIcons.More, "更多", iconSize = 20.dp, onClick = open)
        }
    }
}

@Composable
private fun XFocalPost(
    post: XPost,
    api: ApiClient,
    isRendering: Boolean,
    bookmarked: Boolean,
    onOpenProfile: () -> Unit,
    onReply: () -> Unit,
    onRepost: () -> Unit,
    onLike: () -> Unit,
    onBookmark: () -> Unit,
    onShare: () -> Unit,
    onRenderPhoto: () -> Unit,
    onOpenImage: (String, String) -> Unit,
) {
    Column(modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp)) {
        Row(modifier = Modifier.padding(top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            CharacterAvatar(
                name = post.authorName,
                avatarUrl = post.avatarUrl,
                api = api,
                size = 40.dp,
                onClick = onOpenProfile,
            )
            Spacer(Modifier.width(10.dp))
            Column(modifier = Modifier.weight(1f).clickable(onClick = onOpenProfile)) {
                XAuthorLine(post.authorName, post.verified, post.isAlt, meta = "")
                Text(
                    listOf(post.handle, xTime(post.worldTimeMs, api.currentEstimatedWorldMs(), post.createdAt)).filter { it.isNotBlank() }.joinToString(" · "),
                    color = XSub,
                    fontSize = 14.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        if (post.content.isNotBlank()) {
            Text(
                rememberXText(post.content),
                color = XText,
                fontSize = 17.sp,
                lineHeight = 24.sp,
                modifier = Modifier.padding(top = 14.dp),
            )
        }
        XPostMedia(post, api, isRendering, onRenderPhoto, onOpenImage, Modifier.padding(top = 12.dp))
        Text(
            buildAnnotatedString {
                val detailTime = formatWorldXDetailTime(post.worldTimeMs, post.createdAt)
                if (detailTime.isNotBlank()) {
                    append(detailTime)
                    if (post.views > 0) append(" · ")
                }
                if (post.views > 0) {
                    withStyle(SpanStyle(color = XText, fontWeight = FontWeight.Bold)) { append(formatCount(post.views)) }
                    append(" 查看")
                }
            },
            color = XSub,
            fontSize = 15.sp,
            modifier = Modifier.padding(vertical = 14.dp),
        )
        XActionRow(
            post = post,
            bookmarked = bookmarked,
            iconSize = 20.dp,
            showViews = false,
            onReply = onReply,
            onRepost = onRepost,
            onLike = onLike,
            onBookmark = onBookmark,
            onShare = onShare,
            modifier = Modifier.padding(bottom = 6.dp),
        )
    }
    XDivider()
}

@Composable
private fun XReplyItem(
    comment: XComment,
    avatarUrl: String,
    verified: Boolean,
    replyingTo: String,
    api: ApiClient,
    onOpenProfile: () -> Unit,
    onReply: () -> Unit,
) {
    Row(
        modifier = Modifier.fillMaxWidth().clickable(onClick = onReply)
            .padding(start = 16.dp, end = 12.dp, top = 12.dp, bottom = 4.dp),
    ) {
        CharacterAvatar(
            name = comment.authorName,
            avatarUrl = avatarUrl,
            api = api,
            size = 40.dp,
            onClick = if (comment.characterId.isNullOrBlank()) null else onOpenProfile,
        )
        Spacer(Modifier.width(10.dp))
        Column(modifier = Modifier.weight(1f)) {
            XAuthorLine(
                name = comment.authorName,
                verified = verified,
                locked = false,
                meta = listOf(comment.handle, xTime(comment.worldTimeMs, api.currentEstimatedWorldMs(), comment.createdAt)).filter { it.isNotBlank() }.joinToString(" · "),
            )
            if (replyingTo.isNotBlank()) {
                Text(
                    buildAnnotatedString {
                        append("回复 ")
                        withStyle(SpanStyle(color = AppColors.XBlue)) { append(replyingTo) }
                    },
                    color = XSub,
                    fontSize = 14.sp,
                )
            }
            Text(rememberXText(comment.content), color = XText, fontSize = 15.sp, lineHeight = 20.sp)
            XAction(XIcons.Reply, "回复", 0, XSub, 17.dp, Modifier.padding(top = 4.dp), onReply)
        }
    }
    XDivider()
}

@Composable
private fun XProfileHeader(
    pc: CharacterProfile,
    api: ApiClient,
    expanding: Boolean,
    onBack: () -> Unit,
    onSearch: () -> Unit,
    onOpenImage: (String, String) -> Unit,
    onMessage: () -> Unit,
    onOpenDossier: () -> Unit,
    onFollow: () -> Unit,
) {
    Column(modifier = Modifier.fillMaxWidth()) {
        Box(modifier = Modifier.fillMaxWidth().height(172.dp)) {
            if (pc.coverUrl.isNotBlank()) {
                val cover = api.resolveMediaUrl(pc.coverUrl)
                AsyncImage(
                    model = cover,
                    contentDescription = "背景图",
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.fillMaxWidth().height(128.dp).clickable { onOpenImage(cover, pc.name) },
                )
            } else {
                Box(Modifier.fillMaxWidth().height(128.dp).background(XPlaceholder))
            }
            XBannerButton(XIcons.Back, "返回", Modifier.align(Alignment.TopStart).padding(4.dp), onBack)
            Row(modifier = Modifier.align(Alignment.TopEnd).padding(4.dp)) {
                XBannerButton(XIcons.Search, "搜索", onClick = onSearch)
            }
            Box(
                modifier = Modifier
                    .align(Alignment.BottomStart)
                    .padding(start = 12.dp)
                    .size(88.dp)
                    .clip(CircleShape)
                    .background(AppColors.XBg)
                    .padding(4.dp),
            ) {
                CharacterAvatar(
                    name = pc.name,
                    avatarUrl = pc.avatarUrl,
                    api = api,
                    size = 80.dp,
                    onClick = if (pc.avatarUrl.isNotBlank()) {
                        { onOpenImage(api.resolveMediaUrl(pc.avatarUrl), pc.name) }
                    } else null,
                )
            }
        }
        Column(modifier = Modifier.padding(start = 16.dp, end = 16.dp, top = 8.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(pc.xDisplayName.ifBlank { pc.name }, color = XText, fontWeight = FontWeight.ExtraBold, fontSize = 21.sp)
                if (pc.xVerified) {
                    Icon(Icons.Default.Verified, contentDescription = "已认证", tint = AppColors.XBlue, modifier = Modifier.size(20.dp))
                }
            }
            Text(pc.xHandle.ifBlank { "@${pc.id}" }, color = XSub, fontSize = 15.sp)
            if (pc.altUnlocked && pc.xAltHandle.isNotBlank()) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    Icon(Icons.Default.Lock, contentDescription = null, tint = XSub, modifier = Modifier.size(13.dp))
                    Text("小号 ${pc.xAltHandle}", color = XSub, fontSize = 14.sp)
                }
            }
            if (pc.xBio.isNotBlank()) {
                Text(
                    rememberXText(pc.xBio),
                    color = XText,
                    fontSize = 15.sp,
                    lineHeight = 20.sp,
                    modifier = Modifier.padding(top = 10.dp),
                )
            }
            Row(
                modifier = Modifier.padding(top = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Icon(XIcons.Location, contentDescription = null, tint = XSub, modifier = Modifier.size(17.dp))
                Text("东京 · ${pc.tokyoWard}", color = XSub, fontSize = 14.sp)
            }
            Text(
                buildAnnotatedString {
                    withStyle(SpanStyle(color = XText, fontWeight = FontWeight.Bold)) { append(formatCount(pc.xFollowers)) }
                    append(" 关注者")
                },
                color = XSub,
                fontSize = 14.sp,
                modifier = Modifier.padding(top = 8.dp),
            )
            if (expanding) {
                Row(
                    modifier = Modifier.padding(top = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    CircularProgressIndicator(modifier = Modifier.size(12.dp), strokeWidth = 1.6.dp, color = AppColors.XBlue)
                    Text("资料更新中", color = XSub, fontSize = 13.sp)
                }
            }
            Row(
                modifier = Modifier.fillMaxWidth().padding(top = 14.dp, bottom = 4.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                XPill("私信", XPillStyle.Outline, Modifier.weight(1f), onClick = onMessage)
                XPill("档案", XPillStyle.Outline, Modifier.weight(1f), onClick = onOpenDossier)
                XPill(
                    if (pc.xFollowing) "正在关注" else "关注",
                    if (pc.xFollowing) XPillStyle.Outline else XPillStyle.Light,
                    Modifier.weight(1f),
                    onClick = onFollow,
                )
            }
        }
    }
}

@Composable
private fun XProfileTabs(selected: String, onSelect: (String) -> Unit) {
    Row(modifier = Modifier.fillMaxWidth().height(48.dp), horizontalArrangement = Arrangement.SpaceAround) {
        listOf(
            Triple("posts", "帖子", Icons.Outlined.Edit),
            Triple("media", "媒体", Icons.Outlined.Image),
        ).forEach { (id, label, icon) ->
            val active = selected == id
            Column(
                modifier = Modifier.width(IntrinsicSize.Max).widthIn(min = 56.dp).fillMaxHeight()
                    .clickable { onSelect(id) },
            ) {
                Row(
                    modifier = Modifier.weight(1f).align(Alignment.CenterHorizontally),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Icon(icon, contentDescription = label, tint = if (active) XText else XSub, modifier = Modifier.size(19.dp))
                    if (active) Text(label, color = XText, fontSize = 15.sp, fontWeight = FontWeight.Bold, maxLines = 1)
                }
                Box(
                    Modifier.fillMaxWidth().height(3.dp).clip(CircleShape)
                        .background(if (active) XText else Color.Transparent),
                )
            }
        }
    }
}

@Composable
private fun XCollapsedProfileBar(name: String, total: Int, onBack: () -> Unit, modifier: Modifier = Modifier) {
    Column(modifier = modifier.fillMaxWidth().background(Color(0xF2000000))) {
        Row(
            modifier = Modifier.fillMaxWidth().height(52.dp).padding(start = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            XIconButton(XIcons.Back, "返回", onClick = onBack)
            Spacer(Modifier.width(16.dp))
            Column {
                Text(name, color = XText, fontSize = 17.sp, fontWeight = FontWeight.Bold, maxLines = 1)
                Text("$total 帖子", color = XSub, fontSize = 13.sp)
            }
        }
        XDivider()
    }
}

@Composable
private fun XSkeletonPost(withMedia: Boolean) {
    Row(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Box(Modifier.size(40.dp).clip(CircleShape).background(Color(0xFF16181C)))
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(9.dp)) {
            listOf(0.45f, 0.94f, 0.68f).forEach { fraction ->
                Box(Modifier.fillMaxWidth(fraction).height(11.dp).clip(RoundedCornerShape(4.dp)).background(Color(0xFF16181C)))
            }
            if (withMedia) Box(Modifier.fillMaxWidth().aspectRatio(1.45f).clip(XMediaShape).background(Color(0xFF16181C)))
        }
    }
    XDivider()
}

@Composable
private fun XEmptyState(title: String, body: String, action: String? = null, onAction: () -> Unit = {}) {
    Column(modifier = Modifier.fillMaxWidth().padding(horizontal = 32.dp, vertical = 36.dp)) {
        Text(title, color = XText, fontSize = 26.sp, lineHeight = 32.sp, fontWeight = FontWeight.ExtraBold)
        Text(body, color = XSub, fontSize = 15.sp, lineHeight = 20.sp, modifier = Modifier.padding(top = 8.dp))
        if (action != null) XPill(action, XPillStyle.Primary, Modifier.padding(top = 20.dp), onClick = onAction)
    }
}

@Composable
private fun XComposer(
    text: String,
    onTextChange: (String) -> Unit,
    onCancel: () -> Unit,
    onPost: () -> Unit,
) {
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { focus.requestFocus() }
    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(AppColors.XBg)
            .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) {}
            .navigationBarsPadding()
            .imePadding(),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth().height(56.dp).padding(start = 4.dp, end = 16.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                "取消",
                color = XText,
                fontSize = 16.sp,
                modifier = Modifier.clickable(onClick = onCancel).padding(12.dp),
            )
            Spacer(Modifier.weight(1f))
            XPill("发帖", XPillStyle.Primary, enabled = text.isNotBlank(), onClick = onPost)
        }
        Row(modifier = Modifier.fillMaxWidth().weight(1f).padding(horizontal = 16.dp, vertical = 8.dp)) {
            XSelfAvatar(40.dp)
            Spacer(Modifier.width(12.dp))
            XTextInput(
                value = text,
                onValueChange = onTextChange,
                placeholder = "有什么新鲜事？",
                fontSize = 19,
                modifier = Modifier.weight(1f).fillMaxHeight().padding(top = 7.dp).focusRequester(focus),
            )
        }
        XDivider()
        Row(
            modifier = Modifier.padding(horizontal = 16.dp, vertical = 14.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Icon(Icons.Outlined.Public, contentDescription = null, tint = AppColors.XBlue, modifier = Modifier.size(17.dp))
            Text("所有人可以回复", color = AppColors.XBlue, fontSize = 14.sp, fontWeight = FontWeight.Bold)
        }
    }
}

@Composable
private fun XShareSheet(
    payload: ShareablePostPayload,
    api: ApiClient,
    onDismiss: () -> Unit,
    onToast: (String, String) -> Unit,
    onOpenLineChat: (String) -> Unit,
    onOpenPlatformDm: (String, String) -> Unit = { _, _ -> },
) {
    ShareToLineBottomSheet(
        payload = payload,
        api = api,
        onDismiss = onDismiss,
        onSharedStay = { targetName ->
            onDismiss()
            onToast("已转发", "已把推文卡片发给 $targetName")
        },
        onSharedOpenChat = { targetId ->
            onDismiss()
            onOpenLineChat(targetId)
        },
        onSharedOpenPlatformDm = { targetId, channel ->
            onDismiss()
            onOpenPlatformDm(targetId, channel)
        },
    )
}
