package com.contrarian.couchship

import android.app.Application
import com.facebook.react.PackageList
import com.facebook.react.ReactApplication
import com.facebook.react.ReactHost
import com.facebook.react.ReactNativeApplicationEntryPoint.loadReactNative
import com.facebook.react.defaults.DefaultReactHost.getDefaultReactHost
import com.contrarian.couchship.liveactivity.LiveActivityPackage
import com.contrarian.couchship.signin.SignInPackage
import com.contrarian.couchship.voice.VoicePackage
import com.contrarian.couchship.secure.SecureScreenPackage
import com.contrarian.couchship.video.VideoPackage
import com.contrarian.couchship.push.PushPackage
import com.contrarian.couchship.clipboard.ClipboardPackage
import com.contrarian.couchship.haptics.HapticsPackage
import com.contrarian.couchship.net.NetPackage
import com.contrarian.couchship.people.PeoplePackage
import com.contrarian.couchship.background.BackgroundPackage

class MainApplication : Application(), ReactApplication {

  override val reactHost: ReactHost by lazy {
    getDefaultReactHost(
      context = applicationContext,
      packageList =
        PackageList(this).packages.apply {
          // Packages that cannot be autolinked yet can be added manually here, for example:
          // add(MyReactNativePackage())
          add(LiveActivityPackage()) // ongoing notification (the Android stand-in for the Dynamic Island)
          add(SignInPackage()) // Google sign-in
          add(VoicePackage()) // voice message recording and playback
          add(SecureScreenPackage()) // block screenshots on sensitive screens
          add(VideoPackage()) // compress video to a short side of 720 before sending
          add(PushPackage()) // push (FCM); called PPPush in JS, same as iOS (src/push/push.ts)
          add(ClipboardPackage()) // copy to the clipboard (long-press "Copy" in a conversation)
          add(HapticsPackage()) // haptic feedback; called PPHaptics in JS, same as iOS
          add(NetPackage()) // whether the phone itself has a network (backs the "not connected yet" row); called PPNet in JS, same as iOS
          add(PeoplePackage()) // contacts: small notification directory, opening received files with the system; called PPPeople in JS, same as iOS
          add(BackgroundPackage()) // updates while the app is in the background; called PPBackground in JS, same as iOS
        },
    )
  }

  override fun onCreate() {
    super.onCreate()
    loadReactNative(this)
    // Ongoing notification: when the screen turns off or unlocks, switch to the count-only / full version (the lock screen does not show content)
    com.contrarian.couchship.liveactivity.LiveActivityNotification.installLockWatcher(this)
  }
}
