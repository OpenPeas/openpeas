// Compress video to a short side of 720 before sending (src/sync/video.ts).
// AVAssetReader reads, AVAssetWriter writes an H.264 + AAC mp4 with the system hardware encoder: short side scaled to 720 (1280×720 landscape, 720×1280 portrait, same aspect ratio),
// video bitrate 3.5 Mbps, audio 128 kbps; 180 seconds is about 82 MB, which fits in 100 MB (bitrate within 4 Mbps).
// Videos whose short side is already 720 or less are not compressed (returns null). Output goes to the app temp directory and is cleaned by the system after sending. No third-party libraries.
#import <React/RCTBridgeModule.h>
#import <AVFoundation/AVFoundation.h>

static const double kVideoBitRate = 3500000;
static const double kAudioBitRate = 128000;

@interface PPVideo : NSObject <RCTBridgeModule>
@end

@implementation PPVideo

RCT_EXPORT_MODULE(PPVideo)

+ (BOOL)requiresMainQueueSetup { return NO; }

// The PCM channel count read matches the AAC written (at most 2), so the writer does not have to convert again
static int channelsOut(AVAssetTrack *audio) {
  CMAudioFormatDescriptionRef fd = (__bridge CMAudioFormatDescriptionRef)audio.formatDescriptions.firstObject;
  const AudioStreamBasicDescription *asbd = fd ? CMAudioFormatDescriptionGetStreamBasicDescription(fd) : NULL;
  return asbd && asbd->mChannelsPerFrame < 2 ? 1 : 2;
}

static int evenRound(double v) {
  int n = (int)lround(v);
  return n % 2 == 0 ? n : n + 1;
}

RCT_EXPORT_METHOD(compress:(NSString *)path shortSide:(nonnull NSNumber *)shortSide resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject) {
  AVURLAsset *asset = [AVURLAsset URLAssetWithURL:[NSURL fileURLWithPath:path] options:@{ AVURLAssetPreferPreciseDurationAndTimingKey: @YES }];
  [asset loadValuesAsynchronouslyForKeys:@[@"tracks", @"duration"] completionHandler:^{
    AVAssetTrack *video = [[asset tracksWithMediaType:AVMediaTypeVideo] firstObject];
    if (!video) { reject(@"no_video", @"no video track", nil); return; }
    CGSize natural = video.naturalSize;
    double shorter = MIN(fabs(natural.width), fabs(natural.height));
    double target = shortSide.doubleValue;
    if (shorter <= target) { resolve([NSNull null]); return; }
    double k = target / shorter;
    int tw = evenRound(fabs(natural.width) * k);
    int th = evenRound(fabs(natural.height) * k);

    NSError *err = nil;
    AVAssetReader *reader = [AVAssetReader assetReaderWithAsset:asset error:&err];
    if (!reader) { reject(@"export_failed", err.localizedDescription, err); return; }
    NSString *name = [NSString stringWithFormat:@"couchship-video-%@.mp4", [[NSUUID UUID] UUIDString]];
    NSURL *dst = [NSURL fileURLWithPath:[NSTemporaryDirectory() stringByAppendingPathComponent:name]];
    AVAssetWriter *writer = [AVAssetWriter assetWriterWithURL:dst fileType:AVFileTypeMPEG4 error:&err];
    if (!writer) { reject(@"export_failed", err.localizedDescription, err); return; }
    writer.shouldOptimizeForNetworkUse = YES;

    AVAssetReaderTrackOutput *vOut = [AVAssetReaderTrackOutput assetReaderTrackOutputWithTrack:video outputSettings:@{ (id)kCVPixelBufferPixelFormatTypeKey: @(kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange) }];
    vOut.alwaysCopiesSampleData = NO;
    [reader addOutput:vOut];
    AVAssetWriterInput *vIn = [AVAssetWriterInput assetWriterInputWithMediaType:AVMediaTypeVideo outputSettings:@{
      AVVideoCodecKey: AVVideoCodecTypeH264,
      AVVideoWidthKey: @(tw),
      AVVideoHeightKey: @(th),
      AVVideoScalingModeKey: AVVideoScalingModeResizeAspect,
      AVVideoCompressionPropertiesKey: @{ AVVideoAverageBitRateKey: @(kVideoBitRate), AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel },
    }];
    vIn.transform = video.preferredTransform; // keep portrait clips in their original orientation
    vIn.expectsMediaDataInRealTime = NO;
    [writer addInput:vIn];

    AVAssetTrack *audio = [[asset tracksWithMediaType:AVMediaTypeAudio] firstObject];
    AVAssetReaderTrackOutput *aOut = nil;
    AVAssetWriterInput *aIn = nil;
    if (audio) {
      aOut = [AVAssetReaderTrackOutput assetReaderTrackOutputWithTrack:audio outputSettings:@{ AVFormatIDKey: @(kAudioFormatLinearPCM), AVNumberOfChannelsKey: @(channelsOut(audio)) }];
      [reader addOutput:aOut];
      // Channel count and sample rate follow the source (at most 2 channels; sample rates AAC does not accept become 44.1 kHz); phone recordings are usually 44.1 / 48 kHz stereo
      double rate = 44100;
      int channels = 2;
      CMAudioFormatDescriptionRef fd = (__bridge CMAudioFormatDescriptionRef)audio.formatDescriptions.firstObject;
      const AudioStreamBasicDescription *asbd = fd ? CMAudioFormatDescriptionGetStreamBasicDescription(fd) : NULL;
      if (asbd) {
        if (asbd->mSampleRate == 44100 || asbd->mSampleRate == 48000 || asbd->mSampleRate == 32000) rate = asbd->mSampleRate;
        channels = asbd->mChannelsPerFrame >= 2 ? 2 : 1;
      }
      AudioChannelLayout layout = { .mChannelLayoutTag = channels == 2 ? kAudioChannelLayoutTag_Stereo : kAudioChannelLayoutTag_Mono };
      aIn = [AVAssetWriterInput assetWriterInputWithMediaType:AVMediaTypeAudio outputSettings:@{
        AVFormatIDKey: @(kAudioFormatMPEG4AAC),
        AVNumberOfChannelsKey: @(channels),
        AVSampleRateKey: @(rate),
        AVChannelLayoutKey: [NSData dataWithBytes:&layout length:sizeof(layout)],
        AVEncoderBitRateKey: @(channels == 2 ? kAudioBitRate : kAudioBitRate / 2),
      }];
      aIn.expectsMediaDataInRealTime = NO;
      [writer addInput:aIn];
    }

    if (![reader startReading] || ![writer startWriting]) {
      NSError *e = reader.error ?: writer.error;
      reject(@"export_failed", e.localizedDescription ?: @"start failed", e);
      return;
    }
    [writer startSessionAtSourceTime:kCMTimeZero];

    dispatch_group_t group = dispatch_group_create();
    void (^pump)(AVAssetReaderOutput *, AVAssetWriterInput *, const char *) = ^(AVAssetReaderOutput *o, AVAssetWriterInput *i, const char *qname) {
      dispatch_group_enter(group);
      __block BOOL done = NO;
      [i requestMediaDataWhenReadyOnQueue:dispatch_queue_create(qname, DISPATCH_QUEUE_SERIAL) usingBlock:^{
        while (!done && i.isReadyForMoreMediaData) {
          CMSampleBufferRef buf = (reader.status == AVAssetReaderStatusReading) ? [o copyNextSampleBuffer] : NULL;
          if (buf) {
            BOOL ok = [i appendSampleBuffer:buf];
            CFRelease(buf);
            if (!ok) { done = YES; [i markAsFinished]; dispatch_group_leave(group); }
          } else {
            done = YES;
            [i markAsFinished];
            dispatch_group_leave(group);
          }
        }
      }];
    };
    pump(vOut, vIn, "couchship.video.v");
    if (aOut && aIn) pump(aOut, aIn, "couchship.video.a");

    dispatch_group_notify(group, dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
      if (reader.status == AVAssetReaderStatusFailed || writer.status == AVAssetWriterStatusFailed) {
        NSError *e = reader.error ?: writer.error;
        [writer cancelWriting];
        [reader cancelReading];
        [[NSFileManager defaultManager] removeItemAtURL:dst error:nil];
        reject(@"export_failed", e.localizedDescription ?: @"export failed", e);
        return;
      }
      [writer finishWritingWithCompletionHandler:^{
        if (writer.status != AVAssetWriterStatusCompleted) {
          [[NSFileManager defaultManager] removeItemAtURL:dst error:nil];
          reject(@"export_failed", writer.error.localizedDescription ?: @"finish failed", writer.error);
          return;
        }
        NSNumber *bytes = [[NSFileManager defaultManager] attributesOfItemAtPath:dst.path error:nil][NSFileSize] ?: @0;
        resolve(@{ @"path": dst.path, @"size": bytes, @"durationS": @(CMTimeGetSeconds(asset.duration)) });
      }];
    });
  }];
}

@end
