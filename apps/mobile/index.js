/**
 * @format
 */

import { AppRegistry } from 'react-native';
import { installErrorLog } from './src/errors/log';
import App from './App';
import { name as appName } from './app.json';
import { liveActivityHeadlessTask } from './src/liveactivity/headless';
import { backgroundHeadlessTask, startBackground } from './src/background/refresh';

installErrorLog();
AppRegistry.registerComponent(appName, () => App);
// Android: when a button on the ongoing notification is tapped and the app process has been killed, run in the background (no UI). Never called on iOS.
AppRegistry.registerHeadlessTask('PPLiveActivityAnswer', () => liveActivityHeadlessTask);
// Updates while the app is in the background (src/background/refresh.ts): on Android RefreshJob starts this task, on iOS native sends an event
AppRegistry.registerHeadlessTask('PPBackgroundRefresh', () => backgroundHeadlessTask);
startBackground();
