// Registration of PPBackground.swift with React Native.
#import <React/RCTBridgeModule.h>
#import <React/RCTEventEmitter.h>

@interface RCT_EXTERN_MODULE(PPBackground, RCTEventEmitter)
RCT_EXTERN_METHOD(leave:(BOOL)on resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(left)
RCT_EXTERN_METHOD(done:(NSString *)id)
RCT_EXTERN_METHOD(takePending:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
@end
