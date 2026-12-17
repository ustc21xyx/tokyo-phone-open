package org.tokyophone.ui.screens

import org.tokyophone.platform.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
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
import androidx.compose.material.icons.filled.Bolt
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.outlined.Badge
import androidx.compose.material.icons.outlined.ChatBubbleOutline
import androidx.compose.material.icons.outlined.Share
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.graphics.Brush
import androidx.compose.material.icons.outlined.Tune
import androidx.compose.material.icons.outlined.Forum
import androidx.compose.material.icons.outlined.Visibility
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.graphicsLayer
import org.tokyophone.ui.components.AsyncImage
import kotlinx.coroutines.launch
import org.tokyophone.data.ApiClient
import org.tokyophone.model.OfflinePrefill
import org.tokyophone.model.PureBeacon
import org.tokyophone.model.ShareablePostPayload
import org.tokyophone.ui.components.*

// Pure: black, white and one coral accent; the photo carries the card.
private val PureCanvas = Color(0xFF000000)
private val PureSurface = Color(0xFF141416)
private val PureElevated = Color(0xFF232326)
private val PureHairline = Color(0xFF2A2A2E)
private val PureInk = Color(0xFFFFFFFF)
private val PureBody = Color(0xFFF2F2F2)
private val PureSecondary = Color(0xFF98989F)
private val PureSignal = Color(0xFFFF3B55)

private val PURE_QUICK_TAGS = listOf(
    "黑丝OL加班后",
    "巨乳微醺求抱",
    "空虚女大学生",
    "主动跨坐姐姐",
    "刚出浴裹浴巾",
    "蒙眼顺从M向",
)

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun PureScreen(
    api: ApiClient,
    initialBeaconId: String? = null,
    initialCharId: String? = null,
    hasExternalBack: Boolean = false,
    onBack: () -> Unit = {},
    onBackHome: () -> Unit,
    onOpenLineChat: (String) -> Unit,
    onOpenOfflineHookup: (OfflinePrefill) -> Unit,
    onOpenCreatorProfile: (String) -> Unit = {},
    onOpenPlatform: (String, String, String) -> Unit = { _, _, _ -> },
    onOpenImage: (String, String) -> Unit,
    onToast: (String, String) -> Unit,
) {
    val scope = rememberCoroutineScope()
    val dataRev by api.dataVersion.collectAsState()
    val activeRenders by api.activeMediaRenders.collectAsState()
    val isRefreshing by api.activePureRefreshing.collectAsState()

    var dmOpen by remember { mutableStateOf(false) }
    var dmTargetCharId by remember { mutableStateOf<String?>(null) }
    val pureUnreadCount = remember(dataRev) {
        (api.cachedChannelChats["pure"] ?: emptyList()).sumOf { it.unreadCount }
    }
    LaunchedEffect(Unit) {
        runCatching { api.getChannelChats("pure") }
    }

    var searchExpanded by remember { mutableStateOf(false) }
    var searchQuery by remember { mutableStateOf("") }
    var filterCharId by remember(initialCharId) { mutableStateOf(initialCharId.orEmpty()) }
    var beacons by remember { mutableStateOf(api.cachedPureFeed?.first ?: emptyList()) }
    var unmatchedCount by remember { mutableIntStateOf(api.cachedPureFeed?.second ?: 0) }
    var loading by remember { mutableStateOf(api.cachedPureFeed == null) }
    var connectingId by remember { mutableStateOf<String?>(null) }
    var shareTargetBeacon by remember { mutableStateOf<PureBeacon?>(null) }
    var highlightedBeaconId by remember(initialBeaconId) { mutableStateOf(initialBeaconId) }

    fun toSharePayload(b: PureBeacon) = ShareablePostPayload(
        itemType = "pure",
        itemId = b.id,
        authorCharId = b.characterId,
        authorName = b.charName.ifBlank { b.alias },
        authorAvatar = b.charAvatar,
        handle = "${b.alias} · ${b.ward}",
        title = "Pure · ${b.alias}",
        subtitle = b.cravingText,
        previewUrl = b.imageUrl,
    )

    fun reload(silent: Boolean = false) {
        scope.launch {
            if (!silent && beacons.isEmpty()) loading = true
            runCatching {
                val (list, unmatched) = api.getPureFeed(
                    category = "全部",
                    query = "",
                    charId = filterCharId,
                )
                beacons = list
                unmatchedCount = unmatched
            }.onFailure {
                if (it is kotlinx.coroutines.CancellationException) throw it
                if (!silent) onToast("Pure", it.message ?: "读取失败")
            }
            loading = false
        }
    }

    LaunchedEffect(filterCharId) {
        reload()
    }

    LaunchedEffect(dataRev) {
        if (filterCharId.isEmpty()) {
            api.cachedPureFeed?.let { (cachedList, cachedUnmatched) ->
                beacons = cachedList
                unmatchedCount = cachedUnmatched
                loading = false
            }
        } else {
            reload(silent = true)
        }
    }

    val displayedBeacons = remember(beacons, searchQuery) {
        val q = searchQuery.trim().lowercase()
        if (q.isEmpty()) beacons
        else beacons.filter { b ->
            val hay = "${b.alias} ${b.charName} ${b.ward} ${b.charOccupation} ${b.cravingText} ${b.venuePref} ${b.vibeCategory} ${b.charCup}杯 ${b.kinkTags.joinToString(" ")}".lowercase()
            if (Regex("人妻|已婚|太太|少妇|新婚|有夫").containsMatchIn(q)) {
                val married = Regex("已婚|人妻|新婚|有夫之妇|丈夫|老公|嫁给|婚戒|婚后|瞒着先生|太太").containsMatchIn(hay)
                val rest = q.replace(Regex("人妻|已婚|太太|少妇|新婚|有夫之妇|有夫"), "").trim()
                married && (rest.isEmpty() || hay.contains(rest))
            } else {
                hay.contains(q)
            }
        }
    }

    val pureScrollKey = buildString {
        append("pure:all:${filterCharId.ifBlank { "all" }}")
        if (searchQuery.isNotBlank()) append(":q:${searchQuery.trim()}")
    }
    val listState = org.tokyophone.ui.components.rememberPersistedLazyListState(
        api = api,
        scrollKey = pureScrollKey,
        itemCount = displayedBeacons.size,
    )

    LaunchedEffect(initialBeaconId, displayedBeacons.size) {
        val targetId = initialBeaconId?.trim().orEmpty()
        if (targetId.isNotEmpty() && displayedBeacons.isNotEmpty()) {
            val idx = displayedBeacons.indexOfFirst { it.id == targetId }
            if (idx >= 0) {
                highlightedBeaconId = targetId
                runCatching { listState.animateScrollToItem(idx) }
            }
        }
    }

    fun handleBack() {
        when {
            hasExternalBack && ((!initialCharId.isNullOrBlank() && filterCharId == initialCharId) || !initialBeaconId.isNullOrBlank()) -> onBack()
            filterCharId.isNotEmpty() -> filterCharId = ""
            searchQuery.isNotEmpty() -> searchQuery = ""
            searchExpanded -> searchExpanded = false
            else -> onBack()
        }
    }

    BackHandler {
        handleBack()
    }


    val pulse = rememberInfiniteTransition(label = "pure_live_dot")
    val liveAlpha by pulse.animateFloat(
        initialValue = 0.45f,
        targetValue = 1.0f,
        animationSpec = infiniteRepeatable(tween(900, easing = LinearEasing), RepeatMode.Reverse),
        label = "dot_alpha",
    )

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(PureCanvas)
            .statusBarsPadding(),
    ) {
        // ═══ EDITORIAL MINIMALIST HEADER ═══
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            IconButton(
                onClick = { handleBack() },
                modifier = Modifier.size(34.dp),
            ) {
                Icon(
                    Icons.AutoMirrored.Filled.ArrowBack,
                    contentDescription = "返回",
                    tint = PureInk,
                    modifier = Modifier.size(20.dp),
                )
            }

            // Signature Interlocking Eclipse Emblem + Tracked PURE Wordmark
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                modifier = Modifier.weight(1f),
            ) {
                Canvas(modifier = Modifier.size(22.dp)) {
                    val r = size.minDimension * 0.30f
                    val st = size.minDimension * 0.11f
                    drawCircle(
                        color = PureInk,
                        radius = r,
                        center = Offset(size.width * 0.38f, size.height * 0.5f),
                        style = Stroke(width = st),
                    )
                    drawCircle(
                        color = PureSignal,
                        radius = r,
                        center = Offset(size.width * 0.64f, size.height * 0.5f),
                        style = Stroke(width = st),
                    )
                }
                Text(
                    "PURE",
                    color = PureInk,
                    fontFamily = FontFamily.Serif,
                    fontSize = 17.sp,
                    fontWeight = FontWeight.Black,
                    letterSpacing = 3.2.sp,
                    maxLines = 1,
                    softWrap = false,
                )
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                    modifier = Modifier.padding(start = 2.dp),
                ) {
                    Box(
                        modifier = Modifier
                            .size(6.dp)
                            .clip(CircleShape)
                            .background(PureSignal.copy(alpha = liveAlpha)),
                    )
                    Text(
                        if (filterCharId.isNotEmpty()) "个人记录"
                        else "${unmatchedCount.coerceAtLeast(displayedBeacons.count { !it.matched })} 在线",
                        color = PureSecondary,
                        fontSize = 11.5.sp,
                        fontWeight = FontWeight.Medium,
                        maxLines = 1,
                        softWrap = false,
                    )
                }
            }

            PlatformDmIconBadge(
                unreadCount = pureUnreadCount,
                tint = PureInk,
                badgeColor = PureSignal,
                onClick = {
                    dmTargetCharId = null
                    dmOpen = true
                },
            )
            IconButton(onClick = { searchExpanded = !searchExpanded }) {
                Icon(
                    if (searchExpanded) Icons.Default.Close else Icons.Default.Search,
                    contentDescription = "检索",
                    tint = PureInk,
                    modifier = Modifier.size(22.dp),
                )
            }
            IconButton(
                enabled = !isRefreshing,
                onClick = { api.refreshPureFeedInBackground(category = "全部", query = searchQuery) },
            ) {
                Icon(
                    Icons.Default.Refresh,
                    contentDescription = "换一批",
                    tint = if (isRefreshing) PureSecondary else PureInk,
                    modifier = Modifier.size(22.dp),
                )
            }
        }

        // ═══ EXPANDABLE PREFERENCE / WARD FILTER BAR ═══
        AnimatedVisibility(visible = searchExpanded) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 14.dp, vertical = 4.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Surface(
                    color = PureSurface,
                    shape = RoundedCornerShape(11.dp),
                    border = BorderStroke(0.7.dp, PureHairline),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 9.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Icon(Icons.Default.Search, contentDescription = null, tint = PureSecondary, modifier = Modifier.size(16.dp))
                        BasicTextField(
                            value = searchQuery,
                            onValueChange = { searchQuery = it },
                            singleLine = true,
                            cursorBrush = SolidColor(PureInk),
                            textStyle = LocalTextStyle.current.copy(color = PureInk, fontSize = 13.sp),
                            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                            keyboardActions = KeyboardActions(
                                onSearch = {
                                    if (searchQuery.isNotBlank()) {
                                        api.refreshPureFeedInBackground(category = "全部", query = searchQuery)
                                    }
                                },
                            ),
                            decorationBox = { inner ->
                                Box(modifier = Modifier.weight(1f)) {
                                    if (searchQuery.isEmpty()) {
                                        Text(
                                            "搜索偏好、街区或职业",
                                            color = PureSecondary,
                                            fontSize = 12.5.sp,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                    }
                                    inner()
                                }
                            },
                            modifier = Modifier.weight(1f),
                        )
                        if (searchQuery.isNotBlank()) {
                            Surface(
                                color = PureInk,
                                shape = RoundedCornerShape(7.dp),
                                modifier = Modifier.clickable(enabled = !isRefreshing) {
                                    api.refreshPureFeedInBackground(category = "全部", query = searchQuery)
                                },
                            ) {
                                Text(
                                    "物色",
                                    color = PureCanvas,
                                    fontSize = 11.5.sp,
                                    fontWeight = FontWeight.Bold,
                                    maxLines = 1,
                                    softWrap = false,
                                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.5.dp),
                                )
                            }
                        }
                    }
                }

                LazyRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    items(PURE_QUICK_TAGS) { tag ->
                        Surface(
                            color = PureSurface,
                            shape = RoundedCornerShape(99.dp),
                            border = BorderStroke(0.6.dp, PureHairline),
                            modifier = Modifier.clickable {
                                searchQuery = tag
                                api.refreshPureFeedInBackground(category = "全部", query = tag)
                            },
                        ) {
                            Text(
                                tag,
                                color = Color(0xFFD4D4DB),
                                fontSize = 11.sp,
                                maxLines = 1,
                                softWrap = false,
                                modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.5.dp),
                            )
                        }
                    }
                }
            }
        }

        // ═══ PERSONAL ADS FEED ═══
        DeliberatePullRefreshBox(
            isRefreshing = isRefreshing,
            onRefresh = {
                api.refreshPureFeedInBackground(category = "全部", query = searchQuery)
            },
            accentColor = PureInk,
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth(),
        ) {
            if (loading && displayedBeacons.isEmpty() && !isRefreshing) {
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    CircularProgressIndicator(color = PureInk, strokeWidth = 2.dp, modifier = Modifier.size(24.dp))
                }
            } else if (displayedBeacons.isEmpty() && !isRefreshing) {
                Column(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(horizontal = 36.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.Center,
                ) {
                    Text("附近暂时没有新邀约", color = PureInk, fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
                    Spacer(Modifier.height(6.dp))
                    Text(
                        "换个标签，或者刷新看看",
                        color = PureSecondary,
                        fontSize = 12.5.sp,
                    )
                    Spacer(Modifier.height(18.dp))
                    Button(
                        onClick = { api.refreshPureFeedInBackground(category = "全部", query = searchQuery) },
                        colors = ButtonDefaults.buttonColors(containerColor = PureInk, contentColor = PureCanvas),
                        shape = RoundedCornerShape(99.dp),
                    ) {
                        Text("刷新", fontWeight = FontWeight.Bold, fontSize = 13.sp)
                    }
                }
            } else {
                LazyColumn(
                    state = listState,
                    modifier = Modifier.fillMaxSize(),
                    contentPadding = PaddingValues(horizontal = 12.dp, vertical = 8.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    items(displayedBeacons, key = { it.id }) { b ->
                        val renderKey = "pure:${b.id}"
                        val isRenderingPhoto = activeRenders.contains(renderKey)
                        val isConnectingThis = connectingId == b.id
                        val isHighlighted = highlightedBeaconId == b.id

                        PureBeaconCard(
                            beacon = b,
                            api = api,
                            isRenderingPhoto = isRenderingPhoto,
                            isConnecting = isConnectingThis,
                            isHighlighted = isHighlighted,
                            onOpenAvatar = {
                                if (b.charAvatar.isNotBlank()) {
                                    onOpenImage(api.resolveMediaUrl(b.charAvatar), "${b.alias} · ${b.charHeight}cm ${b.charCup}杯")
                                } else if (b.lineUnlocked) {
                                    onOpenCreatorProfile(b.characterId)
                                }
                            },
                            onOpenProfile = {
                                if (b.lineUnlocked) {
                                    onOpenCreatorProfile(b.characterId)
                                } else if (b.imageUrl.isNotBlank()) {
                                    onOpenImage(api.resolveMediaUrl(b.imageUrl), "Pure · ${b.alias}")
                                } else {
                                    onToast("Pure 匿名保护", "尚未互通私人联系方式，暂隐藏真实姓名与工坊全档案")
                                }
                            },
                            onShareToLine = { shareTargetBeacon = b },
                            onRenderOrOpenPhoto = {
                                if (b.imageUrl.isNotBlank()) {
                                    onOpenImage(
                                        api.resolveMediaUrl(b.imageUrl),
                                        "Pure · ${b.alias}（${b.ward} · ${b.charHeight}cm ${b.charCup}杯）",
                                    )
                                } else {
                                    api.renderMediaInBackground(
                                        key = renderKey,
                                        appLabel = "Pure",
                                        targetApp = "PURE",
                                        charId = b.characterId,
                                    ) {
                                        api.renderPureBeaconPhoto(b.id)
                                    }
                                }
                            },
                            onConnectLine = {
                                if (b.matched) {
                                    dmTargetCharId = b.characterId
                                    dmOpen = true
                                    return@PureBeaconCard
                                }
                                if (connectingId != null) return@PureBeaconCard
                                connectingId = b.id
                                scope.launch {
                                    runCatching {
                                        val res = api.connectPureBeacon(b.id, "pure")
                                        onToast("Pure · 匿名连接已建立", "已与「${b.alias}」进入阅后即焚私聊")
                                        dmTargetCharId = res.character.id
                                        dmOpen = true
                                    }.onFailure {
                                        onToast("连接失败", it.message ?: "请稍后重试")
                                    }
                                    connectingId = null
                                }
                            },
                            onInstantHookup = {
                                if (connectingId != null) return@PureBeaconCard
                                connectingId = b.id
                                scope.launch {
                                    runCatching {
                                        val res = api.connectPureBeacon(b.id, "offline")
                                        onOpenOfflineHookup(res.prefill)
                                    }.onFailure {
                                        onToast("赴约失败", it.message ?: "请稍后重试")
                                    }
                                    connectingId = null
                                }
                            },
                        )
                    }
                }
            }
        }
        PhoneHomeGesturePill(lightTheme = false, onGoHome = onBackHome)
    }

    shareTargetBeacon?.let { target ->
        ShareToLineBottomSheet(
            payload = toSharePayload(target),
            api = api,
            onDismiss = { shareTargetBeacon = null },
            onSharedStay = { charName ->
                shareTargetBeacon = null
                onToast("已转发", "已把「${target.alias}」的闪约帖发给 $charName")
            },
            onSharedOpenChat = { charId ->
                shareTargetBeacon = null
                onOpenLineChat(charId)
            },
            onSharedOpenPlatformDm = { charId, _ ->
                shareTargetBeacon = null
                dmTargetCharId = charId
                dmOpen = true
            },
        )
    }

    if (dmOpen) {
        PlatformDmOverlay(
            baseChannel = "pure",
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
            onOpenOfflineHookup = { pf ->
                dmOpen = false
                dmTargetCharId = null
                onOpenOfflineHookup(pf)
            },
            onToast = onToast,
        )
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun PureBeaconCard(
    beacon: PureBeacon,
    api: ApiClient,
    isRenderingPhoto: Boolean,
    isConnecting: Boolean,
    isHighlighted: Boolean,
    onOpenAvatar: () -> Unit,
    onOpenProfile: () -> Unit,
    onShareToLine: () -> Unit,
    onRenderOrOpenPhoto: () -> Unit,
    onConnectLine: () -> Unit,
    onInstantHookup: () -> Unit,
) {
    val cardShape = RoundedCornerShape(18.dp)
    var expanded by remember(beacon.id) { mutableStateOf(false) }
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(cardShape)
            .background(PureSurface)
            .then(if (isHighlighted) Modifier.border(1.5.dp, PureSignal, cardShape) else Modifier),
    ) {
        // The photo, with who she is and what she wrote laid over its lower edge.
        Box(modifier = Modifier.fillMaxWidth()) {
            if (beacon.imageUrl.isNotBlank()) {
                AsyncImage(
                    model = api.resolveThumbUrl(beacon.imageUrl, 900),
                    contentDescription = beacon.alias,
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.fillMaxWidth().aspectRatio(0.86f).clickable { onRenderOrOpenPhoto() },
                )
            } else {
                BlurredPhotoSlot(
                    previewImageUrl = api.resolveThumbUrl(beacon.charAvatar, 260),
                    aspectRatio = 0.86f,
                    isBusy = isRenderingPhoto,
                    label = "查看私密照",
                    isLocked = false,
                    accentColor = PureInk,
                    cornerRadius = 0.dp,
                    onClick = onRenderOrOpenPhoto,
                )
            }
            Text(
                beacon.expiresLabel,
                color = Color.White,
                fontSize = 11.sp,
                modifier = Modifier.align(Alignment.TopStart).padding(10.dp).clip(CircleShape)
                    .background(Color(0x99000000)).padding(horizontal = 9.dp, vertical = 4.dp),
            )
            if (beacon.matched) {
                Text(
                    "已连通",
                    color = Color.White,
                    fontSize = 11.sp,
                    fontWeight = FontWeight.Bold,
                    modifier = Modifier.align(Alignment.TopEnd).padding(10.dp).clip(CircleShape)
                        .background(Color(0xE6148A4B)).padding(horizontal = 9.dp, vertical = 4.dp),
                )
            }
            Column(
                modifier = Modifier.align(Alignment.BottomStart).fillMaxWidth()
                    .background(Brush.verticalGradient(listOf(Color.Transparent, Color(0xB3000000), Color(0xF2000000))))
                    .padding(start = 14.dp, end = 14.dp, top = 56.dp, bottom = 12.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(9.dp)) {
                    CharacterAvatar(name = beacon.alias, avatarUrl = beacon.charAvatar, api = api, size = 36.dp, onClick = onOpenAvatar)
                    Column(modifier = Modifier.weight(1f).clickable(onClick = onOpenProfile)) {
                        Row(verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            Text(
                                beacon.alias,
                                color = Color.White,
                                fontWeight = FontWeight.Bold,
                                fontSize = 17.sp,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f, fill = false),
                            )
                            Text("${beacon.charAge}", color = Color.White, fontSize = 15.sp)
                        }
                        Text(
                            buildString {
                                append("${beacon.ward} ${beacon.distanceKm}km · ${beacon.charHeight}cm ${beacon.charCup}杯")
                                if (beacon.charOccupation.isNotBlank()) append(" · ${beacon.charOccupation}")
                                if (beacon.lineUnlocked && beacon.charName.isNotBlank()) append(" · ${beacon.charName}")
                            },
                            color = Color(0xCCFFFFFF),
                            fontSize = 11.sp,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
                Text(
                    beacon.cravingText,
                    color = PureBody,
                    fontSize = 14.sp,
                    lineHeight = 21.sp,
                    maxLines = if (expanded) Int.MAX_VALUE else 2,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.clickable { expanded = !expanded },
                )
            }
        }

        Column(modifier = Modifier.padding(start = 14.dp, end = 12.dp, top = 8.dp, bottom = 12.dp)) {
            Text(
                listOf(beacon.availableWindow, beacon.venuePref).filter { it.isNotBlank() }.joinToString(" · "),
                color = PureInk,
                fontSize = 12.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                beacon.kinkTags.joinToString("  ") { "#$it" },
                color = PureSignal,
                fontSize = 12.sp,
                lineHeight = 18.sp,
                maxLines = if (expanded) 4 else 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.padding(top = 3.dp).clickable { expanded = !expanded },
            )
            if (beacon.hardLimits.isNotBlank()) {
                Text(
                    "边界：${beacon.hardLimits}",
                    color = PureSecondary,
                    fontSize = 11.sp,
                    maxLines = if (expanded) 3 else 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.padding(top = 3.dp),
                )
            }
            Row(
                modifier = Modifier.fillMaxWidth().padding(top = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                if (beacon.lineUnlocked) {
                    PureIconAction(Icons.Outlined.Badge, "档案", onOpenProfile)
                }
                PureIconAction(Icons.Outlined.Share, "转发", onShareToLine)
                Spacer(Modifier.weight(1f))
                Box(
                    modifier = Modifier.height(36.dp).clip(CircleShape).border(1.dp, Color(0xFF55555C), CircleShape)
                        .clickable(enabled = !isConnecting, onClick = onConnectLine).padding(horizontal = 16.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        if (beacon.matched) "进入私信" else "匿名私聊",
                        color = PureInk,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.Bold,
                        maxLines = 1,
                    )
                }
                Spacer(Modifier.width(4.dp))
                Row(
                    modifier = Modifier.height(36.dp).clip(CircleShape).background(PureSignal)
                        .clickable(enabled = !isConnecting, onClick = onInstantHookup).padding(horizontal = 18.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                ) {
                    if (isConnecting) {
                        CircularProgressIndicator(modifier = Modifier.size(13.dp), strokeWidth = 2.dp, color = Color.White)
                    } else {
                        Icon(Icons.Default.Bolt, contentDescription = null, tint = Color.White, modifier = Modifier.size(15.dp))
                    }
                    Text(
                        if (isConnecting) "连接中" else "赴约",
                        color = Color.White,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.Bold,
                        maxLines = 1,
                    )
                }
            }
        }
    }
}

@Composable
private fun PureIconAction(icon: ImageVector, label: String, onClick: () -> Unit) {
    Column(
        modifier = Modifier.width(44.dp).clip(RoundedCornerShape(10.dp)).clickable(onClickLabel = label, onClick = onClick)
            .padding(vertical = 2.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Icon(icon, contentDescription = null, tint = PureInk, modifier = Modifier.size(19.dp))
        Text(label, color = PureSecondary, fontSize = 10.sp)
    }
}
