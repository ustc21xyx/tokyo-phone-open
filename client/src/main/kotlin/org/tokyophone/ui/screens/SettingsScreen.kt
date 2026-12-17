package org.tokyophone.ui.screens

import org.tokyophone.platform.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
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
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.foundation.text.BasicTextField
import org.tokyophone.ui.components.LightboxState
import kotlinx.coroutines.launch
import org.tokyophone.data.ApiClient
import org.tokyophone.model.*
import org.tokyophone.ui.components.PhoneHomeGesturePill
import java.util.Locale

internal val SetBg = Color(0xFF10141D)
internal val SetGroup = Color(0xFF1D232E)
internal val SetSep = Color(0xFF2B3444)
internal val SetBlue = Color(0xFF5DAEFF)
internal val SetGreen = Color(0xFF30D158)
internal val SetRed = Color(0xFFFF453A)
internal val SetSub = Color(0xFFA7B3C6)
internal val SetPanelOutline = Color(0xFF31394A)

private enum class SettingsPage(val title: String, val editable: Boolean = false) {
    CLOCK("世界时钟"),
    MODEL("对话模型", editable = true),
    DRAW("绘图", editable = true),
    IDENTITY("个人身份", editable = true),
    QUEUE("绘图队列"),
    SAVES("世界树与存档"),
    UPDATE("应用更新"),
}

private enum class ModelTarget(val label: String, val title: String) {
    MAIN("主对话模型 ID", "主对话模型"),
    PRO("Pro 模型 ID（外出正文 / 抽卡 / 补全）", "Pro 模型"),
    AGENT("AI 编剧模型 ID（建角、选皮与改设）", "AI 编剧模型");

    fun value(settings: AppSettings) = when (this) {
        MAIN -> settings.llmModel
        PRO -> settings.proProfileModel
        AGENT -> settings.worldAgentModel
    }

    fun change(settings: AppSettings, model: String) = when (this) {
        MAIN -> settings.copy(llmModel = model)
        PRO -> settings.copy(proProfileModel = model)
        AGENT -> settings.copy(worldAgentModel = model)
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun SettingsScreen(
    api: ApiClient,
    activeRenderCount: Int,
    onBack: () -> Unit = {},
    onBackHome: () -> Unit,
    onPreview: (LightboxState) -> Unit,
    onToast: (String, String) -> Unit,
    onSettingsSaved: () -> Unit,
    onAccountSettings: (() -> Unit)? = null,
) {
    val scope = rememberCoroutineScope()
    var section by remember { mutableStateOf<SettingsPage?>(null) }

    var settings by remember { mutableStateOf(AppSettings()) }
    var savedSettings by remember { mutableStateOf<AppSettings?>(null) }
    var worldClock by remember { mutableStateOf(WorldClock()) }
    var clockLoading by remember { mutableStateOf(false) }
    val clockUpdates = rememberClockUpdates(api, onToast) { updated ->
        worldClock = updated
        onSettingsSaved()
    }
    var loadingSettings by remember { mutableStateOf(true) }
    var saving by remember { mutableStateOf(false) }
    var availableModels by remember { mutableStateOf<List<String>>(emptyList()) }
    var showModelPicker by remember { mutableStateOf(false) }
    var modelPickerTarget by remember { mutableStateOf(ModelTarget.MAIN) }
    var loadingModels by remember { mutableStateOf(false) }
    var testingModel by remember { mutableStateOf(false) }
    var modelTestStatus by remember { mutableStateOf<Pair<Boolean, String>?>(null) }

    var saves by remember { mutableStateOf<List<SaveSlot>>(emptyList()) }
    var currentWorldline by remember { mutableStateOf<WorldlineState?>(null) }

    val updates = rememberAppUpdates(api, onToast)

    fun loadSaves() {
        scope.launch {
            runCatching {
                val ov = api.getSavesOverview()
                saves = ov.saves
                currentWorldline = ov.currentWorldline
            }
        }
    }

    fun loadClock() {
        if (clockLoading) return
        clockLoading = true
        scope.launch {
            try {
                worldClock = api.getWorldClock()
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                onToast("世界时钟", e.message ?: "读取失败")
            } finally {
                clockLoading = false
            }
        }
    }

    val liveTime = rememberWorldClockTime(worldClock, active = section == null || section == SettingsPage.CLOCK)

    fun loadServerSettings() {
        scope.launch {
            loadingSettings = true
            savedSettings = null
            loadClock()
            loadSaves()
            if (api.supportsInAppApkUpdate) updates.check(silent = true)
            runCatching {
                val loaded = api.getSettings()
                settings = loaded
                savedSettings = loaded
            }.onFailure {
                if (it is kotlinx.coroutines.CancellationException) throw it
                onToast("设置", it.message ?: "读取失败")
            }
            loadingSettings = false
        }
    }

    fun openModelPicker(target: ModelTarget) {
        if (loadingModels) return
        loadingModels = true
        modelPickerTarget = target
        scope.launch {
            runCatching { api.getModels() }.onSuccess { models ->
                if (models.isEmpty()) {
                    onToast("对话模型", "模型接口未返回可选模型，可以手动填写模型 ID")
                } else if (section == SettingsPage.MODEL) {
                    availableModels = models.distinct()
                    showModelPicker = true
                }
            }.onFailure {
                onToast("对话模型", "读取模型列表失败，可以手动填写模型 ID")
            }
            loadingModels = false
        }
    }

    LaunchedEffect(api) { loadServerSettings() }
    BackHandler(enabled = section != null) { section = null }

    val page = section
    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(SetBg)
            .statusBarsPadding()
            .imePadding(),
    ) {
        Box(modifier = Modifier.fillMaxWidth().height(48.dp).padding(horizontal = 4.dp)) {
            Box(Modifier.align(Alignment.CenterStart)) {
                IosBackButton(if (page == null) "桌面" else "设置") { if (page == null) onBack() else section = null }
            }
            if (page != null) {
                Text(
                    page.title,
                    color = Color.White,
                    fontSize = 17.sp,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier.align(Alignment.Center),
                )
            }
            val unsaved = savedSettings != null && settings != savedSettings
            if (page?.editable == true || (page == null && unsaved)) {
                TextButton(
                    onClick = {
                        if (saving || loadingSettings) return@TextButton
                        val previous = savedSettings ?: return@TextButton
                        val submitted = settings
                        saving = true
                        scope.launch {
                            try {
                                val saved = api.saveSettings(submitted, previous)
                                // Additional edits made during the request remain unsaved, never discarded.
                                if (settings == submitted) {
                                    settings = saved
                                    savedSettings = saved
                                } else {
                                    savedSettings = submitted
                                }
                                onToast("已保存", "设置已同步")
                                onSettingsSaved()
                            } catch (e: kotlinx.coroutines.CancellationException) {
                                throw e
                            } catch (e: Exception) {
                                onToast("保存失败", e.message ?: "网络连接失败")
                            } finally {
                                saving = false
                            }
                        }
                    },
                    enabled = unsaved && !saving && !loadingSettings,
                    modifier = Modifier.align(Alignment.CenterEnd),
                ) {
                    Text(if (saving) "保存中" else "保存", color = if (unsaved) SetBlue else SetSub, fontWeight = FontWeight.SemiBold, fontSize = 17.sp)
                }
            }
        }

        if (page == null) {
            Column(
                modifier = Modifier
                    .weight(1f)
                    .align(Alignment.CenterHorizontally)
                    .widthIn(max = 580.dp)
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState())
                    .padding(start = 20.dp, end = 20.dp, bottom = 24.dp),
                verticalArrangement = Arrangement.spacedBy(20.dp),
            ) {
                Column(verticalArrangement = Arrangement.spacedBy(5.dp)) {
                    Text("设置", color = Color.White, fontSize = 36.sp, fontWeight = FontWeight.Bold)
                    Text("管理这台手机与你的东京世界", color = SetSub, fontSize = 14.sp)
                }
                if (onAccountSettings != null) {
                    Row(
                        modifier = Modifier.fillMaxWidth()
                            .clip(RoundedCornerShape(20.dp))
                            .background(Brush.horizontalGradient(listOf(Color(0xFF263A63), SetGroup)))
                            .border(1.dp, SetPanelOutline, RoundedCornerShape(20.dp))
                            .clickable(onClick = onAccountSettings).padding(14.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(14.dp),
                    ) {
                        Box(
                            Modifier.size(48.dp).clip(CircleShape).background(Color(0x404E9CF7)),
                            contentAlignment = Alignment.Center,
                        ) { Icon(Icons.Default.Person, contentDescription = null, tint = Color.White, modifier = Modifier.size(32.dp)) }
                        Column(Modifier.weight(1f)) {
                            Text("账号与同步", color = Color.White, fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
                            Text("登录、模型接口与绘图密钥", color = Color(0xFFC1D2F0), fontSize = 13.sp)
                        }
                        Icon(Icons.Default.ChevronRight, contentDescription = null, tint = Color(0xFF636366))
                    }
                }
                SettingsCategory("世界与创作") {
                    SettingsRow(
                        Icons.Default.Schedule, Color(0xFFFF9F0A), "世界时钟",
                        when {
                            liveTime == null -> if (clockLoading) "同步中…" else "未同步"
                            worldClock.stopped -> "已暂停"
                            else -> liveTime.worldClockTime()
                        },
                    ) { section = SettingsPage.CLOCK }
                    SettingsRow(Icons.Default.Forum, Color(0xFF30D158), "对话模型", settings.llmModel) { section = SettingsPage.MODEL }
                    SettingsRow(
                        Icons.Default.Brush, Color(0xFFBF5AF2), "绘图",
                        when {
                            savedSettings == null -> "—"
                            settings.naiModel == DrawingModel.V45 -> "V4.5 Full"
                            settings.naiEffort == "high" -> "V5 高精度"
                            else -> "V5 常规"
                        },
                    ) { section = SettingsPage.DRAW }
                    SettingsRow(Icons.Default.Person, Color(0xFF0A84FF), "个人身份", settings.userName, last = true) {
                        section = SettingsPage.IDENTITY
                    }
                }
                SettingsCategory("存档与应用") {
                    SettingsRow(
                        Icons.Default.Collections, Color(0xFF5AC8FA), "绘图队列",
                        if (activeRenderCount > 0) "$activeRenderCount 个进行中" else "空闲",
                    ) { section = SettingsPage.QUEUE }
                    SettingsRow(
                        Icons.Default.AccountTree,
                        Color(0xFF32ADE6),
                        "世界树与存档",
                        currentWorldline?.worldlineLabel?.takeIf { it.isNotBlank() }
                            ?.let { "$it · ${saves.size} 节点" } ?: "${saves.size} 个节点",
                    ) {
                        section = SettingsPage.SAVES
                        loadSaves()
                    }
                    val hasNewUpdate = updates.hasNewApk
                    SettingsRow(
                        Icons.Default.SystemUpdate,
                        if (hasNewUpdate) SetGreen else SetBlue,
                        "应用更新",
                        if (hasNewUpdate) "发现新版本 v${updates.info?.versionName}" else updates.version,
                        last = true,
                        highlight = hasNewUpdate,
                    ) {
                        section = SettingsPage.UPDATE
                        if (updates.info == null) updates.check()
                    }
                }
            }
        } else if (page == SettingsPage.SAVES) {
            WorldTreeSection(
                api = api,
                saves = saves,
                currentWorldline = currentWorldline,
                onRefreshSaves = { loadSaves() },
                onWorldMutated = { onSettingsSaved() },
                onToast = onToast,
                modifier = Modifier.weight(1f).fillMaxWidth(),
            )
        } else if (page.editable && savedSettings == null) {
            Box(Modifier.weight(1f).fillMaxWidth().padding(20.dp), contentAlignment = Alignment.Center) {
                if (loadingSettings) {
                    CircularProgressIndicator(color = SetBlue)
                } else {
                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        Text("无法加载设置", color = Color.White, fontWeight = FontWeight.SemiBold)
                        TextButton(onClick = ::loadServerSettings) { Text("重新加载") }
                    }
                }
            }
        } else if (page != SettingsPage.QUEUE) {
            Column(
                modifier = Modifier
                    .weight(1f)
                    .align(Alignment.CenterHorizontally)
                    .widthIn(max = 580.dp)
                    .fillMaxWidth()
                    .verticalScroll(org.tokyophone.ui.components.rememberPersistedScrollState(api, "settings:${page.name.lowercase(Locale.ROOT)}"))
                    .padding(horizontal = 16.dp, vertical = 8.dp),
                verticalArrangement = Arrangement.spacedBy(18.dp),
            ) {
                if (page == SettingsPage.CLOCK) {
                    when {
                        clockLoading -> LinearProgressIndicator(Modifier.fillMaxWidth(), color = SetBlue)
                        liveTime == null -> IosSettingsGroup {
                            Text("暂时无法同步世界时间", color = Color.White)
                            TextButton(onClick = ::loadClock) { Text("重新加载") }
                        }
                        else -> ClockSettings(api, worldClock, liveTime, clockUpdates, onToast)
                    }
                }

                // 2. LLM model configuration
                if (page == SettingsPage.MODEL) IosSettingsGroup {
                    ModelTarget.entries.forEach { target ->
                        IosInput(target.label, target.value(settings)) { settings = target.change(settings, it) }
                        TextButton(onClick = { openModelPicker(target) }, enabled = !loadingModels) {
                            Text(if (loadingModels && modelPickerTarget == target) "读取中…" else "从接口选择${target.title}")
                        }
                        HorizontalDivider(color = SetSep, thickness = 0.6.dp)
                    }

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(modifier = Modifier.weight(1f).padding(end = 10.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Text("接口连通性测试", color = Color.White, fontSize = 14.sp, fontWeight = FontWeight.Medium)
                            val testMsg = modelTestStatus
                            Text(
                                text = when {
                                    testingModel -> "正在测试连接…"
                                    testMsg != null -> testMsg.second
                                    else -> "检测当前模型 API 是否可达并校验可用模型数"
                                },
                                color = when {
                                    testingModel -> SetSub
                                    testMsg == null -> SetSub
                                    testMsg.first -> SetGreen
                                    else -> SetRed
                                },
                                fontSize = 12.sp,
                                lineHeight = 15.sp,
                            )
                        }
                        Surface(
                            color = Color(0xFF2C2C2E),
                            shape = RoundedCornerShape(8.dp),
                            modifier = Modifier.clickable(enabled = !testingModel) {
                                testingModel = true
                                scope.launch {
                                    runCatching { api.testModelConnection(settings.llmModel) }
                                        .onSuccess { info ->
                                            val matchNote = when {
                                                info.targetModel.isBlank() -> ""
                                                info.modelFound -> " · 当前模型可用"
                                                else -> " · 未在列表中找到当前模型"
                                            }
                                            val msg = "已连通 · ${info.latencyMs}ms · 共 ${info.modelCount} 个模型$matchNote"
                                            modelTestStatus = true to msg
                                            onToast("模型接口已连通", msg)
                                        }
                                        .onFailure { err ->
                                            val msg = err.message ?: "连接失败"
                                            modelTestStatus = false to msg
                                            onToast("模型接口连接失败", msg)
                                        }
                                    testingModel = false
                                }
                            },
                        ) {
                            Box(Modifier.padding(horizontal = 12.dp, vertical = 7.dp)) {
                                Text(
                                    if (testingModel) "测试中…" else "测试连接",
                                    color = if (testingModel) SetSub else SetBlue,
                                    fontSize = 13.sp,
                                    fontWeight = FontWeight.SemiBold,
                                )
                            }
                        }
                    }

                }
                if (page == SettingsPage.MODEL) IosSettingsGroup {
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        Text("无响应超时", color = SetSub, fontSize = 12.sp)
                        Text("${settings.llmIdleTimeoutSec}秒", color = Color.White, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                    }
                    IosSlider(settings.llmIdleTimeoutSec.toFloat().coerceIn(20f, 180f), 20f..180f) {
                        settings = settings.copy(llmIdleTimeoutSec = it.toInt())
                    }

                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        Text("温度 Temperature", color = Color(0xFFE5E5EA), fontSize = 13.sp)
                        Text(String.format("%.2f", settings.llmTemperature), color = SetSub, fontSize = 13.sp)
                    }
                    IosSlider(settings.llmTemperature.toFloat().coerceIn(0.2f, 1.5f), 0.2f..1.5f) {
                        settings = settings.copy(llmTemperature = it.toDouble())
                    }

                }
                if (page == SettingsPage.MODEL) IosSettingsGroup {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(modifier = Modifier.weight(1f).padding(end = 10.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Text("东京世界暗线感知（修罗场 / 物理痕迹）", color = Color.White, fontSize = 14.sp, fontWeight = FontWeight.Medium)
                            Text(
                                if (settings.worldAwarenessEnabled) "开启：叙事层知晓你的伴侣关系网与近期行踪，严禁读心，仅靠香水/晚归/说漏嘴/偶遇自然触发张力"
                                else "关闭（纯净单线）：各角色完全隔离，互不知晓其他关系与行踪",
                                color = SetSub,
                                fontSize = 12.sp,
                                lineHeight = 15.sp,
                            )
                        }
                        Switch(
                            checked = settings.worldAwarenessEnabled,
                            onCheckedChange = { settings = settings.copy(worldAwarenessEnabled = it) },
                            colors = SwitchDefaults.colors(checkedTrackColor = SetGreen),
                        )
                    }

                    HorizontalDivider(color = SetSep, thickness = 0.6.dp)

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(modifier = Modifier.weight(1f).padding(end = 10.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Text("角色主动发 LINE 消息", color = Color.White, fontSize = 14.sp, fontWeight = FontWeight.Medium)
                            Text(
                                if (settings.proactiveLineEnabled) "开启：随世界时间推移，平时与你 LINE 聊得越多的角色越有概率自然发来新消息"
                                else "关闭：角色不会在后台自动发来 LINE 消息，仅在你主动聊天时回复",
                                color = SetSub,
                                fontSize = 12.sp,
                                lineHeight = 15.sp,
                            )
                        }
                        Switch(
                            checked = settings.proactiveLineEnabled,
                            onCheckedChange = { settings = settings.copy(proactiveLineEnabled = it) },
                            colors = SwitchDefaults.colors(checkedTrackColor = SetGreen),
                        )
                    }

                }
                if (page == SettingsPage.MODEL) IosSettingsGroup {
                    Text("全局尺度快捷预设", color = SetSub, fontSize = 13.sp)
                    Row(horizontalArrangement = Arrangement.spacedBy(7.dp), modifier = Modifier.fillMaxWidth()) {
                        listOf(
                            "微醺暧昧" to "整体偏向都市成年人微醺拉扯与暧昧氛围，亲密描写注重情绪张力和细节留白。",
                            "成人直球" to "成年 18+ 沉浸式角色扮演：对话、OnlyFans、PornHub 和私密互动完全忠于角色 NSFW 癖好与欲望，自然放开、直白有画面感，不回避成人话题与露骨调情。",
                            "高尺度放开" to "高尺度 18+ 无拘束成人角色扮演：只要贴合角色性格与当下关系氛围，对话、发图、OnlyFans 与 PornHub 均可大胆使用直白露骨的成人语言、脏话挑逗与具体感官描写，严禁道德说教或刻意降温。",
                        ).forEach { (label, preset) ->
                            val sel = settings.llmSystemExtra == preset
                            Surface(
                                color = if (sel) SetBlue else Color(0xFF2C2C2E),
                                shape = RoundedCornerShape(8.dp),
                                modifier = Modifier.weight(1f).clickable { settings = settings.copy(llmSystemExtra = preset) },
                            ) {
                                Box(Modifier.padding(vertical = 8.dp), contentAlignment = Alignment.Center) {
                                    Text(label, color = Color.White, fontSize = 12.sp, fontWeight = FontWeight.Medium, maxLines = 1, softWrap = false)
                                }
                            }
                        }
                    }
                    IosInput("全局补充指令", settings.llmSystemExtra, minLines = 3) {
                        settings = settings.copy(llmSystemExtra = it)
                    }
                }

                if (page == SettingsPage.DRAW) IosSettingsGroup {
                    DrawingAccount(api)
                    DrawingControls(settings, api.accountMode) { settings = it }
                }

                // 4. User Tokyo Identity
                if (page == SettingsPage.IDENTITY) IosSettingsGroup {
                    IosInput("称呼", settings.userName) { settings = settings.copy(userName = it) }
                    IosInput("常住街区", settings.userWard) { settings = settings.copy(userWard = it) }
                    IosInput("个人简介", settings.userBio, minLines = 2) { settings = settings.copy(userBio = it) }
                }


                if (page == SettingsPage.UPDATE) {
                    UpdateSection(updates)
                }

                Spacer(Modifier.height(14.dp))
            }
        } else {
            RenderQueueSection(api, onPreview, Modifier.weight(1f).fillMaxWidth())
        }

        PhoneHomeGesturePill(lightTheme = false, onGoHome = onBackHome)
    }

    if (showModelPicker) {
        val currentTargetModel = modelPickerTarget.value(settings)
        AlertDialog(
            onDismissRequest = { showModelPicker = false },
            containerColor = SetGroup,
            title = {
                Text(
                    "选择${modelPickerTarget.title}",
                    color = Color.White,
                    fontWeight = FontWeight.Bold,
                    fontSize = 17.sp,
                )
            },
            text = {
                LazyColumn(modifier = Modifier.heightIn(max = 360.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    items(availableModels) { m ->
                        val isCur = m == currentTargetModel
                        Surface(
                            color = if (isCur) SetBlue.copy(alpha = 0.24f) else Color(0xFF2C2C2E),
                            shape = RoundedCornerShape(8.dp),
                            modifier = Modifier.fillMaxWidth().clickable {
                                settings = modelPickerTarget.change(settings, m)
                                showModelPicker = false
                            },
                        ) {
                            Text(
                                m,
                                color = if (isCur) SetBlue else Color.White,
                                fontSize = 13.sp,
                                fontWeight = if (isCur) FontWeight.Bold else FontWeight.Normal,
                                modifier = Modifier.padding(horizontal = 10.dp, vertical = 9.dp),
                            )
                        }
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = { showModelPicker = false }) { Text("关闭", color = SetBlue) }
            },
        )
    }

}

@Composable
internal fun IosSettingsGroup(content: @Composable ColumnScope.() -> Unit) {
    Surface(color = SetGroup, shape = RoundedCornerShape(14.dp), modifier = Modifier.fillMaxWidth()) {
        Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            content()
        }
    }
}

@Composable
internal fun IosPillButton(label: String, active: Boolean, enabled: Boolean = true, onClick: () -> Unit) {
    Surface(
        color = if (active) Color(0xFF175EBE) else SetSep,
        shape = RoundedCornerShape(99.dp),
        modifier = Modifier.clickable(enabled = enabled, onClick = onClick),
    ) {
        Text(
            label,
            color = if (enabled || active) Color.White else SetSub,
            fontSize = 13.sp,
            fontWeight = if (active) FontWeight.SemiBold else FontWeight.Normal,
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
        )
    }
}

/** Grouped-list text field: caption above a filled, borderless input. */
@Composable
internal fun IosInput(
    label: String,
    value: String,
    minLines: Int = 1,
    secret: Boolean = false,
    enabled: Boolean = true,
    onValueChange: (String) -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(5.dp)) {
        Text(label, color = SetSub, fontSize = 12.sp)
        BasicTextField(
            value = value,
            onValueChange = onValueChange,
            enabled = enabled,
            singleLine = minLines == 1,
            minLines = minLines,
            maxLines = if (minLines == 1) 1 else 6,
            visualTransformation = if (secret) PasswordVisualTransformation() else VisualTransformation.None,
            textStyle = LocalTextStyle.current.copy(fontSize = 15.sp, color = Color.White),
            cursorBrush = SolidColor(SetBlue),
            modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(SetSep)
                .padding(horizontal = 12.dp, vertical = 11.dp),
        )
    }
}

@Composable
internal fun IosBackButton(label: String, onClick: () -> Unit) {
    Row(
        modifier = Modifier.height(44.dp).clip(RoundedCornerShape(10.dp)).clickable(onClickLabel = "返回", onClick = onClick)
            .padding(end = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(Icons.Default.ChevronLeft, contentDescription = "返回", tint = SetBlue, modifier = Modifier.size(30.dp))
        Text(label, color = SetBlue, fontSize = 17.sp)
    }
}

@Composable
private fun SettingsCategory(label: String, content: @Composable ColumnScope.() -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(label, color = SetSub, fontSize = 12.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(start = 4.dp))
        Surface(
            color = SetGroup,
            shape = RoundedCornerShape(18.dp),
            border = BorderStroke(1.dp, SetPanelOutline),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(content = content)
        }
    }
}

/** One category in the settings list: coloured icon, name, current value. */
@Composable
private fun SettingsRow(
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    tint: Color,
    title: String,
    value: String,
    last: Boolean = false,
    highlight: Boolean = false,
    onClick: () -> Unit,
) {
    Row(
        modifier = Modifier.fillMaxWidth().clickable(onClick = onClick).heightIn(min = 54.dp).padding(start = 14.dp, end = 10.dp, top = 6.dp, bottom = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        Box(Modifier.size(30.dp).clip(RoundedCornerShape(7.dp)).background(tint), contentAlignment = Alignment.Center) {
            Icon(icon, contentDescription = null, tint = Color.White, modifier = Modifier.size(19.dp))
        }
        Text(title, color = Color.White, fontSize = 17.sp)
        Text(
            value,
            color = if (highlight) SetGreen else SetSub,
            fontSize = 15.sp,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            textAlign = TextAlign.End,
            modifier = Modifier.weight(1f),
        )
        Icon(Icons.Default.ChevronRight, contentDescription = null, tint = Color(0xFF636366), modifier = Modifier.size(20.dp))
    }
    if (!last) HorizontalDivider(color = SetPanelOutline, thickness = 1.dp, modifier = Modifier.padding(start = 58.dp))
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun IosSlider(value: Float, range: ClosedFloatingPointRange<Float>, onValueChange: (Float) -> Unit) {
    Slider(
        value = value,
        onValueChange = onValueChange,
        valueRange = range,
        thumb = { Box(Modifier.size(26.dp).shadow(4.dp, CircleShape).clip(CircleShape).background(Color.White)) },
        track = {
            val fraction = ((value - range.start) / (range.endInclusive - range.start)).coerceIn(0f, 1f)
            Box(Modifier.fillMaxWidth().height(4.dp).clip(CircleShape).background(Color(0xFF48484A))) {
                Box(Modifier.fillMaxWidth(fraction).height(4.dp).background(SetBlue))
            }
        },
    )
}
