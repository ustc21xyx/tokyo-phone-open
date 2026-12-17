package org.tokyophone.ui.screens

import org.tokyophone.model.HomeSummary

/** One display name per app, shared by the launcher and the photo library. */
enum class PhoneAppRoute(val label: String, val mediaSource: String? = null) {
    HOME("桌面"),
    LINE("LINE", "line"),
    X("X", "x"),
    ONLYFANS("OnlyFans", "onlyfans"),
    PRONHUB("PornHub", "phub"),
    DATING("Tinder", "dating"),
    PURE("Pure", "pure"),
    VELVET("Velvet", "velvet"),
    OFFLINE("外出", "offline"),
    STUDIO("工坊", "studio"),
    GALLERY("相册"),
    SETTINGS("设置");

    internal fun badge(summary: HomeSummary): Int = when (this) {
        LINE -> summary.lineUnread
        DATING -> summary.datingUnseen
        PURE -> summary.pureOnline
        OFFLINE -> summary.offlineActive
        else -> 0
    }
}

internal const val LauncherColumns = 4
internal val LauncherRows = listOf(
    PhoneAppRoute.LINE, PhoneAppRoute.X, PhoneAppRoute.DATING, PhoneAppRoute.ONLYFANS,
    PhoneAppRoute.PRONHUB, PhoneAppRoute.PURE, PhoneAppRoute.VELVET, PhoneAppRoute.OFFLINE,
    PhoneAppRoute.GALLERY, PhoneAppRoute.STUDIO, PhoneAppRoute.SETTINGS,
).chunked(LauncherColumns)

internal fun albumTitle(source: String): String = when (source) {
    "line_upload" -> "我发送的"
    "avatar" -> "头像"
    "" -> "其他"
    else -> PhoneAppRoute.entries.firstOrNull { it.mediaSource == source }?.label ?: source
}
