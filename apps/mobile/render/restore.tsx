// @ts-nocheck
// How long it takes to read what is stored locally when the app opens: bundled the way the release build is, measured in the phone engine (Hermes); the data is made up, sized like a heavy user's
// (sync/fakeCache.ts; real ledgers and conversations are not used for measuring). Run: apps/mobile/render/restore.sh, about a minute.
// It runs the real code (sync/store.ts): first pretend it has been used for a while and quit, saving three copies; then reopen and measure two times:
//   "home has content": the small first-screen part is read and the UI gets the ledger (this is what the launch screen waits for);
//   "all read": the ledger, usage, today's suggestions and recently viewed conversations are all read back (before, the home page had to wait until this point to have content).
// Only compute time (decrypting, concatenating, parsing), without the time the system takes to read files from disk or draw to the screen; this computer is somewhat faster than a phone, so estimate 1.5 to 2 times on a phone.
// Exits with 1 if reading the first-screen part exceeds the limit.
import './prelude';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { newKeyPair } from '../src/crypto/e2e.ts';
import { b64encode } from '../src/sync/wire.ts';
import { prepareSync, stopSync, sync, syncSnapshot, whenFirstScreen } from '../src/sync/store.ts';
import { fakeCache } from '../src/sync/fakeCache.ts';

const g = globalThis, say = g.say;
// The command-line engine fires timers immediately however long they wait: the long-waiting ones (saved every few seconds, waiting up to 10 seconds) are recorded and not fired
const now0 = g.setTimeout;
g.setTimeout = (f, ms = 0, ...a) => (ms < 40 ? now0(f, ms, ...a) : 0);
const tick = () => new Promise((f) => now0(f, 0));
const until = async (ok, what) => { for (let i = 0; i < 2_000_000; i++) { if (await ok()) return; await tick(); } throw new Error(`never got there: ${what}`); };
const bytes = (s) => { let n = 0; for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); n += c < 128 ? 1 : c < 2048 ? 2 : 3; } return n; };
const size = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${(n / 1024).toFixed(0)} KB`);

/** At most this long (ms, on this computer) for the first-screen part to be read and the UI to get the ledger. Normally about a third of it; it can double when the machine is busy, so there is slack */
const FIRST_LIMIT = 300;

async function main() {
  const pk = newKeyPair();
  const phone = { id: 'd_' + 'a'.repeat(24), agree_priv: b64encode(pk.privateKey), agree_pub: b64encode(pk.publicKey) };
  const over = [];
  // Hundreds of tasks; recently viewed conversations from few to many (conversations are the bulk: at most 30 stored, 300 messages each)
  for (const [name, tasks, talks, msgs] of [['~1 MB', 900, 2, 150], ['~5 MB', 900, 16, 300], ['~10 MB', 900, 30, 300]]) {
    const pc = { id: 'd_' + String(talks).padStart(24, 'b'), agree_pub: b64encode(newKeyPair().publicKey), label: 'Mac' };
    const data = fakeCache({ tasks, talks, msgs, now: Date.now() });
    // After some use: the ledger, today's suggestions and viewed conversations are all in hand
    prepareSync(phone, [pc]);
    await until(async () => (await AsyncStorage.getAllKeys()).length >= 0 && !!sync.coreOf('x'), 'sync started');
    for (let i = 0; i < 50; i++) await tick();
    sync.coreOf('x').importState(data);
    for (let i = 0; i < 20; i++) await tick();
    if (syncSnapshot().ledger?.tasks.length !== tasks) throw new Error('the ledger was not loaded');
    // Quit (saved the same way when going to the background): both the first-screen part and the whole thing are saved
    stopSync();
    await until(async () => { const ks = await AsyncStorage.getAllKeys(); return ks.includes(`pp.cache.${pc.id}`) && ks.includes(`pp.cache.${pc.id}.h`); }, 'save finished');
    const [big, first] = [await AsyncStorage.getItem(`pp.cache.${pc.id}`), await AsyncStorage.getItem(`pp.cache.${pc.id}.h`)];
    // Reopen
    const t0 = performance.now();
    prepareSync(phone, [pc]);
    let gate = 0;
    void whenFirstScreen(2500).then(() => (gate = performance.now() - t0));
    let tFirst = 0, nFirst = 0;
    await until(async () => {
      const l = syncSnapshot().ledger;
      if (l && !tFirst) { tFirst = performance.now() - t0; nFirst = l.tasks.length; }
      return !!l && l.tasks.length === tasks;
    }, 'all read');
    const tFull = performance.now() - t0;
    for (let i = 0; i < 5; i++) await tick();
    stopSync();
    for (let i = 0; i < 20; i++) await tick();
    say(`${name} (${tasks} tasks, ${talks} conversations of ${msgs} messages each; whole plaintext ${size(bytes(JSON.stringify(data)))}, stored as ciphertext ${size(big.length)}; first-screen ciphertext ${size(first.length)}, ${nFirst} tasks)`);
    say(`  home has content: ${tFirst.toFixed(0)} ms (the launch screen can close at: ${gate.toFixed(0)} ms); all read: ${tFull.toFixed(0)} ms (before, the home page waited until here)`);
    if (!gate || gate > FIRST_LIMIT) over.push(name);
    if (nFirst >= tasks) throw new Error('the first-screen part did not come out first');
  }
  say(over.length ? `RESTORE SLOW：${over.join(', ')}: reading the first-screen part exceeded ${FIRST_LIMIT} ms` : 'RESTORE OK');
}
main().catch((e) => say('RESTORE FAILED', e && e.stack ? e.stack : e));
