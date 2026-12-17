package org.tokyophone.account

import java.io.IOException
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import org.tokyophone.platform.ClientPlatform

private val random = SecureRandom()
private val base64 = Base64.getUrlEncoder().withoutPadding()

data class TokyoAccount(val id: String, val email: String, val name: String, val legacyImportAllowed: Boolean) {
    companion object {
        fun fromJson(value: JSONObject) = TokyoAccount(
            value.getString("id"), value.getString("email"), value.optString("name"), value.optBoolean("legacy_import_allowed")
        )
    }
}

data class AccountSession(val baseUrl: String, val token: String, val account: TokyoAccount) {
    fun savedValue(): String = base64.encodeToString(
        JSONObject().put("base_url", baseUrl).put("token", token)
            .put("id", account.id).put("email", account.email).put("name", account.name)
            .put("legacy_import_allowed", account.legacyImportAllowed)
            .toString().toByteArray(Charsets.UTF_8)
    )

    companion object {
        fun fromSaved(value: String): AccountSession? = runCatching {
            val data = JSONObject(String(Base64.getUrlDecoder().decode(value), Charsets.UTF_8))
            AccountSession(normalizeAccountUrl(data.getString("base_url")), data.getString("token"), TokyoAccount.fromJson(data))
        }.getOrNull()
    }
}

data class LoginConfig(val googleClientId: String, val browserEnabled: Boolean)
data class LoginAttempt(val id: String, val nonce: String, val browserUrl: String, val verifier: String)
data class LoginResult(val status: String, val session: AccountSession?)
data class ProviderStatus(val modelConfigured: Boolean, val modelBaseUrl: String, val novelAiConfigured: Boolean)
class AccountHttpException(val status: Int, message: String) : IOException(message)

data class SyncKey(val scope: String, val key: String)
data class SyncRecord(val key: SyncKey, val value: String?, val revision: Long) {
    companion object {
        fun fromJson(obj: JSONObject) = SyncRecord(
            SyncKey(obj.getString("scope"), obj.getString("key")),
            if (obj.isNull("value")) null else obj.getString("value"),
            obj.getLong("revision"),
        )
    }
}
data class SyncReply(val conflict: Boolean, val record: SyncRecord?)

fun normalizeAccountUrl(raw: String): String {
    val url = raw.trim().toHttpUrlOrNull() ?: throw IOException("登录服务配置无效")
    if (url.username.isNotEmpty() || url.password.isNotEmpty() || url.query != null || url.fragment != null) {
        throw IOException("登录服务配置无效")
    }
    if (!url.isHttps) throw IOException("登录服务配置无效")
    return url.toString().trimEnd('/')
}

class AccountClient(val baseUrl: String, private val sessionToken: String? = null) {
    private val mediaType = "application/json; charset=utf-8".toMediaType()
    private val http = OkHttpClient.Builder()
        .connectTimeout(5, TimeUnit.SECONDS)
        .callTimeout(18, TimeUnit.SECONDS)
        .followRedirects(false)
        .followSslRedirects(false)
        .retryOnConnectionFailure(false)
        .build()

    suspend fun config(): LoginConfig? {
        val (status, json) = request("GET", "/api/auth/config", allow = setOf(401, 404))
        if (status != 200 || json.optString("mode") != "accounts") return null
        return LoginConfig(json.getString("google_client_id"), json.optBoolean("browser_enabled"))
    }

    suspend fun begin(): LoginAttempt {
        val verifier = base64.encodeToString(ByteArray(32).also(random::nextBytes))
        val challenge = base64.encodeToString(MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray(Charsets.US_ASCII)))
        val (_, json) = request("POST", "/api/auth/start", JSONObject().put("challenge", challenge))
        val browserUrl = json.optString("browser_url")
        if (browserUrl.isNotEmpty()) {
            val url = browserUrl.toHttpUrlOrNull()
            val expected = baseUrl.toHttpUrlOrNull() ?: throw IOException("服务器地址无效")
            val path = expected.encodedPath.trimEnd('/') + "/auth/google/start"
            if (url == null || url.scheme != expected.scheme || url.host != expected.host || url.port != expected.port ||
                url.username.isNotEmpty() || url.password.isNotEmpty() || url.encodedPath != path
            ) throw IOException("服务器返回了无效的登录地址")
        }
        return LoginAttempt(json.getString("id"), json.getString("nonce"), browserUrl, verifier)
    }

    suspend fun poll(attempt: LoginAttempt): LoginResult = loginResult(
        request("POST", "/api/auth/poll", attempt.proof()).second
    )

    suspend fun finishAndroid(attempt: LoginAttempt, token: String): LoginResult = loginResult(
        request("POST", "/api/auth/android", attempt.proof().put("id_token", token)).second
    )

    suspend fun account(): TokyoAccount = TokyoAccount.fromJson(request("GET", "/api/auth/me").second.getJSONObject("account"))

    suspend fun signout() {
        request("POST", "/api/auth/signout", allow = setOf(401))
    }

    suspend fun loadProviders(): ProviderStatus = providers(request("GET", "/api/providers").second)

    suspend fun saveModel(url: String, key: String): ProviderStatus {
        val data = JSONObject().put("base_url", url.trim())
        if (key.isNotBlank()) data.put("api_key", key.trim())
        return providers(request("PUT", "/api/providers/model", data).second)
    }

    suspend fun saveNovelAi(key: String): ProviderStatus =
        providers(request("PUT", "/api/providers/novelai", JSONObject().put("token", key.trim())).second)

    suspend fun syncRecords(): List<SyncRecord> {
        val items = request("GET", "/api/sync").second.getJSONArray("records")
        return List(items.length()) { SyncRecord.fromJson(items.getJSONObject(it)) }
    }

    suspend fun syncRecord(key: SyncKey, value: String?, revision: Long): SyncReply {
        val payload = JSONObject().put("scope", key.scope).put("key", key.key)
            .put("value", value ?: JSONObject.NULL).put("base_revision", revision)
        val (status, json) = request("PUT", "/api/sync", payload, allow = setOf(409))
        return SyncReply(status == 409, json.optJSONObject("record")?.let(SyncRecord::fromJson))
    }

    private fun LoginAttempt.proof(): JSONObject = JSONObject().put("id", id).put("verifier", verifier)

    private fun providers(json: JSONObject): ProviderStatus {
        val model = json.getJSONObject("model")
        return ProviderStatus(model.optBoolean("configured"), model.optString("base_url"),
            json.getJSONObject("novelai").optBoolean("configured"))
    }

    private fun loginResult(json: JSONObject): LoginResult {
        val state = json.getString("status")
        val session = if (state == "ready") AccountSession(
            baseUrl, json.getString("token"), TokyoAccount.fromJson(json.getJSONObject("account"))
        ) else null
        return LoginResult(state, session)
    }

    private suspend fun request(
        method: String,
        endpoint: String,
        body: JSONObject? = null,
        allow: Set<Int> = emptySet(),
    ): Pair<Int, JSONObject> = withContext(Dispatchers.IO) {
        val request = Request.Builder().url(baseUrl + endpoint).header("Accept", "application/json")
        if (sessionToken != null) request.header("Authorization", "Bearer $sessionToken")
        val data = body?.toString() ?: "{}"
        request.method(method, if (method == "POST" || method == "PUT") data.toRequestBody(mediaType) else null)
        http.newCall(request.build()).execute().use { response ->
            val json = runCatching { JSONObject(response.body?.string().orEmpty()) }.getOrDefault(JSONObject())
            if (!response.isSuccessful && response.code !in allow) {
                throw AccountHttpException(response.code, json.optString("error").ifBlank { "服务请求失败（HTTP ${response.code}）" })
            }
            response.code to json
        }
    }
}

class AccountWorkspace(private val parent: ClientPlatform, private val session: AccountSession) : ClientPlatform by parent {
    private val prefix = "workspace:${session.account.id}:${base64.encodeToString(session.baseUrl.toByteArray())}:"
    override val defaultBaseUrl: String get() = session.baseUrl
    override fun getPreference(key: String) = parent.getPreference(prefix + key)
    override fun getIntPreference(key: String, default: Int) = parent.getIntPreference(prefix + key, default)
    override fun updatePreferences(vararg changes: Pair<String, Any?>) =
        parent.updatePreferences(*changes.map { (key, value) -> prefix + key to value }.toTypedArray())
    override fun loadToken(): String = session.token
    override fun saveToken(token: String) {
        check(token == session.token) { "请在账号设置中管理登录" }
    }
}
