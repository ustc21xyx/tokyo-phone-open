package org.tokyophone.platform

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

data class LocalImage(val bytes: ByteArray, val mimeType: String)

private val DefaultForegroundFlow = MutableStateFlow(true)

interface ClientPlatform {
    val defaultBaseUrl: String
    val imageCacheDir: java.io.File? get() = null
    val appVersionCode: Int get() = 0
    val appVersionName: String get() = ""
    val appForegroundFlow: StateFlow<Boolean> get() = DefaultForegroundFlow
    val isAppInForeground: Boolean get() = appForegroundFlow.value
    val supportsInAppApkUpdate: Boolean get() = false
    val apkUpdateDir: java.io.File? get() = null
    fun installApk(apkFile: java.io.File) { error("当前设备不支持直接安装 APK") }
    fun getPreference(key: String): String?
    fun getIntPreference(key: String, default: Int): Int
    fun updatePreferences(vararg changes: Pair<String, Any?>)
    fun loadToken(): String
    fun saveToken(token: String)
    fun loadAccountSession(): String = ""
    fun saveAccountSession(value: String) { error("Account session storage is unavailable") }
    fun openBrowser(url: String) { error("Browser is unavailable") }
    fun readImage(uri: String, defaultMimeType: String): LocalImage
    fun saveImage(fileName: String, mimeType: String, bytes: ByteArray): String
}

interface DateTimePicker {
    fun date(year: Int, month: Int, day: Int, onSelected: (Int, Int, Int) -> Unit)
    fun time(hour: Int, minute: Int, onSelected: (Int, Int) -> Unit)
}
