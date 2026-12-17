package org.tokyophone.data

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.getAndUpdate
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import org.tokyophone.account.SyncKey
import org.tokyophone.platform.ClientPlatform
import org.tokyophone.platform.LocalImage
import org.tokyophone.model.*
import java.io.IOException
import java.util.Base64
import java.util.UUID
import java.util.concurrent.TimeUnit

data class AppPushEvent(
    val title: String,
    val body: String,
    val targetApp: String = "",
    val charId: String? = null,
    /** Show the banner even when the target screen is already open. */
    val alwaysShow: Boolean = false,
)

class ServerHttpException(val code: Int, message: String) : IOException(message)

class ApiClient(
    private val platform: ClientPlatform,
    val accountMode: Boolean = false,
    private val onSyncEdit: (SyncKey, String?) -> Unit = { _, _ -> },
) {
    val baseUrl: String = platform.defaultBaseUrl.trim().trimEnd('/')
    private val token = platform.loadToken().trim()

    // Application-lifetime scope so slow AI/NAI jobs keep running even if user exits to Home or switches apps!
    val appScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    @Volatile private var lastBackgroundedAt: Long = 0L
    @Volatile private var lastForegroundResumedAt: Long = System.currentTimeMillis()
    val isAppInForeground: Boolean get() = platform.isAppInForeground
    val dataVersion = MutableStateFlow(0L)
    val pendingLineChars = MutableStateFlow<Set<String>>(emptySet())
    val bufferedLineCounts = MutableStateFlow<Map<String, Int>>(emptyMap())
    val lineDrafts = MutableStateFlow<Map<String, String>>(loadSavedLineDrafts())
    private val lineDraftImages = java.util.concurrent.ConcurrentHashMap<String, String>()
    val offlineDrafts = MutableStateFlow<Map<String, String>>(loadSavedOfflineDrafts())

    private fun loadSavedOfflineDrafts(): Map<String, String> {
        val raw = platform.getPreference("offline_drafts_json") ?: return emptyMap()
        return runCatching {
            val obj = JSONObject(raw)
            buildMap {
                val keys = obj.keys()
                while (keys.hasNext()) {
                    val k = keys.next()
                    val v = obj.optString(k, "")
                    if (v.isNotEmpty()) put(k, v)
                }
            }
        }.getOrDefault(emptyMap())
    }

    private fun persistOfflineDrafts(map: Map<String, String>) {
        val obj = JSONObject()
        map.forEach { (k, v) -> if (v.isNotEmpty()) obj.put(k, v) }
        platform.updatePreferences("offline_drafts_json" to obj.toString())
    }

    fun getOfflineDraft(sessionId: String): String = offlineDrafts.value[sessionId].orEmpty()

    fun setOfflineDraft(sessionId: String, text: String) {
        setOfflineDraftLocal(sessionId, text)
        if (sessionId.isNotBlank()) onSyncEdit(SyncKey("offline_draft", sessionId), text.ifEmpty { null })
    }

    private fun setOfflineDraftLocal(sessionId: String, text: String) {
        if (sessionId.isBlank()) return
        val cur = offlineDrafts.value
        val existing = cur[sessionId].orEmpty()
        if (existing == text) return
        val next = cur.toMutableMap()
        if (text.isEmpty()) next.remove(sessionId) else next[sessionId] = text
        offlineDrafts.value = next
        persistOfflineDrafts(next)
    }

    private fun loadSavedLineDrafts(): Map<String, String> {
        val raw = platform.getPreference("line_drafts_json") ?: return emptyMap()
        return runCatching {
            val obj = JSONObject(raw)
            buildMap {
                val keys = obj.keys()
                while (keys.hasNext()) {
                    val k = keys.next()
                    val v = obj.optString(k, "")
                    if (v.isNotEmpty()) put(k, v)
                }
            }
        }.getOrDefault(emptyMap())
    }

    private fun persistLineDrafts(map: Map<String, String>) {
        val obj = JSONObject()
        map.forEach { (k, v) -> if (v.isNotEmpty()) obj.put(k, v) }
        platform.updatePreferences("line_drafts_json" to obj.toString())
    }

    fun getLineDraft(charId: String): String = lineDrafts.value[charId].orEmpty()

    fun setLineDraft(charId: String, text: String) {
        setLineDraftLocal(charId, text)
        if (charId.isNotBlank()) onSyncEdit(SyncKey("line_draft", charId), text.ifEmpty { null })
    }

    private fun setLineDraftLocal(charId: String, text: String) {
        val cur = lineDrafts.value
        val existing = cur[charId].orEmpty()
        if (existing == text) return
        val next = cur.toMutableMap()
        if (text.isEmpty()) next.remove(charId) else next[charId] = text
        lineDrafts.value = next
        persistLineDrafts(next)
    }

    fun getLineDraftImage(charId: String): String? = lineDraftImages[charId]

    fun setLineDraftImage(charId: String, uri: String?) {
        if (uri == null) lineDraftImages.remove(charId) else lineDraftImages[charId] = uri
    }

    fun clearLineDraft(charId: String) {
        setLineDraft(charId, "")
        lineDraftImages.remove(charId)
    }

    private data class BufferedLineItem(
        val tempId: String,
        val content: String,
        val imageUri: String?,
        val onErrorRestore: () -> Unit,
    )
    private val lineBufferLock = Any()
    private val lineBuffers = HashMap<String, MutableList<BufferedLineItem>>()
    private val lineBufferJobs = HashMap<String, kotlinx.coroutines.Job>()
    private val lineInFlightJobs = HashMap<String, kotlinx.coroutines.Job>()
    private val lineInFlightCalls = java.util.concurrent.ConcurrentHashMap<String, okhttp3.Call>()
    private val lineUnackedBatches = HashMap<String, MutableList<BufferedLineItem>>()
    private val lineInFlightEpoch = HashMap<String, Long>()
    private val lineBufferCharCache = HashMap<String, CharacterProfile>()
    private val lineTypingAt = java.util.concurrent.ConcurrentHashMap<String, Long>()
    private val lineBufferFirstAt = java.util.concurrent.ConcurrentHashMap<String, Long>()
    private val lineFlushImmediateNext = java.util.concurrent.ConcurrentHashMap<String, Boolean>()
    val activeMediaRenders = MutableStateFlow<Set<String>>(emptySet())
    val activePhubRefreshCount = MutableStateFlow(0)
    val activeXRefreshing = MutableStateFlow(false)
    val activeOfRefreshing = MutableStateFlow(false)
    val activeXOlderLoading = MutableStateFlow(false)
    val activeOfOlderLoading = MutableStateFlow(false)
    val activePhubOlderLoading = MutableStateFlow(false)
    val activeVelvetRefreshing = MutableStateFlow(false)
    val activePureRefreshing = MutableStateFlow(false)
    val activeDatingDiscovery = MutableStateFlow(false)
    data class StudioRollTask(
        val id: String,
        val label: String,
        val progress: String,
    )
    val activeStudioRollTasks = MutableStateFlow<List<StudioRollTask>>(emptyList())
    val activeStudioRolling = MutableStateFlow(false)
    val studioRollingProgress = MutableStateFlow("")
    val pendingOfflineSessions = MutableStateFlow<Set<String>>(emptySet())
    val settlingOfflineSessions = MutableStateFlow<Set<String>>(emptySet())
    val activeOfflineCreating = MutableStateFlow(false)
    val activeWorldEvolving = MutableStateFlow(false)
    val expandingCharacters = MutableStateFlow<List<ExpandingCharacterInfo>>(emptyList())
    private val localExpandingIds = java.util.concurrent.ConcurrentHashMap<String, ExpandingCharacterInfo>()
    val pushEvents = MutableSharedFlow<AppPushEvent>(extraBufferCapacity = 24)

    fun syncExpandingCharacters(serverList: List<ExpandingCharacterInfo>) {
        val merged = LinkedHashMap<String, ExpandingCharacterInfo>()
        serverList.forEach { merged[it.id] = it }
        localExpandingIds.values.forEach { if (!merged.containsKey(it.id)) merged[it.id] = it }
        expandingCharacters.value = merged.values.toList()
    }

    fun bumpVersion() {
        dataVersion.update { it + 1L }
    }

    // In-memory resident cache (stale-while-revalidate for 0ms instant app switching)
    @Volatile var cachedCharacters: List<CharacterProfile> = emptyList()
    @Volatile var cachedWorldAgentHistory: List<WorldAgentMessage> = emptyList()
    @Volatile var cachedLineChats: List<LineChatPreview> = emptyList()
    val cachedChannelChats = java.util.concurrent.ConcurrentHashMap<String, List<LineChatPreview>>()
    val cachedPureBeaconsByChar = java.util.concurrent.ConcurrentHashMap<String, PureBeacon>()
    val cachedLineMessages = java.util.concurrent.ConcurrentHashMap<String, Pair<CharacterProfile, List<LineMessage>>>()

    fun normalizeChannel(channel: String?): String {
        val s = channel.orEmpty().trim().lowercase()
        return when (s) {
            "", "line" -> "line"
            "of", "onlyfans" -> "onlyfans"
            "pornhub", "phub" -> "phub"
            "tinder", "spark", "dating" -> "dating"
            "x", "x_alt", "pure", "velvet" -> s
            else -> "line"
        }
    }

    fun chatSessionKey(channel: String, charId: String): String {
        val ch = normalizeChannel(channel)
        return if (ch == "line") charId else "$ch:$charId"
    }

    private fun splitSessionKey(sessionKey: String): Pair<String, String> {
        val idx = sessionKey.indexOf(':')
        return if (idx > 0) {
            val ch = normalizeChannel(sessionKey.substring(0, idx))
            ch to sessionKey.substring(idx + 1)
        } else {
            "line" to sessionKey
        }
    }
    val cachedXFeed = java.util.concurrent.ConcurrentHashMap<String, List<XPost>>()
    val cachedOfFeed = java.util.concurrent.ConcurrentHashMap<String, Pair<List<CharacterProfile>, List<OfPost>>>()
    val cachedPhubVideos = java.util.concurrent.ConcurrentHashMap<String, List<PhubVideo>>()
    @Volatile var cachedPhubCreators: List<PhubCreator> = emptyList()
    val cachedXProfileMeta = java.util.concurrent.ConcurrentHashMap<String, Pair<Int, Boolean>>()
    val cachedOfProfileMeta = java.util.concurrent.ConcurrentHashMap<String, Pair<Int, Boolean>>()
    val cachedPhubProfileMeta = java.util.concurrent.ConcurrentHashMap<String, Pair<Int, Boolean>>()
    @Volatile var cachedDatingDeck: Pair<List<CharacterProfile>, List<CharacterProfile>>? = null
    @Volatile var cachedPureFeed: Pair<List<PureBeacon>, Int>? = null
    @Volatile var cachedVelvetList: Pair<List<CharacterProfile>, List<VelvetBooking>>? = null
    @Volatile var cachedVelvetAddresses: List<String> = listOf(
        "港区 · 东京安达仕 / 六本木君悦套房",
        "银座半岛酒店 / 港区私人公寓",
    )
    @Volatile var cachedMedia: List<MediaItem> = emptyList()
    @Volatile var cachedOfflineSessions: List<OfflineSession> = emptyList()
    val cachedOfflineDetails = java.util.concurrent.ConcurrentHashMap<String, OfflineSessionDetail>()
    @Volatile var cachedWorldClock: WorldClock? = null

    private val uiScrollMap = java.util.concurrent.ConcurrentHashMap<String, Pair<Int, Int>>().apply {
        val raw = platform.getPreference("ui_scroll_positions_json")
        if (!raw.isNullOrBlank()) {
            runCatching {
                val obj = JSONObject(raw)
                val keys = obj.keys()
                while (keys.hasNext()) {
                    val k = keys.next()
                    val item = obj.optJSONObject(k) ?: continue
                    put(k, item.optInt("i", 0) to item.optInt("o", 0))
                }
            }
        }
    }

    private val uiStateMap = java.util.concurrent.ConcurrentHashMap<String, String>().apply {
        val raw = platform.getPreference("ui_view_state_json")
        if (!raw.isNullOrBlank()) {
            runCatching {
                val obj = JSONObject(raw)
                val keys = obj.keys()
                while (keys.hasNext()) {
                    val k = keys.next()
                    put(k, obj.optString(k, ""))
                }
            }
        }
    }

    fun getUiScrollPosition(key: String): Pair<Int, Int>? = if (key.isBlank()) null else uiScrollMap[key]

    fun saveUiScrollPosition(key: String, index: Int, offset: Int) {
        if (key.isBlank()) return
        uiScrollMap[key] = index.coerceAtLeast(0) to offset.coerceAtLeast(0)
    }

    fun flushUiScrollPrefs() {
        runCatching {
            val obj = JSONObject()
            uiScrollMap.forEach { (k, pair) ->
                obj.put(k, JSONObject().put("i", pair.first).put("o", pair.second))
            }
            platform.updatePreferences("ui_scroll_positions_json" to obj.toString())
        }
    }

    fun getUiState(key: String, default: String = ""): String {
        if (key.isBlank()) return default
        return uiStateMap[key] ?: default
    }

    fun setUiState(key: String, value: String) {
        if (key.isBlank()) return
        val prev = uiStateMap[key]
        if (prev == value) return
        if (value.isEmpty()) uiStateMap.remove(key) else uiStateMap[key] = value
        runCatching {
            val obj = JSONObject()
            uiStateMap.forEach { (k, v) -> if (v.isNotEmpty()) obj.put(k, v) }
            platform.updatePreferences("ui_view_state_json" to obj.toString())
        }
    }

    private val offlineScrollMap = java.util.concurrent.ConcurrentHashMap<String, Pair<Int, Int>>().apply {
        val raw = platform.getPreference("offline_scroll_json")
        if (!raw.isNullOrBlank()) {
            runCatching {
                val obj = JSONObject(raw)
                val keys = obj.keys()
                while (keys.hasNext()) {
                    val k = keys.next()
                    val item = obj.optJSONObject(k) ?: continue
                    put(k, item.optInt("i", 0) to item.optInt("o", 0))
                }
            }
        }
    }

    var lastOfflineSessionId: String?
        get() = platform.getPreference("last_offline_session_id")?.takeIf { it.isNotBlank() }
        set(value) {
            platform.updatePreferences("last_offline_session_id" to value.orEmpty())
            onSyncEdit(SyncKey("resume", "offline_session"), value?.takeIf { it.isNotBlank() })
        }

    var lastOfflineTab: Int
        get() = platform.getIntPreference("last_offline_tab", 0).coerceIn(0, 1)
        set(value) {
            platform.updatePreferences("last_offline_tab" to value.coerceIn(0, 1))
        }

    fun setLastOfflineLocation(sessionId: String?, tab: Int) {
        platform.updatePreferences(
            "last_offline_session_id" to sessionId.orEmpty(),
            "last_offline_tab" to tab.coerceIn(0, 1),
        )
        onSyncEdit(SyncKey("resume", "offline_session"), sessionId?.takeIf { it.isNotBlank() })
    }

    val lastLineSessionId: String?
        get() = platform.getPreference("last_line_session_id")?.takeIf { it.isNotBlank() }

    fun rememberLineSession(charId: String) {
        if (!accountMode || charId.isBlank()) return
        platform.updatePreferences("last_line_session_id" to charId)
        onSyncEdit(SyncKey("resume", "line_session"), charId)
    }

    fun applySyncedValue(key: SyncKey, value: String?) {
        when (key.scope) {
            "line_draft" -> setLineDraftLocal(key.key, value.orEmpty())
            "offline_draft" -> setOfflineDraftLocal(key.key, value.orEmpty())
            "resume" -> when (key.key) {
                "offline_session" -> platform.updatePreferences("last_offline_session_id" to value)
                "line_session" -> platform.updatePreferences("last_line_session_id" to value)
            }
        }
    }

    fun getOfflineScrollPosition(sessionId: String): Pair<Int, Int>? = offlineScrollMap[sessionId]

    fun saveOfflineScrollPosition(sessionId: String, index: Int, offset: Int) {
        if (sessionId.isBlank()) return
        offlineScrollMap[sessionId] = index.coerceAtLeast(0) to offset.coerceAtLeast(0)
    }

    fun flushOfflineScrollPrefs() {
        runCatching {
            val obj = JSONObject()
            offlineScrollMap.forEach { (k, pair) ->
                obj.put(k, JSONObject().put("i", pair.first).put("o", pair.second))
            }
            platform.updatePreferences("offline_scroll_json" to obj.toString())
        }
    }

    fun currentEstimatedWorldMs(): Long =
        cachedWorldClock?.estimatedWorldMs(System.currentTimeMillis()) ?: 0L

    fun clearCache() {
        cachedCharacters = emptyList()
        cachedWorldAgentHistory = emptyList()
        cachedLineChats = emptyList()
        cachedLineMessages.clear()
        cachedXFeed.clear()
        cachedOfFeed.clear()
        cachedPhubVideos.clear()
        cachedPhubCreators = emptyList()
        cachedDatingDeck = null
        cachedPureFeed = null
        cachedVelvetList = null
        cachedMedia = emptyList()
        cachedOfflineSessions = emptyList()
        cachedOfflineDetails.clear()
        offlineScrollMap.clear()
        uiScrollMap.clear()
        uiStateMap.clear()
        platform.updatePreferences(
            "last_offline_session_id" to null,
            "last_offline_tab" to null,
            "offline_scroll_json" to null,
            "ui_scroll_positions_json" to null,
            "ui_view_state_json" to null,
        )
    }

    suspend fun preloadAll() = coroutineScope {
        listOf(
            async { runCatching { getCharacters() } },
            async { runCatching { getLineChats() } },
            async { runCatching { getXFeed("for_you", "") } },
            async { runCatching { getOfFeed("") } },
            async { runCatching { getPhubVideos("全部") } },
            async { runCatching { getDatingDeck() } },
            async { runCatching { getPureFeed() } },
            async { runCatching { getVelvetList("全部") } },
            async { runCatching { getOfflineSessions() } },
            async { runCatching { getMedia("") } },
        ).forEach { it.await() }
    }

    private val client = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(320, TimeUnit.SECONDS)
        .writeTimeout(60, TimeUnit.SECONDS)
        .pingInterval(15, TimeUnit.SECONDS)
        .retryOnConnectionFailure(false)
        .followSslRedirects(false)
        .addNetworkInterceptor { chain ->
            val original = chain.request()
            val request = original.newBuilder().removeHeader("X-App-Token").removeHeader("Authorization")
            if (token.isNotEmpty() && isServerResource(original.url)) {
                if (accountMode) request.header("Authorization", "Bearer $token")
                else request.header("X-App-Token", token)
            }
            chain.proceed(request.build())
        }
        .build()

    val mediaCacheDir: java.io.File? = platform.imageCacheDir?.let { root ->
        val digestBytes = java.security.MessageDigest.getInstance("SHA-256")
            .digest("$baseUrl|$accountMode|$token".toByteArray(Charsets.UTF_8))
        val scopeHex = digestBytes.take(10).joinToString("") { "%02x".format(it) }
        java.io.File(root, scopeHex).apply { mkdirs() }
    }

    val imageHttpClient: OkHttpClient = client.newBuilder()
        .readTimeout(60, TimeUnit.SECONDS)
        .apply {
            mediaCacheDir?.let { dir ->
                cache(okhttp3.Cache(java.io.File(dir, "okhttp").apply { mkdirs() }, 256L * 1024 * 1024))
            }
        }
        .addNetworkInterceptor { chain ->
            val req = chain.request()
            val resp = chain.proceed(req)
            if (req.method == "GET" && resp.isSuccessful && isServerResource(req.url, mediaOnly = true)) {
                resp.newBuilder()
                    .removeHeader("Pragma")
                    .header("Cache-Control", "private, max-age=31536000, immutable")
                    .build()
            } else {
                resp
            }
        }
        .build()

    private fun isServerResource(target: HttpUrl, mediaOnly: Boolean = false): Boolean {
        val server = baseUrl.toHttpUrlOrNull() ?: return false
        if (target.scheme != server.scheme || target.host != server.host || target.port != server.port) return false
        val prefix = server.encodedPath.trimEnd('/')
        val path = target.encodedPath
        return path.startsWith("$prefix/media/") || (!mediaOnly && path.startsWith("$prefix/api/"))
    }

    fun resolveMediaUrl(path: String?): String {
        val clean = path?.trim().orEmpty()
        if (clean.isEmpty() || clean.startsWith("content://") || clean.startsWith("file:")) return clean
        val target = (clean.toHttpUrlOrNull() ?: "$baseUrl/${clean.trimStart('/')}".toHttpUrlOrNull())
            ?: return clean
        if (baseUrl.startsWith("https://") && !target.isHttps) return ""
        return if (isServerResource(target, mediaOnly = true)) {
            target.newBuilder().removeAllQueryParameters("token").build().toString()
        } else {
            target.toString()
        }
    }

    fun resolveThumbUrl(path: String?, width: Int = 360): String {
        val fullUrl = resolveMediaUrl(path)
        val target = fullUrl.toHttpUrlOrNull() ?: return fullUrl
        if (!isServerResource(target, mediaOnly = true)) return fullUrl
        return target.newBuilder().setQueryParameter("w", width.toString()).build().toString()
    }

    private fun isTransientTransportError(err: Throwable): Boolean =
        err is IOException && err !is ServerHttpException

    private fun isNearBackgroundTransition(): Boolean {
        if (!platform.isAppInForeground) return true
        val now = System.currentTimeMillis()
        return (now - lastForegroundResumedAt) < 12_000L || (now - lastBackgroundedAt) < 8_000L
    }

    suspend fun awaitForegroundIfSuspended() {
        if (!platform.isAppInForeground) {
            platform.appForegroundFlow.first { it }
            kotlinx.coroutines.delay(550L)
        }
    }

    init {
        appScope.launch {
            var wasFg = platform.isAppInForeground
            platform.appForegroundFlow.collect { inFg ->
                if (wasFg && !inFg) {
                    lastBackgroundedAt = System.currentTimeMillis()
                } else if (!wasFg && inFg) {
                    lastForegroundResumedAt = System.currentTimeMillis()
                    runCatching { client.connectionPool.evictAll() }
                    launch {
                        kotlinx.coroutines.delay(450L)
                        runCatching { getHome() }
                        runCatching { getCharacters() }
                        runCatching {
                            val list = getOfflineSessions()
                            list.filter { it.generating }.forEach { sess ->
                                watchOfflineGeneration(sess.id, isOpening = sess.turnCount <= 1)
                            }
                        }
                        bumpVersion()
                    }
                }
                wasFg = inFg
            }
        }
    }

    private suspend fun requestJson(
        method: String,
        endpoint: String,
        body: JSONObject? = null,
    ): JSONObject = withContext(Dispatchers.IO) {
        val url = "$baseUrl$endpoint"
        val builder = Request.Builder()
            .url(url)
            .header("Accept", "application/json")
            .header("X-App-Foreground", if (platform.isAppInForeground) "1" else "0")

        val jsonMedia = "application/json; charset=utf-8".toMediaType()
        when (method) {
            "GET" -> builder.get()
            "DELETE" -> builder.delete()
            "PUT" -> builder.put((body?.toString() ?: "{}").toRequestBody(jsonMedia))
            else -> builder.post((body?.toString() ?: "{}").toRequestBody(jsonMedia))
        }

        client.newCall(builder.build()).execute().use { resp ->
            val raw = resp.body?.string().orEmpty()
            val parsed = runCatching { JSONObject(raw) }.getOrNull()
            if (!resp.isSuccessful) {
                val msg = parsed?.optString("error").orEmpty().ifBlank { "HTTP ${resp.code}" }
                throw ServerHttpException(resp.code, msg)
            }
            parsed ?: JSONObject().put("ok", true)
        }
    }

    suspend fun getHome(): HomeSummary =
        HomeSummary.fromJson(requestJson("GET", "/api/home")).also {
            if (it.worldClock.worldMs > 0L) cachedWorldClock = it.worldClock
            syncExpandingCharacters(it.expandingCharacters)
        }

    // ═══ FLOWING WORLD CLOCK & CHARACTER MEMORY ENGINE ═══
    private fun readWorldClock(response: JSONObject): WorldClock {
        val clock = WorldClock.fromJson(response.getJSONObject("clock"))
        check(clock.localDateTime() != null) { "服务器没有返回有效的世界时间" }
        cachedWorldClock = clock
        return clock
    }

    suspend fun getWorldClock(): WorldClock =
        readWorldClock(requestJson("GET", "/api/world/clock"))

    suspend fun updateWorldClock(change: WorldClockChange): WorldClock =
        readWorldClock(requestJson("PUT", "/api/world/clock", change.toJson()))

    suspend fun getCharacterMemories(charId: String): CharacterMemoryBundle {
        val res = requestJson("GET", "/api/characters/$charId/memories")
        val arr = res.optJSONArray("memories")
        val mems = if (arr != null) List(arr.length()) { CharacterMemoryItem.fromJson(arr.getJSONObject(it)) } else emptyList()
        return CharacterMemoryBundle(
            state = CharacterCognitiveState.fromJson(res.optJSONObject("state")),
            memories = mems,
            uncompressedLineCount = res.optInt("uncompressed_line_count", 0),
            worldClock = WorldClock.fromJson(res.optJSONObject("world_clock")),
        )
    }

    suspend fun addCharacterMemory(
        charId: String,
        summary: String,
        importance: Int = 4,
        source: String = "manual",
    ): CharacterMemoryItem {
        val res = requestJson(
            "POST",
            "/api/characters/$charId/memories",
            JSONObject()
                .put("summary", summary.trim())
                .put("importance", importance)
                .put("source", source),
        )
        return CharacterMemoryItem.fromJson(res.getJSONObject("memory"))
    }

    suspend fun compressCharacterMemories(charId: String, force: Boolean = true): CharacterMemoryBundle {
        val res = requestJson(
            "POST",
            "/api/characters/$charId/memories/compress",
            JSONObject().put("force", force),
        )
        val arr = res.optJSONArray("memories")
        val mems = if (arr != null) List(arr.length()) { CharacterMemoryItem.fromJson(arr.getJSONObject(it)) } else emptyList()
        return CharacterMemoryBundle(
            state = CharacterCognitiveState.fromJson(res.optJSONObject("state")),
            memories = mems,
            uncompressedLineCount = res.optInt("uncompressed_line_count", 0),
            worldClock = getWorldClock(),
        )
    }

    suspend fun updateCharacterMemory(
        memoryId: String,
        summary: String,
        worldTimeLabel: String? = null,
    ): CharacterMemoryItem {
        val body = JSONObject().put("summary", summary.trim())
        if (!worldTimeLabel.isNullOrBlank()) {
            body.put("world_time_label", worldTimeLabel.trim())
        }
        val res = requestJson("PUT", "/api/memories/$memoryId", body)
        return CharacterMemoryItem.fromJson(res.getJSONObject("memory"))
    }

    suspend fun updateCharacterState(charId: String, patch: JSONObject): CharacterCognitiveState {
        val res = requestJson("PUT", "/api/characters/$charId/state", patch)
        return CharacterCognitiveState.fromJson(res.optJSONObject("state"))
    }

    suspend fun updateCharacterStateFields(
        charId: String,
        currentLocation: String,
        currentActivity: String,
        currentOutfit: String,
        recentExperience: String,
        innerThought: String,
        userImpression: String,
    ): CharacterCognitiveState {
        val patch = JSONObject()
            .put("current_location", currentLocation.trim())
            .put("current_activity", currentActivity.trim())
            .put("current_outfit", currentOutfit.trim())
            .put("recent_experience", recentExperience.trim())
            .put("inner_thought", innerThought.trim())
            .put("user_impression", userImpression.trim())
        return updateCharacterState(charId, patch)
    }

    suspend fun deleteCharacterMemory(memoryId: String) {
        requestJson("DELETE", "/api/memories/$memoryId")
    }

    suspend fun updateIntimateStats(charId: String, stats: IntimateStats): CharacterProfile {
        val res = requestJson("PUT", "/api/characters/$charId/intimate-stats", stats.toJson())
        return CharacterProfile.fromJson(res.getJSONObject("character"))
    }

    suspend fun evolveWorld(force: Boolean = true): Pair<Int, String> {
        val res = postAsyncJob("/api/world/evolve", JSONObject().put("force", force), kindHint = "world_evolve")
        val arr = res.optJSONArray("updated")
        val count = arr?.length() ?: 0
        val sample = if (arr != null && arr.length() > 0) {
            val first = arr.getJSONObject(0)
            "${first.optString("name")}：${first.optString("summary")}"
        } else {
            val reason = res.optString("reason", "世界已同步")
            if (reason == "already_running") "后台正在演进中，请稍候" else reason
        }
        return count to sample
    }

    fun evolveWorldInBackground(force: Boolean = true) {
        if (activeWorldEvolving.value) {
            pushEvents.tryEmit(AppPushEvent("台下演进进行中", "正在后台同步各角色近况，完成后自动通知"))
            return
        }
        activeWorldEvolving.value = true
        appScope.launch {
            try {
                runCatching {
                    val (cnt, sample) = evolveWorld(force = force)
                    runCatching { getCharacters() }
                    runCatching { getLineChats() }
                    runCatching { getHome() }
                    bumpVersion()
                    if (cnt > 0) {
                        pushEvents.tryEmit(AppPushEvent("台下演进完成 ($cnt 人)", sample.take(65)))
                    } else {
                        pushEvents.tryEmit(AppPushEvent("台下演进", sample.take(65)))
                    }
                }.onFailure { err ->
                    pushEvents.tryEmit(AppPushEvent("台下演进失败", err.message?.take(65) ?: "请稍后重试"))
                }
            } finally {
                activeWorldEvolving.value = false
            }
        }
    }

    suspend fun getCharacters(): List<CharacterProfile> {
        val res = requestJson("GET", "/api/characters")
        val expArr = res.optJSONArray("expanding_characters")
        if (expArr != null) {
            val expList = List(expArr.length()) { ExpandingCharacterInfo.fromJson(expArr.getJSONObject(it)) }
            syncExpandingCharacters(expList)
        }
        val arr = res.optJSONArray("characters") ?: return emptyList()
        return List(arr.length()) { CharacterProfile.fromJson(arr.getJSONObject(it)) }.also { cachedCharacters = it }
    }

    suspend fun createMaleLineContact(prompt: String): CharacterProfile {
        val body = JSONObject().put("prompt", prompt.trim())
        val res = requestJson("POST", "/api/line/male-contact", body)
        val created = CharacterProfile.fromJson(res.getJSONObject("character"))
        runCatching { getCharacters() }
        bumpVersion()
        return created
    }

    suspend fun saveCharacter(char: CharacterProfile, isNew: Boolean = false): CharacterProfile {
        val res = if (isNew) {
            requestJson("POST", "/api/characters", char.toJson())
        } else {
            requestJson("PUT", "/api/characters/${char.id}", char.toJson())
        }
        return CharacterProfile.fromJson(res.getJSONObject("character"))
    }

    suspend fun getWorldAgentHistory(): Pair<String, List<WorldAgentMessage>> {
        val res = requestJson("GET", "/api/world-agent/history")
        val sid = res.optString("session_id", "")
        val arr = res.optJSONArray("messages")
        val list = mutableListOf<WorldAgentMessage>()
        if (arr != null) {
            for (i in 0 until arr.length()) {
                arr.optJSONObject(i)?.let { list.add(WorldAgentMessage.fromJson(it)) }
            }
        }
        cachedWorldAgentHistory = list
        return sid to list
    }

    suspend fun resetWorldAgent(): String {
        val res = requestJson("POST", "/api/world-agent/reset", JSONObject())
        cachedWorldAgentHistory = emptyList()
        return res.optString("session_id", "")
    }

    suspend fun getWorldAgentSessions(): Pair<String, List<WorldAgentSessionSummary>> {
        val res = requestJson("GET", "/api/world-agent/sessions")
        val activeSid = res.optString("active_session_id", "")
        val arr = res.optJSONArray("sessions")
        val list = mutableListOf<WorldAgentSessionSummary>()
        if (arr != null) {
            for (i in 0 until arr.length()) {
                arr.optJSONObject(i)?.let { list.add(WorldAgentSessionSummary.fromJson(it)) }
            }
        }
        return activeSid to list
    }

    suspend fun switchWorldAgentSession(sessionId: String): List<WorldAgentMessage> {
        val res = requestJson("POST", "/api/world-agent/switch", JSONObject().put("session_id", sessionId))
        val arr = res.optJSONArray("messages")
        val list = mutableListOf<WorldAgentMessage>()
        if (arr != null) {
            for (i in 0 until arr.length()) {
                arr.optJSONObject(i)?.let { list.add(WorldAgentMessage.fromJson(it)) }
            }
        }
        cachedWorldAgentHistory = list
        return list
    }

    suspend fun deleteWorldAgentSession(sessionId: String): Pair<String, List<WorldAgentSessionSummary>> {
        val res = requestJson("DELETE", "/api/world-agent/sessions/$sessionId")
        val activeSid = res.optString("active_session_id", "")
        val arr = res.optJSONArray("sessions")
        val list = mutableListOf<WorldAgentSessionSummary>()
        if (arr != null) {
            for (i in 0 until arr.length()) {
                arr.optJSONObject(i)?.let { list.add(WorldAgentSessionSummary.fromJson(it)) }
            }
        }
        if (list.none { it.isActive }) {
            cachedWorldAgentHistory = emptyList()
        }
        return activeSid to list
    }

    suspend fun rollbackWorldAgentTo(messageId: String): List<WorldAgentMessage> {
        val res = requestJson("POST", "/api/world-agent/rollback", JSONObject().put("message_id", messageId))
        val arr = res.optJSONArray("messages")
        val list = mutableListOf<WorldAgentMessage>()
        if (arr != null) {
            for (i in 0 until arr.length()) {
                arr.optJSONObject(i)?.let { list.add(WorldAgentMessage.fromJson(it)) }
            }
        }
        cachedWorldAgentHistory = list
        return list
    }

    suspend fun sendWorldAgentMessage(
        content: String,
        truncateFromMessageId: String = "",
        onProgress: (String) -> Unit = {},
        onStream: (String) -> Unit = {},
    ): List<WorldAgentMessage> {
        val body = JSONObject().put("content", content.trim())
        if (truncateFromMessageId.isNotBlank()) {
            body.put("truncate_from_message_id", truncateFromMessageId.trim())
        }
        val res = postAsyncJob(
            "/api/world-agent/chat",
            body,
            kindHint = "world_agent_chat",
            pollIntervalMs = 350L,
            onProgress = onProgress,
            onStream = onStream,
        )
        val arr = res.optJSONArray("messages")
        if (arr != null) {
            val list = mutableListOf<WorldAgentMessage>()
            for (i in 0 until arr.length()) {
                arr.optJSONObject(i)?.let { list.add(WorldAgentMessage.fromJson(it)) }
            }
            cachedWorldAgentHistory = list
            return list
        }
        return listOf(
            WorldAgentMessage.fromJson(res.getJSONObject("user_message")),
            WorldAgentMessage.fromJson(res.getJSONObject("assistant_message")),
        ).also { cachedWorldAgentHistory = it }
    }

    suspend fun executeWorldAgentBlueprint(
        blueprintJson: String,
        onProgress: (String) -> Unit = {},
    ): JSONObject {
        val bp = JSONObject(blueprintJson)
        return postAsyncJob(
            "/api/world-agent/execute",
            JSONObject().put("blueprint", bp),
            kindHint = "world_agent_build",
            onProgress = onProgress,
        )
    }

    /** The scriptwriter reply being generated. Held here so it survives leaving the page. */
    data class WorldAgentTurn(
        val priorMessages: List<WorldAgentMessage>,
        val userMessage: WorldAgentMessage,
        val draft: String,
        val status: String = "AI 编剧思考中...",
        val streamingText: String = "",
        val result: List<WorldAgentMessage>? = null,
        val error: String? = null,
        val cancelled: Boolean = false,
    ) {
        val isRunning: Boolean get() = result == null && error == null && !cancelled
    }

    /** A blueprint being executed, kept for the same reason. */
    data class WorldAgentBuild(
        val messageId: String,
        val status: String = "准备执行方案...",
        val result: JSONObject? = null,
        val error: String? = null,
    ) {
        val isRunning: Boolean get() = result == null && error == null
    }

    val worldAgentTurn = MutableStateFlow<WorldAgentTurn?>(null)
    val worldAgentBuild = MutableStateFlow<WorldAgentBuild?>(null)
    val executedWorldAgentIds = MutableStateFlow<Set<String>>(emptySet())
    private var worldAgentTurnJob: Job? = null

    fun startWorldAgentTurn(content: String, truncateFromMessageId: String, priorMessages: List<WorldAgentMessage>) {
        if (worldAgentTurn.value?.isRunning == true) return
        val user = WorldAgentMessage(id = "temp_${UUID.randomUUID()}", role = "user", content = content)
        // The draft goes back into the input box if sending fails; an edited message is still in the history.
        val draft = if (truncateFromMessageId.isBlank()) content else ""
        worldAgentTurn.value = WorldAgentTurn(priorMessages, user, draft)
        fun change(transform: (WorldAgentTurn) -> WorldAgentTurn) = worldAgentTurn.update { current ->
            if (current?.userMessage?.id == user.id && !current.cancelled) transform(current) else current
        }
        worldAgentTurnJob = appScope.launch {
            runCatching {
                sendWorldAgentMessage(
                    content = content,
                    truncateFromMessageId = truncateFromMessageId,
                    onProgress = { status -> change { it.copy(status = status) } },
                    onStream = { partial -> change { it.copy(streamingText = partial) } },
                )
            }.onSuccess { list -> change { it.copy(result = list) } }
                .onFailure { err ->
                    if (err is CancellationException) return@onFailure
                    change { it.copy(error = err.message ?: "请求失败") }
                }
        }
    }

    fun stopWorldAgentTurn() {
        worldAgentTurn.update { current ->
            if (current != null && current.isRunning) current.copy(cancelled = true) else current
        }
        worldAgentTurnJob?.cancel()
        worldAgentTurnJob = null
        appScope.launch {
            runCatching { requestJson("POST", "/api/world-agent/stop", JSONObject()) }
        }
    }

    fun finishWorldAgentTurn(turn: WorldAgentTurn) {
        worldAgentTurn.update { if (it?.userMessage?.id == turn.userMessage.id) null else it }
    }

    fun startWorldAgentBuild(messageId: String, blueprintJson: String) {
        if (worldAgentBuild.value?.isRunning == true) return
        worldAgentBuild.value = WorldAgentBuild(messageId)
        fun change(transform: (WorldAgentBuild) -> WorldAgentBuild) = worldAgentBuild.update { current ->
            if (current?.messageId == messageId) transform(current) else current
        }
        appScope.launch {
            runCatching {
                executeWorldAgentBlueprint(blueprintJson) { status -> change { it.copy(status = status) } }
            }.onSuccess { result ->
                executedWorldAgentIds.update { it + messageId }
                runCatching { getCharacters() }
                bumpVersion()
                change { it.copy(result = result) }
            }.onFailure { err -> change { it.copy(error = err.message ?: "执行方案失败") } }
        }
    }

    fun finishWorldAgentBuild(build: WorldAgentBuild) {
        worldAgentBuild.update { if (it?.messageId == build.messageId) null else it }
    }

    suspend fun deleteCharacter(id: String) {
        requestJson("DELETE", "/api/characters/$id")
    }

    suspend fun toggleCharacterLock(id: String, locked: Boolean): CharacterProfile {
        val res = requestJson("POST", "/api/characters/$id/lock", JSONObject().put("locked", locked))
        val updated = CharacterProfile.fromJson(res.getJSONObject("character"))
        cachedCharacters = cachedCharacters.map { if (it.id == updated.id) updated else it }
        bumpVersion()
        return updated
    }

    suspend fun toggleCharacterEnabled(id: String, enabled: Boolean): CharacterProfile {
        val res = requestJson("POST", "/api/characters/$id/toggle", JSONObject().put("is_enabled", enabled))
        val updated = CharacterProfile.fromJson(res.getJSONObject("character"))
        cachedCharacters = cachedCharacters.map { if (it.id == updated.id) updated else it }
        cachedXFeed.clear()
        cachedOfFeed.clear()
        cachedPhubVideos.clear()
        cachedDatingDeck = null
        cachedPureFeed = null
        cachedVelvetList = null
        appScope.launch {
            runCatching { preloadAll() }
            bumpVersion()
        }
        bumpVersion()
        return updated
    }

    suspend fun switchCharacterPack(mode: String): List<CharacterProfile> {
        val res = requestJson("POST", "/api/characters/pack-switch", JSONObject().put("mode", mode))
        val arr = res.optJSONArray("characters")
        val list = if (arr != null) List(arr.length()) { CharacterProfile.fromJson(arr.getJSONObject(it)) } else getCharacters()
        cachedCharacters = list
        cachedLineChats = emptyList()
        cachedChannelChats.clear()
        cachedPureBeaconsByChar.clear()
        cachedXFeed.clear()
        cachedOfFeed.clear()
        cachedPhubVideos.clear()
        cachedDatingDeck = null
        cachedPureFeed = null
        cachedVelvetList = null
        runCatching { preloadAll() }
        bumpVersion()
        return list
    }

    suspend fun purgeUnlockedCharacters(onlyAmbient: Boolean = false): Pair<Int, List<String>> {
        val res = requestJson(
            "POST",
            "/api/characters/purge-unlocked",
            JSONObject().put("only_ambient", onlyAmbient).put("dry_run", false),
        )
        val count = res.optInt("deleted_count", 0)
        val names = res.optJSONArray("deleted_names").toStringList()
        runCatching { getCharacters() }
        runCatching { preloadAll() }
        bumpVersion()
        return count to names
    }

    private suspend fun pollAsyncJob(
        jobId: String,
        maxWaitMs: Long = 480_000L,
        pollIntervalMs: Long = 2200L,
        onProgress: (String) -> Unit = {},
        onStream: ((String) -> Unit)? = null,
        onPartial: (JSONObject) -> Unit = {},
    ): JSONObject {
        val deadline = System.currentTimeMillis() + maxWaitMs
        var consecutiveErrors = 0
        while (System.currentTimeMillis() < deadline) {
            if (!platform.isAppInForeground) {
                awaitForegroundIfSuspended()
                continue
            }
            kotlinx.coroutines.delay(pollIntervalMs)
            if (!platform.isAppInForeground) {
                awaitForegroundIfSuspended()
                continue
            }
            val res = runCatching { requestJson("GET", "/api/jobs/$jobId") }.getOrElse { err ->
                if (isTransientTransportError(err) && isNearBackgroundTransition()) {
                    awaitForegroundIfSuspended()
                    kotlinx.coroutines.delay(1000L)
                    return@getOrElse null
                }
                consecutiveErrors++
                if (consecutiveErrors >= 20) throw err
                null
            } ?: continue
            consecutiveErrors = 0
            val job = res.optJSONObject("job") ?: continue
            val status = job.optString("status", "running")
            val streamText = job.optString("stream_text", "")
            if (streamText.isNotBlank()) onStream?.invoke(streamText)
            val progress = job.optString("progress", "")
            if (progress.isNotBlank() || streamText.isNotBlank()) onProgress(progress)
            job.optJSONObject("partial")?.let(onPartial)
            when (status) {
                "done" -> return job.optJSONObject("result") ?: JSONObject()
                "error" -> throw ServerHttpException(500, job.optString("error", "生成失败"))
            }
        }
        throw IOException("后台任务等待超时，请稍后刷新查看")
    }

    private suspend fun postAsyncJob(
        endpoint: String,
        body: JSONObject = JSONObject(),
        kindHint: String = "",
        maxWaitMs: Long = 480_000L,
        pollIntervalMs: Long = 2200L,
        onProgress: (String) -> Unit = {},
        onStream: ((String) -> Unit)? = null,
    ): JSONObject {
        val payload = JSONObject(body.toString()).put("async", true)
        val launched = try {
            requestJson("POST", endpoint, payload)
        } catch (err: Throwable) {
            if (isTransientTransportError(err) && isNearBackgroundTransition()) {
                awaitForegroundIfSuspended()
                val activeJobId = runCatching {
                    val jobs = requestJson("GET", "/api/jobs/active").optJSONArray("jobs")
                    var found = ""
                    if (jobs != null) {
                        for (i in 0 until jobs.length()) {
                            val j = jobs.getJSONObject(i)
                            val k = j.optString("kind", "")
                            val p = j.optJSONObject("meta")?.optString("path", "").orEmpty()
                            if ((kindHint.isNotBlank() && k == kindHint) || p == endpoint) {
                                found = j.optString("id", "")
                                break
                            }
                        }
                    }
                    found
                }.getOrDefault("")
                if (activeJobId.isNotBlank()) {
                    return pollAsyncJob(activeJobId, maxWaitMs = maxWaitMs, pollIntervalMs = pollIntervalMs, onProgress = onProgress, onStream = onStream)
                }
                requestJson("POST", endpoint, payload)
            } else {
                throw err
            }
        }
        val jobId = launched.optString("job_id", "")
        return if (jobId.isNotBlank() && launched.optBoolean("async", false)) {
            pollAsyncJob(jobId, maxWaitMs = maxWaitMs, pollIntervalMs = pollIntervalMs, onProgress = onProgress, onStream = onStream)
        } else {
            launched
        }
    }

    suspend fun expandCharacter(id: String): CharacterProfile {
        val result = postAsyncJob("/api/characters/$id/expand", JSONObject(), kindHint = "expand")
        return CharacterProfile.fromJson(result.getJSONObject("character"))
    }

    // Survives leaving CharacterEditorView or switching apps (never fails on back-swipe!)
    fun expandCharacterInBackground(charId: String, charName: String) {
        if (localExpandingIds.containsKey(charId)) return
        val info = ExpandingCharacterInfo(charId, charName, System.currentTimeMillis())
        localExpandingIds[charId] = info
        syncExpandingCharacters(expandingCharacters.value)
        appScope.launch {
            runCatching {
                val expanded = expandCharacter(charId)
                cachedCharacters = cachedCharacters.map { if (it.id == expanded.id) expanded else it }
                runCatching { getCharacters() }
                runCatching { getLineChats() }
                if (cachedXFeed.isNotEmpty()) runCatching { getXFeed("for_you", "") }
                if (cachedOfFeed.isNotEmpty()) runCatching { getOfFeed("") }
                if (cachedPhubVideos.isNotEmpty()) runCatching { getPhubVideos("全部") }
                runCatching { getHome() }
                localExpandingIds.remove(charId)
                syncExpandingCharacters(expandingCharacters.value.filterNot { it.id == charId })
                bumpVersion()
                pushEvents.tryEmit(
                    AppPushEvent(
                        title = "角色细化完成",
                        body = "${expanded.name} 的 Pro 档案、私密履历与多平台账号已补全",
                        targetApp = "STUDIO",
                        charId = expanded.id,
                    ),
                )
            }.onFailure { err ->
                localExpandingIds.remove(charId)
                syncExpandingCharacters(expandingCharacters.value.filterNot { it.id == charId })
                bumpVersion()
                pushEvents.tryEmit(
                    AppPushEvent(
                        title = "细化失败",
                        body = "$charName：${err.message?.take(60) ?: "请稍后重试"}",
                    ),
                )
            }
        }
    }

    suspend fun renderPortrait(
        charId: String,
        outfitMode: String = "everyday",
        sceneTags: String = "",
        setAsAvatar: Boolean = true,
        nsfw: Boolean = false,
    ): CharacterProfile {
        val res = postAsyncJob(
            "/api/characters/$charId/render-portrait",
            JSONObject().apply {
                put("outfit_mode", outfitMode)
                if (sceneTags.isNotBlank()) put("scene_tags", sceneTags)
                put("set_as_avatar", setAsAvatar)
                put("nsfw", nsfw)
                put("wait", true)
            },
            kindHint = "render_portrait",
        )
        return CharacterProfile.fromJson(res.getJSONObject("character")).also { rendered ->
            cachedCharacters = if (cachedCharacters.any { it.id == rendered.id }) {
                cachedCharacters.map { if (it.id == rendered.id) rendered else it }
            } else {
                listOf(rendered) + cachedCharacters
            }
            bumpVersion()
        }
    }

    fun renderPortraitInBackground(
        charId: String,
        charName: String,
        outfitMode: String,
        label: String,
        setAsAvatar: Boolean,
        nsfw: Boolean,
        onCompleted: (CharacterProfile) -> Unit = {},
    ) {
        val key = "portrait:$charId:$outfitMode"
        if (activeMediaRenders.value.contains(key)) return
        activeMediaRenders.value = activeMediaRenders.value + key
        appScope.launch {
            runCatching {
                val rendered = renderPortrait(
                    charId = charId,
                    outfitMode = outfitMode,
                    setAsAvatar = setAsAvatar,
                    nsfw = nsfw,
                )
                runCatching { getMedia("") }
                bumpVersion()
                withContext(Dispatchers.Main) { runCatching { onCompleted(rendered) } }
                pushEvents.tryEmit(
                    AppPushEvent(
                        title = "角色工坊 · 出图完成",
                        body = "$charName · $label",
                        targetApp = "STUDIO",
                        charId = rendered.id,
                    ),
                )
            }.onFailure { err ->
                pushEvents.tryEmit(
                    AppPushEvent(
                        title = "角色工坊 · 出图失败",
                        body = err.message?.take(60) ?: "请稍后重试",
                    ),
                )
            }
            activeMediaRenders.value = activeMediaRenders.value - key
            bumpVersion()
        }
    }

    suspend fun rollCharacter(
        nationality: String = "",
        ward: String = "",
        bodyType: String = "",
        cupSize: String = "",
        targetApp: String = "",
        faceclaimHint: String = "",
        customHint: String = "",
        castingMode: String = "fit",
        appsEnabled: AppsEnabled? = null,
        appsMode: String = "auto",
        onProgress: (String) -> Unit = {},
    ): CharacterProfile {
        val body = JSONObject().apply {
            if (nationality.isNotBlank() && nationality != "留空") put("nationality", nationality)
            if (ward.isNotBlank() && ward != "留空") put("tokyo_ward", ward)
            if (bodyType.isNotBlank() && bodyType != "留空") put("body_type", bodyType)
            if (cupSize.isNotBlank() && cupSize != "留空") put("cup_size", cupSize)
            if (targetApp.isNotBlank()) put("target_app", targetApp)
            if (faceclaimHint.isNotBlank()) put("faceclaim_hint", faceclaimHint)
            if (customHint.isNotBlank()) put("custom_hint", customHint)
            put("casting_mode", castingMode.ifBlank { "fit" })
            if (appsMode == "manual" && appsEnabled != null) {
                put("apps_mode", "manual")
                put("apps_enabled", appsEnabled.toJson())
            } else {
                put("apps_mode", appsMode)
            }
            put("save", true)
            put("auto_render", true)
            put("wait_render", true)
        }
        val result = postAsyncJob("/api/characters/roll", body, kindHint = "roll", onProgress = onProgress)
        return CharacterProfile.fromJson(result.getJSONObject("character"))
    }

    fun rollCharacterInBackground(
        nationality: String = "",
        ward: String = "",
        bodyType: String = "",
        cupSize: String = "",
        faceclaimHint: String = "",
        customHint: String = "",
        castingMode: String = "fit",
        appsEnabled: AppsEnabled? = null,
        appsMode: String = "auto",
    ): Boolean {
        if (activeStudioRollTasks.value.size >= 4) return false
        val taskId = java.util.UUID.randomUUID().toString()
        val taskLabel = faceclaimHint.trim().ifBlank { customHint.trim() }.take(14).ifBlank { "随机新角色" }
        val initProgress = if (castingMode == "random") "正在提交给 Pro 模型构思…" else "正在由选角导演挑选契合皮相…"
        fun syncLegacyRollState(tasks: List<StudioRollTask>) {
            activeStudioRolling.value = tasks.isNotEmpty()
            studioRollingProgress.value = tasks.lastOrNull()?.progress.orEmpty()
        }
        activeStudioRollTasks.update { list ->
            val next = list + StudioRollTask(id = taskId, label = taskLabel, progress = initProgress)
            syncLegacyRollState(next)
            next
        }
        appScope.launch {
            try {
                val created = rollCharacter(
                    nationality = nationality,
                    ward = ward,
                    bodyType = bodyType,
                    cupSize = cupSize,
                    faceclaimHint = faceclaimHint,
                    customHint = customHint,
                    castingMode = castingMode,
                    appsEnabled = appsEnabled,
                    appsMode = appsMode,
                    onProgress = { msg ->
                        activeStudioRollTasks.update { list ->
                            val next = list.map { if (it.id == taskId) it.copy(progress = msg) else it }
                            syncLegacyRollState(next)
                            next
                        }
                    },
                )
                runCatching { getCharacters() }
                runCatching { preloadAll() }
                bumpVersion()
                pushEvents.tryEmit(
                    AppPushEvent(
                        title = "角色工坊 · 新角色入驻",
                        body = "已生成 ${created.name}（${created.bodySummary}）并入驻东京",
                    ),
                )
            } catch (err: Throwable) {
                pushEvents.tryEmit(AppPushEvent("角色工坊", "生成失败（$taskLabel）：${err.message ?: ""}"))
            } finally {
                activeStudioRollTasks.update { list ->
                    val next = list.filterNot { it.id == taskId }
                    syncLegacyRollState(next)
                    next
                }
            }
        }
        return true
    }

    // ═══ LINE & MULTI-APP ISOLATED DMs ═══
    suspend fun getChannelChats(channel: String): List<LineChatPreview> {
        val ch = normalizeChannel(channel)
        val q = if (ch == "line") "" else "?channel=$ch"
        val arr = requestJson("GET", "/api/line/chats$q").optJSONArray("chats") ?: return emptyList()
        return List(arr.length()) { i ->
            val o = arr.getJSONObject(i)
            val pb = o.optJSONObject("pure_beacon")?.let { PureBeacon.fromJson(it) }
            val charObj = CharacterProfile.fromJson(o.getJSONObject("character"))
            if (pb != null) cachedPureBeaconsByChar[charObj.id] = pb
            LineChatPreview(
                character = charObj,
                lastMessage = o.optJSONObject("last_message")?.let { LineMessage.fromJson(it) },
                unreadCount = o.optInt("unread_count", 0),
                channel = normalizeChannel(o.optString("channel", ch)),
                pureBeacon = pb,
            )
        }.also {
            cachedChannelChats[ch] = it
            if (ch == "line") cachedLineChats = it
        }
    }

    suspend fun getLineChats(): List<LineChatPreview> = getChannelChats("line")

    suspend fun getChannelMessages(channel: String, charId: String): Pair<CharacterProfile, List<LineMessage>> {
        val ch = normalizeChannel(channel)
        val sessionKey = chatSessionKey(ch, charId)
        val q = if (ch == "line") "" else "?channel=$ch"
        val res = requestJson("GET", "/api/line/$charId/messages$q")
        val char = CharacterProfile.fromJson(res.getJSONObject("character"))
        res.optJSONObject("pure_beacon")?.let { cachedPureBeaconsByChar[char.id] = PureBeacon.fromJson(it) }
        val arr = res.optJSONArray("messages")
        val serverMsgs = if (arr != null) List(arr.length()) { LineMessage.fromJson(arr.getJSONObject(it)) } else emptyList()
        val queuedIds = synchronized(lineBufferLock) {
            (lineBuffers[sessionKey] ?: emptyList()).map { it.tempId }.toSet()
        }
        val isInFlight = pendingLineChars.value.contains(sessionKey)
        val recentUserServer = serverMsgs.takeLast(12).filter { it.sender == "user" }
        val localPending = (cachedLineMessages[sessionKey]?.second ?: emptyList()).filter { pm ->
            if (!pm.id.startsWith("pending_")) return@filter false
            if (!queuedIds.contains(pm.id) && !isInFlight) return@filter false
            val alreadySaved = recentUserServer.any { sm ->
                sm.content.trim() == pm.content.trim() &&
                    kotlin.math.abs(sm.createdAt - pm.createdAt) < 120_000L
            }
            !alreadySaved
        }
        val deduped = (serverMsgs + localPending).distinctBy { it.id }
        return (char to deduped).also { cachedLineMessages[sessionKey] = it }
    }

    suspend fun getLineMessages(charId: String): Pair<CharacterProfile, List<LineMessage>> =
        getChannelMessages("line", charId)

    suspend fun sendChannelMessageBatch(
        channel: String,
        charId: String,
        items: List<Pair<String, String?>>,
        clientMsgIds: List<String> = emptyList(),
        sessionKeyForCancel: String? = null,
    ): Pair<CharacterProfile, List<LineMessage>> = withContext(Dispatchers.IO) {
        val ch = normalizeChannel(channel)
        val msgArr = org.json.JSONArray()
        for ((idx, pair) in items.withIndex()) {
            val (txt, uri) = pair
            val obj = JSONObject().put("content", txt)
            clientMsgIds.getOrNull(idx)?.takeIf { it.isNotBlank() }?.let { obj.put("client_msg_id", it) }
            if (uri != null) {
                val (bytes, mime) = platform.readImage(uri, "image/jpeg")
                val b64 = Base64.getEncoder().encodeToString(bytes)
                obj.put("image_base64", "data:$mime;base64,$b64")
            }
            msgArr.put(obj)
        }
        val payload = JSONObject().put("channel", ch).put("messages", msgArr)
        val q = if (ch == "line") "" else "?channel=$ch"
        val req = Request.Builder()
            .url("$baseUrl/api/line/$charId/send$q")
            .header("Accept", "application/json")
            .post(payload.toString().toRequestBody("application/json; charset=utf-8".toMediaType()))
            .build()
        val call = client.newCall(req)
        if (sessionKeyForCancel != null) {
            lineInFlightCalls[sessionKeyForCancel] = call
        }
        try {
            call.execute().use { resp ->
            val raw = resp.body?.string().orEmpty()
            val parsed = runCatching { JSONObject(raw) }.getOrNull()
            if (!resp.isSuccessful || parsed == null) {
                throw ServerHttpException(resp.code, parsed?.optString("error").orEmpty().ifBlank { "发送失败 HTTP ${resp.code}" })
            }
            val char = CharacterProfile.fromJson(parsed.getJSONObject("character"))
            val out = mutableListOf<LineMessage>()
            val uArr = parsed.optJSONArray("user_messages")
            if (uArr != null && uArr.length() > 0) {
                for (i in 0 until uArr.length()) out.add(LineMessage.fromJson(uArr.getJSONObject(i)))
            } else {
                parsed.optJSONObject("user_message")?.let { out.add(LineMessage.fromJson(it)) }
            }
            val aiArr = parsed.optJSONArray("ai_messages")
            if (aiArr != null) {
                for (i in 0 until aiArr.length()) out.add(LineMessage.fromJson(aiArr.getJSONObject(i)))
            }
            char to out
            }
        } finally {
            if (sessionKeyForCancel != null) {
                lineInFlightCalls.remove(sessionKeyForCancel, call)
            }
        }
    }

    suspend fun sendLineMessageBatch(
        charId: String,
        items: List<Pair<String, String?>>,
    ): Pair<CharacterProfile, List<LineMessage>> = sendChannelMessageBatch("line", charId, items)

    suspend fun sendChannelMessage(
        channel: String,
        charId: String,
        content: String,
        imageUri: String? = null,
    ): Pair<CharacterProfile, List<LineMessage>> = withContext(Dispatchers.IO) {
        val ch = normalizeChannel(channel)
        val q = if (ch == "line") "" else "?channel=$ch"
        val url = "$baseUrl/api/line/$charId/send$q"
        val reqBuilder = Request.Builder()
            .url(url)

            .header("Accept", "application/json")

        if (imageUri != null) {
            val (bytes, mime) = platform.readImage(imageUri, "image/jpeg")
            val ext = if (mime.contains("png")) "png" else if (mime.contains("webp")) "webp" else "jpg"
            val multipart = MultipartBody.Builder()
                .setType(MultipartBody.FORM)
                .addFormDataPart("channel", ch)
                .addFormDataPart("content", content)
                .addFormDataPart("image", "photo.$ext", bytes.toRequestBody(mime.toMediaType()))
                .build()
            reqBuilder.post(multipart)
        } else {
            val payload = JSONObject().put("channel", ch).put("content", content)
            reqBuilder.post(payload.toString().toRequestBody("application/json; charset=utf-8".toMediaType()))
        }

        client.newCall(reqBuilder.build()).execute().use { resp ->
            val raw = resp.body?.string().orEmpty()
            val parsed = runCatching { JSONObject(raw) }.getOrNull()
            if (!resp.isSuccessful || parsed == null) {
                throw ServerHttpException(resp.code, parsed?.optString("error").orEmpty().ifBlank { "发送失败 HTTP ${resp.code}" })
            }
            val char = CharacterProfile.fromJson(parsed.getJSONObject("character"))
            val out = mutableListOf<LineMessage>()
            parsed.optJSONObject("user_message")?.let { out.add(LineMessage.fromJson(it)) }
            val aiArr = parsed.optJSONArray("ai_messages")
            if (aiArr != null) {
                for (i in 0 until aiArr.length()) {
                    out.add(LineMessage.fromJson(aiArr.getJSONObject(i)))
                }
            }
            char to out
        }
    }

    suspend fun sendLineMessage(
        charId: String,
        content: String,
        imageUri: String? = null,
    ): Pair<CharacterProfile, List<LineMessage>> = sendChannelMessage("line", charId, content, imageUri)

    // Zero-LLM instant card drop: puts the shared X / OnlyFans / PornHub card into target channel and waits for the user to speak first!
    suspend fun shareItemToLine(
        targetCharId: String,
        itemType: String,
        itemId: String,
        channel: String = "line",
    ): Pair<CharacterProfile, LineMessage> = withContext(Dispatchers.IO) {
        val ch = normalizeChannel(channel)
        val payload = JSONObject()
            .put("channel", ch)
            .put("item_type", itemType)
            .put("item_id", itemId)
        val q = if (ch == "line") "" else "?channel=$ch"
        val res = requestJson("POST", "/api/line/$targetCharId/share$q", payload)
        val char = CharacterProfile.fromJson(res.getJSONObject("character"))
        val msg = LineMessage.fromJson(res.getJSONObject("user_message"))
        char to msg
    }

    fun shareItemToLineInBackground(
        targetCharId: String,
        targetCharName: String,
        targetCharAvatar: String = "",
        payload: ShareablePostPayload,
        channel: String = "line",
    ) {
        val ch = normalizeChannel(channel)
        val sessionKey = chatSessionKey(ch, targetCharId)
        val tempId = "pending_share_${System.nanoTime()}"
        val existingChar = cachedCharacters.find { it.id == targetCharId }
            ?: cachedLineMessages[sessionKey]?.first
            ?: CharacterProfile(id = targetCharId, name = targetCharName, avatarUrl = targetCharAvatar, lineUnlocked = (ch == "line"))
        val prev = cachedLineMessages[sessionKey]
        val estWorldMs = currentEstimatedWorldMs().takeIf { it > 0L }
            ?: (prev?.second?.lastOrNull { it.worldTimeMs > 0L }?.worldTimeMs ?: 0L)
        val optimisticCard = PlatformCard(
            platform = payload.itemType,
            charId = payload.authorCharId,
            charName = payload.authorName,
            avatarUrl = payload.authorAvatar,
            handle = payload.handle,
            title = payload.title,
            subtitle = payload.subtitle,
            cardKind = "shared_post",
            itemId = payload.itemId,
            previewUrl = payload.previewUrl,
        )
        val optimisticMsg = LineMessage(
            id = tempId,
            characterId = targetCharId,
            channel = ch,
            sender = "user",
            content = "",
            platformCard = optimisticCard,
            isRead = false,
            createdAt = System.currentTimeMillis(),
            worldTimeMs = estWorldMs,
        )
        cachedLineMessages[sessionKey] = (prev?.first ?: existingChar) to ((prev?.second ?: emptyList()) + optimisticMsg)
        bumpVersion()

        appScope.launch {
            try {
                val (updatedChar, savedMsg) = shareItemToLine(
                    targetCharId = targetCharId,
                    itemType = payload.itemType,
                    itemId = payload.itemId,
                    channel = ch,
                )
                val baseList = (cachedLineMessages[sessionKey]?.second ?: emptyList()).filterNot { it.id == tempId }
                cachedLineMessages[sessionKey] = updatedChar to (baseList + savedMsg).distinctBy { it.id }
                cachedCharacters = if (cachedCharacters.any { it.id == updatedChar.id }) {
                    cachedCharacters.map { if (it.id == updatedChar.id) updatedChar else it }
                } else {
                    cachedCharacters + updatedChar
                }
                runCatching { getChannelChats(ch) }
                if (ch == "x_alt") runCatching { getChannelChats("x") }
                bumpVersion()
            } catch (err: Throwable) {
                val rolled = (cachedLineMessages[sessionKey]?.second ?: emptyList()).filterNot { it.id == tempId }
                cachedLineMessages[sessionKey] = (cachedLineMessages[sessionKey]?.first ?: existingChar) to rolled
                bumpVersion()
                pushEvents.tryEmit(AppPushEvent("转发失败", err.message?.take(60) ?: "请稍后重试"))
            }
        }
    }

    suspend fun renderLinePhoto(
        msgId: String,
        outfitMode: String? = null,
        sceneTags: String? = null,
        nsfw: Boolean? = null,
    ): LineMessage {
        val res = postAsyncJob(
            "/api/line/messages/$msgId/render",
            JSONObject().apply {
                if (outfitMode != null) put("outfit_mode", outfitMode)
                if (!sceneTags.isNullOrBlank()) put("scene_tags", sceneTags.trim())
                if (nsfw != null) put("nsfw", nsfw)
            },
            kindHint = "line_render",
        )
        return LineMessage.fromJson(res.getJSONObject("message"))
    }

    suspend fun updateLineMessage(msgId: String, content: String): LineMessage {
        val res = requestJson("PUT", "/api/line/messages/$msgId", JSONObject().put("content", content.trim()))
        val updated = LineMessage.fromJson(res.getJSONObject("message"))
        val sessionKey = chatSessionKey(updated.channel, updated.characterId)
        cachedLineMessages[sessionKey]?.let { (ch, list) ->
            cachedLineMessages[sessionKey] = ch to list.map { if (it.id == msgId) updated else it }
        }
        runCatching { getChannelChats(updated.channel) }
        bumpVersion()
        return updated
    }

    suspend fun deleteLineMessage(msgId: String, cascade: Boolean = false) {
        val q = if (cascade) "?cascade=1" else ""
        requestJson("DELETE", "/api/line/messages/$msgId$q")
    }

    suspend fun unlockLine(charId: String, source: String, extraInfo: String = ""): CharacterProfile {
        val res = requestJson(
            "POST",
            "/api/line/$charId/unlock",
            JSONObject().put("source", source).put("extra_info", extraInfo).put("send_opener", true),
        )
        val c = CharacterProfile.fromJson(res.getJSONObject("character"))
        if (c.source == "ambient") {
            appScope.launch {
                kotlinx.coroutines.delay(350L)
                runCatching { getHome() }
                bumpVersion()
            }
        }
        return c
    }

    // ═══ X ═══
    suspend fun getXFeed(tab: String = "for_you", charId: String = "", query: String = ""): List<XPost> {
        val cleanQuery = query.trim()
        val q = buildString {
            append("?tab=$tab")
            if (charId.isNotBlank()) append("&character_id=${java.net.URLEncoder.encode(charId, "UTF-8")}")
            if (cleanQuery.isNotBlank()) append("&q=${java.net.URLEncoder.encode(cleanQuery, "UTF-8")}")
        }
        val res = requestJson("GET", "/api/x/feed$q")
        if (charId.isNotBlank() && cleanQuery.isEmpty()) {
            val total = res.optInt("profile_total", 0)
            val hasMore = res.optBoolean("has_more_older", false)
            if (total > 0) cachedXProfileMeta[charId] = total to hasMore
        }
        val arr = res.optJSONArray("posts") ?: return emptyList()
        return List(arr.length()) { XPost.fromJson(arr.getJSONObject(it)) }.also {
            if (cleanQuery.isEmpty()) cachedXFeed["$tab|$charId"] = it
        }
    }

    suspend fun createXPost(content: String) {
        requestJson("POST", "/api/x/posts", JSONObject().put("content", content))
    }

    suspend fun toggleXLike(postId: String) = requestJson("POST", "/api/x/posts/$postId/like")
    suspend fun toggleXRepost(postId: String) = requestJson("POST", "/api/x/posts/$postId/repost")
    suspend fun toggleXFollow(charId: String) = requestJson("POST", "/api/x/follow/$charId")

    suspend fun commentXPost(postId: String, content: String, aiReply: Boolean = true): List<XComment> {
        val arr = requestJson(
            "POST",
            "/api/x/posts/$postId/comment",
            JSONObject().put("content", content).put("ai_reply", aiReply),
        ).optJSONArray("comments") ?: return emptyList()
        return List(arr.length()) { XComment.fromJson(arr.getJSONObject(it)) }
    }

    suspend fun refreshXFeed(charId: String = "", count: Int = 3, query: String = "", mode: String = "newer"): JSONObject {
        return postAsyncJob(
            "/api/x/refresh",
            JSONObject().apply {
                if (charId.isNotBlank()) put("character_id", charId)
                if (query.isNotBlank()) put("query", query.trim())
                if (mode != "newer") put("mode", mode)
                put("count", count)
            },
            kindHint = "x_refresh",
        )
    }

    suspend fun renderXPostPhoto(postId: String): String {
        val url = postAsyncJob("/api/x/posts/$postId/render", JSONObject(), kindHint = "x_render").optString("fileUrl", "")
        if (url.isNotBlank()) {
            cachedXFeed.keys.toList().forEach { k ->
                cachedXFeed[k]?.let { list ->
                    if (list.any { it.id == postId }) {
                        cachedXFeed[k] = list.map { if (it.id == postId) it.copy(imageUrl = url, hasPhoto = true) else it }
                    }
                }
            }
        }
        return url
    }

    // ═══ ONLYFANS ═══
    suspend fun getOfFeed(charId: String = "", query: String = ""): Pair<List<CharacterProfile>, List<OfPost>> {
        val cleanQuery = query.trim()
        val params = mutableListOf<String>()
        if (charId.isNotBlank()) params.add("character_id=${java.net.URLEncoder.encode(charId, "UTF-8")}")
        if (cleanQuery.isNotBlank()) params.add("q=${java.net.URLEncoder.encode(cleanQuery, "UTF-8")}")
        val q = if (params.isNotEmpty()) "?${params.joinToString("&")}" else ""
        val res = requestJson("GET", "/api/of/feed$q")
        if (charId.isNotBlank() && cleanQuery.isEmpty()) {
            val total = res.optInt("profile_total", 0)
            val hasMore = res.optBoolean("has_more_older", false)
            if (total > 0) cachedOfProfileMeta[charId] = total to hasMore
        }
        val cArr = res.optJSONArray("creators")
        val pArr = res.optJSONArray("posts")
        val creators = if (cArr != null) List(cArr.length()) { CharacterProfile.fromJson(cArr.getJSONObject(it)) } else emptyList()
        val posts = if (pArr != null) List(pArr.length()) { OfPost.fromJson(pArr.getJSONObject(it)) } else emptyList()
        return (creators to posts).also {
            if (cleanQuery.isEmpty()) cachedOfFeed[charId] = it
        }
    }

    suspend fun toggleOfSubscribe(charId: String) = requestJson("POST", "/api/of/$charId/subscribe")
    suspend fun unlockOfPost(postId: String) = requestJson("POST", "/api/of/posts/$postId/unlock")
    suspend fun toggleOfLike(postId: String) = requestJson("POST", "/api/of/posts/$postId/like")
    suspend fun renderOfPost(postId: String): JSONObject {
        val res = postAsyncJob("/api/of/posts/$postId/render", JSONObject(), kindHint = "of_render")
        val url = res.optString("fileUrl", "")
        if (url.isNotBlank()) {
            cachedOfFeed.keys.toList().forEach { k ->
                cachedOfFeed[k]?.let { (creators, list) ->
                    if (list.any { it.id == postId }) {
                        cachedOfFeed[k] = creators to list.map { if (it.id == postId) it.copy(imageUrl = url, unlocked = true) else it }
                    }
                }
            }
        }
        return res
    }

    suspend fun continueOfPost(postId: String, hint: String = ""): JSONObject {
        val body = JSONObject().put("hint", hint.trim())
        val res = postAsyncJob("/api/of/posts/$postId/continue", body, kindHint = "of_continue")
        val gArr = res.optJSONArray("gallery")
        val gal = if (gArr != null) {
            List(gArr.length()) { OfGalleryPhoto.fromJson(gArr.getJSONObject(it)) }.filter { it.url.isNotBlank() }
        } else emptyList()
        val pendingCount = res.optInt("pending_shots_count", 0)
        val url = res.optString("fileUrl", "")
        if (gal.isNotEmpty() || url.isNotBlank()) {
            cachedOfFeed.keys.toList().forEach { k ->
                cachedOfFeed[k]?.let { (creators, list) ->
                    if (list.any { it.id == postId }) {
                        cachedOfFeed[k] = creators to list.map { item ->
                            if (item.id == postId) {
                                item.copy(
                                    imageUrl = item.imageUrl.ifBlank { url },
                                    gallery = if (gal.isNotEmpty()) gal else item.gallery,
                                    pendingShotsCount = pendingCount,
                                    unlocked = true,
                                )
                            } else item
                        }
                    }
                }
            }
        }
        return res
    }
    suspend fun refreshOfCreator(charId: String, count: Int = 3, query: String = "", mode: String = "newer") =
        postAsyncJob(
            "/api/of/$charId/refresh",
            JSONObject().apply {
                put("count", count)
                if (query.isNotBlank()) put("query", query.trim())
                if (mode != "newer") put("mode", mode)
            },
            kindHint = "of_refresh",
        )

    // ═══ PRONHUB ═══
    suspend fun getPhubVideos(category: String = "全部", charId: String = "", query: String = ""): List<PhubVideo> {
        val cleanQuery = query.trim()
        val params = mutableListOf<String>()
        if (category != "全部") params.add("category=${java.net.URLEncoder.encode(category, "UTF-8")}")
        if (charId.isNotBlank()) params.add("character_id=${java.net.URLEncoder.encode(charId, "UTF-8")}")
        if (cleanQuery.isNotBlank()) params.add("q=${java.net.URLEncoder.encode(cleanQuery, "UTF-8")}")
        val q = if (params.isNotEmpty()) "?${params.joinToString("&")}" else ""
        val cacheKey = if (charId.isBlank()) category else "char:$charId"
        val res = requestJson("GET", "/api/phub/videos$q")
        if (charId.isNotBlank() && cleanQuery.isEmpty()) {
            val total = res.optInt("profile_total", 0)
            val hasMore = res.optBoolean("has_more_older", false)
            if (total > 0) cachedPhubProfileMeta[charId] = total to hasMore
        }
        res.optJSONArray("creators")?.let { cArr ->
            cachedPhubCreators = List(cArr.length()) { PhubCreator.fromJson(cArr.getJSONObject(it)) }
        }
        val arr = res.optJSONArray("videos") ?: return emptyList()
        return List(arr.length()) { PhubVideo.fromJson(arr.getJSONObject(it)) }.also {
            if (cleanQuery.isEmpty()) cachedPhubVideos[cacheKey] = it
        }
    }

    suspend fun renderPhubThumbnail(videoId: String): JSONObject {
        val res = postAsyncJob("/api/phub/videos/$videoId/render", JSONObject(), kindHint = "phub_render")
        val url = res.optString("fileUrl", "")
        if (url.isNotBlank()) {
            cachedPhubVideos.keys.toList().forEach { k ->
                cachedPhubVideos[k]?.let { list ->
                    if (list.any { it.id == videoId }) {
                        cachedPhubVideos[k] = list.map { if (it.id == videoId) it.copy(thumbnailUrl = url) else it }
                    }
                }
            }
        }
        return res
    }
    suspend fun refreshPhubVideo(charId: String = "", count: Int = 3, query: String = "", autoRender: Boolean = false, mode: String = "newer"): List<String> {
        val body = JSONObject().apply {
            if (charId.isNotBlank()) put("character_id", charId)
            if (query.isNotBlank()) put("query", query.trim())
            if (mode != "newer") put("mode", mode)
            put("count", count)
            put("auto_render", autoRender)
        }
        val res = postAsyncJob("/api/phub/refresh", body, kindHint = "phub_refresh")
        if (charId.isNotBlank()) {
            val total = res.optInt("profile_total", 0)
            val hasMore = res.optBoolean("has_more_older", false)
            if (total > 0) cachedPhubProfileMeta[charId] = total to hasMore
        }
        val vids = res.optJSONArray("videos") ?: return emptyList()
        return List(vids.length()) { vids.getJSONObject(it).optString("id") }.filter { it.isNotBlank() }
    }
    suspend fun refreshPhubComments(videoId: String): List<PhubComment> {
        val arr = requestJson("POST", "/api/phub/videos/$videoId/comments/refresh").optJSONArray("comments") ?: return emptyList()
        return List(arr.length()) { PhubComment.fromJson(arr.getJSONObject(it)) }
    }

    // ═══ SPARK DATING ═══
    suspend fun getDatingDeck(): Pair<List<CharacterProfile>, List<CharacterProfile>> {
        val res = requestJson("GET", "/api/dating/deck")
        val dArr = res.optJSONArray("deck")
        val mArr = res.optJSONArray("matches")
        val deck = if (dArr != null) List(dArr.length()) { CharacterProfile.fromJson(dArr.getJSONObject(it)) } else emptyList()
        val matches = if (mArr != null) List(mArr.length()) { CharacterProfile.fromJson(mArr.getJSONObject(it)) } else emptyList()
        return (deck to matches).also { cachedDatingDeck = it }
    }

    suspend fun swipeDating(charId: String, direction: String): Pair<Boolean, List<String>> {
        val res = requestJson("POST", "/api/dating/$charId/swipe", JSONObject().put("direction", direction))
        val matched = res.optBoolean("matched", false)
        if (matched) {
            appScope.launch {
                kotlinx.coroutines.delay(1400L)
                runCatching { getChannelChats("dating") }
                runCatching { getChannelMessages("dating", charId) }
                bumpVersion()
                kotlinx.coroutines.delay(3800L)
                runCatching { getChannelMessages("dating", charId) }
                runCatching { getChannelChats("dating") }
                runCatching { getHome() }
                bumpVersion()
            }
        }
        return matched to res.optJSONArray("opener").toStringList()
    }

    suspend fun resetPassedDating() = requestJson("POST", "/api/dating/reset-passed")

    // ═══ PURE (18+ TOKYO ANONYMOUS INSTANT HOOKUP) ═══
    suspend fun getPureFeed(category: String = "", query: String = "", charId: String = ""): Pair<List<PureBeacon>, Int> {
        val params = mutableListOf<String>()
        val cleanCat = category.trim()
        val cleanQuery = query.trim()
        val cleanChar = charId.trim()
        if (cleanCat.isNotBlank() && cleanCat != "全部") params.add("category=${java.net.URLEncoder.encode(cleanCat, "UTF-8")}")
        if (cleanQuery.isNotBlank()) params.add("q=${java.net.URLEncoder.encode(cleanQuery, "UTF-8")}")
        if (cleanChar.isNotBlank()) params.add("character_id=${java.net.URLEncoder.encode(cleanChar, "UTF-8")}")
        val q = if (params.isNotEmpty()) "?${params.joinToString("&")}" else ""
        val res = requestJson("GET", "/api/pure/feed$q")
        val arr = res.optJSONArray("beacons")
        val list = if (arr != null) List(arr.length()) { PureBeacon.fromJson(arr.getJSONObject(it)) } else emptyList()
        val unmatched = res.optInt("unmatched_count", list.count { !it.matched })
        return (list to unmatched).also {
            if ((cleanCat.isEmpty() || cleanCat == "全部") && cleanQuery.isEmpty() && cleanChar.isEmpty()) {
                cachedPureFeed = it
            }
        }
    }

    suspend fun refreshPureFeed(category: String = "", query: String = "", count: Int = 3): Pair<List<PureBeacon>, Int> {
        val body = JSONObject().apply {
            put("count", count)
            if (category.isNotBlank() && category != "全部") put("category", category.trim())
            if (query.isNotBlank()) put("query", query.trim())
        }
        val res = postAsyncJob("/api/pure/refresh", body, kindHint = "pure_refresh")
        val arr = res.optJSONArray("beacons")
        val list = if (arr != null) List(arr.length()) { PureBeacon.fromJson(arr.getJSONObject(it)) } else emptyList()
        val unmatched = res.optInt("unmatched_count", list.count { !it.matched })
        return list to unmatched
    }

    fun refreshPureFeedInBackground(category: String = "", query: String = "") {
        if (activePureRefreshing.value) return
        val cleanCat = category.trim()
        val cleanQuery = query.trim()
        activePureRefreshing.value = true
        appScope.launch {
            runCatching {
                refreshPureFeed(category = cleanCat, query = cleanQuery, count = 3)
                runCatching { getPureFeed() }
                runCatching { getCharacters() }
                runCatching { getHome() }
                bumpVersion()
                pushEvents.tryEmit(
                    AppPushEvent(
                        title = if (cleanQuery.isNotBlank()) "Pure · 「$cleanQuery」闪约已刷出" else "Pure · 今夜新闪约上线",
                        body = "附近刚发布了 3 条新的 18+ 匿名今夜闪约帖",
                        targetApp = "PURE",
                    ),
                )
            }.onFailure { err ->
                pushEvents.tryEmit(AppPushEvent("Pure", "刷新失败：${err.message?.take(48) ?: "请稍后重试"}"))
            }
            activePureRefreshing.value = false
            bumpVersion()
        }
    }

    suspend fun renderPureBeaconPhoto(beaconId: String): PureBeacon {
        val res = postAsyncJob("/api/pure/beacons/$beaconId/render", JSONObject(), kindHint = "pure_render")
        val updated = PureBeacon.fromJson(res.getJSONObject("beacon"))
        cachedPureFeed?.let { (curList, unmatched) ->
            if (curList.any { it.id == beaconId }) {
                cachedPureFeed = curList.map { if (it.id == beaconId) updated else it } to unmatched
            }
        }
        return updated
    }

    suspend fun connectPureBeacon(beaconId: String, mode: String): PureConnectResult {
        val res = requestJson("POST", "/api/pure/beacons/$beaconId/connect", JSONObject().put("mode", mode))
        val char = CharacterProfile.fromJson(res.getJSONObject("character"))
        val beacon = PureBeacon.fromJson(res.getJSONObject("beacon"))
        val pf = res.optJSONObject("prefill") ?: JSONObject()
        val prefill = OfflinePrefill(
            charIds = pf.optJSONArray("char_ids").toStringList().ifEmpty { listOf(char.id) },
            location = pf.optString("location", "${beacon.ward} · ${beacon.venuePref}"),
            title = pf.optString("title", "${char.name} · Pure 今夜闪约"),
            openingPrompt = pf.optString("opening_prompt", ""),
            timePreset = pf.optString("time_preset", "night"),
        )
        cachedPureFeed?.let { (curList, _) ->
            val nextList = curList.map { if (it.id == beaconId) beacon else it }
            cachedPureFeed = nextList to nextList.count { !it.matched }
        }
        cachedPureBeaconsByChar[char.id] = beacon
        if (cachedCharacters.any { it.id == char.id }) {
            cachedCharacters = cachedCharacters.map { if (it.id == char.id) char else it }
        } else {
            cachedCharacters = listOf(char) + cachedCharacters
        }
        appScope.launch {
            if (mode != "offline") kotlinx.coroutines.delay(1400L)
            runCatching { getChannelChats("pure") }
            if (mode != "offline") runCatching { getChannelMessages("pure", char.id) }
            runCatching { getHome() }
            bumpVersion()
            if (mode != "offline") {
                kotlinx.coroutines.delay(3800L)
                runCatching { getChannelMessages("pure", char.id) }
                runCatching { getChannelChats("pure") }
                runCatching { getHome() }
                bumpVersion()
            }
        }
        bumpVersion()
        return PureConnectResult(character = char, beacon = beacon, prefill = prefill)
    }

    // ═══ VELVET CONCIERGE ═══
    suspend fun getVelvetList(ward: String = "全部", query: String = ""): Pair<List<CharacterProfile>, List<VelvetBooking>> {
        val params = mutableListOf<String>()
        val cleanWard = ward.trim()
        val cleanQuery = query.trim()
        if (cleanWard.isNotBlank() && cleanWard != "全部") {
            params.add("ward=${java.net.URLEncoder.encode(cleanWard, "UTF-8")}")
        }
        if (cleanQuery.isNotBlank()) {
            params.add("q=${java.net.URLEncoder.encode(cleanQuery, "UTF-8")}")
        }
        val q = if (params.isNotEmpty()) "?${params.joinToString("&")}" else ""
        val res = requestJson("GET", "/api/velvet/list$q")
        val eArr = res.optJSONArray("escorts")
        val bArr = res.optJSONArray("bookings")
        val aArr = res.optJSONArray("addresses")
        if (aArr != null) {
            val addrs = aArr.toStringList()
            if (addrs.isNotEmpty()) cachedVelvetAddresses = addrs
        }
        val escorts = if (eArr != null) List(eArr.length()) { CharacterProfile.fromJson(eArr.getJSONObject(it)) } else emptyList()
        val bookings = if (bArr != null) List(bArr.length()) { VelvetBooking.fromJson(bArr.getJSONObject(it)) } else emptyList()
        return (escorts to bookings).also {
            if ((cleanWard.isEmpty() || cleanWard == "全部") && cleanQuery.isEmpty()) cachedVelvetList = it
        }
    }

    suspend fun refreshVelvet(wardHint: String = "", query: String = "", count: Int = 2): List<CharacterProfile> {
        val body = JSONObject().apply {
            put("count", count)
            if (wardHint.isNotBlank() && wardHint != "全部" && wardHint != "随机") put("ward", wardHint.trim())
            if (query.isNotBlank()) put("query", query.trim())
        }
        val res = postAsyncJob("/api/velvet/refresh", body, kindHint = "velvet_refresh")
        val eArr = res.optJSONArray("escorts")
        val bArr = res.optJSONArray("bookings")
        if (eArr != null && bArr != null) {
            val escorts = List(eArr.length()) { CharacterProfile.fromJson(eArr.getJSONObject(it)) }
            val bookings = List(bArr.length()) { VelvetBooking.fromJson(bArr.getJSONObject(it)) }
            cachedVelvetList = escorts to bookings
        }
        val cArr = res.optJSONArray("characters")
        return if (cArr != null) List(cArr.length()) { CharacterProfile.fromJson(cArr.getJSONObject(it)) } else emptyList()
    }

    suspend fun getVelvetAddresses(): List<String> {
        val addrs = requestJson("GET", "/api/velvet/addresses").optJSONArray("addresses").toStringList()
        if (addrs.isNotEmpty()) cachedVelvetAddresses = addrs
        return cachedVelvetAddresses
    }

    suspend fun saveVelvetAddresses(addresses: List<String>): List<String> {
        val res = requestJson(
            "PUT",
            "/api/velvet/addresses",
            JSONObject().put("addresses", org.json.JSONArray(addresses)),
        )
        val saved = res.optJSONArray("addresses").toStringList()
        if (saved.isNotEmpty()) cachedVelvetAddresses = saved
        bumpVersion()
        return cachedVelvetAddresses
    }

    suspend fun bookVelvet(
        charId: String,
        ward: String,
        locationType: String,
        hours: Int,
        packageName: String,
        notes: String,
        totalJpy: Int = 0,
    ): List<String> {
        val res = requestJson(
            "POST",
            "/api/velvet/book",
            JSONObject().apply {
                put("character_id", charId)
                put("ward", ward)
                put("location_type", locationType)
                put("duration_hours", hours)
                put("package_name", packageName)
                put("special_notes", notes)
                if (totalJpy > 0) put("total_jpy", totalJpy)
            },
        )
        appScope.launch {
            kotlinx.coroutines.delay(1400L)
            runCatching { getChannelChats("velvet") }
            runCatching { getChannelMessages("velvet", charId) }
            bumpVersion()
            kotlinx.coroutines.delay(3800L)
            runCatching { getChannelMessages("velvet", charId) }
            runCatching { getChannelChats("velvet") }
            runCatching { getHome() }
            bumpVersion()
        }
        return res.optJSONArray("opener").toStringList()
    }

    // ═══ OFFLINE WORLD (线下世界) ═══
    suspend fun getOfflineSessions(): List<OfflineSession> {
        val arr = requestJson("GET", "/api/offline/sessions").optJSONArray("sessions") ?: return emptyList()
        return List(arr.length()) { OfflineSession.fromJson(arr.getJSONObject(it)) }.also { cachedOfflineSessions = it }
    }

    private fun parseOfflineDetail(res: JSONObject): OfflineSessionDetail {
        val sess = OfflineSession.fromJson(res.getJSONObject("session"))
        val tArr = res.optJSONArray("turns")
        val turns = if (tArr != null) List(tArr.length()) { OfflineTurn.fromJson(tArr.getJSONObject(it)) } else emptyList()
        val wc = WorldClock.fromJson(res.optJSONObject("world_clock"))
        val gen = res.optBoolean("generating", sess.generating)
        val err = res.optString("last_error", sess.lastError)
        val streamText = res.optString("streaming_text", "")
        val streamStatus = res.optString("streaming_status", "")
        val continueCount = res.optInt("continue_count", 0)
        return OfflineSessionDetail(
            session = sess,
            turns = turns,
            worldClock = wc,
            generating = gen,
            lastError = err,
            streamingText = streamText,
            streamingStatus = streamStatus,
            continueCount = continueCount,
        )
    }

    suspend fun getOfflineSessionDetail(sessionId: String): OfflineSessionDetail {
        val res = requestJson("GET", "/api/offline/sessions/$sessionId")
        return parseOfflineDetail(res).also { cachedOfflineDetails[sessionId] = it }
    }

    /** Only the newest watcher of a scene may report on it; stopping a generation retires the current one. */
    private val offlineWatchTokens = java.util.concurrent.ConcurrentHashMap<String, Long>()
    private val offlineWatchSequence = java.util.concurrent.atomic.AtomicLong()
    private val stoppingOfflineSessions: MutableSet<String> = java.util.concurrent.ConcurrentHashMap.newKeySet()

    /** Aborts the story being written for this scene. Prose already shown is kept. */
    fun stopOfflineGenerationInBackground(
        sessionId: String,
        onRestoreInput: (String) -> Unit = {},
        onRemoved: () -> Unit = {},
    ) {
        if (!stoppingOfflineSessions.add(sessionId)) return
        offlineWatchTokens.remove(sessionId)
        appScope.launch {
            val outcome = runCatching { requestJson("POST", "/api/offline/sessions/$sessionId/stop", JSONObject()) }
                .onFailure { err ->
                    pushEvents.tryEmit(AppPushEvent("终止失败", err.message?.take(60) ?: "请重试"))
                }.getOrNull()
            if (outcome?.optBoolean("removed_session") == true) {
                cachedOfflineDetails.remove(sessionId)
                withContext(Dispatchers.Main) { onRemoved() }
            }
            val restored = outcome?.optString("restored_input", "").orEmpty()
            if (restored.isNotBlank()) withContext(Dispatchers.Main) { onRestoreInput(restored) }
            val latest = runCatching { getOfflineSessionDetail(sessionId) }.getOrNull()
            pendingOfflineSessions.value = pendingOfflineSessions.value - sessionId
            if (latest?.generating == true) {
                if (outcome?.optBoolean("stopped") == false) {
                    pushEvents.tryEmit(
                        AppPushEvent("暂时无法终止", "正在收尾或写入数据，请稍候", targetApp = "OFFLINE", alwaysShow = true),
                    )
                }
                watchOfflineGeneration(sessionId, restart = true)
            }
            runCatching { getOfflineSessions() }
            stoppingOfflineSessions.remove(sessionId)
            bumpVersion()
        }
    }

    fun watchOfflineGeneration(sessionId: String, isOpening: Boolean = false, restart: Boolean = false) {
        if (!restart && pendingOfflineSessions.value.contains(sessionId)) return
        pendingOfflineSessions.value = pendingOfflineSessions.value + sessionId
        val token = offlineWatchSequence.incrementAndGet()
        offlineWatchTokens[sessionId] = token
        appScope.launch {
            val deadline = System.currentTimeMillis() + 480_000L
            var consecutiveErrors = 0
            while (System.currentTimeMillis() < deadline) {
                if (!platform.isAppInForeground) {
                    awaitForegroundIfSuspended()
                    continue
                }
                kotlinx.coroutines.delay(450L)
                if (!platform.isAppInForeground) {
                    awaitForegroundIfSuspended()
                    continue
                }
                val latest = runCatching { getOfflineSessionDetail(sessionId) }.getOrElse { err ->
                    if (isTransientTransportError(err) && isNearBackgroundTransition()) {
                        awaitForegroundIfSuspended()
                        kotlinx.coroutines.delay(900L)
                        return@getOrElse null
                    }
                    consecutiveErrors++
                    if (consecutiveErrors >= 25) return@getOrElse null
                    null
                }
                if (offlineWatchTokens[sessionId] != token) return@launch
                if (latest == null) {
                    if (consecutiveErrors >= 25) break
                    continue
                }
                consecutiveErrors = 0
                cachedOfflineDetails[sessionId] = latest
                bumpVersion()
                if (!latest.generating) {
                    runCatching { getOfflineSessions() }
                    bumpVersion()
                    if (latest.lastError.isNotBlank()) {
                        pushEvents.tryEmit(
                            AppPushEvent(
                                title = "线下世界 · 推演中断",
                                body = latest.lastError.take(60),
                                targetApp = "OFFLINE",
                                charId = sessionId,
                            ),
                        )
                    } else {
                        val isAutoSettled = latest.session.status == "settled"
                        val isMultiDay = latest.session.title.startsWith("🗓️")
                        if (isAutoSettled) {
                            runCatching { getCharacters() }
                            runCatching { getLineChats() }
                            runCatching { getHome() }
                            runCatching { getWorldClock() }
                            if (isMultiDay) {
                                runCatching { getXFeed("for_you", "") }
                                runCatching { getOfFeed("") }
                                runCatching { getPhubVideos("全部") }
                            }
                            bumpVersion()
                        }
                        val preview = if (isAutoSettled) {
                            latest.session.sceneSummary.ifBlank { latest.turns.lastOrNull { it.role == "narrator" }?.content?.take(52) ?: "记忆与履历已自动结算" }
                        } else {
                            latest.turns.lastOrNull { it.role == "narrator" }?.content?.take(48)
                                ?: if (isOpening) "东京现场开场第一幕已就绪" else "剧情已推进"
                        }
                        pushEvents.tryEmit(
                            AppPushEvent(
                                title = when {
                                    isMultiDay && isAutoSettled -> "多日日程已推进 · 已自动结算"
                                    isAutoSettled -> "快速出行已完成 · 已自动结算"
                                    isOpening -> "线下世界 · ${latest.session.location}"
                                    else -> "线下世界 · 新一幕已就绪"
                                },
                                body = preview,
                                targetApp = "OFFLINE",
                                charId = sessionId,
                            ),
                        )
                    }
                    break
                }
            }
            if (offlineWatchTokens[sessionId] != token) return@launch
            pendingOfflineSessions.value = pendingOfflineSessions.value - sessionId
            bumpVersion()
        }
    }

    suspend fun createOfflineSession(
        characterIds: List<String>,
        location: String,
        title: String = "",
        openingPrompt: String = "",
        startIso: String = "",
        timePreset: String = "now",
        weather: String = "",
        asyncMode: Boolean = true,
        quickMode: Boolean = false,
        multiDayMode: Boolean = false,
        advanceDays: Int = 3,
        charDirectives: Map<String, String> = emptyMap(),
        allowSocialPosts: Boolean = true,
        allowProactiveLine: Boolean = true,
    ): OfflineSessionDetail {
        val body = JSONObject().apply {
            put("character_ids", org.json.JSONArray(characterIds))
            put("location", location.trim())
            if (title.isNotBlank()) put("title", title.trim())
            if (openingPrompt.isNotBlank()) put("opening_prompt", openingPrompt.trim())
            if (startIso.isNotBlank()) put("start_iso", startIso.trim())
            if (timePreset.isNotBlank() && timePreset != "now") put("time_preset", timePreset)
            if (weather.isNotBlank() && weather != "保持当前") put("weather", weather)
            put("async", asyncMode)
            if (quickMode) put("quick_mode", true)
            if (multiDayMode) {
                put("multi_day_mode", true)
                put("advance_days", advanceDays.coerceIn(1, 30))
                put("allow_social_posts", allowSocialPosts)
                put("allow_proactive_line", allowProactiveLine)
                if (charDirectives.isNotEmpty()) {
                    val dirObj = JSONObject()
                    charDirectives.forEach { (k, v) -> if (v.isNotBlank()) dirObj.put(k, v.trim()) }
                    if (dirObj.length() > 0) put("char_directives", dirObj)
                }
            }
        }
        val res = requestJson("POST", "/api/offline/sessions", body)
        val detail = parseOfflineDetail(res)
        cachedOfflineDetails[detail.session.id] = detail
        runCatching { getOfflineSessions() }
        bumpVersion()
        if (detail.generating) {
            watchOfflineGeneration(detail.session.id, isOpening = true)
        }
        return detail
    }

    suspend fun sendOfflineAct(sessionId: String, content: String, asyncMode: Boolean = true): OfflineSessionDetail {
        val res = requestJson(
            "POST",
            "/api/offline/sessions/$sessionId/act",
            JSONObject().put("content", content).put("async", asyncMode),
        )
        return parseOfflineDetail(res).also { cachedOfflineDetails[sessionId] = it }
    }

    fun sendOfflineActInBackground(
        sessionId: String,
        content: String,
        onErrorRestore: () -> Unit = {},
    ) {
        if (pendingOfflineSessions.value.contains(sessionId)) return
        val tempId = "pending_off_${System.currentTimeMillis()}"
        val prev = cachedOfflineDetails[sessionId]
        if (prev != null) {
            val optimistic = OfflineTurn(
                id = tempId,
                sessionId = sessionId,
                turnIndex = (prev.turns.lastOrNull()?.turnIndex ?: -1) + 1,
                role = "user",
                content = content,
                sceneTimeLabel = prev.worldClock.timeStr,
                createdAt = System.currentTimeMillis(),
            )
            cachedOfflineDetails[sessionId] = prev.copy(turns = prev.turns + optimistic, generating = true)
        }
        pendingOfflineSessions.value = pendingOfflineSessions.value + sessionId
        bumpVersion()

        appScope.launch {
            val launched = runCatching {
                val started = sendOfflineAct(sessionId, content, asyncMode = true)
                cachedOfflineDetails[sessionId] = started
                bumpVersion()
                started
            }.onFailure { err ->
                prev?.let { cachedOfflineDetails[sessionId] = it }
                pendingOfflineSessions.value = pendingOfflineSessions.value - sessionId
                bumpVersion()
                withContext(Dispatchers.Main) { onErrorRestore() }
                pushEvents.tryEmit(AppPushEvent("线下世界", "发送失败：${err.message?.take(50) ?: "请重试"}"))
            }.getOrNull() ?: return@launch

            if (launched.generating) {
                watchOfflineGeneration(sessionId, isOpening = false, restart = true)
            } else {
                pendingOfflineSessions.value = pendingOfflineSessions.value - sessionId
                runCatching { getOfflineSessions() }
                bumpVersion()
            }
        }
    }

    suspend fun settleOfflineSession(
        sessionId: String,
        timeMode: String = "auto",
        onClockReady: (String) -> Unit = {},
    ): Triple<String, Int, String> {
        val body = JSONObject().put("async", true).put("time_mode", timeMode)
        val res = requestJson("POST", "/api/offline/sessions/$sessionId/settle", body)
        var clockAnnounced = false
        val finalRes = if (res.optString("job_id", "").isNotBlank()) {
            pollAsyncJob(
                res.getString("job_id"),
                pollIntervalMs = 1200L,
                onPartial = { partial ->
                    val label = partial.optJSONObject("world_clock")?.optString("short_label", "").orEmpty()
                    if (!clockAnnounced && label.isNotBlank()) {
                        clockAnnounced = true
                        onClockReady(label)
                    }
                },
            )
        } else {
            res
        }
        runCatching { getOfflineSessionDetail(sessionId) }
        runCatching { getOfflineSessions() }
        runCatching { getCharacters() }
        runCatching { getWorldClock() }
        runCatching { getHome() }
        bumpVersion()
        val summary = finalRes.optString("summary", "本场线下经历已同步至角色记忆")
        val settled = finalRes.optJSONArray("settled")?.length() ?: 0
        val clockLabel = finalRes.optJSONObject("world_clock")?.optString("short_label", "") ?: ""
        return Triple(summary, settled, clockLabel)
    }

    /** The new world time is live while memories are still being written: refresh the clock and invite the user to chat. */
    private fun announceSettlementClock(sessionId: String, clockLabel: String, onClockChanged: () -> Unit) {
        appScope.launch {
            runCatching { getWorldClock() }
            runCatching { getOfflineSessionDetail(sessionId) }
            bumpVersion()
            withContext(Dispatchers.Main) { onClockChanged() }
            val only = cachedOfflineDetails[sessionId]?.session?.characters?.singleOrNull()?.id
            val chatId = only?.takeIf { id -> cachedCharacters.find { it.id == id }?.lineUnlocked == true }
            pushEvents.tryEmit(
                AppPushEvent(
                    title = "时间已更新 · $clockLabel",
                    body = "现在可以去聊天了，回忆还在后台整理",
                    targetApp = "LINE",
                    charId = chatId,
                    alwaysShow = true,
                ),
            )
        }
    }

    fun settleOfflineSessionInBackground(
        sessionId: String,
        timeMode: String = "auto",
        onCompleted: () -> Unit = {},
    ) {
        if (sessionId in settlingOfflineSessions.getAndUpdate { it + sessionId }) return
        bumpVersion()
        appScope.launch {
            try {
                val (summary, count, clockLabel) = settleOfflineSession(sessionId, timeMode = timeMode) { label ->
                    announceSettlementClock(sessionId, label, onCompleted)
                }
                withContext(Dispatchers.Main) { onCompleted() }
                pushEvents.tryEmit(
                    AppPushEvent(
                        title = if (clockLabel.isNotBlank()) {
                            "线下结算完成 · $clockLabel"
                        } else {
                            "线下结算完成（${count}位角色已同步）"
                        },
                        body = summary.take(65),
                        targetApp = "OFFLINE",
                        charId = sessionId,
                    ),
                )
            } catch (err: kotlinx.coroutines.CancellationException) {
                throw err
            } catch (err: Exception) {
                // A failed job may already have applied the clock. Reload its retry-only state.
                runCatching { getOfflineSessionDetail(sessionId) }
                runCatching { getOfflineSessions() }
                pushEvents.tryEmit(
                    AppPushEvent(
                        title = "线下结算失败",
                        body = err.message?.take(60) ?: "请稍后重试",
                        targetApp = "OFFLINE",
                        charId = sessionId,
                    ),
                )
            } finally {
                settlingOfflineSessions.update { it - sessionId }
                bumpVersion()
            }
        }
    }

    suspend fun updateOfflineTurn(turnId: String, sessionId: String, content: String, sceneTimeLabel: String? = null): OfflineSessionDetail {
        val body = JSONObject().put("content", content.trim())
        if (sceneTimeLabel != null) body.put("scene_time_label", sceneTimeLabel.trim())
        val res = requestJson("PUT", "/api/offline/turns/$turnId", body)
        val detail = parseOfflineDetail(res)
        cachedOfflineDetails[sessionId] = detail
        bumpVersion()
        return detail
    }

    suspend fun deleteOfflineTurn(turnId: String, sessionId: String, cascade: Boolean = false): OfflineSessionDetail {
        val q = if (cascade) "?cascade=1" else ""
        val res = requestJson("DELETE", "/api/offline/turns/$turnId$q")
        val detail = parseOfflineDetail(res)
        cachedOfflineDetails[sessionId] = detail
        cachedWorldClock = detail.worldClock
        runCatching { getOfflineSessions() }
        bumpVersion()
        return detail
    }

    fun regenerateOfflineTurnInBackground(
        turnId: String,
        sessionId: String,
        content: String? = null,
    ) {
        pendingOfflineSessions.value = pendingOfflineSessions.value + sessionId
        bumpVersion()
        appScope.launch {
            val launched = runCatching {
                val body = JSONObject().put("async", true)
                if (content != null) body.put("content", content.trim())
                val res = requestJson("POST", "/api/offline/turns/$turnId/regenerate", body)
                parseOfflineDetail(res).also {
                    cachedOfflineDetails[sessionId] = it
                    cachedWorldClock = it.worldClock
                    bumpVersion()
                }
            }.getOrElse { err ->
                pendingOfflineSessions.value = pendingOfflineSessions.value - sessionId
                bumpVersion()
                pushEvents.tryEmit(
                    AppPushEvent(
                        title = "线下重生成失败",
                        body = err.message?.take(60) ?: "请稍后重试",
                        targetApp = "OFFLINE",
                        charId = sessionId,
                    ),
                )
                return@launch
            }
            if (launched.generating) {
                watchOfflineGeneration(sessionId, isOpening = false, restart = true)
            } else {
                pendingOfflineSessions.value = pendingOfflineSessions.value - sessionId
                runCatching { getOfflineSessions() }
                bumpVersion()
            }
        }
    }

    suspend fun renderOfflineTurnIllustration(turnId: String, sessionId: String): OfflineTurn {
        val res = postAsyncJob("/api/offline/turns/$turnId/render", JSONObject(), kindHint = "offline_render")
        val updated = OfflineTurn.fromJson(res.getJSONObject("turn"))
        runCatching { getOfflineSessionDetail(sessionId) }
        return updated
    }

    suspend fun deleteOfflineSession(sessionId: String) {
        requestJson("DELETE", "/api/offline/sessions/$sessionId")
        cachedOfflineDetails.remove(sessionId)
        offlineScrollMap.remove(sessionId)
        if (lastOfflineSessionId == sessionId) lastOfflineSessionId = null
        flushOfflineScrollPrefs()
        runCatching { getOfflineSessions() }
        bumpVersion()
    }

    // ═══ GALLERY, QUEUE & SETTINGS ═══
    suspend fun getMedia(charId: String = ""): List<MediaItem> {
        val q = if (charId.isNotBlank()) "?character_id=$charId" else ""
        val arr = requestJson("GET", "/api/media$q").optJSONArray("items") ?: return emptyList()
        return List(arr.length()) { MediaItem.fromJson(arr.getJSONObject(it)) }.also { if (charId.isBlank()) cachedMedia = it }
    }

    suspend fun getRenderQueue(): Pair<Int, List<RenderJob>> {
        val res = requestJson("GET", "/api/render/queue")
        val arr = res.optJSONArray("jobs")
        val jobs = if (arr != null) List(arr.length()) { RenderJob.fromJson(arr.getJSONObject(it)) } else emptyList()
        return res.optInt("active_count", 0) to jobs
    }

    suspend fun getSettings(): AppSettings =
        AppSettings.fromJson(requestJson("GET", "/api/settings").getJSONObject("settings"))

    suspend fun saveSettings(s: AppSettings, previous: AppSettings): AppSettings {
        val changes = s.changesSince(previous, accountMode)
        if (changes.length() == 0) return previous
        return AppSettings.fromJson(requestJson("PUT", "/api/settings", changes).getJSONObject("settings"))
    }

    suspend fun getModels(): List<String> =
        requestJson("GET", "/api/models").optJSONArray("models").toStringList()

    suspend fun testModelConnection(model: String = ""): ModelConnectionInfo {
        val body = JSONObject().put("model", model.trim())
        val o = requestJson("POST", "/api/model/test", body)
        return ModelConnectionInfo(
            ok = o.optBoolean("ok", false),
            latencyMs = o.optInt("latency_ms", 0),
            modelCount = o.optInt("model_count", 0),
            targetModel = o.optString("target_model", ""),
            modelFound = o.optBoolean("model_found", false),
        )
    }

    suspend fun getNaiAccount(): NaiAccountInfo {
        val o = requestJson("GET", "/api/nai/account")
        return NaiAccountInfo(
            tierName = o.opt("tier_name") as? String ?: "",
            active = o.optBoolean("active", false),
            anlasTotal = o.getInt("anlas_total"),
            energyPercent = o.optInt("energy_percent", -1),
            energyPurchasedPercent = o.optInt("energy_purchased_percent", 0),
            energyIsNegative = o.optBoolean("energy_is_negative", false),
            energyNextSec = o.optInt("energy_next_sec", 0),
        )
    }

    suspend fun checkHealth(): Boolean = runCatching {
        requestJson("GET", "/api/home").optBoolean("ok", false)
    }.getOrDefault(false)

    // ═══ SAVES, WORLDLINE TREE & RESET ═══
    suspend fun getSavesOverview(): SavesOverview {
        val res = requestJson("GET", "/api/saves")
        val arr = res.optJSONArray("saves")
        val saves = if (arr != null) List(arr.length()) { SaveSlot.fromJson(arr.getJSONObject(it)) } else emptyList()
        val wlObj = res.optJSONObject("current_worldline")
        return SavesOverview(
            saves = saves,
            currentWorldline = wlObj?.let { WorldlineState.fromJson(it) },
        )
    }

    suspend fun createSave(name: String, note: String = ""): SaveSlot {
        val body = JSONObject().put("name", name).put("note", note)
        val res = requestJson("POST", "/api/saves", body)
        return SaveSlot.fromJson(res.getJSONObject("save"))
    }

    suspend fun updateSaveMeta(
        saveId: String,
        name: String? = null,
        note: String? = null,
        worldlineLabel: String? = null,
    ): SaveSlot {
        val body = JSONObject()
        if (name != null) body.put("name", name)
        if (note != null) body.put("note", note)
        if (worldlineLabel != null) body.put("worldline_label", worldlineLabel)
        val res = requestJson("PUT", "/api/saves/$saveId", body)
        return SaveSlot.fromJson(res.getJSONObject("save"))
    }

    suspend fun loadSave(saveId: String, autoBackup: Boolean = false) {
        requestJson("POST", "/api/saves/$saveId/load", JSONObject().put("auto_backup", autoBackup))
    }

    suspend fun deleteSave(saveId: String) {
        requestJson("DELETE", "/api/saves/$saveId")
    }

    suspend fun factoryReset(
        mode: String = "clear_memory",
        keepSettings: Boolean = true,
        autoBackup: Boolean = true,
    ): JSONObject =
        requestJson(
            "POST",
            "/api/system/factory-reset",
            JSONObject()
                .put("mode", mode)
                .put("keep_settings", keepSettings)
                .put("auto_backup", autoBackup),
        )

    // ═══ GLOBAL BACKGROUND NON-BLOCKING ACTIONS (never cancelled when leaving a screen!) ═══
    private fun refreshBufferedCountsLocked() {
        val m = HashMap<String, Int>()
        lineBuffers.forEach { (k, v) -> if (v.isNotEmpty()) m[k] = v.size }
        bufferedLineCounts.value = m
    }

    fun notifyLineTyping(charId: String) {
        lineTypingAt[charId] = System.currentTimeMillis()
    }

    fun flushLineBufferNow(charId: String) {
        synchronized(lineBufferLock) {
            if (lineBuffers[charId].isNullOrEmpty()) return
            if (pendingLineChars.value.contains(charId)) {
                lineFlushImmediateNext[charId] = true
                return
            }
            lineBufferJobs.remove(charId)?.cancel()
        }
        launchLineBufferFlush(charId)
    }

    private fun scheduleLineBufferFlush(charId: String, delayMs: Long = 2600L) {
        synchronized(lineBufferLock) {
            if (pendingLineChars.value.contains(charId)) return
            lineBufferJobs.remove(charId)?.cancel()
            lineBufferJobs[charId] = appScope.launch {
                if (delayMs > 0L) {
                    kotlinx.coroutines.delay(delayMs)
                    while (true) {
                        val now = System.currentTimeMillis()
                        val lastType = lineTypingAt[charId] ?: 0L
                        val firstAt = lineBufferFirstAt[charId] ?: now
                        val stillTyping = (now - lastType) in 0L..1700L
                        val withinCap = (now - firstAt) < 9500L
                        if (stillTyping && withinCap) {
                            kotlinx.coroutines.delay(1100L)
                        } else {
                            break
                        }
                    }
                }
                launchLineBufferFlush(charId)
            }
        }
    }

    private fun launchLineBufferFlush(sessionKey: String) {
        val batch: List<BufferedLineItem>
        val charRef: CharacterProfile
        val myEpoch: Long
        val (ch, realCharId) = splitSessionKey(sessionKey)
        synchronized(lineBufferLock) {
            if (pendingLineChars.value.contains(sessionKey)) return
            val q = lineBuffers[sessionKey]
            if (q.isNullOrEmpty()) {
                refreshBufferedCountsLocked()
                return
            }
            batch = q.toList()
            q.clear()
            lineBufferJobs.remove(sessionKey)?.cancel()
            lineBufferFirstAt.remove(sessionKey)
            lineFlushImmediateNext.remove(sessionKey)
            charRef = lineBufferCharCache[sessionKey]
                ?: cachedLineMessages[sessionKey]?.first
                ?: cachedCharacters.find { it.id == realCharId }
                ?: return
            myEpoch = (lineInFlightEpoch[sessionKey] ?: 0L) + 1L
            lineInFlightEpoch[sessionKey] = myEpoch
            lineUnackedBatches[sessionKey] = batch.toMutableList()
            pendingLineChars.value = pendingLineChars.value + sessionKey
            refreshBufferedCountsLocked()
        }
        val batchTempIds = batch.map { it.tempId }.toSet()
        bumpVersion()

        val (appPrefix, targetAppRoute) = when (ch) {
            "x", "x_alt" -> "X" to "X"
            "onlyfans" -> "OnlyFans" to "ONLYFANS"
            "phub" -> "PornHub" to "PHUB"
            "dating" -> "Tinder" to "DATING"
            "pure" -> "Pure" to "PURE"
            "velvet" -> "Velvet" to "VELVET"
            else -> "LINE" to "LINE"
        }

        val job = appScope.launch {
            try {
                val (updatedChar, added) = sendChannelMessageBatch(
                    channel = ch,
                    charId = realCharId,
                    items = batch.map { it.content to it.imageUri },
                    clientMsgIds = batch.map { it.tempId },
                    sessionKeyForCancel = sessionKey,
                )
                val isStillLatest = synchronized(lineBufferLock) { lineInFlightEpoch[sessionKey] == myEpoch }
                if (!isStillLatest) return@launch
                synchronized(lineBufferLock) { lineUnackedBatches.remove(sessionKey) }
                val addedIds = added.map { it.id }.toSet()
                val currentList = cachedLineMessages[sessionKey]?.second ?: emptyList()
                // Preserve any NEW messages the user buffered while she was replying (keep them at the bottom!)
                val queuedTempIds = synchronized(lineBufferLock) {
                    (lineBuffers[sessionKey] ?: emptyList()).map { it.tempId }.toSet()
                }
                val queuedTail = currentList.filter { queuedTempIds.contains(it.id) }
                val didMarkRead = added.any { it.sender == "ai" || (it.sender == "user" && it.isRead) }
                val baseHistory = currentList
                    .filterNot { batchTempIds.contains(it.id) || addedIds.contains(it.id) || queuedTempIds.contains(it.id) }
                    .map { if (didMarkRead && it.sender == "user" && !it.isRead) it.copy(isRead = true) else it }
                val latestMsgs = (baseHistory + added + queuedTail).distinctBy { it.id }
                cachedLineMessages[sessionKey] = updatedChar to latestMsgs
                lineBufferCharCache[sessionKey] = updatedChar
                if (cachedCharacters.any { it.id == updatedChar.id }) {
                    cachedCharacters = cachedCharacters.map { if (it.id == updatedChar.id) updatedChar else it }
                } else {
                    cachedCharacters = listOf(updatedChar) + cachedCharacters
                }
                val newCards = added.mapNotNull { it.platformCard }
                if (newCards.isNotEmpty()) {
                    appScope.launch {
                        runCatching { getCharacters() }
                        if (newCards.any { it.platform == "line" }) {
                            runCatching { getLineChats() }
                        }
                        newCards.filter { it.newlyJoined }.forEach { nc ->
                            when (nc.platform) {
                                "x", "x_alt" -> runCatching { getXFeed("for_you", "") }
                                "onlyfans" -> runCatching { getOfFeed("") }
                                "phub" -> runCatching { getPhubVideos("全部") }
                                "dating" -> runCatching { getDatingDeck() }
                                "velvet" -> runCatching { getVelvetList("全部") }
                            }
                        }
                        bumpVersion()
                    }
                }
                runCatching { getChannelChats(ch) }
                if (ch == "x_alt") runCatching { getChannelChats("x") }
                bumpVersion()
                val firstAiText = added.firstOrNull { it.sender == "ai" && it.content.isNotBlank() }?.content
                    ?: added.firstOrNull { it.sender == "ai" && it.platformCard != null }?.platformCard?.let { "[联系方式名片] ${it.title}" }
                    ?: if (added.any { it.sender == "ai" && it.imageUrl.isNotBlank() }) "[发来一张照片]" else ""
                if (firstAiText.isNotBlank()) {
                    val displaySender = if (ch == "pure" && !updatedChar.lineUnlocked) {
                        cachedPureBeaconsByChar[updatedChar.id]?.alias ?: "匿名夜猫"
                    } else {
                        updatedChar.name
                    }
                    pushEvents.tryEmit(
                        AppPushEvent(
                            title = "$appPrefix · $displaySender",
                            body = firstAiText,
                            targetApp = targetAppRoute,
                            charId = updatedChar.id,
                        ),
                    )
                }
            } catch (err: Throwable) {
                val interruptedByNewer = err is kotlinx.coroutines.CancellationException ||
                    synchronized(lineBufferLock) { lineInFlightEpoch[sessionKey] != myEpoch }
                if (interruptedByNewer) return@launch
                val lastContent = batch.lastOrNull { it.content.isNotBlank() }?.content.orEmpty()
                val recovered = runCatching {
                    if (isTransientTransportError(err)) {
                        awaitForegroundIfSuspended()
                    }
                    val maxAttempts = if (isTransientTransportError(err)) 18 else 2
                    var synced = false
                    for (attempt in 0 until maxAttempts) {
                        kotlinx.coroutines.delay(if (attempt == 0) 1500L else 2400L)
                        awaitForegroundIfSuspended()
                        val pair = runCatching { getChannelMessages(ch, realCharId) }.getOrNull() ?: continue
                        val (srvChar, srvMsgs) = pair
                        val tail = srvMsgs.takeLast(12)
                        val userIdx = if (lastContent.isNotBlank()) {
                            tail.indexOfLast { it.sender == "user" && it.content.trim() == lastContent.trim() }
                        } else {
                            tail.indexOfLast { it.sender == "user" }
                        }
                        if (userIdx >= 0) {
                            cachedLineMessages[sessionKey] = srvChar to srvMsgs
                            bumpVersion()
                            val hasAiAfter = tail.drop(userIdx + 1).any { it.sender == "ai" }
                            if (hasAiAfter || attempt >= maxAttempts - 1) {
                                runCatching { getChannelChats(ch) }
                                if (ch == "x_alt") runCatching { getChannelChats("x") }
                                bumpVersion()
                                val aiReply = tail.drop(userIdx + 1).firstOrNull { it.sender == "ai" && it.content.isNotBlank() }?.content.orEmpty()
                                if (aiReply.isNotBlank()) {
                                    val displaySender = if (ch == "pure" && !srvChar.lineUnlocked) {
                                        cachedPureBeaconsByChar[srvChar.id]?.alias ?: "匿名夜猫"
                                    } else {
                                        srvChar.name
                                    }
                                    pushEvents.tryEmit(
                                        AppPushEvent(
                                            title = "$appPrefix · $displaySender",
                                            body = aiReply,
                                            targetApp = targetAppRoute,
                                            charId = srvChar.id,
                                        ),
                                    )
                                }
                                synced = true
                                break
                            }
                        } else if (!isTransientTransportError(err) && attempt >= 1) {
                            break
                        }
                    }
                    synced
                }.getOrDefault(false)

                if (!recovered) {
                    val rolled = (cachedLineMessages[sessionKey]?.second ?: emptyList()).filterNot { batchTempIds.contains(it.id) }
                    cachedLineMessages[sessionKey] = (cachedLineMessages[sessionKey]?.first ?: charRef) to rolled
                    bumpVersion()
                    withContext(Dispatchers.Main) { batch.lastOrNull()?.onErrorRestore?.invoke() }
                    pushEvents.tryEmit(AppPushEvent(appPrefix, "网络波动发送失败，已为你保留草稿"))
                }
            } finally {
                val isLatest = synchronized(lineBufferLock) { lineInFlightEpoch[sessionKey] == myEpoch }
                if (isLatest) {
                    val hasMoreQueued: Boolean
                    val flushNow: Boolean
                    synchronized(lineBufferLock) {
                        lineInFlightJobs.remove(sessionKey)
                        lineUnackedBatches.remove(sessionKey)
                        pendingLineChars.value = pendingLineChars.value - sessionKey
                        hasMoreQueued = !lineBuffers[sessionKey].isNullOrEmpty()
                        flushNow = lineFlushImmediateNext.remove(sessionKey) == true
                        refreshBufferedCountsLocked()
                    }
                    bumpVersion()
                    if (hasMoreQueued) {
                        scheduleLineBufferFlush(sessionKey, delayMs = if (flushNow) 0L else 400L)
                    }
                }
            }
        }
        synchronized(lineBufferLock) {
            if (lineInFlightEpoch[sessionKey] == myEpoch) {
                lineInFlightJobs[sessionKey] = job
            }
        }
    }

    fun sendChannelMessageInBackground(
        channel: String,
        char: CharacterProfile,
        content: String,
        imageUri: String?,
        immediate: Boolean = false,
        onErrorRestore: () -> Unit = {},
    ) {
        val ch = normalizeChannel(channel)
        val sessionKey = chatSessionKey(ch, char.id)
        val tempId = "pending_${System.nanoTime()}"
        val prev = cachedLineMessages[sessionKey]
        val estWorldMs = currentEstimatedWorldMs().takeIf { it > 0L }
            ?: (prev?.second?.lastOrNull { it.worldTimeMs > 0L }?.worldTimeMs ?: 0L)
        val optimisticMsg = LineMessage(
            id = tempId,
            characterId = char.id,
            channel = ch,
            sender = "user",
            content = content,
            imageUrl = imageUri.orEmpty(),
            isRead = false,
            createdAt = System.currentTimeMillis(),
            worldTimeMs = estWorldMs,
        )
        val curMsgs = (prev?.second ?: emptyList()) + optimisticMsg
        cachedLineMessages[sessionKey] = (prev?.first ?: char) to curMsgs
        val oldCallToCancel: okhttp3.Call?
        val oldJobToCancel: kotlinx.coroutines.Job?
        synchronized(lineBufferLock) {
            lineBufferCharCache[sessionKey] = prev?.first ?: char
            val q = lineBuffers.getOrPut(sessionKey) { mutableListOf() }
            if (pendingLineChars.value.contains(sessionKey)) {
                // Interrupt the in-flight reply and carry over any unacked items so nothing is lost
                lineInFlightEpoch[sessionKey] = (lineInFlightEpoch[sessionKey] ?: 0L) + 1L
                oldJobToCancel = lineInFlightJobs.remove(sessionKey)
                oldCallToCancel = lineInFlightCalls.remove(sessionKey)
                val carried = lineUnackedBatches.remove(sessionKey) ?: mutableListOf()
                if (carried.isNotEmpty()) {
                    q.addAll(0, carried)
                }
                pendingLineChars.value = pendingLineChars.value - sessionKey
            } else {
                oldJobToCancel = null
                oldCallToCancel = null
            }
            if (q.isEmpty()) lineBufferFirstAt[sessionKey] = System.currentTimeMillis()
            q.add(BufferedLineItem(tempId, content, imageUri, onErrorRestore))
            refreshBufferedCountsLocked()
        }
        oldCallToCancel?.cancel()
        oldJobToCancel?.cancel()
        bumpVersion()
        scheduleLineBufferFlush(sessionKey, delayMs = 0L)
    }

    fun sendLineMessageInBackground(
        char: CharacterProfile,
        content: String,
        imageUri: String?,
        immediate: Boolean = false,
        onErrorRestore: () -> Unit = {},
    ) = sendChannelMessageInBackground("line", char, content, imageUri, immediate, onErrorRestore)

    suspend fun discoverDatingBatch(
        count: Int = 4,
        wardHint: String = "",
        customHint: String = "",
    ): List<CharacterProfile> {
        val body = JSONObject().apply {
            put("count", count)
            if (wardHint.isNotBlank()) put("ward", wardHint)
            if (customHint.isNotBlank()) put("custom_hint", customHint)
        }
        val res = postAsyncJob("/api/dating/discover", body, kindHint = "dating_discover")
        val deckArr = res.optJSONArray("deck")
        val matchArr = res.optJSONArray("matches")
        if (deckArr != null && matchArr != null) {
            val deckList = List(deckArr.length()) { CharacterProfile.fromJson(deckArr.getJSONObject(it)) }
            val matchList = List(matchArr.length()) { CharacterProfile.fromJson(matchArr.getJSONObject(it)) }
            cachedDatingDeck = deckList to matchList
        }
        val createdArr = res.optJSONArray("characters")
        return if (createdArr != null) {
            List(createdArr.length()) { CharacterProfile.fromJson(createdArr.getJSONObject(it)) }
        } else {
            emptyList()
        }
    }

    fun discoverDatingInBackground(wardHint: String = "", customHint: String = "") {
        if (activeDatingDiscovery.value) {
            pushEvents.tryEmit(AppPushEvent("Tinder", "正在后台探索附近新面孔，可以先去逛别的 App"))
            return
        }
        activeDatingDiscovery.value = true
        pushEvents.tryEmit(AppPushEvent("Tinder", "正在后台探索附近 4 位新面孔，可随时切换其他 App"))
        appScope.launch {
            runCatching {
                val created = discoverDatingBatch(count = 4, wardHint = wardHint, customHint = customHint)
                runCatching { getDatingDeck() }
                runCatching { getCharacters() }
                bumpVersion()
                val names = created.take(3).joinToString("、") { it.name }
                pushEvents.tryEmit(
                    AppPushEvent(
                        title = "Tinder · 发现 ${created.size.coerceAtLeast(1)} 位新面孔",
                        body = if (names.isNotBlank()) "${names} 等已加入附近推荐" else "新面孔已加入附近推荐",
                        targetApp = "DATING",
                    ),
                )
            }.onFailure {
                pushEvents.tryEmit(AppPushEvent("Tinder", "附近暂时没有更多新面孔"))
            }
            activeDatingDiscovery.value = false
        }
    }

    // Background non-blocking X / OnlyFans / Velvet refreshes (survive exiting the app!)
    fun refreshXFeedInBackground(tab: String = "for_you", charId: String = "", query: String = "") {
        if (activeXRefreshing.value) return
        val cleanQuery = query.trim()
        activeXRefreshing.value = true
        appScope.launch {
            runCatching {
                refreshXFeed(charId = charId, count = if (charId.isBlank()) 3 else 2, query = cleanQuery, mode = "newer")
                getXFeed(tab = tab, charId = charId)
                if (tab != "for_you" || charId.isNotBlank()) runCatching { getXFeed("for_you", "") }
                runCatching { getCharacters() }
                bumpVersion()
            }.onFailure {
                pushEvents.tryEmit(AppPushEvent("X", "暂时没有新帖子"))
            }
            activeXRefreshing.value = false
        }
    }

    fun loadOlderXForCreatorInBackground(tab: String = "for_you", charId: String) {
        if (charId.isBlank() || activeXOlderLoading.value) return
        activeXOlderLoading.value = true
        appScope.launch {
            runCatching {
                val res = refreshXFeed(charId = charId, count = 2, mode = "older")
                val total = res.optInt("profile_total", 0)
                val hasMore = res.optBoolean("has_more_older", false)
                if (total > 0) cachedXProfileMeta[charId] = total to hasMore
                getXFeed(tab = tab, charId = charId)
                bumpVersion()
                if (res.optBoolean("reached_cap", false) && (res.optJSONArray("created")?.length() ?: 0) == 0) {
                    pushEvents.tryEmit(AppPushEvent("X", "已经翻到她最早的一条帖子啦"))
                }
            }.onFailure {
                pushEvents.tryEmit(AppPushEvent("X", "加载更早帖子失败"))
            }
            activeXOlderLoading.value = false
        }
    }

    fun refreshOfFeedInBackground(selectedCreatorId: String? = null, query: String = "") {
        if (activeOfRefreshing.value) return
        val cleanQuery = query.trim()
        activeOfRefreshing.value = true
        appScope.launch {
            runCatching {
                val targetId = selectedCreatorId ?: "all"
                refreshOfCreator(targetId, count = if (selectedCreatorId.isNullOrBlank()) 3 else 2, query = cleanQuery, mode = "newer")
                getOfFeed(selectedCreatorId ?: "")
                if (!selectedCreatorId.isNullOrBlank()) runCatching { getOfFeed("") }
                runCatching { getCharacters() }
                bumpVersion()
            }.onFailure {
                pushEvents.tryEmit(AppPushEvent("OnlyFans", "已是最新动态"))
            }
            activeOfRefreshing.value = false
        }
    }

    fun loadOlderOfForCreatorInBackground(charId: String) {
        if (charId.isBlank() || activeOfOlderLoading.value) return
        activeOfOlderLoading.value = true
        appScope.launch {
            runCatching {
                val res = refreshOfCreator(charId, count = 2, mode = "older")
                val total = res.optInt("profile_total", 0)
                val hasMore = res.optBoolean("has_more_older", false)
                if (total > 0) cachedOfProfileMeta[charId] = total to hasMore
                getOfFeed(charId)
                bumpVersion()
                if (res.optBoolean("reached_cap", false) && (res.optJSONArray("created")?.length() ?: 0) == 0) {
                    pushEvents.tryEmit(AppPushEvent("OnlyFans", "已经翻到她最早的一条动态啦"))
                }
            }.onFailure {
                pushEvents.tryEmit(AppPushEvent("OnlyFans", "加载更早动态失败"))
            }
            activeOfOlderLoading.value = false
        }
    }

    fun loadOlderPhubForCreatorInBackground(charId: String) {
        if (charId.isBlank() || activePhubOlderLoading.value) return
        activePhubOlderLoading.value = true
        appScope.launch {
            runCatching {
                val ids = refreshPhubVideo(charId = charId, count = 2, autoRender = false, mode = "older")
                getPhubVideos("全部", charId)
                bumpVersion()
                if (ids.isEmpty()) {
                    pushEvents.tryEmit(AppPushEvent("PornHub", "已经翻到她最早的一支视频啦"))
                }
            }.onFailure {
                pushEvents.tryEmit(AppPushEvent("PornHub", "加载更早视频失败"))
            }
            activePhubOlderLoading.value = false
        }
    }

    fun refreshVelvetInBackground(wardHint: String = "", query: String = "") {
        if (activeVelvetRefreshing.value) return
        val cleanQuery = query.trim()
        activeVelvetRefreshing.value = true
        appScope.launch {
            runCatching {
                val created = refreshVelvet(
                    wardHint = wardHint,
                    query = cleanQuery,
                    count = 2,
                )
                runCatching { getVelvetList("全部") }
                runCatching { getCharacters() }
                bumpVersion()
                if (created.isNotEmpty()) {
                    val names = created.joinToString("、") { "${it.name}(${it.cupSize}杯)" }
                    pushEvents.tryEmit(
                        AppPushEvent(
                            title = if (cleanQuery.isNotBlank()) "Velvet · 「$cleanQuery」已物色 ${created.size} 人" else "Velvet · ${created.size} 位新人上线",
                            body = "$names 已挂牌可约",
                            targetApp = "VELVET",
                        ),
                    )
                }
            }.onFailure { err ->
                pushEvents.tryEmit(AppPushEvent("Velvet", "刷新失败：${err.message?.take(48) ?: "请稍后重试"}"))
            }
            activeVelvetRefreshing.value = false
            bumpVersion()
        }
    }

    // Background non-blocking PornHub refresh / AI keyword search / creator channel refresh (metadata only — thumbnails render strictly on tap!)
    fun refreshPhubFeedInBackground(category: String = "全部", count: Int = 3, query: String = "", charId: String = "") {
        if (activePhubRefreshCount.value > 0) return
        val cleanQuery = query.trim()
        val cleanCharId = charId.trim()
        activePhubRefreshCount.value = count
        appScope.launch {
            runCatching {
                val createdIds = refreshPhubVideo(charId = cleanCharId, count = count, query = cleanQuery, autoRender = false)
                if (cleanCharId.isNotBlank()) runCatching { getPhubVideos("全部", cleanCharId) }
                runCatching { getPhubVideos("全部") }
                if (category != "全部") runCatching { getPhubVideos(category) }
                runCatching { getCharacters() }
                activePhubRefreshCount.value = 0
                bumpVersion()
                if (createdIds.isNotEmpty()) {
                    pushEvents.tryEmit(
                        AppPushEvent(
                            title = when {
                                cleanQuery.isNotBlank() -> "PornHub · 「$cleanQuery」已搜出"
                                cleanCharId.isNotBlank() -> "PornHub · 频道已上新"
                                else -> "PornHub · 推荐已更新"
                            },
                            body = "已新增 ${createdIds.size} 支视频，点击封面即可加载 4K 画面",
                            targetApp = "PHUB",
                        ),
                    )
                }
            }.onFailure { err ->
                activePhubRefreshCount.value = 0
                bumpVersion()
                pushEvents.tryEmit(AppPushEvent("PornHub", "刷新失败：${err.message?.take(50) ?: "请稍后重试"}"))
            }
        }
    }

    // Background non-blocking media render (survives exiting app/screen & prevents duplicate taps!)
    fun renderMediaInBackground(
        key: String,
        appLabel: String,
        targetApp: String,
        charId: String? = null,
        task: suspend () -> Unit,
    ) {
        if (activeMediaRenders.value.contains(key)) return
        activeMediaRenders.value = activeMediaRenders.value + key
        appScope.launch {
            runCatching {
                task()
                bumpVersion()
                pushEvents.tryEmit(
                    AppPushEvent(
                        title = "$appLabel · 画面已就绪",
                        body = "高清画面已加载完成",
                        targetApp = targetApp,
                        charId = charId,
                    ),
                )
            }.onFailure { err ->
                pushEvents.tryEmit(
                    AppPushEvent(
                        title = appLabel,
                        body = "加载失败：${err.message?.take(60) ?: "请稍后重试"}",
                    ),
                )
            }
            activeMediaRenders.value = activeMediaRenders.value - key
        }
    }

    suspend fun saveOriginalImage(imageUrl: String, titleHint: String = ""): String = withContext(Dispatchers.IO) {
        val url = resolveMediaUrl(imageUrl)
        if (url.isEmpty()) throw IOException("图片地址为空")

        val (bytes, mime) = if (url.startsWith("content://") || url.startsWith("file:")) {
            platform.readImage(url, "image/png")
        } else {
            val target = url.toHttpUrlOrNull() ?: throw IOException("图片地址无效")
            val download = if (isServerResource(target, mediaOnly = true)) {
                target.newBuilder().setQueryParameter("orig", "1").build()
            } else {
                target
            }
            val request = Request.Builder().url(download).get().build()
            imageHttpClient.newCall(request).execute().use { response ->
                if (!response.isSuccessful) throw IOException("下载失败 HTTP ${response.code}")
                val body = response.body ?: throw IOException("空图片数据")
                val mimeType = response.header("Content-Type").orEmpty().substringBefore(';').lowercase()
                LocalImage(body.bytes(), mimeType)
            }
        }

        val extension = when (mime) {
            "image/webp" -> "webp"
            "image/jpeg", "image/jpg" -> "jpg"
            "image/gif" -> "gif"
            "image/heic", "image/heif" -> "heic"
            else -> "png"
        }
        val hint = titleHint.replace(Regex("[^a-zA-Z0-9\u4e00-\u9fa5_-]"), "").take(16)
        val fileName = buildString {
            append("TokyoPhone_")
            if (hint.isNotBlank()) append(hint).append('_')
            append(System.currentTimeMillis()).append('.').append(extension)
        }
        platform.saveImage(fileName, mime.ifBlank { "image/png" }, bytes)
    }

    val currentVersionCode: Int
        get() = platform.appVersionCode

    val currentVersionName: String
        get() = platform.appVersionName

    val supportsInAppApkUpdate: Boolean
        get() = platform.supportsInAppApkUpdate

    fun openBrowserUrl(url: String) {
        if (url.isNotBlank()) platform.openBrowser(url)
    }

    suspend fun checkAppUpdate(): AppUpdateInfo =
        AppUpdateInfo.fromJson(requestJson("GET", "/api/app-update/latest"))

    suspend fun downloadAndInstallAppUpdate(
        info: AppUpdateInfo,
        onProgress: (Float) -> Unit = {},
    ) {
        val dir = platform.apkUpdateDir ?: throw IOException("当前设备不支持直接下载安装 APK")
        val safeVer = info.versionName.replace(Regex("[^0-9A-Za-z._-]"), "").ifBlank { info.versionCode.toString() }
        val targetFile = java.io.File(dir, "TokyoPhone-v$safeVer.apk")
        val expectedSha = info.apkSha256.trim().lowercase()

        fun sha256Of(file: java.io.File): String {
            val md = java.security.MessageDigest.getInstance("SHA-256")
            file.inputStream().buffered().use { input ->
                val buf = ByteArray(65536)
                while (true) {
                    val n = input.read(buf)
                    if (n <= 0) break
                    md.update(buf, 0, n)
                }
            }
            return md.digest().joinToString("") { "%02x".format(it) }
        }

        val alreadyReady = withContext(Dispatchers.IO) {
            targetFile.isFile && targetFile.length() > 100_000L &&
                (expectedSha.isEmpty() || runCatching { sha256Of(targetFile) == expectedSha }.getOrDefault(false))
        }

        if (!alreadyReady) {
            withContext(Dispatchers.IO) {
                val urlStr = info.downloadUrl.ifBlank { "$baseUrl/api/app-update/apk" }
                val targetUrl = urlStr.toHttpUrlOrNull() ?: throw IOException("更新下载地址无效")
                val partFile = java.io.File(dir, "TokyoPhone-v$safeVer.apk.part")
                val request = Request.Builder().url(targetUrl).get().build()
                client.newCall(request).execute().use { response ->
                    if (!response.isSuccessful) throw IOException("下载更新包失败（HTTP ${response.code}）")
                    val body = response.body ?: throw IOException("更新包响应为空")
                    val total = body.contentLength().takeIf { it > 0L } ?: info.apkSize
                    val md = java.security.MessageDigest.getInstance("SHA-256")
                    var downloaded = 0L
                    body.byteStream().use { input ->
                        partFile.outputStream().buffered().use { output ->
                            val buf = ByteArray(65536)
                            while (true) {
                                val n = input.read(buf)
                                if (n <= 0) break
                                output.write(buf, 0, n)
                                md.update(buf, 0, n)
                                downloaded += n
                                if (total > 0L) {
                                    onProgress((downloaded.toFloat() / total.toFloat()).coerceIn(0f, 0.99f))
                                }
                            }
                        }
                    }
                    val actualSha = md.digest().joinToString("") { "%02x".format(it) }
                    if (expectedSha.isNotEmpty() && actualSha != expectedSha) {
                        partFile.delete()
                        throw IOException("安装包 SHA-256 校验不一致，请重试下载")
                    }
                    if (targetFile.exists()) targetFile.delete()
                    if (!partFile.renameTo(targetFile)) {
                        partFile.copyTo(targetFile, overwrite = true)
                        partFile.delete()
                    }
                    // Clean up older cached APKs
                    dir.listFiles()?.forEach { f ->
                        if (f != targetFile && f.name.startsWith("TokyoPhone-v")) {
                            runCatching { f.delete() }
                        }
                    }
                }
            }
        }
        onProgress(1f)
        platform.installApk(targetFile)
    }
}
