// Links the app is opened with: tapping the Dynamic Island or the ongoing notification (couchship://la/...), and the code on the computer scanned by the system camera (https://openpeas.com/pair#..., older computers use couchship.com).
// iOS uses UIScene, and under the new architecture React Native's own Linking.getInitialURL cannot get the cold-start one,
// so the cold-start link is recorded by SceneDelegate and handed over by the native module PPLinks; later ones go through Linking's 'url' event as usual
// (SceneDelegate turns it into RCTOpenURLNotification). Android uses Linking for both.
import { Linking, NativeModules, Platform } from 'react-native';

let initial: Promise<string | null> | null = null;

/** The link the app was cold-started with; every call within one run returns the same result. */
export function initialAppUrl(): Promise<string | null> {
  initial ??= (Platform.OS === 'ios' && NativeModules.PPLinks?.initialURL
    ? (NativeModules.PPLinks.initialURL() as Promise<string | null>)
    : Linking.getInitialURL()
  ).catch(() => null);
  return initial;
}

/** The first screen is drawn: the iOS launch screen (LaunchView.swift) can fade out. Calling it more than once is fine. */
export function launchReady(): void {
  if (Platform.OS === 'ios') NativeModules.PPLinks?.launchReady?.();
}

/** Hands both the cold-start link and later ones to `on`; returns an unsubscribe function. */
export function listenAppUrls(on: (url: string) => void): () => void {
  let live = true;
  void initialAppUrl().then((u) => {
    if (live && u) on(u);
  });
  const sub = Linking.addEventListener('url', ({ url }) => on(url));
  return () => {
    live = false;
    sub.remove();
  };
}
