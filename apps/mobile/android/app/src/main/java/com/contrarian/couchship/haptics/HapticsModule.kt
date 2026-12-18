// Haptic feedback (the rules are in src/ui/feel.ts).
// Called PPHaptics in JS, same as iOS (haptic in src/ui/native.tsx), five kinds: select (chosen), done (decided), success (succeeded), warn (not allowed), error (failed).
// Uses the system's built-in haptics (View.performHapticFeedback): no vibration permission is needed, and it stays silent when the system "touch feedback" setting is off.
// This version has not been tried on a real device (there was no Android-capable build environment when it was written): which system haptic each of the five maps to was chosen from the docs, and the feel needs tuning on a real device.
package com.contrarian.couchship.haptics

import android.os.Build
import android.view.HapticFeedbackConstants
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.uimanager.ViewManager

class HapticsModule(private val ctx: ReactApplicationContext) : ReactContextBaseJavaModule(ctx) {
  override fun getName() = "PPHaptics"

  @ReactMethod
  fun play(kind: String) {
    val newer = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R // CONFIRM and REJECT exist only from Android 11
    val feel = when (kind) {
      "select" -> HapticFeedbackConstants.CLOCK_TICK
      "done" -> HapticFeedbackConstants.CONTEXT_CLICK
      "success" -> if (newer) HapticFeedbackConstants.CONFIRM else HapticFeedbackConstants.CONTEXT_CLICK
      "warn" -> HapticFeedbackConstants.LONG_PRESS
      "error" -> if (newer) HapticFeedbackConstants.REJECT else HapticFeedbackConstants.LONG_PRESS
      else -> return
    }
    UiThreadUtil.runOnUiThread {
      ctx.currentActivity?.window?.decorView?.performHapticFeedback(feel)
    }
  }
}

class HapticsPackage : ReactPackage {
  override fun createNativeModules(ctx: ReactApplicationContext): List<NativeModule> = listOf(HapticsModule(ctx))
  override fun createViewManagers(ctx: ReactApplicationContext): List<ViewManager<*, *>> = emptyList()
}
