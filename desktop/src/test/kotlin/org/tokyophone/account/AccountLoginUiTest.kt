package org.tokyophone.account

import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import kotlin.test.assertTrue
import org.junit.Rule
import org.junit.Test
import org.tokyophone.platform.ClientPlatform
import org.tokyophone.platform.LocalImage
import org.tokyophone.ui.theme.TokyoPhoneTheme

@OptIn(ExperimentalTestApi::class)
class AccountLoginUiTest {
    @get:Rule val compose = createComposeRule()

    @Test
    fun googleSignInDoesNotDisplayConnectionSettings() {
        compose.mainClock.autoAdvance = false
        compose.setContent {
            TokyoPhoneTheme { AccountAwareApp(FixturePlatform()) }
        }
        compose.waitUntil(timeoutMillis = 5000) {
            compose.mainClock.advanceTimeByFrame()
            compose.onAllNodesWithText("使用 Google 登录").fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNodeWithText("使用 Google 登录").assertIsDisplayed()
        for (text in listOf("登录东京账号", "服务器地址", "https://fixture.example", "Tailscale")) {
            assertTrue(compose.onAllNodesWithText(text, substring = true).fetchSemanticsNodes().isEmpty())
        }
    }

    @Test
    fun unconfiguredBuildAcceptsSelfHostedHttpsEndpoint() {
        val platform = FixturePlatform("")
        compose.setContent {
            TokyoPhoneTheme { AccountAwareApp(platform) }
        }
        compose.waitUntil(timeoutMillis = 5000) {
            compose.onAllNodesWithText("服务器地址").fetchSemanticsNodes().isNotEmpty()
        }
        val login = compose.onNodeWithText("使用 Google 登录")
        login.assertIsNotEnabled()
        val field = compose.onNode(hasSetTextAction())
        field.performTextReplacement("http://phone.example.org")
        login.assertIsNotEnabled()
        field.performTextReplacement("https://phone.example.org/app/")
        login.assertIsEnabled()
    }

    private class FixturePlatform(override val defaultBaseUrl: String = "https://fixture.example") : ClientPlatform {
        override fun getPreference(key: String): String? = null
        override fun getIntPreference(key: String, default: Int): Int = default
        override fun updatePreferences(vararg changes: Pair<String, Any?>) = Unit
        override fun loadToken(): String = ""
        override fun saveToken(token: String) = Unit
        override fun readImage(uri: String, defaultMimeType: String): LocalImage = error("Not used")
        override fun saveImage(fileName: String, mimeType: String, bytes: ByteArray): String = error("Not used")
    }
}
