package org.tokyophone.model

import java.time.Instant
import java.time.LocalDateTime
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.time.format.DateTimeParseException
import java.time.format.ResolverStyle
import java.util.Locale
import org.json.JSONObject

private val ClockInput = DateTimeFormatter.ofPattern("uuuu-M-d H:m[:s]", Locale.ROOT)
    .withResolverStyle(ResolverStyle.STRICT)
private val ClockWire = DateTimeFormatter.ofPattern("uuuu-MM-dd HH:mm", Locale.ROOT)
private val ClockTime = DateTimeFormatter.ofPattern("HH:mm", Locale.ROOT)
private val Weekdays = listOf("周一", "周二", "周三", "周四", "周五", "周六", "周日")

// The API reserves non-positive timestamps for missing values. The editor writes whole minutes.
private val FirstWorldMinute = LocalDateTime.ofInstant(Instant.EPOCH, ZoneOffset.UTC).plusMinutes(1)
internal fun LocalDateTime.isSelectableWorldMinute(): Boolean = year <= 9999 && !isBefore(FirstWorldMinute)
internal val WorldTimeRangeError = "请选择 ${FirstWorldMinute.toWorldClockInput()} 起的有效日期和时间"

internal fun parseWorldClockInput(input: String): LocalDateTime? {
    if (input.isBlank()) return null
    return try {
        LocalDateTime.parse(input.trim().replace('T', ' '), ClockInput)
            .takeIf { it.isSelectableWorldMinute() }
    } catch (_: DateTimeParseException) {
        null
    }
}

internal fun LocalDateTime.toWorldClockInput(): String = format(ClockWire)
internal fun LocalDateTime.worldClockTime(): String = format(ClockTime)
internal fun LocalDateTime.worldClockWeekday(): String = Weekdays[dayOfWeek.value - 1]
internal fun LocalDateTime.worldClockDate(): String =
    "${year}年${monthValue}月${dayOfMonth}日 ${worldClockWeekday()}"

// Virtual wall time is encoded as a UTC epoch; never apply a device or Tokyo time-zone offset.
private fun Long.asWallTime(): LocalDateTime =
    LocalDateTime.ofInstant(Instant.ofEpochMilli(this), ZoneOffset.UTC)

data class WorldClock(
    val worldMs: Long = 0L,
    val dateStr: String = "",
    val timeStr: String = "",
    val weekdayStr: String = "",
    val dayPeriod: String = "",
    val isoLocal: String = "",
    val fullLabel: String = "",
    val speed: Double = 1.0,
    val weather: String = "",
    val paused: Boolean = false,
    val fetchedAtRealMs: Long = System.currentTimeMillis(),
) {
    val stopped: Boolean get() = paused || !speed.isFinite() || speed <= 0.0

    fun estimatedWorldMs(nowMs: Long): Long {
        if (stopped || worldMs <= 0L || nowMs <= fetchedAtRealMs) return worldMs
        return worldMs + ((nowMs - fetchedAtRealMs) * speed).toLong()
    }

    fun localDateTime(nowMs: Long = fetchedAtRealMs): LocalDateTime? =
        if (worldMs > 0L) estimatedWorldMs(nowMs).asWallTime() else parseWorldClockInput(isoLocal)

    companion object {
        fun fromJson(o: JSONObject?): WorldClock {
            if (o == null) return WorldClock()
            val ms = o.optLong("world_ms", 0L)
            val time = if (ms > 0L) ms.asWallTime() else parseWorldClockInput(o.optString("iso_local"))
            return WorldClock(
                worldMs = ms,
                dateStr = o.optString("date_str", time?.let { "${it.monthValue}月${it.dayOfMonth}日" }.orEmpty()),
                timeStr = o.optString("time_str", time?.worldClockTime().orEmpty()),
                weekdayStr = o.optString("weekday_str", time?.worldClockWeekday().orEmpty()),
                dayPeriod = o.optString("day_period", ""),
                isoLocal = time?.toWorldClockInput().orEmpty(),
                fullLabel = o.optString("full_label", ""),
                speed = o.optDouble("speed", 1.0),
                weather = o.optString("weather", ""),
                paused = o.optBoolean("paused", false),
            )
        }
    }
}

/** Only send fields the user actually changed. A weather edit must not reset a running clock. */
data class WorldClockChange(
    val speed: Double? = null,
    val setIso: String? = null,
    val addMinutes: Int? = null,
    val preset: String? = null,
    val weather: String? = null,
) {
    internal fun toJson(): JSONObject = JSONObject().apply {
        speed?.let { put("speed", it) }
        setIso?.let {
            require(parseWorldClockInput(it) != null) { WorldTimeRangeError }
            put("set_iso", it)
        }
        addMinutes?.let { put("add_minutes", it) }
        preset?.let { put("preset", it) }
        weather?.let { put("weather", it) }
        require(length() > 0) { "请先修改世界时钟设置" }
    }
}
