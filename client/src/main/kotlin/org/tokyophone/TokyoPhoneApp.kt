package org.tokyophone

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import coil3.ImageLoader
import coil3.compose.LocalPlatformContext
import coil3.disk.DiskCache
import coil3.memory.MemoryCache
import coil3.network.okhttp.OkHttpNetworkFetcherFactory
import okio.Path.Companion.toPath
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.launch
import org.tokyophone.data.ApiClient
import org.tokyophone.data.AppPushEvent
import org.tokyophone.model.CharacterProfile
import org.tokyophone.model.HomeSummary
import org.tokyophone.model.OfflinePrefill
import org.tokyophone.ui.components.FullScreenImageLightbox
import org.tokyophone.ui.components.HomeWallpaper
import org.tokyophone.ui.components.LightboxImage
import org.tokyophone.ui.components.LightboxState
import org.tokyophone.ui.components.LocalTokyoImageLoader
import org.tokyophone.ui.components.TopPushBanner
import org.tokyophone.ui.screens.*
import org.tokyophone.ui.theme.AppColors
import org.tokyophone.platform.BackHandler
import org.tokyophone.platform.DesktopListShortcuts
import org.tokyophone.platform.SystemBarAppearance

private const val WallpaperKey = "home:wallpaper"

private data class NavBackEntry(
    val route: PhoneAppRoute,
    val lineCharId: String? = null,
    val xCharId: String? = null,
    val xPostId: String? = null,
    val ofCharId: String? = null,
    val ofPostId: String? = null,
    val phubCharId: String? = null,
    val phubVideoId: String? = null,
    val pureBeaconId: String? = null,
    val pureCharId: String? = null,
    val offlineSessionId: String? = null,
    val studioChar: CharacterProfile? = null,
)

private fun isRoutineCoroutineCancellation(message: String?): Boolean {
    val m = message?.trim().orEmpty()
    if (m.isEmpty()) return false
    return m.contains("coroutine scope left", ignoreCase = true) ||
        m.contains("StandaloneCoroutine was cancelled", ignoreCase = true) ||
        m.contains("Job was cancelled", ignoreCase = true) ||
        m.contains("LeftCompositionCancellationException", ignoreCase = true)
}

@Composable
fun TokyoPhoneApp(api: ApiClient, onAccountSettings: (() -> Unit)? = null) {
    val context = LocalPlatformContext.current
    val loader = remember(api, context) {
        ImageLoader.Builder(context)
            .components { add(OkHttpNetworkFetcherFactory(callFactory = { api.imageHttpClient })) }
            .memoryCache {
                MemoryCache.Builder()
                    .maxSizePercent(context, 0.25)
                    .build()
            }
            .diskCache(
                api.mediaCacheDir?.let { dir ->
                    DiskCache.Builder()
                        .directory(java.io.File(dir, "coil").apply { mkdirs() }.absolutePath.toPath())
                        .maxSizeBytes(256L * 1024 * 1024)
                        .build()
                }
            )
            .build()
    }
    DisposableEffect(loader) { onDispose { loader.shutdown() } }
    CompositionLocalProvider(LocalTokyoImageLoader provides loader) {
        TokyoPhoneContent(api, onAccountSettings)
    }
}

@Composable
private fun TokyoPhoneContent(api: ApiClient, onAccountSettings: (() -> Unit)?) {
    val scope = rememberCoroutineScope()

    var currentRoute by remember { mutableStateOf(PhoneAppRoute.HOME) }
    var lineTargetCharId by remember { mutableStateOf<String?>(null) }
    var activeLineCharId by remember { mutableStateOf<String?>(null) }
    var xTargetCharId by remember { mutableStateOf<String?>(null) }
    var xTargetPostId by remember { mutableStateOf<String?>(null) }
    var ofTargetCharId by remember { mutableStateOf<String?>(null) }
    var ofTargetPostId by remember { mutableStateOf<String?>(null) }
    var phubTargetCharId by remember { mutableStateOf<String?>(null) }
    var phubTargetVideoId by remember { mutableStateOf<String?>(null) }
    var pureTargetBeaconId by remember { mutableStateOf<String?>(null) }
    var pureTargetCharId by remember { mutableStateOf<String?>(null) }
    var offlineTargetSessionId by remember { mutableStateOf<String?>(null) }
    var activeOfflineSessionId by remember { mutableStateOf<String?>(null) }
    var offlinePrefill by remember { mutableStateOf<OfflinePrefill?>(null) }
    var studioEditChar by remember { mutableStateOf<CharacterProfile?>(null) }
    var activeStudioEditChar by remember { mutableStateOf<CharacterProfile?>(null) }
    var studioStartRoll by remember { mutableStateOf(false) }
    val navBackStack = remember { mutableStateListOf<NavBackEntry>() }

    var homeSummary by remember { mutableStateOf(HomeSummary()) }
    var isConnected by remember { mutableStateOf(false) }

    var lightbox by remember { mutableStateOf<LightboxState?>(null) }
    val manualToasts = remember { MutableSharedFlow<AppPushEvent>(extraBufferCapacity = 16) }

    // Dynamically match system status bar icons (dark icons on white apps LINE/OnlyFans, light icons on dark apps)
    val useLightSystemBars = currentRoute == PhoneAppRoute.LINE || currentRoute == PhoneAppRoute.ONLYFANS
    SystemBarAppearance(useLightSystemBars && lightbox == null)

    fun showBanner(title: String, body: String, targetApp: String = "", charId: String? = null) {
        if (isRoutineCoroutineCancellation(body)) return
        if (!api.isAppInForeground && (
                body.contains("connection abort", ignoreCase = true) ||
                    body.contains("Unable to resolve host", ignoreCase = true) ||
                    body.contains("Failed to connect", ignoreCase = true) ||
                    body.contains("Socket closed", ignoreCase = true)
                )
        ) {
            return
        }
        manualToasts.tryEmit(AppPushEvent(title = title, body = body, targetApp = targetApp, charId = charId))
    }

    fun refreshHome() {
        scope.launch {
            runCatching {
                homeSummary = api.getHome()
                isConnected = true
            }.onFailure {
                isConnected = false
            }
        }
    }

    LaunchedEffect(Unit) {
        // Silent background pre-warm of all apps so opening any app takes 0ms!
        launch { runCatching { api.preloadAll() } }
        var prevExpandingIds = emptySet<String>()
        var prevLineUnread = -1
        while (true) {
            if (!api.isAppInForeground) {
                api.awaitForegroundIfSuspended()
                continue
            }
            runCatching {
                val summary = api.getHome()
                val newLineUnread = summary.lineUnread
                if (prevLineUnread >= 0 && newLineUnread > prevLineUnread) {
                    launch {
                        runCatching {
                            val freshChats = api.getLineChats()
                            api.bumpVersion()
                            val newestUnread = freshChats
                                .filter { it.unreadCount > 0 && it.lastMessage?.sender == "ai" }
                                .maxByOrNull { it.lastMessage?.createdAt ?: 0L }
                            if (newestUnread != null) {
                                val lm = newestUnread.lastMessage
                                val preview = when {
                                    lm?.content?.isNotBlank() == true -> lm.content
                                    lm?.imageCaption?.isNotBlank() == true -> "[照片] ${lm.imageCaption}"
                                    else -> "发来了一条新消息"
                                }
                                api.pushEvents.tryEmit(
                                    AppPushEvent(
                                        title = "LINE · ${newestUnread.character.name}",
                                        body = preview.take(64),
                                        targetApp = "LINE",
                                        charId = newestUnread.character.id,
                                    ),
                                )
                            }
                        }
                    }
                }
                prevLineUnread = newLineUnread
                homeSummary = summary
                isConnected = true
                val curIds = summary.expandingCharacters.map { it.id }.toSet()
                val finishedIds = prevExpandingIds - curIds
                prevExpandingIds = curIds
                if (finishedIds.isNotEmpty()) {
                    launch {
                        runCatching { api.getCharacters() }
                        runCatching { api.getLineChats() }
                        if (api.cachedXFeed.isNotEmpty()) runCatching { api.getXFeed("for_you", "") }
                        if (api.cachedOfFeed.isNotEmpty()) runCatching { api.getOfFeed("") }
                        if (api.cachedPhubVideos.isNotEmpty()) runCatching { api.getPhubVideos("全部") }
                        api.bumpVersion()
                    }
                }
            }.onFailure {
                isConnected = false
            }
            delay(if (homeSummary.expandingCharacters.isNotEmpty()) 3000 else 8000)
        }
    }

    fun goHome() {
        currentRoute = PhoneAppRoute.HOME
        lineTargetCharId = null
        activeLineCharId = null
        xTargetCharId = null
        xTargetPostId = null
        ofTargetCharId = null
        ofTargetPostId = null
        phubTargetCharId = null
        phubTargetVideoId = null
        pureTargetBeaconId = null
        pureTargetCharId = null
        offlineTargetSessionId = null
        activeOfflineSessionId = null
        studioEditChar = null
        activeStudioEditChar = null
        studioStartRoll = false
        navBackStack.clear()
        refreshHome()
    }

    fun pushNavBack() {
        if (currentRoute == PhoneAppRoute.HOME) return
        val entry = NavBackEntry(
            route = currentRoute,
            lineCharId = activeLineCharId ?: lineTargetCharId,
            xCharId = xTargetCharId,
            xPostId = xTargetPostId,
            ofCharId = ofTargetCharId,
            ofPostId = ofTargetPostId,
            phubCharId = phubTargetCharId,
            phubVideoId = phubTargetVideoId,
            pureBeaconId = pureTargetBeaconId,
            pureCharId = pureTargetCharId,
            offlineSessionId = activeOfflineSessionId ?: offlineTargetSessionId,
            studioChar = activeStudioEditChar ?: studioEditChar,
        )
        if (navBackStack.lastOrNull() != entry) {
            if (navBackStack.size >= 12) navBackStack.removeAt(0)
            navBackStack.add(entry)
        }
    }

    fun navigateBack() {
        if (navBackStack.isEmpty()) {
            goHome()
            return
        }
        val prev = navBackStack.removeAt(navBackStack.lastIndex)
        lineTargetCharId = prev.lineCharId
        xTargetCharId = prev.xCharId
        xTargetPostId = prev.xPostId
        ofTargetCharId = prev.ofCharId
        ofTargetPostId = prev.ofPostId
        phubTargetCharId = prev.phubCharId
        phubTargetVideoId = prev.phubVideoId
        pureTargetBeaconId = prev.pureBeaconId
        pureTargetCharId = prev.pureCharId
        offlineTargetSessionId = prev.offlineSessionId
        studioEditChar = prev.studioChar
        studioStartRoll = false
        currentRoute = prev.route
    }

    fun openLineWith(charId: String) {
        if (currentRoute != PhoneAppRoute.LINE) {
            pushNavBack()
        }
        lineTargetCharId = charId
        currentRoute = PhoneAppRoute.LINE
    }

    fun openStudioProfile(charId: String) {
        scope.launch {
            val found = api.cachedCharacters.find { it.id == charId }
                ?: runCatching { api.getCharacters().find { it.id == charId } }.getOrNull()
            if (found != null) {
                if (currentRoute != PhoneAppRoute.STUDIO) {
                    pushNavBack()
                }
                studioEditChar = found
                studioStartRoll = false
                currentRoute = PhoneAppRoute.STUDIO
            } else {
                showBanner("角色工坊", "未找到该角色档案")
            }
        }
    }

    fun openPlatformFromLine(platform: String, charId: String, itemId: String = "") {
        when (platform.lowercase()) {
            "line" -> {
                if (charId.isNotBlank()) openLineWith(charId) else {
                    if (currentRoute != PhoneAppRoute.LINE) pushNavBack()
                    currentRoute = PhoneAppRoute.LINE
                }
            }
            "x", "x_alt" -> {
                pushNavBack()
                xTargetPostId = itemId.ifBlank { null }
                xTargetCharId = if (itemId.isNotBlank()) null else charId
                currentRoute = PhoneAppRoute.X
            }
            "onlyfans", "of" -> {
                pushNavBack()
                ofTargetPostId = itemId.ifBlank { null }
                ofTargetCharId = charId.ifBlank { null }
                currentRoute = PhoneAppRoute.ONLYFANS
            }
            "phub", "pornhub" -> {
                pushNavBack()
                phubTargetVideoId = itemId.ifBlank { null }
                phubTargetCharId = if (itemId.isNotBlank()) null else charId
                currentRoute = PhoneAppRoute.PRONHUB
            }
            "velvet" -> {
                pushNavBack()
                currentRoute = PhoneAppRoute.VELVET
            }
            "dating", "tinder" -> {
                pushNavBack()
                currentRoute = PhoneAppRoute.DATING
            }
            "pure" -> {
                pushNavBack()
                pureTargetBeaconId = itemId.ifBlank { null }
                pureTargetCharId = if (itemId.isNotBlank()) null else charId.ifBlank { null }
                currentRoute = PhoneAppRoute.PURE
            }
            else -> openStudioProfile(charId)
        }
    }

    // Outer fallback handler: runs only when no inner app screen or lightbox handles Back
    DesktopListShortcuts(currentRoute == PhoneAppRoute.HOME && lightbox == null, ::refreshHome)
    BackHandler(enabled = currentRoute != PhoneAppRoute.HOME) {
        navigateBack()
    }

    val hasCrossAppBack = navBackStack.isNotEmpty()
    var wallpaperUrl by remember(api) { mutableStateOf(api.resolveMediaUrl(api.getUiState(WallpaperKey))) }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(if (useLightSystemBars) Color.White else AppColors.OsBg),
    ) {
        // Keep the wallpaper mounted behind route transitions.
        HomeWallpaper(wallpaperUrl)

        AnimatedContent(
            targetState = currentRoute,
            modifier = Modifier.testTag("screen-${currentRoute.name}"),
            transitionSpec = { fadeIn() togetherWith fadeOut() },
            label = "phone_route_switch",
        ) { route ->
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .then(
                        if (route == PhoneAppRoute.HOME) Modifier
                        else Modifier.background(
                            if (route == PhoneAppRoute.LINE || route == PhoneAppRoute.ONLYFANS) Color.White else AppColors.OsBg,
                        )
                    ),
            ) {
            when (route) {
                PhoneAppRoute.HOME -> HomeScreen(
                    api = api,
                    summary = homeSummary,
                    isConnected = isConnected,
                    onOpenApp = { next ->
                        navBackStack.clear()
                        if (next == PhoneAppRoute.STUDIO) {
                            studioEditChar = null
                            activeStudioEditChar = null
                            studioStartRoll = false
                        }
                        if (next == PhoneAppRoute.LINE) lineTargetCharId = if (api.accountMode) api.lastLineSessionId else null
                        if (next == PhoneAppRoute.X) { xTargetCharId = null; xTargetPostId = null }
                        if (next == PhoneAppRoute.ONLYFANS) { ofTargetCharId = null; ofTargetPostId = null }
                        if (next == PhoneAppRoute.PRONHUB) { phubTargetCharId = null; phubTargetVideoId = null }
                        if (next == PhoneAppRoute.PURE) { pureTargetBeaconId = null; pureTargetCharId = null }
                        if (next == PhoneAppRoute.OFFLINE) offlineTargetSessionId = null
                        currentRoute = next
                    },
                    onOpenOfflineSession = { sid ->
                        navBackStack.clear()
                        offlinePrefill = null
                        offlineTargetSessionId = sid
                        currentRoute = PhoneAppRoute.OFFLINE
                    },
                    onOpenMultiDayProgression = {
                        navBackStack.clear()
                        offlineTargetSessionId = null
                        offlinePrefill = OfflinePrefill(charIds = emptyList(), location = "", multiDayMode = true)
                        currentRoute = PhoneAppRoute.OFFLINE
                    },
                    onToast = { t, b -> showBanner(t, b) },
                    onRefresh = { refreshHome() },
                )

                PhoneAppRoute.LINE -> LineScreen(
                    api = api,
                    initialCharId = lineTargetCharId,
                    hasExternalBack = hasCrossAppBack && !lineTargetCharId.isNullOrBlank(),
                    onBack = { navigateBack() },
                    onBackHome = { goHome() },
                    onOpenImage = { url, cap -> lightbox = LightboxState(listOf(LightboxImage(url, cap)), 0) },
                    onOpenImageGallery = { imgs, idx -> if (imgs.isNotEmpty()) lightbox = LightboxState(imgs, idx.coerceIn(0, imgs.lastIndex)) },
                    onToast = { t, b -> showBanner(t, b) },
                    onActiveCharChanged = {
                        activeLineCharId = it
                        if (it != null) api.rememberLineSession(it)
                    },
                    onOpenPlatform = { p, cid, itemId -> openPlatformFromLine(p, cid, itemId) },
                    onOpenOfflineSession = { sessionId ->
                        pushNavBack()
                        offlinePrefill = null
                        offlineTargetSessionId = sessionId
                        currentRoute = PhoneAppRoute.OFFLINE
                    },
                    onOpenOfflinePrefill = { pf ->
                        pushNavBack()
                        offlineTargetSessionId = null
                        offlinePrefill = pf
                        currentRoute = PhoneAppRoute.OFFLINE
                    },
                    onEditCharacter = { c ->
                        pushNavBack()
                        studioEditChar = c
                        studioStartRoll = false
                        currentRoute = PhoneAppRoute.STUDIO
                    },
                )

                PhoneAppRoute.X -> XScreen(
                    api = api,
                    initialCharId = xTargetCharId,
                    initialPostId = xTargetPostId,
                    hasExternalBack = hasCrossAppBack && (!xTargetCharId.isNullOrBlank() || !xTargetPostId.isNullOrBlank()),
                    onBack = { navigateBack() },
                    onBackHome = { goHome() },
                    onOpenLineChat = { openLineWith(it) },
                    onOpenCreatorProfile = { openStudioProfile(it) },
                    onOpenPlatform = { p, cid, itemId -> openPlatformFromLine(p, cid, itemId) },
                    onOpenImage = { url, cap -> lightbox = LightboxState(listOf(LightboxImage(url, cap)), 0) },
                    onToast = { t, b -> showBanner(t, b) },
                )

                PhoneAppRoute.ONLYFANS -> OnlyFansScreen(
                    api = api,
                    initialCharId = ofTargetCharId,
                    initialPostId = ofTargetPostId,
                    hasExternalBack = hasCrossAppBack && (!ofTargetCharId.isNullOrBlank() || !ofTargetPostId.isNullOrBlank()),
                    onBack = { navigateBack() },
                    onBackHome = { goHome() },
                    onOpenLineChat = { openLineWith(it) },
                    onOpenCreatorProfile = { openStudioProfile(it) },
                    onOpenPlatform = { p, cid, itemId -> openPlatformFromLine(p, cid, itemId) },
                    onOpenImage = { url, cap -> lightbox = LightboxState(listOf(LightboxImage(url, cap)), 0) },
                    onToast = { t, b -> showBanner(t, b) },
                )

                PhoneAppRoute.PRONHUB -> PronHubScreen(
                    api = api,
                    initialCharId = phubTargetCharId,
                    initialVideoId = phubTargetVideoId,
                    hasExternalBack = hasCrossAppBack && (!phubTargetCharId.isNullOrBlank() || !phubTargetVideoId.isNullOrBlank()),
                    onBack = { navigateBack() },
                    onBackHome = { goHome() },
                    onOpenLineChat = { openLineWith(it) },
                    onOpenCreatorProfile = { openStudioProfile(it) },
                    onOpenPlatform = { p, cid, itemId -> openPlatformFromLine(p, cid, itemId) },
                    onOpenImage = { url, cap -> lightbox = LightboxState(listOf(LightboxImage(url, cap)), 0) },
                    onToast = { t, b -> showBanner(t, b) },
                )

                PhoneAppRoute.DATING -> DatingScreen(
                    api = api,
                    onBackHome = { goHome() },
                    onOpenLineChat = { openLineWith(it) },
                    onOpenCreatorProfile = { openStudioProfile(it) },
                    onOpenPlatform = { p, cid, itemId -> openPlatformFromLine(p, cid, itemId) },
                    onOpenImage = { url, cap -> lightbox = LightboxState(listOf(LightboxImage(url, cap)), 0) },
                    onToast = { t, b -> showBanner(t, b) },
                )

                PhoneAppRoute.PURE -> PureScreen(
                    api = api,
                    initialBeaconId = pureTargetBeaconId,
                    initialCharId = pureTargetCharId,
                    hasExternalBack = hasCrossAppBack && (!pureTargetCharId.isNullOrBlank() || !pureTargetBeaconId.isNullOrBlank()),
                    onBack = { navigateBack() },
                    onBackHome = { goHome() },
                    onOpenLineChat = { openLineWith(it) },
                    onOpenOfflineHookup = { pf ->
                        pushNavBack()
                        offlineTargetSessionId = null
                        offlinePrefill = pf
                        currentRoute = PhoneAppRoute.OFFLINE
                    },
                    onOpenCreatorProfile = { openStudioProfile(it) },
                    onOpenPlatform = { p, cid, itemId -> openPlatformFromLine(p, cid, itemId) },
                    onOpenImage = { url, cap -> lightbox = LightboxState(listOf(LightboxImage(url, cap)), 0) },
                    onToast = { t, b -> showBanner(t, b) },
                )

                PhoneAppRoute.VELVET -> VelvetScreen(
                    api = api,
                    onBackHome = { goHome() },
                    onOpenLineChat = { openLineWith(it) },
                    onOpenCreatorProfile = { openStudioProfile(it) },
                    onOpenPlatform = { p, cid, itemId -> openPlatformFromLine(p, cid, itemId) },
                    onOpenOfflineBooking = { b ->
                        pushNavBack()
                        offlineTargetSessionId = null
                        offlinePrefill = OfflinePrefill(
                            charIds = listOf(b.characterId),
                            location = b.locationType.ifBlank { "${b.ward} · 酒店套房" },
                            title = "${b.characterName} · ${b.packageName}",
                            openingPrompt = buildString {
                                append("我按 Velvet 预约来到了「${b.locationType}」（${b.packageName}，${b.durationHours}小时）")
                                if (b.specialNotes.isNotBlank()) append("，期待你按我的要求（${b.specialNotes}）在等我。")
                            },
                            timePreset = if (b.packageName.contains("Overnight", true) || b.packageName.contains("过夜")) "late_night" else "night",
                        )
                        currentRoute = PhoneAppRoute.OFFLINE
                    },
                    onOpenImage = { url, cap -> lightbox = LightboxState(listOf(LightboxImage(url, cap)), 0) },
                    onToast = { t, b -> showBanner(t, b) },
                )

                PhoneAppRoute.OFFLINE -> OfflineScreen(
                    api = api,
                    initialSessionId = offlineTargetSessionId,
                    prefill = offlinePrefill,
                    onConsumePrefill = { offlinePrefill = null },
                    onActiveSessionChanged = { activeOfflineSessionId = it },
                    onBack = { navigateBack() },
                    onBackHome = { goHome() },
                    onOpenLineChat = { openLineWith(it) },
                    onOpenCreatorProfile = { openStudioProfile(it) },
                    onOpenImage = { url, cap -> lightbox = LightboxState(listOf(LightboxImage(url, cap)), 0) },
                    onToast = { t, b -> showBanner(t, b) },
                    onWorldTimeChanged = { refreshHome() },
                )

                PhoneAppRoute.STUDIO -> StudioScreen(
                    api = api,
                    initialEditChar = studioEditChar,
                    initialTabRoll = studioStartRoll,
                    onCloseInitialEdit = if (hasCrossAppBack && studioEditChar != null) {
                        { navigateBack() }
                    } else null,
                    onActiveEditCharChanged = { activeStudioEditChar = it },
                    onBack = { navigateBack() },
                    onBackHome = { goHome() },
                    onOpenLineChat = { openLineWith(it) },
                    onOpenImage = { url, cap -> lightbox = LightboxState(listOf(LightboxImage(url, cap)), 0) },
                    onToast = { t, b -> showBanner(t, b) },
                )

                PhoneAppRoute.GALLERY -> GalleryScreen(
                    api = api,
                    onBack = { navigateBack() },
                    onBackHome = { goHome() },
                    onPreview = { lightbox = it },
                )

                PhoneAppRoute.SETTINGS -> SettingsScreen(
                    api = api,
                    activeRenderCount = homeSummary.activeRenderCount,
                    onBack = { navigateBack() },
                    onBackHome = { goHome() },
                    onPreview = { lightbox = it },
                    onToast = { t, b -> showBanner(t, b) },
                    onSettingsSaved = { refreshHome() },
                    onAccountSettings = onAccountSettings,
                )
            }
            }
        }

        // Isolated notification banner overlay (never triggers recomposition of underlying screen/scroll state!)
        Box(modifier = Modifier.align(Alignment.TopCenter)) {
            PushBannerOverlay(
                api = api,
                manualToasts = manualToasts,
                currentRoute = currentRoute,
                activeLineCharId = activeLineCharId,
                activeOfflineSessionId = activeOfflineSessionId,
                onNavigate = { targetApp, charId ->
                    when (targetApp) {
                        "LINE" -> {
                            charId?.let { openLineWith(it) } ?: run {
                                if (currentRoute != PhoneAppRoute.LINE) pushNavBack()
                                currentRoute = PhoneAppRoute.LINE
                            }
                        }
                        "DATING" -> {
                            if (currentRoute != PhoneAppRoute.DATING) pushNavBack()
                            currentRoute = PhoneAppRoute.DATING
                        }
                        "PURE" -> {
                            if (currentRoute != PhoneAppRoute.PURE) pushNavBack()
                            currentRoute = PhoneAppRoute.PURE
                        }
                        "PHUB" -> {
                            if (currentRoute != PhoneAppRoute.PRONHUB) pushNavBack()
                            currentRoute = PhoneAppRoute.PRONHUB
                        }
                        "OF", "ONLYFANS" -> {
                            if (currentRoute != PhoneAppRoute.ONLYFANS) pushNavBack()
                            currentRoute = PhoneAppRoute.ONLYFANS
                        }
                        "X" -> {
                            if (currentRoute != PhoneAppRoute.X) pushNavBack()
                            currentRoute = PhoneAppRoute.X
                        }
                        "VELVET" -> {
                            if (currentRoute != PhoneAppRoute.VELVET) pushNavBack()
                            currentRoute = PhoneAppRoute.VELVET
                        }
                        "OFFLINE" -> {
                            if (currentRoute != PhoneAppRoute.OFFLINE) pushNavBack()
                            offlineTargetSessionId = charId
                            currentRoute = PhoneAppRoute.OFFLINE
                        }
                        "STUDIO" -> {
                            charId?.let { openStudioProfile(it) } ?: run {
                                if (currentRoute != PhoneAppRoute.STUDIO) pushNavBack()
                                currentRoute = PhoneAppRoute.STUDIO
                            }
                        }
                    }
                },
            )
        }

        // Fullscreen pinch-to-zoom lightbox (composed AFTER AnimatedContent so its BackHandler always wins LIFO!)
        lightbox?.let { lb ->
            var savingImage by remember(lb) { mutableStateOf(false) }
            BackHandler { lightbox = null }
            FullScreenImageLightbox(
                images = lb.images,
                initialIndex = lb.initialIndex,
                saving = savingImage,
                onSave = { img ->
                    if (savingImage) return@FullScreenImageLightbox
                    savingImage = true
                    scope.launch {
                        runCatching {
                            api.saveOriginalImage(img.url, img.caption)
                        }.onSuccess { path ->
                            showBanner("已保存原图", path)
                        }.onFailure { err ->
                            showBanner("保存失败", err.message ?: "无法写入图片")
                        }
                        savingImage = false
                    }
                },
                onDismiss = { lightbox = null },
                onSetWallpaper = { img ->
                    api.setUiState(WallpaperKey, img.url)
                    wallpaperUrl = img.url
                    showBanner("相册", "已设为桌面壁纸")
                },
            )
        }
    }
}

@Composable
private fun PushBannerOverlay(
    api: ApiClient,
    manualToasts: MutableSharedFlow<AppPushEvent>,
    currentRoute: PhoneAppRoute,
    activeLineCharId: String?,
    activeOfflineSessionId: String?,
    onNavigate: (String, String?) -> Unit,
) {
    val latestRoute by rememberUpdatedState(currentRoute)
    val latestLineCharId by rememberUpdatedState(activeLineCharId)
    val latestOfflineSid by rememberUpdatedState(activeOfflineSessionId)

    var bannerTitle by remember { mutableStateOf("") }
    var bannerBody by remember { mutableStateOf("") }
    var bannerTargetApp by remember { mutableStateOf("") }
    var bannerCharId by remember { mutableStateOf<String?>(null) }
    var bannerVisible by remember { mutableStateOf(false) }
    var bannerNonce by remember { mutableIntStateOf(0) }

    fun display(ev: AppPushEvent) {
        if (isRoutineCoroutineCancellation(ev.body)) return
        bannerTitle = ev.title
        bannerBody = ev.body
        bannerTargetApp = ev.targetApp
        bannerCharId = ev.charId
        bannerVisible = true
        bannerNonce += 1
    }

    LaunchedEffect(Unit) {
        manualToasts.collect { ev -> display(ev) }
    }

    LaunchedEffect(Unit) {
        api.pushEvents.collect { ev ->
            val isError = ev.title.contains("失败") || ev.title.contains("中断")
            if (!isError && !ev.alwaysShow) {
                val route = latestRoute
                val sameScreen = when (ev.targetApp) {
                    "LINE" -> route == PhoneAppRoute.LINE && (ev.charId == null || ev.charId == latestLineCharId)
                    "OFFLINE" -> route == PhoneAppRoute.OFFLINE && (ev.charId == null || latestOfflineSid == null || ev.charId == latestOfflineSid)
                    "X" -> route == PhoneAppRoute.X
                    "OF" -> route == PhoneAppRoute.ONLYFANS
                    "PHUB" -> route == PhoneAppRoute.PRONHUB
                    "DATING" -> route == PhoneAppRoute.DATING
                    "PURE" -> route == PhoneAppRoute.PURE
                    "VELVET" -> route == PhoneAppRoute.VELVET
                    "STUDIO" -> route == PhoneAppRoute.STUDIO
                    else -> false
                }
                if (sameScreen) return@collect
            }
            display(ev)
        }
    }

    LaunchedEffect(bannerNonce) {
        if (bannerVisible) {
            delay(3200)
            bannerVisible = false
        }
    }

    TopPushBanner(
        visible = bannerVisible,
        title = bannerTitle,
        body = bannerBody,
        onDismiss = {
            val target = bannerTargetApp
            val cid = bannerCharId
            bannerVisible = false
            if (target.isNotBlank()) onNavigate(target, cid)
        },
    )
}
