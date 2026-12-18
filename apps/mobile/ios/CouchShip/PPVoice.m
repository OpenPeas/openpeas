// Recording and playback for voice messages: AVAudioRecorder records AAC (.m4a) mono 16 kHz 32 kbps,
// with level metering (the bars move with it); AVAudioPlayer plays it back; a light haptic on press; recordings live in the app's own directory and are excluded from system backup.
// No third-party libraries. JS polls level / playStatus instead of using events (src/voice/native.ts).
// On interruptions such as an incoming call the system stops the recording; level then returns state = interrupted and JS treats it as a cancel.
#import <React/RCTBridgeModule.h>
#import <AVFoundation/AVFoundation.h>
#import <UIKit/UIKit.h>

@interface PPVoice : NSObject <RCTBridgeModule, AVAudioRecorderDelegate, AVAudioPlayerDelegate>
@property (nonatomic, strong) AVAudioRecorder *recorder;
@property (nonatomic, strong) AVAudioPlayer *player;
@property (nonatomic, assign) BOOL interrupted;
@property (nonatomic, copy) NSString *playingPath;
@end

@implementation PPVoice

RCT_EXPORT_MODULE(PPVoice)

+ (BOOL)requiresMainQueueSetup { return NO; }
- (dispatch_queue_t)methodQueue { return dispatch_get_main_queue(); }

- (instancetype)init {
  if ((self = [super init])) {
    [[NSNotificationCenter defaultCenter] addObserver:self selector:@selector(onInterrupt:) name:AVAudioSessionInterruptionNotification object:nil];
  }
  return self;
}

- (void)onInterrupt:(NSNotification *)n {
  NSUInteger type = [n.userInfo[AVAudioSessionInterruptionTypeKey] unsignedIntegerValue];
  if (type == AVAudioSessionInterruptionTypeBegan) {
    if (self.recorder.isRecording) {
      self.interrupted = YES;
      [self.recorder stop];
    }
    if (self.player.isPlaying) [self.player pause];
  }
}

static NSString *permissionName(AVAudioSessionRecordPermission p) {
  switch (p) {
    case AVAudioSessionRecordPermissionGranted: return @"granted";
    case AVAudioSessionRecordPermissionDenied: return @"denied";
    default: return @"undetermined";
  }
}

RCT_EXPORT_METHOD(permission:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject) {
  resolve(permissionName([AVAudioSession sharedInstance].recordPermission));
}

RCT_EXPORT_METHOD(requestPermission:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject) {
  [[AVAudioSession sharedInstance] requestRecordPermission:^(BOOL granted) {
    dispatch_async(dispatch_get_main_queue(), ^{ resolve(granted ? @"granted" : @"denied"); });
  }];
}

// Recording directory: Library/Application Support/voice, flagged to be excluded from iCloud / iTunes backup
RCT_EXPORT_METHOD(dir:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject) {
  NSURL *base = [[NSFileManager defaultManager] URLsForDirectory:NSApplicationSupportDirectory inDomains:NSUserDomainMask].firstObject;
  NSURL *dir = [base URLByAppendingPathComponent:@"voice" isDirectory:YES];
  NSError *err = nil;
  [[NSFileManager defaultManager] createDirectoryAtURL:dir withIntermediateDirectories:YES attributes:nil error:&err];
  if (err) { reject(@"dir", err.localizedDescription, err); return; }
  [dir setResourceValue:@YES forKey:NSURLIsExcludedFromBackupKey error:nil];
  resolve(dir.path);
}

RCT_EXPORT_METHOD(start:(NSString *)path resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject) {
  if ([AVAudioSession sharedInstance].recordPermission != AVAudioSessionRecordPermissionGranted) {
    reject(@"permission", @"no microphone permission", nil);
    return;
  }
  [self.player stop];
  self.player = nil;
  NSError *err = nil;
  AVAudioSession *s = [AVAudioSession sharedInstance];
  [s setCategory:AVAudioSessionCategoryPlayAndRecord mode:AVAudioSessionModeDefault options:AVAudioSessionCategoryOptionDefaultToSpeaker error:&err];
  [s setActive:YES error:&err];
  if (err) { reject(@"session", err.localizedDescription, err); return; }
  NSDictionary *settings = @{
    AVFormatIDKey: @(kAudioFormatMPEG4AAC),
    AVSampleRateKey: @16000.0,
    AVNumberOfChannelsKey: @1,
    AVEncoderBitRateKey: @32000,
    AVEncoderAudioQualityKey: @(AVAudioQualityMedium),
  };
  self.recorder = [[AVAudioRecorder alloc] initWithURL:[NSURL fileURLWithPath:path] settings:settings error:&err];
  if (err || !self.recorder) { reject(@"recorder", err.localizedDescription ?: @"recorder", err); return; }
  self.recorder.meteringEnabled = YES;
  self.recorder.delegate = self;
  self.interrupted = NO;
  if (![self.recorder recordForDuration:121.0]) { reject(@"record", @"could not start", nil); return; }
  resolve(@{ @"path": path });
}

// Level 0 to 1 (linear mapping of -50 to 0 dB), how long it has recorded, and the state
RCT_EXPORT_METHOD(level:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject) {
  AVAudioRecorder *r = self.recorder;
  if (!r) { resolve(@{ @"state": @"idle", @"level": @0, @"ms": @0 }); return; }
  if (self.interrupted) { resolve(@{ @"state": @"interrupted", @"level": @0, @"ms": @(r.currentTime * 1000) }); return; }
  [r updateMeters];
  float db = [r averagePowerForChannel:0];
  double lv = db < -50 ? 0 : (db + 50) / 50.0;
  resolve(@{ @"state": r.isRecording ? @"recording" : @"idle", @"level": @(lv), @"ms": @(r.currentTime * 1000) });
}

RCT_EXPORT_METHOD(stop:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject) {
  AVAudioRecorder *r = self.recorder;
  if (!r) { reject(@"idle", @"not recording", nil); return; }
  NSTimeInterval t = r.currentTime;
  NSString *path = r.url.path;
  [r stop];
  self.recorder = nil;
  [[AVAudioSession sharedInstance] setActive:NO withOptions:AVAudioSessionSetActiveOptionNotifyOthersOnDeactivation error:nil];
  // After stopping, currentTime resets to zero, so use the file's actual length
  AVURLAsset *a = [AVURLAsset URLAssetWithURL:[NSURL fileURLWithPath:path] options:nil];
  double ms = CMTimeGetSeconds(a.duration) * 1000;
  if (!(ms > 0)) ms = t * 1000;
  resolve(@{ @"path": path, @"ms": @(ms) });
}

RCT_EXPORT_METHOD(cancel:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject) {
  AVAudioRecorder *r = self.recorder;
  if (r) {
    [r stop];
    [r deleteRecording];
    self.recorder = nil;
    [[AVAudioSession sharedInstance] setActive:NO withOptions:AVAudioSessionSetActiveOptionNotifyOthersOnDeactivation error:nil];
  }
  resolve(@YES);
}

RCT_EXPORT_METHOD(duration:(NSString *)path resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject) {
  AVURLAsset *a = [AVURLAsset URLAssetWithURL:[NSURL fileURLWithPath:path] options:nil];
  double s = CMTimeGetSeconds(a.duration);
  resolve(@(s > 0 ? s * 1000 : 0));
}

RCT_EXPORT_METHOD(play:(NSString *)path resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject) {
  NSError *err = nil;
  if (!self.player || ![self.playingPath isEqualToString:path]) {
    [self.player stop];
    [[AVAudioSession sharedInstance] setCategory:AVAudioSessionCategoryPlayback error:nil];
    [[AVAudioSession sharedInstance] setActive:YES error:nil];
    self.player = [[AVAudioPlayer alloc] initWithContentsOfURL:[NSURL fileURLWithPath:path] error:&err];
    if (err || !self.player) { reject(@"player", err.localizedDescription ?: @"player", err); return; }
    self.player.delegate = self;
    self.playingPath = path;
  }
  [self.player play];
  resolve(@YES);
}

RCT_EXPORT_METHOD(pause:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject) {
  [self.player pause];
  resolve(@YES);
}

RCT_EXPORT_METHOD(playStatus:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject) {
  AVAudioPlayer *p = self.player;
  if (!p) { resolve(@{ @"playing": @NO, @"posMs": @0, @"durMs": @0, @"path": [NSNull null] }); return; }
  resolve(@{ @"playing": @(p.isPlaying), @"posMs": @(p.currentTime * 1000), @"durMs": @(p.duration * 1000), @"path": self.playingPath ?: [NSNull null] });
}

- (void)audioPlayerDidFinishPlaying:(AVAudioPlayer *)player successfully:(BOOL)flag {
  player.currentTime = 0;
}

RCT_EXPORT_METHOD(haptic) {
  UIImpactFeedbackGenerator *g = [[UIImpactFeedbackGenerator alloc] initWithStyle:UIImpactFeedbackStyleLight];
  [g impactOccurred];
}

@end
