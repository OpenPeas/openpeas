// When "Allow" or an option is tapped on the ongoing notification and the app process has already been killed by the system: run JS in the background (no UI) so the answer is sent the same way Pane sends it (encryption, confirmation, resend).
// Uses React Native's built-in background task (HeadlessJsTaskService); on the JS side index.js registers PPLiveActivityAnswer (src/liveactivity/headless.ts).
// Android 8+ does not let apps start services freely in the background; the system allows it for the few seconds after a notification button tap. [Untested]
package com.contrarian.couchship.liveactivity

import android.content.Context
import android.content.Intent
import com.facebook.react.HeadlessJsTaskService
import com.facebook.react.bridge.Arguments
import com.facebook.react.jstasks.HeadlessJsTaskConfig

class LiveActivityHeadlessService : HeadlessJsTaskService() {
  override fun getTaskConfig(intent: Intent?): HeadlessJsTaskConfig =
    // Runs at most 30 seconds (native cold start waits at most 25 seconds); also allowed to run while the app is open (this service would not actually start then)
    HeadlessJsTaskConfig("PPLiveActivityAnswer", Arguments.createMap(), 30_000, true)

  companion object {
    fun start(ctx: Context) {
      try {
        HeadlessJsTaskService.acquireWakeLockNow(ctx)
        ctx.startService(Intent(ctx, LiveActivityHeadlessService::class.java))
      } catch (e: Exception) {
        // The system refuses to start it (background restriction): the answer stays in early, and after the timeout "not delivered" is written
      }
    }
  }
}
