package com.contrarian.couchship.signin

// The native step of Google sign-in (JS side is src/services/signIn.ts): the system Credential Manager,
// the "Sign in with Google" button flow (GetSignInWithGoogleOption); it gets an id_token and hands it to JS, which sends it to the account service POST /v1/auth/google.
// Required config: cs_google_server_client_id in res/values/couchship_config.xml (the "Web application" client ID in Google Cloud;
// it is the audience of the id_token, and the account service's GOOGLE_CLIENT_IDS must list it); also, in the same Google Cloud project, create an Android-type client for this package name and signing fingerprint.
// The first Android release does not offer Apple sign-in (see visibleProviders in idp.ts).
import android.os.CancellationSignal
import androidx.core.content.ContextCompat
import androidx.credentials.CredentialManager
import androidx.credentials.CredentialManagerCallback
import androidx.credentials.CustomCredential
import androidx.credentials.GetCredentialRequest
import androidx.credentials.GetCredentialResponse
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialException
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.uimanager.ViewManager
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential

class SignInModule(private val ctx: ReactApplicationContext) : ReactContextBaseJavaModule(ctx) {
  override fun getName() = "PPSignIn"

  private fun serverClientId(): String {
    val id = ctx.resources.getIdentifier("cs_google_server_client_id", "string", ctx.packageName)
    return if (id == 0) "" else ctx.getString(id).trim()
  }

  override fun getConstants(): MutableMap<String, Any> = mutableMapOf("googleServerClientId" to serverClientId())

  @ReactMethod
  fun google(promise: Promise) = start(null, promise)

  // With a nonce: JS has already computed the sha256 hex, and Google writes it into the id_token nonce unchanged
  @ReactMethod
  fun googleNonce(nonce: String, promise: Promise) = start(nonce, promise)

  private fun start(nonce: String?, promise: Promise) {
    val activity = ctx.currentActivity
    val clientId = serverClientId()
    if (activity == null || clientId.isEmpty()) {
      promise.reject("failed", if (activity == null) "no activity" else "not configured")
      return
    }
    val option = GetSignInWithGoogleOption.Builder(clientId).apply { if (nonce != null) setNonce(nonce) }.build()
    val request = GetCredentialRequest.Builder().addCredentialOption(option).build()
    CredentialManager.create(activity).getCredentialAsync(
      activity,
      request,
      CancellationSignal(),
      ContextCompat.getMainExecutor(activity),
      object : CredentialManagerCallback<GetCredentialResponse, GetCredentialException> {
        override fun onResult(result: GetCredentialResponse) {
          val c = result.credential
          if (c is CustomCredential && c.type == GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL) {
            val token = GoogleIdTokenCredential.createFrom(c.data).idToken
            promise.resolve(Arguments.createMap().apply { putString("id_token", token) })
          } else {
            promise.reject("failed", "unexpected credential ${c.type}")
          }
        }

        override fun onError(e: GetCredentialException) {
          promise.reject(if (e is GetCredentialCancellationException) "cancelled" else "failed", e.type)
        }
      },
    )
  }
}

class SignInPackage : ReactPackage {
  override fun createNativeModules(ctx: ReactApplicationContext): List<NativeModule> = listOf(SignInModule(ctx))
  override fun createViewManagers(ctx: ReactApplicationContext): List<ViewManager<*, *>> = emptyList()
}
