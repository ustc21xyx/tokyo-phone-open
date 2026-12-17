package org.tokyophone.ui.screens

import org.tokyophone.platform.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ReceiptLong
import androidx.compose.material.icons.automirrored.outlined.EventNote
import androidx.compose.material.icons.automirrored.filled.ArrowBack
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
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.foundation.lazy.grid.itemsIndexed
import androidx.compose.ui.text.font.FontStyle
import org.tokyophone.ui.components.AsyncImage
import kotlinx.coroutines.launch
import org.tokyophone.data.ApiClient
import org.tokyophone.model.CharacterProfile
import org.tokyophone.model.VelvetBooking
import org.tokyophone.model.matchesStudioSearch
import org.tokyophone.ui.components.CharacterAvatar
import org.tokyophone.ui.components.DeliberatePullRefreshBox
import org.tokyophone.ui.components.PhoneHomeGesturePill
import org.tokyophone.ui.components.PlatformDmIconBadge
import org.tokyophone.ui.components.PlatformDmOverlay
import org.tokyophone.ui.components.formatJpy
import org.tokyophone.ui.components.formatWorldFeedTimestamp
import org.tokyophone.ui.theme.AppColors

/**
 * Open, neutral Tokyo private paid-appointment & dispatch platform (Velvet):
 * - Continuous, tierless spectrum: pricing, positioning badges, and service tags come organically from each character
 * - Pure duration options (60/90/120/180min/Overnight) + character-driven preference tags & free-text custom requests
 * - Venue-neutral checkout (apartment / love hotel / business hotel / suite) & private account wallet
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
fun VelvetScreen(
    api: ApiClient,
    onBackHome: () -> Unit,
    onOpenLineChat: (String) -> Unit,
    onOpenOfflineBooking: (VelvetBooking) -> Unit = {},
    onOpenCreatorProfile: (String) -> Unit = {},
    onOpenPlatform: (String, String, String) -> Unit = { _, _, _ -> },
    onOpenImage: (String, String) -> Unit,
    onToast: (String, String) -> Unit,
) {
    val scope = rememberCoroutineScope()
    var bottomTab by remember { mutableIntStateOf((api.getUiState("velvet:tab", "0").toIntOrNull() ?: 0).coerceIn(0, 3)) }
    val quickFilters = listOf("全部", "价格↑", "价格↓", "新宿", "涩谷", "池袋", "港区", "银座", "F杯以上", "混血/外籍")
    var selectedFilter by remember { mutableStateOf(api.getUiState("velvet:filter", "全部")) }
    var searchQuery by remember { mutableStateOf(api.getUiState("velvet:search", "")) }
    LaunchedEffect(bottomTab) { api.setUiState("velvet:tab", bottomTab.toString()) }
    LaunchedEffect(selectedFilter) { api.setUiState("velvet:filter", selectedFilter) }
    LaunchedEffect(searchQuery) { api.setUiState("velvet:search", searchQuery) }

    val dataRev by api.dataVersion.collectAsState()
    var dmOpen by remember { mutableStateOf(false) }
    var dmTargetCharId by remember { mutableStateOf<String?>(null) }
    val velvetUnreadCount = remember(dataRev) {
        (api.cachedChannelChats["velvet"] ?: emptyList()).sumOf { it.unreadCount }
    }
    LaunchedEffect(Unit) {
        runCatching { api.getChannelChats("velvet") }
    }
    val isPullRefreshing by api.activeVelvetRefreshing.collectAsState()
    val initialVelvet = remember { api.cachedVelvetList }
    var escorts by remember { mutableStateOf(initialVelvet?.first ?: emptyList()) }
    var bookings by remember { mutableStateOf(initialVelvet?.second ?: emptyList()) }
    var savedAddresses by remember { mutableStateOf(api.cachedVelvetAddresses) }
    var editingAddressIndex by remember { mutableStateOf<Int?>(null) } // null = closed, -1 = add new, >=0 = edit idx
    var addressDraft by remember { mutableStateOf("") }
    var savingAddresses by remember { mutableStateOf(false) }
    var loading by remember { mutableStateOf(initialVelvet == null) }
    var pullSpinner by remember { mutableStateOf(false) }

    val filteredEscorts = remember(escorts, selectedFilter, searchQuery) {
        val base = when (selectedFilter) {
            "全部", "即刻可约" -> escorts
            "价格↑" -> escorts.sortedBy { it.velvetRateJpy }
            "价格↓" -> escorts.sortedByDescending { it.velvetRateJpy }
            "F杯以上" -> escorts.filter { it.cupSize.firstOrNull()?.let { ch -> ch >= 'F' } == true }
            "混血/外籍", "外籍混血" -> escorts.filter { !it.nationality.startsWith("日本") }
            else -> escorts.filter { it.tokyoWard.contains(selectedFilter) }.ifEmpty { escorts }
        }
        val q = searchQuery.trim()
        if (q.isEmpty()) {
            base
        } else {
            val qLow = q.lowercase()
            base.filter { e ->
                val vHay = "${e.velvetTier} ${e.velvetTags.joinToString(" ")} ${e.creatorNiche} ${e.bodyNotes}".lowercase()
                vHay.contains(qLow) || e.matchesStudioSearch(q)
            }
        }
    }
    val gridScrollKey = if (searchQuery.isBlank()) "velvet:grid:$selectedFilter" else "velvet:grid:$selectedFilter:q:${searchQuery.trim()}"
    val gridState = org.tokyophone.ui.components.rememberPersistedLazyGridState(
        api = api,
        scrollKey = gridScrollKey,
        itemCount = filteredEscorts.size,
    )

    LaunchedEffect(dataRev) {
        api.cachedVelvetList?.let { (e, b) ->
            escorts = e
            bookings = b
        }
        if (api.cachedVelvetAddresses.isNotEmpty()) savedAddresses = api.cachedVelvetAddresses
    }

    // Full-screen Cast Detail & Checkout state
    var detailChar by remember { mutableStateOf<CharacterProfile?>(null) }
    var selectedCourseIdx by remember { mutableIntStateOf(1) } // 0=60m, 1=90m(1.0x), 2=120m, 3=180m, 4=Overnight
    var selectedAddons by remember { mutableStateOf<Set<String>>(emptySet()) }
    var hotelLocation by remember { mutableStateOf(api.cachedVelvetAddresses.firstOrNull() ?: "自家公寓（按定位上门）") }
    var specialNotes by remember { mutableStateOf("") }
    var showCheckoutConfirm by remember { mutableStateOf(false) }
    var submitting by remember { mutableStateOf(false) }

    val courses = listOf(
        Triple("60min 短钟速约", 1, 0.75),
        Triple("90min 标准约见", 2, 1.0),
        Triple("120min 宽裕畅玩", 2, 1.35),
        Triple("180min 深度长钟", 3, 1.9),
        Triple("Overnight 包夜留宿", 8, 3.0),
    )

    fun persistAddresses(nextList: List<String>, toastMsg: String) {
        val clean = nextList.map { it.trim() }.filter { it.isNotEmpty() }.distinct()
        if (clean.isEmpty()) {
            onToast("常用地址", "至少保留 1 个常用见面地址")
            return
        }
        savingAddresses = true
        scope.launch {
            runCatching {
                savedAddresses = api.saveVelvetAddresses(clean)
                hotelLocation = savedAddresses.firstOrNull() ?: hotelLocation
                onToast("VELVET", toastMsg)
            }.onFailure {
                onToast("保存失败", it.message ?: "请稍后重试")
            }
            savingAddresses = false
        }
    }

    fun reload() {
        scope.launch {
            runCatching {
                val (e, b) = api.getVelvetList("全部")
                escorts = e
                bookings = b
                if (api.cachedVelvetAddresses.isNotEmpty()) {
                    savedAddresses = api.cachedVelvetAddresses
                    if (hotelLocation.isBlank()) hotelLocation = savedAddresses.first()
                }
            }.onFailure {
                if (it is kotlinx.coroutines.CancellationException) throw it
                onToast("VELVET", "排班加载失败")
            }
            loading = false
        }
    }

    fun pullRefreshRoster() {
        pullSpinner = true
        api.saveUiScrollPosition(gridScrollKey, 0, 0)
        scope.launch {
            kotlinx.coroutines.delay(760)
            pullSpinner = false
            gridState.scrollToItem(0)
        }
        val wardHint = if (selectedFilter in listOf("新宿", "涩谷", "池袋", "港区", "银座")) selectedFilter else ""
        api.refreshVelvetInBackground(wardHint = wardHint, query = searchQuery.trim())
    }

    LaunchedEffect(isPullRefreshing) {
        if (isPullRefreshing && !gridState.isScrollInProgress) gridState.scrollToItem(0)
    }

    LaunchedEffect(Unit) { reload() }

    BackHandler(enabled = showCheckoutConfirm || detailChar != null || searchQuery.isNotBlank() || bottomTab != 0) {
        when {
            showCheckoutConfirm -> if (!submitting) showCheckoutConfirm = false
            detailChar != null -> detailChar = null
            searchQuery.isNotBlank() -> searchQuery = ""
            else -> bottomTab = 0
        }
    }

    if (dmOpen) {
        PlatformDmOverlay(
            baseChannel = "velvet",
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

    // ═══ FULL-SCREEN DETAIL & BOOKING PAGE ═══
    detailChar?.let { c ->
        val safeCourseIdx = selectedCourseIdx.coerceIn(0, courses.lastIndex)
        val (courseName, courseHours, courseMul) = courses[safeCourseIdx]
        val basePrice = (c.velvetRateJpy * courseMul).toInt()
        val totalJpy = basePrice
        val preferenceChips = remember(c.id, c.velvetTags, c.nsfwPreferences.fetishTags) {
            (c.velvetTags + c.nsfwPreferences.fetishTags.take(3) + listOf("日常便服", "指定制服/扮演", "丝袜美足", "情趣内衣"))
                .map { it.trim() }
                .filter { it.isNotEmpty() }
                .distinct()
                .take(10)
        }

        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(Color(0xFF000000))
                .statusBarsPadding(),
        ) {
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .verticalScroll(rememberScrollState())
                    .padding(bottom = 110.dp),
            ) {
                // Full-Bleed Portrait Hero
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .aspectRatio(0.76f)
                        .clickable {
                            if (c.avatarUrl.isNotBlank()) onOpenImage(api.resolveMediaUrl(c.avatarUrl), "${c.name} · ${c.bodySummary}")
                        },
                ) {
                    AsyncImage(
                        model = api.resolveMediaUrl(c.avatarUrl),
                        contentDescription = c.name,
                        contentScale = ContentScale.Crop,
                        modifier = Modifier.fillMaxSize(),
                    )
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .fillMaxHeight(0.45f)
                            .align(Alignment.BottomCenter)
                            .background(Brush.verticalGradient(listOf(Color.Transparent, Color(0xFA000000)))),
                    )

                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(12.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        IconButton(
                            onClick = { detailChar = null },
                            modifier = Modifier.size(38.dp).clip(CircleShape).background(Color.Black.copy(alpha = 0.55f)),
                        ) {
                            Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "返回", tint = Color.White, modifier = Modifier.size(20.dp))
                        }
                        Surface(
                            color = Color.Black.copy(alpha = 0.65f),
                            shape = RoundedCornerShape(99.dp),
                            border = BorderStroke(0.5.dp, Color(0xFF38383A)),
                        ) {
                            Text(
                                if (c.velvetTier.isNotBlank()) "${c.velvetTier} · 即刻可约" else "在线 · 即刻可约",
                                color = AppColors.VelvetGoldSoft,
                                fontSize = 11.sp,
                                fontWeight = FontWeight.SemiBold,
                                modifier = Modifier.padding(horizontal = 11.dp, vertical = 5.dp),
                            )
                        }
                    }

                    Column(
                        modifier = Modifier
                            .align(Alignment.BottomStart)
                            .padding(horizontal = 18.dp, vertical = 14.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text(c.name, color = Color.White, fontWeight = FontWeight.Bold, fontSize = 24.sp)
                            Text("${c.age}岁 · ${c.nationality}", color = AppColors.VelvetGoldSoft, fontSize = 14.sp)
                        }
                        Text(
                            "T${c.heightCm} · ${c.cupSize}(${c.bustCm}-${c.waistCm}-${c.hipCm}) · ${c.weightKg}kg · ${c.tokyoWard}",
                            color = Color(0xFFE8588C),
                            fontSize = 13.sp,
                            fontWeight = FontWeight.Medium,
                        )
                    }
                }

                Column(
                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 10.dp),
                    verticalArrangement = Arrangement.spacedBy(14.dp),
                ) {
                    // Authentic Japanese Spec Grid
                    Surface(
                        color = Color(0xFF000000),
                        shape = RoundedCornerShape(14.dp),
                        border = BorderStroke(0.5.dp, Color(0xFF38383A)),
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth().padding(vertical = 12.dp),
                            horizontalArrangement = Arrangement.SpaceEvenly,
                        ) {
                            VelvetSpecCell("身高", "${c.heightCm}cm")
                            VelvetSpecCell("罩杯", "${c.cupSize} cup")
                            VelvetSpecCell("三围", "${c.bustCm}/${c.waistCm}/${c.hipCm}")
                            VelvetSpecCell("评分", "4.98 ★")
                        }
                    }

                    // Bio & Private Style
                    Surface(
                        color = Color(0xFF000000),
                        shape = RoundedCornerShape(14.dp),
                    ) {
                        Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text("个人介绍与接单说明", color = AppColors.VelvetGoldSoft, fontWeight = FontWeight.Bold, fontSize = 14.sp)
                            Text(c.publicPersona.ifBlank { c.occupation }, color = Color(0xFFC7C7CC), fontSize = 13.sp, lineHeight = 19.sp)
                            if (c.creatorNiche.isNotBlank()) {
                                Text("服务与尺度：${c.creatorNiche}", color = Color(0xFFD1D1D6), fontSize = 13.sp, lineHeight = 19.sp)
                            }
                            if (c.bodyNotes.isNotBlank()) {
                                Text("体态特征：${c.bodyNotes}", color = Color(0xFFAEAEB2), fontSize = 13.sp, lineHeight = 18.sp)
                            }
                            if (c.velvetTags.isNotEmpty()) {
                                FlowRow(
                                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                                    verticalArrangement = Arrangement.spacedBy(6.dp),
                                ) {
                                    c.velvetTags.forEach { tag ->
                                        Surface(color = Color(0xFF1C1C1E), shape = RoundedCornerShape(8.dp)) {
                                            Text(tag, color = AppColors.VelvetGoldSoft, fontSize = 12.sp, maxLines = 1, softWrap = false, modifier = Modifier.padding(horizontal = 9.dp, vertical = 4.dp))
                                        }
                                    }
                                }
                            }
                        }
                    }

                    // Pure Duration Selector
                    Surface(
                        color = Color(0xFF000000),
                        shape = RoundedCornerShape(14.dp),
                        border = BorderStroke(0.5.dp, Color(0xFF38383A)),
                    ) {
                        Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            Text("选择约见时长", color = AppColors.VelvetGoldSoft, fontWeight = FontWeight.Bold, fontSize = 14.sp)
                            courses.forEachIndexed { idx, (label, _, mul) ->
                                val sel = safeCourseIdx == idx
                                val price = (c.velvetRateJpy * mul).toInt()
                                Surface(
                                    color = if (sel) AppColors.VelvetGold.copy(alpha = 0.16f) else Color(0xFF1C1C1E),
                                    shape = RoundedCornerShape(12.dp),
                                    border = BorderStroke(1.dp, if (sel) AppColors.VelvetGold else Color(0xFF2C2C2E)),
                                    modifier = Modifier.fillMaxWidth().clickable { selectedCourseIdx = idx },
                                ) {
                                    Row(
                                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 11.dp),
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        Text(label, color = if (sel) Color.White else Color(0xFFC7C7CC), fontWeight = if (sel) FontWeight.Bold else FontWeight.Normal, fontSize = 14.sp)
                                        Text(formatJpy(price), color = AppColors.VelvetGoldSoft, fontWeight = FontWeight.Bold, fontSize = 14.sp)
                                    }
                                }
                            }
                        }
                    }

                    // Character-Driven Preference & Custom Request Tags (Zero Fixed Surcharges)
                    Surface(
                        color = Color(0xFF000000),
                        shape = RoundedCornerShape(14.dp),
                    ) {
                        Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text("偏好与定制标签（选填）", color = AppColors.VelvetGoldSoft, fontWeight = FontWeight.Bold, fontSize = 14.sp)
                                Text("点选下方偏好或下单时自由填写扮演/着装/玩法要求", color = AppColors.VelvetMuted, fontSize = 12.sp)
                            }
                            FlowRow(
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                                verticalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                preferenceChips.forEach { opt ->
                                    val on = selectedAddons.contains(opt)
                                    Surface(
                                        color = if (on) AppColors.VelvetGold else Color(0xFF1C1C1E),
                                        shape = RoundedCornerShape(99.dp),
                                        border = BorderStroke(0.7.dp, if (on) AppColors.VelvetGold else Color(0xFF38383A)),
                                        modifier = Modifier.clickable {
                                            selectedAddons = if (on) selectedAddons - opt else selectedAddons + opt
                                        },
                                    ) {
                                        Text(
                                            opt,
                                            color = if (on) Color.Black else Color(0xFFC7C7CC),
                                            fontSize = 12.sp,
                                            fontWeight = if (on) FontWeight.Bold else FontWeight.Normal,
                                            maxLines = 1,
                                            softWrap = false,
                                            modifier = Modifier.padding(horizontal = 11.dp, vertical = 6.dp),
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }

            // Sticky Luxury Booking Checkout Bar
            Surface(
                color = Color(0xFA000000),
                border = BorderStroke(0.5.dp, Color(0xFF38383A)),
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .fillMaxWidth(),
            ) {
                Column(modifier = Modifier.navigationBarsPadding()) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 16.dp, vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text("预估总计", color = AppColors.VelvetMuted, fontSize = 11.sp)
                            Text(formatJpy(totalJpy), color = AppColors.VelvetGoldSoft, fontWeight = FontWeight.Bold, fontSize = 18.sp)
                        }
                        OutlinedButton(
                            onClick = {
                                dmTargetCharId = c.id
                                dmOpen = true
                            },
                            border = BorderStroke(0.5.dp, Color(0xFF38383A)),
                            shape = RoundedCornerShape(99.dp),
                            contentPadding = PaddingValues(horizontal = 14.dp, vertical = 10.dp),
                        ) {
                            Icon(Icons.AutoMirrored.Filled.Chat, contentDescription = null, tint = AppColors.VelvetGoldSoft, modifier = Modifier.size(16.dp))
                            Spacer(Modifier.width(4.dp))
                            Text("先聊一下", color = AppColors.VelvetGoldSoft, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                        }
                        Button(
                            onClick = { showCheckoutConfirm = true },
                            colors = ButtonDefaults.buttonColors(containerColor = AppColors.VelvetGold, contentColor = Color.Black),
                            shape = RoundedCornerShape(99.dp),
                            contentPadding = PaddingValues(horizontal = 20.dp, vertical = 11.dp),
                        ) {
                            Text("确认下单", fontWeight = FontWeight.Bold, fontSize = 14.sp)
                        }
                    }
                }
            }
        }

        if (showCheckoutConfirm) {
            AlertDialog(
                onDismissRequest = { if (!submitting) showCheckoutConfirm = false },
                containerColor = Color(0xFF1C1C1E),
                title = { Text("确认预约 · ${c.name}", color = AppColors.VelvetGoldSoft, fontFamily = FontFamily.Serif, fontWeight = FontWeight.Bold) },
                text = {
                    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Text("时长：$courseName", color = Color.White, fontSize = 13.sp)
                        if (selectedAddons.isNotEmpty()) {
                            Text("偏好标签：${selectedAddons.joinToString("、")}", color = AppColors.VelvetGoldSoft, fontSize = 13.sp)
                        }
                        if (savedAddresses.isNotEmpty()) {
                            Row(
                                modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                savedAddresses.forEach { addr ->
                                    val selected = hotelLocation == addr
                                    Surface(
                                        color = if (selected) AppColors.VelvetGold.copy(alpha = 0.22f) else Color(0xFF1C1C1E),
                                        shape = RoundedCornerShape(12.dp),
                                        border = BorderStroke(0.7.dp, if (selected) AppColors.VelvetGold else Color(0xFF38383A)),
                                        modifier = Modifier.clickable { hotelLocation = addr },
                                    ) {
                                        Text(
                                            addr,
                                            color = if (selected) AppColors.VelvetGoldSoft else Color(0xFFC7C7CC),
                                            fontSize = 12.sp,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                            modifier = Modifier.widthIn(max = 180.dp).padding(horizontal = 9.dp, vertical = 5.dp),
                                        )
                                    }
                                }
                            }
                        }
                        OutlinedTextField(
                            value = hotelLocation,
                            onValueChange = { hotelLocation = it },
                            label = { Text("见面地点（公寓 / 情人旅馆 / 酒店均可）", fontSize = 12.sp) },
                            singleLine = true,
                            colors = OutlinedTextFieldDefaults.colors(
                                focusedBorderColor = AppColors.VelvetGold,
                                unfocusedBorderColor = Color(0xFF38383A),
                                focusedTextColor = Color.White,
                                unfocusedTextColor = Color.White,
                            ),
                        )
                        OutlinedTextField(
                            value = specialNotes,
                            onValueChange = { specialNotes = it },
                            label = { Text("定制扮演 / 着装 / 玩法要求（选填）", fontSize = 12.sp) },
                            colors = OutlinedTextFieldDefaults.colors(
                                focusedBorderColor = AppColors.VelvetGold,
                                unfocusedBorderColor = Color(0xFF38383A),
                                focusedTextColor = Color.White,
                                unfocusedTextColor = Color.White,
                            ),
                        )
                        Text("订单金额：${formatJpy(totalJpy)}", color = AppColors.VelvetGoldSoft, fontWeight = FontWeight.Bold, fontSize = 15.sp)
                    }
                },
                confirmButton = {
                    Button(
                        onClick = {
                            if (submitting) return@Button
                            submitting = true
                            val allNotes = listOfNotNull(
                                selectedAddons.takeIf { it.isNotEmpty() }?.joinToString("、")?.let { "偏好：$it" },
                                specialNotes.trim().ifBlank { null },
                            ).joinToString("；")
                            scope.launch {
                                runCatching {
                                    api.bookVelvet(
                                        charId = c.id,
                                        ward = c.tokyoWard,
                                        locationType = hotelLocation,
                                        hours = courseHours,
                                        packageName = courseName,
                                        notes = allNotes,
                                        totalJpy = totalJpy,
                                    )
                                    showCheckoutConfirm = false
                                    detailChar = null
                                    onToast("VELVET", "${c.name} 已接单并在 Velvet 私信发来确认")
                                    dmTargetCharId = c.id
                                    dmOpen = true
                                }.onFailure {
                                    onToast("VELVET", "预约失败，请重试")
                                }
                                submitting = false
                            }
                        },
                        enabled = !submitting,
                        colors = ButtonDefaults.buttonColors(containerColor = AppColors.VelvetGold, contentColor = Color.Black),
                    ) {
                        Text(if (submitting) "派单中…" else "确认预约", fontWeight = FontWeight.Bold)
                    }
                },
                dismissButton = {
                    TextButton(onClick = { showCheckoutConfirm = false }) {
                        Text("取消", color = AppColors.VelvetMuted)
                    }
                },
            )
        }
        return
    }

    // ═══ MAIN 4-TAB TOKYO VIP CONCIERGE SHELL ═══
    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(Color(0xFF000000))
            .statusBarsPadding(),
    ) {
        // Brand bar with the member badge.
        Row(
            modifier = Modifier.fillMaxWidth().background(Color(0xFF8E1745)).height(54.dp).padding(start = 16.dp, end = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Text(
                "Velvet",
                color = Color.White,
                fontFamily = FontFamily.Serif,
                fontStyle = FontStyle.Italic,
                fontWeight = FontWeight.Bold,
                fontSize = 24.sp,
            )
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                PlatformDmIconBadge(
                    unreadCount = velvetUnreadCount,
                    tint = Color.White,
                    badgeColor = AppColors.VelvetGold,
                    onClick = {
                        dmTargetCharId = null
                        dmOpen = true
                    },
                )
                Row(
                    modifier = Modifier.height(32.dp).clip(CircleShape).background(Color(0x33000000))
                        .clickable { bottomTab = 3 }.padding(horizontal = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                ) {
                    Icon(Icons.Default.Person, contentDescription = null, tint = Color(0xFFF1D58A), modifier = Modifier.size(15.dp))
                    Text("账户", color = Color.White, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                }
            }
        }

        Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
            when (bottomTab) {
                0 -> {
                    // TAB 0: 1:1 JAPANESE 2-COLUMN HIGH-DENSITY CAST BOARD
                    Column(modifier = Modifier.fillMaxSize()) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 14.dp, vertical = 6.dp)
                                .height(40.dp)
                                .clip(RoundedCornerShape(20.dp))
                                .background(Color(0xFF1C1C1E))
                                .border(0.6.dp, Color(0xFF38383A), RoundedCornerShape(20.dp))
                                .padding(start = 12.dp, end = 6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Icon(Icons.Default.Search, contentDescription = null, tint = AppColors.VelvetMuted, modifier = Modifier.size(18.dp))
                            androidx.compose.foundation.text.BasicTextField(
                                value = searchQuery,
                                onValueChange = { searchQuery = it },
                                singleLine = true,
                                cursorBrush = androidx.compose.ui.graphics.SolidColor(AppColors.VelvetGold),
                                textStyle = LocalTextStyle.current.copy(color = Color.White, fontSize = 13.5.sp),
                                keyboardOptions = androidx.compose.foundation.text.KeyboardOptions(
                                    imeAction = androidx.compose.ui.text.input.ImeAction.Search,
                                ),
                                keyboardActions = androidx.compose.foundation.text.KeyboardActions(
                                    onSearch = {
                                        if (searchQuery.isNotBlank() && !isPullRefreshing) {
                                            pullRefreshRoster()
                                        }
                                    },
                                ),
                                decorationBox = { inner ->
                                    Box {
                                        if (searchQuery.isEmpty()) {
                                            Text(
                                                "搜索姓名、街区、罩杯、职业、人妻或偏好…",
                                                color = AppColors.VelvetMuted,
                                                fontSize = 13.sp,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
                                            )
                                        }
                                        inner()
                                    }
                                },
                                modifier = Modifier.weight(1f),
                            )
                            if (searchQuery.isNotEmpty()) {
                                Icon(
                                    Icons.Default.Cancel,
                                    contentDescription = "清空",
                                    tint = AppColors.VelvetMuted,
                                    modifier = Modifier.size(17.dp).clickable { searchQuery = "" },
                                )
                            }
                            Surface(
                                color = if (isPullRefreshing) Color(0xFF2C2C2E) else AppColors.VelvetGold,
                                shape = CircleShape,
                                modifier = Modifier.clickable(enabled = !isPullRefreshing) { pullRefreshRoster() },
                            ) {
                                Text(
                                    if (isPullRefreshing) "物色中…" else if (searchQuery.isNotBlank()) "物色 2 人" else "刷 2 人",
                                    color = if (isPullRefreshing) AppColors.VelvetGoldSoft else Color.Black,
                                    fontSize = 11.5.sp,
                                    fontWeight = FontWeight.Bold,
                                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
                                )
                            }
                        }

                        LazyRow(
                            contentPadding = PaddingValues(horizontal = 14.dp, vertical = 4.dp),
                            horizontalArrangement = Arrangement.spacedBy(7.dp),
                        ) {
                            items(quickFilters) { f ->
                                val sel = selectedFilter == f
                                Text(
                                    f,
                                    color = if (sel) Color.White else Color(0xFFC7C7CC),
                                    fontSize = 13.sp,
                                    fontWeight = if (sel) FontWeight.Bold else FontWeight.Normal,
                                    modifier = Modifier.clip(CircleShape)
                                        .background(if (sel) AppColors.VelvetGold else Color(0xFF1C1C1E))
                                        .clickable { selectedFilter = f }
                                        .padding(horizontal = 14.dp, vertical = 8.dp),
                                )
                            }
                        }

                        Spacer(Modifier.height(6.dp))

                        DeliberatePullRefreshBox(
                            isRefreshing = pullSpinner,
                            onRefresh = { pullRefreshRoster() },
                            enabled = !isPullRefreshing,
                            accentColor = AppColors.VelvetGold,
                            lightTheme = false,
                            modifier = Modifier.weight(1f).fillMaxWidth(),
                        ) {
                            if (loading && escorts.isEmpty()) {
                                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                                    CircularProgressIndicator(color = AppColors.VelvetGold)
                                }
                            } else if (filteredEscorts.isEmpty() && !isPullRefreshing) {
                                Column(
                                    modifier = Modifier.fillMaxSize().padding(32.dp),
                                    verticalArrangement = Arrangement.Center,
                                    horizontalAlignment = Alignment.CenterHorizontally,
                                ) {
                                    Text(
                                        if (searchQuery.isNotBlank()) "当前列表暂无匹配「${searchQuery.trim()}」的人选"
                                        else "当前筛选下暂无挂牌人选",
                                        color = AppColors.VelvetMuted,
                                        fontSize = 14.sp,
                                    )
                                    Spacer(Modifier.height(14.dp))
                                    Button(
                                        onClick = { pullRefreshRoster() },
                                        colors = ButtonDefaults.buttonColors(containerColor = AppColors.VelvetGold, contentColor = Color.Black),
                                        shape = RoundedCornerShape(99.dp),
                                    ) {
                                        Text(
                                            if (searchQuery.isNotBlank()) "按「${searchQuery.trim().take(12)}」物色 2 位新人"
                                            else "立即刷新 2 位新挂牌人选",
                                            fontWeight = FontWeight.Bold,
                                            fontSize = 13.5.sp,
                                        )
                                    }
                                }
                            } else {
                                LazyVerticalGrid(
                                    state = gridState,
                                    columns = GridCells.Fixed(2),
                                    contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
                                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                                    verticalArrangement = Arrangement.spacedBy(12.dp),
                                    modifier = Modifier.fillMaxSize(),
                                ) {
                                    if (isPullRefreshing && !pullSpinner) {
                                        items(2, key = { idx -> "velvet_skeleton_$idx" }) { idx ->
                                            Box(
                                                modifier = Modifier
                                                    .aspectRatio(0.66f)
                                                    .clip(RoundedCornerShape(14.dp))
                                                    .background(Color(0xFF1C1C1E)),
                                                contentAlignment = Alignment.Center,
                                            ) {
                                                if (idx == 0) CircularProgressIndicator(color = AppColors.VelvetGold, strokeWidth = 2.dp, modifier = Modifier.size(22.dp))
                                            }
                                        }
                                    }
                                    itemsIndexed(filteredEscorts, key = { _, e -> e.id }) { index, e ->
                                        Column(
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .clip(RoundedCornerShape(12.dp))
                                                .background(Color(0xFF1C1C1E))
                                                .clickable {
                                                    detailChar = e
                                                    selectedCourseIdx = 1
                                                    selectedAddons = emptySet()
                                                    specialNotes = ""
                                                },
                                        ) {
                                            Box(modifier = Modifier.fillMaxWidth().aspectRatio(0.75f)) {
                                                AsyncImage(
                                                    model = api.resolveThumbUrl(e.avatarUrl, 480),
                                                    contentDescription = e.name,
                                                    contentScale = ContentScale.Crop,
                                                    modifier = Modifier.fillMaxSize(),
                                                )
                                                Text(
                                                    "即刻可约",
                                                    color = Color.White,
                                                    fontSize = 11.sp,
                                                    fontWeight = FontWeight.Bold,
                                                    modifier = Modifier.align(Alignment.TopStart).padding(7.dp)
                                                        .clip(RoundedCornerShape(4.dp)).background(Color(0xFF0B7A3B))
                                                        .padding(horizontal = 7.dp, vertical = 2.dp),
                                                )
                                                if (e.velvetTier.isNotBlank()) {
                                                    Text(
                                                        e.velvetTier,
                                                        color = Color(0xFFF1D58A),
                                                        fontSize = 10.sp,
                                                        fontWeight = FontWeight.SemiBold,
                                                        maxLines = 1,
                                                        overflow = TextOverflow.Ellipsis,
                                                        modifier = Modifier.align(Alignment.TopEnd).padding(7.dp)
                                                            .widthIn(max = 88.dp)
                                                            .clip(RoundedCornerShape(4.dp)).background(Color(0xCC000000))
                                                            .padding(horizontal = 6.dp, vertical = 2.dp),
                                                    )
                                                }
                                            }
                                            Column(
                                                modifier = Modifier.padding(horizontal = 10.dp, vertical = 9.dp),
                                                verticalArrangement = Arrangement.spacedBy(2.dp),
                                            ) {
                                                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                                    Text(
                                                        e.name,
                                                        color = Color.White,
                                                        fontWeight = FontWeight.Bold,
                                                        fontSize = 15.sp,
                                                        maxLines = 1,
                                                        overflow = TextOverflow.Ellipsis,
                                                        modifier = Modifier.weight(1f, fill = false),
                                                    )
                                                    Text("${e.age}岁", color = AppColors.VelvetMuted, fontSize = 12.sp)
                                                }
                                                Text(
                                                    "${e.tokyoWard} · ${e.heightCm}cm · ${e.cupSize}杯",
                                                    color = AppColors.VelvetMuted,
                                                    fontSize = 12.sp,
                                                    maxLines = 1,
                                                    overflow = TextOverflow.Ellipsis,
                                                )
                                                Row(verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                                                    Text("${formatJpy(e.velvetRateJpy)}〜", color = AppColors.VelvetGold, fontWeight = FontWeight.Bold, fontSize = 15.sp)
                                                    Text("90分钟", color = AppColors.VelvetMuted, fontSize = 11.sp)
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                1 -> {
                    // TAB 1: HEAT / POPULARITY BOARD (not sorted by luxury price)
                    val ranked = remember(escorts) {
                        escorts.sortedWith(compareByDescending<CharacterProfile> { it.velvetBooked }.thenByDescending { it.xFollowers })
                    }
                    LazyColumn(
                        state = org.tokyophone.ui.components.rememberPersistedLazyListState(
                            api = api,
                            scrollKey = "velvet:ranking",
                            itemCount = ranked.size,
                        ),
                        modifier = Modifier.fillMaxSize(),
                        contentPadding = PaddingValues(14.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        item {
                            Text("热度关注榜", color = Color.White, fontWeight = FontWeight.Bold, fontSize = 20.sp)
                        }
                        itemsIndexed(ranked, key = { _, e -> "rk_${e.id}" }) { idx, e ->
                            val rankColor = when (idx) {
                                0 -> Color(0xFFE8588C)
                                1 -> Color(0xFFC7C7CC)
                                2 -> Color(0xFFE8588C)
                                else -> AppColors.VelvetMuted
                            }
                            Surface(
                                color = Color(0xFF000000),
                                shape = RoundedCornerShape(14.dp),
                                modifier = Modifier.fillMaxWidth().clickable { detailChar = e },
                            ) {
                                Row(
                                    modifier = Modifier.padding(12.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                                ) {
                                    Text("No.${idx + 1}", color = rankColor, fontWeight = FontWeight.Black, fontSize = 17.sp, modifier = Modifier.width(42.dp))
                                    CharacterAvatar(e.name, e.avatarUrl, api, size = 56.dp, borderColor = rankColor)
                                    Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                                        Text("${e.name} · ${e.age}岁", color = Color.White, fontWeight = FontWeight.Bold, fontSize = 15.sp)
                                        Text("T${e.heightCm} · ${e.cupSize}(${e.bustCm}-${e.waistCm}-${e.hipCm}) · ${e.tokyoWard}", color = Color(0xFFC7C7CC), fontSize = 12.sp)
                                        val tagSummary = listOfNotNull(
                                            e.velvetTier.takeIf { it.isNotBlank() },
                                            e.velvetTags.firstOrNull()?.takeIf { it.isNotBlank() },
                                            "${formatJpy(e.velvetRateJpy)}〜",
                                        ).joinToString(" · ")
                                        Text(tagSummary, color = AppColors.VelvetGoldSoft, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                    }
                                    Text("查看", color = Color.Black, fontWeight = FontWeight.Bold, fontSize = 13.sp, modifier = Modifier.clip(RoundedCornerShape(99.dp)).background(AppColors.VelvetGold).padding(horizontal = 12.dp, vertical = 6.dp))
                                }
                            }
                        }
                    }
                }

                2 -> {
                    // TAB 2: ORDER TIMELINE / BOOKINGS
                    if (bookings.isEmpty()) {
                        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                            Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                Icon(Icons.AutoMirrored.Outlined.EventNote, contentDescription = null, tint = AppColors.VelvetMuted, modifier = Modifier.size(40.dp))
                                Text("暂无进行中的预约单", color = AppColors.VelvetMuted, fontSize = 14.sp)
                            }
                        }
                    } else {
                        LazyColumn(
                            state = org.tokyophone.ui.components.rememberPersistedLazyListState(
                                api = api,
                                scrollKey = "velvet:bookings",
                                itemCount = bookings.size,
                            ),
                            modifier = Modifier.fillMaxSize(),
                            contentPadding = PaddingValues(14.dp),
                            verticalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            items(bookings, key = { it.id }) { b ->
                                Surface(
                                    color = Color(0xFF000000),
                                    shape = RoundedCornerShape(14.dp),
                                    border = BorderStroke(0.5.dp, Color(0xFF38383A)),
                                    modifier = Modifier.fillMaxWidth().clickable {
                                        dmTargetCharId = b.characterId
                                        dmOpen = true
                                    },
                                ) {
                                    Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                                            CharacterAvatar(b.characterName, b.characterAvatar, api, size = 54.dp, borderColor = AppColors.VelvetGold)
                                            Column(modifier = Modifier.weight(1f)) {
                                                Text(b.characterName, color = Color.White, fontWeight = FontWeight.Bold, fontSize = 17.sp)
                                                Text("${b.packageName} · ${b.ward}", color = Color(0xFFC7C7CC), fontSize = 13.sp)
                                                Text(b.locationType, color = AppColors.VelvetMuted, fontSize = 12.sp)
                                            }
                                            Text(formatJpy(b.totalJpy), color = AppColors.VelvetGoldSoft, fontWeight = FontWeight.Bold, fontSize = 15.sp)
                                        }
                                        HorizontalDivider(color = Color(0xFF2C2C2E))
                                        Row(
                                            modifier = Modifier.fillMaxWidth(),
                                            horizontalArrangement = Arrangement.SpaceBetween,
                                            verticalAlignment = Alignment.CenterVertically,
                                        ) {
                                            Text("● 已确认派遣 · ${formatWorldFeedTimestamp(b.worldTimeMs, api.currentEstimatedWorldMs(), b.createdAt)}", color = Color(0xFF30D158), fontSize = 12.sp)
                                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                                                Surface(
                                                    color = AppColors.VelvetGold.copy(alpha = 0.2f),
                                                    shape = RoundedCornerShape(99.dp),
                                                    border = BorderStroke(0.8.dp, AppColors.VelvetGold),
                                                    modifier = Modifier.clickable { onOpenOfflineBooking(b) },
                                                ) {
                                                    Text(
                                                        "进入线下赴约",
                                                        color = AppColors.VelvetGoldSoft,
                                                        fontSize = 12.sp,
                                                        fontWeight = FontWeight.Bold,
                                                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
                                                    )
                                                }
                                                Text(
                                                    "私信 →",
                                                    color = AppColors.VelvetGoldSoft,
                                                    fontSize = 12.sp,
                                                    fontWeight = FontWeight.SemiBold,
                                                    modifier = Modifier.clickable {
                                                        dmTargetCharId = b.characterId
                                                        dmOpen = true
                                                    },
                                                )
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                else -> {
                    // TAB 3: PRIVATE ANONYMOUS ACCOUNT & SAVED ADDRESSES
                    Column(
                        modifier = Modifier
                            .fillMaxSize()
                            .verticalScroll(org.tokyophone.ui.components.rememberPersistedScrollState(api, "velvet:wallet"))
                            .padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(14.dp),
                    ) {
                        Surface(
                            color = Color.Transparent,
                            shape = RoundedCornerShape(20.dp),
                            border = BorderStroke(0.5.dp, Color(0xFF38383A)),
                            modifier = Modifier
                                .fillMaxWidth()
                                .background(
                                    Brush.linearGradient(listOf(Color(0xFF1C1C1E), Color(0xFF000000), Color(0xFF1C1C1E))),
                                    RoundedCornerShape(20.dp),
                                ),
                        ) {
                            Column(modifier = Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
                                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                    Text("VELVET PASS", color = AppColors.VelvetGoldSoft, fontFamily = FontFamily.Serif, fontWeight = FontWeight.Bold, letterSpacing = 2.sp, fontSize = 15.sp)
                                    Text("匿名私密账户", color = AppColors.VelvetMuted, fontSize = 12.sp)
                                }
                                Column {
                                    Text("账户可用余额", color = AppColors.VelvetMuted, fontSize = 12.sp)
                                    val spent = bookings.sumOf { it.totalJpy }
                                    val balance = (2_000_000 - spent).coerceAtLeast(300_000)
                                    Text(formatJpy(balance), color = Color.White, fontWeight = FontWeight.Bold, fontSize = 28.sp)
                                }
                                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                    Text("全东京匿名直约 · 隐私保护中", color = AppColors.VelvetGoldSoft, fontSize = 12.sp)
                                    Text("累计预约 ${bookings.size} 次", color = Color(0xFF0A84FF), fontSize = 12.sp)
                                }
                            }
                        }

                        Surface(
                            color = Color(0xFF000000),
                            shape = RoundedCornerShape(14.dp),
                            border = BorderStroke(0.6.dp, Color(0xFF2C2C2E)),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Column {
                                        Text("常用见面地址", color = AppColors.VelvetGoldSoft, fontWeight = FontWeight.Bold, fontSize = 14.sp)
                                        Text("公寓 / 情人旅馆 / 酒店均可，点选设为默认", color = AppColors.VelvetMuted, fontSize = 12.sp)
                                    }
                                    Surface(
                                        color = AppColors.VelvetGold.copy(alpha = 0.2f),
                                        shape = RoundedCornerShape(99.dp),
                                        border = BorderStroke(0.8.dp, AppColors.VelvetGold),
                                        modifier = Modifier.clickable(enabled = !savingAddresses) {
                                            addressDraft = ""
                                            editingAddressIndex = -1
                                        },
                                    ) {
                                        Text(
                                            "+ 新增",
                                            color = AppColors.VelvetGoldSoft,
                                            fontSize = 12.sp,
                                            fontWeight = FontWeight.Bold,
                                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
                                        )
                                    }
                                }

                                savedAddresses.forEachIndexed { idx, addr ->
                                    val isDefault = idx == 0
                                    Surface(
                                        color = if (isDefault) Color(0xFF1C1C1E) else Color(0xFF1C1C1E),
                                        shape = RoundedCornerShape(12.dp),
                                        border = BorderStroke(
                                            0.7.dp,
                                            if (isDefault) AppColors.VelvetGold.copy(alpha = 0.5f) else Color(0xFF2C2C2E),
                                        ),
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .clickable(enabled = !savingAddresses && !isDefault) {
                                                val reordered = listOf(addr) + savedAddresses.filterIndexed { i, _ -> i != idx }
                                                persistAddresses(reordered, "已设为默认派遣地址")
                                            },
                                    ) {
                                        Row(
                                            modifier = Modifier.padding(horizontal = 11.dp, vertical = 9.dp),
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                                        ) {
                                            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                                    if (isDefault) {
                                                        Surface(color = AppColors.VelvetGold, shape = RoundedCornerShape(4.dp)) {
                                                            Text(
                                                                "默认",
                                                                color = Color.Black,
                                                                fontSize = 11.sp,
                                                                fontWeight = FontWeight.Bold,
                                                                modifier = Modifier.padding(horizontal = 5.dp, vertical = 1.dp),
                                                            )
                                                        }
                                                    }
                                                    Text(addr, color = Color(0xFFE8588C), fontSize = 13.sp, lineHeight = 18.sp)
                                                }
                                            }
                                            IconButton(
                                                enabled = !savingAddresses,
                                                onClick = {
                                                    addressDraft = addr
                                                    editingAddressIndex = idx
                                                },
                                                modifier = Modifier.size(28.dp),
                                            ) {
                                                Icon(Icons.Default.Edit, contentDescription = "编辑", tint = AppColors.VelvetGoldSoft, modifier = Modifier.size(15.dp))
                                            }
                                            if (savedAddresses.size > 1) {
                                                IconButton(
                                                    enabled = !savingAddresses,
                                                    onClick = {
                                                        persistAddresses(savedAddresses.filterIndexed { i, _ -> i != idx }, "已删除该地址")
                                                    },
                                                    modifier = Modifier.size(28.dp),
                                                ) {
                                                    Icon(Icons.Default.Close, contentDescription = "删除", tint = AppColors.VelvetMuted, modifier = Modifier.size(15.dp))
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }

                        if (editingAddressIndex != null) {
                            val editIdx = editingAddressIndex!!
                            AlertDialog(
                                onDismissRequest = { editingAddressIndex = null },
                                containerColor = Color(0xFF1C1C1E),
                                title = {
                                    Text(
                                        if (editIdx < 0) "新增常用见面地址" else "编辑常用见面地址",
                                        color = AppColors.VelvetGoldSoft,
                                        fontWeight = FontWeight.Bold,
                                        fontSize = 17.sp,
                                    )
                                },
                                text = {
                                    OutlinedTextField(
                                        value = addressDraft,
                                        onValueChange = { addressDraft = it },
                                        label = { Text("例如：新宿歌舞伎町情人旅馆 / 涩谷自家公寓", fontSize = 12.sp) },
                                        singleLine = false,
                                        maxLines = 3,
                                        colors = OutlinedTextFieldDefaults.colors(
                                            focusedBorderColor = AppColors.VelvetGold,
                                            unfocusedBorderColor = Color(0xFF38383A),
                                            focusedTextColor = Color.White,
                                            unfocusedTextColor = Color.White,
                                        ),
                                        modifier = Modifier.fillMaxWidth(),
                                    )
                                },
                                confirmButton = {
                                    Button(
                                        enabled = addressDraft.trim().isNotEmpty(),
                                        colors = ButtonDefaults.buttonColors(containerColor = AppColors.VelvetGold, contentColor = Color.Black),
                                        onClick = {
                                            val clean = addressDraft.trim()
                                            val next = if (editIdx < 0) {
                                                listOf(clean) + savedAddresses
                                            } else {
                                                savedAddresses.mapIndexed { i, old -> if (i == editIdx) clean else old }
                                            }
                                            editingAddressIndex = null
                                            persistAddresses(next, if (editIdx < 0) "已添加并设为默认地址" else "地址已更新")
                                        },
                                    ) { Text("保存", fontWeight = FontWeight.Bold) }
                                },
                                dismissButton = {
                                    TextButton(onClick = { editingAddressIndex = null }) {
                                        Text("取消", color = AppColors.VelvetMuted)
                                    }
                                },
                            )
                        }
                    }
                }
            }
        }

        // Authentic 4-Tab Bottom Navigation Bar
        HorizontalDivider(color = Color(0xFF1C1C1E), thickness = 0.7.dp)
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .background(Color(0xFF000000))
                .padding(vertical = 8.dp),
            horizontalArrangement = Arrangement.SpaceAround,
        ) {
            VelvetNavTab(Icons.Filled.Home, "可约列表", bottomTab == 0) { bottomTab = 0 }
            VelvetNavTab(Icons.Filled.EmojiEvents, "热度榜", bottomTab == 1) { bottomTab = 1 }
            VelvetNavTab(Icons.AutoMirrored.Filled.ReceiptLong, "预约", bottomTab == 2) { bottomTab = 2 }
            VelvetNavTab(Icons.Filled.Person, "账户", bottomTab == 3) { bottomTab = 3 }
        }
        PhoneHomeGesturePill(lightTheme = false, onGoHome = onBackHome)
    }
}

@Composable
private fun VelvetSpecCell(label: String, value: String) {
    Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(3.dp)) {
        Text(label, color = AppColors.VelvetMuted, fontSize = 11.sp)
        Text(value, color = Color.White, fontWeight = FontWeight.Bold, fontSize = 13.sp)
    }
}

@Composable
private fun VelvetNavTab(
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    label: String,
    selected: Boolean,
    onClick: () -> Unit,
) {
    val tint = if (selected) AppColors.VelvetGoldSoft else AppColors.VelvetMuted
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = Modifier.clickable(onClick = onClick).padding(horizontal = 10.dp),
    ) {
        Icon(icon, contentDescription = label, tint = tint, modifier = Modifier.size(21.dp))
        Spacer(Modifier.height(2.dp))
        Text(label, color = tint, fontSize = 11.sp, fontWeight = if (selected) FontWeight.Bold else FontWeight.Normal)
    }
}
