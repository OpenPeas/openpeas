# A defect in React Native 0.82.1 (react-native#54859, official fix PR #55390, not yet in our version): when a phone system feature reports an error in the background,
# RN touches the JS engine on the wrong thread (calls that return nothing), or rethrows the error as is (calls that return a value); both crash the whole app,
# and Apple's crash log does not show which feature reported it. 1.0.0 (1) crashed twice on a real device, both times the former case (2026-12-04).
# This changes it so it no longer throws: it stores "which feature, what reason" in NSUserDefaults under csErrors (latest 5 entries, only on this phone, viewable in "About › Error log"), and the app keeps running.
# Only background calls are changed; synchronous calls still become JS errors. After an RN upgrade, if it no longer matches it fails loudly instead of silently doing nothing: check whether the new version fixed it, and if so delete this file.
def patch_rn_async_native_errors(rn_path)
  file = File.expand_path(File.join(rn_path, 'ReactCommon/react/nativemodule/core/platform/ios/ReactCommon/RCTTurboModule.mm'), __dir__)
  src = File.read(file, encoding: 'UTF-8')
  return if src.include?('CSKeepAsyncNativeError')

  helper = <<~OBJC
    // CouchShip: apps/mobile/ios/patch_rn.rb
    static void CSKeepAsyncNativeError(id module, const std::string &method, NSException *exception)
    {
      @try {
        NSArray<NSString *> *stack = exception.callStackSymbols ?: @[];
        NSString *text = [NSString stringWithFormat:@"%@.%s\\n%@: %@\\n%@",
                                                    NSStringFromClass([module class]),
                                                    method.c_str(),
                                                    exception.name,
                                                    exception.userInfo[@"RCTUntruncatedMessageKey"] ?: exception.reason,
                                                    [[stack subarrayWithRange:NSMakeRange(0, MIN(stack.count, 14))] componentsJoinedByString:@"\\n"]];
        NSLog(@"[couchship] native error kept, app goes on: %@", text);
        static NSLock *lock;
        static dispatch_once_t once;
        dispatch_once(&once, ^{ lock = [NSLock new]; });
        [lock lock];
        NSUserDefaults *d = [NSUserDefaults standardUserDefaults];
        NSMutableArray *list = [([d arrayForKey:@"csErrors"] ?: @[]) mutableCopy];
        [list insertObject:@{
          @"at" : @((long long)([NSDate date].timeIntervalSince1970 * 1000)),
          @"kind" : @"native",
          @"text" : text.length > 6000 ? [text substringToIndex:6000] : text,
        } atIndex:0];
        while (list.count > 5) [list removeLastObject];
        [d setObject:list forKey:@"csErrors"];
        [lock unlock];
      } @catch (NSException *e) {
        NSLog(@"[couchship] could not keep the error: %@", e);
      }
    }

  OBJC
  void_old = <<-OBJC
    } @catch (NSException *exception) {
      throw convertNSExceptionToJSError(runtime, exception, std::string{moduleName}, methodNameStr);
    } @finally {
  OBJC
  void_new = <<-OBJC
    } @catch (NSException *exception) {
      if (shouldVoidMethodsExecuteSync_) {
        throw convertNSExceptionToJSError(runtime, exception, std::string{moduleName}, methodNameStr);
      }
      CSKeepAsyncNativeError(strongModule, methodNameStr, exception);
    } @finally {
  OBJC
  promise_old = <<-OBJC
      } else {
        @throw exception;
      }
  OBJC
  promise_new = <<-OBJC
      } else {
        CSKeepAsyncNativeError(strongModule, methodNameStr, exception);
      }
  OBJC
  anchor = "id ObjCTurboModule::performMethodInvocation(\n"
  [anchor, void_old, promise_old].each do |s|
    raise "patch_rn.rb: could not find the section to change in RCTTurboModule.mm (did React Native get upgraded? see the top of patch_rn.rb)" unless src.scan(s).length == 1
  end
  out = src.sub(void_old) { void_new }.sub(promise_old) { promise_new }.sub(anchor) { helper + anchor }
  # Write the new file first, then swap it in: so a copy shared with other workspaces is not modified
  tmp = "#{file}.cs"
  File.write(tmp, out)
  File.rename(tmp, file)
end

# While typing pinyin before a character is chosen, the letters in the input box have no system underline.
# A defect in the React Native 0.82 new architecture (react-native#48497, #55257, #55059; fix PR #56082 was still unmerged on 12-08): RN puts a "transparent background color" into the default style of every input box
# (TextAttributes default backgroundColor = clear); when the system draws those pinyin letters it uses the default style with the typing style as the base,
# and with that entry present it does not draw the underline. Here, the two invisible styles, "transparent background color" and "a shadow with zero offset and zero blur", are removed from the typing style handed to the system;
# and when RN compares whether two pieces of text are the same, it treats them as absent (otherwise, while typing, the system's copy has no transparent background but RN's has, so every keystroke resets the text,
# and pinyin input gets interrupted halfway). Other styles (text color, font, background and shadow set by us) are left untouched.
# After an RN upgrade, if it no longer matches it fails loudly: check whether the new version fixed it, and if so delete this section and the matching line in the Podfile.
CS_IME_HELPER = <<~OBJC
  // CouchShip: apps/mobile/ios/patch_rn.rb (pinyin underline)
  static inline BOOL CSIsInvisibleTextAttribute(NSAttributedStringKey key, id value)
  {
    if ([key isEqualToString:NSBackgroundColorAttributeName] && [value isKindOfClass:[UIColor class]]) {
      return CGColorGetAlpha(((UIColor *)value).CGColor) == 0;
    }
    if ([key isEqualToString:NSShadowAttributeName] && [value isKindOfClass:[NSShadow class]]) {
      NSShadow *shadow = (NSShadow *)value;
      return CGSizeEqualToSize(shadow.shadowOffset, CGSizeZero) && shadow.shadowBlurRadius == 0;
    }
    return NO;
  }

  static inline NSDictionary<NSAttributedStringKey, id> *CSWithoutInvisibleTextAttributes(NSDictionary<NSAttributedStringKey, id> *attributes)
  {
    if (attributes == nil) {
      return attributes;
    }
    NSMutableDictionary<NSAttributedStringKey, id> *out = nil;
    for (NSAttributedStringKey key in @[ NSBackgroundColorAttributeName, NSShadowAttributeName ]) {
      if (CSIsInvisibleTextAttribute(key, attributes[key])) {
        out = out ?: [attributes mutableCopy];
        [out removeObjectForKey:key];
      }
    }
    return out ?: attributes;
  }

OBJC

def cs_patch_file(file, marker, anchor, edits)
  src = File.read(file, encoding: 'UTF-8')
  return if src.include?(marker)

  ([anchor] + edits.map(&:first)).each do |s|
    raise "patch_rn.rb: could not find the section to change in #{File.basename(file)} (did React Native get upgraded? see the pinyin underline section of patch_rn.rb)" unless src.scan(s).length == 1
  end
  out = src
  edits.each { |old, new| out = out.sub(old) { new } }
  out = out.sub(anchor) { CS_IME_HELPER + anchor }
  # Write the new file first, then swap it in: so a copy shared with other workspaces is not modified
  tmp = "#{file}.cs"
  File.write(tmp, out)
  File.rename(tmp, file)
end

def patch_rn_ime_underline(rn_path)
  root = File.expand_path(rn_path, __dir__)
  marker = 'CSWithoutInvisibleTextAttributes'

  # Multi-line input (the writing box on the conversation page and the new task page): keep the default style as is, and remove the two invisible entries from the typing style handed to the system
  cs_patch_file(File.join(root, 'Libraries/Text/TextInput/Multiline/RCTUITextView.mm'), marker,
                "@implementation RCTUITextView {\n",
                [["  _defaultTextAttributes = defaultTextAttributes;\n  self.typingAttributes = defaultTextAttributes;\n",
                  "  _defaultTextAttributes = defaultTextAttributes;\n  self.typingAttributes = CSWithoutInvisibleTextAttributes(defaultTextAttributes);\n"]])

  # Single-line input (search, naming): remove those two entries from the default style handed to the system, and keep the ones we record
  cs_patch_file(File.join(root, 'Libraries/Text/TextInput/Singleline/RCTUITextField.mm'), marker,
                "@implementation RCTUITextField {\n",
                [["  [super setDefaultTextAttributes:defaultTextAttributes];\n",
                  "  [super setDefaultTextAttributes:CSWithoutInvisibleTextAttributes(defaultTextAttributes)];\n"]])

  # Whenever the cursor moves RN resets the typing style from the character left of the cursor (which brings the transparent background back): remove them there too
  cs_patch_file(File.join(root, 'React/Fabric/Mounting/ComponentViews/TextInput/RCTTextInputComponentView.mm'), marker,
                "@implementation RCTTextInputComponentView {\n",
                [["    _backedTextInputView.typingAttributes = [_backedTextInputView.attributedText attributesAtIndex:samplePoint\n                                                                                    effectiveRange:NULL];\n",
                  "    _backedTextInputView.typingAttributes = CSWithoutInvisibleTextAttributes([_backedTextInputView.attributedText attributesAtIndex:samplePoint\n                                                                                    effectiveRange:NULL]);\n"]])

  # When comparing two pieces of text: treat the two invisible entries as the same as absent
  cs_patch_file(File.join(root, 'ReactCommon/react/renderer/textlayoutmanager/platform/ios/react/renderer/textlayoutmanager/RCTAttributedTextUtils.mm'), marker,
                "static BOOL RCTIsAttributeEffectivelySame(\n",
                [["  id attribute1 = attributes1[attributeKey] ?: insensitiveAttributes[attributeKey];\n  id attribute2 = attributes2[attributeKey] ?: insensitiveAttributes[attributeKey];\n",
                  "  id attribute1 = attributes1[attributeKey] ?: insensitiveAttributes[attributeKey];\n  id attribute2 = attributes2[attributeKey] ?: insensitiveAttributes[attributeKey];\n  if (CSIsInvisibleTextAttribute(attributeKey, attribute1)) {\n    attribute1 = nil;\n  }\n  if (CSIsInvisibleTextAttribute(attributeKey, attribute2)) {\n    attribute2 = nil;\n  }\n  if (attribute1 == nil && attribute2 == nil) {\n    return YES;\n  }\n"]])
end
