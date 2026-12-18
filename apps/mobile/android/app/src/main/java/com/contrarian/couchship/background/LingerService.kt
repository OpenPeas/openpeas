// Right after leaving the app: start a background JS task (PPBackgroundRefresh, kind=linger) so JS stays connected for 25 more seconds and then disconnects (src/background/plan.ts).
// With no task running the system stops JS timers, and nobody would disconnect when the 25 seconds are up.
package com.contrarian.couchship.background

import android.content.Context
import android.content.Intent
import com.facebook.react.HeadlessJsTaskService
import com.facebook.react.bridge.Arguments
import com.facebook.react.jstasks.HeadlessJsTaskConfig

class LingerService : HeadlessJsTaskService() {
  override fun getTaskConfig(intent: Intent?): HeadlessJsTaskConfig? =
    // A redelivery after the system killed the process does not run: it is long past "just left"
    if (intent == null) null
    else HeadlessJsTaskConfig("PPBackgroundRefresh", Arguments.createMap().apply { putString("kind", "linger") }, 30_000, true)

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    super.onStartCommand(intent, flags, startId)
    return START_NOT_STICKY
  }

  companion object {
    fun start(ctx: Context) {
      try {
        ctx.startService(Intent(ctx, LingerService::class.java))
      } catch (e: Exception) {
        // The system refuses to start it: no extra connected time; the system drops the connection and it reconnects as usual on return to the foreground
      }
    }
  }
}
