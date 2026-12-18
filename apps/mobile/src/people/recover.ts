// All devices lost: a new phone gets the ID back with the recovery code.
// After the new phone signs in as usual, the account key is on the lost devices (ensurePeopleKeys returns needs_join). Here:
//   1. fetch my identity record; 2. generate a new account key and sign an "account key change" with the recovery code and submit it (takes effect at once, contacts recognize it automatically);
//   3. re-sign the device list with the new key, leaving only this device (the lost ones are dropped, version plus one); 4. store the new key in the keychain. After that ensurePeopleKeys returns ready as usual.
// The profile key and claim key are new too: name and avatar must be uploaded again (the usual saveProfile). Pure logic; the keychain and API are supplied by the caller; testable under Node.
import type { PeopleApi } from './api.ts';
import type { BootstrapDeps } from './bootstrap.ts';
import { type DeviceList, newAccountKeys, PHONE_CAPS, withDevice } from './keys.ts';
import { rotateByRecovery } from './recovery.ts';

export type RecoverResult = 'ok' | 'bad_words' | 'net' | 'other';

export async function recoverWithCode(
  d: { api: Pick<PeopleApi, 'getIdentity' | 'appendIdentity' | 'getDeviceList' | 'putDeviceList'>; vault: Pick<BootstrapDeps['vault'], 'loadDevice' | 'saveAccount' | 'confirmAccount'>; me: { accountId: string; deviceId: string }; now?: () => Date },
  words: string[],
): Promise<RecoverResult> {
  const now = (d.now ?? (() => new Date()))().toISOString();
  try {
    const device = await d.vault.loadDevice();
    if (!device) return 'other';
    const chain = (await d.api.getIdentity()).identity.records;
    const fresh = newAccountKeys();
    const rot = rotateByRecovery(chain, words, fresh.accountSignPub, now);
    if (!rot) return 'bad_words';
    try {
      await d.api.appendIdentity([rot]);
    } catch (e) {
      // Signature mismatch (not this account recovery code, or one already replaced): 409
      if ((e as { status?: number }).status === 409) return 'bad_words';
      throw e;
    }
    // Store the key first (the server already accepted the new one): nothing is lost even if re-signing the list fails
    await d.vault.saveAccount(fresh, false);
    const { accountSignPriv: _p, ...pub } = fresh;
    await d.vault.confirmAccount({ ...pub });
    let prev: DeviceList | null = null;
    try {
      prev = (await d.api.getDeviceList(d.me.accountId)).device_list;
    } catch {
      prev = null;
    }
    const person = chain[0] ? (await d.api.getIdentity()).identity.person_id : undefined;
    const entry = { device_id: d.me.deviceId, kind: 'phone' as const, box_pub: device.boxPub, sign_pub: device.signPub, caps: PHONE_CAPS, added_at: now };
    const list = withDevice(prev ? { ...prev, devices: [] } : null, { accountId: d.me.accountId, personId: person, account: fresh, entry, now });
    await d.api.putDeviceList(list);
    return 'ok';
  } catch (e) {
    return (e as { status?: number }).status === 0 ? 'net' : 'other';
  }
}
