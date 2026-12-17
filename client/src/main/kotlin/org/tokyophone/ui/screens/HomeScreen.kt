package org.tokyophone.ui.screens

import org.tokyophone.platform.BackHandler
import org.tokyophone.platform.rememberDateTimePicker
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.indication
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CalendarMonth
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Schedule
import androidx.compose.material.icons.filled.Tune
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shadow
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.time.LocalDateTime
import org.tokyophone.data.ApiClient
import org.tokyophone.model.*
import org.tokyophone.ui.components.AuthenticAppIcon
import org.tokyophone.ui.components.CharacterAvatar

private data class HomeClock(val time: String, val month: String, val day: String, val weekday: String)

private val LauncherContentWidth = 490.dp
private val LauncherWidgetShape = RoundedCornerShape(24.dp)
private val LauncherIconSize = 60.dp
private val LauncherCalendarFallback = Regex("(\\d+)月(\\d+)日\\s*(\\S*)")

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun HomeScreen(
    api: ApiClient,
    summary: HomeSummary,
    isConnected: Boolean,
    onOpenApp: (PhoneAppRoute) -> Unit,
    onOpenOfflineSession: (String) -> Unit = {},
    onOpenMultiDayProgression: () -> Unit = {},
    onToast: (String, String) -> Unit = { _, _ -> },
    onRefresh: () -> Unit,
) {
    val dataRev by api.dataVersion.collectAsState()
    val pendingOffline by api.pendingOfflineSessions.collectAsState()
    val settlingOffline by api.settlingOfflineSessions.collectAsState()
    var localClockOverride by remember(summary.worldClock) { mutableStateOf<WorldClock?>(null) }
    val clockUpdates = rememberClockUpdates(api, onToast) {
        localClockOverride = it
        onRefresh()
    }
    var showClockSheet by remember { mutableStateOf(false) }

    val wc = localClockOverride ?: summary.worldClock
    val ongoingOffline = remember(summary.activeOfflineSession, dataRev) {
        summary.activeOfflineSession
            ?: api.cachedOfflineSessions.firstOrNull { it.status == "active" }
    }

    BackHandler(enabled = showClockSheet) {
        showClockSheet = false
    }

    val clockTime = rememberWorldClockTime(wc)
    val clock = remember(clockTime, summary.tokyoTime, summary.tokyoDate) {
        if (clockTime != null) {
            HomeClock(
                time = clockTime.worldClockTime(),
                month = "${clockTime.monthValue}月",
                day = clockTime.dayOfMonth.toString(),
                weekday = clockTime.worldClockWeekday(),
            )
        } else {
            val parts = LauncherCalendarFallback.find(summary.tokyoDate)?.groupValues
            HomeClock(
                time = summary.tokyoTime.ifBlank { "--:--" },
                month = parts?.get(1)?.let { "${it}月" }.orEmpty(),
                day = parts?.get(2) ?: summary.tokyoDate.ifBlank { "—" },
                weekday = parts?.get(3).orEmpty(),
            )
        }
    }

    BoxWithConstraints(modifier = Modifier.fillMaxSize()) {
        val compact = maxWidth < 360.dp
        val horizontalPadding = if (compact) 14.dp else 20.dp
        val gap = if (compact) 12.dp else 18.dp
        val widgetPadding = if (compact) 12.dp else 16.dp
        val widgetWidth = (minOf(maxWidth, LauncherContentWidth) - horizontalPadding * 2 - gap) / 2
        val maxClockSize = with(LocalDensity.current) { ((widgetWidth - widgetPadding * 2) / 2.98f).toSp() }
        val digitSize = minOf(46f, maxClockSize.value).sp
        val widgetHeight = with(LocalDensity.current) { maxOf(156.dp, 41.sp.toDp() + 110.dp) }

        Column(
            modifier = Modifier
                .align(Alignment.TopCenter)
                .widthIn(max = LauncherContentWidth)
                .fillMaxWidth()
                .statusBarsPadding()
                .navigationBarsPadding()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = horizontalPadding, vertical = 20.dp),
        ) {
            Row(horizontalArrangement = Arrangement.spacedBy(gap)) {
                HomeWidget(
                    label = "时钟",
                    background = Brush.verticalGradient(listOf(Color(0xE3243857), Color(0xF0111829))),
                    modifier = Modifier.weight(1f),
                    height = widgetHeight,
                    padding = widgetPadding,
                    onClick = { showClockSheet = true },
                ) {
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        Text("东京", color = Color.White, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                        Spacer(Modifier.weight(1f))
                        if (clockTime != null && (wc.stopped || wc.speed != 1.0)) {
                            Text(
                                if (wc.stopped) "暂停" else "${wc.speedText}×",
                                color = Color(0xFFFFD8A0), fontSize = 12.sp, fontWeight = FontWeight.SemiBold,
                                maxLines = 1, overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                    Spacer(Modifier.weight(1f))
                    Text(
                        clock.time, color = Color.White, fontSize = digitSize, fontWeight = FontWeight.Light,
                        modifier = Modifier.fillMaxWidth(), maxLines = 1, softWrap = false,
                        style = TextStyle(fontFeatureSettings = "tnum"),
                    )
                    Spacer(Modifier.weight(1f))
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text(
                            wc.weather.ifBlank { "暂无天气" }, color = Color(0xFFE3EBFF), fontSize = 13.sp,
                            maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f),
                        )
                        Icon(Icons.Default.Tune, contentDescription = "快调", tint = Color(0xFFC3D4F8), modifier = Modifier.size(17.dp))
                    }
                }
                HomeWidget(
                    label = "日历",
                    background = Brush.verticalGradient(listOf(Color(0xFEFFFFFF), Color(0xEFE8EAF5))),
                    modifier = Modifier.weight(1f),
                    height = widgetHeight,
                    padding = widgetPadding,
                    onClick = {
                        if (ongoingOffline != null) {
                            onOpenOfflineSession(ongoingOffline.id)
                        } else {
                            showClockSheet = true
                        }
                    },
                ) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        Text(clock.month, color = Color(0xFFD70035), fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                        Text(clock.weekday, color = Color(0xFFD70035), fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                    }
                    Spacer(Modifier.weight(1f))
                    Text(clock.day, color = Color(0xFF12182A), fontSize = digitSize, fontWeight = FontWeight.Light, maxLines = 1)
                    Spacer(Modifier.weight(1f))
                    val agenda = when {
                        ongoingOffline != null -> {
                            val firstChar = ongoingOffline.characters.firstOrNull()?.name
                            if (!firstChar.isNullOrBlank()) "与 $firstChar 外出中" else "外出进行中"
                        }
                        summary.offlineActive > 0 -> "外出进行中"
                        summary.lineUnread > 0 -> "${summary.lineUnread} 条未读消息"
                        else -> "点按安排时间"
                    }
                    val dotColor = if (ongoingOffline != null || summary.offlineActive > 0) Color(0xFF30D158) else Color(0xFF0A7AFF)
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        Box(Modifier.size(8.dp).clip(CircleShape).background(dotColor))
                        Text(agenda, color = Color(0xFF111111), fontSize = 12.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
            }

            if (ongoingOffline != null) {
                val phase = ongoingOffline.phase(ongoingOffline.id in pendingOffline, ongoingOffline.id in settlingOffline)
                val isSettlingNow = phase == OfflinePhase.SETTLING
                val isGenNow = phase == OfflinePhase.GENERATING
                Row(
                    modifier = Modifier
                        .padding(top = 13.dp)
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(20.dp))
                        .background(Color(0xE0141724))
                        .border(0.8.dp, Color(0x3DFFFFFF), RoundedCornerShape(20.dp))
                        .clickable { onOpenOfflineSession(ongoingOffline.id) }
                        .padding(horizontal = 13.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(11.dp),
                ) {
                    if (ongoingOffline.characters.isEmpty()) {
                        AuthenticAppIcon(PhoneAppRoute.OFFLINE, 36.dp)
                    } else {
                        Row(horizontalArrangement = Arrangement.spacedBy((-9).dp)) {
                            ongoingOffline.characters.take(2).forEach { p ->
                                Box(modifier = Modifier.border(1.5.dp, Color(0xFF141724), CircleShape).clip(CircleShape)) {
                                    CharacterAvatar(
                                        name = p.name,
                                        avatarUrl = p.avatarUrl,
                                        api = api,
                                        size = 36.dp,
                                    )
                                }
                            }
                        }
                    }
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            Box(
                                Modifier
                                    .size(7.dp)
                                    .clip(CircleShape)
                                    .background(if (isSettlingNow || isGenNow) Color(0xFFBF5AF2) else Color(0xFF30D158)),
                            )
                            Text(
                                ongoingOffline.title,
                                color = Color.White,
                                fontSize = 13.5.sp,
                                fontWeight = FontWeight.Bold,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        Text(
                            when {
                                isSettlingNow -> "${ongoingOffline.location} · 正在后台结算记忆与时间…"
                                phase == OfflinePhase.AWAITING_SETTLEMENT -> "${ongoingOffline.location} · 时间已更新，待继续结算"
                                isGenNow -> "${ongoingOffline.location} · 正在推演新一幕…"
                                else -> "${ongoingOffline.location} · 第 ${ongoingOffline.turnCount} 幕 · 点按回到现场"
                            },
                            color = Color(0xFFB8C0D0),
                            fontSize = 11.5.sp,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    if (isSettlingNow || isGenNow) {
                        CircularProgressIndicator(modifier = Modifier.size(15.dp), strokeWidth = 2.dp, color = Color(0xFFD98FFF))
                    } else {
                        Box(
                            modifier = Modifier
                                .clip(RoundedCornerShape(99.dp))
                                .background(Color(0x33BF5AF2))
                                .padding(horizontal = 10.dp, vertical = 4.dp),
                        ) {
                            Text("继续 ›", color = Color(0xFFE6B8FF), fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                        }
                    }
                }
            }

            if (summary.expandingCharacters.isNotEmpty()) {
                Row(
                    modifier = Modifier.padding(top = if (ongoingOffline != null) 8.dp else 13.dp).fillMaxWidth().clip(RoundedCornerShape(20.dp))
                        .background(Color(0xE6F2F2F7)).clickable { onOpenApp(PhoneAppRoute.STUDIO) }
                        .padding(horizontal = 14.dp, vertical = 11.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(11.dp),
                ) {
                    AuthenticAppIcon(PhoneAppRoute.STUDIO, 34.dp)
                    Column(Modifier.weight(1f)) {
                        Text("工坊", color = Color(0xFF111111), fontSize = 13.sp, fontWeight = FontWeight.Bold)
                        Text(
                            "正在整理 ${summary.expandingCharacters.joinToString("、") { it.name }} 的档案",
                            color = Color(0xFF3A3A3C),
                            fontSize = 12.sp,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    CircularProgressIndicator(modifier = Modifier.size(15.dp), strokeWidth = 2.dp, color = Color(0xFF636366))
                }
            }

            Spacer(Modifier.height(if (ongoingOffline != null || summary.expandingCharacters.isNotEmpty()) 16.dp else 24.dp))
            Column(verticalArrangement = Arrangement.spacedBy(20.dp)) {
                LauncherRows.forEach { row ->
                    Row(Modifier.fillMaxWidth()) {
                        row.forEach { item ->
                            HomeAppTile(item, item.badge(summary), Modifier.weight(1f)) { onOpenApp(item) }
                        }
                        repeat(LauncherColumns - row.size) { Spacer(Modifier.weight(1f)) }
                    }
                }
            }

            if (!isConnected) {
                Row(
                    modifier = Modifier.padding(top = 18.dp).align(Alignment.CenterHorizontally).heightIn(min = 44.dp).clip(CircleShape)
                        .background(Color(0x59000000)).clickable(onClick = onRefresh).padding(horizontal = 16.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(7.dp),
                ) {
                    Icon(Icons.Default.Refresh, contentDescription = null, tint = Color(0xFFFFD60A), modifier = Modifier.size(16.dp))
                    Text("连接失败，点按重试", color = Color(0xFFFFD60A), fontSize = 13.sp)
                }
            }
        }

        if (showClockSheet) {
            HomeQuickClockSheet(
                wc = wc,
                clockTime = clockTime,
                clockDisplay = clock,
                busy = clockUpdates.busy,
                onApplyUpdate = clockUpdates::submit,
                onOpenMultiDay = {
                    showClockSheet = false
                    onOpenMultiDayProgression()
                },
                onOpenSettings = {
                    showClockSheet = false
                    onOpenApp(PhoneAppRoute.SETTINGS)
                },
                onDismiss = { showClockSheet = false },
            )
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun HomeQuickClockSheet(
    wc: WorldClock,
    clockTime: LocalDateTime?,
    clockDisplay: HomeClock,
    busy: Boolean,
    onApplyUpdate: (WorldClockChange, String) -> Unit,
    onOpenMultiDay: () -> Unit,
    onOpenSettings: () -> Unit,
    onDismiss: () -> Unit,
) {
    val picker = rememberDateTimePicker()

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color(0x73000000))
            .clickable(
                interactionSource = remember { MutableInteractionSource() },
                indication = null,
                onClick = onDismiss,
            ),
        contentAlignment = Alignment.BottomCenter,
    ) {
        Column(
            modifier = Modifier
                .widthIn(max = LauncherContentWidth)
                .fillMaxWidth()
                .clip(RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp))
                .background(Color(0xF51C1C1E))
                .border(0.6.dp, Color(0x33FFFFFF), RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp))
                .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) {}
                .navigationBarsPadding()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 18.dp, vertical = 16.dp),
            verticalArrangement = Arrangement.spacedBy(13.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(
                        if (clockTime == null) "等待同步世界时间" else
                            listOf("${clockDisplay.month}${clockDisplay.day}日 ${clockDisplay.weekday}", wc.weather)
                                .filter { it.isNotBlank() }.joinToString(" · "),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        color = Color(0xFF98989F),
                        fontSize = 12.5.sp,
                        fontWeight = FontWeight.Medium,
                    )
                    Text(
                        clockDisplay.time,
                        color = Color.White,
                        fontSize = 32.sp,
                        fontWeight = FontWeight.Light,
                    )
                }
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    Surface(
                        color = Color(0xFF2C2C2E),
                        shape = RoundedCornerShape(99.dp),
                        modifier = Modifier.clickable(onClick = onOpenSettings),
                    ) {
                        Text(
                            "更多设置 ›",
                            color = Color(0xFF64D2FF),
                            fontSize = 12.sp,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier.padding(horizontal = 11.dp, vertical = 6.dp),
                        )
                    }
                    Box(
                        modifier = Modifier
                            .size(30.dp)
                            .clip(CircleShape)
                            .background(Color(0xFF2C2C2E))
                            .clickable(onClick = onDismiss),
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(Icons.Default.Close, contentDescription = "关闭", tint = Color(0xFFAEAEB2), modifier = Modifier.size(16.dp))
                    }
                }
            }

            HorizontalDivider(color = Color(0xFF2C2C2E), thickness = 0.6.dp)

            Text(if (busy) "正在同步…" else "快捷步进", color = Color(0xFFB9BAC3), fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(7.dp),
            ) {
                ClockStep.quick.forEach { step ->
                    Surface(
                        color = Color(0xFF2C2C2E),
                        shape = RoundedCornerShape(10.dp),
                        modifier = Modifier
                            .weight(1f)
                            .clickable(enabled = !busy) { onApplyUpdate(WorldClockChange(addMinutes = step.minutes), step.label) },
                    ) {
                        Box(Modifier.padding(vertical = 9.dp), contentAlignment = Alignment.Center) {
                            Text(step.label, color = Color.White, fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
                        }
                    }
                }
            }

            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(7.dp),
                verticalArrangement = Arrangement.spacedBy(7.dp),
                modifier = Modifier.fillMaxWidth(),
            ) {
                ClockPreset.entries.forEach { preset ->
                    val label = preset.label
                    Surface(
                        color = Color(0xFF2C2C2E),
                        shape = RoundedCornerShape(99.dp),
                        modifier = Modifier.clickable(enabled = !busy) { onApplyUpdate(WorldClockChange(preset = preset.wireValue), label) },
                    ) {
                        Text(
                            label,
                            color = Color(0xFFE5E5EA),
                            fontSize = 12.5.sp,
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                        )
                    }
                }
                Surface(
                    color = Color(0x330A84FF),
                    shape = RoundedCornerShape(99.dp),
                    border = BorderStroke(0.8.dp, Color(0xFF0A84FF)),
                    modifier = Modifier.clickable(onClick = onOpenMultiDay),
                ) {
                    Text(
                        "推进多日日程…",
                        color = Color(0xFF64D2FF),
                        fontSize = 12.5.sp,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                    )
                }
            }

            Row(horizontalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.fillMaxWidth()) {
                Surface(
                    color = Color(0xFF2C2C2E),
                    shape = RoundedCornerShape(12.dp),
                    modifier = Modifier
                        .weight(1f)
                        .clickable(enabled = !busy && clockTime != null) {
                            picker.pickDate(clockTime ?: return@clickable) {
                                onApplyUpdate(WorldClockChange(setIso = it.toWorldClockInput()), "已切换日期")
                            }
                        },
                ) {
                    Row(
                        modifier = Modifier.padding(vertical = 10.dp),
                        horizontalArrangement = Arrangement.Center,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(Icons.Default.CalendarMonth, contentDescription = null, tint = Color(0xFFFFD60A), modifier = Modifier.size(15.dp))
                        Spacer(Modifier.width(5.dp))
                        Text("选日期", color = Color.White, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                    }
                }
                Surface(
                    color = Color(0xFF2C2C2E),
                    shape = RoundedCornerShape(12.dp),
                    modifier = Modifier
                        .weight(1f)
                        .clickable(enabled = !busy && clockTime != null) {
                            picker.pickTime(clockTime ?: return@clickable) {
                                onApplyUpdate(WorldClockChange(setIso = it.toWorldClockInput()), "已调整时刻")
                            }
                        },
                ) {
                    Row(
                        modifier = Modifier.padding(vertical = 10.dp),
                        horizontalArrangement = Arrangement.Center,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(Icons.Default.Schedule, contentDescription = null, tint = Color(0xFF64D2FF), modifier = Modifier.size(15.dp))
                        Spacer(Modifier.width(5.dp))
                        Text("选具体时刻", color = Color.White, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                    }
                }
            }

            Text("时间流速", color = Color(0xFF98989F), fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.fillMaxWidth()) {
                ClockSpeeds.forEach { choice ->
                    val label = choice.compactLabel
                    val active = choice.isActive(wc)
                    Surface(
                        color = if (active) Color(0xFF0A84FF) else Color(0xFF2C2C2E),
                        shape = RoundedCornerShape(10.dp),
                        modifier = Modifier
                            .weight(1f)
                            .clickable(enabled = !busy && !active) { onApplyUpdate(WorldClockChange(speed = choice.multiplier), "流速 $label") },
                    ) {
                        Box(Modifier.padding(vertical = 8.dp), contentAlignment = Alignment.Center) {
                            Text(
                                label,
                                color = Color.White,
                                fontSize = 12.5.sp,
                                fontWeight = if (active) FontWeight.Bold else FontWeight.Medium,
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun HomeWidget(
    label: String,
    background: Brush,
    height: Dp,
    padding: Dp,
    modifier: Modifier = Modifier,
    onClick: () -> Unit,
    content: @Composable ColumnScope.() -> Unit,
) {
    Column(modifier, horizontalAlignment = Alignment.CenterHorizontally) {
        Column(
            modifier = Modifier.fillMaxWidth().height(height).shadow(8.dp, LauncherWidgetShape)
                .background(background).border(0.8.dp, Color.White.copy(alpha = 0.20f), LauncherWidgetShape)
                .clickable(onClick = onClick, onClickLabel = label).padding(padding),
            content = content,
        )
        Text(label, style = HomeLabelStyle, modifier = Modifier.padding(top = 6.dp))
    }
}

private val HomeLabelStyle = TextStyle(
    color = Color.White,
    fontSize = 12.sp,
    shadow = Shadow(color = Color(0xB3000716), offset = Offset(0f, 1.2f), blurRadius = 4f),
)

@Composable
private fun HomeAppTile(
    item: PhoneAppRoute,
    badge: Int,
    modifier: Modifier = Modifier,
    onClick: () -> Unit,
) {
    val interactionSource = remember { MutableInteractionSource() }
    Column(modifier, horizontalAlignment = Alignment.CenterHorizontally) {
        Column(
            modifier = Modifier
                .semantics(mergeDescendants = true) { contentDescription = item.label }
                .clickable(
                    interactionSource = interactionSource,
                    indication = null,
                    onClick = onClick,
                )
                .padding(horizontal = 4.dp, vertical = 2.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Box(Modifier.size(LauncherIconSize)) {
                Box(
                    modifier = Modifier
                        .size(LauncherIconSize)
                        .shadow(5.dp, RoundedCornerShape(LauncherIconSize * 0.24f))
                        .indication(interactionSource, LocalIndication.current),
                ) {
                    AuthenticAppIcon(route = item, size = LauncherIconSize)
                }
                if (badge > 0) {
                    Box(
                        modifier = Modifier
                            .align(Alignment.TopEnd)
                            .offset(x = 6.dp, y = (-6).dp)
                            .defaultMinSize(minWidth = 22.dp, minHeight = 22.dp)
                            .clip(CircleShape)
                            .background(Color(0xFFFF3B30))
                            .padding(horizontal = 6.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(
                            text = if (badge > 99) "99+" else badge.toString(),
                            color = Color.White,
                            fontSize = 12.sp,
                        )
                    }
                }
            }
            Text(
                text = item.label,
                style = HomeLabelStyle,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.padding(top = 6.dp),
            )
        }
    }
}
