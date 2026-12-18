// FCM push receiving (push.ts, the push relay). Convention (the push relay sends this way):
//   message.notification = { title, body } (text written by the account service in the language registered by the phone), message.data.pp = a JSON string like iOS userInfo.pp,
//   android.notification.channel_id = "couchship_push"。
// While the app is in the background the system shows the notification part itself, and on tap data comes into MainActivity as Intent extras (pp in extras);
// While the app is in the foreground the system shows nothing and hands it here, and one is shown anyway (consistent with iOS showing a banner in the foreground).
// The four contact kinds (people_msg, contact_request, people_decide, people_event) carry only data from the server, no notification,
// and also arrive here when the app is in the background or killed: except for add-contact requests, fetch that item with the dedicated token in the small catalog, decrypt it, and rewrite the text (people/PeopleNotify.kt),
// one notification channel per kind; data may carry title, body as default text. [The contacts part is not compiled, not tested on a device]
package com.contrarian.couchship.push

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import com.contrarian.couchship.MainActivity
import com.contrarian.couchship.R
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import com.contrarian.couchship.people.PeopleNotify
import org.json.JSONObject

class PushService : FirebaseMessagingService() {
  override fun onNewToken(token: String) {
    PushModule.lastToken = token
    PushModule.instance?.emitToken(token)
  }

  override fun onMessageReceived(msg: RemoteMessage) {
    val pp = msg.data[PushModule.EXTRA_PP]
    val n = msg.notification
    if (n != null) return show(this, n.title ?: "CouchShip", n.body ?: "", pp)
    // Data-only push (the four contact kinds are always data-only; previously this returned when there was no notification, and the whole message was lost)
    val kind = try { pp?.let { JSONObject(it).optString("kind") } } catch (_: Exception) { null }
    val title = msg.data["title"]?.takeIf { it.isNotEmpty() } ?: "CouchShip"
    val body = msg.data["body"] ?: ""
    val channel = kind?.let { PEOPLE_CHANNELS[it] }
    if (channel == null) {
      // When other kinds also become data-only later: show the text the server gave
      if (body.isNotEmpty()) show(this, title, body, pp)
      return
    }
    if (kind != "contact_request") {
      val seq = try { JSONObject(pp!!).opt("seq")?.toString() } catch (_: Exception) { null }
      // Fetch that item, decrypt it, rewrite the text (PeopleNotify, within 10 seconds); if it cannot be fetched use the default text
      val p = seq?.let { PeopleNotify.fetchPreview(this, it) }
      if (p != null) {
        // Their conversation is open in the foreground: their new message is already in front of the user, so no sound and no notification (PushModule.setQuietPeer)
        val quiet = PushModule.quietPeer
        if (kind == "people_msg" && quiet != null && p.peer == quiet) return
        val out = try {
          JSONObject(pp!!).apply {
            if (p.peer.isNotEmpty()) put("peer", p.peer)
            if (p.askId != null) put("ask_id", p.askId)
          }.toString()
        } catch (_: Exception) { pp }
        return show(this, p.title, p.body, out, channel, quiet = p.quiet)
      }
      val fallback = when (kind) { "people_decide" -> R.string.people_default_decide; "people_event" -> R.string.people_default_event; else -> R.string.people_default_msg }
      return show(this, title, body.ifEmpty { getString(fallback) }, pp, channel)
    }
    show(this, title, body.ifEmpty { getString(R.string.people_default_msg) }, pp, channel)
  }

  companion object {
    const val CHANNEL = "couchship_push"
    /** One channel for each of the four contact kinds (the user can turn them off by kind in system settings): kind -> channel id */
    val PEOPLE_CHANNELS = mapOf(
      "people_msg" to "couchship_people_msg",
      "contact_request" to "couchship_people_request",
      "people_decide" to "couchship_people_decide",
      "people_event" to "couchship_people_event",
    )

    fun ensureChannel(ctx: Context, id: String = CHANNEL) {
      if (Build.VERSION.SDK_INT < 26) return
      val nm = ctx.getSystemService(NotificationManager::class.java)
      if (nm.getNotificationChannel(id) != null) return
      val name = when (id) {
        "couchship_people_msg" -> R.string.people_channel_msg
        "couchship_people_request" -> R.string.people_channel_request
        "couchship_people_decide" -> R.string.people_channel_decide
        "couchship_people_event" -> R.string.people_channel_event
        else -> R.string.push_channel_name
      }
      nm.createNotificationChannel(NotificationChannel(id, ctx.getString(name), NotificationManager.IMPORTANCE_HIGH))
    }

    fun show(ctx: Context, title: String, body: String, pp: String?, channel: String = CHANNEL, quiet: Boolean = false) {
      ensureChannel(ctx, channel)
      val open = Intent(ctx, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
      if (pp != null) open.putExtra(PushModule.EXTRA_PP, pp)
      val pi = PendingIntent.getActivity(ctx, (System.currentTimeMillis() and 0xffffff).toInt(), open, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
      val notif = NotificationCompat.Builder(ctx, channel)
        .setSmallIcon(R.drawable.ic_stat_couchship)
        .setContentTitle(title)
        .setContentText(body)
        .setStyle(NotificationCompat.BigTextStyle().bigText(body))
        .setAutoCancel(true)
        // "Mute message notifications" is on for this person (the server already does not push, this is a second safeguard): only goes into the shade, no sound or vibration
        .setSilent(quiet)
        .setContentIntent(pi)
        // "Clear once handled": getDelivered reads back which kind and which item
        .addExtras(android.os.Bundle().apply { if (pp != null) putString(PushModule.EXTRA_PP, pp) })
        .build()
      try {
        NotificationManagerCompat.from(ctx).notify((System.currentTimeMillis() and 0x7fffffff).toInt(), notif)
      } catch (_: SecurityException) {
        // No notification permission
      }
    }
  }
}
