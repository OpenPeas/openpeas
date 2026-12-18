// Push notifications: ask for notification permission, get the APNs token, hand opened notifications to JS. No third-party libraries.
// - PPPushCenter: becomes the notification center delegate as soon as the app starts (installed in AppDelegate), so a notification tapped during a cold start is also received.
// - PPPush: the module exposed to JS. Events: token, tokenError (no token, usually because the push certificate or provisioning profile is missing), opened (a notification was tapped).
// Delivery on a real device is untested: needs an Apple developer account, an aps-environment provisioning profile and the APNs key on the server.
#import <React/RCTEventEmitter.h>
#import <React/RCTBridgeModule.h>
#import <UserNotifications/UserNotifications.h>
#import <UIKit/UIKit.h>

@class PPPush;

@interface PPPushCenter : NSObject <UNUserNotificationCenterDelegate>
@property (nonatomic, weak) PPPush *module;
@property (nonatomic, strong) NSDictionary *pendingOpen;
@property (nonatomic, copy) NSString *token;
@property (nonatomic, copy) NSString *tokenError;
/** The peer whose conversation is open in the foreground (JS people/native.ts setQuietPeer): their new messages make no sound and show no banner */
@property (nonatomic, copy) NSString *quietPeer;
+ (instancetype)shared;
+ (void)install;
@end

@interface PPPush : RCTEventEmitter
- (void)emit:(NSString *)name body:(id)body;
@end

@implementation PPPushCenter
+ (instancetype)shared {
  static PPPushCenter *c;
  static dispatch_once_t once;
  dispatch_once(&once, ^{ c = [PPPushCenter new]; });
  return c;
}
+ (void)install {
  PPPushCenter *c = [self shared];
  [UNUserNotificationCenter currentNotificationCenter].delegate = c;
  [[NSNotificationCenter defaultCenter] addObserver:c selector:@selector(onToken:) name:@"PPPushToken" object:nil];
  [[NSNotificationCenter defaultCenter] addObserver:c selector:@selector(onTokenError:) name:@"PPPushTokenError" object:nil];
}
- (void)onToken:(NSNotification *)n {
  self.token = n.object;
  self.tokenError = nil;
  [self.module emit:@"token" body:self.token];
}
- (void)onTokenError:(NSNotification *)n {
  self.tokenError = n.object;
  [self.module emit:@"tokenError" body:self.tokenError ?: @""];
}
// Show a banner even when the app is in the foreground (a new phone waiting for approval needs attention right away); while that person's conversation is open, their new messages make no sound and show no banner (the message is already on screen)
- (void)userNotificationCenter:(UNUserNotificationCenter *)center willPresentNotification:(UNNotification *)notification withCompletionHandler:(void (^)(UNNotificationPresentationOptions))completionHandler {
  NSDictionary *pp = notification.request.content.userInfo[@"pp"];
  NSString *quiet = self.quietPeer;
  if (quiet.length && [pp isKindOfClass:[NSDictionary class]] && [pp[@"kind"] isEqual:@"people_msg"] && [pp[@"peer"] isEqual:quiet]) {
    completionHandler(UNNotificationPresentationOptionNone);
    return;
  }
  completionHandler(UNNotificationPresentationOptionBanner | UNNotificationPresentationOptionList | UNNotificationPresentationOptionSound);
}
- (void)userNotificationCenter:(UNUserNotificationCenter *)center didReceiveNotificationResponse:(UNNotificationResponse *)response withCompletionHandler:(void (^)(void))completionHandler {
  NSDictionary *pp = response.notification.request.content.userInfo[@"pp"];
  NSDictionary *body = [pp isKindOfClass:[NSDictionary class]] ? pp : @{};
  if (self.module) [self.module emit:@"opened" body:body];
  else self.pendingOpen = body;
  completionHandler();
}
@end

@implementation PPPush {
  BOOL _listening;
}
RCT_EXPORT_MODULE(PPPush)
+ (BOOL)requiresMainQueueSetup { return YES; }
- (NSArray<NSString *> *)supportedEvents { return @[ @"token", @"tokenError", @"opened" ]; }
- (void)startObserving {
  _listening = YES;
  [PPPushCenter shared].module = self;
}
- (void)stopObserving {
  _listening = NO;
}
- (void)emit:(NSString *)name body:(id)body {
  if (_listening) [self sendEventWithName:name body:body];
}

static NSString *statusName(UNAuthorizationStatus s) {
  switch (s) {
    case UNAuthorizationStatusAuthorized:
    case UNAuthorizationStatusProvisional:
    case UNAuthorizationStatusEphemeral: return @"granted";
    case UNAuthorizationStatusDenied: return @"denied";
    default: return @"undetermined";
  }
}

RCT_EXPORT_METHOD(getStatus:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject) {
  [[UNUserNotificationCenter currentNotificationCenter] getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings *settings) {
    resolve(statusName(settings.authorizationStatus));
  }];
}

// Show the system notification permission prompt; once allowed, request the token
RCT_EXPORT_METHOD(requestPermission:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject) {
  [[UNUserNotificationCenter currentNotificationCenter] requestAuthorizationWithOptions:(UNAuthorizationOptionAlert | UNAuthorizationOptionSound | UNAuthorizationOptionBadge)
                                                                      completionHandler:^(BOOL granted, NSError *error) {
    if (granted) dispatch_async(dispatch_get_main_queue(), ^{ [[UIApplication sharedApplication] registerForRemoteNotifications]; });
    resolve(@(granted));
  }];
}

RCT_EXPORT_METHOD(setQuietPeer:(NSString *)peer) {
  NSString *p = [peer isKindOfClass:[NSString class]] ? [peer copy] : nil;
  dispatch_async(dispatch_get_main_queue(), ^{ [PPPushCenter shared].quietPeer = p; });
}
RCT_EXPORT_METHOD(registerRemote) {
  dispatch_async(dispatch_get_main_queue(), ^{ [[UIApplication sharedApplication] registerForRemoteNotifications]; });
}

RCT_EXPORT_METHOD(lastToken:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject) {
  PPPushCenter *c = [PPPushCenter shared];
  resolve(@{ @"token": c.token ?: [NSNull null], @"error": c.tokenError ?: [NSNull null] });
}

// The notification tapped during a cold start (JS fetches it once it is ready)
RCT_EXPORT_METHOD(takeOpened:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject) {
  PPPushCenter *c = [PPPushCenter shared];
  NSDictionary *p = c.pendingOpen;
  c.pendingOpen = nil;
  c.module = self;
  resolve(p ?: [NSNull null]);
}

// Today suggestions "morning reminder": a local timed reminder on the phone, independent of the computer being awake or the server.
// { id, at (ms), title, body, pp }: scheduling the same id again replaces it; if at has already passed it fires immediately. Tapping goes through opened above (userInfo.pp).
RCT_EXPORT_METHOD(scheduleLocal:(NSDictionary *)o resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject) {
  NSString *rid = o[@"id"];
  if (![rid isKindOfClass:[NSString class]]) { resolve([NSNull null]); return; }
  UNMutableNotificationContent *c = [UNMutableNotificationContent new];
  c.title = [o[@"title"] isKindOfClass:[NSString class]] ? o[@"title"] : @"OpenPeas";
  c.body = [o[@"body"] isKindOfClass:[NSString class]] ? o[@"body"] : @"";
  c.sound = [UNNotificationSound defaultSound];
  if ([o[@"pp"] isKindOfClass:[NSDictionary class]]) c.userInfo = @{ @"pp": o[@"pp"] };
  NSTimeInterval wait = [o[@"at"] doubleValue] / 1000.0 - [[NSDate date] timeIntervalSince1970];
  UNNotificationTrigger *t = [UNTimeIntervalNotificationTrigger triggerWithTimeInterval:MAX(1, wait) repeats:NO];
  UNNotificationRequest *r = [UNNotificationRequest requestWithIdentifier:rid content:c trigger:t];
  [[UNUserNotificationCenter currentNotificationCenter] addNotificationRequest:r withCompletionHandler:^(NSError *error) {
    resolve([NSNull null]);
  }];
}

RCT_EXPORT_METHOD(cancelLocal:(NSString *)rid resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject) {
  [[UNUserNotificationCenter currentNotificationCenter] removePendingNotificationRequestsWithIdentifiers:@[ rid ]];
  resolve([NSNull null]);
}

// CouchShip notifications still in the notification center ("dismiss when done"): [{ id, at (ms), pp }]
RCT_EXPORT_METHOD(getDelivered:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject) {
  [[UNUserNotificationCenter currentNotificationCenter] getDeliveredNotificationsWithCompletionHandler:^(NSArray<UNNotification *> *list) {
    NSMutableArray *out = [NSMutableArray array];
    for (UNNotification *n in list) {
      id pp = n.request.content.userInfo[@"pp"];
      [out addObject:@{
        @"id": n.request.identifier ?: @"",
        @"at": @((long long)([n.date timeIntervalSince1970] * 1000)),
        @"pp": [pp isKindOfClass:[NSDictionary class]] ? pp : [NSNull null],
      }];
    }
    resolve(out);
  }];
}

// Remove these notifications from the notification center (an item counts as done wherever it was finished)
RCT_EXPORT_METHOD(removeDelivered:(NSArray *)ids resolve:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject) {
  NSMutableArray<NSString *> *keep = [NSMutableArray array];
  for (id x in ids) if ([x isKindOfClass:[NSString class]]) [keep addObject:x];
  [[UNUserNotificationCenter currentNotificationCenter] removeDeliveredNotificationsWithIdentifiers:keep];
  resolve([NSNull null]);
}

// Development builds use sandbox, release builds use production (the server picks the APNs address by this)
RCT_EXPORT_METHOD(environment:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject) {
#if DEBUG
  resolve(@"sandbox");
#else
  resolve(@"production");
#endif
}
@end
