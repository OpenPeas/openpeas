// Registration of PPNative.swift with React Native (modules and native views written in Swift must be registered here).
#import <React/RCTBridgeModule.h>
#import <React/RCTViewManager.h>

@interface RCT_EXTERN_MODULE(PPSymbolManager, RCTViewManager)
RCT_EXPORT_VIEW_PROPERTY(name, NSString)
RCT_EXPORT_VIEW_PROPERTY(size, CGFloat)
RCT_EXPORT_VIEW_PROPERTY(weight, NSString)
RCT_EXPORT_VIEW_PROPERTY(color, UIColor)
@end

@interface RCT_EXTERN_MODULE(PPGlassManager, RCTViewManager)
RCT_EXPORT_VIEW_PROPERTY(corner, CGFloat)
RCT_EXPORT_VIEW_PROPERTY(tint, UIColor)
RCT_EXPORT_VIEW_PROPERTY(lively, BOOL)
@end

@interface RCT_EXTERN_MODULE(PPMenuManager, RCTViewManager)
RCT_EXPORT_VIEW_PROPERTY(items, NSDictionaryArray)
RCT_EXPORT_VIEW_PROPERTY(corner, CGFloat)
RCT_EXPORT_VIEW_PROPERTY(onMenuPick, RCTDirectEventBlock)
RCT_EXPORT_VIEW_PROPERTY(wrap, BOOL)
RCT_EXPORT_VIEW_PROPERTY(backing, UIColor)
@end

@interface RCT_EXTERN_MODULE(PPMenuButtonManager, RCTViewManager)
RCT_EXPORT_VIEW_PROPERTY(items, NSDictionaryArray)
RCT_EXPORT_VIEW_PROPERTY(title, NSString)
RCT_EXPORT_VIEW_PROPERTY(say, NSString)
RCT_EXPORT_VIEW_PROPERTY(off, BOOL)
RCT_EXPORT_VIEW_PROPERTY(onMenuPick, RCTDirectEventBlock)
@end

@interface RCT_EXTERN_MODULE(PPHaptics, NSObject)
RCT_EXTERN_METHOD(play:(NSString *)kind)
@end

@interface RCT_EXTERN_MODULE(PPNet, NSObject)
RCT_EXTERN_METHOD(status:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
@end

@interface RCT_EXTERN_MODULE(PPClipboard, NSObject)
RCT_EXTERN_METHOD(copy:(NSString *)text)
@end
