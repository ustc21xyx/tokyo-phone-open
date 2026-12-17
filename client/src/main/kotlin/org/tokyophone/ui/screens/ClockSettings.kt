package org.tokyophone.ui.screens

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CalendarMonth
import androidx.compose.material.icons.filled.Schedule
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.time.LocalDateTime
import org.tokyophone.data.ApiClient
import org.tokyophone.model.*
import org.tokyophone.platform.rememberDateTimePicker

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun ClockSettings(
    api: ApiClient,
    clock: WorldClock,
    now: LocalDateTime,
    updates: ClockUpdates,
    onToast: (String, String) -> Unit,
) {
    val picker = rememberDateTimePicker()
    val evolving by api.activeWorldEvolving.collectAsState()
    var draft by remember(clock) { mutableStateOf(ClockDraft()) }
    val base = draft.iso?.let(::parseWorldClockInput) ?: now
    val ready = !updates.busy
    val edited = draft != ClockDraft()

    IosSettingsGroup {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(now.worldClockDate(), color = SetSub, fontSize = 13.sp)
                Text(now.worldClockTime(), color = Color.White, fontSize = 36.sp, fontWeight = FontWeight.Light)
                if (clock.weather.isNotBlank()) Text(clock.weather, color = Color.White, fontSize = 14.sp)
            }
            val tint = if (clock.stopped) Color(0xFFFFC266) else SetGreen
            Surface(color = tint.copy(alpha = 0.13f), shape = RoundedCornerShape(50)) {
                Text(
                    if (clock.stopped) "已暂停" else "${clock.speedText}×",
                    color = tint,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                )
            }
        }
        HorizontalDivider(color = SetSep)
        Text("时间流速", color = SetSub, fontSize = 13.sp)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(7.dp), verticalArrangement = Arrangement.spacedBy(7.dp)) {
            ClockSpeeds.forEach { choice ->
                val active = choice.isActive(clock)
                IosPillButton(choice.settingsLabel, active, enabled = ready && !active && !edited) {
                    updates.submit(WorldClockChange(speed = choice.multiplier), "流速设为 ${choice.settingsLabel}")
                }
            }
        }

        Text("快捷推进时间", color = SetSub, fontSize = 13.sp)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(7.dp), verticalArrangement = Arrangement.spacedBy(7.dp)) {
            ClockStep.settings.forEach { step ->
                IosPillButton(step.label, false, enabled = ready && !edited) {
                    updates.submit(WorldClockChange(addMinutes = step.minutes), "推进 ${step.label}")
                }
            }
            ClockPreset.entries.forEach { preset ->
                IosPillButton(preset.label, false, enabled = ready && !edited) {
                    updates.submit(WorldClockChange(preset = preset.wireValue), "推进至${preset.label}")
                }
            }
        }
        if (edited) Text("先应用或撤销下方的修改，再使用快捷调整。", color = SetSub, fontSize = 12.sp)
    }

    IosSettingsGroup {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text("自定义", color = Color.White, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
            if (edited) TextButton(enabled = ready, onClick = { draft = ClockDraft() }) { Text("撤销修改") }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
            FilledTonalButton(
                modifier = Modifier.weight(1f),
                enabled = ready,
                onClick = { picker.pickDate(base) { draft = draft.copy(iso = it.toWorldClockInput()) } },
            ) {
                Icon(Icons.Default.CalendarMonth, contentDescription = null, modifier = Modifier.size(17.dp))
                Spacer(Modifier.width(6.dp))
                Text("选择日期", fontSize = 13.sp)
            }
            FilledTonalButton(
                modifier = Modifier.weight(1f),
                enabled = ready,
                onClick = { picker.pickTime(base) { draft = draft.copy(iso = it.toWorldClockInput()) } },
            ) {
                Icon(Icons.Default.Schedule, contentDescription = null, modifier = Modifier.size(17.dp))
                Spacer(Modifier.width(6.dp))
                Text("选择时间", fontSize = 13.sp)
            }
        }
        IosInput("指定时间 (YYYY-MM-DD HH:mm)", draft.iso ?: now.toWorldClockInput(), enabled = ready) {
            draft = draft.copy(iso = it)
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Box(Modifier.weight(1.3f)) {
                IosInput("天气氛围", draft.weather ?: clock.weather, enabled = ready) { draft = draft.copy(weather = it) }
            }
            Box(Modifier.weight(1f)) {
                IosInput("自定义流速（倍）", draft.speed ?: clock.speedText, enabled = ready) { draft = draft.copy(speed = it) }
            }
        }
        Button(
            onClick = {
                try {
                    updates.submit(draft.change(), "已应用自定义设置")
                } catch (e: IllegalArgumentException) {
                    onToast("世界时钟", e.message ?: "请检查输入")
                }
            },
            enabled = ready && edited,
            shape = RoundedCornerShape(12.dp),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Text(if (ready) "应用世界时间与流速" else "应用中…", fontWeight = FontWeight.SemiBold)
        }
    }

    FilledTonalButton(
        enabled = !evolving,
        onClick = {
            api.evolveWorldInBackground(force = true)
            onToast("台下演进已启动", "正在后台演进近况，可自由切去别的应用")
        },
        shape = RoundedCornerShape(12.dp),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Text(
            if (evolving) "正在后台演进各角色台下生活…" else "演进东京台下生活（同步近况与私密履历）",
            color = if (evolving) SetSub else SetGreen,
            fontSize = 13.sp,
        )
    }
}
