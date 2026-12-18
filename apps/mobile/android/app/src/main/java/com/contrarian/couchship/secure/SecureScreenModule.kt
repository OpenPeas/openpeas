// Sensitive screens block screenshots and hide content in the recent-tasks view: turned on when the device page and the 6-digit verification screens are entered, off when leaving (src/ui/secureScreen.ts).
// Android only; iOS has no matching system switch, so JS does not call it there.
package com.contrarian.couchship.secure

import android.view.WindowManager
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.uimanager.ViewManager

class SecureScreenModule(private val ctx: ReactApplicationContext) : ReactContextBaseJavaModule(ctx) {
  override fun getName() = "PPSecureScreen"

  @ReactMethod
  fun setSecure(on: Boolean) {
    UiThreadUtil.runOnUiThread {
      val w = ctx.currentActivity?.window ?: return@runOnUiThread
      if (on) w.addFlags(WindowManager.LayoutParams.FLAG_SECURE) else w.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
    }
  }
}

class SecureScreenPackage : ReactPackage {
  override fun createNativeModules(ctx: ReactApplicationContext): List<NativeModule> = listOf(SecureScreenModule(ctx))
  override fun createViewManagers(ctx: ReactApplicationContext): List<ViewManager<*, *>> = emptyList()
}
