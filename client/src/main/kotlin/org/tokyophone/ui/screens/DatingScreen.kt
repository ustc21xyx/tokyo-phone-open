package org.tokyophone.ui.screens

import org.tokyophone.platform.BackHandler
import androidx.compose.animation.core.*
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Chat
import androidx.compose.material.icons.filled.*
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.interaction.MutableInteractionSource
import org.tokyophone.ui.components.AsyncImage
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.tokyophone.data.ApiClient
import org.tokyophone.model.CharacterProfile
import org.tokyophone.ui.components.CharacterAvatar
import org.tokyophone.ui.components.PhoneHomeGesturePill
import org.tokyophone.ui.components.PlatformDmOverlay
import org.tokyophone.ui.components.SparkFlameGlyph
import org.tokyophone.ui.theme.AppColors
import kotlin.math.roundToInt

/**
 * 1:1 Authentic Tinder Mobile App (Dark Edition):
 * - 4-Tab Bottom Navigation: Discover (Swipe Stack) / Explore (Tokyo Vibes) / Likes You (Gold Grid) / Matches & Chat
 * - Full-height Edge-to-Edge Swipe Card with working 3-Slide tap navigation (Bio / Body & Prompts / Nightlife)
 * - Full-Screen Scrollable Profile Sheet with sticky Like/Nope/SuperLike controls
 * - Radar Search Animation when discovering new Tokyo profiles
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun DatingScreen(
    api: ApiClient,
    onBackHome: () -> Unit,
    onOpenLineChat: (String) -> Unit,
    onOpenImage: (String, String) -> Unit,
    onToast: (String, String) -> Unit,
    onOpenCreatorProfile: (String) -> Unit = {},
    onOpenPlatform: (String, String, String) -> Unit = { _, _, _ -> },
) {
    val scope = rememberCoroutineScope()
    var bottomTab by remember { mutableIntStateOf((api.getUiState("dating:tab", "0").toIntOrNull() ?: 0).coerceIn(0, 3)) } // 0=首页, 1=探索, 2=喜欢, 3=聊天
    LaunchedEffect(bottomTab) { api.setUiState("dating:tab", bottomTab.toString()) }
    val dataRev by api.dataVersion.collectAsState()
    var dmOpen by remember { mutableStateOf(false) }
    var dmTargetCharId by remember { mutableStateOf<String?>(null) }
    var datingChats by remember { mutableStateOf(api.cachedChannelChats["dating"] ?: emptyList()) }
    LaunchedEffect(Unit, dataRev, bottomTab, dmOpen) {
        api.cachedChannelChats["dating"]?.let { cached ->
            if (cached.isNotEmpty() || datingChats.isEmpty()) datingChats = cached
        }
        runCatching { api.getChannelChats("dating") }.onSuccess { fetched ->
            datingChats = fetched
        }
    }
    val searchingNearby by api.activeDatingDiscovery.collectAsState()
    val initialDating = remember { api.cachedDatingDeck }
    var deck by remember { mutableStateOf(initialDating?.first ?: emptyList()) }
    var matches by remember { mutableStateOf(initialDating?.second ?: emptyList()) }
    var loading by remember { mutableStateOf(initialDating == null) }
    var slideIndex by remember { mutableIntStateOf(0) }
    var matchedPair by remember { mutableStateOf<Pair<CharacterProfile, List<String>>?>(null) }
    var fullProfileChar by remember { mutableStateOf<CharacterProfile?>(null) }
    var exploreFilter by remember { mutableStateOf<String?>(null) }

    val dragX = remember { Animatable(0f) }
    val dragY = remember { Animatable(0f) }

    LaunchedEffect(dataRev) {
        api.cachedDatingDeck?.let { (d, m) ->
            deck = d
            matches = m
        }
    }

    fun reload() {
        scope.launch {
            runCatching {
                val (d, m) = api.getDatingDeck()
                deck = d
                matches = m
            }.onFailure {
                if (it is kotlinx.coroutines.CancellationException) throw it
                onToast("Tinder", "定位加载失败")
            }
            loading = false
        }
    }

    fun discoverNearby(wardHint: String = "", customHint: String = "") {
        api.discoverDatingInBackground(wardHint = wardHint, customHint = customHint)
        if (deck.isEmpty()) bottomTab = 0
    }

    LaunchedEffect(Unit) { reload() }

    // Auto-poll smoothly while any card in deck is waiting for its NAI V5 portrait to finish rendering!
    val hasBlankDeckAvatar = remember(deck) { deck.any { it.avatarUrl.isBlank() } }
    LaunchedEffect(hasBlankDeckAvatar) {
        if (!hasBlankDeckAvatar) return@LaunchedEffect
        repeat(24) {
            delay(2500)
            runCatching {
                val (d, m) = api.getDatingDeck()
                deck = d
                matches = m
                if (d.none { it.avatarUrl.isBlank() }) return@LaunchedEffect
            }
        }
    }

    val activeDeck = remember(deck, exploreFilter) {
        val f = exploreFilter
        if (f.isNullOrBlank()) deck
        else deck.filter {
            it.tokyoWard.contains(f) || it.nationality.contains(f) || it.datingBio.contains(f)
        }.ifEmpty { deck }
    }

    LaunchedEffect(activeDeck.firstOrNull()?.id) {
        slideIndex = 0
    }

    BackHandler(enabled = matchedPair != null || fullProfileChar != null || !exploreFilter.isNullOrBlank() || bottomTab != 0) {
        when {
            matchedPair != null -> matchedPair = null
            fullProfileChar != null -> fullProfileChar = null
            !exploreFilter.isNullOrBlank() -> exploreFilter = null
            else -> bottomTab = 0
        }
    }

    fun triggerSwipe(card: CharacterProfile, direction: String) {
        scope.launch {
            val targetX = if (direction == "left" || direction == "nope") -1150f else 1150f
            dragX.animateTo(targetX, tween(210))
            deck = deck.filterNot { it.id == card.id }
            dragX.snapTo(0f)
            dragY.snapTo(0f)
            fullProfileChar = null
            runCatching {
                val (matched, opener) = api.swipeDating(card.id, direction)
                if (matched) {
                    matchedPair = card to opener
                }
                reload()
            }
        }
    }

    // ═══ FULL-SCREEN AUTHENTIC TINDER PROFILE SHEET ═══
    fullProfileChar?.let { p ->
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(Color(0xFF111418))
                .statusBarsPadding(),
        ) {
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .verticalScroll(rememberScrollState())
                    .padding(bottom = 112.dp),
            ) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .aspectRatio(0.76f)
                        .clickable {
                            if (p.avatarUrl.isNotBlank()) onOpenImage(api.resolveMediaUrl(p.avatarUrl), p.name)
                        },
                ) {
                    AsyncImage(
                        model = api.resolveMediaUrl(p.avatarUrl),
                        contentDescription = p.name,
                        contentScale = ContentScale.Crop,
                        modifier = Modifier.fillMaxSize(),
                    )
                    IconButton(
                        onClick = { fullProfileChar = null },
                        modifier = Modifier
                            .align(Alignment.BottomEnd)
                            .padding(16.dp)
                            .size(46.dp)
                            .clip(CircleShape)
                            .background(AppColors.SparkPink),
                    ) {
                        Icon(Icons.Default.ArrowDownward, contentDescription = "收起", tint = Color.White)
                    }
                }

                Column(
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 14.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Text(p.name, color = Color.White, fontWeight = FontWeight.ExtraBold, fontSize = 30.sp)
                        Text("${p.age}", color = Color.White, fontSize = 26.sp)
                        Icon(Icons.Default.Verified, contentDescription = "已认证", tint = TinderVerified, modifier = Modifier.size(24.dp))
                    }
                    if (p.datingBio.isNotBlank()) {
                        TinderCard(Icons.Outlined.FormatQuote, "关于我") {
                            Text(p.datingBio, color = Color.White, fontSize = 15.sp, lineHeight = 22.sp)
                        }
                    }
                    TinderCard(Icons.Outlined.Person, "基本信息") {
                        TinderInfoLine(Icons.Outlined.LocationOn, "距离 ${p.datingDistanceKm} 公里 · ${p.tokyoWard}")
                        TinderInfoLine(Icons.Outlined.WorkOutline, p.occupation)
                        TinderInfoLine(Icons.Outlined.Straighten, "${p.heightCm} cm · ${p.cupSize}杯 · B${p.bustCm}/W${p.waistCm}/H${p.hipCm}")
                        TinderInfoLine(Icons.Outlined.Public, "${p.nationality} · ${p.velvetLanguages.ifEmpty { listOf("日语", "英语") }.joinToString(" / ")}")
                    }
                    if (p.hobbies.isNotEmpty()) {
                        TinderCard(Icons.Outlined.StarBorder, "兴趣爱好") {
                            FlowRow(
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                                verticalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                p.hobbies.forEach { TinderChip(it) }
                            }
                        }
                    }
                    TinderWideButton("查看完整档案", filled = false) { onOpenCreatorProfile(p.id) }
                    p.datingPrompts.forEach { prompt ->
                        TinderCard(Icons.Outlined.ChatBubbleOutline, prompt.q) {
                            Text(prompt.a, color = Color.White, fontSize = 19.sp, lineHeight = 26.sp, fontWeight = FontWeight.ExtraBold)
                        }
                    }
                }
            }

            // Sticky Tinder Profile Action Bar
            Row(
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .fillMaxWidth()
                    .background(Brush.verticalGradient(listOf(Color.Transparent, Color(0xF5111418))))
                    .navigationBarsPadding()
                    .padding(horizontal = 36.dp, vertical = 18.dp),
                horizontalArrangement = Arrangement.SpaceEvenly,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                TinderActionCircle(Icons.Default.Close, AppColors.SparkPink, 60.dp) { triggerSwipe(p, "left") }
                TinderActionCircle(Icons.Default.Star, AppColors.SparkSuper, 50.dp) { triggerSwipe(p, "super") }
                TinderActionCircle(Icons.Default.Favorite, AppColors.SparkLike, 60.dp) { triggerSwipe(p, "right") }
            }
        }
        return
    }

    // ═══ MAIN 4-TAB AUTHENTIC TINDER SHELL ═══
    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color(0xFF111418))
            .statusBarsPadding(),
    ) {
        Column(modifier = Modifier.fillMaxSize()) {
            // Header: wordmark on the left, discovery and filters on the right.
            Row(
                modifier = Modifier.fillMaxWidth().height(52.dp).padding(start = 16.dp, end = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                SparkFlameGlyph(color = AppColors.SparkPink, modifier = Modifier.size(24.dp))
                Spacer(Modifier.width(5.dp))
                Text(
                    "tinder",
                    color = Color.White,
                    fontWeight = FontWeight.ExtraBold,
                    fontSize = 25.sp,
                    letterSpacing = (-1.0).sp,
                )
                Spacer(Modifier.weight(1f))
                if (searchingNearby && activeDeck.isNotEmpty()) {
                    Box(Modifier.size(44.dp), contentAlignment = Alignment.Center) {
                        CircularProgressIndicator(color = AppColors.SparkPink, strokeWidth = 2.dp, modifier = Modifier.size(18.dp))
                    }
                } else {
                    TinderHeaderIcon(Icons.Default.Refresh, "寻找附近新面孔") { discoverNearby() }
                }
                TinderHeaderIcon(Icons.Default.Tune, "筛选") { bottomTab = 1 }
            }
            if (bottomTab == 0) {
                Row(
                    modifier = Modifier.padding(start = 10.dp, bottom = 6.dp),
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    val filter = exploreFilter?.takeIf { it.isNotBlank() }
                    TinderModeChip("为你推荐", selected = filter == null) { exploreFilter = null }
                    if (filter != null) TinderModeChip("$filter  ×", selected = true) { exploreFilter = null }
                    TinderModeChip("探索", selected = false) { bottomTab = 1 }
                }
            }

            // Tab Body
            Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
                when (bottomTab) {
                    0 -> {
                        // TAB 0: 1:1 DISCOVER FULL-HEIGHT SWIPE STACK
                        Column(modifier = Modifier.fillMaxSize()) {
                            Box(
                                modifier = Modifier
                                    .weight(1f)
                                    .fillMaxWidth()
                                    .padding(horizontal = 8.dp, vertical = 2.dp),
                                contentAlignment = Alignment.Center,
                            ) {
                                when {
                                    loading || (activeDeck.isEmpty() && searchingNearby) -> {
                                        TinderRadarPulse(label = "正在寻找你附近的人…")
                                    }
                                    activeDeck.isEmpty() -> {
                                        Column(
                                            horizontalAlignment = Alignment.CenterHorizontally,
                                            verticalArrangement = Arrangement.spacedBy(12.dp),
                                            modifier = Modifier.padding(horizontal = 32.dp),
                                        ) {
                                            TinderRadarPulse(label = "附近暂时没有更多人了")
                                            TinderWideButton("扩大范围", filled = true) { discoverNearby() }
                                            TinderWideButton("再看看划过的人", filled = false) {
                                                scope.launch {
                                                    runCatching {
                                                        api.resetPassedDating()
                                                        reload()
                                                    }
                                                }
                                            }
                                        }
                                    }
                                    else -> {
                                        if (activeDeck.size > 1) {
                                            val next = activeDeck[1]
                                            Box(
                                                modifier = Modifier
                                                    .fillMaxSize()
                                                    .graphicsLayer(scaleX = 0.965f, scaleY = 0.965f, alpha = 0.65f)
                                                    .clip(RoundedCornerShape(14.dp))
                                                    .background(Color(0xFF1A1E26)),
                                            ) {
                                                AsyncImage(
                                                    model = api.resolveMediaUrl(next.avatarUrl),
                                                    contentDescription = next.name,
                                                    contentScale = ContentScale.Crop,
                                                    modifier = Modifier.fillMaxSize(),
                                                )
                                            }
                                        }

                                        val top = activeDeck.first()
                                        val offsetX = dragX.value
                                        val rotation = (offsetX / 25f).coerceIn(-16f, 16f)
                                        val likeAlpha = ((offsetX - 45f) / 160f).coerceIn(0f, 1f)
                                        val nopeAlpha = ((-offsetX - 45f) / 160f).coerceIn(0f, 1f)

                                        Box(
                                            modifier = Modifier
                                                .fillMaxSize()
                                                .offset { IntOffset(dragX.value.roundToInt(), dragY.value.roundToInt()) }
                                                .graphicsLayer(rotationZ = rotation)
                                                .clip(RoundedCornerShape(14.dp))
                                                .background(Color(0xFF1B1E27))
                                                .pointerInput(top.id) {
                                                    detectTapGestures { pos ->
                                                        if (pos.x < size.width * 0.35f) {
                                                            slideIndex = (slideIndex - 1).coerceAtLeast(0)
                                                        } else if (pos.x > size.width * 0.65f) {
                                                            slideIndex = (slideIndex + 1).coerceAtMost(2)
                                                        } else {
                                                            fullProfileChar = top
                                                        }
                                                    }
                                                }
                                                .pointerInput(top.id) {
                                                    detectDragGestures(
                                                        onDragEnd = {
                                                            scope.launch {
                                                                when {
                                                                    dragX.value > 240f -> triggerSwipe(top, "right")
                                                                    dragX.value < -240f -> triggerSwipe(top, "left")
                                                                    else -> {
                                                                        launch { dragX.animateTo(0f, tween(200)) }
                                                                        launch { dragY.animateTo(0f, tween(200)) }
                                                                    }
                                                                }
                                                            }
                                                        },
                                                        onDragCancel = {
                                                            scope.launch {
                                                                launch { dragX.animateTo(0f, tween(200)) }
                                                                launch { dragY.animateTo(0f, tween(200)) }
                                                            }
                                                        },
                                                    ) { change, dragAmount ->
                                                        change.consume()
                                                        scope.launch {
                                                            dragX.snapTo(dragX.value + dragAmount.x)
                                                            dragY.snapTo(dragY.value + dragAmount.y * 0.25f)
                                                        }
                                                    }
                                                },
                                        ) {
                                            if (top.avatarUrl.isNotBlank()) {
                                                AsyncImage(
                                                    model = api.resolveMediaUrl(top.avatarUrl),
                                                    contentDescription = top.name,
                                                    contentScale = ContentScale.Crop,
                                                    modifier = Modifier
                                                        .fillMaxSize()
                                                        .graphicsLayer(
                                                            scaleX = if (slideIndex == 1) 1.07f else if (slideIndex == 2) 1.13f else 1f,
                                                            scaleY = if (slideIndex == 1) 1.07f else if (slideIndex == 2) 1.13f else 1f,
                                                        ),
                                                )
                                            } else {
                                                Box(
                                                    modifier = Modifier
                                                        .fillMaxSize()
                                                        .background(
                                                            Brush.verticalGradient(
                                                                listOf(Color(0xFF232736), Color(0xFF161922)),
                                                            ),
                                                        ),
                                                    contentAlignment = Alignment.Center,
                                                ) {
                                                    CircularProgressIndicator(
                                                        color = AppColors.SparkPink,
                                                        strokeWidth = 2.5.dp,
                                                        modifier = Modifier.size(30.dp),
                                                    )
                                                }
                                            }

                                            // Working 3-Segment Top Story Bar
                                            Row(
                                                modifier = Modifier
                                                    .fillMaxWidth()
                                                    .padding(horizontal = 9.dp, vertical = 9.dp),
                                                horizontalArrangement = Arrangement.spacedBy(5.dp),
                                            ) {
                                                repeat(3) { i ->
                                                    Box(
                                                        modifier = Modifier
                                                            .weight(1f)
                                                            .height(3.5.dp)
                                                            .clip(RoundedCornerShape(99.dp))
                                                            .background(if (i == slideIndex) Color.White else Color.White.copy(alpha = 0.34f)),
                                                    )
                                                }
                                            }

                                            // LIKE / NOPE stamps
                                            if (likeAlpha > 0.05f) {
                                                Surface(
                                                    color = Color.Transparent,
                                                    shape = RoundedCornerShape(8.dp),
                                                    border = BorderStroke(3.5.dp, AppColors.SparkLike),
                                                    modifier = Modifier
                                                        .align(Alignment.TopStart)
                                                        .padding(24.dp)
                                                        .graphicsLayer(alpha = likeAlpha, rotationZ = -14f),
                                                ) {
                                                    Text(
                                                        "LIKE",
                                                        color = AppColors.SparkLike,
                                                        fontWeight = FontWeight.Black,
                                                        fontSize = 34.sp,
                                                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 2.dp),
                                                    )
                                                }
                                            }
                                            if (nopeAlpha > 0.05f) {
                                                Surface(
                                                    color = Color.Transparent,
                                                    shape = RoundedCornerShape(8.dp),
                                                    border = BorderStroke(3.5.dp, AppColors.SparkPink),
                                                    modifier = Modifier
                                                        .align(Alignment.TopEnd)
                                                        .padding(24.dp)
                                                        .graphicsLayer(alpha = nopeAlpha, rotationZ = 14f),
                                                ) {
                                                    Text(
                                                        "NOPE",
                                                        color = AppColors.SparkPink,
                                                        fontWeight = FontWeight.Black,
                                                        fontSize = 34.sp,
                                                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 2.dp),
                                                    )
                                                }
                                            }

                                            // Smooth Multi-Stop Dark Contrast Scrim
                                            Box(
                                                modifier = Modifier
                                                    .fillMaxWidth()
                                                    .fillMaxHeight(0.58f)
                                                    .align(Alignment.BottomCenter)
                                                    .background(
                                                        Brush.verticalGradient(
                                                            colorStops = arrayOf(
                                                                0.0f to Color.Transparent,
                                                                0.30f to Color.Black.copy(alpha = 0.42f),
                                                                0.66f to Color.Black.copy(alpha = 0.82f),
                                                                1.0f to Color.Black.copy(alpha = 0.97f),
                                                            ),
                                                        ),
                                                    ),
                                            )

                                            Column(
                                                modifier = Modifier.align(Alignment.BottomStart).fillMaxWidth()
                                                    .padding(start = 16.dp, end = 14.dp, bottom = 18.dp),
                                                verticalArrangement = Arrangement.spacedBy(7.dp),
                                            ) {
                                                Row(
                                                    modifier = Modifier.clip(CircleShape).background(Color.White)
                                                        .padding(horizontal = 9.dp, vertical = 3.dp),
                                                    verticalAlignment = Alignment.CenterVertically,
                                                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                                                ) {
                                                    Box(Modifier.size(7.dp).clip(CircleShape).background(Color(0xFF12B76A)))
                                                    Text("最近活跃", color = Color(0xFF111418), fontSize = 11.sp, fontWeight = FontWeight.Bold)
                                                }
                                                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                                    Text(top.name, color = Color.White, fontWeight = FontWeight.ExtraBold, fontSize = 31.sp, maxLines = 1)
                                                    Text("${top.age}", color = Color.White, fontSize = 27.sp)
                                                    Icon(Icons.Default.Verified, contentDescription = "已认证", tint = TinderVerified, modifier = Modifier.size(23.dp))
                                                    Spacer(Modifier.weight(1f))
                                                    Box(
                                                        modifier = Modifier.size(34.dp).clip(CircleShape).background(Color.White.copy(alpha = 0.2f))
                                                            .clickable(onClickLabel = "详细资料") { fullProfileChar = top },
                                                        contentAlignment = Alignment.Center,
                                                    ) {
                                                        Icon(Icons.Default.ArrowUpward, contentDescription = "详细资料", tint = Color.White, modifier = Modifier.size(19.dp))
                                                    }
                                                }
                                                when (slideIndex) {
                                                    0 -> {
                                                        TinderCardFact(Icons.Outlined.LocationOn, "${top.datingDistanceKm} 公里 · ${top.tokyoWard} · ${top.nationality}")
                                                        if (top.datingBio.isNotBlank()) {
                                                            Text(
                                                                top.datingBio,
                                                                color = Color.White,
                                                                fontSize = 14.sp,
                                                                lineHeight = 20.sp,
                                                                maxLines = 3,
                                                                overflow = TextOverflow.Ellipsis,
                                                            )
                                                        }
                                                    }
                                                    1 -> {
                                                        TinderCardFact(Icons.Outlined.WorkOutline, top.occupation)
                                                        TinderCardFact(Icons.Outlined.Straighten, "${top.heightCm} cm · ${top.cupSize}杯")
                                                        if (top.hobbies.isNotEmpty()) {
                                                            FlowRow(
                                                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                                                                verticalArrangement = Arrangement.spacedBy(6.dp),
                                                            ) {
                                                                top.hobbies.take(4).forEach { TinderChip(it, Color.White.copy(alpha = 0.2f)) }
                                                            }
                                                        }
                                                    }
                                                    else -> {
                                                        val prompt = top.datingPrompts.firstOrNull()
                                                        if (prompt != null) {
                                                            Column(
                                                                modifier = Modifier.clip(RoundedCornerShape(14.dp)).background(Color(0xF5FFF5F7))
                                                                    .padding(horizontal = 14.dp, vertical = 10.dp),
                                                            ) {
                                                                Text(prompt.q, color = Color(0xFFA3123F), fontSize = 12.sp, fontWeight = FontWeight.Bold)
                                                                Text(prompt.a, color = Color(0xFF111418), fontSize = 17.sp, lineHeight = 22.sp, fontWeight = FontWeight.ExtraBold)
                                                            }
                                                        } else {
                                                            Text(top.publicPersona.ifBlank { top.occupation }, color = Color.White, fontSize = 14.sp, lineHeight = 20.sp)
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                            }

                            // Authentic 5-Button Tinder Action Dock
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 16.dp, vertical = 10.dp),
                                horizontalArrangement = Arrangement.SpaceEvenly,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                TinderActionCircle(Icons.Default.Replay, Color(0xFFF59E0B), 44.dp) {
                                    scope.launch {
                                        runCatching {
                                            api.resetPassedDating()
                                            reload()
                                        }
                                    }
                                }
                                TinderActionCircle(Icons.Default.Close, AppColors.SparkPink, 58.dp) {
                                    activeDeck.firstOrNull()?.let { triggerSwipe(it, "left") }
                                }
                                TinderActionCircle(Icons.Default.Star, AppColors.SparkSuper, 46.dp) {
                                    activeDeck.firstOrNull()?.let { triggerSwipe(it, "super") }
                                }
                                TinderActionCircle(Icons.Default.Favorite, AppColors.SparkLike, 58.dp) {
                                    activeDeck.firstOrNull()?.let { triggerSwipe(it, "right") }
                                }
                                TinderActionCircle(Icons.Default.Bolt, Color(0xFFA855F7), 44.dp) {
                                    discoverNearby()
                                }
                            }
                        }
                    }

                    1 -> {
                        // TAB 1: 1:1 AUTHENTIC TINDER EXPLORE (PHOTOGRAPHIC EDITORIAL VIBE CARDS)
                        val poolAvatars = remember(deck, matches, api.cachedCharacters) {
                            (deck + matches + api.cachedCharacters).mapNotNull { it.avatarUrl.ifBlank { null } }.distinct()
                        }
                        val vibes = listOf(
                            Triple("今夜有空", "38人在线 · 下班微醺", Color(0xCCBE185D) to ""),
                            Triple("港区与表参道", "24人在线 · 都市轻熟", Color(0xCCB45309) to "表参道"),
                            Triple("国际面孔", "19人在线 · 驻东京外籍", Color(0xCC0369A1) to "法国"),
                            Triple("原宿 & 下北泽", "31人在线 · 潮玩夜生活", Color(0xCC047857) to "原宿"),
                            Triple(if (searchingNearby) "正在搜索新面孔…" else "探索附近新面孔", "附近 · 刚刚活跃", Color(0xCC7E22CE) to "__DISCOVER__"),
                            Triple("全部同城推荐", "${deck.size}位待滑 · 回到主卡池", Color(0xCC1E293B) to "__ALL__"),
                        )
                        LazyVerticalGrid(
                            state = org.tokyophone.ui.components.rememberPersistedLazyGridState(
                                api = api,
                                scrollKey = "dating:explore",
                                itemCount = vibes.size,
                            ),
                            columns = GridCells.Fixed(2),
                            contentPadding = PaddingValues(14.dp),
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                            verticalArrangement = Arrangement.spacedBy(10.dp),
                            modifier = Modifier.fillMaxSize(),
                        ) {
                            items(vibes.size) { idx ->
                                val (title, sub, meta) = vibes[idx]
                                val (tintColor, key) = meta
                                val bgAvatar = poolAvatars.getOrNull(idx % poolAvatars.size.coerceAtLeast(1)).orEmpty()
                                Box(
                                    modifier = Modifier
                                        .aspectRatio(0.84f)
                                        .clip(RoundedCornerShape(16.dp))
                                        .background(Color(0xFF1A1D26))
                                        .clickable {
                                            when (key) {
                                                "__DISCOVER__" -> discoverNearby()
                                                "__ALL__" -> {
                                                    exploreFilter = null
                                                    bottomTab = 0
                                                }
                                                else -> {
                                                    exploreFilter = key.ifBlank { null }
                                                    bottomTab = 0
                                                }
                                            }
                                        },
                                ) {
                                    if (bgAvatar.isNotBlank()) {
                                        AsyncImage(
                                            model = api.resolveThumbUrl(bgAvatar, 360),
                                            contentDescription = null,
                                            contentScale = ContentScale.Crop,
                                            modifier = Modifier
                                                .fillMaxSize()
                                                .graphicsLayer(scaleX = 1.12f, scaleY = 1.12f),
                                        )
                                    }
                                    // Editorial color-graded vignette scrim
                                    Box(
                                        modifier = Modifier
                                            .fillMaxSize()
                                            .background(
                                                Brush.verticalGradient(
                                                    listOf(tintColor.copy(alpha = 0.45f), Color.Black.copy(alpha = 0.84f)),
                                                ),
                                            ),
                                    )
                                    Surface(
                                        color = Color.Black.copy(alpha = 0.52f),
                                        shape = RoundedCornerShape(99.dp),
                                        modifier = Modifier.align(Alignment.TopStart).padding(10.dp),
                                    ) {
                                        Row(
                                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(5.dp),
                                        ) {
                                            Box(Modifier.size(6.dp).clip(CircleShape).background(Color(0xFF22C55E)))
                                            Text(sub.substringBefore(" ·"), color = Color.White, fontSize = 10.sp, fontWeight = FontWeight.SemiBold)
                                        }
                                    }
                                    Column(
                                        modifier = Modifier.align(Alignment.BottomStart).padding(13.dp),
                                        verticalArrangement = Arrangement.spacedBy(3.dp),
                                    ) {
                                        Text(title, color = Color.White, fontWeight = FontWeight.ExtraBold, fontSize = 17.sp)
                                        Text(sub.substringAfter(" · ", sub), color = Color.White.copy(alpha = 0.82f), fontSize = 11.5.sp)
                                    }
                                }
                            }
                        }
                    }

                    2 -> {
                        // TAB 2: TINDER GOLD "LIKES YOU" GRID
                        Column(modifier = Modifier.fillMaxSize().padding(horizontal = 14.dp)) {
                            Column(
                                modifier = Modifier.fillMaxWidth().padding(vertical = 12.dp),
                                horizontalAlignment = Alignment.CenterHorizontally,
                                verticalArrangement = Arrangement.spacedBy(3.dp),
                            ) {
                                Text("${deck.size} 个赞", color = Color.White, fontWeight = FontWeight.ExtraBold, fontSize = 19.sp)
                                Text("这些人赞了你，点开看看", color = TinderMuted, fontSize = 13.sp)
                            }
                            LazyVerticalGrid(
                                state = org.tokyophone.ui.components.rememberPersistedLazyGridState(
                                    api = api,
                                    scrollKey = "dating:likes_you",
                                    itemCount = deck.size,
                                ),
                                columns = GridCells.Fixed(2),
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                                verticalArrangement = Arrangement.spacedBy(10.dp),
                                contentPadding = PaddingValues(bottom = 16.dp),
                                modifier = Modifier.weight(1f),
                            ) {
                                items(deck, key = { "gold_${it.id}" }) { c ->
                                    Box(
                                        modifier = Modifier
                                            .aspectRatio(0.75f)
                                            .clip(RoundedCornerShape(14.dp))
                                            .background(Color(0xFF1B1E27))
                                            .clickable { fullProfileChar = c },
                                    ) {
                                        AsyncImage(
                                            model = api.resolveThumbUrl(c.avatarUrl, 480),
                                            contentDescription = c.name,
                                            contentScale = ContentScale.Crop,
                                            modifier = Modifier.fillMaxSize(),
                                        )
                                        Box(
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .fillMaxHeight(0.42f)
                                                .align(Alignment.BottomCenter)
                                                .background(Brush.verticalGradient(listOf(Color.Transparent, Color.Black.copy(alpha = 0.9f)))),
                                        )
                                        Column(modifier = Modifier.align(Alignment.BottomStart).padding(10.dp)) {
                                            Text("${c.name} ${c.age}", color = Color.White, fontWeight = FontWeight.Bold, fontSize = 15.sp)
                                            Text("${c.tokyoWard} · ${c.datingDistanceKm}km", color = Color(0xFFD1D5DB), fontSize = 11.sp)
                                        }
                                    }
                                }
                            }
                        }
                    }

                    else -> {
                        // Matches and messages
                        var matchQuery by remember { mutableStateOf("") }
                        val shown = matches.filter { matchQuery.isBlank() || it.name.contains(matchQuery.trim(), ignoreCase = true) }
                        val previewByCharId = remember(datingChats) { datingChats.associateBy { it.character.id } }
                        val chatShown = remember(shown, previewByCharId) {
                            shown.withIndex().sortedWith(
                                compareByDescending<IndexedValue<CharacterProfile>> { (_, m) ->
                                    val lm = previewByCharId[m.id]?.lastMessage
                                    when {
                                        lm == null -> 0L
                                        lm.createdAt > 0L -> lm.createdAt
                                        else -> lm.worldTimeMs
                                    }
                                }.thenBy { it.index }
                            ).map { it.value }
                        }
                        LazyColumn(
                            state = org.tokyophone.ui.components.rememberPersistedLazyListState(
                                api = api,
                                scrollKey = "dating:matches",
                                itemCount = shown.size + 3,
                            ),
                            modifier = Modifier.fillMaxSize(),
                            contentPadding = PaddingValues(vertical = 6.dp),
                        ) {
                            item { TinderSearchField(matchQuery, { matchQuery = it }, "搜索 ${matches.size} 个配对") }
                            item {
                                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                                    Text(
                                        "新配对",
                                        color = Color.White,
                                        fontWeight = FontWeight.ExtraBold,
                                        fontSize = 15.sp,
                                        modifier = Modifier.padding(start = 16.dp, top = 16.dp),
                                    )
                                    if (matches.isEmpty()) {
                                        Text("还没有配对，去首页滑一滑。", color = TinderMuted, fontSize = 13.sp, modifier = Modifier.padding(horizontal = 16.dp))
                                    } else {
                                        LazyRow(
                                            state = org.tokyophone.ui.components.rememberPersistedLazyListState(
                                                api = api,
                                                scrollKey = "dating:matches_row",
                                                itemCount = shown.size,
                                            ),
                                            contentPadding = PaddingValues(horizontal = 16.dp),
                                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                                        ) {
                                            items(shown, key = { "m_row_${it.id}" }) { m ->
                                                Column(modifier = Modifier.width(96.dp).clickable {
                                                    dmTargetCharId = m.id
                                                    dmOpen = true
                                                }) {
                                                    AsyncImage(
                                                        model = api.resolveThumbUrl(m.avatarUrl, 360),
                                                        contentDescription = m.name,
                                                        contentScale = ContentScale.Crop,
                                                        modifier = Modifier.fillMaxWidth().height(128.dp)
                                                            .clip(RoundedCornerShape(10.dp)).background(TinderSurface),
                                                    )
                                                    Text(
                                                        m.name,
                                                        color = Color.White,
                                                        fontSize = 13.sp,
                                                        fontWeight = FontWeight.Bold,
                                                        maxLines = 1,
                                                        overflow = TextOverflow.Ellipsis,
                                                        modifier = Modifier.padding(top = 6.dp),
                                                    )
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                            item {
                                Text(
                                    "消息",
                                    color = Color.White,
                                    fontWeight = FontWeight.ExtraBold,
                                    fontSize = 15.sp,
                                    modifier = Modifier.padding(start = 16.dp, top = 20.dp, bottom = 4.dp),
                                )
                            }
                            items(chatShown, key = { "m_chat_${it.id}" }) { m ->
                                val preview = previewByCharId[m.id]
                                val subLine = when {
                                    preview?.lastMessage?.platformCard != null -> "[名片] ${preview.lastMessage.platformCard.title}"
                                    !preview?.lastMessage?.content.isNullOrBlank() -> preview!!.lastMessage!!.content
                                    preview?.lastMessage != null -> "[照片]"
                                    else -> "配对成功，点击开始 Tinder 私聊"
                                }
                                Row(
                                    modifier = Modifier.fillMaxWidth().clickable {
                                        dmTargetCharId = m.id
                                        dmOpen = true
                                    }
                                        .padding(horizontal = 16.dp, vertical = 9.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(14.dp),
                                ) {
                                    CharacterAvatar(m.name, m.avatarUrl, api, size = 64.dp)
                                    Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                            Text(m.name, color = Color.White, fontWeight = FontWeight.Bold, fontSize = 16.sp)
                                            if (m.lineUnlocked) {
                                                Surface(color = AppColors.LineGreen.copy(alpha = 0.16f), shape = RoundedCornerShape(4.dp)) {
                                                    Text("已加LINE", color = AppColors.LineGreen, fontSize = 9.5.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(horizontal = 5.dp, vertical = 1.dp))
                                                }
                                            }
                                        }
                                        Text(subLine, color = TinderMuted, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                    }
                                    Column(
                                        horizontalAlignment = Alignment.End,
                                        verticalArrangement = Arrangement.spacedBy(5.dp),
                                    ) {
                                        preview?.lastMessage?.let { lm ->
                                            val timeLabel = org.tokyophone.ui.components.formatWorldClockHm(lm.worldTimeMs, lm.createdAt)
                                            if (timeLabel.isNotBlank()) {
                                                Text(timeLabel, color = TinderMuted, fontSize = 11.5.sp)
                                            }
                                        }
                                        if ((preview?.unreadCount ?: 0) > 0) {
                                            Box(
                                                modifier = Modifier.defaultMinSize(minWidth = 20.dp, minHeight = 20.dp).clip(CircleShape).background(AppColors.SparkPink).padding(horizontal = 6.dp),
                                                contentAlignment = Alignment.Center,
                                            ) {
                                                Text(preview!!.unreadCount.toString(), color = Color.White, fontSize = 11.sp, fontWeight = FontWeight.Bold)
                                            }
                                        }
                                    }
                                }
                                HorizontalDivider(color = Color(0xFF242A33), thickness = 0.5.dp, modifier = Modifier.padding(start = 94.dp))
                            }
                        }
                    }
                }
            }

            HorizontalDivider(color = Color(0xFF242A33), thickness = 0.5.dp)
            Row(modifier = Modifier.fillMaxWidth().height(56.dp).background(TinderBg)) {
                TinderTab("首页", bottomTab == 0, { bottomTab = 0 }) { tint ->
                    SparkFlameGlyph(color = tint, modifier = Modifier.size(24.dp))
                }
                TinderTab("探索", bottomTab == 1, { bottomTab = 1 }) { tint ->
                    Icon(Icons.Filled.GridView, contentDescription = null, tint = tint)
                }
                TinderTab("喜欢", bottomTab == 2, { bottomTab = 2 }, Color(0xFFF5B83D)) { tint ->
                    Icon(Icons.Filled.Favorite, contentDescription = null, tint = tint)
                }
                TinderTab("聊天", bottomTab == 3, { bottomTab = 3 }) { tint ->
                    Icon(Icons.AutoMirrored.Filled.Chat, contentDescription = null, tint = tint)
                }
            }
            PhoneHomeGesturePill(lightTheme = false, onGoHome = onBackHome)
        }

        matchedPair?.let { (char, opener) ->
            TinderMatchScreen(
                char = char,
                opener = opener.firstOrNull().orEmpty(),
                api = api,
                onSend = { text ->
                    matchedPair = null
                    val sk = api.chatSessionKey("dating", char.id)
                    if (text.isNotBlank()) api.setLineDraft(sk, text)
                    dmTargetCharId = char.id
                    dmOpen = true
                },
                onClose = { matchedPair = null },
            )
        }

        if (dmOpen) {
            PlatformDmOverlay(
                baseChannel = "dating",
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
}

@Composable
private fun TinderInfoLine(icon: androidx.compose.ui.graphics.vector.ImageVector, text: String) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Icon(icon, contentDescription = null, tint = Color(0xFF9CA3AF), modifier = Modifier.size(17.dp))
        Text(text, color = Color(0xFFD1D5DB), fontSize = 13.5.sp)
    }
}

@Composable
private fun TinderRadarPulse(label: String) {
    val inf = rememberInfiniteTransition(label = "tinder_radar")
    val ringScale by inf.animateFloat(
        initialValue = 0.6f,
        targetValue = 1.75f,
        animationSpec = infiniteRepeatable(tween(1500, easing = FastOutSlowInEasing), RepeatMode.Restart),
        label = "scale",
    )
    val ringAlpha by inf.animateFloat(
        initialValue = 0.55f,
        targetValue = 0f,
        animationSpec = infiniteRepeatable(tween(1500, easing = FastOutSlowInEasing), RepeatMode.Restart),
        label = "alpha",
    )
    Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(18.dp)) {
        Box(modifier = Modifier.size(110.dp), contentAlignment = Alignment.Center) {
            Box(
                modifier = Modifier
                    .size(72.dp)
                    .graphicsLayer(scaleX = ringScale, scaleY = ringScale, alpha = ringAlpha)
                    .clip(CircleShape)
                    .border(2.dp, AppColors.SparkPink, CircleShape)
                    .background(AppColors.SparkPink.copy(alpha = 0.25f)),
            )
            Box(
                modifier = Modifier
                    .size(62.dp)
                    .clip(CircleShape)
                    .background(Brush.linearGradient(listOf(Color(0xFFFF6B5B), Color(0xFFFD297B)))),
                contentAlignment = Alignment.Center,
            ) {
                SparkFlameGlyph(color = Color.White, modifier = Modifier.size(30.dp))
            }
        }
        Text(label, color = Color(0xFF9CA3AF), fontSize = 13.5.sp)
    }
}

@Composable
private fun TinderActionCircle(
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    tint: Color,
    size: androidx.compose.ui.unit.Dp,
    onClick: () -> Unit,
) {
    Box(
        modifier = Modifier.size(size).clip(CircleShape).background(TinderSurface).clickable(onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Icon(icon, contentDescription = null, tint = tint, modifier = Modifier.size(size * 0.5f))
    }
}

private val TinderBg = Color(0xFF111418)
private val TinderSurface = Color(0xFF21262E)
private val TinderMuted = Color(0xFFA9AFBA)
private val TinderVerified = Color(0xFF1E9BFF)

@Composable
private fun TinderHeaderIcon(icon: androidx.compose.ui.graphics.vector.ImageVector, label: String, onClick: () -> Unit) {
    Box(
        modifier = Modifier.size(44.dp).clip(CircleShape).clickable(onClickLabel = label, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Icon(icon, contentDescription = label, tint = TinderMuted, modifier = Modifier.size(24.dp))
    }
}

@Composable
private fun TinderModeChip(label: String, selected: Boolean, onClick: () -> Unit) {
    Box(
        modifier = Modifier.height(32.dp).clip(CircleShape)
            .background(if (selected) TinderSurface else Color.Transparent)
            .clickable(onClick = onClick).padding(horizontal = 14.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            label,
            color = if (selected) Color.White else TinderMuted,
            fontSize = 14.sp,
            fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium,
        )
    }
}

@Composable
private fun TinderWideButton(label: String, filled: Boolean, onClick: () -> Unit) {
    Box(
        modifier = Modifier.fillMaxWidth().height(48.dp).clip(CircleShape)
            .then(
                if (filled) Modifier.background(Brush.horizontalGradient(listOf(Color(0xFFFD297B), Color(0xFFFF655B))))
                else Modifier.border(1.dp, Color(0xFF4A515E), CircleShape),
            )
            .clickable(onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Text(label, color = Color.White, fontSize = 15.sp, fontWeight = FontWeight.Bold)
    }
}

@Composable
private fun TinderCardFact(icon: androidx.compose.ui.graphics.vector.ImageVector, text: String) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        Icon(icon, contentDescription = null, tint = Color.White, modifier = Modifier.size(16.dp))
        Text(text, color = Color.White, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

@Composable
private fun TinderCard(
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    title: String,
    content: @Composable ColumnScope.() -> Unit,
) {
    Column(
        modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(TinderSurface).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Icon(icon, contentDescription = null, tint = TinderMuted, modifier = Modifier.size(17.dp))
            Text(title, color = TinderMuted, fontSize = 13.sp, fontWeight = FontWeight.Bold)
        }
        content()
    }
}

@Composable
private fun TinderChip(text: String, background: Color = Color(0xFF323844)) {
    Text(
        text,
        color = Color.White,
        fontSize = 13.sp,
        maxLines = 1,
        softWrap = false,
        modifier = Modifier.clip(CircleShape).background(background).padding(horizontal = 12.dp, vertical = 6.dp),
    )
}

@Composable
private fun TinderSearchField(value: String, onValueChange: (String) -> Unit, placeholder: String) {
    Row(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp).height(42.dp)
            .clip(RoundedCornerShape(10.dp)).background(TinderSurface).padding(horizontal = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Icon(Icons.Default.Search, contentDescription = null, tint = AppColors.SparkPink, modifier = Modifier.size(20.dp))
        BasicTextField(
            value = value,
            onValueChange = onValueChange,
            singleLine = true,
            cursorBrush = SolidColor(AppColors.SparkPink),
            textStyle = LocalTextStyle.current.copy(color = Color.White, fontSize = 15.sp),
            decorationBox = { inner ->
                Box {
                    if (value.isEmpty()) Text(placeholder, color = TinderMuted, fontSize = 15.sp)
                    inner()
                }
            },
            modifier = Modifier.weight(1f),
        )
    }
}

@Composable
private fun RowScope.TinderTab(
    label: String,
    selected: Boolean,
    onClick: () -> Unit,
    selectedColor: Color = AppColors.SparkPink,
    icon: @Composable (Color) -> Unit,
) {
    val tint = if (selected) selectedColor else Color(0xFF7C8591)
    Column(
        modifier = Modifier.weight(1f).fillMaxHeight().clickable(onClickLabel = label, onClick = onClick),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Box(Modifier.size(26.dp), contentAlignment = Alignment.Center) { icon(tint) }
        Text(label, color = tint, fontSize = 10.sp, fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium)
    }
}

@Composable
private fun TinderMatchScreen(
    char: CharacterProfile,
    opener: String,
    api: ApiClient,
    onSend: (String) -> Unit,
    onClose: () -> Unit,
) {
    var message by remember { mutableStateOf("") }
    Box(
        modifier = Modifier.fillMaxSize()
            .background(Brush.verticalGradient(listOf(Color(0xF5111418), Color(0xF55C102F))))
            .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) {}
            .imePadding(),
    ) {
        Box(Modifier.align(Alignment.TopEnd).padding(8.dp)) { TinderHeaderIcon(Icons.Default.Close, "关闭", onClose) }
        Column(
            modifier = Modifier.align(Alignment.Center).fillMaxWidth().padding(horizontal = 28.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(18.dp),
        ) {
            Text(
                "It's a Match!",
                color = AppColors.SparkLike,
                fontSize = 44.sp,
                fontWeight = FontWeight.Black,
                fontStyle = FontStyle.Italic,
            )
            Text("你和 ${char.name} 互相喜欢了", color = Color.White, fontSize = 15.sp)
            Box(Modifier.fillMaxWidth().height(150.dp)) {
                Box(
                    Modifier.align(Alignment.Center).offset(x = (-56).dp).size(136.dp).clip(CircleShape)
                        .border(3.dp, Color.White, CircleShape).background(TinderSurface),
                    contentAlignment = Alignment.Center,
                ) { Text("你", color = Color.White, fontSize = 40.sp, fontWeight = FontWeight.Bold) }
                Box(Modifier.align(Alignment.Center).offset(x = 56.dp)) {
                    CharacterAvatar(char.name, char.avatarUrl, api, size = 136.dp, borderColor = Color.White)
                }
            }
            if (opener.isNotEmpty()) {
                Text(
                    opener,
                    color = Color.White,
                    fontSize = 14.sp,
                    modifier = Modifier.clip(RoundedCornerShape(18.dp)).background(TinderSurface)
                        .padding(horizontal = 16.dp, vertical = 11.dp),
                )
            }
            // The conversation carries on in LINE; anything typed here becomes the draft there.
            Row(
                modifier = Modifier.fillMaxWidth().height(50.dp).clip(CircleShape).background(Color.White)
                    .padding(start = 18.dp, end = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                BasicTextField(
                    value = message,
                    onValueChange = { message = it },
                    singleLine = true,
                    textStyle = LocalTextStyle.current.copy(color = Color(0xFF111418), fontSize = 15.sp),
                    decorationBox = { inner ->
                        Box {
                            if (message.isEmpty()) Text("说点什么吧", color = Color(0xFF7C8591), fontSize = 15.sp)
                            inner()
                        }
                    },
                    modifier = Modifier.weight(1f),
                )
                Text(
                    if (message.isBlank()) "去聊天" else "发送",
                    color = AppColors.SparkPink,
                    fontSize = 15.sp,
                    fontWeight = FontWeight.ExtraBold,
                    modifier = Modifier.clickable { onSend(message.trim()) }.padding(10.dp),
                )
            }
            Text(
                "继续滑动",
                color = TinderMuted,
                fontSize = 14.sp,
                modifier = Modifier.clickable(onClick = onClose).padding(8.dp),
            )
        }
    }
}