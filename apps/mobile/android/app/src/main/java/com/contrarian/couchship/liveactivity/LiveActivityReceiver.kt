// "Allow" or an option tapped on the ongoing notification: first change the notification to "Sending", then hand it to JS to send as Pane's answer.
// If the app process was killed: start LiveActivityHeadlessService to run JS in the background (no UI). With no result, write "Not delivered to the computer, you can tap again" and bring the buttons back.
// A broadcast receiver may take at most 9 seconds; on a cold start the later wait is carried by the background JS service keeping the process alive.
package com.contrarian.couchship.liveactivity

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

class LiveActivityReceiver : BroadcastReceiver() {
  override fun onReceive(ctx: Context, intent: Intent) {
    if (intent.action != LiveActivityNotification.ACTION_ANSWER) return
    val pcId = intent.getStringExtra("pc_id") ?: ""
    val card = intent.getStringExtra("card") ?: return
    val choice = intent.getStringExtra("choice") ?: return
    val label = intent.getStringExtra("label") ?: choice
    val app = ctx.applicationContext
    // Do not answer while the screen is locked: setAuthenticationRequired exists only from Android 12, minSdk is 24; after the process was killed the lock screen may still hold an old notification with buttons.
    // Check again here: if locked, replace the notification with the count-only version with only an "Open" button, and send nothing.
    if (LiveActivityNotification.isLocked(app)) {
      LiveActivityNotification.last(app)?.let { LiveActivityNotification.show(app, it) }
      return
    }
    val pending = goAsync()
    val last = LiveActivityNotification.last(app)
    if (last != null) {
      val tpl = last.optJSONObject("android")?.optString("sendingTpl") ?: ""
      LiveActivityNotification.show(app, last, tpl.replace("{choice}", label) to false)
    }
    var released = false
    val release = {
      if (!released) {
        released = true
        pending.finish()
      }
    }
    android.os.Handler(android.os.Looper.getMainLooper()).postDelayed(release, 9000)
    LiveActivityModule.answer(app, pcId, card, choice, label) { ok ->
      if (!ok) {
        val now = LiveActivityNotification.last(app)
        if (now != null) LiveActivityNotification.show(app, now, (now.optJSONObject("android")?.optString("failedText") ?: "") to true)
      }
      release()
    }
  }
}
