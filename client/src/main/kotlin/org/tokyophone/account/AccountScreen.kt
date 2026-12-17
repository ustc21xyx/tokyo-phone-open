package org.tokyophone.account

import androidx.compose.foundation.clickable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ChevronLeft
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.sp
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.tokyophone.TokyoPhoneApp
import org.tokyophone.data.ApiClient
import org.tokyophone.platform.BackHandler
import org.tokyophone.platform.ClientPlatform

typealias NativeGoogleSignIn = suspend (clientId: String, nonce: String) -> String?

private class ActiveAccount(platform: ClientPlatform, val session: AccountSession) {
    val client = AccountClient(session.baseUrl, session.token)
    val workspace = AccountWorkspace(platform, session)
    private lateinit var queue: AccountSync
    val api = ApiClient(workspace, accountMode = true) { key, value -> queue.edit(key, value) }
    val sync = AccountSync(workspace, client, api::applySyncedValue).also { queue = it }

    init { sync.restoreLocal() }
}

@Composable
fun AccountAwareApp(
    platform: ClientPlatform,
    nativeGoogleSignIn: NativeGoogleSignIn? = null,
) {
    val scope = rememberCoroutineScope()
    var session by remember { mutableStateOf<AccountSession?>(null) }
    val selfHosted = platform.defaultBaseUrl.isBlank()
    var address by remember(platform) { mutableStateOf(platform.defaultBaseUrl) }
    val publicBaseUrl = remember(address) {
        runCatching { normalizeAccountUrl(address) }.getOrNull()
    }
    var initialized by remember { mutableStateOf(false) }
    var panel by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf("") }
    var loginJob by remember { mutableStateOf<Job?>(null) }
    val active = remember(session) { session?.let { ActiveAccount(platform, it) } }

    suspend fun clearSession() {
        try {
            withContext(Dispatchers.IO) { platform.saveAccountSession("") }
        } finally {
            session = null
            panel = true
        }
    }

    LaunchedEffect(platform) {
        val saved = withContext(Dispatchers.IO) { runCatching { platform.loadAccountSession() }.getOrDefault("") }
        val restored = AccountSession.fromSaved(saved)?.takeIf { selfHosted || it.baseUrl == publicBaseUrl }
        if (restored != null) {
            if (selfHosted) address = restored.baseUrl
            try {
                val verified = AccountClient(restored.baseUrl, restored.token).account()
                session = restored.copy(account = verified)
            } catch (failure: AccountHttpException) {
                if (failure.status == 401) clearSession()
                else session = restored
            } catch (_: java.io.IOException) {
                session = restored
            }
        }
        initialized = true
    }

    DisposableEffect(active) {
        onDispose { active?.api?.appScope?.cancel() }
    }
    LaunchedEffect(active) {
        if (active == null) return@LaunchedEffect
        while (true) {
            try {
                active.sync.synchronize()
            } catch (failure: AccountHttpException) {
                if (failure.status == 401 && session == active.session) {
                    runCatching { clearSession() }
                    message = "登录已过期，请重新登录"
                    break
                }
            } catch (_: java.io.IOException) {
                // Keep local edits in the persisted outbox until connectivity returns.
            }
            delay(6000)
        }
    }

    fun signIn() {
        if (loginJob?.isActive == true) return
        val base = publicBaseUrl ?: run {
            message = "登录服务暂未配置"
            return
        }
        message = "正在连接…"
        loginJob = scope.launch {
            try {
                val client = AccountClient(base)
                val config = client.config() ?: error("Google 登录暂不可用")
                val attempt = client.begin()
                val googleToken = nativeGoogleSignIn?.invoke(config.googleClientId, attempt.nonce)
                val result = if (googleToken != null) {
                    client.finishAndroid(attempt, googleToken)
                } else {
                    if (!config.browserEnabled || attempt.browserUrl.isBlank()) error("服务器暂未启用浏览器登录")
                    platform.openBrowser(attempt.browserUrl)
                    message = "请在浏览器完成 Google 登录，然后回到应用"
                    var response = client.poll(attempt)
                    var remaining = 290
                    while (response.status == "pending" && remaining-- > 0) {
                        delay(2000)
                        response = client.poll(attempt)
                    }
                    response
                }
                val signedIn = result.session ?: error(
                    if (result.status == "denied") "Google 验证未完成，请重新登录" else "登录已过期，请重试"
                )
                try {
                    withContext(Dispatchers.IO) { platform.saveAccountSession(signedIn.savedValue()) }
                } catch (failure: Exception) {
                    runCatching { AccountClient(signedIn.baseUrl, signedIn.token).signout() }
                    throw failure
                }
                session = signedIn
                panel = true
                message = ""
            } catch (cancelled: CancellationException) {
                message = ""
                throw cancelled
            } catch (failure: Exception) {
                message = when (failure) {
                    is AccountHttpException -> "登录服务暂不可用，请稍后重试"
                    is java.io.IOException -> "暂时无法连接，请稍后重试"
                    else -> failure.message ?: "登录未完成"
                }
            } finally {
                loginJob = null
            }
        }
    }

    if (!initialized) {
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
        return
    }
    val currentApi = active?.api
    Box(Modifier.fillMaxSize()) {
        if (currentApi != null) {
            key(currentApi) {
                TokyoPhoneApp(currentApi, onAccountSettings = { panel = true })
            }
        }
        if (panel || currentApi == null) {
            BackHandler(enabled = currentApi != null) { panel = false }
            when (val current = active) {
                null -> LoginPage(
                    configured = publicBaseUrl != null,
                    address = address.takeIf { selfHosted },
                    onAddressChange = { address = it; message = "" },
                    message = message,
                    busy = loginJob?.isActive == true,
                    onLogin = { signIn() },
                    onCancel = { loginJob?.cancel() },
                )
                else -> AccountSettingsPage(
                    active = current,
                    legacy = platform,
                    onBack = { panel = false },
                    onSignout = {
                        if (loginJob?.isActive != true) {
                            loginJob = scope.launch {
                                val revoked = runCatching { current.client.signout() }.isSuccess
                                try {
                                    clearSession()
                                    message = if (revoked) "已退出登录" else "已退出本机登录，服务端会话将在到期后失效"
                                } catch (failure: Exception) {
                                    message = failure.message ?: "退出未完成"
                                }
                            }
                        }
                    },
                    message = message,
                )
            }
        }
    }
}

@Composable
private fun LoginPage(
    configured: Boolean,
    address: String?,
    onAddressChange: (String) -> Unit,
    message: String,
    busy: Boolean,
    onLogin: () -> Unit,
    onCancel: () -> Unit,
) {
    Column(
        Modifier.fillMaxSize().background(Color.Black)
            .statusBarsPadding().navigationBarsPadding().imePadding().padding(horizontal = 28.dp, vertical = 24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Spacer(Modifier.weight(1f))
        Text("Tokyo Phone Open", color = Color.White, fontSize = 30.sp, fontWeight = FontWeight.Bold)
        Text(
            "首次使用 Google 登录时将自动创建账号",
            color = Color(0xFF8E8E93),
            fontSize = 15.sp,
            textAlign = TextAlign.Center,
            modifier = Modifier.padding(top = 8.dp),
        )
        Spacer(Modifier.weight(1f))
        if (address != null) {
            OutlinedTextField(
                value = address,
                onValueChange = onAddressChange,
                enabled = !busy,
                singleLine = true,
                label = { Text("服务器地址") },
                placeholder = { Text("https://phone.example.org", color = Color.LightGray) },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
                colors = OutlinedTextFieldDefaults.colors(
                    focusedTextColor = Color.White, unfocusedTextColor = Color.White,
                    focusedLabelColor = Color.White, unfocusedLabelColor = Color.LightGray,
                    focusedBorderColor = Color.White, unfocusedBorderColor = Color.Gray,
                    disabledTextColor = Color.LightGray, cursorColor = Color.White,
                ),
                modifier = Modifier.fillMaxWidth().padding(bottom = 12.dp),
            )
        }
        val note = message.ifBlank {
            when {
                address == null -> if (configured) "" else "登录服务暂未配置"
                address.isNotBlank() && !configured -> "请输入有效的 HTTPS 地址"
                else -> "请只连接你信任的服务器。聊天记录和模型凭据会保存在该服务器上。"
            }
        }
        if (note.isNotBlank()) {
            Text(note, color = Color(0xFFC7C7CC), fontSize = 14.sp, textAlign = TextAlign.Center, modifier = Modifier.padding(bottom = 14.dp))
        }
        if (busy) {
            CircularProgressIndicator(color = Color.White, strokeWidth = 2.dp, modifier = Modifier.size(24.dp))
            TextButton(onClick = onCancel, modifier = Modifier.padding(top = 8.dp)) { Text("取消登录") }
        } else {
            Button(
                onClick = onLogin,
                enabled = configured,
                colors = ButtonDefaults.buttonColors(containerColor = Color.White, contentColor = Color.Black),
                shape = RoundedCornerShape(14.dp),
                modifier = Modifier.fillMaxWidth().height(52.dp),
            ) { Text("使用 Google 登录", fontSize = 17.sp, fontWeight = FontWeight.SemiBold) }
        }
    }
}

@Composable
private fun AccountSettingsPage(
    active: ActiveAccount,
    legacy: ClientPlatform,
    onBack: () -> Unit,
    onSignout: () -> Unit,
    message: String,
) {
    val scope = rememberCoroutineScope()
    val conflicts by active.sync.conflicts.collectAsState()
    var providers by remember(active) { mutableStateOf<ProviderStatus?>(null) }
    var base by remember(active) { mutableStateOf("") }
    var modelKey by remember(active) { mutableStateOf("") }
    var novelKey by remember(active) { mutableStateOf("") }
    var status by remember(active) { mutableStateOf("") }
    var pending by remember(active) { mutableStateOf(false) }

    fun submit(action: suspend () -> Unit) {
        if (pending) return
        pending = true
        scope.launch {
            try {
                action()
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
                status = failure.message ?: "操作未完成"
            } finally {
                pending = false
            }
        }
    }

    LaunchedEffect(active) {
        try {
            val stored = active.client.loadProviders()
            base = stored.modelBaseUrl
            providers = stored
        } catch (failure: java.io.IOException) {
            status = failure.message ?: "暂时无法读取配置"
        }
    }

    Column(
        Modifier.fillMaxSize().background(Color.Black)
            .statusBarsPadding().navigationBarsPadding().imePadding().verticalScroll(rememberScrollState())
            .padding(horizontal = 16.dp),
        verticalArrangement = Arrangement.spacedBy(22.dp),
    ) {
        Column {
            Row(
                Modifier.height(48.dp).clip(RoundedCornerShape(10.dp)).clickable(onClick = onBack).padding(end = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(Icons.Default.ChevronLeft, contentDescription = null, tint = Color(0xFF0A84FF), modifier = Modifier.size(30.dp))
                Text("返回", color = Color(0xFF0A84FF), fontSize = 17.sp)
            }
            Text("账号与同步", color = Color.White, fontSize = 34.sp, fontWeight = FontWeight.Bold)
        }
        if (message.isNotBlank() || status.isNotBlank()) {
            Text(message.ifBlank { status }, color = Color(0xFF64D2FF), fontSize = 14.sp)
        }
        AccountGroup {
            Text(active.session.account.email, color = Color.White, fontSize = 17.sp)
            AccountRow("退出登录", color = Color(0xFFFF453A), enabled = !pending, onClick = onSignout)
        }
        AccountGroup("模型接口", if (providers?.modelConfigured == true) "已配置，更换地址时需要重新填写 API Key" else "") {
            AccountInput("OpenAI 兼容 API Base URL", base) { base = it }
            AccountInput("API Key", modelKey, secret = true) { modelKey = it }
            AccountRow("保存模型接口", enabled = !pending && base.isNotBlank()) {
                submit {
                    providers = active.client.saveModel(base, modelKey)
                    modelKey = ""
                    status = "模型 API 已保存。可在设置中选择模型"
                }
            }
            AccountRow("测试模型接口连通性", enabled = !pending && providers?.modelConfigured == true) {
                submit {
                    val info = active.api.testModelConnection()
                    status = "模型接口已连通（${info.latencyMs}ms，共 ${info.modelCount} 个可用模型）"
                }
            }
        }
        AccountGroup("NovelAI", if (providers?.novelAiConfigured == true) "已配置" else "") {
            AccountInput("NovelAI Token", novelKey, secret = true) { novelKey = it }
            AccountRow("保存 NovelAI Token", enabled = !pending && novelKey.isNotBlank()) {
                submit {
                    providers = active.client.saveNovelAi(novelKey)
                    novelKey = ""
                    status = "NovelAI Token 已保存"
                }
            }
        }
        AccountGroup("云端同步") {
            AccountRow("立即同步", enabled = !pending) {
                submit {
                    active.sync.synchronize()
                    status = "同步完成"
                }
            }
            if (active.session.account.legacyImportAllowed) {
                AccountRow("把本机旧草稿导入当前账号", enabled = !pending) {
                    submit {
                        active.sync.synchronize()
                        val count = active.sync.importLegacy(legacy)
                        active.sync.synchronize()
                        status = if (count > 0) "已导入 $count 项本机草稿和会话位置" else "没有可导入的新草稿或会话位置"
                    }
                }
            }
        }
        for (conflict in conflicts) {
            AccountGroup(if (conflict.key.scope == "resume") "会话位置有两个版本" else "草稿有两个版本") {
                Text("本机　${conflict.local.orEmpty()}", color = Color.White, fontSize = 14.sp, maxLines = 3, overflow = TextOverflow.Ellipsis)
                Text("云端　${conflict.cloud.orEmpty()}", color = Color.White, fontSize = 14.sp, maxLines = 3, overflow = TextOverflow.Ellipsis)
                AccountRow("保留本机") { active.sync.resolve(conflict.key, true) }
                AccountRow("使用云端") { active.sync.resolve(conflict.key, false) }
            }
        }
        Spacer(Modifier.height(8.dp))
    }
}

@Composable
private fun AccountGroup(title: String = "", footer: String = "", content: @Composable ColumnScope.() -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        if (title.isNotBlank()) Text(title, color = Color(0xFF8E8E93), fontSize = 13.sp, modifier = Modifier.padding(start = 12.dp))
        Column(
            Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(Color(0xFF1C1C1E)).padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
            content = content,
        )
        if (footer.isNotBlank()) Text(footer, color = Color(0xFF8E8E93), fontSize = 12.sp, modifier = Modifier.padding(start = 12.dp))
    }
}

@Composable
private fun AccountRow(
    label: String,
    color: Color = Color(0xFF0A84FF),
    enabled: Boolean = true,
    onClick: () -> Unit,
) {
    Text(
        label,
        color = if (enabled) color else Color(0xFF636366),
        fontSize = 17.sp,
        modifier = Modifier.fillMaxWidth().clickable(enabled = enabled, onClick = onClick).padding(vertical = 4.dp),
    )
}

@Composable
private fun AccountInput(label: String, value: String, secret: Boolean = false, update: (String) -> Unit) {
    OutlinedTextField(
        value = value, onValueChange = update, singleLine = true, label = { Text(label) },
        visualTransformation = if (secret) PasswordVisualTransformation() else VisualTransformation.None,
        keyboardOptions = KeyboardOptions(keyboardType = if (secret) KeyboardType.Password else KeyboardType.Uri),
        shape = RoundedCornerShape(10.dp),
        modifier = Modifier.fillMaxWidth(),
    )
}
