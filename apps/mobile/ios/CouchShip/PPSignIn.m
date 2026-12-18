// Method table that PPSignIn.swift exposes to React Native (modules written in Swift must be registered here).
#import <React/RCTBridgeModule.h>

@interface RCT_EXTERN_MODULE(PPSignIn, NSObject)
RCT_EXTERN_METHOD(apple:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(appleNonce:(NSString *)nonce resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(webAuth:(NSString *)url callbackScheme:(NSString *)callbackScheme resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
@end
