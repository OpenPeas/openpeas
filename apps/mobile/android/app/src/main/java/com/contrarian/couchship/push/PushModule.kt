// The Android push (FCM) module for JS, with the same name as on iOS, PPPush (src/push/push.ts uses the same calls on both sides):
// registerRemote / lastToken get the FCM token, environment is fixed at "fcm", takeOpened gets the pp carried by the push tapped on cold start,
// events: token (token changed), opened (a push tapped while the app is open).
// Without google-services.json (the Firebase project not created yet) FirebaseApp is not initialized and getting a token fails; lastToken returns an error and does not register, and the app works as usual.
package com.contrarian.couchship.push

import android.content.Intent
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import org.json.JSONObject

class PushModule(private val ctx: ReactApplicationContext) : ReactContextBaseJavaModule(ctx) {
  override fun getName() = "PPPush"

  init {
    instance = this
  }

  private var listeners = 0
  @ReactMethod fun addListener(name: String) { listeners += 1 }
  @ReactMethod fun removeListeners(count: Double) { listeners = maxOf(0, listeners - count.toInt()) }

  fun emitToken(token: String) {
    lastToken = token
    if (listeners <= 0 || !ctx.hasActiveReactInstance()) return
    ctx.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java).emit("token", token)
  }

  fun emitOpened(pp: String) {
    if (listeners <= 0 || !ctx.hasActiveReactInstance()) {
      pendingOpened = pp
      return
    }
    ctx.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java).emit("opened", Arguments.fromBundle(bundleOf(pp)))
  }

  @ReactMethod
  fun environment(p: Promise) = p.resolve("fcm")

  /** Whose conversation is open in the foreground (JS people/native.ts setQuietPeer; null when in the background or no conversation is open): PushService does not show new messages from that person */
  @ReactMethod
  fun setQuietPeer(peer: String?) {
    quietPeer = peer?.takeIf { it.isNotEmpty() }
  }

  /** JS asks for the permission with PermissionsAndroid; this only requests the token and sends a token event when it gets one */
  @ReactMethod
  fun registerRemote() {
    fetchToken()
  }

  @ReactMethod
  fun lastToken(p: Promise) {
    val m = Arguments.createMap()
    if (FirebaseApp.getApps(ctx).isEmpty()) {
      m.putString("error", "no_firebase")
      p.resolve(m)
      return
    }
    FirebaseMessaging.getInstance().token.addOnCompleteListener { t ->
      if (t.isSuccessful && t.result != null) {
        lastToken = t.result
        m.putString("token", t.result)
      } else {
        m.putString("error", t.exception?.message ?: "fcm_failed")
      }
      p.resolve(m)
    }
  }

  @ReactMethod
  fun takeOpened(p: Promise) {
    val pp = pendingOpened
    pendingOpened = null
    p.resolve(if (pp == null) null else Arguments.fromBundle(bundleOf(pp)))
  }

  /** The "morning reminder" for today's suggestions: { id, at (milliseconds), title, body, pp }, shown at the set time (LocalReminder) */
  @ReactMethod
  fun scheduleLocal(o: ReadableMap, p: Promise) {
    val id = o.getString("id") ?: return p.resolve(null)
    val pp = if (o.hasKey("pp")) o.getMap("pp")?.toHashMap()?.let { JSONObject(it as Map<*, *>).toString() } else null
    LocalReminder.schedule(ctx, id, o.getDouble("at").toLong(), o.getString("title") ?: "CouchShip", o.getString("body") ?: "", pp)
    p.resolve(null)
  }

  @ReactMethod
  fun cancelLocal(id: String, p: Promise) {
    LocalReminder.cancel(ctx, id)
    p.resolve(null)
  }

  /**
   * The notifications still in the shade ("clear once handled"; same shape as iOS getDelivered).
   * Only those the app posted itself are recognized (PushService.show puts pp in extras when received in the foreground); ones the system
   * posted while the app was in the background cannot be read for pp and return pp = null, and JS leaves them alone.
   */
  @ReactMethod
  fun getDelivered(p: Promise) {
    val out = Arguments.createArray()
    try {
      val nm = ctx.getSystemService(android.app.NotificationManager::class.java)
      for (n in nm.activeNotifications) {
        val m = Arguments.createMap()
        m.putString("id", "${n.tag ?: ""}#${n.id}")
        m.putDouble("at", n.postTime.toDouble())
        val pp = n.notification.extras.getString(EXTRA_PP)
        val o = pp?.let { try { JSONObject(it) } catch (_: Exception) { null } }
        if (o == null) m.putNull("pp") else {
          val pm = Arguments.createMap()
          for (k in o.keys()) pm.putString(k, o.optString(k))
          m.putMap("pp", pm)
        }
        out.pushMap(m)
      }
    } catch (_: Exception) {
    }
    p.resolve(out)
  }

  /** Remove these items from the shade (id is the "tag#id" that getDelivered gave). */
  @ReactMethod
  fun removeDelivered(ids: com.facebook.react.bridge.ReadableArray, p: Promise) {
    val nm = androidx.core.app.NotificationManagerCompat.from(ctx)
    for (i in 0 until ids.size()) {
      val s = ids.getString(i) ?: continue
      val at = s.lastIndexOf('#')
      val id = s.substring(at + 1).toIntOrNull() ?: continue
      val tag = s.substring(0, maxOf(at, 0)).ifEmpty { null }
      nm.cancel(tag, id)
    }
    p.resolve(null)
  }

  private fun fetchToken() {
    if (FirebaseApp.getApps(ctx).isEmpty()) return
    FirebaseMessaging.getInstance().token.addOnSuccessListener { emitToken(it) }
  }

  companion object {
    @Volatile var instance: PushModule? = null
    @Volatile var lastToken: String? = null
    @Volatile var pendingOpened: String? = null
    @Volatile var quietPeer: String? = null

    /** The Activity opened by tapping a push (called from MainActivity onCreate / onNewIntent): hand anything carrying pp to JS */
    fun handleIntent(intent: Intent?) {
      val pp = intent?.getStringExtra(EXTRA_PP) ?: return
      intent.removeExtra(EXTRA_PP)
      val m = instance
      if (m != null) m.emitOpened(pp) else pendingOpened = pp
    }

    const val EXTRA_PP = "pp"

    private fun bundleOf(pp: String): android.os.Bundle {
      val b = android.os.Bundle()
      try {
        val o = JSONObject(pp)
        for (k in o.keys()) b.putString(k, o.optString(k))
      } catch (_: Exception) {
      }
      return b
    }
  }
}
