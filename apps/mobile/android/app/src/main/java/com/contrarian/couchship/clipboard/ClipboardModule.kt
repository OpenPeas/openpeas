// Put a piece of text on the system clipboard ("Copy" in a conversation, the copy button at the top right of a code block). Write only, never read.
// Called PPClipboard in JS, same as iOS (copyText in src/ui/native.tsx).
package com.contrarian.couchship.clipboard

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.uimanager.ViewManager

class ClipboardModule(private val ctx: ReactApplicationContext) : ReactContextBaseJavaModule(ctx) {
  override fun getName() = "PPClipboard"

  @ReactMethod
  fun copy(text: String) {
    UiThreadUtil.runOnUiThread {
      val board = ctx.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager ?: return@runOnUiThread
      board.setPrimaryClip(ClipData.newPlainText("CouchShip", text))
    }
  }
}

class ClipboardPackage : ReactPackage {
  override fun createNativeModules(ctx: ReactApplicationContext): List<NativeModule> = listOf(ClipboardModule(ctx))
  override fun createViewManagers(ctx: ReactApplicationContext): List<ViewManager<*, *>> = emptyList()
}
