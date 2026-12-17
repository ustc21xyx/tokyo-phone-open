package org.tokyophone.ui.screens

import org.tokyophone.platform.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.Chat
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.tokyophone.ui.components.AsyncImage
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.tokyophone.data.ApiClient
import org.tokyophone.data.AppPushEvent
import org.tokyophone.model.*
import org.tokyophone.ui.components.CharacterAvatar
import org.tokyophone.ui.components.PhoneHomeGesturePill
import org.tokyophone.ui.theme.AppColors
import java.util.UUID
import org.json.JSONObject
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.material.icons.automirrored.filled.Send

private val IosBg = Color(0xFF000000)
private val IosGroup = Color(0xFF1C1C1E)
private val IosField = Color(0xFF2C2C2E)
private val IosSep = Color(0xFF2C2C2E)
private val IosBlue = Color(0xFF0A84FF)
private val IosSub = Color(0xFF8E8E93)

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun StudioScreen(
    api: ApiClient,
    initialEditChar: CharacterProfile?,
    initialTabRoll: Boolean,
    onCloseInitialEdit: (() -> Unit)? = null,
    onActiveEditCharChanged: (CharacterProfile?) -> Unit = {},
    onBack: () -> Unit = {},
    onBackHome: () -> Unit,
    onOpenLineChat: (String) -> Unit,
    onOpenImage: (String, String) -> Unit,
    onToast: (String, String) -> Unit,
) {
    val scope = rememberCoroutineScope()
    val dataRev by api.dataVersion.collectAsState()
    val expandingList by api.expandingCharacters.collectAsState()
    val expandingIds = remember(expandingList) { expandingList.map { it.id }.toSet() }
    var activeTab by remember(initialTabRoll) { mutableIntStateOf(if (initialTabRoll) 1 else 0) }
    var agentResetRequested by remember { mutableStateOf(false) }
    var agentHistoryRequested by remember { mutableStateOf(false) }
    var characters by remember { mutableStateOf(api.cachedCharacters) }
    var loading by remember { mutableStateOf(api.cachedCharacters.isEmpty()) }
    var searchQuery by remember { mutableStateOf("") }
    var filterMode by remember { mutableStateOf(api.getUiState("studio:filter", "all")) } // all | enabled | disabled | wuwa | tokyo
    LaunchedEffect(filterMode) { api.setUiState("studio:filter", filterMode) }
    var switchingPack by remember { mutableStateOf(false) }
    var editingChar by remember(initialEditChar) { mutableStateOf(initialEditChar) }
    var editingIsNew by remember { mutableStateOf(false) }
    var showPurgeConfirm by remember { mutableStateOf(false) }
    var purgingUnlocked by remember { mutableStateOf(false) }

    val studioCharacters = remember(characters) { characters.filter { !it.isMale } }
    val filteredChars = remember(studioCharacters, searchQuery, filterMode) {
        val q = searchQuery.trim()
        studioCharacters.filter { c ->
            val matchFilter = when (filterMode) {
                "enabled" -> c.isEnabled
                "disabled" -> !c.isEnabled
                "wuwa" -> c.castPack == "wuwa"
                "tokyo" -> c.castPack != "wuwa"
                else -> true
            }
            val matchQuery = c.matchesStudioSearch(q)
            matchFilter && matchQuery
        }.filter { !it.isMale }.sortedWith(compareByDescending<CharacterProfile> { it.isEnabled }.thenBy { it.castPack == "wuwa" })
    }
    val studioScrollKey = if (searchQuery.isBlank()) "studio:list:$filterMode" else "studio:search:$filterMode:${searchQuery.trim()}"
    val listState = org.tokyophone.ui.components.rememberPersistedLazyListState(
        api = api,
        scrollKey = studioScrollKey,
        itemCount = filteredChars.size,
    )

    // Roll + AI lab state (every dimension supports custom text override!)
    var rollNationality by remember { mutableStateOf("留空") }
    var rollCustomNationality by remember { mutableStateOf("") }
    var rollWard by remember { mutableStateOf("留空") }
    var rollCustomWard by remember { mutableStateOf("") }
    var rollBodyType by remember { mutableStateOf("留空") }
    var rollCustomBodyType by remember { mutableStateOf("") }
    var rollCup by remember { mutableStateOf("留空") }
    var rollCustomCup by remember { mutableStateOf("") }
    var rollFaceclaimHint by remember { mutableStateOf("") }
    var rollHint by remember { mutableStateOf("") }
    var rollCastingMode by remember { mutableStateOf(api.getUiState("studio:casting_mode", "fit")) } // "fit" | "random"
    LaunchedEffect(rollCastingMode) { api.setUiState("studio:casting_mode", rollCastingMode) }
    var rollAppsMode by remember { mutableStateOf("留空") } // "留空" | "随机" | "自选"
    var rollAppLine by remember { mutableStateOf(true) }
    var rollAppX by remember { mutableStateOf(true) }
    var rollAppOf by remember { mutableStateOf(true) }
    var rollAppPhub by remember { mutableStateOf(false) }
    var rollAppDating by remember { mutableStateOf(true) }
    var rollAppPure by remember { mutableStateOf(false) }
    var rollAppVelvet by remember { mutableStateOf(false) }
    val rollTasks by api.activeStudioRollTasks.collectAsState()

    fun reload() {
        scope.launch {
            runCatching {
                characters = api.getCharacters()
            }.onFailure {
                if (it is kotlinx.coroutines.CancellationException) throw it
                onToast("角色工坊", it.message ?: "读取失败")
            }
            loading = false
        }
    }

    LaunchedEffect(Unit) { reload() }
    LaunchedEffect(editingChar?.id) { onActiveEditCharChanged(editingChar) }
    DisposableEffect(Unit) { onDispose { onActiveEditCharChanged(null) } }
    LaunchedEffect(dataRev) {
        if (api.cachedCharacters.isNotEmpty()) characters = api.cachedCharacters
    }

    BackHandler(enabled = editingChar != null || activeTab != 0) {
        if (editingChar != null) {
            val closedInitial = initialEditChar != null && editingChar?.id == initialEditChar.id && onCloseInitialEdit != null
            editingChar = null
            editingIsNew = false
            if (closedInitial) {
                onCloseInitialEdit?.invoke()
            } else {
                reload()
            }
        } else {
            activeTab = 0
        }
    }

    if (editingChar != null) {
        CharacterEditorView(
            api = api,
            initial = editingChar!!,
            isNew = editingIsNew,
            onBack = {
                val closedInitial = initialEditChar != null && editingChar?.id == initialEditChar.id && onCloseInitialEdit != null
                editingChar = null
                editingIsNew = false
                if (closedInitial) {
                    onCloseInitialEdit?.invoke()
                } else {
                    reload()
                }
            },
            onSaved = { updated ->
                editingChar = updated
                editingIsNew = false
                characters = characters.map { if (it.id == updated.id) updated else it }.let { list ->
                    if (list.any { it.id == updated.id }) list else list + updated
                }
                reload()
            },
            onDeleted = {
                editingChar = null
                editingIsNew = false
                reload()
            },
            onOpenLineChat = onOpenLineChat,
            onOpenImage = onOpenImage,
            onToast = onToast,
        )
        return
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(IosBg)
            .statusBarsPadding()
            .imePadding(),
    ) {
        // 1:1 Native iOS Navigation Bar
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 14.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            IconButton(onClick = onBack, modifier = Modifier.size(36.dp)) {
                Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "返回", tint = IosBlue)
            }
            Spacer(Modifier.width(4.dp))
            Text(
                "角色工坊",
                color = Color.White,
                fontSize = 22.sp,
                fontWeight = FontWeight.Bold,
                modifier = Modifier.weight(1f),
            )
            if (activeTab == 2) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    TextButton(
                        onClick = { agentHistoryRequested = true },
                        contentPadding = PaddingValues(horizontal = 8.dp, vertical = 4.dp),
                    ) {
                        Text("历史", color = IosBlue, fontSize = 15.sp)
                    }
                    TextButton(
                        onClick = { agentResetRequested = true },
                        contentPadding = PaddingValues(horizontal = 8.dp, vertical = 4.dp),
                    ) {
                        Text("新对话", color = IosBlue, fontSize = 15.sp)
                    }
                }
            } else {
                IconButton(
                    onClick = {
                        editingIsNew = true
                        editingChar = CharacterProfile(
                            id = "char_custom_${UUID.randomUUID().toString().take(8)}",
                            name = "新角色",
                            englishName = "New Character",
                            age = 23,
                            nationality = "日本",
                            tokyoWard = "涩谷",
                            occupation = "自由插画师",
                            heightCm = 164,
                            weightKg = 47,
                            cupSize = "E",
                            bustCm = 89,
                            waistCm = 58,
                            hipCm = 89,
                            naiIdentityTags = "1girl, solo, young adult woman, detailed eyes",
                            naiOutfitEveryday = "stylish tokyo streetwear, oversized cardigan, mini skirt",
                            naiOutfitPrivate = "sheer lace lingerie, dim warm bedroom lamp",
                            naiOutfitGlam = "evening cocktail dress, tokyo night skyline bokeh",
                            appsEnabled = AppsEnabled(line = true, x = true, dating = true),
                            lineUnlocked = true,
                            source = "custom",
                        )
                    },
                ) {
                    Icon(Icons.Default.Add, contentDescription = "新建角色", tint = IosBlue, modifier = Modifier.size(26.dp))
                }
            }
        }

        // Clean Native iOS Segmented Control
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 4.dp)
                .clip(RoundedCornerShape(12.dp))
                .background(IosGroup)
                .padding(3.dp),
        ) {
            listOf("通讯录 (${studioCharacters.size})", "随机生成", "AI 编剧").forEachIndexed { idx, label ->
                val sel = activeTab == idx
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .clip(RoundedCornerShape(8.dp))
                        .background(if (sel) Color(0xFF38383A) else Color.Transparent)
                        .clickable { activeTab = idx }
                        .padding(vertical = 7.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        label,
                        color = Color.White,
                        fontSize = 13.sp,
                        fontWeight = if (sel) FontWeight.SemiBold else FontWeight.Normal,
                        maxLines = 1,
                        softWrap = false,
                    )
                }
            }
        }

        Spacer(Modifier.height(8.dp))

        if (activeTab == 0) {
            // Clean iOS Search Field
            Surface(
                color = IosGroup,
                shape = RoundedCornerShape(12.dp),
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 2.dp),
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(7.dp),
                ) {
                    Icon(Icons.Default.Search, contentDescription = null, tint = IosSub, modifier = Modifier.size(17.dp))
                    BasicTextField(
                        value = searchQuery,
                        onValueChange = { searchQuery = it },
                        singleLine = true,
                        textStyle = LocalTextStyle.current.copy(color = Color.White, fontSize = 14.sp),
                        decorationBox = { inner ->
                            if (searchQuery.isEmpty()) Text("搜索姓名、街区、职业、昵称或标签", color = IosSub, fontSize = 14.sp)
                            inner()
                        },
                        modifier = Modifier.weight(1f),
                    )
                }
            }

            Spacer(Modifier.height(8.dp))

            // Live Expanding Status Banner (so user always sees which ambient character is being fleshed out!)
            if (expandingList.isNotEmpty()) {
                Surface(
                    color = IosBlue.copy(alpha = 0.18f),
                    shape = RoundedCornerShape(12.dp),
                    border = BorderStroke(0.5.dp, Color(0xFF38383A)),
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp, vertical = 2.dp),
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 9.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(9.dp),
                    ) {
                        CircularProgressIndicator(modifier = Modifier.size(15.dp), strokeWidth = 2.dp, color = IosBlue)
                        Text(
                            "正在整理 ${expandingList.joinToString("、") { it.name }} 的档案",
                            color = Color.White,
                            fontSize = 13.sp,
                            lineHeight = 16.sp,
                            modifier = Modifier.weight(1f),
                        )
                    }
                }
                Spacer(Modifier.height(6.dp))
            }

            // 1-Tap Scenario Pack Switcher (东京原班 / 鸣潮东京 / 全员开启 / 全员关闭)
            val enabledCnt = remember(studioCharacters) { studioCharacters.count { it.isEnabled } }
            val hasWuwaPack = !api.accountMode || studioCharacters.any { it.castPack == "wuwa" }
            val wuwaEnabledCnt = remember(studioCharacters) { studioCharacters.count { it.castPack == "wuwa" && it.isEnabled } }
            val tokyoEnabledCnt = remember(studioCharacters) { studioCharacters.count { it.castPack != "wuwa" && it.isEnabled } }
            Surface(
                color = IosGroup,
                shape = RoundedCornerShape(12.dp),
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 2.dp),
            ) {
                Column(modifier = Modifier.padding(horizontal = 12.dp, vertical = 9.dp), verticalArrangement = Arrangement.spacedBy(7.dp)) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text("剧本阵容切换", color = Color(0xFFE5E5EA), fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                        Text("当前启用 $enabledCnt / ${studioCharacters.size} 位", color = IosSub, fontSize = 12.sp)
                    }
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        listOf(
                            Triple("wuwa", "鸣潮东京", wuwaEnabledCnt > 0 && tokyoEnabledCnt == 0),
                            Triple("all", "全员开启", studioCharacters.isNotEmpty() && enabledCnt == studioCharacters.size),
                            Triple("none", "全员关闭", enabledCnt == 0),
                        ).filter { hasWuwaPack || it.first != "wuwa" }.forEach { (mode, label, isActive) ->
                            val activeBg = if (mode == "none") Color(0xFFFF453A) else IosBlue
                            Surface(
                                color = if (isActive) activeBg else IosField,
                                shape = RoundedCornerShape(8.dp),
                                modifier = Modifier
                                    .weight(1f)
                                    .clickable(enabled = !switchingPack) {
                                        switchingPack = true
                                        scope.launch {
                                            runCatching {
                                                characters = api.switchCharacterPack(mode)
                                                val tip = if (mode == "none") "已关闭全部角色，可手动单独启用" else "已切换至「$label」"
                                                onToast("阵容已切换", tip)
                                            }.onFailure {
                                                onToast("切换失败", it.message ?: "")
                                            }
                                            switchingPack = false
                                        }
                                    },
                            ) {
                                Box(Modifier.padding(vertical = 7.dp), contentAlignment = Alignment.Center) {
                                    Text(
                                        if (switchingPack && isActive) "切换中…" else label,
                                        color = if (mode == "none" && !isActive) Color(0xFFFF453A) else Color.White,
                                        fontSize = 12.sp,
                                        fontWeight = if (isActive) FontWeight.Bold else FontWeight.Medium,
                                        maxLines = 1,
                                        softWrap = false,
                                    )
                                }
                            }
                        }
                    }
                }
            }

            Spacer(Modifier.height(6.dp))

            // Quick Filter Chips
            LazyRow(
                modifier = Modifier.fillMaxWidth(),
                contentPadding = PaddingValues(horizontal = 16.dp),
                horizontalArrangement = Arrangement.spacedBy(7.dp),
            ) {
                items(
                    listOf(
                        "all" to "全部 (${studioCharacters.size})",
                        "enabled" to "已启用 ($enabledCnt)",
                        "disabled" to "已关闭 (${studioCharacters.size - enabledCnt})",
                        "wuwa" to "鸣潮 (${studioCharacters.count { it.castPack == "wuwa" }})",
                        "tokyo" to "东京 (${studioCharacters.count { it.castPack != "wuwa" }})",
                    ).filter { hasWuwaPack || it.first != "wuwa" },
                ) { (id, lbl) ->
                    val sel = filterMode == id
                    Surface(
                        color = if (sel) Color(0xFF38383A) else Color(0xFF1C1C1E),
                        shape = RoundedCornerShape(99.dp),
                        border = BorderStroke(0.6.dp, if (sel) IosBlue else Color(0xFF2C2C2E)),
                        modifier = Modifier.clickable { filterMode = id },
                    ) {
                        Text(
                            lbl,
                            color = if (sel) Color.White else IosSub,
                            fontSize = 12.sp,
                            fontWeight = if (sel) FontWeight.SemiBold else FontWeight.Normal,
                            modifier = Modifier.padding(horizontal = 11.dp, vertical = 5.dp),
                        )
                    }
                }
            }

            Spacer(Modifier.height(6.dp))

            val nonPresetChars = remember(studioCharacters) { studioCharacters.filter { it.source != "preset" && it.castPack != "wuwa" } }
            val lockedNonPresetCount = remember(nonPresetChars) { nonPresetChars.count { it.isLocked } }
            val unlockedNonPreset = remember(nonPresetChars) { nonPresetChars.filter { !it.isLocked } }

            if (nonPresetChars.isNotEmpty()) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp, vertical = 2.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Text(
                        "非固定 ${nonPresetChars.size} 位 · 已锁 $lockedNonPresetCount · 未锁 ${unlockedNonPreset.size}",
                        color = IosSub,
                        fontSize = 12.sp,
                    )
                    Surface(
                        color = if (unlockedNonPreset.isNotEmpty()) Color(0xFF2C2C2E) else Color(0xFF1C1C1E),
                        shape = RoundedCornerShape(99.dp),
                        border = BorderStroke(
                            0.7.dp,
                            if (unlockedNonPreset.isNotEmpty()) Color(0xFFFF453A).copy(alpha = 0.6f) else Color(0xFF38383A),
                        ),
                        modifier = Modifier.clickable(enabled = unlockedNonPreset.isNotEmpty() && !purgingUnlocked) {
                            showPurgeConfirm = true
                        },
                    ) {
                        Text(
                            if (purgingUnlocked) "清理中…" else "清理未锁定 (${unlockedNonPreset.size})",
                            color = if (unlockedNonPreset.isNotEmpty()) Color(0xFFFF453A) else IosSub,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
                        )
                    }
                }
                Spacer(Modifier.height(6.dp))
            }

            if (showPurgeConfirm) {
                AlertDialog(
                    onDismissRequest = { if (!purgingUnlocked) showPurgeConfirm = false },
                    containerColor = IosGroup,
                    title = { Text("一键清理未锁定角色？", color = Color.White, fontWeight = FontWeight.Bold) },
                    text = {
                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text(
                                "将删除以下 ${unlockedNonPreset.size} 位未锁定的非固定角色及其动态与聊天记录：",
                                color = Color(0xFFE5E5EA),
                                fontSize = 13.sp,
                            )
                            Text(
                                unlockedNonPreset.joinToString("、") { it.name },
                                color = Color(0xFFFF453A),
                                fontSize = 13.sp,
                                lineHeight = 18.sp,
                            )
                            Text(
                                "预设角色和已锁定的 $lockedNonPresetCount 位角色会保留。",
                                color = IosSub,
                                fontSize = 12.sp,
                            )
                        }
                    },
                    confirmButton = {
                        Button(
                            enabled = !purgingUnlocked,
                            colors = ButtonDefaults.buttonColors(containerColor = Color(0xFFFF453A)),
                            onClick = {
                                purgingUnlocked = true
                                scope.launch {
                                    runCatching {
                                        val (cnt, _) = api.purgeUnlockedCharacters(onlyAmbient = false)
                                        characters = api.cachedCharacters
                                        showPurgeConfirm = false
                                        onToast("角色工坊", "已清理 $cnt 位角色")
                                    }.onFailure {
                                        onToast("清理失败", it.message ?: "")
                                    }
                                    purgingUnlocked = false
                                }
                            },
                        ) { Text(if (purgingUnlocked) "清理中…" else "确认清理", fontWeight = FontWeight.Bold) }
                    },
                    dismissButton = {
                        TextButton(enabled = !purgingUnlocked, onClick = { showPurgeConfirm = false }) {
                            Text("取消", color = IosSub)
                        }
                    },
                )
            }

            if (loading && characters.isEmpty()) {
                Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
                    CircularProgressIndicator(color = IosBlue)
                }
            } else {
                LazyColumn(
                    state = listState,
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp),
                    contentPadding = PaddingValues(bottom = 16.dp),
                ) {
                    itemsIndexed(filteredChars, key = { _, c -> c.id }) { idx, c ->
                        val isFirst = idx == 0
                        val isLast = idx == filteredChars.lastIndex
                        val shape = RoundedCornerShape(
                            topStart = if (isFirst) 14.dp else 0.dp,
                            topEnd = if (isFirst) 14.dp else 0.dp,
                            bottomStart = if (isLast) 14.dp else 0.dp,
                            bottomEnd = if (isLast) 14.dp else 0.dp,
                        )
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(shape)
                                .background(IosGroup)
                                .clickable {
                                    editingIsNew = false
                                    editingChar = c
                                },
                        ) {
                            val isRowExpanding = expandingIds.contains(c.id) || c.isExpanding
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .alpha(if (c.isEnabled) 1f else 0.52f)
                                    .padding(horizontal = 14.dp, vertical = 12.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(12.dp),
                            ) {
                                CharacterAvatar(
                                    name = c.name,
                                    avatarUrl = c.avatarUrl,
                                    api = api,
                                    size = 54.dp,
                                    onClick = if (c.avatarUrl.isNotBlank()) {
                                        { onOpenImage(api.resolveMediaUrl(c.avatarUrl), "${c.name} · ${c.bodySummary}") }
                                    } else null,
                                )

                                Column(
                                    modifier = Modifier.weight(1f),
                                    verticalArrangement = Arrangement.spacedBy(3.dp),
                                ) {
                                    // Row 1: Name + compact non-wrapping source pill
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                                    ) {
                                        Text(
                                            c.name,
                                            color = Color.White,
                                            fontWeight = FontWeight.SemiBold,
                                            fontSize = 17.sp,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                            modifier = Modifier.weight(1f, fill = false),
                                        )
                                        if (isRowExpanding) {
                                            Surface(
                                                color = IosBlue.copy(alpha = 0.25f),
                                                shape = RoundedCornerShape(4.dp),
                                            ) {
                                                Row(
                                                    modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
                                                    verticalAlignment = Alignment.CenterVertically,
                                                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                                                ) {
                                                    Text("细化中", color = Color(0xFF64D2FF), fontSize = 11.sp, fontWeight = FontWeight.Bold, maxLines = 1, softWrap = false)
                                                }
                                            }
                                        }
                                        val relStatus = c.intimateStats.relationshipStatus
                                        if (relStatus.isNotBlank() && relStatus != "单身") {
                                            val (relBg, relFg) = when (relStatus) {
                                                "有男友" -> Color(0xFF1C1C1E) to Color(0xFFFFD60A)
                                                "已婚" -> Color(0xFF2C2C2E) to Color(0xFFFF453A)
                                                "与你交往中" -> Color(0xFF1C1C1E) to Color(0xFF30D158)
                                                else -> Color(0xFF2C2C2E) to Color(0xFF64D2FF)
                                            }
                                            Surface(color = relBg, shape = RoundedCornerShape(4.dp)) {
                                                Text(
                                                    relStatus,
                                                    color = relFg,
                                                    fontSize = 11.sp,
                                                    fontWeight = FontWeight.SemiBold,
                                                    maxLines = 1,
                                                    softWrap = false,
                                                    modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
                                                )
                                            }
                                        }
                                        if (c.castPack == "wuwa") {
                                            Surface(
                                                color = Color(0xFF2C2C2E),
                                                shape = RoundedCornerShape(4.dp),
                                            ) {
                                                Text(
                                                    "鸣潮",
                                                    color = Color(0xFFC7C7CC),
                                                    fontSize = 11.sp,
                                                    fontWeight = FontWeight.SemiBold,
                                                    maxLines = 1,
                                                    softWrap = false,
                                                    modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
                                                )
                                            }
                                        }
                                        if (!c.isEnabled) {
                                            Surface(
                                                color = Color(0xFF2C2C2E),
                                                shape = RoundedCornerShape(4.dp),
                                            ) {
                                                Text(
                                                    "已关闭",
                                                    color = Color(0xFF8E8E93),
                                                    fontSize = 11.sp,
                                                    fontWeight = FontWeight.Medium,
                                                    maxLines = 1,
                                                    softWrap = false,
                                                    modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
                                                )
                                            }
                                        }
                                        if (c.source == "rolled" || c.source == "ambient" || c.source == "expanded") {
                                            val tagLabel = when (c.source) {
                                                "ambient" -> "偶遇路人"
                                                "expanded" -> "已补全"
                                                else -> "Roll"
                                            }
                                            Surface(
                                                color = Color(0xFF2C2C2E),
                                                shape = RoundedCornerShape(4.dp),
                                            ) {
                                                Text(
                                                    tagLabel,
                                                    color = Color(0xFFAEAEB2),
                                                    fontSize = 11.sp,
                                                    fontWeight = FontWeight.Medium,
                                                    maxLines = 1,
                                                    softWrap = false,
                                                    modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
                                                )
                                            }
                                        }
                                    }

                                    Text(
                                        listOf("${c.age}岁", c.tokyoWard, c.occupation).filter { it.isNotBlank() }.joinToString(" · "),
                                        color = IosSub,
                                        fontSize = 13.sp,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )

                                    // Row 4: FlowRow App Presence Tags (never wrap awkwardly!)
                                    FlowRow(
                                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                                        verticalArrangement = Arrangement.spacedBy(4.dp),
                                        modifier = Modifier.padding(top = 2.dp),
                                    ) {
                                        if (c.lineUnlocked) MiniAppTag("LINE", AppColors.LineGreen)
                                        if (c.appsEnabled.x) MiniAppTag("X", AppColors.XBlue)
                                        if (c.appsEnabled.onlyfans) MiniAppTag("OF", AppColors.OfBlue)
                                        if (c.appsEnabled.phub) MiniAppTag("PornHub", AppColors.PhOrange)
                                        if (c.appsEnabled.dating) MiniAppTag("Tinder", AppColors.SparkPink)
                                        if (c.appsEnabled.pure || c.pureAliases.isNotEmpty()) {
                                            val pureLbl = if (c.pureAliases.isNotEmpty()) "Pure · ${c.pureAliases.first()}" else "Pure"
                                            MiniAppTag(pureLbl, AppColors.PureCrimson)
                                        }
                                        if (c.appsEnabled.velvet) MiniAppTag("Velvet", AppColors.VelvetGold)
                                    }
                                }

                                if (c.source != "preset" && c.castPack != "wuwa") {
                                    IconButton(
                                        onClick = {
                                            val nextLocked = !c.isLocked
                                            characters = characters.map { if (it.id == c.id) it.copy(isLocked = nextLocked) else it }
                                            scope.launch {
                                                runCatching {
                                                    val updated = api.toggleCharacterLock(c.id, nextLocked)
                                                    characters = characters.map { if (it.id == updated.id) updated else it }
                                                    onToast("角色工坊", if (nextLocked) "已锁定 ${c.name}" else "已取消锁定 ${c.name}")
                                                }.onFailure {
                                                    reload()
                                                    onToast("操作失败", it.message ?: "")
                                                }
                                            }
                                        },
                                        modifier = Modifier.size(30.dp),
                                    ) {
                                        Icon(
                                            if (c.isLocked) Icons.Default.Lock else Icons.Default.LockOpen,
                                            contentDescription = if (c.isLocked) "已锁定" else "未锁定",
                                            tint = if (c.isLocked) Color(0xFFFFD60A) else Color(0xFF636366),
                                            modifier = Modifier.size(17.dp),
                                        )
                                    }
                                }
                                Switch(
                                    checked = c.isEnabled,
                                    onCheckedChange = { nextEnabled ->
                                        characters = characters.map { if (it.id == c.id) it.copy(isEnabled = nextEnabled) else it }
                                        scope.launch {
                                            runCatching {
                                                val updated = api.toggleCharacterEnabled(c.id, nextEnabled)
                                                characters = characters.map { if (it.id == updated.id) updated else it }
                                            }.onFailure {
                                                reload()
                                                onToast("切换失败", it.message ?: "")
                                            }
                                        }
                                    },
                                    modifier = Modifier.scale(0.76f),
                                    colors = SwitchDefaults.colors(
                                        checkedThumbColor = Color.White,
                                        checkedTrackColor = Color(0xFF30D158),
                                        uncheckedThumbColor = Color(0xFFAEAEB2),
                                        uncheckedTrackColor = Color(0xFF38383A),
                                    ),
                                )
                            }
                            if (!isLast) {
                                HorizontalDivider(
                                    color = IosSep,
                                    thickness = 0.6.dp,
                                    modifier = Modifier.padding(start = 80.dp),
                                )
                            }
                        }
                    }
                }
            }
        } else if (activeTab == 1) {
            // Clean iOS-Style Roll + AI Generator Tab (runs in background appScope so user can exit freely!)
            val rollScrollState = rememberScrollState()
            Column(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .verticalScroll(rollScrollState)
                    .padding(horizontal = 16.dp, vertical = 4.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Surface(color = Color(0xFF000000), shape = RoundedCornerShape(12.dp), modifier = Modifier.fillMaxWidth()) {
                    Text(
                        "留空则自由发挥",
                        color = IosSub,
                        fontSize = 12.sp,
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                    )
                }

                RollChipGroup(
                    title = "国籍背景",
                    options = listOf("留空", "随机", "日本", "法国", "韩国", "乌克兰", "中国", "巴西", "英国", "意大利", "日英混血", "日俄混血"),
                    selected = rollNationality,
                    onSelect = { rollNationality = it },
                    customValue = rollCustomNationality,
                    onCustomValueChange = { rollCustomNationality = it },
                    customPlaceholder = "输入自定义国籍，如：西班牙 / 中法混血 / 瑞士",
                )

                RollChipGroup(
                    title = "东京常驻街区",
                    options = listOf("留空", "随机", "六本木", "代官山", "银座", "原宿", "麻布十番", "惠比寿", "下北泽", "表参道", "新宿", "白金台", "涩谷"),
                    selected = rollWard,
                    onSelect = { rollWard = it },
                    customValue = rollCustomWard,
                    onCustomValueChange = { rollCustomWard = it },
                    customPlaceholder = "输入自定义街区，如：吉祥寺 / 浅草 / 品川 / 高圆寺",
                )

                RollChipGroup(
                    title = "身材类型",
                    options = listOf("留空", "随机", "高挑超模感", "纤腰丰腴肉感", "娇小反差大胸", "紧致运动芭蕾感", "柔美沙漏曲线"),
                    selected = rollBodyType,
                    onSelect = { rollBodyType = it },
                    customValue = rollCustomBodyType,
                    onCustomValueChange = { rollCustomBodyType = it },
                    customPlaceholder = "输入自定义身材，如：174cm 马甲线健身女神 / 娇小骨感",
                )

                RollChipGroup(
                    title = "罩杯倾向",
                    options = listOf("留空", "随机", "A", "B", "C", "D", "E", "F", "G", "H"),
                    selected = rollCup,
                    onSelect = { rollCup = it },
                    customValue = rollCustomCup,
                    onCustomValueChange = { rollCustomCup = it },
                    customPlaceholder = "输入自定义罩杯，如：B / I / J / 平胸反差",
                )

                Surface(color = IosGroup, shape = RoundedCornerShape(14.dp), modifier = Modifier.fillMaxWidth()) {
                    Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text("初始入驻平台", color = Color(0xFFE5E5EA), fontWeight = FontWeight.SemiBold, fontSize = 13.sp)
                        FlowRow(
                            horizontalArrangement = Arrangement.spacedBy(7.dp),
                            verticalArrangement = Arrangement.spacedBy(7.dp),
                        ) {
                            listOf("留空" to "留空（AI 决定）", "随机" to "随机", "自选" to "手动自选").forEach { (id, label) ->
                                val isSel = rollAppsMode == id
                                Surface(
                                    color = if (isSel) IosBlue else IosField,
                                    shape = RoundedCornerShape(99.dp),
                                    modifier = Modifier.clickable { rollAppsMode = id },
                                ) {
                                    Text(
                                        label,
                                        color = Color.White,
                                        fontSize = 13.sp,
                                        fontWeight = if (isSel) FontWeight.SemiBold else FontWeight.Normal,
                                        maxLines = 1,
                                        softWrap = false,
                                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                                    )
                                }
                            }
                        }
                        if (rollAppsMode == "自选") {
                            FlowRow(
                                horizontalArrangement = Arrangement.spacedBy(7.dp),
                                verticalArrangement = Arrangement.spacedBy(7.dp),
                            ) {
                                ToggleChip("LINE", rollAppLine, AppColors.LineGreen) { rollAppLine = !rollAppLine }
                                ToggleChip("X", rollAppX, AppColors.XBlue) { rollAppX = !rollAppX }
                                ToggleChip("OnlyFans", rollAppOf, AppColors.OfBlue) { rollAppOf = !rollAppOf }
                                ToggleChip("PornHub", rollAppPhub, AppColors.PhOrange) { rollAppPhub = !rollAppPhub }
                                ToggleChip("Tinder", rollAppDating, AppColors.SparkPink) { rollAppDating = !rollAppDating }
                                ToggleChip("Pure", rollAppPure, AppColors.PureCrimson) { rollAppPure = !rollAppPure }
                                ToggleChip("Velvet", rollAppVelvet, AppColors.VelvetGold) { rollAppVelvet = !rollAppVelvet }
                            }
                        }
                    }
                }

                Surface(color = IosGroup, shape = RoundedCornerShape(14.dp), modifier = Modifier.fillMaxWidth()) {
                    Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text("皮相选角模式", color = Color(0xFFE5E5EA), fontWeight = FontWeight.SemiBold, fontSize = 13.sp)
                        Row(
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            listOf(
                                "fit" to "气质神韵贴合",
                                "random" to "仅看外貌随机",
                            ).forEach { (id, label) ->
                                val isSel = rollCastingMode == id
                                Surface(
                                    color = if (isSel) IosBlue else IosField,
                                    shape = RoundedCornerShape(99.dp),
                                    modifier = Modifier.weight(1f).clickable { rollCastingMode = id },
                                ) {
                                    Box(
                                        contentAlignment = Alignment.Center,
                                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 7.dp),
                                    ) {
                                        Text(
                                            label,
                                            color = Color.White,
                                            fontSize = 13.sp,
                                            fontWeight = if (isSel) FontWeight.SemiBold else FontWeight.Normal,
                                            maxLines = 1,
                                            softWrap = false,
                                        )
                                    }
                                }
                            }
                        }
                        Text(
                            if (rollCastingMode == "fit") {
                                "硬筛罩杯后由 Argon 综合性格、外貌、身材与神韵挑出最贴合的皮相（也支持直接定制二次元原作角色）"
                            } else {
                                "硬筛罩杯后由 Argon 仅提取外貌与身材要求筛选候选再纯随机抽签（无外貌要求则全池纯随机，性格气质贴不贴合全凭碰撞）"
                            },
                            color = IosSub,
                            fontSize = 11.sp,
                            lineHeight = 15.sp,
                        )
                    }
                }

                OutlinedTextField(
                    value = rollFaceclaimHint,
                    onValueChange = { rollFaceclaimHint = it },
                    label = { Text("指定皮相 / 二次元角色（选填，仅锁脸不干预人设）", fontSize = 13.sp) },
                    placeholder = { Text("例如：nikke alice / kurohime yuuhi / 黒姫結灯", fontSize = 12.sp, color = IosSub) },
                    singleLine = true,
                    colors = iosTextFieldColors(),
                    shape = RoundedCornerShape(12.dp),
                    modifier = Modifier
                        .fillMaxWidth()
                        .onFocusChanged { st ->
                            if (st.isFocused) {
                                scope.launch {
                                    delay(220)
                                    rollScrollState.animateScrollTo(rollScrollState.maxValue)
                                }
                            }
                        },
                )

                OutlinedTextField(
                    value = rollHint,
                    onValueChange = { rollHint = it },
                    label = { Text("自定义灵感 / 职业 / 关系 / XP（选填）", fontSize = 13.sp) },
                    minLines = 2,
                    maxLines = 5,
                    colors = iosTextFieldColors(),
                    shape = RoundedCornerShape(12.dp),
                    modifier = Modifier
                        .fillMaxWidth()
                        .onFocusChanged { st ->
                            if (st.isFocused) {
                                scope.launch {
                                    delay(220)
                                    rollScrollState.animateScrollTo(rollScrollState.maxValue)
                                }
                            }
                        },
                )

                if (rollTasks.isNotEmpty()) {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(12.dp))
                            .background(Color(0xFF1C1C1E))
                            .padding(horizontal = 14.dp, vertical = 10.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        rollTasks.forEach { task ->
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                CircularProgressIndicator(
                                    modifier = Modifier.size(15.dp),
                                    color = IosBlue,
                                    strokeWidth = 2.dp,
                                )
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        task.label,
                                        color = Color.White,
                                        fontSize = 12.sp,
                                        fontWeight = FontWeight.SemiBold,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                    Text(
                                        task.progress.ifBlank { "生成中…" },
                                        color = Color(0xFF9A9AA0),
                                        fontSize = 11.sp,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                            }
                        }
                    }
                }

                Button(
                    onClick = {
                        if (rollTasks.size >= 4) {
                            onToast("角色工坊", "最多同时生成 4 个角色")
                            return@Button
                        }
                        val apiAppsMode = when (rollAppsMode) {
                            "随机" -> "random"
                            "自选" -> "manual"
                            else -> "auto"
                        }
                        val apps = if (apiAppsMode == "manual") {
                            AppsEnabled(
                                line = rollAppLine,
                                x = rollAppX,
                                onlyfans = rollAppOf,
                                phub = rollAppPhub,
                                dating = rollAppDating,
                                velvet = rollAppVelvet,
                                pure = rollAppPure,
                            )
                        } else null
                        val nat = if (rollNationality == "自定义") rollCustomNationality.trim().ifBlank { "留空" } else rollNationality
                        val ward = if (rollWard == "自定义") rollCustomWard.trim().ifBlank { "留空" } else rollWard
                        val body = if (rollBodyType == "自定义") rollCustomBodyType.trim().ifBlank { "留空" } else rollBodyType
                        val cup = if (rollCup == "自定义") rollCustomCup.trim().ifBlank { "留空" } else rollCup
                        val fcHint = rollFaceclaimHint.trim()
                        val hint = rollHint.trim()
                        val started = api.rollCharacterInBackground(
                            nationality = nat,
                            ward = ward,
                            bodyType = body,
                            cupSize = cup,
                            faceclaimHint = fcHint,
                            customHint = hint,
                            castingMode = rollCastingMode,
                            appsEnabled = apps,
                            appsMode = apiAppsMode,
                        )
                        if (started) {
                            onToast("角色工坊", "已加入后台生成，完成后会通知你")
                        }
                    },
                    enabled = rollTasks.size < 4,
                    colors = ButtonDefaults.buttonColors(containerColor = IosBlue),
                    shape = RoundedCornerShape(12.dp),
                    modifier = Modifier.fillMaxWidth().height(50.dp),
                ) {
                    Text(
                        if (rollTasks.isEmpty()) "生成新角色并入驻东京" else "继续生成新角色（进行中 ${rollTasks.size}/4）",
                        fontWeight = FontWeight.SemiBold,
                        fontSize = 15.sp,
                    )
                }
                Spacer(Modifier.height(14.dp))
            }
        } else {
            WorldAgentTab(
                api = api,
                modifier = Modifier.weight(1f).fillMaxWidth(),
                resetRequested = agentResetRequested,
                onResetRequestHandled = { agentResetRequested = false },
                historyRequested = agentHistoryRequested,
                onHistoryRequestHandled = { agentHistoryRequested = false },
                onOpenImage = onOpenImage,
                onWorldGenerated = {
                    scope.launch {
                        runCatching { characters = api.getCharacters() }
                    }
                },
                onToast = onToast,
            )
        }

        PhoneHomeGesturePill(lightTheme = false, onGoHome = onBackHome)
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun CharacterEditorView(
    api: ApiClient,
    initial: CharacterProfile,
    isNew: Boolean,
    onBack: () -> Unit,
    onSaved: (CharacterProfile) -> Unit,
    onDeleted: () -> Unit,
    onOpenLineChat: (String) -> Unit,
    onOpenImage: (String, String) -> Unit,
    onToast: (String, String) -> Unit,
) {
    val scope = rememberCoroutineScope()
    var current by remember(initial.id, initial.avatarUrl) { mutableStateOf(initial) }

    var gender by remember(initial.id) { mutableStateOf(initial.gender) }
    val isMale = gender.equals("male", ignoreCase = true)
    var name by remember(initial.id) { mutableStateOf(initial.name) }
    var englishName by remember(initial.id) { mutableStateOf(initial.englishName) }
    var age by remember(initial.id) { mutableStateOf(initial.age.toString()) }
    var nationality by remember(initial.id) { mutableStateOf(initial.nationality) }
    var tokyoWard by remember(initial.id) { mutableStateOf(initial.tokyoWard) }
    var occupation by remember(initial.id) { mutableStateOf(initial.occupation) }
    var secretSide by remember(initial.id) { mutableStateOf(initial.secretSide) }

    var heightCm by remember(initial.id) { mutableStateOf(initial.heightCm.toString()) }
    var weightKg by remember(initial.id) { mutableStateOf(initial.weightKg.toString()) }
    var cupSize by remember(initial.id) { mutableStateOf(initial.cupSize) }
    var bustCm by remember(initial.id) { mutableStateOf(initial.bustCm.toString()) }
    var waistCm by remember(initial.id) { mutableStateOf(initial.waistCm.toString()) }
    var hipCm by remember(initial.id) { mutableStateOf(initial.hipCm.toString()) }
    var bodyNotes by remember(initial.id) { mutableStateOf(initial.bodyNotes) }
    var hairEyesMarks by remember(initial.id) { mutableStateOf(initial.hairEyesMarks) }
    var styleMarks by remember(initial.id) { mutableStateOf(initial.styleMarks) }
    var platformPersona by remember(initial.id) { mutableStateOf(initial.platformPersona) }
    var creatorNiche by remember(initial.id) { mutableStateOf(initial.creatorNiche) }

    var publicPersona by remember(initial.id) { mutableStateOf(initial.publicPersona) }
    var privatePersona by remember(initial.id) { mutableStateOf(initial.privatePersona) }
    var speechStyle by remember(initial.id) { mutableStateOf(initial.speechStyle) }
    var backstory by remember(initial.id) { mutableStateOf(initial.backstory) }
    var hobbiesText by remember(initial.id) { mutableStateOf(initial.hobbies.joinToString(", ")) }
    var flawsAndQuirks by remember(initial.id) { mutableStateOf(initial.flawsAndQuirks) }
    var boundaries by remember(initial.id) { mutableStateOf(initial.boundaries) }

    var nsfwStyle by remember(initial.id) { mutableStateOf(initial.nsfwPreferences.style) }
    var nsfwDynamics by remember(initial.id) { mutableStateOf(initial.nsfwPreferences.dynamics) }
    var nsfwTurnOns by remember(initial.id) { mutableStateOf(initial.nsfwPreferences.turnOns.joinToString(", ")) }
    var nsfwFetish by remember(initial.id) { mutableStateOf(initial.nsfwPreferences.fetishTags.joinToString(", ")) }
    var nsfwPacing by remember(initial.id) { mutableStateOf(initial.nsfwPreferences.pacing) }
    var nsfwLimits by remember(initial.id) { mutableStateOf(initial.nsfwPreferences.limits) }

    var proNarration by remember(initial.id) { mutableStateOf(initial.proProfile.selfNarration) }
    var proVoiceSocial by remember(initial.id) { mutableStateOf(initial.proProfile.voiceSocial.joinToString("\n")) }
    var proVoiceInner by remember(initial.id) { mutableStateOf(initial.proProfile.voiceInner.joinToString("\n")) }
    var proVoiceOthers by remember(initial.id) { mutableStateOf(initial.proProfile.voiceOthers.joinToString("\n")) }
    var proAuthorNotes by remember(initial.id) { mutableStateOf(initial.proProfile.authorNotes) }
    var proAnchors by remember(initial.id) {
        mutableStateOf(
            initial.proProfile.lifeAnchors.joinToString("\n") { a ->
                if (a.title.isNotBlank()) "${a.title}：${a.detail}" else a.detail
            },
        )
    }

    var naiIdentity by remember(initial.id) { mutableStateOf(initial.naiIdentityTags) }
    var naiFaceclaimTag by remember(initial.id) { mutableStateOf(initial.naiFaceclaimTag) }
    var naiFaceclaimUc by remember(initial.id) { mutableStateOf(initial.naiFaceclaimUc) }
    var naiEveryday by remember(initial.id) { mutableStateOf(initial.naiOutfitEveryday) }
    var naiPrivate by remember(initial.id) { mutableStateOf(initial.naiOutfitPrivate) }
    var naiGlam by remember(initial.id) { mutableStateOf(initial.naiOutfitGlam) }
    var naiExtraUc by remember(initial.id) { mutableStateOf(initial.naiExtraUc) }

    var appLine by remember(initial.id) { mutableStateOf(initial.lineUnlocked) }
    var appX by remember(initial.id) { mutableStateOf(initial.appsEnabled.x) }
    var appOf by remember(initial.id) { mutableStateOf(initial.appsEnabled.onlyfans) }
    var appPhub by remember(initial.id) { mutableStateOf(initial.appsEnabled.phub) }
    var appDating by remember(initial.id) { mutableStateOf(initial.appsEnabled.dating) }
    var appPure by remember(initial.id) { mutableStateOf(initial.appsEnabled.pure) }
    var appVelvet by remember(initial.id) { mutableStateOf(initial.appsEnabled.velvet) }
    var xHandle by remember(initial.id) { mutableStateOf(initial.xHandle) }
    var xAltHandle by remember(initial.id) { mutableStateOf(initial.xAltHandle) }
    var ofPrice by remember(initial.id) { mutableStateOf(if (initial.ofPriceUsd > 0.0) initial.ofPriceUsd.toString() else "") }
    var velvetRate by remember(initial.id) { mutableStateOf(if (initial.velvetRateJpy > 0) initial.velvetRateJpy.toString() else "") }
    var velvetTier by remember(initial.id) { mutableStateOf(initial.velvetTier) }
    var velvetTagsText by remember(initial.id) { mutableStateOf(initial.velvetTags.joinToString(", ")) }

    var statIsVirgin by remember(initial.id) { mutableStateOf(initial.intimateStats.isVirgin) }
    var statRelStatus by remember(initial.id) { mutableStateOf(initial.intimateStats.relationshipStatus.ifBlank { "单身" }) }
    var statRelNote by remember(initial.id) { mutableStateOf(initial.intimateStats.relationshipNote) }
    var statPartnerCount by remember(initial.id) { mutableStateOf(initial.intimateStats.partnerCount.toString()) }
    var statUserSexCount by remember(initial.id) { mutableStateOf(initial.intimateStats.userSexCount.toString()) }
    var statUserOralCount by remember(initial.id) { mutableStateOf(initial.intimateStats.userOralCount.toString()) }
    var statUserPaizuriCount by remember(initial.id) { mutableStateOf(initial.intimateStats.userPaizuriCount.toString()) }
    var statUserAnalCount by remember(initial.id) { mutableStateOf(initial.intimateStats.userAnalCount.toString()) }
    var statOtherSexCount by remember(initial.id) { mutableStateOf(initial.intimateStats.otherSexCount.toString()) }
    var statOtherOralCount by remember(initial.id) { mutableStateOf(initial.intimateStats.otherOralCount.toString()) }
    var statOtherPaizuriCount by remember(initial.id) { mutableStateOf(initial.intimateStats.otherPaizuriCount.toString()) }
    var statOtherAnalCount by remember(initial.id) { mutableStateOf(initial.intimateStats.otherAnalCount.toString()) }
    var statVirginityNote by remember(initial.id) { mutableStateOf(initial.intimateStats.virginityLostNote) }

    val editorDataRev by api.dataVersion.collectAsState()
    val editorExpandingList by api.expandingCharacters.collectAsState()
    val isCurrentlyExpanding = remember(editorExpandingList, current.id, current.isExpanding) {
        editorExpandingList.any { it.id == current.id } || current.isExpanding
    }
    var saving by remember { mutableStateOf(false) }
    var renderingMode by remember { mutableStateOf<String?>(null) }
    var confirmDelete by remember { mutableStateOf(false) }

    var memoryBundle by remember(initial.id) { mutableStateOf(CharacterMemoryBundle()) }
    var loadingMemories by remember(initial.id) { mutableStateOf(!isNew) }
    var compressingMemories by remember(initial.id) { mutableStateOf(false) }
    var showAddMemoryDialog by remember { mutableStateOf(false) }
    var newMemoryText by remember { mutableStateOf("") }
    var newMemoryImportance by remember { mutableIntStateOf(4) }

    fun refreshMemories() {
        if (isNew) return
        scope.launch {
            loadingMemories = true
            runCatching {
                memoryBundle = api.getCharacterMemories(current.id)
            }
            loadingMemories = false
        }
    }

    LaunchedEffect(current.id, isNew) {
        if (!isNew) refreshMemories()
    }

    // Live auto-sync when background Pro expansion finishes while user is viewing this profile!
    LaunchedEffect(editorDataRev) {
        if (!isNew) {
            val fresh = api.cachedCharacters.find { it.id == current.id }
            if (fresh != null && (fresh.source != current.source || fresh.backstory.length != current.backstory.length || fresh.avatarUrl != current.avatarUrl || fresh.platformPersona != current.platformPersona || fresh.styleMarks != current.styleMarks)) {
                current = fresh
                secretSide = fresh.secretSide
                styleMarks = fresh.styleMarks
                platformPersona = fresh.platformPersona
                creatorNiche = fresh.creatorNiche
                publicPersona = fresh.publicPersona
                privatePersona = fresh.privatePersona
                speechStyle = fresh.speechStyle
                backstory = fresh.backstory
                hobbiesText = fresh.hobbies.joinToString(", ")
                flawsAndQuirks = fresh.flawsAndQuirks
                boundaries = fresh.boundaries
                nsfwStyle = fresh.nsfwPreferences.style
                nsfwDynamics = fresh.nsfwPreferences.dynamics
                nsfwTurnOns = fresh.nsfwPreferences.turnOns.joinToString(", ")
                nsfwFetish = fresh.nsfwPreferences.fetishTags.joinToString(", ")
                nsfwPacing = fresh.nsfwPreferences.pacing
                nsfwLimits = fresh.nsfwPreferences.limits
                proNarration = fresh.proProfile.selfNarration
                proVoiceSocial = fresh.proProfile.voiceSocial.joinToString("\n")
                proVoiceInner = fresh.proProfile.voiceInner.joinToString("\n")
                proVoiceOthers = fresh.proProfile.voiceOthers.joinToString("\n")
                proAuthorNotes = fresh.proProfile.authorNotes
                proAnchors = fresh.proProfile.lifeAnchors.joinToString("\n") { a ->
                    if (a.title.isNotBlank()) "${a.title}：${a.detail}" else a.detail
                }
                naiIdentity = fresh.naiIdentityTags
                naiFaceclaimTag = fresh.naiFaceclaimTag
                naiFaceclaimUc = fresh.naiFaceclaimUc
                naiEveryday = fresh.naiOutfitEveryday
                naiPrivate = fresh.naiOutfitPrivate
                naiGlam = fresh.naiOutfitGlam
                appLine = fresh.lineUnlocked
                appX = fresh.appsEnabled.x
                appOf = fresh.appsEnabled.onlyfans
                appPhub = fresh.appsEnabled.phub
                appDating = fresh.appsEnabled.dating
                appPure = fresh.appsEnabled.pure
                appVelvet = fresh.appsEnabled.velvet
                xHandle = fresh.xHandle
                ofPrice = if (fresh.ofPriceUsd > 0.0) fresh.ofPriceUsd.toString() else ""
                velvetRate = if (fresh.velvetRateJpy > 0) fresh.velvetRateJpy.toString() else ""
                velvetTier = fresh.velvetTier
                velvetTagsText = fresh.velvetTags.joinToString(", ")
                statIsVirgin = fresh.intimateStats.isVirgin
                statRelStatus = fresh.intimateStats.relationshipStatus.ifBlank { "单身" }
                statRelNote = fresh.intimateStats.relationshipNote
                statPartnerCount = fresh.intimateStats.partnerCount.toString()
                statUserSexCount = fresh.intimateStats.userSexCount.toString()
                statUserOralCount = fresh.intimateStats.userOralCount.toString()
                statUserPaizuriCount = fresh.intimateStats.userPaizuriCount.toString()
                statUserAnalCount = fresh.intimateStats.userAnalCount.toString()
                statOtherSexCount = fresh.intimateStats.otherSexCount.toString()
                statOtherOralCount = fresh.intimateStats.otherOralCount.toString()
                statOtherPaizuriCount = fresh.intimateStats.otherPaizuriCount.toString()
                statOtherAnalCount = fresh.intimateStats.otherAnalCount.toString()
                statVirginityNote = fresh.intimateStats.virginityLostNote
                refreshMemories()
            }
        }
    }

    fun splitTags(raw: String): List<String> =
        raw.split(",", "，", "、", "\n").map { it.trim() }.filter { it.isNotEmpty() }

    fun splitLines(raw: String): List<String> =
        raw.lines().map { it.trim() }.filter { it.isNotEmpty() }

    fun parseAnchors(raw: String): List<LifeAnchor> =
        splitLines(raw).map { line ->
            val sepIdx = line.indexOf('：').takeIf { it > 0 } ?: line.indexOf(':').takeIf { it > 0 } ?: -1
            if (sepIdx > 0) {
                LifeAnchor(line.substring(0, sepIdx).trim(), line.substring(sepIdx + 1).trim())
            } else {
                LifeAnchor("生活锚点", line)
            }
        }

    fun buildProfile(): CharacterProfile = current.copy(
        gender = gender,
        name = name.trim().ifBlank { "未命名" },
        englishName = englishName.trim(),
        age = (age.toIntOrNull() ?: 24).coerceAtLeast(18),
        nationality = nationality.trim().ifBlank { "日本" },
        tokyoWard = tokyoWard.trim().ifBlank { "涩谷" },
        occupation = occupation.trim(),
        secretSide = secretSide.trim(),
        heightCm = (heightCm.toIntOrNull() ?: 165).coerceIn(145, 195),
        weightKg = (weightKg.toIntOrNull() ?: 48).coerceIn(36, 95),
        cupSize = cupSize.trim().uppercase().ifBlank { "D" },
        bustCm = (bustCm.toIntOrNull() ?: 88).coerceIn(70, 125),
        waistCm = (waistCm.toIntOrNull() ?: 58).coerceIn(45, 95),
        hipCm = (hipCm.toIntOrNull() ?: 89).coerceIn(72, 125),
        bodyNotes = bodyNotes.trim(),
        hairEyesMarks = hairEyesMarks.trim(),
        styleMarks = styleMarks.trim(),
        platformPersona = platformPersona.trim(),
        creatorNiche = creatorNiche.trim(),
        publicPersona = publicPersona.trim(),
        privatePersona = privatePersona.trim(),
        speechStyle = speechStyle.trim(),
        backstory = backstory.trim(),
        hobbies = splitTags(hobbiesText),
        flawsAndQuirks = flawsAndQuirks.trim(),
        boundaries = boundaries.trim(),
        nsfwPreferences = NsfwPreferences(
            style = nsfwStyle.trim(),
            dynamics = nsfwDynamics.trim(),
            turnOns = splitTags(nsfwTurnOns),
            fetishTags = splitTags(nsfwFetish),
            pacing = nsfwPacing.trim(),
            limits = nsfwLimits.trim(),
        ),
        proProfile = ProProfile(
            selfNarration = proNarration.trim(),
            voiceSocial = splitLines(proVoiceSocial),
            voiceInner = splitLines(proVoiceInner),
            voiceOthers = splitLines(proVoiceOthers),
            authorNotes = proAuthorNotes.trim(),
            lifeAnchors = parseAnchors(proAnchors),
        ),
        intimateStats = run {
            val uSex = if (statIsVirgin) 0 else (statUserSexCount.toIntOrNull() ?: 0).coerceAtLeast(0)
            val uOral = (statUserOralCount.toIntOrNull() ?: 0).coerceAtLeast(0)
            val uPai = (statUserPaizuriCount.toIntOrNull() ?: 0).coerceAtLeast(0)
            val uAnal = (statUserAnalCount.toIntOrNull() ?: 0).coerceAtLeast(0)
            val oSex = if (statIsVirgin) 0 else (statOtherSexCount.toIntOrNull() ?: 0).coerceAtLeast(0)
            val oOral = (statOtherOralCount.toIntOrNull() ?: 0).coerceAtLeast(0)
            val oPai = (statOtherPaizuriCount.toIntOrNull() ?: 0).coerceAtLeast(0)
            val oAnal = (statOtherAnalCount.toIntOrNull() ?: 0).coerceAtLeast(0)
            IntimateStats(
                isVirgin = statIsVirgin,
                partnerCount = (statPartnerCount.toIntOrNull() ?: 0).coerceAtLeast(0),
                partners = current.intimateStats.partners,
                userSexCount = uSex,
                userOralCount = uOral,
                userPaizuriCount = uPai,
                userAnalCount = uAnal,
                otherSexCount = oSex,
                otherOralCount = oOral,
                otherPaizuriCount = oPai,
                otherAnalCount = oAnal,
                relationshipStatus = statRelStatus.ifBlank { "单身" },
                relationshipNote = statRelNote.trim(),
                virginityLostNote = statVirginityNote.trim(),
            )
        },
        naiIdentityTags = naiIdentity.trim(),
        naiFaceclaimTag = naiFaceclaimTag.trim(),
        naiFaceclaimUc = naiFaceclaimUc.trim(),
        naiOutfitEveryday = naiEveryday.trim(),
        naiOutfitPrivate = naiPrivate.trim(),
        naiOutfitGlam = naiGlam.trim(),
        naiExtraUc = naiExtraUc.trim(),
        appsEnabled = AppsEnabled(line = true, x = appX, onlyfans = appOf, phub = appPhub, dating = appDating, velvet = appVelvet, pure = appPure),
        lineUnlocked = appLine,
        isLocked = current.isLocked,
        velvetAvailable = appVelvet,
        xHandle = if (appX) xHandle.trim() else "",
        xAltHandle = if (appX) xAltHandle.trim() else "",
        ofPriceUsd = if (appOf) (ofPrice.toDoubleOrNull() ?: 14.99) else 0.0,
        velvetRateJpy = if (appVelvet) (velvetRate.toIntOrNull() ?: 25000) else 0,
        velvetTier = if (appVelvet) velvetTier.trim() else "",
        velvetTags = if (appVelvet) splitTags(velvetTagsText) else emptyList(),
    )

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(IosBg)
            .statusBarsPadding()
            .navigationBarsPadding()
            .imePadding(),
    ) {
        // iOS Modal Sheet Header
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .background(Color(0xFF000000))
                .padding(horizontal = 8.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            TextButton(onClick = onBack) {
                Text("返回", color = IosBlue, fontSize = 15.sp)
            }
            Column(modifier = Modifier.weight(1f), horizontalAlignment = Alignment.CenterHorizontally) {
                Text(
                    if (isNew) "新建角色" else current.name,
                    color = Color.White,
                    fontWeight = FontWeight.SemiBold,
                    fontSize = 17.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    "${heightCm}cm · ${cupSize}杯 · B${bustCm}/W${waistCm}/H${hipCm}",
                    color = IosSub,
                    fontSize = 11.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            if (!isNew && current.source != "preset") {
                IconButton(
                    onClick = {
                        val nextLocked = !current.isLocked
                        current = current.copy(isLocked = nextLocked)
                        scope.launch {
                            runCatching {
                                val updated = api.toggleCharacterLock(current.id, nextLocked)
                                current = updated
                                onSaved(updated)
                                onToast("角色工坊", if (nextLocked) "已锁定 ${updated.name}（清理保护中）" else "已取消锁定")
                            }.onFailure {
                                onToast("操作失败", it.message ?: "")
                            }
                        }
                    },
                    modifier = Modifier.size(34.dp),
                ) {
                    Icon(
                        if (current.isLocked) Icons.Default.Lock else Icons.Default.LockOpen,
                        contentDescription = if (current.isLocked) "已锁定" else "未锁定",
                        tint = if (current.isLocked) Color(0xFFFFD60A) else IosSub,
                        modifier = Modifier.size(19.dp),
                    )
                }
            }
            if (!isNew) {
                IconButton(onClick = { onOpenLineChat(current.id) }, modifier = Modifier.size(34.dp)) {
                    Icon(Icons.AutoMirrored.Filled.Chat, contentDescription = "LINE", tint = AppColors.LineGreen, modifier = Modifier.size(20.dp))
                }
            }
            TextButton(
                onClick = {
                    if (saving) return@TextButton
                    saving = true
                    scope.launch {
                        runCatching {
                            val saved = api.saveCharacter(buildProfile(), isNew = isNew)
                            current = saved
                            onSaved(saved)
                            onToast("已保存", "${saved.name} 的档案已更新")
                        }.onFailure {
                            onToast("保存失败", it.message ?: "")
                        }
                        saving = false
                    }
                },
                enabled = !saving,
            ) {
                Text(if (saving) "保存中" else "完成", color = IosBlue, fontWeight = FontWeight.Bold, fontSize = 15.sp)
            }
        }
        HorizontalDivider(color = IosSep, thickness = 0.6.dp)

        Column(
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            // Centered iOS Contacts Portrait + 3-Outfit Test Render Strip
            Column(
                modifier = Modifier.fillMaxWidth(),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                val avatarFull = api.resolveMediaUrl(current.avatarUrl)
                val avatarThumb = api.resolveThumbUrl(current.avatarUrl, 360)
                Box(
                    modifier = Modifier
                        .size(104.dp)
                        .clip(CircleShape)
                        .background(IosGroup)
                        .clickable(enabled = avatarFull.isNotBlank()) {
                            onOpenImage(avatarFull, "${current.name} · ${current.bodySummary}")
                        },
                    contentAlignment = Alignment.Center,
                ) {
                    if (avatarThumb.isNotBlank()) {
                        AsyncImage(model = avatarThumb, contentDescription = current.name, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
                    } else {
                        Icon(Icons.Default.Person, contentDescription = null, tint = IosSub, modifier = Modifier.size(44.dp))
                    }
                }
                val activePortraitRenders by api.activeMediaRenders.collectAsState()
                val anyPortraitBusy = renderingMode != null ||
                    listOf("everyday", "private", "glam").any { activePortraitRenders.contains("portrait:${current.id}:$it") }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                    listOf(
                        Triple("everyday", "重绘头像", true),
                        Triple("private", "私密试妆", false),
                        Triple("glam", "礼服试妆", false),
                    ).forEach { (mode, label, asAvatar) ->
                        val busy = renderingMode == mode || activePortraitRenders.contains("portrait:${current.id}:$mode")
                        Surface(
                            color = IosGroup,
                            shape = RoundedCornerShape(12.dp),
                            modifier = Modifier
                                .weight(1f)
                                .clickable(enabled = !anyPortraitBusy) {
                                    renderingMode = mode
                                    scope.launch {
                                        val saved = runCatching {
                                            api.saveCharacter(buildProfile(), isNew = isNew)
                                        }.onFailure {
                                            onToast("保存失败", it.message ?: "")
                                        }.getOrNull()
                                        renderingMode = null
                                        if (saved != null) {
                                            current = saved
                                            api.renderPortraitInBackground(
                                                charId = saved.id,
                                                charName = saved.name,
                                                outfitMode = mode,
                                                label = label,
                                                setAsAvatar = asAvatar || saved.avatarUrl.isBlank(),
                                                nsfw = mode == "private",
                                            ) { rendered ->
                                                current = rendered
                                                onSaved(rendered)
                                            }
                                        }
                                    }
                                },
                        ) {
                            Box(Modifier.padding(vertical = 10.dp), contentAlignment = Alignment.Center) {
                                if (busy) {
                                    CircularProgressIndicator(modifier = Modifier.size(15.dp), strokeWidth = 1.8.dp, color = IosBlue)
                                } else {
                                    Text(label, color = IosBlue, fontSize = 13.sp, fontWeight = FontWeight.Medium)
                                }
                            }
                        }
                    }
                }
            }

            if (!isNew) {
                Surface(color = IosGroup, shape = RoundedCornerShape(12.dp), modifier = Modifier.fillMaxWidth()) {
                    Row(
                        modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text("在手机各 App 中启用此角色", color = Color.White, fontSize = 14.sp, fontWeight = FontWeight.Medium)
                            Text("关闭后将隐藏于 LINE/X/OF/PHub/外出，资料与记忆永久保留", color = IosSub, fontSize = 12.sp)
                        }
                        Switch(
                            checked = current.isEnabled,
                            onCheckedChange = { nextEnabled ->
                                current = current.copy(isEnabled = nextEnabled)
                                scope.launch {
                                    runCatching {
                                        val updated = api.toggleCharacterEnabled(current.id, nextEnabled)
                                        current = updated
                                        onSaved(updated)
                                    }.onFailure {
                                        onToast("切换失败", it.message ?: "")
                                    }
                                }
                            },
                            colors = SwitchDefaults.colors(
                                checkedThumbColor = Color.White,
                                checkedTrackColor = Color(0xFF30D158),
                            ),
                        )
                    }
                }
            }

            if (!isNew && (current.source == "ambient" || isCurrentlyExpanding)) {
                Surface(
                    color = IosBlue.copy(alpha = 0.16f),
                    shape = RoundedCornerShape(12.dp),
                    border = BorderStroke(0.5.dp, Color(0xFF38383A)),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 14.dp, vertical = 11.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Text(
                                if (isCurrentlyExpanding) "正在由 Pro 模型深度细化中…" else "偶遇路人轻量壳子",
                                color = Color.White,
                                fontSize = 14.sp,
                                fontWeight = FontWeight.SemiBold,
                            )
                            Text(
                                if (isCurrentlyExpanding) "完成后会通知你"
                                else "根据发过的内容更新档案",
                                color = Color(0xFFC7C7CC),
                                fontSize = 12.sp,
                            )
                        }
                        Surface(
                            color = if (isCurrentlyExpanding) Color(0xFF2C2C2E) else IosBlue,
                            shape = RoundedCornerShape(8.dp),
                            modifier = Modifier.clickable(enabled = !isCurrentlyExpanding) {
                                api.expandCharacterInBackground(current.id, current.name)
                                onToast("已开始后台细化", "${current.name} 的档案整理中")
                            },
                        ) {
                            Box(Modifier.padding(horizontal = 12.dp, vertical = 8.dp), contentAlignment = Alignment.Center) {
                                if (isCurrentlyExpanding) {
                                    CircularProgressIndicator(modifier = Modifier.size(14.dp), strokeWidth = 1.8.dp, color = IosBlue)
                                } else {
                                    Text("一键补全", color = Color.White, fontSize = 13.sp, fontWeight = FontWeight.Bold)
                                }
                            }
                        }
                    }
                }
            }

            if (!isNew) {
                var showEditStateDialog by remember(current.id) { mutableStateOf(false) }
                var editingMemory by remember(current.id) { mutableStateOf<CharacterMemoryItem?>(null) }

                if (showEditStateDialog) {
                    val stCur = memoryBundle.state
                    var eLoc by remember(stCur) { mutableStateOf(stCur.currentLocation) }
                    var eAct by remember(stCur) { mutableStateOf(stCur.currentActivity) }
                    var eOut by remember(stCur) { mutableStateOf(stCur.currentOutfit) }
                    var eRec by remember(stCur) { mutableStateOf(stCur.recentExperience) }
                    var eTho by remember(stCur) { mutableStateOf(stCur.innerThought) }
                    var eImp by remember(stCur) { mutableStateOf(stCur.userImpression) }
                    var savingState by remember { mutableStateOf(false) }
                    AlertDialog(
                        onDismissRequest = { if (!savingState) showEditStateDialog = false },
                        containerColor = IosGroup,
                        title = { Text("编辑实时状态与眼中的你", color = Color.White, fontSize = 16.sp, fontWeight = FontWeight.Bold) },
                        text = {
                            Column(
                                modifier = Modifier.fillMaxWidth().heightIn(max = 420.dp).verticalScroll(rememberScrollState()),
                                verticalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                StudioField("眼中的你（她怎么看你）", eImp, { eImp = it }, minLines = 2)
                                StudioField("心里话", eTho, { eTho = it }, minLines = 2)
                                StudioField("所在地点", eLoc, { eLoc = it })
                                StudioField("当前状态", eAct, { eAct = it }, minLines = 2)
                                StudioField("穿着打扮", eOut, { eOut = it })
                                StudioField("最近经历", eRec, { eRec = it }, minLines = 2)
                            }
                        },
                        confirmButton = {
                            TextButton(
                                enabled = !savingState,
                                onClick = {
                                    savingState = true
                                    scope.launch {
                                        runCatching {
                                            val updatedSt = api.updateCharacterStateFields(
                                                charId = current.id,
                                                currentLocation = eLoc,
                                                currentActivity = eAct,
                                                currentOutfit = eOut,
                                                recentExperience = eRec,
                                                innerThought = eTho,
                                                userImpression = eImp,
                                            )
                                            memoryBundle = memoryBundle.copy(state = updatedSt)
                                            onToast("已保存", "状态与眼中的你已更新")
                                        }.onFailure {
                                            onToast("保存失败", it.message ?: "请稍后重试")
                                        }
                                        savingState = false
                                        showEditStateDialog = false
                                    }
                                },
                            ) { Text("保存", color = IosBlue, fontWeight = FontWeight.Bold) }
                        },
                        dismissButton = {
                            TextButton(enabled = !savingState, onClick = { showEditStateDialog = false }) { Text("取消", color = IosSub) }
                        },
                    )
                }

                editingMemory?.let { memTarget ->
                    var mTime by remember(memTarget.id) { mutableStateOf(memTarget.worldTimeLabel) }
                    var mSum by remember(memTarget.id) { mutableStateOf(memTarget.summary) }
                    var savingMem by remember(memTarget.id) { mutableStateOf(false) }
                    AlertDialog(
                        onDismissRequest = { if (!savingMem) editingMemory = null },
                        containerColor = IosGroup,
                        title = { Text("编辑记忆", color = Color.White, fontSize = 16.sp, fontWeight = FontWeight.Bold) },
                        text = {
                            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                StudioField("时间（如 10月28日 周三 15:36）", mTime, { mTime = it })
                                StudioField("记忆内容", mSum, { mSum = it }, minLines = 4)
                            }
                        },
                        confirmButton = {
                            TextButton(
                                enabled = !savingMem && mSum.isNotBlank(),
                                onClick = {
                                    savingMem = true
                                    scope.launch {
                                        runCatching {
                                            val updated = api.updateCharacterMemory(memTarget.id, mSum, mTime)
                                            val refreshed = memoryBundle.memories
                                                .map { if (it.id == updated.id) updated else it }
                                                .sortedByDescending { it.worldTimeMs }
                                            memoryBundle = memoryBundle.copy(memories = refreshed)
                                            onToast("记忆已更新", updated.worldTimeLabel)
                                        }.onFailure {
                                            onToast("保存失败", it.message ?: "请稍后重试")
                                        }
                                        savingMem = false
                                        editingMemory = null
                                    }
                                },
                            ) { Text("保存", color = IosBlue, fontWeight = FontWeight.Bold) }
                        },
                        dismissButton = {
                            TextButton(enabled = !savingMem, onClick = { editingMemory = null }) { Text("取消", color = IosSub) }
                        },
                    )
                }

                IosEditorSection("记忆") {
                    val st = memoryBundle.state
                    if (loadingMemories && memoryBundle.memories.isEmpty()) {
                        LinearProgressIndicator(modifier = Modifier.fillMaxWidth(), color = IosBlue)
                    }
                    if (!st.isEmpty) {
                        Column(modifier = Modifier.fillMaxWidth()) {
                            listOf(
                                "所在" to st.currentLocation,
                                "状态" to st.currentActivity,
                                "穿着" to st.currentOutfit,
                                "最近" to st.recentExperience,
                                "心里话" to st.innerThought,
                                "眼中的你" to st.userImpression,
                                "约定" to st.activePromises.joinToString("\n") { p ->
                                    (if (p.worldTime.isNotBlank()) "${p.worldTime}　" else "") + p.content
                                },
                            ).filter { it.second.isNotBlank() }.forEachIndexed { index, (label, value) ->
                                if (index > 0) HorizontalDivider(color = Color(0xFF38383A), thickness = 0.5.dp)
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clickable { showEditStateDialog = true }
                                        .padding(vertical = 9.dp),
                                    verticalAlignment = Alignment.Top,
                                ) {
                                    Text(label, color = IosSub, fontSize = 13.sp, modifier = Modifier.width(64.dp))
                                    Text(value, color = Color.White, fontSize = 14.sp, lineHeight = 21.sp, modifier = Modifier.weight(1f))
                                    if (label != "约定") {
                                        Icon(Icons.Default.Edit, contentDescription = "编辑", tint = IosSub.copy(alpha = 0.6f), modifier = Modifier.size(14.dp).padding(top = 3.dp))
                                    }
                                }
                            }
                        }
                    }

                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                        Surface(
                            color = IosBlue.copy(alpha = 0.2f),
                            shape = RoundedCornerShape(8.dp),
                            modifier = Modifier
                                .weight(1.15f)
                                .clickable(enabled = !compressingMemories) {
                                    compressingMemories = true
                                    scope.launch {
                                        runCatching {
                                            memoryBundle = api.compressCharacterMemories(current.id, force = true)
                                            onToast("记忆已整理", "${current.name} 的对话记忆与状态已同步")
                                        }.onFailure {
                                            onToast("整理失败", it.message ?: "请稍后重试")
                                        }
                                        compressingMemories = false
                                    }
                                },
                        ) {
                            Box(Modifier.padding(vertical = 9.dp, horizontal = 6.dp), contentAlignment = Alignment.Center) {
                                if (compressingMemories) {
                                    CircularProgressIndicator(modifier = Modifier.size(14.dp), strokeWidth = 1.8.dp, color = IosBlue)
                                } else {
                                    val suffix = if (memoryBundle.uncompressedLineCount > 0) " (${memoryBundle.uncompressedLineCount})" else ""
                                    Text("整理压缩$suffix", color = IosBlue, fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
                                }
                            }
                        }
                        Surface(
                            color = Color(0xFF2C2C2E),
                            shape = RoundedCornerShape(8.dp),
                            modifier = Modifier
                                .weight(0.85f)
                                .clickable { showEditStateDialog = true },
                        ) {
                            Box(Modifier.padding(vertical = 9.dp, horizontal = 6.dp), contentAlignment = Alignment.Center) {
                                Text("编辑状态", color = Color.White, fontSize = 12.5.sp, fontWeight = FontWeight.Medium, maxLines = 1)
                            }
                        }
                        Surface(
                            color = Color(0xFF2C2C2E),
                            shape = RoundedCornerShape(8.dp),
                            modifier = Modifier
                                .weight(0.95f)
                                .clickable { showAddMemoryDialog = true },
                        ) {
                            Box(Modifier.padding(vertical = 9.dp, horizontal = 6.dp), contentAlignment = Alignment.Center) {
                                Text("+ 记记忆", color = Color.White, fontSize = 12.5.sp, fontWeight = FontWeight.Medium, maxLines = 1)
                            }
                        }
                    }

                    if (memoryBundle.memories.isEmpty() && !loadingMemories) {
                        Text(
                            "还没有记忆。",
                            color = IosSub,
                            fontSize = 12.sp,
                            lineHeight = 16.sp,
                        )
                    } else {
                        val initialCollapsedCount = 6
                        val expandStep = 8
                        var visibleMemoryCount by remember(current.id) { mutableStateOf(initialCollapsedCount) }
                        val totalMemories = memoryBundle.memories.size
                        val shownCount = visibleMemoryCount.coerceAtMost(totalMemories)
                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            memoryBundle.memories.take(shownCount).forEach { mem ->
                                val srcLabel = when (mem.source) {
                                    "compressed" -> "对话压缩"
                                    "line" -> "LINE"
                                    "x" -> "X动态"
                                    "x_alt" -> "X小号"
                                    "onlyfans" -> "OnlyFans"
                                    "phub" -> "PornHub"
                                    "dating" -> "Tinder"
                                    "pure" -> "Pure"
                                    "velvet" -> "Velvet"
                                    "offline" -> "线下"
                                    "offscreen" -> "台下日常"
                                    "rollup" -> "阶段总览"
                                    else -> "手动记忆"
                                }
                                Surface(
                                    color = Color(0xFF000000),
                                    shape = RoundedCornerShape(12.dp),
                                    modifier = Modifier.fillMaxWidth().clickable { editingMemory = mem },
                                ) {
                                    Row(
                                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp),
                                        verticalAlignment = Alignment.Top,
                                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                                    ) {
                                        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                                            Text(
                                                "${mem.worldTimeLabel.ifBlank { "时间线" }} · $srcLabel",
                                                color = IosBlue,
                                                fontSize = 12.sp,
                                                fontWeight = FontWeight.SemiBold,
                                            )
                                            Text(
                                                mem.summary,
                                                color = Color(0xFFE5E5EA),
                                                fontSize = 13.sp,
                                                lineHeight = 18.sp,
                                            )
                                        }
                                        IconButton(
                                            onClick = { editingMemory = mem },
                                            modifier = Modifier.size(26.dp),
                                        ) {
                                            Icon(Icons.Default.Edit, contentDescription = "编辑记忆", tint = IosSub, modifier = Modifier.size(15.dp))
                                        }
                                        IconButton(
                                            onClick = {
                                                scope.launch {
                                                    runCatching {
                                                        api.deleteCharacterMemory(mem.id)
                                                        memoryBundle = memoryBundle.copy(
                                                            memories = memoryBundle.memories.filterNot { it.id == mem.id },
                                                        )
                                                    }
                                                }
                                            },
                                            modifier = Modifier.size(26.dp),
                                        ) {
                                            Icon(Icons.Default.DeleteOutline, contentDescription = "删除记忆", tint = IosSub, modifier = Modifier.size(16.dp))
                                        }
                                    }
                                }
                            }
                            if (totalMemories > initialCollapsedCount) {
                                val remaining = (totalMemories - shownCount).coerceAtLeast(0)
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                ) {
                                    if (remaining > 0) {
                                        val nextBatch = minOf(expandStep, remaining)
                                        Surface(
                                            color = Color(0xFF2C2C2E),
                                            shape = RoundedCornerShape(10.dp),
                                            modifier = Modifier
                                                .weight(1f)
                                                .clickable {
                                                    visibleMemoryCount = (visibleMemoryCount + expandStep).coerceAtMost(totalMemories)
                                                },
                                        ) {
                                            Box(
                                                modifier = Modifier.padding(vertical = 9.dp, horizontal = 10.dp),
                                                contentAlignment = Alignment.Center,
                                            ) {
                                                Text(
                                                    "展开更多 +$nextBatch（还剩 $remaining 条）",
                                                    color = IosBlue,
                                                    fontSize = 12.5.sp,
                                                    fontWeight = FontWeight.SemiBold,
                                                )
                                            }
                                        }
                                    }
                                    if (shownCount > initialCollapsedCount) {
                                        Surface(
                                            color = Color(0xFF2C2C2E),
                                            shape = RoundedCornerShape(10.dp),
                                            modifier = Modifier
                                                .let { if (remaining == 0) it.fillMaxWidth() else it }
                                                .clickable { visibleMemoryCount = initialCollapsedCount },
                                        ) {
                                            Box(
                                                modifier = Modifier.padding(vertical = 9.dp, horizontal = 14.dp),
                                                contentAlignment = Alignment.Center,
                                            ) {
                                                Text(
                                                    if (remaining == 0) "已展开全部 $totalMemories 条 · 点击收起" else "收起",
                                                    color = IosSub,
                                                    fontSize = 12.5.sp,
                                                    fontWeight = FontWeight.Medium,
                                                )
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }



            if (isMale) {
                IosEditorSection("男性联系人设定（LINE 专用）") {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        StudioField("姓名", name, { name = it }, Modifier.weight(1f))
                        StudioField("年龄", age, { age = it }, Modifier.width(80.dp), numeric = true)
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        StudioField("常驻街区", tokyoWard, { tokyoWard = it }, Modifier.weight(1f))
                        StudioField("职业 / 身份", occupation, { occupation = it }, Modifier.weight(1f))
                    }
                    StudioField(
                        "人物设定（简单长文本，直接用于 LINE 对话与记忆）",
                        backstory.ifBlank { publicPersona },
                        { v -> backstory = v; publicPersona = v.take(140) },
                        Modifier.fillMaxWidth(),
                        minLines = 6,
                    )
                }
            }

            if (!isMale) {
            IosEditorSection("感情状态与私密履历 · 实时统计") {
                Text("当前感情状态 / 是否有男友", color = IosSub, fontSize = 12.sp, fontWeight = FontWeight.Medium)
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(7.dp),
                    verticalArrangement = Arrangement.spacedBy(7.dp),
                ) {
                    listOf(
                        "单身" to Color(0xFF636366),
                        "有男友" to Color(0xFFFF9F0A),
                        "暧昧中" to Color(0xFF0A84FF),
                        "已婚" to Color(0xFFFF453A),
                        "与你交往中" to AppColors.LineGreen,
                    ).forEach { (statusOpt, accent) ->
                        ToggleChip(
                            label = statusOpt,
                            checked = statRelStatus == statusOpt,
                            accent = accent,
                        ) {
                            statRelStatus = statusOpt
                        }
                    }
                }
                StudioField("感情说明", statRelNote, { statRelNote = it }, minLines = 2)

                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    ToggleChip(
                        label = if (statIsVirgin) "处女：是" else "处女：否",
                        checked = statIsVirgin,
                        accent = Color(0xFF0A84FF),
                    ) {
                        val next = !statIsVirgin
                        statIsVirgin = next
                        if (next) {
                            statUserSexCount = "0"
                            statOtherSexCount = "0"
                        }
                    }
                }

                val uSexVal = (statUserSexCount.toIntOrNull() ?: 0).coerceAtLeast(0)
                val oSexVal = (statOtherSexCount.toIntOrNull() ?: 0).coerceAtLeast(0)
                val uOralVal = (statUserOralCount.toIntOrNull() ?: 0).coerceAtLeast(0)
                val oOralVal = (statOtherOralCount.toIntOrNull() ?: 0).coerceAtLeast(0)
                val uPaiVal = (statUserPaizuriCount.toIntOrNull() ?: 0).coerceAtLeast(0)
                val oPaiVal = (statOtherPaizuriCount.toIntOrNull() ?: 0).coerceAtLeast(0)
                val uAnalVal = (statUserAnalCount.toIntOrNull() ?: 0).coerceAtLeast(0)
                val oAnalVal = (statOtherAnalCount.toIntOrNull() ?: 0).coerceAtLeast(0)

                val totSex = if (statIsVirgin) 0 else (uSexVal + oSexVal)
                val totOral = uOralVal + oOralVal
                val totPai = uPaiVal + oPaiVal
                val totAnal = uAnalVal + oAnalVal

                Text("生涯总计", color = IosSub, fontSize = 12.sp, fontWeight = FontWeight.Medium)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    StudioField("经历人数", statPartnerCount, { statPartnerCount = it }, Modifier.weight(1f), numeric = true)
                    StudioField(
                        "总做爱",
                        totSex.toString(),
                        { raw ->
                            val target = (raw.toIntOrNull() ?: 0).coerceAtLeast(0)
                            if (target > 0) statIsVirgin = false
                            if (target < uSexVal) {
                                statUserSexCount = target.toString()
                                statOtherSexCount = "0"
                            } else {
                                statOtherSexCount = (target - uSexVal).toString()
                            }
                        },
                        Modifier.weight(1f),
                        numeric = true,
                    )
                    StudioField(
                        "总口交",
                        totOral.toString(),
                        { raw ->
                            val target = (raw.toIntOrNull() ?: 0).coerceAtLeast(0)
                            if (target < uOralVal) {
                                statUserOralCount = target.toString()
                                statOtherOralCount = "0"
                            } else {
                                statOtherOralCount = (target - uOralVal).toString()
                            }
                        },
                        Modifier.weight(1f),
                        numeric = true,
                    )
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    StudioField(
                        "总乳交",
                        totPai.toString(),
                        { raw ->
                            val target = (raw.toIntOrNull() ?: 0).coerceAtLeast(0)
                            if (target < uPaiVal) {
                                statUserPaizuriCount = target.toString()
                                statOtherPaizuriCount = "0"
                            } else {
                                statOtherPaizuriCount = (target - uPaiVal).toString()
                            }
                        },
                        Modifier.weight(1f),
                        numeric = true,
                    )
                    StudioField(
                        "总肛交",
                        totAnal.toString(),
                        { raw ->
                            val target = (raw.toIntOrNull() ?: 0).coerceAtLeast(0)
                            if (target < uAnalVal) {
                                statUserAnalCount = target.toString()
                                statOtherAnalCount = "0"
                            } else {
                                statOtherAnalCount = (target - uAnalVal).toString()
                            }
                        },
                        Modifier.weight(1f),
                        numeric = true,
                    )
                }

                Surface(
                    color = Color(0xFF1C1C1E),
                    shape = RoundedCornerShape(12.dp),
                    border = BorderStroke(0.5.dp, Color(0xFF38383A)),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Column(
                        modifier = Modifier.padding(10.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Text(
                            "与你的亲密次数",
                            color = Color(0xFF0A84FF),
                            fontSize = 12.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            StudioField(
                                "与你做爱",
                                statUserSexCount,
                                {
                                    statUserSexCount = it
                                    if ((it.toIntOrNull() ?: 0) > 0) statIsVirgin = false
                                },
                                Modifier.weight(1f),
                                numeric = true,
                            )
                            StudioField("与你口交", statUserOralCount, { statUserOralCount = it }, Modifier.weight(1f), numeric = true)
                        }
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            StudioField("与你乳交", statUserPaizuriCount, { statUserPaizuriCount = it }, Modifier.weight(1f), numeric = true)
                            StudioField("与你肛交", statUserAnalCount, { statUserAnalCount = it }, Modifier.weight(1f), numeric = true)
                        }
                    }
                }
                StudioField("初夜记录", statVirginityNote, { statVirginityNote = it }, minLines = 2)
            }

            IosEditorSection("基础资料") {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    StudioField("姓名", name, { name = it }, Modifier.weight(1f))
                    StudioField("英文/昵称", englishName, { englishName = it }, Modifier.weight(1f))
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    StudioField("年龄", age, { age = it }, Modifier.weight(0.7f), numeric = true)
                    StudioField("国籍", nationality, { nationality = it }, Modifier.weight(1f))
                    StudioField("街区", tokyoWard, { tokyoWard = it }, Modifier.weight(1f))
                }
                StudioField("职业", occupation, { occupation = it })
                StudioField("私下侧面", secretSide, { secretSide = it }, minLines = 2)
            }

            IosEditorSection("身材与三围") {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    StudioField("身高 cm", heightCm, { heightCm = it }, Modifier.weight(1f), numeric = true)
                    StudioField("体重 kg", weightKg, { weightKg = it }, Modifier.weight(1f), numeric = true)
                    StudioField("罩杯", cupSize, { cupSize = it }, Modifier.weight(0.9f))
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    StudioField("胸围 B", bustCm, { bustCm = it }, Modifier.weight(1f), numeric = true)
                    StudioField("腰围 W", waistCm, { waistCm = it }, Modifier.weight(1f), numeric = true)
                    StudioField("臀围 H", hipCm, { hipCm = it }, Modifier.weight(1f), numeric = true)
                }
                StudioField("身材质感与细节", bodyNotes, { bodyNotes = it }, minLines = 2)
                StudioField("五官发型与外貌细节", hairEyesMarks, { hairEyesMarks = it }, minLines = 2)
                StudioField("妆造饰品与个人标志", styleMarks, { styleMarks = it }, minLines = 2)
            }

            IosEditorSection("平台设定与创作赛道") {
                StudioField("平台人设与发帖口吻", platformPersona, { platformPersona = it }, minLines = 3)
                StudioField("创作赛道与偏好底线", creatorNiche, { creatorNiche = it }, minLines = 3)
            }

            IosEditorSection("性格与语言") {
                StudioField("对外表现", publicPersona, { publicPersona = it }, minLines = 2)
                StudioField("私下性格", privatePersona, { privatePersona = it }, minLines = 2)
                StudioField("说话风格", speechStyle, { speechStyle = it }, minLines = 2)
                StudioField("背景故事 / 完整人生经历", backstory, { backstory = it }, minLines = 6)
                StudioField("兴趣爱好（逗号分隔）", hobbiesText, { hobbiesText = it })
                StudioField("小毛病 / 真实习惯", flawsAndQuirks, { flawsAndQuirks = it })
                StudioField("边界与原则", boundaries, { boundaries = it })
            }

            IosEditorSection("立体深度档案 · Pro") {
                StudioField("第一人称自述独白", proNarration, { proNarration = it }, minLines = 5)
                StudioField("声部一 · 社会对外语感（每行一条）", proVoiceSocial, { proVoiceSocial = it }, minLines = 2)
                StudioField("声部二 · 内心私密语感（每行一条）", proVoiceInner, { proVoiceInner = it }, minLines = 2)
                StudioField("声部三 · 他者背后评价（每行一条）", proVoiceOthers, { proVoiceOthers = it }, minLines = 2)
                StudioField("声部四 · 作者防 OOC 校准笔记", proAuthorNotes, { proAuthorNotes = it }, minLines = 3)
                StudioField("可触摸的生活锚点（每行 标题：细节）", proAnchors, { proAnchors = it }, minLines = 3)
            }

            IosEditorSection("成人向 NSFW 偏好") {
                StudioField("核心风格", nsfwStyle, { nsfwStyle = it }, minLines = 2)
                StudioField("主被动倾向", nsfwDynamics, { nsfwDynamics = it }, minLines = 2)
                StudioField("敏感点 / 开关（逗号分隔）", nsfwTurnOns, { nsfwTurnOns = it }, minLines = 2)
                StudioField("XP 标签（逗号分隔）", nsfwFetish, { nsfwFetish = it }, minLines = 2)
                StudioField("节奏偏好", nsfwPacing, { nsfwPacing = it }, minLines = 2)
                StudioField("底线", nsfwLimits, { nsfwLimits = it })
            }

            IosEditorSection("NovelAI V5 绑定提示词") {
                StudioField("底层外貌锚点 (faceclaim_tag)", naiFaceclaimTag, { naiFaceclaimTag = it })
                StudioField("防串台负向词 (faceclaim_uc)", naiFaceclaimUc, { naiFaceclaimUc = it }, minLines = 2)
                StudioField("外貌固定词 (identity)", naiIdentity, { naiIdentity = it }, minLines = 3)
                StudioField("日常穿搭 (everyday)", naiEveryday, { naiEveryday = it }, minLines = 2)
                StudioField("私密穿搭 (private)", naiPrivate, { naiPrivate = it }, minLines = 2)
                StudioField("夜场礼服 (glam)", naiGlam, { naiGlam = it }, minLines = 2)
                StudioField("专属负面词 (extra_uc)", naiExtraUc, { naiExtraUc = it })
            }

            IosEditorSection("平台分布与定价") {
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(7.dp),
                    verticalArrangement = Arrangement.spacedBy(7.dp),
                ) {
                    ToggleChip("LINE", appLine, AppColors.LineGreen) { appLine = !appLine }
                    ToggleChip("X", appX, AppColors.XBlue) { appX = !appX }
                    ToggleChip("OnlyFans", appOf, AppColors.OfBlue) { appOf = !appOf }
                    ToggleChip("PornHub", appPhub, AppColors.PhOrange) { appPhub = !appPhub }
                    ToggleChip("Tinder", appDating, AppColors.SparkPink) { appDating = !appDating }
                    ToggleChip("Pure", appPure, AppColors.PureCrimson) { appPure = !appPure }
                    ToggleChip("Velvet", appVelvet, AppColors.VelvetGold) { appVelvet = !appVelvet }
                }
                if (appX) {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        StudioField("X 主号", xHandle, { xHandle = it }, Modifier.weight(1f))
                        StudioField("X 小号（可选）", xAltHandle, { xAltHandle = it }, Modifier.weight(1f))
                    }
                }
                if (appOf || appVelvet) {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        if (appOf) {
                            StudioField("OF 月费 USD", ofPrice, { ofPrice = it }, Modifier.weight(1f), numeric = true)
                        }
                        if (appVelvet) {
                            StudioField("Velvet 基础单价 JPY", velvetRate, { velvetRate = it }, Modifier.weight(1f), numeric = true)
                        }
                    }
                }
                if (appVelvet) {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        StudioField("Velvet 定位短签（选填）", velvetTier, { velvetTier = it }, Modifier.weight(0.45f))
                        StudioField("Velvet 服务标签（逗号分隔）", velvetTagsText, { velvetTagsText = it }, Modifier.weight(0.55f))
                    }
                }
            }

            }

            if (!isNew) {
                Surface(
                    color = IosGroup,
                    shape = RoundedCornerShape(12.dp),
                    modifier = Modifier.fillMaxWidth().clickable { confirmDelete = true },
                ) {
                    Box(Modifier.padding(vertical = 13.dp), contentAlignment = Alignment.Center) {
                        Text("删除此角色", color = Color(0xFFFF453A), fontSize = 15.sp, fontWeight = FontWeight.Medium)
                    }
                }
            }

            Spacer(Modifier.height(20.dp))
        }
    }

    if (showAddMemoryDialog) {
        AlertDialog(
            onDismissRequest = { showAddMemoryDialog = false },
            containerColor = IosGroup,
            title = { Text("为 ${current.name} 记一条记忆", color = Color.White, fontSize = 17.sp, fontWeight = FontWeight.Bold) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text("按当前时间记录。", color = IosSub, fontSize = 13.sp)
                    OutlinedTextField(
                        value = newMemoryText,
                        onValueChange = { newMemoryText = it },
                        placeholder = { Text("例如：答应周末晚上一起去表参道吃甜品", color = IosSub, fontSize = 13.sp) },
                        minLines = 3,
                        maxLines = 5,
                        colors = iosTextFieldColors(),
                        shape = RoundedCornerShape(12.dp),
                        textStyle = LocalTextStyle.current.copy(fontSize = 14.sp, color = Color.White),
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text("重要度", color = IosSub, fontSize = 13.sp)
                        (1..5).forEach { lvl ->
                            val sel = newMemoryImportance == lvl
                            Surface(
                                color = if (sel) IosBlue else Color(0xFF2C2C2E),
                                shape = RoundedCornerShape(8.dp),
                                modifier = Modifier.clickable { newMemoryImportance = lvl },
                            ) {
                                Text(
                                    "$lvl",
                                    color = Color.White,
                                    fontSize = 13.sp,
                                    fontWeight = if (sel) FontWeight.Bold else FontWeight.Normal,
                                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
                                )
                            }
                        }
                    }
                }
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        val txt = newMemoryText.trim()
                        if (txt.isBlank()) return@TextButton
                        showAddMemoryDialog = false
                        newMemoryText = ""
                        scope.launch {
                            runCatching {
                                val added = api.addCharacterMemory(current.id, txt, importance = newMemoryImportance)
                                memoryBundle = memoryBundle.copy(memories = listOf(added) + memoryBundle.memories)
                                onToast("已记录记忆", "${current.name} 已同步到时间线")
                            }.onFailure {
                                onToast("添加失败", it.message ?: "")
                            }
                        }
                    },
                ) {
                    Text("保存记忆", color = IosBlue, fontWeight = FontWeight.Bold)
                }
            },
            dismissButton = {
                TextButton(onClick = { showAddMemoryDialog = false }) { Text("取消", color = Color.White) }
            },
        )
    }

    if (confirmDelete) {
        AlertDialog(
            onDismissRequest = { confirmDelete = false },
            containerColor = IosGroup,
            title = { Text("删除 ${current.name}？", color = Color.White) },
            text = { Text("将同时移除她在各平台的档案记录。", color = IosSub) },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmDelete = false
                        scope.launch {
                            runCatching {
                                api.deleteCharacter(current.id)
                                onDeleted()
                            }
                        }
                    },
                ) {
                    Text("删除", color = Color(0xFFFF453A), fontWeight = FontWeight.Bold)
                }
            },
            dismissButton = {
                TextButton(onClick = { confirmDelete = false }) { Text("取消", color = IosBlue) }
            },
        )
    }
}

@Composable
private fun IosEditorSection(title: String, content: @Composable ColumnScope.() -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(
            title.uppercase(),
            color = IosSub,
            fontSize = 13.sp,
            fontWeight = FontWeight.Medium,
            modifier = Modifier.padding(start = 6.dp),
        )
        Surface(color = IosGroup, shape = RoundedCornerShape(14.dp), modifier = Modifier.fillMaxWidth()) {
            Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                content()
            }
        }
    }
}

@Composable
private fun StudioField(
    label: String,
    value: String,
    onValueChange: (String) -> Unit,
    modifier: Modifier = Modifier.fillMaxWidth(),
    minLines: Int = 1,
    numeric: Boolean = false,
) {
    OutlinedTextField(
        value = value,
        onValueChange = onValueChange,
        label = { Text(label, fontSize = 12.sp) },
        minLines = minLines,
        maxLines = if (minLines == 1) 1 else if (minLines >= 5) 16 else 6,
        singleLine = minLines == 1,
        keyboardOptions = if (numeric) KeyboardOptions(keyboardType = KeyboardType.Number) else KeyboardOptions.Default,
        colors = iosTextFieldColors(),
        shape = RoundedCornerShape(12.dp),
        textStyle = LocalTextStyle.current.copy(fontSize = 14.sp, color = Color.White),
        modifier = modifier,
    )
}

@Composable
private fun iosTextFieldColors() = OutlinedTextFieldDefaults.colors(
    focusedBorderColor = IosBlue,
    unfocusedBorderColor = Color(0xFF38383A),
    focusedTextColor = Color.White,
    unfocusedTextColor = Color(0xFFE5E5EA),
    focusedLabelColor = IosBlue,
    unfocusedLabelColor = IosSub,
    cursorColor = IosBlue,
    focusedContainerColor = Color(0xFF000000),
    unfocusedContainerColor = Color(0xFF000000),
)

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun RollChipGroup(
    title: String,
    options: List<String>,
    selected: String,
    onSelect: (String) -> Unit,
    customValue: String = "",
    onCustomValueChange: ((String) -> Unit)? = null,
    customPlaceholder: String = "输入自定义内容",
) {
    val allOptions = if (onCustomValueChange != null) options + "自定义" else options
    Surface(color = IosGroup, shape = RoundedCornerShape(14.dp), modifier = Modifier.fillMaxWidth()) {
        Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(title, color = Color(0xFFE5E5EA), fontWeight = FontWeight.SemiBold, fontSize = 13.sp)
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(7.dp),
                verticalArrangement = Arrangement.spacedBy(7.dp),
            ) {
                allOptions.forEach { opt ->
                    val isSel = selected == opt
                    val isCustomChip = opt == "自定义"
                    Surface(
                        color = if (isSel) IosBlue else IosField,
                        shape = RoundedCornerShape(99.dp),
                        border = if (isCustomChip && !isSel) BorderStroke(0.7.dp, Color(0xFF48484A)) else null,
                        modifier = Modifier.clickable { onSelect(opt) },
                    ) {
                        Text(
                            if (isCustomChip && isSel && customValue.isNotBlank()) "自定义：$customValue" else opt,
                            color = Color.White,
                            fontSize = 13.sp,
                            fontWeight = if (isSel) FontWeight.SemiBold else FontWeight.Normal,
                            maxLines = 1,
                            softWrap = false,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                        )
                    }
                }
            }
            if (onCustomValueChange != null && selected == "自定义") {
                OutlinedTextField(
                    value = customValue,
                    onValueChange = onCustomValueChange,
                    placeholder = { Text(customPlaceholder, color = IosSub, fontSize = 13.sp) },
                    singleLine = true,
                    colors = iosTextFieldColors(),
                    shape = RoundedCornerShape(12.dp),
                    textStyle = LocalTextStyle.current.copy(fontSize = 14.sp, color = Color.White),
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        }
    }
}

@Composable
private fun ToggleChip(label: String, checked: Boolean, accent: Color, onToggle: () -> Unit) {
    Surface(
        color = if (checked) accent.copy(alpha = 0.22f) else IosField,
        shape = RoundedCornerShape(99.dp),
        border = BorderStroke(0.8.dp, if (checked) accent else Color.Transparent),
        modifier = Modifier.clickable(onClick = onToggle),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(5.dp),
        ) {
            Box(Modifier.size(6.dp).clip(CircleShape).background(if (checked) accent else IosSub))
            Text(label, color = if (checked) Color.White else Color(0xFFAEAEB2), fontSize = 13.sp, maxLines = 1, softWrap = false)
        }
    }
}

@Composable
private fun MiniAppTag(label: String, @Suppress("UNUSED_PARAMETER") color: Color) {
    Text(
        label,
        color = Color(0xFFAEAEB2),
        fontSize = 11.sp,
        maxLines = 1,
        softWrap = false,
        modifier = Modifier.clip(RoundedCornerShape(4.dp)).background(Color(0xFF2C2C2E))
            .padding(horizontal = 5.dp, vertical = 2.dp),
    )
}
