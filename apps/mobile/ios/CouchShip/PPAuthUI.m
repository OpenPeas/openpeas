// Registration of PPAuthUI.swift with React Native (modules and native views written in Swift must be registered here).
#import <React/RCTBridgeModule.h>
#import <React/RCTViewManager.h>

@interface RCT_EXTERN_MODULE(PPAppleButtonManager, RCTViewManager)
RCT_EXPORT_VIEW_PROPERTY(buttonType, NSString)
RCT_EXPORT_VIEW_PROPERTY(dark, BOOL)
RCT_EXPORT_VIEW_PROPERTY(onAppleTap, RCTDirectEventBlock)
@end

@interface RCT_EXTERN_MODULE(PPSafari, NSObject)
RCT_EXTERN_METHOD(open:(NSString *)url resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
@end
