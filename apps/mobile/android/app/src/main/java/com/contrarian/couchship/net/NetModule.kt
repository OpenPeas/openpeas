// Whether the phone itself has a network: none = no network, up = network (the system verified real internet access), unknown = cannot tell.
// Called PPNet in JS, same as iOS (src/ui/phoneNet.ts).
package com.contrarian.couchship.net

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.uimanager.ViewManager

class NetModule(private val ctx: ReactApplicationContext) : ReactContextBaseJavaModule(ctx) {
  override fun getName() = "PPNet"

  @ReactMethod
  fun status(promise: Promise) {
    promise.resolve(
      try {
        val cm = ctx.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        val now = cm.activeNetwork
        when {
          now == null -> "none"
          cm.getNetworkCapabilities(now)?.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) == true -> "up"
          else -> "unknown"
        }
      } catch (e: Exception) {
        "unknown"
      },
    )
  }
}

class NetPackage : ReactPackage {
  override fun createNativeModules(ctx: ReactApplicationContext): List<NativeModule> = listOf(NetModule(ctx))
  override fun createViewManagers(ctx: ReactApplicationContext): List<ViewManager<*, *>> = emptyList()
}
