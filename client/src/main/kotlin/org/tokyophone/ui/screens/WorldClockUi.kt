package org.tokyophone.ui.screens

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import java.time.LocalDateTime
import kotlin.math.ceil
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.tokyophone.data.ApiClient
import org.tokyophone.model.WorldClock
import org.tokyophone.model.WorldClockChange
import org.tokyophone.model.WorldTimeRangeError
import org.tokyophone.model.parseWorldClockInput
import org.tokyophone.model.toWorldClockInput
import org.tokyophone.platform.DateTimePicker

private const val MinuteMs = 60_000L
private const val MaxClockSpeed = 1440.0

internal fun WorldClock.nextTickDelay(nowMs: Long): Long? {
    if (worldMs <= 0L || stopped) return null
    val remaining = MinuteMs - estimatedWorldMs(nowMs) % MinuteMs
    // Update at the next visible minute, without hammering Compose at extreme speeds.
    return ceil(remaining / speed).toLong().coerceIn(250L, MinuteMs)
}

@Composable
internal fun rememberWorldClockTime(clock: WorldClock, active: Boolean = true): LocalDateTime? {
    var tick by remember(clock, active) { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(clock, active) {
        while (active) {
            delay(clock.nextTickDelay(tick) ?: break)
            tick = System.currentTimeMillis()
        }
    }
    return remember(clock, tick) { clock.localDateTime(tick) }
}

internal fun DateTimePicker.pickDate(base: LocalDateTime, selected: (LocalDateTime) -> Unit) {
    date(base.year, base.monthValue - 1, base.dayOfMonth) { year, month, day ->
        selected(LocalDateTime.of(year, month + 1, day, base.hour, base.minute))
    }
}

internal fun DateTimePicker.pickTime(base: LocalDateTime, selected: (LocalDateTime) -> Unit) {
    time(base.hour, base.minute) { hour, minute -> selected(base.withHour(hour).withMinute(minute)) }
}

internal val WorldClock.speedText: String get() = speed.toString().removeSuffix(".0")

internal data class ClockDraft(
    val iso: String? = null,
    val weather: String? = null,
    val speed: String? = null,
) {
    fun change(): WorldClockChange {
        val time = iso?.let { requireNotNull(parseWorldClockInput(it)) { WorldTimeRangeError } }
        val rate = speed?.let {
            val value = it.trim().toDoubleOrNull()
            require(value != null && value in 0.0..MaxClockSpeed) { "流速范围为 0 至 ${MaxClockSpeed.toInt()} 倍" }
            value
        }
        val conditions = weather?.trim()?.also {
            require(it.length in 1..24) { "天气请填写 1 至 24 个字符" }
        }
        return WorldClockChange(speed = rate, setIso = time?.toWorldClockInput(), weather = conditions)
    }
}

internal data class ClockSpeed(val multiplier: Double, val compactLabel: String, val settingsLabel: String = compactLabel) {
    fun isActive(clock: WorldClock): Boolean =
        if (multiplier == 0.0) clock.stopped else !clock.stopped && clock.speed == multiplier
}

internal val ClockSpeeds = listOf(
    ClockSpeed(0.0, "暂停", "暂停 0×"),
    ClockSpeed(1.0, "1×", "1× 实时"),
    ClockSpeed(6.0, "6×"),
    ClockSpeed(24.0, "24×"),
    ClockSpeed(60.0, "60×"),
)

internal enum class ClockPreset(val wireValue: String, val label: String) {
    MORNING("next_morning", "早晨 08:30"),
    AFTERNOON("next_afternoon", "下午 15:00"),
    EVENING("next_evening", "晚上 21:00"),
}

internal enum class ClockStep(val minutes: Int, val label: String) {
    BACK(-30, "−30分"), HALF_HOUR(30, "+30分"), HOUR(60, "+1小时"),
    TWO_HOURS(120, "+2小时"), THREE_HOURS(180, "+3小时"), SIX_HOURS(360, "+6小时");

    companion object {
        val quick = listOf(BACK, HALF_HOUR, HOUR, THREE_HOURS, SIX_HOURS)
        val settings = listOf(HALF_HOUR, TWO_HOURS, SIX_HOURS)
    }
}

/** Launcher and Settings accept at most one clock mutation at a time. */
internal class ClockUpdates(
    private val api: ApiClient,
    private val scope: CoroutineScope,
    private val onChange: (WorldClock) -> Unit,
    private val onToast: (String, String) -> Unit,
) {
    var busy by mutableStateOf(false)
        private set

    fun submit(change: WorldClockChange, label: String) {
        if (busy) return
        busy = true
        scope.launch {
            try {
                val updated = api.updateWorldClock(change)
                onChange(updated)
                onToast("世界时钟", "$label · ${updated.dateStr} ${updated.weekdayStr} ${updated.timeStr}")
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                onToast("时钟调整失败", e.message ?: "网络连接失败")
            } finally {
                busy = false
            }
        }
    }
}

@Composable
internal fun rememberClockUpdates(
    api: ApiClient,
    onToast: (String, String) -> Unit,
    onChange: (WorldClock) -> Unit,
): ClockUpdates {
    val scope = rememberCoroutineScope()
    val changed by rememberUpdatedState(onChange)
    val toast by rememberUpdatedState(onToast)
    return remember(api, scope) { ClockUpdates(api, scope, { changed(it) }, { title, body -> toast(title, body) }) }
}
