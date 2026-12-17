package org.tokyophone.ui.screens

import org.tokyophone.platform.BackHandler
import androidx.compose.animation.core.*
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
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
import androidx.compose.material.icons.automirrored.filled.ArrowBack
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
import org.tokyophone.ui.components.AsyncImage
import kotlinx.coroutines.launch
import org.tokyophone.data.ApiClient
import org.tokyophone.model.PhubCreator
import org.tokyophone.model.PhubVideo
import org.tokyophone.model.ShareablePostPayload
import org.tokyophone.ui.components.*
import org.tokyophone.ui.theme.AppColors

@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
fun PronHubScreen(
    api: ApiClient,
    initialCharId: String? = null,
    initialVideoId: String? = null,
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
    val phubUnreadCount = remember(dataRev) {
        (api.cachedChannelChats["phub"] ?: emptyList()).sumOf { it.unreadCount }
    }
    LaunchedEffect(Unit) {
        runCatching { api.getChannelChats("phub") }
    }
    val activeRenders by api.activeMediaRenders.collectAsState()
    val phubRefreshCount by api.activePhubRefreshCount.collectAsState()
    val isLoadingOlder by api.activePhubOlderLoading.collectAsState()
    val expandingList by api.expandingCharacters.collectAsState()
    val expandingIds = remember(expandingList) { expandingList.map { it.id }.toSet() }
    val categories = listOf("全部", "POV", "Solo", "Cosplay", "Lingerie", "Hotel Tape", "Japanese")
    val savedPhubCategory = remember { api.getUiState("phub:category", "全部") }
    val savedPhubChannelId = remember {
        initialCharId?.takeIf { it.isNotBlank() } ?: api.getUiState("phub:channelCharId", "").ifBlank { null }
    }
    var selectedCategory by remember { mutableStateOf(savedPhubCategory) }
    var selectedChannelCharId by remember { mutableStateOf<String?>(savedPhubChannelId) }
    var showChannelsTab by remember {
        mutableStateOf(savedPhubChannelId == null && api.getUiState("phub:channelsTab", "false") == "true")
    }
    LaunchedEffect(selectedCategory) { api.setUiState("phub:category", selectedCategory) }
    LaunchedEffect(selectedChannelCharId) { api.setUiState("phub:channelCharId", selectedChannelCharId.orEmpty()) }
    LaunchedEffect(showChannelsTab) { api.setUiState("phub:channelsTab", showChannelsTab.toString()) }
    var creators by remember { mutableStateOf(api.cachedPhubCreators) }
    var searchExpanded by remember { mutableStateOf(false) }
    var searchQuery by remember { mutableStateOf("") }
    var searchedVideos by remember { mutableStateOf<List<PhubVideo>?>(null) }
    val initVideoCacheKey = if (savedPhubChannelId.isNullOrBlank()) savedPhubCategory else "char:$savedPhubChannelId"
    var videos by remember { mutableStateOf(api.cachedPhubVideos[initVideoCacheKey] ?: emptyList()) }
    var activeVideo by remember { mutableStateOf<PhubVideo?>(null) }
    var shareTargetVideo by remember { mutableStateOf<PhubVideo?>(null) }

    fun toSharePayload(v: PhubVideo) = ShareablePostPayload(
        itemType = "phub",
        itemId = v.id,
        authorCharId = v.characterId,
        authorName = v.creatorName,
        authorAvatar = v.creatorAvatar,
        handle = "${v.channelName} · ${v.duration}",
        title = v.title,
        subtitle = v.description,
        previewUrl = v.thumbnailUrl,
        coCreators = v.coCreators.map { it.id to it.name },
    )

    LaunchedEffect(initialCharId, initialVideoId) {
        if (!initialVideoId.isNullOrBlank()) {
            val cachedHit = api.cachedPhubVideos.values.flatten().find { it.id == initialVideoId }
            if (cachedHit != null) {
                activeVideo = cachedHit
            } else {
                val loaded = runCatching { api.getPhubVideos("全部") }.getOrDefault(emptyList())
                loaded.find { it.id == initialVideoId }?.let { activeVideo = it }
            }
        } else if (!initialCharId.isNullOrBlank()) {
            activeVideo = null
            showChannelsTab = false
            selectedChannelCharId = initialCharId
        }
    }
    var loading by remember { mutableStateOf(api.cachedPhubVideos[initVideoCacheKey].isNullOrEmpty()) }
    var pullSpinner by remember { mutableStateOf(false) }
    val isPullRefreshing = phubRefreshCount > 0
    var prevRefreshing by remember { mutableStateOf(false) }
    var loadingComments by remember { mutableStateOf(false) }
    var isPlaying by remember { mutableStateOf(true) }

    LaunchedEffect(searchQuery, selectedCategory, selectedChannelCharId, dataRev) {
        val q = searchQuery.trim()
        if (q.isEmpty()) {
            searchedVideos = null
        } else {
            kotlinx.coroutines.delay(220)
            runCatching {
                searchedVideos = api.getPhubVideos(
                    category = if (selectedChannelCharId.isNullOrBlank()) selectedCategory else "全部",
                    charId = selectedChannelCharId ?: "",
                    query = q,
                )
            }
        }
    }

    val displayedVideos = remember(videos, searchedVideos, searchQuery) {
        val q = searchQuery.trim().lowercase()
        if (q.isEmpty()) videos
        else {
            val localMatches = videos.filter { v ->
                v.title.lowercase().contains(q) ||
                    v.description.lowercase().contains(q) ||
                    v.channelName.lowercase().contains(q) ||
                    v.creatorName.lowercase().contains(q) ||
                    v.creatorWard.lowercase().contains(q) ||
                    v.creatorOccupation.lowercase().contains(q) ||
                    v.creatorCup.lowercase().contains(q) ||
                    v.category.lowercase().contains(q) ||
                    v.tags.any { it.lowercase().contains(q) }
            }
            val remote = searchedVideos
            if (remote == null) localMatches else (localMatches + remote).distinctBy { it.id }
        }
    }

    val feedScrollKey = buildString {
        append(if (!selectedChannelCharId.isNullOrBlank()) "phub:channel:$selectedChannelCharId" else "phub:feed:$selectedCategory")
        if (searchQuery.isNotBlank()) append(":q:${searchQuery.trim()}")
    }
    val feedListState = org.tokyophone.ui.components.rememberPersistedLazyListState(
        api = api,
        scrollKey = feedScrollKey,
        itemCount = displayedVideos.size + 1,
    )

    val currentCacheKey = if (selectedChannelCharId.isNullOrBlank()) selectedCategory else "char:${selectedChannelCharId}"

    LaunchedEffect(dataRev, selectedCategory, selectedChannelCharId) {
        if (api.cachedPhubCreators.isNotEmpty()) creators = api.cachedPhubCreators
        api.cachedPhubVideos[currentCacheKey]?.let { cached ->
            videos = cached
            activeVideo?.let { cur ->
                cached.find { it.id == cur.id }?.let { activeVideo = it }
            }
        }
    }

    fun reload() {
        scope.launch {
            runCatching {
                videos = api.getPhubVideos(
                    category = if (selectedChannelCharId.isNullOrBlank()) selectedCategory else "全部",
                    charId = selectedChannelCharId ?: "",
                )
                if (api.cachedPhubCreators.isNotEmpty()) creators = api.cachedPhubCreators
                activeVideo?.let { cur ->
                    videos.find { it.id == cur.id }?.let { activeVideo = it }
                }
            }.onFailure {
                if (it is kotlinx.coroutines.CancellationException) throw it
                onToast("PornHub", "加载失败")
            }
            loading = false
        }
    }

    fun pullRefreshVideos(customQuery: String = searchQuery) {
        val inChannel = !selectedChannelCharId.isNullOrBlank()
        val q = if (inChannel) "" else customQuery.trim()
        if (isPullRefreshing && q.isEmpty()) return
        if (q.isNotBlank() && !inChannel) selectedCategory = "全部"
        pullSpinner = true
        api.saveUiScrollPosition(feedScrollKey, 0, 0)
        scope.launch {
            kotlinx.coroutines.delay(760)
            pullSpinner = false
            if (!feedListState.isScrollInProgress) {
                feedListState.scrollToItem(0)
            }
        }
        api.refreshPhubFeedInBackground(
            category = if (q.isNotBlank() || inChannel) "全部" else selectedCategory,
            count = if (inChannel) 2 else 3,
            query = q,
            charId = selectedChannelCharId ?: "",
        )
    }

    // Fix scroll anchor jump when skeleton cards disappear and real videos insert at top!
    LaunchedEffect(phubRefreshCount) {
        if (phubRefreshCount > 0) {
            prevRefreshing = true
            if (!feedListState.isScrollInProgress) {
                feedListState.scrollToItem(0)
            }
        } else if (prevRefreshing) {
            prevRefreshing = false
            kotlinx.coroutines.delay(70)
            if (!feedListState.isScrollInProgress) {
                feedListState.scrollToItem(0)
            }
        }
    }

    LaunchedEffect(selectedCategory, selectedChannelCharId) {
        api.cachedPhubVideos[currentCacheKey]?.let { videos = it }
        loading = videos.isEmpty()
        reload()
    }

    fun handleBack() {
        when {
            hasExternalBack && !initialVideoId.isNullOrBlank() && activeVideo?.id == initialVideoId -> {
                activeVideo = null
                onBack()
            }
            hasExternalBack && !initialCharId.isNullOrBlank() && activeVideo == null && selectedChannelCharId == initialCharId -> {
                api.setUiState("phub:channelCharId", "")
                onBack()
            }
            activeVideo != null -> activeVideo = null
            selectedChannelCharId != null -> selectedChannelCharId = null
            showChannelsTab -> showChannelsTab = false
            searchQuery.isNotBlank() -> searchQuery = ""
            searchExpanded -> searchExpanded = false
            else -> onBack()
        }
    }

    BackHandler(
        enabled = hasExternalBack || activeVideo != null || selectedChannelCharId != null || showChannelsTab || searchExpanded || searchQuery.isNotBlank(),
    ) {
        handleBack()
    }

    if (dmOpen) {
        PlatformDmOverlay(
            baseChannel = "phub",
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
        return
    }

    // ═══ 1:1 AUTHENTIC PRONHUB WATCH SCREEN ═══
    if (activeVideo != null) {
        val v = activeVideo!!
        val isBusy = activeRenders.contains("phub:${v.id}")
        Column(
            modifier = Modifier
                .fillMaxSize()
                .background(Color.Black)
                .statusBarsPadding(),
        ) {
            // Top bar
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(Color(0xFF0E0E0E))
                    .padding(horizontal = 8.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                IconButton(onClick = { handleBack() }) {
                    Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "返回", tint = Color.White)
                }
                PronHubWordmark()
            }

            // 16:9 Full-Bleed Authentic Player
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .aspectRatio(16f / 9f)
                    .background(Color(0xFF090909)),
            ) {
                if (v.thumbnailUrl.isNotBlank()) {
                    val full = api.resolveMediaUrl(v.thumbnailUrl)
                    AsyncImage(
                        model = full,
                        contentDescription = v.title,
                        contentScale = ContentScale.Crop,
                        modifier = Modifier
                            .fillMaxSize()
                            .clickable { isPlaying = !isPlaying },
                    )
                    // Play/Pause center badge when paused
                    if (!isPlaying) {
                        Box(
                            modifier = Modifier
                                .align(Alignment.Center)
                                .size(58.dp)
                                .clip(CircleShape)
                                .background(Color.Black.copy(alpha = 0.65f))
                                .clickable { isPlaying = true },
                            contentAlignment = Alignment.Center,
                        ) {
                            Icon(Icons.Default.PlayArrow, contentDescription = "播放", tint = AppColors.PhOrange, modifier = Modifier.size(36.dp))
                        }
                    }
                    // Authentic Orange Video Scrubber Bar
                    Column(
                        modifier = Modifier
                            .align(Alignment.BottomCenter)
                            .fillMaxWidth()
                            .background(Color.Black.copy(alpha = 0.62f))
                            .padding(horizontal = 12.dp, vertical = 6.dp),
                    ) {
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(3.dp)
                                .clip(RoundedCornerShape(99.dp))
                                .background(Color(0xFF424242)),
                        ) {
                            Box(
                                modifier = Modifier
                                    .fillMaxWidth(if (isPlaying) 0.42f else 0.25f)
                                    .fillMaxHeight()
                                    .background(AppColors.PhOrange),
                            )
                        }
                        Spacer(Modifier.height(5.dp))
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                Icon(
                                    if (isPlaying) Icons.Default.Pause else Icons.Default.PlayArrow,
                                    contentDescription = null,
                                    tint = Color.White,
                                    modifier = Modifier.size(18.dp).clickable { isPlaying = !isPlaying },
                                )
                                Text("06:14 / ${v.duration}", color = Color.White, fontSize = 11.5.sp)
                            }
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                Text("4K", color = AppColors.PhOrange, fontSize = 11.sp, fontWeight = FontWeight.Black)
                                Icon(
                                    Icons.Default.Fullscreen,
                                    contentDescription = "全屏",
                                    tint = Color.White,
                                    modifier = Modifier.size(20.dp).clickable { onOpenImage(full, v.title) },
                                )
                            }
                        }
                    }
                } else {
                    BlurredPhotoSlot(
                        previewImageUrl = api.resolveMediaUrl(v.creatorAvatar),
                        aspectRatio = 16f / 9f,
                        isBusy = isBusy,
                        label = "播放",
                        accentColor = AppColors.PhOrange,
                        cornerRadius = 0.dp,
                        onClick = {
                            val chId = selectedChannelCharId ?: v.characterId
                            api.renderMediaInBackground("phub:${v.id}", "PornHub", "PHUB") {
                                api.renderPhubThumbnail(v.id)
                                if (chId.isNotBlank()) runCatching { api.getPhubVideos("全部", chId) }
                                runCatching { api.getPhubVideos("全部") }
                                if (selectedCategory != "全部") runCatching { api.getPhubVideos(selectedCategory) }
                            }
                        },
                    )
                }
            }

            LazyColumn(
                state = org.tokyophone.ui.components.rememberPersistedLazyListState(
                    api = api,
                    scrollKey = "phub:watch:${v.id}",
                    itemCount = 3 + v.comments.size,
                ),
                modifier = Modifier.weight(1f).fillMaxWidth(),
                contentPadding = PaddingValues(14.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                item {
                    Text(v.title, color = Color.White, fontWeight = FontWeight.Bold, fontSize = 16.5.sp, lineHeight = 22.sp)
                    Spacer(Modifier.height(6.dp))
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        val watchTimeText = formatWorldFeedTimestamp(v.worldTimeMs, api.currentEstimatedWorldMs(), v.createdAt)
                        Text(
                            listOf("${formatCount(v.views)} 次观看", v.category, watchTimeText).filter { it.isNotBlank() }.joinToString(" · "),
                            color = AppColors.PhSub,
                            fontSize = 12.5.sp,
                        )
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                            Surface(
                                color = Color(0xFF1F1F1F),
                                shape = RoundedCornerShape(7.dp),
                                border = BorderStroke(0.8.dp, AppColors.PhOrange.copy(alpha = 0.55f)),
                                modifier = Modifier.clickable { shareTargetVideo = v },
                            ) {
                                Row(
                                    modifier = Modifier.padding(horizontal = 9.dp, vertical = 4.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                                ) {
                                    Icon(Icons.Outlined.Share, contentDescription = "转发到 LINE", tint = AppColors.PhOrange, modifier = Modifier.size(14.dp))
                                    Text("转发 LINE", color = AppColors.PhOrange, fontSize = 11.5.sp, fontWeight = FontWeight.Bold)
                                }
                            }
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                                Icon(Icons.Default.ThumbUp, contentDescription = null, tint = AppColors.PhOrange, modifier = Modifier.size(15.dp))
                                Text("${v.ratingPct}%", color = Color.White, fontSize = 13.sp, fontWeight = FontWeight.Bold)
                            }
                        }
                    }
                    Spacer(Modifier.height(8.dp))
                    // Rating bar
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(3.dp)
                            .clip(RoundedCornerShape(99.dp))
                            .background(Color(0xFF333333)),
                    ) {
                        Box(
                            modifier = Modifier
                                .fillMaxWidth(v.ratingPct / 100f)
                                .fillMaxHeight()
                                .background(AppColors.PhOrange),
                        )
                    }
                }

                // Full Video Description + Clickable Tags
                item {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(10.dp))
                            .background(Color(0xFF121212))
                            .padding(12.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Text("视频简介", color = Color(0xFFB3B3B3), fontSize = 11.5.sp, fontWeight = FontWeight.SemiBold)
                        Text(
                            v.description.ifBlank { "东京实景 4K 高清完整收录。" },
                            color = Color(0xFFE5E5E5),
                            fontSize = 13.sp,
                            lineHeight = 19.sp,
                        )
                        if (v.tags.isNotEmpty()) {
                            FlowRow(
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                                verticalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                v.tags.forEach { tag ->
                                    Surface(
                                        color = Color(0xFF1F1F1F),
                                        shape = RoundedCornerShape(6.dp),
                                        modifier = Modifier.clickable {
                                            activeVideo = null
                                            selectedChannelCharId = null
                                            searchExpanded = true
                                            searchQuery = tag
                                        },
                                    ) {
                                        Text(
                                            "#$tag",
                                            color = AppColors.PhOrange,
                                            fontSize = 11.5.sp,
                                            fontWeight = FontWeight.Medium,
                                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                                        )
                                    }
                                }
                            }
                        }
                    }
                }

                // Rich Creator Dossier Card (so user actually gets to know her before DMing!)
                item {
                    val isCreatorExpanding = expandingIds.contains(v.characterId) || v.creatorIsExpanding
                    Surface(
                        color = Color(0xFF141414),
                        shape = RoundedCornerShape(12.dp),
                        border = BorderStroke(0.7.dp, Color(0xFF262626)),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Column(
                            modifier = Modifier.padding(13.dp),
                            verticalArrangement = Arrangement.spacedBy(9.dp),
                        ) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable {
                                        activeVideo = null
                                        selectedChannelCharId = v.characterId
                                    },
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                CharacterAvatar(v.creatorName, v.creatorAvatar, api, size = 48.dp)
                                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                                        Text(v.channelName, color = Color.White, fontWeight = FontWeight.Bold, fontSize = 14.5.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                                        Icon(Icons.Default.Verified, contentDescription = null, tint = AppColors.PhOrange, modifier = Modifier.size(15.dp))
                                    }
                                    val metaParts = buildList {
                                        if (v.creatorName.isNotBlank() && v.creatorName != v.channelName) add(v.creatorName)
                                        if (v.creatorAge > 0) add("${v.creatorAge}岁")
                                        if (v.creatorNationality.isNotBlank()) add(v.creatorNationality)
                                        if (v.creatorWard.isNotBlank()) add(v.creatorWard)
                                    }
                                    if (metaParts.isNotEmpty()) {
                                        Text(metaParts.joinToString(" · "), color = Color(0xFFD4D4D4), fontSize = 12.sp)
                                    }
                                    val bodyOcc = listOf(v.creatorBwh, v.creatorOccupation).filter { it.isNotBlank() }.joinToString(" · ")
                                    if (bodyOcc.isNotBlank()) {
                                        Text(bodyOcc, color = AppColors.PhOrange, fontSize = 11.5.sp, fontWeight = FontWeight.Medium)
                                    }
                                }
                            }
                            if (v.creatorPersona.isNotBlank()) {
                                Text(v.creatorPersona, color = Color(0xFFDCDCDC), fontSize = 12.5.sp, lineHeight = 18.sp)
                            }
                            if (v.creatorSecret.isNotBlank()) {
                                Text("补充印象：${v.creatorSecret}", color = Color(0xFF9E9E9E), fontSize = 12.sp, lineHeight = 17.sp)
                            }
                            if (v.hasAmateurGuest) {
                                Surface(
                                    color = Color(0xFF1F1F1F),
                                    shape = RoundedCornerShape(8.dp),
                                    border = BorderStroke(0.6.dp, Color(0xFF3A3A3A)),
                                ) {
                                    Text(
                                        "本片另有素人女伴客串出镜（无独立频道）",
                                        color = Color(0xFFA3A3A3),
                                        fontSize = 11.5.sp,
                                        modifier = Modifier.padding(horizontal = 9.dp, vertical = 5.dp),
                                    )
                                }
                            }
                            if (isCreatorExpanding) {
                                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                    CircularProgressIndicator(modifier = Modifier.size(12.dp), strokeWidth = 1.6.dp, color = AppColors.PhOrange)
                                    Text("资料更新中", color = AppColors.PhOrange, fontSize = 11.5.sp)
                                }
                            }
                            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                OutlinedButton(
                                    onClick = {
                                        activeVideo = null
                                        selectedChannelCharId = v.characterId
                                    },
                                    border = BorderStroke(1.dp, Color(0xFF3A3A3A)),
                                    shape = RoundedCornerShape(7.dp),
                                    contentPadding = PaddingValues(horizontal = 10.dp, vertical = 6.dp),
                                    modifier = Modifier.weight(1f),
                                ) {
                                    Text("进她频道", color = Color.White, fontWeight = FontWeight.SemiBold, fontSize = 12.sp)
                                }
                                OutlinedButton(
                                    onClick = { onOpenCreatorProfile(v.characterId) },
                                    border = BorderStroke(1.dp, Color(0xFF3A3A3A)),
                                    shape = RoundedCornerShape(7.dp),
                                    contentPadding = PaddingValues(horizontal = 10.dp, vertical = 6.dp),
                                    modifier = Modifier.weight(1f),
                                ) {
                                    Text("查看档案", color = Color.White, fontWeight = FontWeight.SemiBold, fontSize = 12.sp)
                                }
                                Button(
                                    onClick = {
                                        dmTargetCharId = v.characterId
                                        dmOpen = true
                                    },
                                    colors = ButtonDefaults.buttonColors(containerColor = AppColors.PhOrange, contentColor = Color.Black),
                                    shape = RoundedCornerShape(7.dp),
                                    contentPadding = PaddingValues(horizontal = 10.dp, vertical = 6.dp),
                                    modifier = Modifier.weight(1.1f),
                                ) {
                                    Text("私信频道", fontWeight = FontWeight.Bold, fontSize = 12.sp)
                                }
                            }
                        }
                    }
                }

                // Full Interactive Creator Cards for every co-starring female creator in multi-girl collabs!
                if (v.coCreators.isNotEmpty()) {
                    items(v.coCreators, key = { "watch_co_${it.id}" }) { co ->
                        Surface(
                            color = Color(0xFF141414),
                            shape = RoundedCornerShape(12.dp),
                            border = BorderStroke(0.8.dp, AppColors.PhOrange.copy(alpha = 0.45f)),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Column(
                                modifier = Modifier.padding(13.dp),
                                verticalArrangement = Arrangement.spacedBy(9.dp),
                            ) {
                                Surface(
                                    color = AppColors.PhOrange.copy(alpha = 0.16f),
                                    shape = RoundedCornerShape(5.dp),
                                ) {
                                    Text(
                                        "同片联动创作者频道",
                                        color = AppColors.PhOrange,
                                        fontSize = 10.5.sp,
                                        fontWeight = FontWeight.Bold,
                                        modifier = Modifier.padding(horizontal = 7.dp, vertical = 2.dp),
                                    )
                                }
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clickable {
                                            activeVideo = null
                                            showChannelsTab = false
                                            selectedChannelCharId = co.id
                                        },
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                                ) {
                                    CharacterAvatar(co.name, co.avatarUrl, api, size = 48.dp, borderColor = AppColors.PhOrange)
                                    Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                                            Text(
                                                co.channelName.ifBlank { co.name },
                                                color = Color.White,
                                                fontWeight = FontWeight.Bold,
                                                fontSize = 14.5.sp,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
                                                modifier = Modifier.weight(1f, fill = false),
                                            )
                                            Icon(Icons.Default.Verified, contentDescription = null, tint = AppColors.PhOrange, modifier = Modifier.size(15.dp))
                                        }
                                        val coMeta = listOfNotNull(
                                            co.name.takeIf { it.isNotBlank() && it != co.channelName },
                                            co.age.takeIf { it > 0 }?.let { "${it}岁" },
                                            co.nationality.takeIf { it.isNotBlank() },
                                            co.tokyoWard.takeIf { it.isNotBlank() },
                                        ).joinToString(" · ")
                                        if (coMeta.isNotBlank()) Text(coMeta, color = Color(0xFFD4D4D4), fontSize = 12.sp)
                                        val coBodyOcc = listOf(co.bwh, co.occupation).filter { it.isNotBlank() }.joinToString(" · ")
                                        if (coBodyOcc.isNotBlank()) Text(coBodyOcc, color = AppColors.PhOrange, fontSize = 11.5.sp, fontWeight = FontWeight.Medium)
                                    }
                                }
                                if (co.persona.isNotBlank()) {
                                    Text(co.persona, color = Color(0xFFDCDCDC), fontSize = 12.5.sp, lineHeight = 18.sp)
                                }
                                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    OutlinedButton(
                                        onClick = {
                                            activeVideo = null
                                            showChannelsTab = false
                                            selectedChannelCharId = co.id
                                        },
                                        border = BorderStroke(1.dp, Color(0xFF3A3A3A)),
                                        shape = RoundedCornerShape(7.dp),
                                        contentPadding = PaddingValues(horizontal = 10.dp, vertical = 6.dp),
                                        modifier = Modifier.weight(1f),
                                    ) {
                                        Text("进她频道", color = Color.White, fontWeight = FontWeight.SemiBold, fontSize = 12.sp)
                                    }
                                    OutlinedButton(
                                        onClick = { onOpenCreatorProfile(co.id) },
                                        border = BorderStroke(1.dp, Color(0xFF3A3A3A)),
                                        shape = RoundedCornerShape(7.dp),
                                        contentPadding = PaddingValues(horizontal = 10.dp, vertical = 6.dp),
                                        modifier = Modifier.weight(1f),
                                    ) {
                                        Text("查看档案", color = Color.White, fontWeight = FontWeight.SemiBold, fontSize = 12.sp)
                                    }
                                    Button(
                                        onClick = {
                                            dmTargetCharId = co.id
                                            dmOpen = true
                                        },
                                        colors = ButtonDefaults.buttonColors(containerColor = AppColors.PhOrange, contentColor = Color.Black),
                                        shape = RoundedCornerShape(7.dp),
                                        contentPadding = PaddingValues(horizontal = 10.dp, vertical = 6.dp),
                                        modifier = Modifier.weight(1.1f),
                                    ) {
                                        Text("私信频道", fontWeight = FontWeight.Bold, fontSize = 12.sp)
                                    }
                                }
                            }
                        }
                    }
                }

                // Comments Header
                item {
                    HorizontalDivider(color = Color(0xFF1F1F1F))
                    Spacer(Modifier.height(10.dp))
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text("热门评论 (${v.comments.size})", color = Color.White, fontWeight = FontWeight.Bold, fontSize = 15.sp)
                        Text(
                            if (loadingComments) "加载中…" else "加载更多评论",
                            color = AppColors.PhOrange,
                            fontSize = 12.5.sp,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier.clickable(enabled = !loadingComments) {
                                loadingComments = true
                                scope.launch {
                                    runCatching {
                                        api.refreshPhubComments(v.id)
                                        reload()
                                    }
                                    loadingComments = false
                                }
                            },
                        )
                    }
                }

                items(v.comments, key = { it.id }) { cm ->
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(8.dp))
                            .background(Color(0xFF141414))
                            .padding(12.dp),
                        verticalArrangement = Arrangement.spacedBy(5.dp),
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                        ) {
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                Text(cm.authorName, color = AppColors.PhOrange, fontWeight = FontWeight.SemiBold, fontSize = 12.5.sp)
                                val cmtTime = formatWorldSocialRelative(cm.worldTimeMs, api.currentEstimatedWorldMs(), cm.createdAt)
                                if (cmtTime.isNotBlank()) {
                                    Text(cmtTime, color = AppColors.PhSub, fontSize = 11.sp)
                                }
                            }
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                                    Icon(Icons.Filled.ThumbUp, contentDescription = "赞", tint = AppColors.PhSub, modifier = Modifier.size(12.dp))
                                    Text("${cm.likes}", color = AppColors.PhSub, fontSize = 11.5.sp)
                                }
                        }
                        Text(cm.content, color = Color(0xFFE5E5E5), fontSize = 13.5.sp, lineHeight = 19.sp)
                    }
                }
            }
            PhoneHomeGesturePill(lightTheme = false, onGoHome = onBackHome)
        }
        shareTargetVideo?.let { sv ->
            ShareToLineBottomSheet(
                payload = toSharePayload(sv),
                api = api,
                onDismiss = { shareTargetVideo = null },
                onSharedStay = { targetName ->
                    shareTargetVideo = null
                    onToast("已转发", "已把视频卡片发给 $targetName")
                },
                onSharedOpenChat = { targetId ->
                    shareTargetVideo = null
                    onOpenLineChat(targetId)
                },
                onSharedOpenPlatformDm = { targetId, _ ->
                    shareTargetVideo = null
                    dmTargetCharId = targetId
                    dmOpen = true
                },
            )
        }
        return
    }

    // ═══ 1:1 AUTHENTIC PRONHUB FEED ═══
    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(Color.Black)
            .statusBarsPadding(),
    ) {
        // Header: menu, wordmark and search, with the section tabs underneath.
        Row(
            modifier = Modifier.fillMaxWidth().background(Color.Black).height(52.dp).padding(horizontal = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (selectedChannelCharId != null || showChannelsTab) {
                IconButton(onClick = { handleBack() }) {
                    Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "返回", tint = Color.White)
                }
                Text(
                    if (selectedChannelCharId == null) "全部频道" else videos.firstOrNull()?.channelName ?: "创作者频道",
                    color = Color.White,
                    fontWeight = FontWeight.Bold,
                    fontSize = 16.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
            } else {
                IconButton(onClick = onBack) {
                    Icon(Icons.Default.Menu, contentDescription = "返回", tint = Color.White)
                }
                PronHubWordmark()
                Spacer(Modifier.weight(1f))
            }
            PlatformDmIconBadge(
                unreadCount = phubUnreadCount,
                tint = Color.White,
                badgeColor = AppColors.PhOrange,
                onClick = {
                    dmTargetCharId = null
                    dmOpen = true
                },
            )
            IconButton(onClick = { pullRefreshVideos() }) {
                Icon(Icons.Default.Refresh, contentDescription = "刷新", tint = Color.White)
            }
            IconButton(
                onClick = {
                    if (searchExpanded) {
                        searchExpanded = false
                        searchQuery = ""
                    } else {
                        searchExpanded = true
                    }
                },
            ) {
                Icon(
                    if (searchExpanded) Icons.Default.Close else Icons.Default.Search,
                    contentDescription = "搜索",
                    tint = if (searchExpanded || searchQuery.isNotBlank()) AppColors.PhOrange else Color.White,
                )
            }
        }
        if (searchExpanded) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(Color(0xFF0E0E0E))
                    .padding(horizontal = 12.dp, vertical = 6.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(10.dp))
                        .background(Color(0xFF1C1C1C))
                        .padding(horizontal = 12.dp, vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Icon(Icons.Default.Search, contentDescription = null, tint = AppColors.PhSub, modifier = Modifier.size(18.dp))
                    BasicTextField(
                        value = searchQuery,
                        onValueChange = { searchQuery = it },
                        singleLine = true,
                        cursorBrush = SolidColor(AppColors.PhOrange),
                        textStyle = LocalTextStyle.current.copy(color = Color.White, fontSize = 14.sp),
                        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                        keyboardActions = KeyboardActions(
                            onSearch = {
                                if (searchQuery.isNotBlank() && selectedChannelCharId.isNullOrBlank()) {
                                    pullRefreshVideos(searchQuery)
                                }
                            },
                        ),
                        decorationBox = { inner ->
                            if (searchQuery.isEmpty()) {
                                Text(
                                    if (selectedChannelCharId != null) "搜索该频道" else "搜索视频和频道",
                                    color = Color(0xFF7A7A7A),
                                    fontSize = 13.sp,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                            inner()
                        },
                        modifier = Modifier.weight(1f),
                    )
                    if (searchQuery.isNotBlank()) {
                        Icon(
                            Icons.Default.Cancel,
                            contentDescription = "清空",
                            tint = Color(0xFF7A7A7A),
                            modifier = Modifier.size(17.dp).clickable { searchQuery = "" },
                        )
                        if (selectedChannelCharId != null) {
                            Surface(
                                color = Color(0xFF2B2B2B),
                                shape = RoundedCornerShape(7.dp),
                                modifier = Modifier.clickable {
                                    selectedChannelCharId = null
                                    showChannelsTab = false
                                },
                            ) {
                                Text(
                                    "搜全站",
                                    color = AppColors.PhOrange,
                                    fontSize = 11.5.sp,
                                    fontWeight = FontWeight.Bold,
                                    modifier = Modifier.padding(horizontal = 9.dp, vertical = 4.dp),
                                )
                            }
                        } else {
                            Surface(
                                color = AppColors.PhOrange,
                                shape = RoundedCornerShape(7.dp),
                                modifier = Modifier.clickable(enabled = !isPullRefreshing) {
                                    pullRefreshVideos(searchQuery)
                                },
                            ) {
                                Text(
                                    if (isPullRefreshing) "搜索中" else "搜新片",
                                    color = Color.Black,
                                    fontSize = 11.5.sp,
                                    fontWeight = FontWeight.Black,
                                    modifier = Modifier.padding(horizontal = 9.dp, vertical = 4.dp),
                                )
                            }
                        }
                    }
                }
                LazyRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    items(listOf("3P", "双飞", "黑丝", "POV", "酒店", "白丝", "Cosplay", "巨乳", "金发", "御姐")) { kw ->
                        val active = searchQuery == kw
                        Surface(
                            color = if (active) AppColors.PhOrange else Color(0xFF1F1F1F),
                            shape = RoundedCornerShape(99.dp),
                            modifier = Modifier.clickable {
                                if (active) {
                                    searchQuery = ""
                                } else {
                                    searchQuery = kw
                                    if (selectedChannelCharId.isNullOrBlank()) pullRefreshVideos(kw)
                                }
                            },
                        ) {
                            Text(
                                if (active) "$kw ×" else kw,
                                color = if (active) Color.Black else Color(0xFFD4D4D4),
                                fontSize = 11.5.sp,
                                fontWeight = if (active) FontWeight.Bold else FontWeight.Normal,
                                modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
                            )
                        }
                    }
                }
            }
        }

        val phMeta = selectedChannelCharId?.let { api.cachedPhubProfileMeta[it] }
        val phProfileTotal = maxOf(videos.size, phMeta?.first ?: videos.size)
        val phHasMoreOlder = selectedChannelCharId != null && searchQuery.isBlank() && (phMeta?.second ?: false)

        if (showChannelsTab && selectedChannelCharId == null) {
            LazyColumn(
                state = org.tokyophone.ui.components.rememberPersistedLazyListState(
                    api = api,
                    scrollKey = "phub:channels_dir",
                    itemCount = creators.size,
                ),
                modifier = Modifier.weight(1f).fillMaxWidth(),
                contentPadding = PaddingValues(14.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                item(key = "phub_dir_hdr") {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text("全部创作者频道 (${creators.size})", color = Color.White, fontWeight = FontWeight.Bold, fontSize = 16.sp)
                                            }
                }
                if (creators.isEmpty()) {
                    item {
                        Box(Modifier.fillMaxWidth().padding(vertical = 48.dp), contentAlignment = Alignment.Center) {
                            Text("暂无已开通 PornHub 频道的创作者", color = AppColors.PhSub, fontSize = 13.5.sp)
                        }
                    }
                }
                items(creators, key = { "dir_${it.id}" }) { cr ->
                    Surface(
                        color = Color(0xFF141414),
                        shape = RoundedCornerShape(12.dp),
                        border = BorderStroke(0.7.dp, Color(0xFF262626)),
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable {
                                showChannelsTab = false
                                selectedChannelCharId = cr.id
                            },
                    ) {
                        Row(
                            modifier = Modifier.padding(12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            CharacterAvatar(cr.name, cr.avatarUrl, api, size = 56.dp, borderColor = AppColors.PhOrange)
                            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                                    Text(
                                        cr.channelName.ifBlank { cr.name },
                                        color = Color.White,
                                        fontWeight = FontWeight.Bold,
                                        fontSize = 15.sp,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f, fill = false),
                                    )
                                    Icon(Icons.Default.Verified, contentDescription = null, tint = AppColors.PhOrange, modifier = Modifier.size(15.dp))
                                }
                                Text(
                                    listOfNotNull(
                                        cr.name.takeIf { it != cr.channelName },
                                        cr.age.takeIf { it > 0 }?.let { "${it}岁" },
                                        cr.tokyoWard.takeIf { it.isNotBlank() },
                                        cr.cupSize.takeIf { it.isNotBlank() }?.let { "${it}杯" },
                                    ).joinToString(" · "),
                                    color = Color(0xFFD4D4D4),
                                    fontSize = 12.sp,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                Text(
                                    "${cr.videoCount} 支已加载视频 · ${formatCount(cr.subscribers)} 订阅",
                                    color = AppColors.PhOrange,
                                    fontSize = 11.5.sp,
                                    fontWeight = FontWeight.Medium,
                                )
                                if (cr.persona.isNotBlank()) {
                                    Text(cr.persona, color = Color(0xFF9E9E9E), fontSize = 11.5.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
                                }
                            }
                            Icon(Icons.Default.ChevronRight, contentDescription = "进入频道", tint = AppColors.PhSub)
                        }
                    }
                }
            }
        } else {
        // Deliberate Pull-To-Refresh (top) + Pull-Up Older Archive (bottom in creator channel!)
        DeliberatePullRefreshBox(
            isRefreshing = pullSpinner,
            onRefresh = { pullRefreshVideos() },
            enabled = !isPullRefreshing,
            accentColor = AppColors.PhOrange,
            lightTheme = false,
            onLoadOlder = if (selectedChannelCharId != null && searchQuery.isBlank()) {
                { api.loadOlderPhubForCreatorInBackground(selectedChannelCharId!!) }
            } else null,
            canLoadOlder = phHasMoreOlder,
            isLoadingOlder = isLoadingOlder,
            reachedOlderEnd = selectedChannelCharId != null && searchQuery.isBlank() && !phHasMoreOlder && phMeta != null,
            modifier = Modifier.weight(1f).fillMaxWidth(),
        ) {
            if (loading && videos.isEmpty()) {
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    CircularProgressIndicator(color = AppColors.PhOrange)
                }
            } else {
                LazyColumn(
                    state = feedListState,
                    modifier = Modifier.fillMaxSize(),
                    verticalArrangement = Arrangement.spacedBy(16.dp),
                    contentPadding = PaddingValues(bottom = 18.dp),
                ) {
                    if (selectedChannelCharId == null) {
                        item(key = "phub_home_header") {
                            Column {
                                // Multi-Creator Channels Horizontal Switcher Strip (all PornHub girls!)
                                if (creators.isNotEmpty() && !showChannelsTab) {
                                    LazyRow(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .background(Color(0xFF0B0B0B)),
                                        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 9.dp),
                                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                                    ) {
                                        item(key = "phub_strip_all") {
                                            val sel = false
                                            Column(
                                                horizontalAlignment = Alignment.CenterHorizontally,
                                                modifier = Modifier
                                                    .width(58.dp)
                                                    .clickable { showChannelsTab = true },
                                            ) {
                                                Box(
                                                    modifier = Modifier
                                                        .size(50.dp)
                                                        .clip(CircleShape)
                                                        .background(if (sel) AppColors.PhOrange else Color(0xFF1E1E1E))
                                                        .border(2.dp, if (sel) AppColors.PhOrange else Color(0xFF333333), CircleShape),
                                                    contentAlignment = Alignment.Center,
                                                ) {
                                                    Icon(
                                                        Icons.Default.GridView,
                                                        contentDescription = "全部频道",
                                                        tint = if (sel) Color.Black else Color(0xFFD4D4D4),
                                                        modifier = Modifier.size(21.dp),
                                                    )
                                                }
                                                Spacer(Modifier.height(4.dp))
                                                Text(
                                                    "全部频道",
                                                    color = if (sel) AppColors.PhOrange else Color(0xFFCCCCCC),
                                                    fontSize = 10.5.sp,
                                                    fontWeight = if (sel) FontWeight.Bold else FontWeight.Normal,
                                                    maxLines = 1,
                                                )
                                            }
                                        }
                                        items(creators, key = { "phub_ch_${it.id}" }) { cr ->
                                            val sel = selectedChannelCharId == cr.id
                                            Column(
                                                horizontalAlignment = Alignment.CenterHorizontally,
                                                modifier = Modifier
                                                    .width(64.dp)
                                                    .clickable {
                                                        selectedChannelCharId = if (sel) null else cr.id
                                                        showChannelsTab = false
                                                    },
                                            ) {
                                                Box(
                                                    modifier = Modifier
                                                        .size(50.dp)
                                                        .clip(CircleShape)
                                                        .border(
                                                            2.dp,
                                                            if (sel) AppColors.PhOrange else Color(0xFF3A3A3A),
                                                            CircleShape,
                                                        )
                                                        .padding(2.5.dp),
                                                ) {
                                                    CharacterAvatar(cr.name, cr.avatarUrl, api, size = 45.dp)
                                                }
                                                Spacer(Modifier.height(4.dp))
                                                Text(
                                                    cr.name,
                                                    color = if (sel) AppColors.PhOrange else Color.White,
                                                    fontSize = 11.sp,
                                                    fontWeight = if (sel) FontWeight.Bold else FontWeight.Medium,
                                                    maxLines = 1,
                                                    overflow = TextOverflow.Ellipsis,
                                                )
                                            }
                                        }
                                    }
                                    HorizontalDivider(color = Color(0xFF1C1C1C), thickness = 0.7.dp)
                                }

                                // Category Chips Strip (shown on home feed)
                                if (!showChannelsTab && selectedChannelCharId == null) {
                                    LazyRow(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .background(Color(0xFF0E0E0E)),
                                        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 8.dp),
                                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                                    ) {
                                        items(categories) { cat ->
                                            val sel = selectedCategory == cat
                                            Surface(
                                                color = if (sel) AppColors.PhOrange else Color(0xFF1F1F1F),
                                                shape = RoundedCornerShape(6.dp),
                                                modifier = Modifier.clickable { selectedCategory = cat },
                                            ) {
                                                Text(
                                                    cat,
                                                    color = if (sel) Color.Black else Color(0xFFD4D4D4),
                                                    fontSize = 12.sp,
                                                    fontWeight = if (sel) FontWeight.Bold else FontWeight.Medium,
                                                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                                                )
                                            }
                                        }
                                    }
                                    HorizontalDivider(color = Color(0xFF1E1E1E), thickness = 0.7.dp)
                                }
                            }
                        }
                    }
                    if (selectedChannelCharId != null) {
                        val sample = videos.firstOrNull()
                        val cachedChar = api.cachedCharacters.find { it.id == selectedChannelCharId }
                        item(key = "phub_channel_banner_${selectedChannelCharId}") {
                            Surface(
                                color = Color(0xFF141414),
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                Column(
                                    modifier = Modifier.padding(14.dp),
                                    verticalArrangement = Arrangement.spacedBy(9.dp),
                                ) {
                                    Row(
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                                    ) {
                                        CharacterAvatar(
                                            cachedChar?.name ?: sample?.creatorName ?: "创作者",
                                            cachedChar?.avatarUrl ?: sample?.creatorAvatar ?: "",
                                            api,
                                            size = 58.dp,
                                        )
                                        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                                                Text(
                                                    cachedChar?.phubChannel?.ifBlank { cachedChar.name } ?: sample?.channelName ?: "创作者频道",
                                                    color = Color.White,
                                                    fontWeight = FontWeight.Bold,
                                                    fontSize = 16.sp,
                                                    maxLines = 1,
                                                    overflow = TextOverflow.Ellipsis,
                                                )
                                                Icon(Icons.Default.Verified, contentDescription = null, tint = AppColors.PhOrange, modifier = Modifier.size(16.dp))
                                            }
                                            val infoLine = listOfNotNull(
                                                cachedChar?.name ?: sample?.creatorName?.ifBlank { null },
                                                (cachedChar?.age ?: sample?.creatorAge ?: 0).takeIf { it > 0 }?.let { "${it}岁" },
                                                (cachedChar?.nationality ?: sample?.creatorNationality).orEmpty().ifBlank { null },
                                                (cachedChar?.tokyoWard ?: sample?.creatorWard).orEmpty().ifBlank { null },
                                            ).joinToString(" · ")
                                            if (infoLine.isNotBlank()) Text(infoLine, color = Color(0xFFD4D4D4), fontSize = 12.sp)
                                            val bwh = cachedChar?.bodySummary ?: sample?.creatorBwh.orEmpty()
                                            if (bwh.isNotBlank()) Text(bwh, color = AppColors.PhOrange, fontSize = 11.5.sp, fontWeight = FontWeight.Medium)
                                        }
                                    }
                                    val persona = cachedChar?.publicPersona?.ifBlank { sample?.creatorPersona.orEmpty() } ?: sample?.creatorPersona.orEmpty()
                                    if (persona.isNotBlank()) {
                                        Text(persona, color = Color(0xFFD4D4D4), fontSize = 12.5.sp, lineHeight = 18.sp)
                                    }
                                    if (expandingIds.contains(selectedChannelCharId) || cachedChar?.isExpanding == true || sample?.creatorIsExpanding == true) {
                                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                            CircularProgressIndicator(modifier = Modifier.size(12.dp), strokeWidth = 1.6.dp, color = AppColors.PhOrange)
                                            Text("资料更新中", color = AppColors.PhOrange, fontSize = 11.5.sp)
                                        }
                                    }
                                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                                        Button(
                                            onClick = { pullRefreshVideos() },
                                            enabled = !isPullRefreshing,
                                            colors = ButtonDefaults.buttonColors(containerColor = AppColors.PhOrange, contentColor = Color.Black),
                                            shape = RoundedCornerShape(7.dp),
                                            contentPadding = PaddingValues(horizontal = 10.dp, vertical = 6.dp),
                                            modifier = Modifier.weight(1.1f),
                                        ) {
                                            Text(if (isPullRefreshing) "加载中" else "刷新视频", fontWeight = FontWeight.Bold, fontSize = 12.sp)
                                        }
                                        OutlinedButton(
                                            onClick = { onOpenCreatorProfile(selectedChannelCharId!!) },
                                            border = BorderStroke(1.dp, Color(0xFF3A3A3A)),
                                            shape = RoundedCornerShape(7.dp),
                                            contentPadding = PaddingValues(horizontal = 10.dp, vertical = 6.dp),
                                            modifier = Modifier.weight(0.9f),
                                        ) {
                                            Text("看档案", color = Color.White, fontWeight = FontWeight.SemiBold, fontSize = 12.sp)
                                        }
                                        OutlinedButton(
                                            onClick = {
                                                dmTargetCharId = selectedChannelCharId
                                                dmOpen = true
                                            },
                                            border = BorderStroke(1.dp, AppColors.PhOrange),
                                            shape = RoundedCornerShape(7.dp),
                                            contentPadding = PaddingValues(horizontal = 10.dp, vertical = 6.dp),
                                            modifier = Modifier.weight(0.9f),
                                        ) {
                                            Text("私信", color = AppColors.PhOrange, fontWeight = FontWeight.Bold, fontSize = 12.sp)
                                        }
                                    }
                                    Text("$phProfileTotal 个视频", color = AppColors.PhSub, fontSize = 12.sp)
                                }
                            }
                            HorizontalDivider(color = Color(0xFF222222))
                        }
                    }
                    if (phubRefreshCount > 0 && !pullSpinner) {
                        items(phubRefreshCount, key = { idx -> "phub_refresh_skeleton_$idx" }) { idx ->
                            PhubRefreshSkeletonCard(
                                index = idx,
                                total = phubRefreshCount,
                                searchQuery = searchQuery,
                            )
                        }
                    }
                    if (displayedVideos.isEmpty() && phubRefreshCount == 0 && searchQuery.isNotBlank()) {
                        item(key = "phub_search_empty") {
                            Column(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 24.dp, vertical = 42.dp),
                                horizontalAlignment = Alignment.CenterHorizontally,
                                verticalArrangement = Arrangement.spacedBy(12.dp),
                            ) {
                                if (selectedChannelCharId != null) {
                                    Text("该频道没有相关视频", color = AppColors.PhSub, fontSize = 13.5.sp)
                                    OutlinedButton(
                                        onClick = {
                                            selectedChannelCharId = null
                                            showChannelsTab = false
                                        },
                                        border = BorderStroke(1.dp, AppColors.PhOrange),
                                        shape = RoundedCornerShape(8.dp),
                                    ) {
                                        Text("在全站搜索", color = AppColors.PhOrange, fontWeight = FontWeight.Bold, fontSize = 13.sp)
                                    }
                                } else {
                                    Text("没有找到“$searchQuery”相关的视频", color = AppColors.PhSub, fontSize = 13.5.sp)
                                    Button(
                                        onClick = { pullRefreshVideos(searchQuery) },
                                        colors = ButtonDefaults.buttonColors(containerColor = AppColors.PhOrange, contentColor = Color.Black),
                                        shape = RoundedCornerShape(8.dp),
                                    ) {
                                        Text("刷新结果", fontWeight = FontWeight.Bold, fontSize = 13.sp)
                                    }
                                }
                            }
                        }
                    }
                    items(displayedVideos, key = { it.id }) { v ->
                        val isBusy = activeRenders.contains("phub:${v.id}")
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable {
                                    isPlaying = true
                                    activeVideo = v
                                },
                        ) {
                            // Full-bleed 16:9 Thumbnail
                            Box(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .aspectRatio(16f / 9f)
                                    .background(Color(0xFF111111)),
                            ) {
                                if (v.thumbnailUrl.isNotBlank()) {
                                    AsyncImage(
                                        model = api.resolveMediaUrl(v.thumbnailUrl),
                                        contentDescription = v.title,
                                        contentScale = ContentScale.Crop,
                                        modifier = Modifier.fillMaxSize(),
                                    )
                                } else {
                                    BlurredPhotoSlot(
                                        previewImageUrl = api.resolveMediaUrl(v.creatorAvatar),
                                        aspectRatio = 16f / 9f,
                                        isBusy = isBusy,
                                        label = if (isBusy) "加载中" else "查看预览",
                                        accentColor = AppColors.PhOrange,
                                        cornerRadius = 0.dp,
                                        onClick = {
                                            val chId = selectedChannelCharId ?: v.characterId
                                            api.renderMediaInBackground("phub:${v.id}", "PornHub", "PHUB") {
                                                api.renderPhubThumbnail(v.id)
                                                if (chId.isNotBlank()) runCatching { api.getPhubVideos("全部", chId) }
                                                runCatching { api.getPhubVideos("全部") }
                                                if (selectedCategory != "全部") runCatching { api.getPhubVideos(selectedCategory) }
                                            }
                                        },
                                    )
                                }

                                // Quality and duration badge
                                Row(
                                    modifier = Modifier.align(Alignment.BottomEnd).padding(6.dp)
                                        .clip(RoundedCornerShape(3.dp)).background(Color(0xCC000000))
                                        .padding(horizontal = 5.dp, vertical = 2.dp),
                                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                                ) {
                                    Text("4K", color = AppColors.PhOrange, fontSize = 11.sp, fontWeight = FontWeight.Black)
                                    Text(v.duration, color = Color.White, fontSize = 11.sp, fontWeight = FontWeight.Bold)
                                }
                            }

                            // Title, then views and rating, then the uploader.
                            Row(
                                modifier = Modifier.fillMaxWidth().padding(start = 10.dp, end = 2.dp, top = 8.dp),
                                verticalAlignment = Alignment.Top,
                            ) {
                                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                    Text(
                                        v.title,
                                        color = Color.White,
                                        fontWeight = FontWeight.Bold,
                                        fontSize = 14.sp,
                                        lineHeight = 19.sp,
                                        maxLines = 2,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                                        val cardTime = formatWorldSocialRelative(v.worldTimeMs, api.currentEstimatedWorldMs(), v.createdAt)
                                        Text(
                                            if (cardTime.isNotBlank()) "${formatCount(v.views)} 次观看 · $cardTime" else "${formatCount(v.views)} 次观看",
                                            color = AppColors.PhSub,
                                            fontSize = 12.sp,
                                        )
                                        Spacer(Modifier.width(6.dp))
                                        Icon(Icons.Filled.ThumbUp, contentDescription = "好评率", tint = AppColors.PhSub, modifier = Modifier.size(12.dp))
                                        Text("${v.ratingPct}%", color = AppColors.PhSub, fontSize = 12.sp)
                                    }
                                    Row(
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                                        modifier = Modifier.clickable { selectedChannelCharId = v.characterId },
                                    ) {
                                        CharacterAvatar(v.creatorName, v.creatorAvatar, api, size = 22.dp)
                                        Text(
                                            v.channelName,
                                            color = Color(0xFFD0D0D0),
                                            fontSize = 12.sp,
                                            fontWeight = FontWeight.Bold,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                            modifier = Modifier.weight(1f, fill = false),
                                        )
                                        Icon(Icons.Default.Verified, contentDescription = null, tint = AppColors.PhOrange, modifier = Modifier.size(13.dp))
                                    }
                                    if (v.coCreators.isNotEmpty()) {
                                        LazyRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                            items(v.coCreators, key = { "co_${v.id}_${it.id}" }) { co ->
                                                Text(
                                                    "联合出演 ${co.name}",
                                                    color = Color(0xFFCFCFCF),
                                                    fontSize = 11.sp,
                                                    modifier = Modifier.clip(RoundedCornerShape(3.dp)).background(Color(0xFF1F1F1F))
                                                        .clickable {
                                                            showChannelsTab = false
                                                            selectedChannelCharId = co.id
                                                        }.padding(horizontal = 8.dp, vertical = 3.dp),
                                                )
                                            }
                                        }
                                    }
                                }
                                Box {
                                    var menu by remember(v.id) { mutableStateOf(false) }
                                    IconButton(onClick = { menu = true }, modifier = Modifier.size(36.dp)) {
                                        Icon(Icons.Default.MoreVert, contentDescription = "更多", tint = AppColors.PhSub, modifier = Modifier.size(20.dp))
                                    }
                                    DropdownMenu(expanded = menu, onDismissRequest = { menu = false }, modifier = Modifier.background(Color(0xFF1B1B1B))) {
                                        DropdownMenuItem(
                                            text = { Text("分享到 LINE", color = Color.White) },
                                            onClick = { menu = false; shareTargetVideo = v },
                                        )
                                        DropdownMenuItem(
                                            text = { Text("查看档案", color = Color.White) },
                                            onClick = { menu = false; onOpenCreatorProfile(v.characterId) },
                                        )
                                        DropdownMenuItem(
                                            text = { Text("进入频道", color = Color.White) },
                                            onClick = { menu = false; showChannelsTab = false; selectedChannelCharId = v.characterId },
                                        )
                                    }
                                }
                            }
                        }
                    }
                    if (selectedChannelCharId != null && searchQuery.isBlank()) {
                        if (isLoadingOlder) {
                            items(2, key = { idx -> "phub_older_skeleton_$idx" }) { idx ->
                                PhubRefreshSkeletonCard(
                                    index = idx,
                                    total = 2,
                                    searchQuery = "更早的历史视频",
                                )
                            }
                        } else {
                            if (phHasMoreOlder) {
                                item(key = "phub_older_footer_${selectedChannelCharId}") {
                                    Box(
                                        modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp)
                                            .height(42.dp).clip(RoundedCornerShape(4.dp)).background(Color(0xFF1B1B1B))
                                            .clickable { api.loadOlderPhubForCreatorInBackground(selectedChannelCharId!!) },
                                        contentAlignment = Alignment.Center,
                                    ) {
                                        Text("加载更多视频", color = Color.White, fontSize = 13.sp, fontWeight = FontWeight.Bold)
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        }

        PhoneHomeGesturePill(lightTheme = false, onGoHome = onBackHome)
    }

    shareTargetVideo?.let { sv ->
        ShareToLineBottomSheet(
            payload = toSharePayload(sv),
            api = api,
            onDismiss = { shareTargetVideo = null },
            onSharedStay = { targetName ->
                shareTargetVideo = null
                onToast("已转发", "已把视频卡片发给 $targetName")
            },
            onSharedOpenChat = { targetId ->
                shareTargetVideo = null
                onOpenLineChat(targetId)
            },
            onSharedOpenPlatformDm = { targetId, _ ->
                shareTargetVideo = null
                dmTargetCharId = targetId
                dmOpen = true
            },
        )
    }
}

@Composable
private fun PronHubWordmark() {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(
            "Porn",
            color = Color.White,
            fontWeight = FontWeight.Black,
            fontSize = 21.sp,
            letterSpacing = (-0.5).sp,
        )
        Spacer(Modifier.width(2.dp))
        Box(
            modifier = Modifier
                .clip(RoundedCornerShape(5.dp))
                .background(AppColors.PhOrange)
                .padding(horizontal = 5.dp, vertical = 1.dp),
        ) {
            Text(
                "Hub",
                color = Color.Black,
                fontWeight = FontWeight.Black,
                fontSize = 20.sp,
                letterSpacing = (-0.5).sp,
            )
        }
    }
}

@Composable
private fun PhubRefreshSkeletonCard(
    index: Int,
    total: Int,
    searchQuery: String,
) {
    val shimmerPulse = rememberInfiniteTransition(label = "phub_shimmer_$index")
    val shimmerAlpha by shimmerPulse.animateFloat(
        initialValue = 0.42f,
        targetValue = 0.88f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 850, easing = FastOutSlowInEasing),
            repeatMode = RepeatMode.Reverse,
        ),
        label = "phub_shimmer_alpha_$index",
    )
    Column(modifier = Modifier.fillMaxWidth()) {
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .aspectRatio(16f / 9f)
                .background(Color(0xFF1A1A1A).copy(alpha = shimmerAlpha)),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                "",
                color = Color(0xFF9A9A9A),
                fontSize = 12.sp,
            )
        }
        Row(
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(Modifier.size(38.dp).clip(CircleShape).background(Color(0xFF262626).copy(alpha = shimmerAlpha)))
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Box(Modifier.fillMaxWidth(0.84f).height(13.dp).clip(RoundedCornerShape(4.dp)).background(Color(0xFF2A2A2A).copy(alpha = shimmerAlpha)))
                Box(Modifier.fillMaxWidth(0.52f).height(10.dp).clip(RoundedCornerShape(4.dp)).background(Color(0xFF202020).copy(alpha = shimmerAlpha)))
            }
        }
    }
}
