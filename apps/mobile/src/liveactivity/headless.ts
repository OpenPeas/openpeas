// Android: when "Allow" or an option is tapped on the ongoing notification and the app process has been killed by the system, native code starts a background JS task (LiveActivityHeadlessService), and this is what it runs.
// No UI: restore login and connect to the computer (the same path as opening the app, services/resume.ts); startLiveActivity takes the answer native code stored and sends it the way Pane does,
// then finishes once native has no answers left waiting (sent, or timed out and marked "not delivered"), at most 25 seconds.
// iOS does not use this: in the background iOS starts the whole React Native app directly (AppDelegate.reactRootView).
import { NativeModules } from 'react-native'
import { resumeSavedSession } from '../services/resume.ts'

const MAX_MS = 25_000

export async function liveActivityHeadlessTask(): Promise<void> {
  const r = resumeSavedSession()
  if (!(await r.account)) return
  await r.started
  const end = Date.now() + MAX_MS
  const Native = NativeModules.PPLiveActivity
  while (Date.now() < end) {
    const n = await Native?.pendingCount?.().catch(() => 0)
    if (!n) return
    await new Promise<void>((res) => setTimeout(res, 500))
  }
}
