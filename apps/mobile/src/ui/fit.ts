// When a line does not fit, shrink the text a little, but not below the given font size, and only then use "...".
// iPhone On iPhone RN 0.82 does not recognise minimumFontScale (it would keep shrinking to size 4; a French walkthrough found titles too small to read), it recognises minimumFontSize,
// but the JS text component does not list it among the settings that can be passed down, so it is added here. When upgrading RN, check in RCTTextLayoutManager.mm whether minimumFontScale is recognised again.
import { Text } from 'react-native';

try {
  void Text; // load the text component first; the change only takes effect once it is registered
  require('react-native/Libraries/Renderer/shims/ReactNativeViewConfigRegistry').get('RCTText').validAttributes.minimumFontSize = true;
} catch {
  // not running on a phone (full-page render check)
}

/** Usage: <Text key={text} {...fit(17, 14)} style={{ fontSize: 17 }}>. Always give a key when the text can change: without remounting, after it gets longer it still uses the earlier short measurement and shrinks to the smallest size (seen on the "Notifications" row). */
export const fit = (size: number, min: number) => ({ numberOfLines: 1, adjustsFontSizeToFit: true, minimumFontScale: min / size, minimumFontSize: min });
