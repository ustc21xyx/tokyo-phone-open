package org.tokyophone.ui.screens

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.util.Locale
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import org.tokyophone.data.ApiClient
import org.tokyophone.model.AppUpdateInfo

/** The server manifest describes Android builds. A Mac can use its release link, not its APK version. */
internal class AppUpdates(
    private val api: ApiClient,
    private val scope: CoroutineScope,
    private val toast: (String, String) -> Unit,
) {
    var info by mutableStateOf<AppUpdateInfo?>(null)
        private set
    var checking by mutableStateOf(false)
        private set
    var progress by mutableStateOf<Float?>(null)
        private set

    val version = api.currentVersionName.takeIf { it.isNotBlank() }?.let { "v$it" } ?: "开发版"
    val build = api.currentVersionCode
    val supportsApk = api.supportsInAppApkUpdate
    val hasNewApk get() = supportsApk && info?.let { it.available && it.versionCode > build } == true

    fun check(silent: Boolean = false) {
        if (checking || progress != null) return
        checking = true
        scope.launch {
            try {
                info = api.checkAppUpdate()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                info = null
                if (!silent) toast("检查更新失败", e.message ?: "请稍后重试")
            } finally {
                checking = false
            }
        }
    }

    fun download() {
        val release = info ?: return
        if (!supportsApk || !release.available || release.versionCode < build || checking || progress != null) return
        progress = 0f
        scope.launch {
            try {
                api.downloadAndInstallAppUpdate(release) { progress = it.coerceIn(0f, 1f) }
                toast("安装包已就绪", "请在系统安装界面点确认完成升级")
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                toast("安装提示", e.message ?: "下载失败，请稍后重试")
            } finally {
                progress = null
            }
        }
    }

    fun openRelease() {
        val url = info?.githubReleaseUrl?.takeIf { it.isNotBlank() } ?: return
        runCatching { api.openBrowserUrl(url) }.onFailure { toast("发布页打开失败", it.message.orEmpty()) }
    }
}

@Composable
internal fun rememberAppUpdates(api: ApiClient, onToast: (String, String) -> Unit): AppUpdates {
    val scope = rememberCoroutineScope()
    val toast by rememberUpdatedState(onToast)
    return remember(api, scope) { AppUpdates(api, scope) { title, body -> toast(title, body) } }
}

@Composable
internal fun UpdateSection(updates: AppUpdates) {
    val info = updates.info
    val progress = updates.progress
    IosSettingsGroup {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text("当前版本", color = SetSub, fontSize = 12.sp)
                Text(
                    if (updates.supportsApk) "${updates.version} (Build ${updates.build})" else updates.version,
                    color = Color.White, fontSize = 16.sp, fontWeight = FontWeight.SemiBold,
                )
            }
            TextButton(onClick = { updates.check() }, enabled = !updates.checking && progress == null) {
                Text(if (updates.checking) "检查中…" else "检查更新", color = SetBlue)
            }
        }
        HorizontalDivider(color = SetSep)
        when {
            updates.checking -> LinearProgressIndicator(Modifier.fillMaxWidth(), color = SetBlue)
            info == null -> Text("暂未读取到发布信息，请点「检查更新」重试。", color = SetSub)
            !updates.supportsApk -> Text(
                if (info.githubReleaseUrl.isNotBlank()) "桌面版请前往发布页查看和下载更新。" else "暂无桌面版发布信息。",
                color = SetSub,
            )
            !info.available || info.versionCode <= 0 -> Text("服务端暂未提供安装包。", color = SetSub)
            else -> {
                val size = if (info.apkSize > 0) String.format(Locale.US, " · %.1f MB", info.apkSize / (1024.0 * 1024.0)) else ""
                Text(
                    if (updates.hasNewApk) "发现新版本 v${info.versionName}$size" else "已是最新版本",
                    color = if (updates.hasNewApk) SetGreen else Color.White,
                    fontSize = 15.sp, fontWeight = FontWeight.SemiBold,
                )
                if (info.notes.isNotBlank() && info.versionCode >= updates.build) {
                    Text(info.notes, color = SetSub, fontSize = 13.sp, lineHeight = 19.sp)
                }
                if (progress != null) LinearProgressIndicator(progress = { progress }, modifier = Modifier.fillMaxWidth())
                if (info.versionCode >= updates.build) {
                    Button(onClick = updates::download, enabled = progress == null, modifier = Modifier.fillMaxWidth()) {
                        Text(
                            when {
                                progress != null -> "下载中 ${(progress * 100).toInt()}%…"
                                updates.hasNewApk -> "立即下载并安装 v${info.versionName}"
                                else -> "重新下载覆盖安装 v${info.versionName}"
                            },
                        )
                    }
                }
            }
        }
        if (!info?.githubReleaseUrl.isNullOrBlank()) {
            TextButton(onClick = updates::openRelease) { Text("打开 GitHub Releases 发布页", color = SetBlue) }
        }
    }
}
