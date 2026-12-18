// Updates while the app is in the background; called PPBackground in JS, same as iOS (src/background/refresh.ts).
package com.contrarian.couchship.background

import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

class BackgroundModule(private val ctx: ReactApplicationContext) : ReactContextBaseJavaModule(ctx) {
  override fun getName() = "PPBackground"

  /** Left the app. on: signed in and connected to the computer: stay connected a bit longer and schedule a fetch every so often; if not signed in, cancel */
  @ReactMethod
  fun leave(on: Boolean) {
    RefreshJob.schedule(ctx.applicationContext, on)
    if (on) LingerService.start(ctx.applicationContext)
  }
}
