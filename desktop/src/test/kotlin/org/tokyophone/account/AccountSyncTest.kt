package org.tokyophone.account

import java.util.concurrent.TimeUnit
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertTrue
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.json.JSONObject
import org.tokyophone.platform.ClientPlatform
import org.tokyophone.platform.LocalImage

class AccountSyncTest {
    @Test
    fun persistsUnsentDraftsPreservesConflictsAndRebasesOnlyAfterUserResolution() = runBlocking {
        MockWebServer().use { server ->
            val platform = Preferences()
            val client = AccountClient(server.url("/").toString().trimEnd('/'), "fixture-session")
            val draft = SyncKey("line_draft", "fixture-role")
            val applied = mutableMapOf<SyncKey, String?>()
            AccountSync(platform, client) { key, value -> applied[key] = value }.edit(draft, "typed on Mac")

            val restored = AccountSync(platform, client) { key, value -> applied[key] = value }
            restored.restoreLocal()
            assertEquals("typed on Mac", applied[draft])
            val cloud = """{"records":[{"scope":"line_draft","key":"fixture-role","value":"typed on Android","revision":1}]}"""
            server.enqueue(MockResponse().setBody(cloud))
            restored.synchronize()
            assertEquals("typed on Mac", applied[draft])
            assertEquals("typed on Android", restored.conflicts.value.single().cloud)
            assertEquals("GET", assertNotNull(server.takeRequest(5, TimeUnit.SECONDS)).method)
            assertEquals(1, server.requestCount)

            restored.resolve(draft, keepLocal = true)
            server.enqueue(MockResponse().setBody(cloud))
            server.enqueue(MockResponse().setBody(
                """{"record":{"scope":"line_draft","key":"fixture-role","value":"typed on Mac","revision":2}}"""
            ))
            restored.synchronize()
            assertNotNull(server.takeRequest(5, TimeUnit.SECONDS))
            val update = assertNotNull(server.takeRequest(5, TimeUnit.SECONDS))
            assertEquals(1, JSONObject(update.body.readUtf8()).getInt("base_revision"))
            assertTrue(restored.conflicts.value.isEmpty())
        }
    }

    @Test
    fun separateAccountsKeepDistinctLocalDraftEntriesAndSessionStorage() {
        val platform = Preferences()
        val server = "https://tokyo.example"
        val a = AccountSession(server, "first-session", TokyoAccount("a", "a@example.com", "", false))
        val b = AccountSession(server, "second-session", TokyoAccount("b", "b@example.com", "", false))
        val first = AccountWorkspace(platform, a)
        val second = AccountWorkspace(platform, b)
        first.updatePreferences("line_drafts_json" to "private-draft")
        assertEquals("private-draft", first.getPreference("line_drafts_json"))
        assertEquals(null, second.getPreference("line_drafts_json"))
        assertEquals(a, AccountSession.fromSaved(a.savedValue()))
    }

    private class Preferences : ClientPlatform {
        private val prefs = mutableMapOf<String, Any?>()
        override val defaultBaseUrl = "https://tokyo.example"
        override fun getPreference(key: String) = prefs[key] as? String
        override fun getIntPreference(key: String, default: Int) = prefs[key] as? Int ?: default
        override fun updatePreferences(vararg changes: Pair<String, Any?>) { prefs.putAll(changes) }
        override fun loadToken() = ""
        override fun saveToken(token: String) = Unit
        override fun readImage(uri: String, defaultMimeType: String): LocalImage = error("Not part of this test")
        override fun saveImage(fileName: String, mimeType: String, bytes: ByteArray): String = error("Not part of this test")
    }
}
