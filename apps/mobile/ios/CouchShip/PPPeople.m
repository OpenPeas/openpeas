// Registration of PPPeople.swift with React Native (src/people/native.ts).
#import <React/RCTBridgeModule.h>

@interface RCT_EXTERN_MODULE(PPPeople, NSObject)
RCT_EXTERN_METHOD(checkSensitive:(NSString *)path resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(preview:(NSString *)path mime:(NSString *)mime resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(smallJpeg:(NSString *)b64 side:(nonnull NSNumber *)side maxBytes:(nonnull NSNumber *)maxBytes resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(cropJpeg:(NSString *)uri fx:(nonnull NSNumber *)fx fy:(nonnull NSNumber *)fy fw:(nonnull NSNumber *)fw fh:(nonnull NSNumber *)fh side:(nonnull NSNumber *)side maxBytes:(nonnull NSNumber *)maxBytes resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
// Short ID: transliterate a name to Latin letters for a fallback, App Attest proving this is the genuine app, a DeviceCheck token
RCT_EXTERN_METHOD(latin:(NSString *)text resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(phoneProof:(NSString *)hashB64 resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
@end
