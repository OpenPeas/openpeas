// Where pictures the user sent are stored (sentPics.ts): on iPhone in the app's own data directory (Library, not shown in the Files app, not deleted when the system clears caches),
// on Android in the app's own files directory. The directory is excluded from iPhone's cloud backup (like voice recordings, pictures stay only on this phone; Android has backup turned off already). Wired up at app start: read the records, delete those older than 30 days; sign-out deletes everything (same as voice recordings).
import { Platform } from 'react-native';
import * as RNFS from '@dr.pogodin/react-native-fs';
import { sentPics } from './sentPics.ts';
import { uuid4 } from './wire.ts';

const dir = () => `${Platform.OS === 'ios' ? RNFS.LibraryDirectoryPath : RNFS.DocumentDirectoryPath}/couchship-sent`;

export function startSentPics(): Promise<void> {
  return sentPics.use({
    dir,
    mkdir: () => RNFS.mkdir(dir(), { NSURLIsExcludedFromBackupKey: true }),
    readText: async (p) => ((await RNFS.exists(p)) ? RNFS.readFile(p, 'utf8') : null),
    writeText: (p, text) => RNFS.writeFile(p, text, 'utf8'),
    copy: async (from, to) => {
      if (await RNFS.exists(to)) await RNFS.unlink(to);
      await RNFS.copyFile(from, to);
    },
    unlink: (p) => RNFS.unlink(p),
    names: async () => (await RNFS.readDir(dir())).map((f) => f.name),
    newId: () => `p_${uuid4().replace(/-/g, '')}`,
  });
}

/** Sign-out: delete all pictures the user sent */
export async function clearSentPics(): Promise<void> {
  sentPics.forget();
  try {
    for (const f of await RNFS.readDir(dir())) await RNFS.unlink(f.path).catch(() => {});
  } catch {
    // If the directory does not exist, nothing to do
  }
  await startSentPics().catch(() => {});
}
