package org.tokyophone

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.credentials.CredentialManager
import androidx.credentials.CustomCredential
import androidx.credentials.GetCredentialRequest
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialException
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential
import org.tokyophone.account.AccountAwareApp
import org.tokyophone.platform.AndroidPlatform
import org.tokyophone.ui.theme.TokyoPhoneTheme

class MainActivity : ComponentActivity() {
    private val platform by lazy { AndroidPlatform(applicationContext, BuildConfig.DEFAULT_BASE_URL) }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.dark(android.graphics.Color.TRANSPARENT),
            navigationBarStyle = SystemBarStyle.dark(android.graphics.Color.TRANSPARENT),
        )
        setContent {
            TokyoPhoneTheme { AccountAwareApp(platform, ::googleIdToken) }
        }
    }

    override fun onStart() {
        super.onStart()
        platform.setForeground(true)
    }

    override fun onStop() {
        platform.setForeground(false)
        super.onStop()
    }
    private suspend fun googleIdToken(clientId: String, nonce: String): String? {
        val option = GetSignInWithGoogleOption.Builder(clientId).setNonce(nonce).build()
        val request = GetCredentialRequest.Builder().addCredentialOption(option).build()
        try {
            val result = CredentialManager.create(this).getCredential(this, request).credential
            if (result is CustomCredential && result.type == GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL) {
                return GoogleIdTokenCredential.createFrom(result.data).idToken
            }
        } catch (cancelled: GetCredentialCancellationException) {
            throw IllegalStateException("Google 登录已取消", cancelled)
        } catch (_: GetCredentialException) {
            // Devices without a usable Google credential provider can use the system browser.
        }
        return null
    }
}
