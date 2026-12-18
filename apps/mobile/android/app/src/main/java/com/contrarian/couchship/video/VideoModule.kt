// Compress video to a short side of 720 before sending (src/sync/video.ts), Android version: Media3 Transformer outputs an mp4 with H.264 + AAC,
// Presentation.createForShortSide(720) scales proportionally (landscape 1280x720, portrait 720x1280), video bitrate 3.5 Mbps. If the short side is already no more than 720 it is not compressed and null is returned.
// Called PPVideo, same as iOS (src/sync/videoNative.ts). Output goes in cacheDir, and the system cleans it after sending. Transformer must be used on a thread with a Looper, so it runs on the main thread.
package com.contrarian.couchship.video

import android.media.MediaMetadataRetriever
import android.net.Uri
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.effect.Presentation
import androidx.media3.transformer.Composition
import androidx.media3.transformer.DefaultEncoderFactory
import androidx.media3.transformer.VideoEncoderSettings
import androidx.media3.transformer.EditedMediaItem
import androidx.media3.transformer.Effects
import androidx.media3.transformer.ExportException
import androidx.media3.transformer.ExportResult
import androidx.media3.transformer.Transformer
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.uimanager.ViewManager
import java.io.File
import java.util.UUID

class VideoModule(private val ctx: ReactApplicationContext) : ReactContextBaseJavaModule(ctx) {
  override fun getName() = "PPVideo"

  @ReactMethod
  fun compress(path: String, shortSide: Double, p: Promise) {
    val src = File(path)
    if (!src.exists()) return p.reject("no_file", "file not found")
    val r = MediaMetadataRetriever()
    val w: Int
    val h: Int
    try {
      r.setDataSource(path)
      w = r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)?.toIntOrNull() ?: 0
      h = r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)?.toIntOrNull() ?: 0
    } catch (e: Exception) {
      return p.reject("no_video", e.message, e)
    } finally {
      r.release()
    }
    if (w == 0 || h == 0) return p.reject("no_video", "no video track")
    if (minOf(w, h) <= shortSide.toInt()) return p.resolve(null)
    val out = File(ctx.cacheDir, "couchship-video-${UUID.randomUUID()}.mp4")
    UiThreadUtil.runOnUiThread {
      try {
        val item = EditedMediaItem.Builder(MediaItem.fromUri(Uri.fromFile(src)))
          .setEffects(Effects(listOf(), listOf(Presentation.createForShortSide(shortSide.toInt()))))
          .build()
        // Video bitrate 3.5 Mbps: 180 seconds is about 82 MB, which fits in 100 MB (same as iOS, bitrate within 4 Mbps)
        val encoders = DefaultEncoderFactory.Builder(ctx)
          .setRequestedVideoEncoderSettings(VideoEncoderSettings.Builder().setBitrate(3_500_000).build())
          .build()
        val transformer = Transformer.Builder(ctx)
          .setEncoderFactory(encoders)
          .setVideoMimeType(MimeTypes.VIDEO_H264)
          .setAudioMimeType(MimeTypes.AUDIO_AAC)
          .addListener(object : Transformer.Listener {
            override fun onCompleted(composition: Composition, result: ExportResult) {
              val m = Arguments.createMap()
              m.putString("path", out.absolutePath)
              m.putDouble("size", out.length().toDouble())
              if (result.durationMs > 0) m.putDouble("durationS", result.durationMs / 1000.0)
              p.resolve(m)
            }

            override fun onError(composition: Composition, result: ExportResult, e: ExportException) {
              out.delete()
              p.reject("export_failed", e.message, e)
            }
          })
          .build()
        transformer.start(item, out.absolutePath)
      } catch (e: Exception) {
        p.reject("export_failed", e.message, e)
      }
    }
  }
}

class VideoPackage : ReactPackage {
  override fun createNativeModules(ctx: ReactApplicationContext): List<NativeModule> = listOf(VideoModule(ctx))
  override fun createViewManagers(ctx: ReactApplicationContext): List<ViewManager<*, *>> = emptyList()
}
