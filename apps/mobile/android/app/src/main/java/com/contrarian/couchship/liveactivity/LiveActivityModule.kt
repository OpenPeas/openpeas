// The Android ongoing-notification module for JS, with the same name as on iOS, PPLiveActivity (src/liveactivity/liveActivity.ts uses the same calls on both sides).
package com.contrarian.couchship.liveactivity

import android.os.Handler
import android.os.Looper
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.WritableMap
import com.facebook.react.modules.core.DeviceEventManagerModule
import org.json.JSONObject
import java.util.UUID

class LiveActivityModule(private val ctx: ReactApplicationContext) : ReactContextBaseJavaModule(ctx) {
  override fun getName() = "PPLiveActivity"

  init {
    instance = this
  }

  private var listeners = 0

  @ReactMethod fun addListener(name: String) { listeners += 1 }
  @ReactMethod fun removeListeners(count: Double) { listeners = maxOf(0, listeners - count.toInt()) }

  fun emit(name: String, body: WritableMap): Boolean {
    if (listeners <= 0 || !ctx.hasActiveReactInstance()) return false
    ctx.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java).emit(name, body)
    return true
  }

  @ReactMethod
  fun support(p: Promise) {
    val m = Arguments.createMap()
    m.putBoolean("supported", true) // ongoing notifications work on every Android version
    m.putBoolean("enabled", androidx.core.app.NotificationManagerCompat.from(ctx).areNotificationsEnabled())
    p.resolve(m)
  }

  @ReactMethod
  fun setEnabled(on: Boolean, p: Promise) {
    enabled = on
    if (!on) LiveActivityNotification.cancel(ctx)
    p.resolve(null)
  }

  @ReactMethod
  fun sync(json: String?, p: Promise) {
    try {
      if (json == null || !enabled) LiveActivityNotification.cancel(ctx) else LiveActivityNotification.show(ctx, JSONObject(json))
      p.resolve(null)
    } catch (e: Exception) {
      p.reject("bad_state", e)
    }
  }

  /** Android has no Dynamic Island push token: the ongoing notification uses the normal push channel (FCM, not wired up yet) */
  @ReactMethod fun refreshTokens(p: Promise) = p.resolve(null)

  /** Background JS service (LiveActivityHeadlessService): this round of answers is done (nothing left waiting), it can let go */
  @ReactMethod
  fun pendingCount(p: Promise) = p.resolve(waiting.size)

  @ReactMethod
  fun answerReceived(req: String, ok: Boolean) {
    Handler(Looper.getMainLooper()).post { waiting.remove(req)?.invoke(ok) }
  }

  @ReactMethod
  fun takePendingAnswers(p: Promise) {
    val arr = Arguments.createArray()
    for (e in early) arr.pushMap(Arguments.makeNativeMap(e))
    early.clear()
    p.resolve(arr)
  }

  @ReactMethod fun environment(p: Promise) = p.resolve("fcm")

  companion object {
    @Volatile var instance: LiveActivityModule? = null
    @Volatile var enabled = true
    val waiting = HashMap<String, (Boolean) -> Unit>()
    val early = mutableListOf<Map<String, Any>>()

    /**
     * "Allow" or an option tapped on the notification (LiveActivityReceiver): hand it to JS.
     * If JS is running, wait at most 12 seconds; if JS did not start (tapped after the process was killed), start the background JS service and wait at most 25 seconds [untested: how long it takes on a real device].
     */
    fun answer(ctx: android.content.Context, pcId: String, card: String, choice: String, label: String, done: (Boolean) -> Unit) {
      val req = UUID.randomUUID().toString()
      val body = mapOf("pc_id" to pcId, "card" to card, "choice" to choice, "label" to label, "req" to req)
      val main = Handler(Looper.getMainLooper())
      main.post {
        var finished = false
        val finish: (Boolean) -> Unit = { ok ->
          if (!finished) {
            finished = true
            waiting.remove(req)
            early.removeAll { it["req"] == req } // do not keep timed-out ones to resend later
            done(ok)
          }
        }
        waiting[req] = finish
        val m = instance
        var cold = false
        if (m == null || !m.emit("answer", Arguments.makeNativeMap(body))) {
          cold = true
          early.add(body)
          LiveActivityHeadlessService.start(ctx)
        }
        main.postDelayed({ finish(false) }, if (cold) 25_000L else 12_000L)
      }
    }
  }
}
