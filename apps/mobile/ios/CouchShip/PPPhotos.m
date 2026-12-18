// The photo library used by the app's own photo picker page (tap one to see it large first, then select).
// The system multi-select library only ticks on a tap and shows the large view only on long press, which cannot be changed, so the app lists the library itself with PhotoKit. Used only on iPhone / iPad;
// Android still uses the system photo picker (Google Play only allows gallery-type apps to read the whole library).
// - status / request: photo library authorization (authorized, limited, denied, notDetermined); when limited, manageLimited lets the person select a few more.
// - page: the most recent photos and videos, newest first, given page by page: one thumbnail file each (in the app's cache directory, made only once per item).
// - preview: one image for the large view (long side 1800).
// - pick: export the chosen item to send: photos are compressed to a long side of 2000, JPEG 0.8 (same as the earlier system library path);
//   videos export the original file and then go through the existing video compression step (src/sync/video.ts). Items in iCloud are downloaded first. No third-party library.
#import <React/RCTBridgeModule.h>
#import <React/RCTUtils.h>
#import <Photos/Photos.h>
#import <PhotosUI/PhotosUI.h>
#import <UIKit/UIKit.h>

@interface PPPhotos : NSObject <RCTBridgeModule>
@property (nonatomic, strong) PHFetchResult<PHAsset *> *assets;
@end

@implementation PPPhotos

RCT_EXPORT_MODULE(PPPhotos)

+ (BOOL)requiresMainQueueSetup { return NO; }

static NSString *statusName(PHAuthorizationStatus s) {
  switch (s) {
    case PHAuthorizationStatusAuthorized: return @"authorized";
    case PHAuthorizationStatusLimited: return @"limited";
    case PHAuthorizationStatusNotDetermined: return @"notDetermined";
    default: return @"denied";
  }
}

static NSString *cacheDir(NSString *sub) {
  NSString *base = NSSearchPathForDirectoriesInDomains(NSCachesDirectory, NSUserDomainMask, YES).firstObject;
  NSString *dir = [base stringByAppendingPathComponent:sub];
  [[NSFileManager defaultManager] createDirectoryAtPath:dir withIntermediateDirectories:YES attributes:nil error:nil];
  return dir;
}

static NSString *safeName(NSString *localId) {
  NSCharacterSet *bad = [[NSCharacterSet alphanumericCharacterSet] invertedSet];
  return [[localId componentsSeparatedByCharactersInSet:bad] componentsJoinedByString:@"_"];
}

RCT_EXPORT_METHOD(status:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject) {
  resolve(statusName([PHPhotoLibrary authorizationStatusForAccessLevel:PHAccessLevelReadWrite]));
}

RCT_EXPORT_METHOD(request:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject) {
  [PHPhotoLibrary requestAuthorizationForAccessLevel:PHAccessLevelReadWrite handler:^(PHAuthorizationStatus s) {
    resolve(statusName(s));
  }];
}

// Save an image to the library ("Save image"): needs only the "add photos" permission and does not read the library. Returns false when saving is not allowed, and the caller falls back to the system share sheet
RCT_EXPORT_METHOD(save:(NSString *)path resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject) {
  [PHPhotoLibrary requestAuthorizationForAccessLevel:PHAccessLevelAddOnly handler:^(PHAuthorizationStatus s) {
    if (s != PHAuthorizationStatusAuthorized && s != PHAuthorizationStatusLimited) { resolve(@NO); return; }
    [[PHPhotoLibrary sharedPhotoLibrary] performChanges:^{
      [PHAssetCreationRequest creationRequestForAssetFromImageAtFileURL:[NSURL fileURLWithPath:path]];
    } completionHandler:^(BOOL ok, NSError *e) { resolve(@(ok)); }];
  }];
}

// When only some photos may be viewed: the system "select more photos" sheet, and return after choosing
RCT_EXPORT_METHOD(manageLimited:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject) {
  dispatch_async(dispatch_get_main_queue(), ^{
    UIViewController *top = RCTPresentedViewController();
    if (!top) { resolve(@NO); return; }
    if (@available(iOS 15, *)) {
      [[PHPhotoLibrary sharedPhotoLibrary] presentLimitedLibraryPickerFromViewController:top completionHandler:^(NSArray<NSString *> *ids) {
        self.assets = nil;
        resolve(@YES);
      }];
    } else {
      [[PHPhotoLibrary sharedPhotoLibrary] presentLimitedLibraryPickerFromViewController:top];
      self.assets = nil;
      resolve(@YES);
    }
  });
}

- (PHFetchResult<PHAsset *> *)fetch:(BOOL)fresh {
  if (!self.assets || fresh) {
    PHFetchOptions *o = [PHFetchOptions new];
    o.sortDescriptors = @[[NSSortDescriptor sortDescriptorWithKey:@"creationDate" ascending:NO]];
    o.predicate = [NSPredicate predicateWithFormat:@"mediaType == %d || mediaType == %d", PHAssetMediaTypeImage, PHAssetMediaTypeVideo];
    self.assets = [PHAsset fetchAssetsWithOptions:o];
  }
  return self.assets;
}

static UIImage *imageOf(PHAsset *a, CGSize size, PHImageContentMode mode, BOOL exact) {
  __block UIImage *out = nil;
  PHImageRequestOptions *o = [PHImageRequestOptions new];
  o.synchronous = YES;
  o.networkAccessAllowed = YES;
  o.deliveryMode = PHImageRequestOptionsDeliveryModeHighQualityFormat;
  o.resizeMode = exact ? PHImageRequestOptionsResizeModeExact : PHImageRequestOptionsResizeModeFast;
  [[PHImageManager defaultManager] requestImageForAsset:a targetSize:size contentMode:mode options:o resultHandler:^(UIImage *img, NSDictionary *info) {
    if (img) out = img;
  }];
  return out;
}

static NSString *writeJpeg(UIImage *img, NSString *path, CGFloat q) {
  NSData *d = UIImageJPEGRepresentation(img, q);
  if (!d || ![d writeToFile:path atomically:YES]) return nil;
  return path;
}

// count items from offset: { total, items: [{ id, uri, w, h, video, duration }] }; fresh re-reads the library (a few more were just granted, or back to the foreground)
RCT_EXPORT_METHOD(page:(nonnull NSNumber *)offset count:(nonnull NSNumber *)count side:(nonnull NSNumber *)side fresh:(BOOL)fresh resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject) {
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
    PHFetchResult<PHAsset *> *all = [self fetch:fresh];
    NSInteger from = offset.integerValue, n = count.integerValue, total = all.count;
    CGFloat px = side.doubleValue * UIScreen.mainScreen.scale;
    NSString *dir = cacheDir(@"couchship-thumbs");
    NSMutableArray *items = [NSMutableArray new];
    for (NSInteger i = from; i < MIN(total, from + n); i++) {
      PHAsset *a = [all objectAtIndex:i];
      NSString *path = [dir stringByAppendingPathComponent:[NSString stringWithFormat:@"%@-%d.jpg", safeName(a.localIdentifier), (int)px]];
      if (![[NSFileManager defaultManager] fileExistsAtPath:path]) {
        UIImage *img = imageOf(a, CGSizeMake(px, px), PHImageContentModeAspectFill, NO);
        if (!img || !writeJpeg(img, path, 0.7)) continue;
      }
      [items addObject:@{
        @"id": a.localIdentifier,
        @"uri": [[NSURL fileURLWithPath:path] absoluteString],
        @"w": @(a.pixelWidth),
        @"h": @(a.pixelHeight),
        @"video": @(a.mediaType == PHAssetMediaTypeVideo),
        @"duration": @(a.duration),
      }];
    }
    resolve(@{ @"total": @(total), @"items": items });
  });
}

static PHAsset *assetOf(NSString *localId) {
  return [PHAsset fetchAssetsWithLocalIdentifiers:@[localId] options:nil].firstObject;
}

// One image for the large view: long side `side` points
RCT_EXPORT_METHOD(preview:(NSString *)localId side:(nonnull NSNumber *)side resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject) {
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
    PHAsset *a = assetOf(localId);
    if (!a) { reject(@"gone", @"not in the library any more", nil); return; }
    CGFloat px = side.doubleValue * UIScreen.mainScreen.scale;
    NSString *path = [cacheDir(@"couchship-previews") stringByAppendingPathComponent:[NSString stringWithFormat:@"%@-%d.jpg", safeName(localId), (int)px]];
    if (![[NSFileManager defaultManager] fileExistsAtPath:path]) {
      UIImage *img = imageOf(a, CGSizeMake(px, px), PHImageContentModeAspectFit, NO);
      if (!img || !writeJpeg(img, path, 0.85)) { reject(@"failed", @"could not read the photo", nil); return; }
    }
    resolve([[NSURL fileURLWithPath:path] absoluteString]);
  });
}

// Export the chosen item to send: { uri, name, size, mime, kind, durationS }
RCT_EXPORT_METHOD(pick:(NSString *)localId maxSide:(nonnull NSNumber *)maxSide resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject) {
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
    PHAsset *a = assetOf(localId);
    if (!a) { reject(@"gone", @"not in the library any more", nil); return; }
    NSString *stem = [NSString stringWithFormat:@"couchship-photo-%@", [[NSUUID UUID] UUIDString]];
    if (a.mediaType == PHAssetMediaTypeVideo) {
      PHVideoRequestOptions *o = [PHVideoRequestOptions new];
      o.networkAccessAllowed = YES;
      o.version = PHVideoRequestOptionsVersionCurrent;
      o.deliveryMode = PHVideoRequestOptionsDeliveryModeHighQualityFormat;
      [[PHImageManager defaultManager] requestAVAssetForVideo:a options:o resultHandler:^(AVAsset *av, AVAudioMix *mix, NSDictionary *info) {
        if (![av isKindOfClass:[AVURLAsset class]]) { reject(@"failed", @"could not read the video", nil); return; }
        NSURL *src = ((AVURLAsset *)av).URL;
        NSString *ext = src.pathExtension.length ? src.pathExtension.lowercaseString : @"mov";
        NSString *dst = [NSTemporaryDirectory() stringByAppendingPathComponent:[stem stringByAppendingPathExtension:ext]];
        NSError *err = nil;
        if (![[NSFileManager defaultManager] copyItemAtPath:src.path toPath:dst error:&err]) { reject(@"failed", err.localizedDescription, err); return; }
        NSNumber *size = [[NSFileManager defaultManager] attributesOfItemAtPath:dst error:nil][NSFileSize] ?: @0;
        resolve(@{
          @"uri": [[NSURL fileURLWithPath:dst] absoluteString],
          @"name": [@"video" stringByAppendingPathExtension:ext],
          @"size": size,
          @"mime": [ext isEqualToString:@"mp4"] ? @"video/mp4" : @"video/quicktime",
          @"kind": @"video",
          @"durationS": @(a.duration),
        });
      }];
      return;
    }
    CGFloat side = maxSide.doubleValue;
    CGFloat w = a.pixelWidth, h = a.pixelHeight, k = MIN(1.0, side / MAX(1.0, MAX(w, h)));
    UIImage *img = imageOf(a, CGSizeMake(round(w * k), round(h * k)), PHImageContentModeAspectFit, YES);
    NSString *dst = [NSTemporaryDirectory() stringByAppendingPathComponent:[stem stringByAppendingPathExtension:@"jpg"]];
    if (!img || !writeJpeg(img, dst, 0.8)) { reject(@"failed", @"could not read the photo", nil); return; }
    NSNumber *size = [[NSFileManager defaultManager] attributesOfItemAtPath:dst error:nil][NSFileSize] ?: @0;
    resolve(@{
      @"uri": [[NSURL fileURLWithPath:dst] absoluteString],
      @"name": @"photo.jpg",
      @"size": size,
      @"mime": @"image/jpeg",
      @"kind": @"image",
    });
  });
}

@end
