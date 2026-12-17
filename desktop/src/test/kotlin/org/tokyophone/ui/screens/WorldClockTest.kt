package org.tokyophone.ui.screens

import java.time.Instant
import java.time.LocalDateTime
import kotlin.test.*
import org.json.JSONObject
import org.tokyophone.model.*
import org.tokyophone.platform.DateTimePicker

class WorldClockTest {
    private val leapDay = WorldClock(
        worldMs = Instant.parse("2024-02-29T23:59:30Z").toEpochMilli(),
        speed = 6.0,
        fetchedAtRealMs = 10_000,
    )

    @Test
    fun virtualMinutesUseUtcRegardlessOfDeviceZone() {
        assertEquals("2024-02-29 23:59", leapDay.localDateTime(9_999)?.toWorldClockInput())
        assertEquals(5_000L, leapDay.nextTickDelay(10_000))
        val midnight = assertNotNull(leapDay.localDateTime(15_000))
        assertEquals("2024-03-01 00:00", midnight.toWorldClockInput())
        assertEquals("2024年3月1日 周五", midnight.worldClockDate())
        assertEquals(250L, leapDay.copy(speed = 1440.0).nextTickDelay(10_000))
    }

    @Test
    fun stoppedAndMissingClocksDoNotAdvanceOrPoll() {
        for (clock in listOf(leapDay.copy(paused = true), leapDay.copy(speed = 0.0), leapDay.copy(speed = Double.NaN))) {
            assertNull(clock.nextTickDelay(10_000))
            assertEquals(leapDay.worldMs, clock.estimatedWorldMs(150_000))
            assertTrue(ClockSpeeds.first().isActive(clock))
            assertFalse(ClockSpeeds.last().isActive(clock))
        }
        val absent = HomeSummary.fromJson(JSONObject())
        assertTrue(absent.tokyoTime.isBlank())
        assertTrue(absent.tokyoDate.isBlank())
        assertNull(absent.worldClock.localDateTime())
        assertNull(absent.worldClock.nextTickDelay(10_000))
    }

    @Test
    fun parsesFallbacksWithoutMakingUpAStoryDate() {
        val iso = WorldClock.fromJson(JSONObject().put("iso_local", "2028-2-29T9:5"))
        assertEquals("2028-02-29 09:05", iso.isoLocal)
        assertEquals("2月29日", iso.dateStr)
        assertEquals("09:05", iso.timeStr)
        val ms = WorldClock.fromJson(JSONObject().put("world_ms", leapDay.worldMs))
        assertEquals("2024-02-29 23:59", ms.isoLocal)
        assertEquals("周四", ms.weekdayStr)
        assertNull(parseWorldClockInput("2025-2-29 12:01"))
        assertNull(parseWorldClockInput("2024-2-29 25:99"))
        assertNull(parseWorldClockInput("2024-2-29 10:30 extra"))
    }

    @Test
    fun everyClockEditorRejectsInvalidWorldMinutesBeforeSending() {
        for (invalid in listOf("1969-12-31 23:59", "1970-01-01 00:00", "1970-01-01 00:00:59", "+10000-01-01 00:01")) {
            assertNull(parseWorldClockInput(invalid))
            assertFailsWith<IllegalArgumentException> { ClockDraft(iso = invalid).change() }
            assertFailsWith<IllegalArgumentException> { WorldClockChange(setIso = invalid).toJson() }
        }
        assertFalse(LocalDateTime.of(1970, 1, 1, 0, 0).isSelectableWorldMinute())
        val first = "1970-01-01 00:01"
        assertEquals(first, ClockDraft(iso = first).change().toJson().getString("set_iso"))
    }

    @Test
    fun weatherAndFractionalSpeedEditsNeverRewindTime() {
        val weather = ClockDraft(weather = "  晴  ").change().toJson()
        assertEquals(1, weather.length())
        assertEquals("晴", weather.getString("weather"))
        val speed = ClockDraft(speed = "0.125").change().toJson()
        assertEquals(1, speed.length())
        assertEquals(0.125, speed.getDouble("speed"))
        assertEquals("0.125", leapDay.copy(speed = 0.125).speedText)
        assertEquals("2024-02-29 08:04", ClockDraft(iso = "2024-2-29 8:4").change().setIso)
        for (invalid in listOf("NaN", "Infinity", "-3", "1441", "")) {
            assertFailsWith<IllegalArgumentException> { ClockDraft(speed = invalid).change() }
        }
        assertFailsWith<IllegalArgumentException> { ClockDraft(iso = "2026-02-31 10:00").change() }
        assertFailsWith<IllegalArgumentException> { ClockDraft(weather = " ").change() }
    }

    @Test
    fun pickerUsesZeroBasedMonthsAndPreservesOtherHalfOfTimestamp() {
        val picker = object : DateTimePicker {
            override fun date(year: Int, month: Int, day: Int, onSelected: (Int, Int, Int) -> Unit) {
                assertEquals(0, month)
                onSelected(2024, 1, 29)
            }
            override fun time(hour: Int, minute: Int, onSelected: (Int, Int) -> Unit) {
                assertEquals(23, hour)
                onSelected(0, 5)
            }
        }
        var date = LocalDateTime.of(2024, 1, 31, 23, 59)
        picker.pickDate(date) { date = it }
        assertEquals("2024-02-29 23:59", date.toWorldClockInput())
        picker.pickTime(date) { date = it }
        assertEquals("2024-02-29 00:05", date.toWorldClockInput())
    }
}
