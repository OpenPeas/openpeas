// Native helpers for contacts; called PPPeople in JS, same as iOS (src/people/native.ts):
// - saveNotifyCatalog / clearNotifyCatalog: hand the notification catalog to PeopleNotify to store encrypted, and delete it on sign-out;
// - smallJpeg: shrink the avatar into the small image carried on an add-contact request;
// - cropJpeg: when changing the avatar, crop out the area chosen with "move and scale" and compress it to 256x256;
// - preview: hand a received file to an app that can open it (through FileProvider, exposing only the people-files directory in the cache).
// Android does no sensitive-image detection (no blurring on Android, it relies on reports); checkSensitive is not provided, and JS treats it as false.
// [Not compiled] This package does not build the whole app.
package com.contrarian.couchship.people

import android.content.ActivityNotFoundException
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.Base64
import android.icu.text.Transliterator
import com.facebook.react.bridge.Arguments
import com.google.android.play.core.integrity.IntegrityManagerFactory
import com.google.android.play.core.integrity.IntegrityTokenRequest
import androidx.core.content.FileProvider
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.uimanager.ViewManager
import java.io.ByteArrayOutputStream
import java.io.File
import kotlin.math.roundToInt

class PeopleModule(private val ctx: ReactApplicationContext) : ReactContextBaseJavaModule(ctx) {
  override fun getName() = "PPPeople"

  @ReactMethod
  fun saveNotifyCatalog(json: String, p: Promise) {
    try {
      PeopleNotify.save(ctx, json)
      p.resolve(null)
    } catch (e: Exception) {
      p.reject("save_failed", e)
    }
  }

  @ReactMethod
  fun clearNotifyCatalog(p: Promise) {
    PeopleNotify.clear(ctx)
    p.resolve(null)
  }

  /** Transliterate a name into Latin letters (for example a Chinese name to pinyin), used as a fallback when composing an ID; uses the system's built-in transform, no extra dictionary */
  @ReactMethod
  fun latin(text: String, p: Promise) {
    try {
      p.resolve(Transliterator.getInstance("Any-Latin; Latin-ASCII; Lower").transliterate(text))
    } catch (e: Exception) {
      p.resolve(text.lowercase())
    }
  }

  /**
   * Real-phone check before claiming an ID (layer 1): Play Integrity; the nonce is a hash of the ticket, the name, and the person id (base64url, computed the same way by the server).
   * Without Google services, or on a Google-side error, it returns null and the UI says "this phone cannot claim an ID right now". Android cannot count "how many IDs one phone has claimed" (device recall is still in beta).
   */
  @ReactMethod
  fun phoneProof(hashB64: String, p: Promise) {
    try {
      val nonce = Base64.encodeToString(Base64.decode(hashB64, Base64.DEFAULT), Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
      IntegrityManagerFactory.create(ctx).requestIntegrityToken(IntegrityTokenRequest.builder().setNonce(nonce).build())
        .addOnSuccessListener { r ->
          val m = Arguments.createMap()
          m.putString("platform", "android")
          m.putString("integrity_token", r.token())
          p.resolve(m)
        }
        .addOnFailureListener { p.resolve(null) }
    } catch (e: Exception) {
      p.resolve(null)
    }
  }

  /** Shrink the avatar into the small image carried on an add-contact request: long side `side`, JPEG, at most maxBytes; returns null if it cannot be read or cannot be compressed enough */
  /** The area chosen with "move and scale" when changing the avatar: fx, fy, fw, fh are the fractions it takes up in the photo; cropped to a side x side JPEG of at most maxBytes; returns null if it cannot be read */
  @ReactMethod
  fun cropJpeg(uri: String, fx: Double, fy: Double, fw: Double, fh: Double, side: Double, maxBytes: Double, p: Promise) {
    Thread {
      try {
        val img = ctx.contentResolver.openInputStream(android.net.Uri.parse(uri))?.use { BitmapFactory.decodeStream(it) } ?: return@Thread p.resolve(null)
        val x = (fx * img.width).roundToInt().coerceIn(0, img.width - 1)
        val y = (fy * img.height).roundToInt().coerceIn(0, img.height - 1)
        val cw = minOf((fw * img.width).roundToInt(), (fh * img.height).roundToInt(), img.width - x, img.height - y).coerceAtLeast(1)
        val square = Bitmap.createBitmap(img, x, y, cw, cw)
        for (s in doubleArrayOf(side, side * 0.8, side * 0.6)) {
          val px = s.roundToInt().coerceAtLeast(1)
          val small = Bitmap.createScaledBitmap(square, px, px, true)
          for (q in intArrayOf(85, 70, 55, 40, 25)) {
            val out = ByteArrayOutputStream()
            small.compress(Bitmap.CompressFormat.JPEG, q, out)
            if (out.size() <= maxBytes.toInt()) return@Thread p.resolve(Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP))
          }
        }
        p.resolve(null)
      } catch (e: Throwable) {
        p.resolve(null)
      }
    }.start()
  }

  @ReactMethod
  fun smallJpeg(b64: String, side: Double, maxBytes: Double, p: Promise) {
    Thread {
      try {
        val raw = Base64.decode(b64, Base64.DEFAULT)
        val img = BitmapFactory.decodeByteArray(raw, 0, raw.size) ?: return@Thread p.resolve(null)
        val k = minOf(1.0, side / maxOf(img.width, img.height))
        val small = Bitmap.createScaledBitmap(img, maxOf(1, (img.width * k).roundToInt()), maxOf(1, (img.height * k).roundToInt()), true)
        for (q in intArrayOf(80, 60, 40, 20)) {
          val out = ByteArrayOutputStream()
          small.compress(Bitmap.CompressFormat.JPEG, q, out)
          if (out.size() <= maxBytes.toInt()) return@Thread p.resolve(Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP))
        }
        p.resolve(null)
      } catch (_: Exception) {
        p.resolve(null)
      }
    }.start()
  }

  @ReactMethod
  fun preview(path: String, mime: String, p: Promise) {
    try {
      val f = File(path.removePrefix("file://"))
      if (!f.exists()) return p.resolve(false)
      val uri = FileProvider.getUriForFile(ctx, "${ctx.packageName}.peoplefiles", f)
      val open = Intent(Intent.ACTION_VIEW).setDataAndType(uri, mime.ifEmpty { "application/octet-stream" }).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
      ctx.startActivity(Intent.createChooser(open, null).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
      p.resolve(true)
    } catch (_: ActivityNotFoundException) {
      p.resolve(false)
    } catch (_: Exception) {
      p.resolve(false)
    }
  }
}

class PeoplePackage : ReactPackage {
  override fun createNativeModules(ctx: ReactApplicationContext): List<NativeModule> = listOf(PeopleModule(ctx))
  override fun createViewManagers(ctx: ReactApplicationContext): List<ViewManager<*, *>> = emptyList()
}
