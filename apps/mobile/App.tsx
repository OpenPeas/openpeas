// Entry: theme, i18n, sign-in state, root navigation.
import React, { useEffect, useState } from 'react';
import 'react-native-get-random-values';
import { Buffer } from 'buffer';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ThemeProvider } from './src/theme/ThemeProvider';
import { SessionProvider } from './src/services/session';
import { forgetNavState, RootNavigator } from './src/nav/RootNavigator';
import { ErrorGuard } from './src/ui/ErrorGuard';
import { ConfirmHost } from './src/ui/kit';
import { WindowControlsInset } from './src/ui/WindowControlsInset';
import './src/i18n';
import { AppState } from 'react-native';
import { startVoice } from './src/voice/store';
import { loadLangChoice } from './src/i18n/choice';
import { loadLook } from './src/theme/appearance';
import { loadBackTo } from './src/nav/keep.ts';
import { startSentPics } from './src/sync/sentPicsFs';

// Sync is started by pairing (boot in src/pairing/store.ts): when signed in and connected to the computer, fetch the relay credentials; dev builds with no computer connected fall back to local config.

// Some libraries need a global Buffer (RN does not have one).
(globalThis as any).Buffer = (globalThis as any).Buffer ?? Buffer;

// Voice-message recording list: read at launch, delete entries older than 30 days; check again when returning to the foreground
void startVoice();
AppState.addEventListener('change', (st) => st === 'active' && void startVoice());
// Images the user sent (kept 30 days): read the records at launch, delete those older than 30 days
void startSentPics();

export default function App() {
  // The user's chosen language and light/dark setting, and where they last were in a conversation (when the system killed the app in the background): read first, then draw, so the first screen does not flash the phone's language and appearance (reads local storage, a few tens of ms)
  const [langReady, setLangReady] = useState(false);
  useEffect(() => {
    void Promise.all([loadLangChoice(), loadLook(), loadBackTo()]).finally(() => setLangReady(true));
  }, []);
  if (!langReady) return null;
  return (
    <SafeAreaProvider>
      <WindowControlsInset>
        <ThemeProvider>
          <ErrorGuard onAgain={forgetNavState}>
            <SessionProvider>
              <ErrorGuard onAgain={forgetNavState}>
                <ConfirmHost>
                  <RootNavigator />
                </ConfirmHost>
              </ErrorGuard>
            </SessionProvider>
          </ErrorGuard>
        </ThemeProvider>
      </WindowControlsInset>
    </SafeAreaProvider>
  );
}
