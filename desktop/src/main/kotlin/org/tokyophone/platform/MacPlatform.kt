package org.tokyophone.platform

import java.awt.Desktop
import java.io.IOException
import java.net.URI
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardCopyOption
import java.nio.file.StandardOpenOption
import java.util.Properties
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

class MacPlatform : ClientPlatform {
    private fun resourceText(path: String): String = javaClass.getResourceAsStream(path)
        ?.bufferedReader()?.use { it.readText().trim() }.orEmpty()
    override val defaultBaseUrl: String = resourceText("/tokyo-public-endpoint.txt")
    override val appVersionName: String = resourceText("/tokyo-desktop-version.txt")
    private val home = Path.of(System.getProperty("user.home"))
    private val directory = home.resolve("Library/Application Support/Tokyo Phone Open")
    override val imageCacheDir: java.io.File
        get() = directory.resolve("media-cache").toFile()
    private val preferences = directory.resolve("preferences.properties")
    private val preferencesLock = Any()
    private val values = Properties().apply {
        if (Files.isRegularFile(preferences)) {
            runCatching { Files.newInputStream(preferences).use(::load) }
        }
    }
    private val writer = Executors.newSingleThreadScheduledExecutor { runnable ->
        Thread(runnable, "tokyo-preferences").apply { isDaemon = true }
    }
    private var pendingWrite: ScheduledFuture<*>? = null
    private var dirty = false

    override fun getPreference(key: String): String? = synchronized(preferencesLock) {
        values.getProperty(key)
    }

    override fun getIntPreference(key: String, default: Int): Int =
        getPreference(key)?.toIntOrNull() ?: default

    override fun updatePreferences(vararg changes: Pair<String, Any?>) = synchronized(preferencesLock) {
        for ((key, value) in changes) {
            if (value == null) values.remove(key) else values.setProperty(key, value.toString())
        }
        dirty = true
        pendingWrite?.cancel(false)
        pendingWrite = writer.schedule({ runCatching { flushPreferences() } }, 300, TimeUnit.MILLISECONDS)
    }

    fun flushPreferences() = synchronized(preferencesLock) {
        if (!dirty) return@synchronized
        Files.createDirectories(directory)
        val temporary = Files.createTempFile(directory, "preferences-", ".tmp")
        try {
            Files.newOutputStream(temporary).use { values.store(it, null) }
            Files.move(temporary, preferences, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE)
            dirty = false
        } finally {
            Files.deleteIfExists(temporary)
        }
    }

    override fun loadToken(): String = readKeychain(SERVICE)

    override fun saveToken(token: String) = writeKeychain(SERVICE, token)

    override fun loadAccountSession(): String = readKeychain(ACCOUNT_SERVICE)

    override fun saveAccountSession(value: String) = writeKeychain(ACCOUNT_SERVICE, value)

    override fun openBrowser(url: String) {
        Desktop.getDesktop().browse(URI(url))
    }

    private fun readKeychain(service: String): String {
        val process = security("find-generic-password", "-a", account, "-s", service, "-w").start()
        val result = process.inputStream.bufferedReader().use { it.readText().trimEnd('\r', '\n') }
        return if (process.waitFor() == 0) result else ""
    }

    private fun writeKeychain(service: String, token: String) {
        if (token.isEmpty()) {
            val process = security("delete-generic-password", "-a", account, "-s", service)
                .redirectOutput(ProcessBuilder.Redirect.DISCARD)
                .start()
            if (process.waitFor() != 0 && readKeychain(service).isNotEmpty()) {
                throw IOException("无法删除钥匙串中的访问密钥")
            }
            return
        }
        // Pass the value on stdin so it cannot appear in the process list or a shell command.
        if (token.any { it.isWhitespace() || it.isISOControl() || it == '"' || it == '\\' || it == '\'' }) {
            throw IOException("访问密钥包含不支持的字符")
        }
        val process = security("-i").redirectOutput(ProcessBuilder.Redirect.DISCARD).start()
        process.outputStream.bufferedWriter().use { input ->
            input.write("add-generic-password -U -a \"$account\" -s \"$service\" -w \"$token\"\n")
        }
        if (process.waitFor() != 0 || readKeychain(service) != token) {
            throw IOException("无法将访问密钥写入 macOS 钥匙串")
        }
    }

    private val account: String
        get() = System.getProperty("user.name")

    private fun security(vararg arguments: String): ProcessBuilder =
        ProcessBuilder("/usr/bin/security", *arguments).redirectError(ProcessBuilder.Redirect.DISCARD)

    override fun readImage(uri: String, defaultMimeType: String): LocalImage {
        val file = Path.of(URI(uri))
        val mimeType = Files.probeContentType(file)
            ?: if (file.fileName.toString().endsWith(".webp", ignoreCase = true)) "image/webp" else defaultMimeType
        return LocalImage(Files.readAllBytes(file), mimeType)
    }

    override fun saveImage(fileName: String, mimeType: String, bytes: ByteArray): String {
        val folder = home.resolve("Pictures/TokyoPhone")
        Files.createDirectories(folder)
        val file = folder.resolve(fileName)
        Files.write(file, bytes, StandardOpenOption.CREATE_NEW)
        return file.toString()
    }

    private companion object {
        const val SERVICE = "org.tokyophone.open.app-token"
        const val ACCOUNT_SERVICE = "org.tokyophone.open.account-session"
    }
}
