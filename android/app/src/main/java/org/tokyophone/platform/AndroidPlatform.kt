package org.tokyophone.platform

import android.app.Activity
import android.app.DatePickerDialog
import android.app.TimePickerDialog
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.KeyStore
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import androidx.activity.compose.BackHandler as AndroidBackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.graphics.painter.Painter
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.res.painterResource
import androidx.core.content.FileProvider
import androidx.core.view.WindowCompat
import java.io.IOException
import org.tokyophone.BuildConfig
import org.tokyophone.R

class AndroidPlatform(context: Context, override val defaultBaseUrl: String) : ClientPlatform {
    private val appContext = context.applicationContext
    override val appForegroundFlow = kotlinx.coroutines.flow.MutableStateFlow(true)
    fun setForeground(inForeground: Boolean) {
        appForegroundFlow.value = inForeground
    }
    override val imageCacheDir: java.io.File
        get() = java.io.File(appContext.cacheDir, "tokyo_media_cache")
    override val appVersionCode: Int
        get() = BuildConfig.VERSION_CODE
    override val appVersionName: String
        get() = BuildConfig.VERSION_NAME
    override val supportsInAppApkUpdate: Boolean
        get() = true
    override val apkUpdateDir: java.io.File
        get() = java.io.File(appContext.cacheDir, "apk_updates").apply { mkdirs() }

    override fun installApk(apkFile: java.io.File) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !appContext.packageManager.canRequestPackageInstalls()) {
            val permIntent = Intent(
                android.provider.Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:${appContext.packageName}"),
            ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            appContext.startActivity(permIntent)
            throw IllegalStateException("请先开启「允许安装未知应用」开关，返回后点安装即可直接升级（安装包已下好）")
        }
        val uri = FileProvider.getUriForFile(appContext, "${appContext.packageName}.fileprovider", apkFile)
        val installIntent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        appContext.startActivity(installIntent)
    }
    private val prefs = context.getSharedPreferences("tokyo_phone_prefs", Context.MODE_PRIVATE)
    private val resolver = context.contentResolver

    override fun getPreference(key: String): String? = prefs.getString(key, null)

    override fun getIntPreference(key: String, default: Int): Int = prefs.getInt(key, default)

    override fun updatePreferences(vararg changes: Pair<String, Any?>) {
        val editor = prefs.edit()
        for ((key, value) in changes) {
            when (value) {
                null -> editor.remove(key)
                is Int -> editor.putInt(key, value)
                is String -> editor.putString(key, value)
                else -> error("Unsupported preference type")
            }
        }
        editor.apply()
    }

    override fun loadToken(): String = getPreference("app_token")?.trim().orEmpty()

    override fun saveToken(token: String) = updatePreferences("app_token" to token.ifEmpty { null })

    override fun loadAccountSession(): String {
        val stored = prefs.getString(ACCOUNT_SESSION, null) ?: return ""
        return runCatching {
            val encrypted = Base64.getDecoder().decode(stored)
            val key = keyStore().getKey(ACCOUNT_SESSION, null) as SecretKey
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, encrypted.copyOfRange(0, 12)))
            String(cipher.doFinal(encrypted, 12, encrypted.size - 12), Charsets.UTF_8)
        }.getOrDefault("")
    }

    @Synchronized
    override fun saveAccountSession(value: String) {
        if (value.isEmpty()) {
            if (!prefs.edit().remove(ACCOUNT_SESSION).commit()) throw IOException("无法清除本机登录")
            return
        }
        val store = keyStore()
        val key = store.getKey(ACCOUNT_SESSION, null) as? SecretKey ?: KeyGenerator
            .getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
            .apply {
                init(KeyGenParameterSpec.Builder(
                    ACCOUNT_SESSION, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
                ).setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .build())
            }.generateKey()
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key)
        val encoded = Base64.getEncoder().encodeToString(cipher.iv + cipher.doFinal(value.toByteArray(Charsets.UTF_8)))
        if (!prefs.edit().putString(ACCOUNT_SESSION, encoded).commit()) throw IOException("无法保存本机登录")
    }

    override fun openBrowser(url: String) {
        appContext.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }

    private fun keyStore() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    private companion object {
        const val ACCOUNT_SESSION = "org.tokyophone.account-session"
    }

    override fun readImage(uri: String, defaultMimeType: String): LocalImage {
        val local = Uri.parse(uri)
        val bytes = resolver.openInputStream(local)?.use { it.readBytes() }
            ?: throw IOException("无法读取本地图片")
        return LocalImage(bytes, resolver.getType(local) ?: defaultMimeType)
    }

    override fun saveImage(fileName: String, mimeType: String, bytes: ByteArray): String {
        val values = ContentValues().apply {
            put(MediaStore.Images.Media.DISPLAY_NAME, fileName)
            put(MediaStore.Images.Media.MIME_TYPE, mimeType)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                put(MediaStore.Images.Media.RELATIVE_PATH, "${Environment.DIRECTORY_PICTURES}/TokyoPhone")
                put(MediaStore.Images.Media.IS_PENDING, 1)
            }
        }
        val uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values)
            ?: throw IOException("无法写入系统相册")
        try {
            resolver.openOutputStream(uri)?.use { it.write(bytes) }
                ?: throw IOException("打开相册输出流失败")
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val done = ContentValues().apply { put(MediaStore.Images.Media.IS_PENDING, 0) }
                resolver.update(uri, done, null, null)
            }
        } catch (error: Exception) {
            runCatching { resolver.delete(uri, null, null) }
            throw error
        }
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) "Pictures/TokyoPhone/$fileName" else fileName
    }
}

@Composable
fun BackHandler(enabled: Boolean = true, onBack: () -> Unit) = AndroidBackHandler(enabled, onBack)

@Composable
fun SystemBarAppearance(light: Boolean) {
    val view = LocalView.current
    SideEffect {
        val window = (view.context as? Activity)?.window ?: return@SideEffect
        val controller = WindowCompat.getInsetsController(window, view)
        controller.isAppearanceLightStatusBars = light
        controller.isAppearanceLightNavigationBars = light
    }
}

@Composable
fun appIconPainter(name: String): Painter = painterResource(
    when (name) {
        "icon_velvet" -> R.drawable.icon_velvet
        "icon_studio" -> R.drawable.icon_studio
        "icon_offline" -> R.drawable.icon_offline
        "icon_pure" -> R.drawable.icon_pure
        else -> error("Unknown icon: $name")
    },
)

@Composable
fun rememberImagePicker(onSelected: (String?) -> Unit): () -> Unit {
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) {
        onSelected(it?.toString())
    }
    return { picker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) }
}

@Composable
fun rememberDateTimePicker(): DateTimePicker {
    val context = LocalContext.current
    return remember(context) {
        object : DateTimePicker {
            override fun date(year: Int, month: Int, day: Int, onSelected: (Int, Int, Int) -> Unit) {
                DatePickerDialog(context, { _, y, m, d -> onSelected(y, m, d) }, year, month, day).show()
            }

            override fun time(hour: Int, minute: Int, onSelected: (Int, Int) -> Unit) {
                TimePickerDialog(context, { _, h, m -> onSelected(h, m) }, hour, minute, true).show()
            }
        }
    }
}

const val desktopUi = false

@Composable
@Suppress("UNUSED_PARAMETER")
fun DesktopListShortcuts(
    canRefresh: Boolean,
    refresh: () -> Unit,
    canLoadOlder: Boolean = false,
    loadOlder: (() -> Unit)? = null,
) = Unit
