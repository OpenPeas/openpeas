// Voice message recording and playback, Android version, called PPVoice like iOS (src/voice/native.ts uses the same calls on both sides).
// MediaRecorder records AAC (MPEG_4 container, .m4a) mono 16 kHz 32 kbps, getMaxAmplitude is used as the level; MediaPlayer plays it back.
// Recordings are kept in noBackupFilesDir/voice (excluded from system backup). If a phone call etc. takes the microphone: the recording errors, level returns state = interrupted, and JS treats it as cancelled.
package com.contrarian.couchship.voice

import android.Manifest
import android.content.pm.PackageManager
import android.media.MediaMetadataRetriever
import android.media.MediaPlayer
import android.media.MediaRecorder
import android.os.Build
import android.os.SystemClock
import android.view.HapticFeedbackConstants
import androidx.core.content.ContextCompat
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.PermissionAwareActivity
import com.facebook.react.modules.core.PermissionListener
import java.io.File

class VoiceModule(private val ctx: ReactApplicationContext) : ReactContextBaseJavaModule(ctx) {
  override fun getName() = "PPVoice"

  private var recorder: MediaRecorder? = null
  private var recPath: String? = null
  private var recStart = 0L
  private var interrupted = false
  private var player: MediaPlayer? = null
  private var playingPath: String? = null

  private fun granted() = ContextCompat.checkSelfPermission(ctx, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

  @ReactMethod
  fun permission(p: Promise) {
    if (granted()) return p.resolve("granted")
    // Android cannot tell whether the permission was "denied before" without asking: once it was denied and the system will not show the prompt again, JS follows the result of requestPermission
    val asked = ctx.getSharedPreferences("pp_voice", 0).getBoolean("asked", false)
    p.resolve(if (asked) "denied" else "undetermined")
  }

  @ReactMethod
  fun requestPermission(p: Promise) {
    if (granted()) return p.resolve("granted")
    val act = ctx.currentActivity as? PermissionAwareActivity ?: return p.resolve("denied")
    ctx.getSharedPreferences("pp_voice", 0).edit().putBoolean("asked", true).apply()
    act.requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), 4711, PermissionListener { code, _, results ->
      if (code != 4711) return@PermissionListener false
      p.resolve(if (results.isNotEmpty() && results[0] == PackageManager.PERMISSION_GRANTED) "granted" else "denied")
      true
    })
  }

  @ReactMethod
  fun dir(p: Promise) {
    val d = File(ctx.noBackupFilesDir, "voice")
    d.mkdirs()
    p.resolve(d.absolutePath)
  }

  @ReactMethod
  fun start(path: String, p: Promise) {
    if (!granted()) return p.reject("permission", "no microphone permission")
    stopPlayer()
    try {
      val r = if (Build.VERSION.SDK_INT >= 31) MediaRecorder(ctx) else @Suppress("DEPRECATION") MediaRecorder()
      r.setAudioSource(MediaRecorder.AudioSource.MIC)
      r.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
      r.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
      r.setAudioChannels(1)
      r.setAudioSamplingRate(16000)
      r.setAudioEncodingBitRate(32000)
      r.setMaxDuration(121_000)
      r.setOutputFile(path)
      r.setOnErrorListener { _, _, _ -> interrupted = true }
      r.prepare()
      r.start()
      recorder = r
      recPath = path
      recStart = SystemClock.elapsedRealtime()
      interrupted = false
      val m = Arguments.createMap()
      m.putString("path", path)
      p.resolve(m)
    } catch (e: Exception) {
      recorder = null
      p.reject("recorder", e.message ?: "recorder", e)
    }
  }

  @ReactMethod
  fun level(p: Promise) {
    val m = Arguments.createMap()
    val r = recorder
    if (r == null) {
      m.putString("state", "idle"); m.putDouble("level", 0.0); m.putDouble("ms", 0.0)
      return p.resolve(m)
    }
    val ms = (SystemClock.elapsedRealtime() - recStart).toDouble()
    if (interrupted) {
      m.putString("state", "interrupted"); m.putDouble("level", 0.0); m.putDouble("ms", ms)
      return p.resolve(m)
    }
    val amp = try { r.maxAmplitude } catch (e: Exception) { 0 }
    // Convert amplitude 0-32767 to decibels, then map linearly from -50..0; roughly like the iOS bars
    val db = if (amp <= 0) -160.0 else 20 * Math.log10(amp / 32767.0)
    val lv = if (db < -50) 0.0 else (db + 50) / 50.0
    m.putString("state", "recording"); m.putDouble("level", lv); m.putDouble("ms", ms)
    p.resolve(m)
  }

  @ReactMethod
  fun stop(p: Promise) {
    val r = recorder ?: return p.reject("idle", "not recording")
    val path = recPath ?: ""
    val fallback = (SystemClock.elapsedRealtime() - recStart).toDouble()
    try { r.stop() } catch (e: Exception) { /* stop throws when the recording is too short, and the file is unusable */ }
    r.release()
    recorder = null
    val ms = durationOf(path).takeIf { it > 0 } ?: fallback
    val m = Arguments.createMap()
    m.putString("path", path); m.putDouble("ms", ms)
    p.resolve(m)
  }

  @ReactMethod
  fun cancel(p: Promise) {
    recorder?.let {
      try { it.stop() } catch (e: Exception) {}
      it.release()
    }
    recorder = null
    recPath?.let { File(it).delete() }
    recPath = null
    p.resolve(true)
  }

  private fun durationOf(path: String): Double = try {
    val mm = MediaMetadataRetriever()
    mm.setDataSource(path)
    val d = mm.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toDoubleOrNull() ?: 0.0
    mm.release()
    d
  } catch (e: Exception) { 0.0 }

  @ReactMethod
  fun duration(path: String, p: Promise) = p.resolve(durationOf(path))

  private fun stopPlayer() {
    player?.release()
    player = null
    playingPath = null
  }

  @ReactMethod
  fun play(path: String, p: Promise) {
    try {
      if (player == null || playingPath != path) {
        stopPlayer()
        val mp = MediaPlayer()
        mp.setDataSource(path)
        mp.prepare()
        mp.setOnCompletionListener { it.seekTo(0) }
        player = mp
        playingPath = path
      }
      player?.start()
      p.resolve(true)
    } catch (e: Exception) {
      stopPlayer()
      p.reject("player", e.message ?: "player", e)
    }
  }

  @ReactMethod
  fun pause(p: Promise) {
    try { player?.pause() } catch (e: Exception) {}
    p.resolve(true)
  }

  @ReactMethod
  fun playStatus(p: Promise) {
    val m = Arguments.createMap()
    val mp = player
    if (mp == null) {
      m.putBoolean("playing", false); m.putDouble("posMs", 0.0); m.putDouble("durMs", 0.0); m.putNull("path")
    } else {
      m.putBoolean("playing", mp.isPlaying); m.putDouble("posMs", mp.currentPosition.toDouble()); m.putDouble("durMs", mp.duration.toDouble()); m.putString("path", playingPath)
    }
    p.resolve(m)
  }

  @ReactMethod
  fun haptic() {
    ctx.currentActivity?.window?.decorView?.post {
      ctx.currentActivity?.window?.decorView?.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
    }
  }
}
