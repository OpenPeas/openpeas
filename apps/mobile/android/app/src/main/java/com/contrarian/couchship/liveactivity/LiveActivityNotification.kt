// Android ongoing notification: the Android stand-in for the Dynamic Island.
// JS composes the text (src/liveactivity/view.ts); this file only draws it:
// - Collapsed: one line "{N} waiting for you · {M} running"; expanded: task name, description, start of the command, buttons, bottom line (same as the Dynamic Island).
// - It stays posted while something waits for the user or a task is running (setOngoing); when neither is true JS sends null and the notification disappears.
// - Lock screen: only the count, only an "Open" button. VISIBILITY_PRIVATE alone is not enough: many phones default to "show all content on the lock screen", where publicVersion has no effect.
//   So while locked the notification itself is replaced with the count-only version (isLocked), and swapped back to the full one when the screen turns on and unlocks:
//   installLockWatcher redraws on screen off (SCREEN_OFF) and unlock (USER_PRESENT); it is also drawn according to the current lock state when a push arrives or the app starts.
//   Known limitation: if the screen turns off while the app process is killed by the system, nobody redraws, and the lock screen keeps the version from before the screen went off (the full content sent at unlock) until the next push or until the app is opened.
//   The full version still sets VISIBILITY_PRIVATE + publicVersion, an extra layer when the user turns on "hide sensitive content".
//   "Allow" and the options require unlocking first (setAuthenticationRequired, Android 12+).
// - "How long it has been waiting" uses the notification's own time (setWhen + setShowWhen); the system keeps it ticking even when the app is not open.
// - Normal push is sent as usual; this one does not ring separately (channel importance LOW, alerts only once).
// To check on a real device: whether it can stay posted (from Android 14, ongoing notifications not tied to a foreground service can be swiped away by the user), timely updates, and that buttons need unlocking while locked.
package com.contrarian.couchship.liveactivity

import android.app.KeyguardManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.contrarian.couchship.R
import org.json.JSONObject

object LiveActivityNotification {
  const val CHANNEL = "live_activity"
  const val ID = 4201
  const val ACTION_ANSWER = "com.contrarian.couchship.LIVE_ACTIVITY_ANSWER"

  private const val PREFS = "pp_live_activity"
  private const val KEY_LAST = "last"

  /**
   * The latest content JS gave (after a tap, native changes it itself to "Sending" or "Not delivered"; also needed when redrawing on screen off / unlock).
   * A copy is stored locally (only text already shown on the notification), so a button tapped after the app process was killed can still first write "Sending".
   */
  @Volatile private var lastMem: JSONObject? = null
  /** The hint currently shown ("Sending", "Not delivered"), carried along when redrawing on screen off / unlock */
  @Volatile private var lastOverride: Pair<String, Boolean>? = null

  fun last(ctx: Context): JSONObject? {
    lastMem?.let { return it }
    val raw = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_LAST, null) ?: return null
    return try { JSONObject(raw).also { lastMem = it } } catch (e: Exception) { null }
  }

  private fun remember(ctx: Context, payload: JSONObject?) {
    lastMem = payload
    val p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
    if (payload == null) p.remove(KEY_LAST) else p.putString(KEY_LAST, payload.toString())
    p.apply()
  }

  fun ensureChannel(ctx: Context, name: String?) {
    if (Build.VERSION.SDK_INT < 26) return
    val nm = ctx.getSystemService(NotificationManager::class.java)
    // The category name visible in system settings: "Decisions waiting and running tasks"; JS supplies it in the phone's language; creating the same id again only changes the name
    val label = name?.takeIf { it.isNotEmpty() } ?: nm.getNotificationChannel(CHANNEL)?.name?.toString() ?: "CouchShip"
    val ch = NotificationChannel(CHANNEL, label, NotificationManager.IMPORTANCE_LOW)
    ch.setShowBadge(false)
    ch.lockscreenVisibility = android.app.Notification.VISIBILITY_PRIVATE
    nm.createNotificationChannel(ch)
  }

  fun cancel(ctx: Context) {
    remember(ctx, null)
    lastOverride = null
    NotificationManagerCompat.from(ctx).cancel(ID)
  }

  fun isLocked(ctx: Context): Boolean =
    ctx.getSystemService(KeyguardManager::class.java)?.isKeyguardLocked ?: true

  /** On screen off / unlock, redraw according to the current lock state (installed once in MainApplication.onCreate; only received while the process is alive, see the known limitation at the top of the file) */
  fun installLockWatcher(app: Context) {
    val r = object : BroadcastReceiver() {
      override fun onReceive(c: Context, i: Intent) {
        val p = last(c) ?: return
        if (!LiveActivityModule.enabled) return
        show(c, p, lastOverride)
      }
    }
    val f = IntentFilter().apply {
      addAction(Intent.ACTION_SCREEN_OFF)
      addAction(Intent.ACTION_USER_PRESENT)
    }
    ContextCompat.registerReceiver(app, r, f, ContextCompat.RECEIVER_NOT_EXPORTED)
    // The process has just started (push, button tap, app opened): redraw once according to the current lock state
    last(app)?.let { if (LiveActivityModule.enabled) show(app, it, null) }
  }

  private fun openIntent(ctx: Context, url: String, req: Int): PendingIntent {
    val i = Intent(Intent.ACTION_VIEW, Uri.parse(url)).setPackage(ctx.packageName).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP)
    return PendingIntent.getActivity(ctx, req, i, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
  }

  private fun answerIntent(ctx: Context, pcId: String, card: String, choice: String, label: String, req: Int): PendingIntent {
    val i = Intent(ctx, LiveActivityReceiver::class.java).setAction(ACTION_ANSWER)
      .putExtra("pc_id", pcId).putExtra("card", card).putExtra("choice", choice).putExtra("label", label)
    return PendingIntent.getBroadcast(ctx, req, i, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
  }

  /**
   * Draw from what JS gave (androidPayload in liveActivity.ts).
   * override: the hint native set itself right after a tap ("Sending", "Not delivered"); once JS takes over it sends a full version again.
   */
  fun show(ctx: Context, payload: JSONObject, override: Pair<String, Boolean>? = null) {
    remember(ctx, payload)
    lastOverride = override
    val a = payload.getJSONObject("android")
    ensureChannel(ctx, a.optString("channelName"))
    val full = a.getJSONObject("full")
    val locked = a.getJSONObject("locked")
    val collapsed = a.optString("collapsed")
    val pcId = a.optString("pcId")
    val card = a.optString("card")

    // The lock-screen version: only the count, only an "Open" button
    val lockedLines = locked.optJSONArray("lines")
    val lockedText = (0 until (lockedLines?.length() ?: 0)).joinToString(" · ") { lockedLines!!.getString(it) }
    val pub = NotificationCompat.Builder(ctx, CHANNEL)
      .setSmallIcon(R.drawable.ic_stat_couchship)
      .setColor(0xFFF28A24.toInt())
      .setContentTitle(lockedText.ifEmpty { collapsed })
      .setContentIntent(openIntent(ctx, a.optString("backUrl", a.optString("paneUrl")), 1))
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setSilent(true)
      .setShowWhen(false)
      .setCategory(NotificationCompat.CATEGORY_STATUS)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
    val lockedButtons = locked.optJSONArray("buttons")
    if (lockedButtons != null && lockedButtons.length() > 0) {
      pub.addAction(0, lockedButtons.getJSONObject(0).getString("label"), openIntent(ctx, a.optString("paneUrl"), 2))
    }

    // Locked: the notification itself shows only the count (does not rely on the system "hide sensitive content" setting)
    if (isLocked(ctx)) {
      post(ctx, pub)
      return
    }

    // After expanding
    val notice = override ?: full.optJSONObject("notice")?.let { it.getString("text") to (it.optString("tone") == "error") }
    val lines = mutableListOf<String>()
    full.optString("desc").takeIf { it.isNotEmpty() }?.let { lines += it }
    full.optString("cmd").takeIf { it.isNotEmpty() }?.let { lines += it }
    notice?.let { lines += it.first }
    if (notice?.second != true) full.optString("foot").takeIf { it.isNotEmpty() }?.let { lines += it }
    val title = full.optString("title")
    val sinceMs = a.optLong("sinceMs", 0L)

    val b = NotificationCompat.Builder(ctx, CHANNEL)
      .setSmallIcon(R.drawable.ic_stat_couchship)
      .setColor(0xFFF28A24.toInt())
      .setContentTitle(collapsed)
      .setContentText(full.optString("desc"))
      .setStyle(NotificationCompat.BigTextStyle().setBigContentTitle(title).bigText(lines.joinToString("\n")))
      .setContentIntent(openIntent(ctx, a.optString("backUrl", a.optString("paneUrl")), 3))
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setSilent(true)
      .setCategory(NotificationCompat.CATEGORY_STATUS)
      .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
      .setPublicVersion(pub.build())
    // "How long it has been waiting": the time at the top of the notification is advanced by the system itself (shown as "14 minutes" or similar; the format is up to the system)
    if (sinceMs > 0) b.setWhen(sinceMs).setShowWhen(true) else b.setShowWhen(false)

    // Sending, answered, expired, answered first on the computer: the hint replaces the buttons; not delivered: the buttons come back
    val showButtons = notice == null || notice.second
    val buttons = full.optJSONArray("buttons")
    if (showButtons && buttons != null) {
      for (i in 0 until buttons.length()) {
        val btn = buttons.getJSONObject(i)
        val label = btn.getString("label")
        val kind = btn.getString("kind")
        if (kind == "open") {
          b.addAction(0, label, openIntent(ctx, a.optString("openUrl"), 10 + i))
        } else {
          val act = NotificationCompat.Action.Builder(0, label, answerIntent(ctx, pcId, card, btn.getString("id"), label, 20 + i))
          // While locked, it must be unlocked first to run (Android 12+; earlier versions only show publicVersion on the lock screen, with no such buttons)
          act.setAuthenticationRequired(true)
          b.addAction(act.build())
        }
      }
    }
    post(ctx, b)
  }

  private fun post(ctx: Context, b: NotificationCompat.Builder) {
    try {
      NotificationManagerCompat.from(ctx).notify(ID, b.build())
    } catch (e: SecurityException) {
      // No notification permission: do not post; normal push cannot be received either
    }
  }
}
