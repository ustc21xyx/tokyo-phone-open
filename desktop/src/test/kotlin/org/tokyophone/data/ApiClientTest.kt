package org.tokyophone.data

import java.util.concurrent.TimeUnit
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.runBlocking
import org.tokyophone.ui.screens.AppUpdates
import okhttp3.Request
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.json.JSONObject
import org.tokyophone.platform.ClientPlatform
import org.tokyophone.platform.LocalImage

class ApiClientTest {
    @Test
    fun sendsCredentialsInHeadersAndKeepsMediaUrlsClean() = runBlocking {
        MockWebServer().use { server ->
            val api = ApiClient(FixturePlatform(server.url("/tokyo-phone").toString()))
            server.enqueue(MockResponse().setBody("""{"ok":true}"""))

            assertTrue(api.checkHealth())
            val apiRequest = assertNotNull(server.takeRequest(5, TimeUnit.SECONDS))
            assertEquals("/tokyo-phone/api/home", apiRequest.path)
            assertEquals(TEST_TOKEN, apiRequest.getHeader("X-App-Token"))

            val legacyUrl = server.url("/tokyo-phone/media/a.png?token=$TEST_TOKEN&w=1920").toString()
            val thumbnail = api.resolveThumbUrl(legacyUrl, 220)
            assertFalse(thumbnail.contains(TEST_TOKEN))
            server.enqueue(MockResponse().setBody("image"))
            api.imageHttpClient.newCall(Request.Builder().url(thumbnail).build()).execute().close()

            val imageRequest = assertNotNull(server.takeRequest(5, TimeUnit.SECONDS))
            assertEquals("/tokyo-phone/media/a.png?w=220", imageRequest.path)
            assertEquals(TEST_TOKEN, imageRequest.getHeader("X-App-Token"))
        }
    }

    @Test
    fun doesNotForwardCredentialsToAnExternalMediaRedirect() {
        MockWebServer().use { server ->
            MockWebServer().use { external ->
                val api = ApiClient(FixturePlatform(server.url("/tokyo-phone").toString()))
                server.enqueue(MockResponse().setResponseCode(302).setHeader("Location", external.url("/image.png")))
                external.enqueue(MockResponse().setBody("image"))

                val media = api.resolveMediaUrl("/media/a.png")
                api.imageHttpClient.newCall(Request.Builder().url(media).build()).execute().close()

                assertEquals(TEST_TOKEN, assertNotNull(server.takeRequest(5, TimeUnit.SECONDS)).getHeader("X-App-Token"))
                assertNull(assertNotNull(external.takeRequest(5, TimeUnit.SECONDS)).getHeader("X-App-Token"))
            }
        }
    }

    @Test
    fun leavesUnconfiguredModelsAloneWhenSavingOtherSettings() = runBlocking {
        MockWebServer().use { server ->
            val api = ApiClient(FixturePlatform(server.url("/tokyo-phone").toString()))
            server.enqueue(MockResponse().setBody("""{"settings":{"llm_temperature":0.85}}"""))
            val previous = api.getSettings()
            assertEquals("", previous.llmModel)
            assertEquals("", previous.proProfileModel)

            assertNotNull(server.takeRequest(5, TimeUnit.SECONDS))
            server.enqueue(MockResponse().setBody("""{"settings":{"llm_temperature":0.7}}"""))
            api.saveSettings(previous.copy(llmTemperature = 0.7), previous)

            val request = assertNotNull(server.takeRequest(5, TimeUnit.SECONDS))
            val body = JSONObject(request.body.readUtf8())
            assertEquals(0.7, body.getDouble("llm_temperature"))
            assertFalse(body.has("llm_model"))
            assertFalse(body.has("pro_profile_model"))
        }
    }

    @Test
    fun keepsModelsFromTheServerAndSavesChangesTheUserMade() = runBlocking {
        MockWebServer().use { server ->
            val api = ApiClient(FixturePlatform(server.url("/tokyo-phone").toString()))
            server.enqueue(MockResponse().setBody("""{"settings":{"llm_model":"owner-main","pro_profile_model":"owner-pro"}}"""))
            val previous = api.getSettings()
            assertEquals("owner-main", previous.llmModel)
            assertEquals("owner-pro", previous.proProfileModel)

            assertNotNull(server.takeRequest(5, TimeUnit.SECONDS))
            server.enqueue(MockResponse().setBody("""{"settings":{"llm_model":"custom-model","pro_profile_model":""}}"""))
            api.saveSettings(previous.copy(llmModel = "custom-model", proProfileModel = ""), previous)

            val request = assertNotNull(server.takeRequest(5, TimeUnit.SECONDS))
            val body = JSONObject(request.body.readUtf8())
            assertEquals("custom-model", body.getString("llm_model"))
            assertEquals("", body.getString("pro_profile_model"))
        }
    }

    @Test
    fun aNewMobileManifestIsNeverAdvertisedAsAMacUpdate() = runBlocking {
        MockWebServer().use { server ->
            for (mobile in listOf(false, true)) {
                server.enqueue(MockResponse().setBody("""{"available":true,"version_code":111,"version_name":"1.9.0"}"""))
                val api = ApiClient(FixturePlatform(server.url("/").toString(), supportsInAppApkUpdate = mobile))
                val updates = coroutineScope {
                    AppUpdates(api, this) { _, message -> error(message) }.also { it.check() }
                }
                assertEquals(mobile, updates.hasNewApk)
                assertEquals("1.9.0", updates.info?.versionName)
            }
        }
    }

    private class FixturePlatform(
        override val defaultBaseUrl: String,
        override val supportsInAppApkUpdate: Boolean = false,
    ) : ClientPlatform {
        private val preferences = mutableMapOf<String, Any?>()
        private var token = TEST_TOKEN
        override fun getPreference(key: String): String? = preferences[key] as? String
        override fun getIntPreference(key: String, default: Int): Int = preferences[key] as? Int ?: default
        override fun updatePreferences(vararg changes: Pair<String, Any?>) { preferences.putAll(changes) }
        override fun loadToken(): String = token
        override fun saveToken(token: String) { this.token = token }
        override fun readImage(uri: String, defaultMimeType: String): LocalImage = error("Not part of this test")
        override fun saveImage(fileName: String, mimeType: String, bytes: ByteArray): String = error("Not part of this test")
    }

    private companion object {
        const val TEST_TOKEN = "credential-fixture-for-tests"
    }
}
