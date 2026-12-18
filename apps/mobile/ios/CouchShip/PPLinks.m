// Registration of PPLinks in SceneDelegate.swift with React Native: the link carried on cold start (src/links/appLinks.ts).
#import <React/RCTBridgeModule.h>

@interface RCT_EXTERN_MODULE(PPLinks, NSObject)
RCT_EXTERN_METHOD(initialURL:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(launchReady)
@end
