package org.tokyophone

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.Density
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextReplacement
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertTrue
import org.json.JSONObject
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.dp
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.Rule
import org.junit.Test
import org.tokyophone.data.ApiClient
import org.tokyophone.platform.ClientPlatform
import org.tokyophone.platform.LocalImage
import org.tokyophone.platform.LocalWindowActions
import org.tokyophone.platform.WindowAction
import org.tokyophone.platform.WindowActions
import org.tokyophone.ui.components.LightboxState
import org.tokyophone.ui.screens.GalleryScreen
import org.tokyophone.ui.screens.HomeScreen
import org.tokyophone.ui.screens.OfflineScreen
import org.tokyophone.model.HomeSummary
import org.tokyophone.model.WorldClock
import org.tokyophone.ui.screens.LauncherRows
import org.tokyophone.ui.screens.PhoneAppRoute
import org.tokyophone.ui.screens.SettingsScreen
import org.tokyophone.ui.theme.TokyoPhoneTheme

@OptIn(ExperimentalTestApi::class)
class DesktopRoutesTest {
    @get:Rule val compose = createComposeRule()

    @Test(timeout = 120_000L)
    fun opensEachHomeAppAndReturns() {
        MockWebServer().use { backend ->
            backend.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest) =
                    MockResponse().setHeader("Content-Type", "application/json").setBody("""{"ok":true}""")
            }
            val api = ApiClient(FixturePlatform(backend.url("/").toString().trimEnd('/')))
            val actions = WindowActions()
            // The app intentionally ticks its clocks throughout the session.
            compose.mainClock.autoAdvance = false
            compose.setContent {
                CompositionLocalProvider(LocalWindowActions provides actions) {
                    TokyoPhoneTheme {
                        Box(Modifier.requiredSize(470.dp, 800.dp)) {
                            TokyoPhoneApp(api)
                        }
                    }
                }
            }

            val apps = listOf(
                "LINE" to PhoneAppRoute.LINE,
                "X" to PhoneAppRoute.X,
                "OnlyFans" to PhoneAppRoute.ONLYFANS,
                "PornHub" to PhoneAppRoute.PRONHUB,
                "Tinder" to PhoneAppRoute.DATING,
                "Pure" to PhoneAppRoute.PURE,
                "Velvet" to PhoneAppRoute.VELVET,
                "外出" to PhoneAppRoute.OFFLINE,
                "相册" to PhoneAppRoute.GALLERY,
                "工坊" to PhoneAppRoute.STUDIO,
                "设置" to PhoneAppRoute.SETTINGS,
            )
            assertEquals(apps.map { it.second }.toSet(), LauncherRows.flatten().toSet())
            assertEquals(apps.size, LauncherRows.flatten().size)
            for ((label, route) in apps) {
                compose.onNodeWithTag("screen-HOME").assertIsDisplayed()
                compose.onAllNodes(hasText(label) or hasContentDescription(label)).onFirst().performClick()
                compose.mainClock.advanceTimeByFrame()
                compose.mainClock.advanceTimeBy(400L)
                compose.onNodeWithTag("screen-${route.name}").assertIsDisplayed()
                compose.runOnIdle { check(actions.dispatch(WindowAction.Back)) }
                compose.mainClock.advanceTimeByFrame()
                compose.mainClock.advanceTimeBy(400L)
            }
            compose.onNodeWithTag("screen-HOME").assertIsDisplayed()
        }
    }

    private fun awaitText(label: String) {
        compose.waitUntil(timeoutMillis = 8_000) {
            compose.mainClock.advanceTimeByFrame()
            compose.onAllNodesWithText(label).fetchSemanticsNodes().isNotEmpty()
        }
    }

    @Test(timeout = 30_000)
    fun galleryRetriesIndependentlyAndOpensOnlyTheSelectedAlbum() {
        MockWebServer().use { server ->
            var calls = 0
            val paths = CopyOnWriteArrayList<String>()
            server.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    val path = request.requestUrl!!.encodedPath
                    paths.add(path)
                    if (path != "/api/media") return MockResponse().setResponseCode(404)
                    if (calls++ == 0) return MockResponse().setResponseCode(503)
                    return MockResponse().setBody("""{"items":[
                        {"id":"1","app_source":"line","title":"雨","file_url":"/media/1.png"},
                        {"id":"2","app_source":"x","title":"风","file_url":"/media/2.png"},
                        {"id":"3","app_source":"line","title":"雪","file_url":"/media/3.png"}
                    ]}""")
                }
            }
            val api = ApiClient(FixturePlatform(server.url("/").toString()))
            var preview: LightboxState? = null
            compose.mainClock.autoAdvance = false
            compose.setContent {
                TokyoPhoneTheme {
                    Box(Modifier.requiredSize(360.dp, 680.dp)) {
                        GalleryScreen(api, {}, {}, { preview = it })
                    }
                }
            }
            awaitText("重新加载")
            compose.onNodeWithText("重新加载").performClick()
            awaitText("3 张照片")
            compose.onNodeWithText("相簿").performClick()
            awaitText("2 个相簿")
            compose.onNodeWithText("LINE").performClick()
            awaitText("2 张照片")
            compose.onNodeWithContentDescription("雪").performClick()
            val opened = assertNotNull(preview)
            assertEquals(listOf("雨", "雪"), opened.images.map { it.caption })
            assertEquals(1, opened.initialIndex)
            assertEquals(2, paths.count { it == "/api/media" })
            assertTrue("/api/render/queue" !in paths)
        }
    }

    @Test(timeout = 30_000)
    fun settingWeatherDoesNotWriteAnOldDateOrRequestAllPhotos() {
        MockWebServer().use { server ->
            val submitted = AtomicReference<JSONObject>()
            val paths = CopyOnWriteArrayList<String>()
            server.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    val path = request.requestUrl!!.encodedPath
                    paths.add(path)
                    val body = when (path) {
                        "/api/settings" -> """{"settings":{"llm_model":"fixture"}}"""
                        "/api/world/clock" -> {
                            if (request.method == "PUT") submitted.set(JSONObject(request.body.readUtf8()))
                            """{"clock":{"iso_local":"2028-04-05 07:32","weather":"雨","speed":6}}"""
                        }
                        else -> "{}"
                    }
                    return MockResponse().setBody(body)
                }
            }
            val api = ApiClient(FixturePlatform(server.url("/").toString()))
            compose.mainClock.autoAdvance = false
            compose.setContent {
                TokyoPhoneTheme {
                    Box(Modifier.requiredSize(390.dp, 820.dp)) {
                        SettingsScreen(api, 0, onBackHome = {}, onPreview = {}, onToast = { _, _ -> }, onSettingsSaved = {})
                    }
                }
            }
            awaitText("07:32")
            compose.onNodeWithText("世界时钟").performClick()
            awaitText("天气氛围")
            compose.onNode(hasSetTextAction() and hasText("雨")).performScrollTo().performTextReplacement("晴")
            compose.mainClock.advanceTimeByFrame()
            compose.onNodeWithText("应用世界时间与流速").performScrollTo().performClick()
            compose.waitUntil(timeoutMillis = 8_000) {
                compose.mainClock.advanceTimeByFrame()
                submitted.get() != null
            }
            val sent = assertNotNull(submitted.get())
            assertEquals(1, sent.length())
            assertEquals("晴", sent.getString("weather"))
            assertTrue("/api/media" !in paths)
            assertTrue("/api/render/queue" !in paths)
            assertTrue("/api/nai/account" !in paths)
        }
    }

    @Test(timeout = 30_000)
    fun drawingBalanceLoadsOnDemandAndCanRecoverWithoutInventingATier() {
        MockWebServer().use { server ->
            val requests = AtomicInteger()
            server.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    val body = when (request.requestUrl!!.encodedPath) {
                        "/api/settings" -> """{"settings":{"llm_model":"fixture"}}"""
                        "/api/nai/account" -> {
                            if (requests.incrementAndGet() == 1) return MockResponse().setResponseCode(503)
                            """{"anlas_total":42,"energy_percent":68,"energy_next_sec":20}"""
                        }
                        else -> "{}"
                    }
                    return MockResponse().setBody(body)
                }
            }
            val api = ApiClient(FixturePlatform(server.url("/").toString()))
            compose.mainClock.autoAdvance = false
            compose.setContent {
                TokyoPhoneTheme {
                    Box(Modifier.requiredSize(390.dp, 820.dp)) {
                        SettingsScreen(api, 0, onBackHome = {}, onPreview = {}, onToast = { _, _ -> }, onSettingsSaved = {})
                    }
                }
            }
            awaitText("fixture")
            assertEquals(0, requests.get())
            compose.onNodeWithText("绘图").performScrollTo().performClick()
            awaitText("余额暂不可用")
            compose.onNodeWithContentDescription("刷新余额").performClick()
            awaitText("Anlas 42")
            compose.onNodeWithText("NovelAI").assertIsDisplayed()
            compose.onNodeWithText("不到 1 分钟后 +1%", substring = true).assertIsDisplayed()
            assertEquals(2, requests.get())
        }
    }

    @Test(timeout = 30_000)
    fun compactHomeShowsTheLastMinuteDigitAtLargerTextSizes() {
        val api = ApiClient(FixturePlatform("https://fixture.example"))
        val summary = HomeSummary(worldClock = WorldClock(isoLocal = "2028-08-16 18:42", weather = "微风"))
        compose.setContent {
            CompositionLocalProvider(LocalDensity provides Density(1f, fontScale = 1.3f)) {
                TokyoPhoneTheme {
                    Box(Modifier.requiredSize(320.dp, 640.dp)) {
                        HomeScreen(api, summary, isConnected = true, onOpenApp = {}, onRefresh = {})
                    }
                }
            }
        }
        val measured = mutableListOf<TextLayoutResult>()
        compose.onNodeWithText("18:42", useUnmergedTree = true)
            .assertIsDisplayed()
            .performSemanticsAction(SemanticsActions.GetTextLayoutResult) { it(measured) }
        val layout = measured.single()
        check(!layout.hasVisualOverflow) {
            "Clock clipped: ${layout.size}, line=${layout.getLineRight(0)} · ${layout.getLineBottom(0)}, " +
                "font=${layout.layoutInput.style.fontSize}, width=${layout.didOverflowWidth}, height=${layout.didOverflowHeight}"
        }
    }

    private fun openSettlingScene(server: MockWebServer, loads: AtomicInteger, removed: Boolean = false) {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val body = when (request.requestUrl!!.encodedPath) {
                    "/api/offline/sessions/scene" -> {
                        val settling = loads.incrementAndGet() == 1
                        if (!settling && removed) return MockResponse().setResponseCode(404).setBody("""{"error":"已移除"}""")
                        """{
                            "session":{"id":"scene","title":"雨后散步","status":"active",
                                "settling":$settling,"awaiting_settlement":${!settling}},
                            "turns":[{"id":"turn","role":"user","content":"还伞"}]
                        }"""
                    }
                    "/api/offline/sessions" -> """{"sessions":[]}"""
                    "/api/world/clock" -> """{"clock":{"iso_local":"2028-04-05 07:32"}}"""
                    else -> "{}"
                }
                return MockResponse().setBody(body)
            }
        }
        val api = ApiClient(FixturePlatform(server.url("/").toString()))
        compose.mainClock.autoAdvance = false
        compose.setContent {
            TokyoPhoneTheme {
                Box(Modifier.requiredSize(390.dp, 760.dp)) {
                    OfflineScreen(
                        api, initialSessionId = "scene", onBackHome = {}, onOpenLineChat = {},
                        onOpenImage = { _, _ -> }, onToast = { _, _ -> },
                    )
                }
            }
        }
        awaitText("结算中")
    }

    @Test(timeout = 30_000)
    fun aDeletedRemoteSceneStopsPollingAndReturnsToTheList() {
        MockWebServer().use { server ->
            val loads = AtomicInteger()
            openSettlingScene(server, loads, removed = true)
            compose.mainClock.advanceTimeBy(3_200)
            awaitText("场景记录")
            compose.mainClock.advanceTimeBy(12_000)
            assertEquals(2, loads.get())
        }
    }

    @Test(timeout = 30_000)
    fun aRemoteSettlementBecomesRetryOnlyWithoutReopeningStoryInput() {
        MockWebServer().use { server ->
            val loads = AtomicInteger()
            openSettlingScene(server, loads)
            compose.onNodeWithContentDescription("编辑").assertDoesNotExist()
            compose.onNode(hasSetTextAction()).assertDoesNotExist()
            compose.mainClock.advanceTimeBy(3_200)
            awaitText("继续结算")
            compose.onNodeWithText("还伞").assertIsDisplayed()
            compose.onNodeWithContentDescription("编辑").assertDoesNotExist()
            compose.onNode(hasSetTextAction()).assertDoesNotExist()
            compose.onNodeWithText("继续结算").performClick()
            awaitText("继续上次结算？")
            compose.onNodeWithText("结算后世界时间").assertDoesNotExist()
            assertEquals(2, loads.get())
        }
    }

    private class FixturePlatform(override val defaultBaseUrl: String) : ClientPlatform {
        override fun getPreference(key: String): String? = null
        override fun getIntPreference(key: String, default: Int): Int = default
        override fun updatePreferences(vararg changes: Pair<String, Any?>) = Unit
        override fun loadToken(): String = ""
        override fun saveToken(token: String) = Unit
        override fun readImage(uri: String, defaultMimeType: String): LocalImage = error("Not part of this test")
        override fun saveImage(fileName: String, mimeType: String, bytes: ByteArray): String = error("Not part of this test")
    }
}
