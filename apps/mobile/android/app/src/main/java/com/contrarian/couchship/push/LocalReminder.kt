// The "morning reminder" for today's suggestions: a local scheduled reminder on the phone, independent of the computer being awake and of the server.
// PushModule.scheduleLocal uses AlarmManager to wake this receiver at the set time, and it posts one like a push (PushService.show).
// Uses setAndAllowWhileIdle: no exact-alarm permission is needed, and it may be a few minutes late in battery saver. A reminder not yet shown when the phone restarts is lost and rescheduled the next time a batch arrives.
package com.contrarian.couchship.push

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

class LocalReminder : BroadcastReceiver() {
  override fun onReceive(ctx: Context, intent: Intent) {
    PushService.show(
      ctx,
      intent.getStringExtra(TITLE) ?: "CouchShip",
      intent.getStringExtra(BODY) ?: "",
      intent.getStringExtra(PushModule.EXTRA_PP),
    )
  }

  companion object {
    private const val TITLE = "title"
    private const val BODY = "body"

    private fun pending(ctx: Context, id: String, extras: Intent.() -> Unit, flag: Int): PendingIntent? {
      val i = Intent(ctx, LocalReminder::class.java).setAction("couchship.local.$id").apply(extras)
      return PendingIntent.getBroadcast(ctx, id.hashCode(), i, PendingIntent.FLAG_IMMUTABLE or flag)
    }

    /** Show one at `at` (milliseconds); scheduling the same id again replaces it, and if `at` has already passed it shows immediately */
    fun schedule(ctx: Context, id: String, at: Long, title: String, body: String, pp: String?) {
      if (at <= System.currentTimeMillis()) {
        cancel(ctx, id)
        PushService.show(ctx, title, body, pp)
        return
      }
      val pi = pending(ctx, id, {
        putExtra(TITLE, title)
        putExtra(BODY, body)
        if (pp != null) putExtra(PushModule.EXTRA_PP, pp)
      }, PendingIntent.FLAG_UPDATE_CURRENT) ?: return
      val am = ctx.getSystemService(AlarmManager::class.java) ?: return
      am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi)
    }

    fun cancel(ctx: Context, id: String) {
      val pi = pending(ctx, id, {}, PendingIntent.FLAG_NO_CREATE) ?: return
      ctx.getSystemService(AlarmManager::class.java)?.cancel(pi)
      pi.cancel()
    }
  }
}
