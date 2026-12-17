package org.tokyophone.ui.screens

import org.tokyophone.platform.BackHandler
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Send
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.style.TextAlign
import org.tokyophone.ui.components.AsyncImage
import kotlinx.coroutines.launch
import org.tokyophone.data.ApiClient
import org.tokyophone.model.CharacterProfile
import org.tokyophone.model.OfPost
import org.tokyophone.model.ShareablePostPayload
import org.tokyophone.ui.components.*
import org.tokyophone.ui.theme.AppColors

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun OnlyFansScreen(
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
    onOpenImageGallery: (List<LightboxImage>, Int) -> Unit = { imgs, idx -> imgs.getOrNull(idx)?.let { onOpenImage(it.url, it.caption) } },
    onToast: (String, String) -> Unit,
) {
    val scope = rememberCoroutineScope()
    val dataRev by api.dataVersion.collectAsState()
    var dmOpen by remember { mutableStateOf(false) }
    var dmTargetCharId by remember { mutableStateOf<String?>(null) }
    val ofUnreadCount = remember(dataRev) {
        (api.cachedChannelChats["onlyfans"] ?: emptyList()).sumOf { it.unreadCount }
    }
    LaunchedEffect(Unit) {
        runCatching { api.getChannelChats("onlyfans") }
    }
    val activeRenders by api.activeMediaRenders.collectAsState()
    val isPullRefreshing by api.activeOfRefreshing.collectAsState()
    val isLoadingOlder by api.activeOfOlderLoading.collectAsState()
    val expandingList by api.expandingCharacters.collectAsState()
    val expandingIds = remember(expandingList) { expandingList.map { it.id }.toSet() }
    val savedOfCreatorId = remember {
        initialCharId?.takeIf { it.isNotBlank() } ?: api.getUiState("of:creatorId", "").ifBlank { null }
    }
    val initialOf = remember { api.cachedOfFeed[savedOfCreatorId ?: ""] ?: api.cachedOfFeed[""] }
    var creators by remember { mutableStateOf(initialOf?.first ?: emptyList()) }
    var posts by remember { mutableStateOf(initialOf?.second ?: emptyList()) }
    var selectedCreatorId by remember { mutableStateOf<String?>(savedOfCreatorId) }
    var shareTargetPost by remember { mutableStateOf<OfPost?>(null) }
    var continueHintPost by remember { mutableStateOf<OfPost?>(null) }
    LaunchedEffect(selectedCreatorId) { api.setUiState("of:creatorId", selectedCreatorId.orEmpty()) }
    LaunchedEffect(initialCharId, initialPostId) {
        if (!initialCharId.isNullOrBlank()) selectedCreatorId = initialCharId
    }
    var loading by remember { mutableStateOf(initialOf == null) }
    var pullSpinner by remember { mutableStateOf(false) }
    var prevRefreshing by remember { mutableStateOf(false) }
    var searchExpanded by remember { mutableStateOf(false) }
    var searchQuery by remember { mutableStateOf("") }
    var searchedPosts by remember { mutableStateOf<List<OfPost>?>(null) }
    var mediaOnly by remember { mutableStateOf(false) }
    var bookmarks by remember {
        mutableStateOf(api.getUiState("of:bookmarks").split(',').filter { it.isNotBlank() }.toSet())
    }

    LaunchedEffect(searchQuery, selectedCreatorId, dataRev) {
        val q = searchQuery.trim()
        if (q.isEmpty()) {
            searchedPosts = null
        } else {
            kotlinx.coroutines.delay(220)
            runCatching {
                searchedPosts = api.getOfFeed(charId = selectedCreatorId ?: "", query = q).second
            }
        }
    }

    val displayedPosts = remember(posts, searchedPosts, searchQuery) {
        val q = searchQuery.trim().lowercase()
        if (q.isEmpty()) posts
        else {
            val localMatches = posts.filter { p ->
                p.caption.lowercase().contains(q) ||
                    p.creatorName.lowercase().contains(q) ||
                    p.creatorHandle.lowercase().contains(q) ||
                    p.creatorCup.lowercase().contains(q)
            }
            val remote = searchedPosts
            if (remote == null) localMatches else (localMatches + remote).distinctBy { it.id }
        }
    }

    val feedScrollKey = buildString {
        append(if (selectedCreatorId != null) "of:creator:$selectedCreatorId" else "of:feed:all")
        if (searchQuery.isNotBlank()) append(":q:${searchQuery.trim()}")
    }
    val feedListState = org.tokyophone.ui.components.rememberPersistedLazyListState(
        api = api,
        scrollKey = feedScrollKey,
        itemCount = displayedPosts.size + (if (selectedCreatorId != null) 1 else 0),
    )

    LaunchedEffect(initialPostId, displayedPosts.size) {
        if (!initialPostId.isNullOrBlank() && displayedPosts.isNotEmpty()) {
            val idx = displayedPosts.indexOfFirst { it.id == initialPostId }
            if (idx >= 0) {
                val offset = if (selectedCreatorId != null) 1 else 0
                runCatching { feedListState.scrollToItem(idx + offset) }
            }
        }
    }

    LaunchedEffect(dataRev, selectedCreatorId) {
        val k = selectedCreatorId ?: ""
        api.cachedOfFeed[k]?.let { (c, p) ->
            creators = c
            posts = p
        }
    }

    fun reload() {
        scope.launch {
            runCatching {
                val (c, p) = api.getOfFeed(selectedCreatorId ?: "")
                creators = c
                posts = p
            }.onFailure {
                if (it is kotlinx.coroutines.CancellationException) throw it
                onToast("OnlyFans", "刷新失败")
            }
            loading = false
        }
    }

    fun pullRefreshFeed(customQuery: String = searchQuery) {
        val q = if (selectedCreatorId == null) customQuery.trim() else ""
        pullSpinner = true
        api.saveUiScrollPosition(feedScrollKey, 0, 0)
        scope.launch {
            kotlinx.coroutines.delay(760)
            pullSpinner = false
            if (!feedListState.isScrollInProgress) feedListState.scrollToItem(0)
        }
        api.refreshOfFeedInBackground(selectedCreatorId, query = q)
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

    LaunchedEffect(selectedCreatorId) {
        val k = selectedCreatorId ?: ""
        api.cachedOfFeed[k]?.let { (c, p) ->
            creators = c
            posts = p
        }
        loading = posts.isEmpty()
        reload()
    }

    fun handleBack() {
        when {
            hasExternalBack && !initialCharId.isNullOrBlank() && selectedCreatorId == initialCharId -> {
                api.setUiState("of:creatorId", "")
                onBack()
            }
            selectedCreatorId != null -> selectedCreatorId = null
            searchQuery.isNotBlank() -> searchQuery = ""
            searchExpanded -> searchExpanded = false
            else -> onBack()
        }
    }

    BackHandler(enabled = hasExternalBack || selectedCreatorId != null || searchExpanded || searchQuery.isNotBlank()) {
        handleBack()
    }
    LaunchedEffect(selectedCreatorId) { mediaOnly = false }

    val visiblePosts = if (mediaOnly && selectedCreatorId != null) displayedPosts.filter { it.imageUrl.isNotBlank() } else displayedPosts

    val activeCreator = remember(selectedCreatorId, creators, dataRev) {
        if (selectedCreatorId == null) null
        else creators.find { it.id == selectedCreatorId }
            ?: api.cachedCharacters.find { it.id == selectedCreatorId }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(Color(0xFFF6F7F9))
            .statusBarsPadding(),
    ) {
        // A creator page carries its own back button on the banner once it has loaded.
        if (selectedCreatorId == null || activeCreator == null || (loading && posts.isEmpty())) {
            Row(
                modifier = Modifier.fillMaxWidth().background(Color.White).height(52.dp).padding(start = 14.dp, end = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                if (hasExternalBack || selectedCreatorId != null) {
                    OfIconButton(Icons.AutoMirrored.Filled.ArrowBack, "返回") { handleBack() }
                }
                OnlyFansEmblem(size = 28.dp, bgColor = Color.White, glyphColor = AppColors.OfBlue)
                Text("OnlyFans", color = AppColors.OfBlue, fontWeight = FontWeight.ExtraBold, fontSize = 20.sp, letterSpacing = (-0.6).sp)
                Spacer(Modifier.weight(1f))
                PlatformDmIconBadge(
                    unreadCount = ofUnreadCount,
                    tint = OfInk,
                    badgeColor = AppColors.OfBlue,
                    onClick = {
                        dmTargetCharId = null
                        dmOpen = true
                    },
                )
                OfIconButton(if (searchExpanded) Icons.Default.Close else Icons.Outlined.Search, "搜索") {
                    if (searchExpanded) {
                        searchExpanded = false
                        searchQuery = ""
                    } else {
                        searchExpanded = true
                    }
                }
                OfIconButton(Icons.Default.Refresh, "刷新") { pullRefreshFeed() }
            }
            HorizontalDivider(color = OfLine, thickness = 0.5.dp)
        }

        if (searchExpanded) {
            Row(
                modifier = Modifier.fillMaxWidth().background(Color.White).padding(horizontal = 14.dp, vertical = 8.dp)
                    .height(40.dp).clip(CircleShape).background(Color(0xFFF1F3F5)).padding(horizontal = 14.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Icon(Icons.Outlined.Search, contentDescription = null, tint = OfMuted, modifier = Modifier.size(19.dp))
                BasicTextField(
                    value = searchQuery,
                    onValueChange = { searchQuery = it },
                    singleLine = true,
                    cursorBrush = SolidColor(AppColors.OfBlue),
                    textStyle = LocalTextStyle.current.copy(color = OfInk, fontSize = 14.sp),
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                    keyboardActions = KeyboardActions(onSearch = { if (searchQuery.isNotBlank() && selectedCreatorId == null) pullRefreshFeed(searchQuery) }),
                    decorationBox = { inner ->
                        Box {
                            if (searchQuery.isEmpty()) Text(if (selectedCreatorId != null) "搜索该主页" else "搜索", color = OfMuted, fontSize = 14.sp)
                            inner()
                        }
                    },
                    modifier = Modifier.weight(1f),
                )
                if (searchQuery.isNotBlank()) {
                    Icon(Icons.Default.Cancel, contentDescription = "清空", tint = OfMuted, modifier = Modifier.size(17.dp).clickable { searchQuery = "" })
                }
            }
            if (selectedCreatorId == null && searchQuery.isBlank()) {
                LazyRow(
                    modifier = Modifier.fillMaxWidth().background(Color.White),
                    contentPadding = PaddingValues(start = 14.dp, end = 14.dp, bottom = 8.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    items(listOf("黑丝", "浴室", "蕾丝", "白衬衫", "Cosplay", "足控", "巨乳", "丝袜")) { kw ->
                        Text(
                            "#$kw",
                            color = AppColors.OfBlue,
                            fontSize = 13.sp,
                            modifier = Modifier.clip(CircleShape).border(1.dp, OfLine, CircleShape)
                                .clickable {
                                    searchQuery = kw
                                    pullRefreshFeed(kw)
                                }.padding(horizontal = 12.dp, vertical = 6.dp),
                        )
                    }
                }
            }
            HorizontalDivider(color = OfLine, thickness = 0.5.dp)
        }

        // Creator circles, with the online dot on each portrait.
        if (selectedCreatorId == null) {
            LazyRow(
                modifier = Modifier.fillMaxWidth().background(Color.White),
                contentPadding = PaddingValues(horizontal = 12.dp, vertical = 10.dp),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                items(creators, key = { it.id }) { c ->
                    Column(
                        horizontalAlignment = Alignment.CenterHorizontally,
                        modifier = Modifier.width(66.dp).clickable { selectedCreatorId = c.id },
                    ) {
                        Box {
                            Box(Modifier.size(62.dp).border(2.dp, AppColors.OfBlue, CircleShape).padding(4.dp)) {
                                CharacterAvatar(c.name, c.avatarUrl, api, size = 54.dp)
                            }
                            OfOnlineDot(Modifier.align(Alignment.BottomEnd))
                        }
                        Text(
                            c.name,
                            color = OfInk,
                            fontSize = 11.sp,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.padding(top = 4.dp),
                        )
                    }
                }
            }
            HorizontalDivider(color = OfLine, thickness = 0.5.dp)
        }

        val ofMeta = selectedCreatorId?.let { api.cachedOfProfileMeta[it] }
        val ofProfileTotal = maxOf(posts.size, ofMeta?.first ?: posts.size)
        val ofHasMoreOlder = selectedCreatorId != null && searchQuery.isBlank() && (ofMeta?.second ?: false)

        // Deliberate Pull-To-Refresh (top) + Pull-Up Older Archive (bottom in creator channel!)
        DeliberatePullRefreshBox(
            isRefreshing = pullSpinner,
            onRefresh = { pullRefreshFeed() },
            enabled = !isPullRefreshing,
            accentColor = AppColors.OfBlue,
            lightTheme = true,
            onLoadOlder = if (selectedCreatorId != null && searchQuery.isBlank()) {
                { api.loadOlderOfForCreatorInBackground(selectedCreatorId!!) }
            } else null,
            canLoadOlder = ofHasMoreOlder,
            isLoadingOlder = isLoadingOlder,
            reachedOlderEnd = selectedCreatorId != null && searchQuery.isBlank() && !ofHasMoreOlder && ofMeta != null,
            modifier = Modifier.weight(1f).fillMaxWidth(),
        ) {
            if (loading && posts.isEmpty()) {
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    CircularProgressIndicator(color = AppColors.OfBlue)
                }
            } else {
                LazyColumn(
                    state = feedListState,
                    modifier = Modifier.fillMaxSize(),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                    contentPadding = PaddingValues(bottom = 24.dp),
                ) {
                    // The creator header stays first so refresh skeletons appear below it.
                    if (activeCreator != null) {
                        item(key = "creator_hdr_${activeCreator.id}") {
                            OfProfileHeader(
                                c = activeCreator,
                                api = api,
                                postCount = ofProfileTotal,
                                expanding = expandingIds.contains(activeCreator.id) || activeCreator.isExpanding,
                                mediaOnly = mediaOnly,
                                onTab = { mediaOnly = it },
                                onBack = { handleBack() },
                                onSubscribe = {
                                    scope.launch { runCatching { api.toggleOfSubscribe(activeCreator.id); reload() } }
                                },
                                onMessage = {
                                    dmTargetCharId = activeCreator.id
                                    dmOpen = true
                                },
                                onDossier = { onOpenCreatorProfile(activeCreator.id) },
                                onOpenImage = onOpenImage,
                            )
                        }
                    }

                    if (isPullRefreshing && !pullSpinner) {
                        items(if (selectedCreatorId == null) 3 else 2, key = { idx -> "of_refresh_skeleton_$idx" }) { idx ->
                            Column(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .background(Color.White)
                                    .padding(bottom = 14.dp),
                            ) {
                                Row(
                                    modifier = Modifier.padding(horizontal = 14.dp, vertical = 12.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                                ) {
                                    Box(Modifier.size(44.dp).clip(CircleShape).background(Color(0xFFE5E9EF)))
                                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                        Box(Modifier.width(100.dp).height(12.dp).clip(RoundedCornerShape(4.dp)).background(Color(0xFFE5E9EF)))
                                        Box(Modifier.width(72.dp).height(10.dp).clip(RoundedCornerShape(4.dp)).background(Color(0xFFEEF2F6)))
                                    }
                                }
                                Box(Modifier.padding(horizontal = 14.dp).fillMaxWidth(0.8f).height(12.dp).clip(RoundedCornerShape(4.dp)).background(Color(0xFFEEF2F6)))
                                Spacer(Modifier.height(10.dp))
                                Box(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .aspectRatio(0.92f)
                                        .background(Color(0xFFEDF1F5)),
                                    contentAlignment = Alignment.Center,
                                ) {
                                                                    }
                            }
                        }
                    }

                    if (displayedPosts.isEmpty() && !isPullRefreshing && searchQuery.isNotBlank()) {
                        item(key = "of_search_empty") {
                            Column(
                                modifier = Modifier.fillMaxWidth().padding(horizontal = 24.dp, vertical = 38.dp),
                                horizontalAlignment = Alignment.CenterHorizontally,
                                verticalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                if (selectedCreatorId != null) {
                                    Text("该主页没有相关帖子", color = Color(0xFF64748B), fontSize = 13.5.sp)
                                    OutlinedButton(
                                        onClick = { selectedCreatorId = null },
                                        border = BorderStroke(1.dp, AppColors.OfBlue),
                                        shape = RoundedCornerShape(99.dp),
                                    ) {
                                        Text("在全站搜索", color = AppColors.OfBlue, fontWeight = FontWeight.Bold, fontSize = 13.sp)
                                    }
                                } else {
                                    Text("没有找到“$searchQuery”相关的帖子", color = Color(0xFF64748B), fontSize = 13.5.sp)
                                    Button(
                                        onClick = { pullRefreshFeed(searchQuery) },
                                        colors = ButtonDefaults.buttonColors(containerColor = AppColors.OfBlue),
                                        shape = RoundedCornerShape(99.dp),
                                    ) {
                                        Text("刷新结果", fontWeight = FontWeight.Bold, fontSize = 13.sp)
                                    }
                                }
                            }
                        }
                    }

                    items(visiblePosts, key = { it.id }) { p ->
                        OfPostCard(
                            p = p,
                            api = api,
                            isBusy = activeRenders.contains("of:${p.id}"),
                            bookmarked = p.id in bookmarks,
                            onOpenCreator = { selectedCreatorId = p.characterId },
                            onLike = { scope.launch { runCatching { api.toggleOfLike(p.id); reload() } } },
                            onTip = {
                                dmTargetCharId = p.characterId
                                dmOpen = true
                            },
                            onShare = { shareTargetPost = p },
                            onDossier = { onOpenCreatorProfile(p.characterId) },
                            onBookmark = {
                                bookmarks = if (p.id in bookmarks) bookmarks - p.id else bookmarks + p.id
                                api.setUiState("of:bookmarks", bookmarks.joinToString(","))
                            },
                            onUnlock = {
                                api.renderMediaInBackground("of:${p.id}", "OnlyFans", "OF") {
                                    api.unlockOfPost(p.id)
                                    if (p.imageUrl.isBlank()) api.renderOfPost(p.id)
                                    api.getOfFeed("")
                                    if (!selectedCreatorId.isNullOrBlank()) api.getOfFeed(selectedCreatorId!!)
                                }
                            },
                            isContinuing = activeRenders.contains("of:${p.id}:continue"),
                            onRender = {
                                api.renderMediaInBackground("of:${p.id}", "OnlyFans", "OF") {
                                    api.renderOfPost(p.id)
                                    api.getOfFeed("")
                                    if (!selectedCreatorId.isNullOrBlank()) api.getOfFeed(selectedCreatorId!!)
                                }
                            },
                            onContinue = {
                                api.renderMediaInBackground("of:${p.id}:continue", "OnlyFans 套图", "OF") {
                                    api.continueOfPost(p.id)
                                    api.getOfFeed("")
                                    if (!selectedCreatorId.isNullOrBlank()) api.getOfFeed(selectedCreatorId!!)
                                }
                            },
                            onContinueWithHint = { continueHintPost = p },
                            onOpenImage = onOpenImage,
                            onOpenImageGallery = onOpenImageGallery,
                        )
                    }
                    if (selectedCreatorId != null && searchQuery.isBlank()) {
                        if (isLoadingOlder) {
                            items(2, key = { idx -> "of_older_skeleton_$idx" }) { OfSkeletonPost() }
                        } else if (ofHasMoreOlder) {
                            item(key = "of_older_footer_${selectedCreatorId}") {
                                Text(
                                    "加载更多帖子",
                                    color = AppColors.OfBlue,
                                    fontSize = 14.sp,
                                    fontWeight = FontWeight.Bold,
                                    textAlign = TextAlign.Center,
                                    modifier = Modifier.fillMaxWidth()
                                        .clickable { api.loadOlderOfForCreatorInBackground(selectedCreatorId!!) }
                                        .padding(vertical = 18.dp),
                                )
                            }
                        }
                    }
                }
            }
        }

        PhoneHomeGesturePill(lightTheme = true, onGoHome = onBackHome)
    }


    continueHintPost?.let { target ->
        var hintInput by remember(target.id) { mutableStateOf("") }
        AlertDialog(
            onDismissRequest = { continueHintPost = null },
            containerColor = Color.White,
            title = { Text("指定下一张视角", color = OfInk, fontWeight = FontWeight.Bold, fontSize = 16.sp) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        "留空则按本套图的连贯分镜加载下一张；也可以写一句想看的机位或动作（如“背影回眸”“近景特写”）。",
                        color = OfMuted,
                        fontSize = 12.5.sp,
                        lineHeight = 18.sp,
                    )
                    OutlinedTextField(
                        value = hintInput,
                        onValueChange = { hintInput = it },
                        placeholder = { Text("例如：换个仰拍角度 / 近景特写", fontSize = 13.sp, color = OfMuted) },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                        textStyle = LocalTextStyle.current.copy(color = OfInk, fontSize = 14.sp),
                    )
                }
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        val h = hintInput.trim()
                        val postId = target.id
                        continueHintPost = null
                        api.renderMediaInBackground("of:$postId:continue", "OnlyFans 套图", "OF") {
                            api.continueOfPost(postId, h)
                            api.getOfFeed("")
                            if (!selectedCreatorId.isNullOrBlank()) api.getOfFeed(selectedCreatorId!!)
                        }
                    },
                ) { Text("加载", color = AppColors.OfBlue, fontWeight = FontWeight.Bold) }
            },
            dismissButton = {
                TextButton(onClick = { continueHintPost = null }) { Text("取消", color = OfMuted) }
            },
        )
    }

    shareTargetPost?.let { sp ->
        ShareToLineBottomSheet(
            payload = ShareablePostPayload(
                itemType = "onlyfans",
                itemId = sp.id,
                authorCharId = sp.characterId,
                authorName = sp.creatorName,
                authorAvatar = sp.creatorAvatar,
                handle = if (sp.isPpv) "${sp.creatorHandle} · $${sp.ppvPriceUsd} PPV" else sp.creatorHandle,
                title = "${sp.creatorName} 的 OnlyFans 私密动态",
                subtitle = sp.caption,
                previewUrl = if (sp.unlocked || !sp.isPpv) sp.imageUrl else "",
            ),
            api = api,
            onDismiss = { shareTargetPost = null },
            onSharedStay = { targetName ->
                shareTargetPost = null
                onToast("已转发", "已把 OnlyFans 动态卡片发给 $targetName")
            },
            onSharedOpenChat = { targetId ->
                shareTargetPost = null
                onOpenLineChat(targetId)
            },
            onSharedOpenPlatformDm = { targetId, _ ->
                shareTargetPost = null
                dmTargetCharId = targetId
                dmOpen = true
            },
        )
    }

    if (dmOpen) {
        PlatformDmOverlay(
            baseChannel = "onlyfans",
            api = api,
            initialCharId = dmTargetCharId,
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
    }
}

private val OfInk = Color(0xFF242529)
private val OfMuted = Color(0xFF8A96A3)
private val OfLine = Color(0xFFE9EBEE)

@Composable
private fun OfIconButton(icon: ImageVector, label: String, tint: Color = OfInk, onClick: () -> Unit) {
    Box(
        modifier = Modifier.size(44.dp).clip(CircleShape).clickable(onClickLabel = label, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Icon(icon, contentDescription = label, tint = tint, modifier = Modifier.size(23.dp))
    }
}

@Composable
private fun OfOnlineDot(modifier: Modifier = Modifier) {
    Box(modifier.size(14.dp).clip(CircleShape).background(Color.White).padding(2.dp).clip(CircleShape).background(Color(0xFF3AC83A)))
}

@Composable
private fun OfProfileHeader(
    c: CharacterProfile,
    api: ApiClient,
    postCount: Int,
    expanding: Boolean,
    mediaOnly: Boolean,
    onTab: (Boolean) -> Unit,
    onBack: () -> Unit,
    onSubscribe: () -> Unit,
    onMessage: () -> Unit,
    onDossier: () -> Unit,
    onOpenImage: (String, String) -> Unit,
) {
    Column(modifier = Modifier.fillMaxWidth().background(Color.White)) {
        Box(Modifier.fillMaxWidth().height(184.dp)) {
            Box(Modifier.fillMaxWidth().height(140.dp).background(Color(0xFF7FB8DA))) {
                if (c.coverUrl.isNotBlank()) {
                    AsyncImage(
                        model = api.resolveMediaUrl(c.coverUrl),
                        contentDescription = null,
                        contentScale = ContentScale.Crop,
                        modifier = Modifier.fillMaxSize(),
                    )
                }
                Box(Modifier.fillMaxSize().background(Color(0x59000000)))
                Row(Modifier.padding(4.dp), verticalAlignment = Alignment.CenterVertically) {
                    OfIconButton(Icons.AutoMirrored.Filled.ArrowBack, "返回", Color.White, onBack)
                    Column {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                            Text(c.name, color = Color.White, fontSize = 17.sp, fontWeight = FontWeight.Bold)
                            Icon(Icons.Default.Verified, contentDescription = null, tint = Color.White, modifier = Modifier.size(15.dp))
                        }
                        Text("$postCount 帖子", color = Color.White, fontSize = 12.sp)
                    }
                }
            }
            Box(Modifier.align(Alignment.BottomStart).padding(start = 14.dp)) {
                Box(Modifier.size(92.dp).clip(CircleShape).background(Color.White).padding(4.dp)) {
                    CharacterAvatar(
                        c.name, c.avatarUrl, api, size = 84.dp,
                        onClick = if (c.avatarUrl.isNotBlank()) {
                            { onOpenImage(api.resolveMediaUrl(c.avatarUrl), c.name) }
                        } else null,
                    )
                }
                OfOnlineDot(Modifier.align(Alignment.BottomEnd).padding(end = 4.dp, bottom = 4.dp))
            }
            Row(
                modifier = Modifier.align(Alignment.BottomEnd).padding(end = 12.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                listOf(
                    Triple(Icons.Outlined.MonetizationOn, "打赏", onMessage),
                    Triple(Icons.Outlined.ChatBubbleOutline, "私信", onMessage),
                ).forEach { (icon, label, action) ->
                    Box(
                        modifier = Modifier.size(38.dp).clip(CircleShape).border(1.dp, OfLine, CircleShape)
                            .clickable(onClickLabel = label, onClick = action),
                        contentAlignment = Alignment.Center,
                    ) { Icon(icon, contentDescription = label, tint = AppColors.OfBlue, modifier = Modifier.size(20.dp)) }
                }
                Row(
                    modifier = Modifier.height(38.dp).clip(CircleShape).border(1.dp, OfLine, CircleShape)
                        .clickable(onClick = onDossier).padding(horizontal = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                ) {
                    Icon(Icons.Outlined.PersonOutline, contentDescription = null, tint = AppColors.OfBlue, modifier = Modifier.size(19.dp))
                    Text("档案", color = AppColors.OfBlue, fontSize = 13.sp, fontWeight = FontWeight.Bold)
                }
            }
        }
        Column(Modifier.padding(horizontal = 16.dp, vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Column {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(c.name, color = OfInk, fontSize = 20.sp, fontWeight = FontWeight.ExtraBold)
                    Icon(Icons.Default.Verified, contentDescription = "已认证", tint = AppColors.OfBlue, modifier = Modifier.size(18.dp))
                }
                Text("${c.ofHandle} · 在线", color = OfMuted, fontSize = 13.sp)
            }
            if (c.ofBio.isNotBlank()) Text(c.ofBio, color = OfInk, fontSize = 14.sp, lineHeight = 20.sp)
            Text("${c.tokyoWard} · ${c.bodySummary}", color = OfMuted, fontSize = 12.5.sp)
            if (expanding) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    CircularProgressIndicator(modifier = Modifier.size(12.dp), strokeWidth = 1.6.dp, color = AppColors.OfBlue)
                    Text("资料更新中", color = OfMuted, fontSize = 12.5.sp)
                }
            }
        }
        HorizontalDivider(color = OfLine, thickness = 6.dp)
        Column(Modifier.padding(horizontal = 16.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("订阅", color = OfMuted, fontSize = 12.sp, fontWeight = FontWeight.Bold)
            Row(
                modifier = Modifier.fillMaxWidth().height(44.dp).clip(CircleShape)
                    .background(if (c.ofSubscribed) Color.White else AppColors.OfBlue)
                    .border(1.dp, AppColors.OfBlue, CircleShape)
                    .clickable(onClick = onSubscribe).padding(horizontal = 18.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                val ink = if (c.ofSubscribed) AppColors.OfBlue else Color.White
                Text(if (c.ofSubscribed) "已订阅" else "订阅", color = ink, fontSize = 14.sp, fontWeight = FontWeight.Bold)
                Text("每月 $${c.ofPriceUsd}", color = ink, fontSize = 14.sp, fontWeight = FontWeight.Bold)
            }
        }
        HorizontalDivider(color = OfLine, thickness = 6.dp)
        Row(Modifier.fillMaxWidth().height(46.dp)) {
            listOf(false to "$postCount 帖子", true to "媒体").forEach { (media, label) ->
                val active = mediaOnly == media
                Column(Modifier.weight(1f).fillMaxHeight().clickable { onTab(media) }) {
                    Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
                        Text(label, color = if (active) OfInk else OfMuted, fontSize = 13.sp, fontWeight = FontWeight.Bold)
                    }
                    Box(Modifier.fillMaxWidth().height(2.dp).background(if (active) OfInk else OfLine))
                }
            }
        }
    }
}

@Composable
private fun OfPostCard(
    p: OfPost,
    api: ApiClient,
    isBusy: Boolean,
    isContinuing: Boolean = false,
    bookmarked: Boolean,
    onOpenCreator: () -> Unit,
    onLike: () -> Unit,
    onTip: () -> Unit,
    onShare: () -> Unit,
    onDossier: () -> Unit,
    onBookmark: () -> Unit,
    onUnlock: () -> Unit,
    onRender: () -> Unit,
    onContinue: () -> Unit = {},
    onContinueWithHint: () -> Unit = {},
    onOpenImage: (String, String) -> Unit,
    onOpenImageGallery: (List<LightboxImage>, Int) -> Unit = { imgs, idx -> imgs.getOrNull(idx)?.let { onOpenImage(it.url, it.caption) } },
) {
    var menu by remember { mutableStateOf(false) }
    val avatarFull = api.resolveMediaUrl(p.creatorAvatar)
    Column(modifier = Modifier.fillMaxWidth().background(Color.White)) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(start = 14.dp, top = 12.dp, bottom = 10.dp, end = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Box {
                CharacterAvatar(p.creatorName, p.creatorAvatar, api, size = 44.dp, onClick = onOpenCreator)
                OfOnlineDot(Modifier.align(Alignment.BottomEnd))
            }
            Column(modifier = Modifier.weight(1f).clickable(onClick = onOpenCreator)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(p.creatorName, color = OfInk, fontWeight = FontWeight.Bold, fontSize = 15.sp, maxLines = 1)
                    Icon(Icons.Default.Verified, contentDescription = null, tint = AppColors.OfBlue, modifier = Modifier.size(15.dp))
                }
                Text(p.creatorHandle, color = OfMuted, fontSize = 13.sp, maxLines = 1)
            }
            Text(formatWorldFeedTimestamp(p.worldTimeMs, api.currentEstimatedWorldMs(), p.createdAt), color = OfMuted, fontSize = 12.sp)
            Box {
                OfIconButton(Icons.Default.MoreHoriz, "更多", OfMuted) { menu = true }
                DropdownMenu(expanded = menu, onDismissRequest = { menu = false }, modifier = Modifier.background(Color.White)) {
                    if (p.allPhotos.isNotEmpty() && (p.unlocked || !p.isPpv)) {
                        DropdownMenuItem(text = { Text("指定视角加载下一张", color = OfInk) }, onClick = { menu = false; onContinueWithHint() })
                    }
                    DropdownMenuItem(text = { Text("转发到 LINE", color = OfInk) }, onClick = { menu = false; onShare() })
                    DropdownMenuItem(text = { Text("查看主页", color = OfInk) }, onClick = { menu = false; onOpenCreator() })
                    DropdownMenuItem(text = { Text("查看档案", color = OfInk) }, onClick = { menu = false; onDossier() })
                }
            }
        }
        if (p.caption.isNotBlank()) {
            Text(
                p.caption,
                color = OfInk,
                fontSize = 15.sp,
                lineHeight = 21.sp,
                modifier = Modifier.padding(start = 14.dp, end = 14.dp, bottom = 10.dp),
            )
        }
        val photos = p.allPhotos
        val showPhotoPager = photos.isNotEmpty() && (p.unlocked || !p.isPpv)
        val pagerScope = rememberCoroutineScope()
        val pagerState = rememberPagerState(initialPage = 0, pageCount = { photos.size.coerceAtLeast(1) })
        var prevPhotoCount by remember(p.id) { mutableStateOf(photos.size) }
        LaunchedEffect(photos.size) {
            if (photos.size > prevPhotoCount && photos.isNotEmpty()) {
                pagerState.animateScrollToPage(photos.lastIndex)
            }
            prevPhotoCount = photos.size
        }
        when {
            !p.unlocked && p.isPpv -> BlurredPhotoSlot(
                previewImageUrl = if (p.imageUrl.isNotBlank()) api.resolveMediaUrl(p.imageUrl) else avatarFull,
                aspectRatio = 0.82f,
                isBusy = isBusy,
                label = "解锁帖子 · $${p.ppvPriceUsd}",
                isLocked = true,
                accentColor = AppColors.OfBlue,
                cornerRadius = 0.dp,
                onClick = onUnlock,
            )
            photos.isNotEmpty() -> {
                val galleryItems = remember(photos, p.creatorName, p.caption) {
                    photos.mapIndexed { idx, ph ->
                        val label = ph.angleLabel.ifBlank { "第 ${idx + 1} 张" }
                        LightboxImage(
                            url = api.resolveMediaUrl(ph.url),
                            caption = "${p.creatorName} · $label · ${p.caption.take(36)}",
                        )
                    }
                }
                Box(modifier = Modifier.fillMaxWidth().aspectRatio(0.80f)) {
                    HorizontalPager(
                        state = pagerState,
                        modifier = Modifier.fillMaxSize(),
                    ) { pageIdx ->
                        val photo = photos[pageIdx]
                        val full = api.resolveMediaUrl(photo.url)
                        AsyncImage(
                            model = full,
                            contentDescription = p.caption,
                            contentScale = ContentScale.Crop,
                            modifier = Modifier.fillMaxSize()
                                .clickable { onOpenImageGallery(galleryItems, pageIdx) },
                        )
                    }
                    val curPhoto = photos.getOrNull(pagerState.currentPage)
                    if (!curPhoto?.angleLabel.isNullOrBlank()) {
                        Box(
                            modifier = Modifier
                                .align(Alignment.TopEnd)
                                .padding(10.dp)
                                .clip(RoundedCornerShape(999.dp))
                                .background(Color.Black.copy(alpha = 0.52f))
                                .padding(horizontal = 9.dp, vertical = 4.dp),
                        ) {
                            Text(curPhoto!!.angleLabel, color = Color.White.copy(alpha = 0.92f), fontSize = 11.sp, fontWeight = FontWeight.Medium)
                        }
                    }
                }
            }
            else -> BlurredPhotoSlot(
                previewImageUrl = avatarFull,
                aspectRatio = 0.82f,
                isBusy = isBusy,
                label = "查看照片",
                accentColor = AppColors.OfBlue,
                cornerRadius = 0.dp,
                onClick = onRender,
            )
        }
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            OfIconButton(
                if (p.likedByUser) Icons.Filled.Favorite else Icons.Outlined.FavoriteBorder,
                "赞",
                if (p.likedByUser) Color(0xFFEF4B5C) else OfMuted,
                onLike,
            )
            Row(
                modifier = Modifier.height(44.dp).clip(CircleShape).clickable(onClick = onShare).padding(horizontal = 9.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Icon(Icons.Outlined.Share, contentDescription = "转发到 LINE", tint = OfMuted, modifier = Modifier.size(20.dp))
                Text("LINE", color = OfMuted, fontSize = 13.sp, fontWeight = FontWeight.Bold)
            }
            Row(
                modifier = Modifier.height(44.dp).clip(CircleShape).clickable(onClick = onTip).padding(horizontal = 9.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(5.dp),
            ) {
                Icon(Icons.Outlined.MonetizationOn, contentDescription = null, tint = OfMuted, modifier = Modifier.size(22.dp))
                Text("打赏", color = OfMuted, fontSize = 13.sp, fontWeight = FontWeight.Bold)
            }
            if (showPhotoPager) {
                val canPrev = pagerState.currentPage > 0
                val hasNextLoaded = pagerState.currentPage < photos.lastIndex
                Row(
                    modifier = Modifier.padding(start = 2.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    IconButton(
                        onClick = {
                            if (canPrev) pagerScope.launch { pagerState.animateScrollToPage(pagerState.currentPage - 1) }
                        },
                        enabled = canPrev,
                        modifier = Modifier.size(30.dp),
                    ) {
                        Icon(
                            Icons.Default.ChevronLeft,
                            contentDescription = "上一张",
                            tint = if (canPrev) OfInk else Color(0xFFCBD5E1),
                            modifier = Modifier.size(20.dp),
                        )
                    }
                    Text(
                        text = if (photos.size > 1) "${pagerState.currentPage + 1}/${photos.size}" else "1",
                        color = OfMuted,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.SemiBold,
                        textAlign = TextAlign.Center,
                        modifier = Modifier.widthIn(min = 24.dp),
                    )
                    IconButton(
                        onClick = {
                            if (hasNextLoaded) {
                                pagerScope.launch { pagerState.animateScrollToPage(pagerState.currentPage + 1) }
                            } else if (!isContinuing) {
                                onContinue()
                            }
                        },
                        enabled = hasNextLoaded || !isContinuing,
                        modifier = Modifier.size(30.dp),
                    ) {
                        if (isContinuing && !hasNextLoaded) {
                            CircularProgressIndicator(
                                color = AppColors.OfBlue,
                                strokeWidth = 2.dp,
                                modifier = Modifier.size(14.dp),
                            )
                        } else {
                            Icon(
                                Icons.Default.ChevronRight,
                                contentDescription = "下一张",
                                tint = if (hasNextLoaded) OfInk else AppColors.OfBlue,
                                modifier = Modifier.size(20.dp),
                            )
                        }
                    }
                }
            }
            Spacer(Modifier.weight(1f))
            OfIconButton(
                if (bookmarked) Icons.Filled.Bookmark else Icons.Outlined.BookmarkBorder,
                "收藏",
                if (bookmarked) AppColors.OfBlue else OfMuted,
                onBookmark,
            )
        }
        Text(
            "${p.likes} 个赞",
            color = OfInk,
            fontSize = 13.sp,
            fontWeight = FontWeight.Bold,
            modifier = Modifier.padding(start = 14.dp, bottom = 14.dp),
        )
    }
}

@Composable
private fun OfSkeletonPost() {
    Column(Modifier.fillMaxWidth().background(Color.White).padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Box(Modifier.fillMaxWidth(0.5f).height(12.dp).clip(RoundedCornerShape(4.dp)).background(Color(0xFFE9EDF1)))
        Box(Modifier.fillMaxWidth().height(180.dp).background(Color(0xFFF1F3F5)))
    }
}
