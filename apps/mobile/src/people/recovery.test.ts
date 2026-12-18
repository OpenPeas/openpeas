// Recovery code: 12 words, the same derived key, and the two records (store recovery code and replace key by recovery code) pass verification under the identity record rules (same verifyIdentity as the server).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519';
import { b64encode } from '../sync/wire.ts';
import { createIdentity, verifyIdentity } from './identity.ts';
import { newRecoveryCode, recoveryKeyOf, recoverySetRecord, rotateByRecovery, suggestWords } from './recovery.ts';

const key = () => {
  const priv = ed25519.utils.randomPrivateKey();
  return { accountSignPriv: b64encode(priv), accountSignPub: b64encode(ed25519.getPublicKey(priv)) };
};

test('12 words: the same random number always gives the same words and key; one wrong or one missing word is rejected; case and whitespace do not matter', () => {
  const c = newRecoveryCode(new Uint8Array(16).fill(7));
  assert.equal(c.words.length, 12);
  assert.deepEqual(newRecoveryCode(new Uint8Array(16).fill(7)), c);
  assert.equal(recoveryKeyOf(c.words)?.pub, c.pub);
  assert.equal(recoveryKeyOf(c.words.map((w) => ` ${w.toUpperCase()} `))?.pub, c.pub);
  assert.equal(recoveryKeyOf(c.words.slice(0, 11)), null);
  assert.equal(recoveryKeyOf([...c.words.slice(0, 11), c.words[0] === 'zoo' ? 'abandon' : 'zoo']), null, 'checksum wrong');
  assert.deepEqual(suggestWords('aba'), ['abandon']);
  assert.deepEqual(suggestWords('a'), []);
});

test('store recovery code -> replace the account key with it: the whole chain verifies and the new key is the one finally accepted; one signed by another recovery code is rejected', () => {
  const k = key();
  const first = createIdentity(k, '2026-12-14T00:00:00.000Z');
  const code = newRecoveryCode();
  const set = recoverySetRecord([first], k.accountSignPriv, code.pub, '2026-12-14T00:01:00.000Z');
  const n = key();
  const rot = rotateByRecovery([first, set], code.words, n.accountSignPub, '2026-12-14T00:02:00.000Z')!;
  const id = verifyIdentity([first, set, rot]);
  assert.ok(id);
  assert.equal(id.keys[id.keys.length - 1], n.accountSignPub);
  assert.equal(id.recovery_pub, code.pub);
  const other = rotateByRecovery([first, set], newRecoveryCode().words, n.accountSignPub, '2026-12-14T00:02:00.000Z')!;
  assert.equal(verifyIdentity([first, set, other]), null);
});

test('new phone recovers with the recovery code: the submitted record verifies, the list is re-signed with the new key leaving only this device, version plus one; a recovery code of another account returns bad_words and stores nothing', async () => {
  const { recoverWithCode } = await import('./recover.ts');
  const { checkDeviceList, newDeviceKeys } = await import('./keys.ts');
  const k = key();
  const first = createIdentity(k, '2026-12-14T00:00:00.000Z');
  const code = newRecoveryCode();
  const set = recoverySetRecord([first], k.accountSignPriv, code.pub, '2026-12-14T00:01:00.000Z');
  let chain = [first, set];
  const old = { type: 'device_list', schema: 1, account_id: 'a_1', version: 3, issued_at: 'x', account_sign_pub: k.accountSignPub, devices: [{ device_id: 'd_lost' }], sig: 'x' } as never;
  let uploaded: any = null;
  const saved: any[] = [];
  const device = newDeviceKeys();
  const deps = {
    api: {
      getIdentity: async () => ({ identity: { person_id: 'ps_x', records: chain, home: {} as never } }),
      appendIdentity: async (rs: any[]) => {
        if (!verifyIdentity([...chain, ...rs])) throw Object.assign(new Error('c'), { status: 409 });
        chain = [...chain, ...rs];
        return { identity: { person_id: 'ps_x', records: chain, home: {} as never } };
      },
      getDeviceList: async () => ({ device_list: old }),
      putDeviceList: async (l: any) => ((uploaded = l), {}),
    },
    vault: { loadDevice: async () => device, saveAccount: async (a: any) => void saved.push(a), confirmAccount: async () => {} },
    me: { accountId: 'a_1', deviceId: 'd_new' },
  };
  assert.equal(await recoverWithCode(deps as never, newRecoveryCode().words), 'bad_words');
  assert.equal(saved.length, 0);
  assert.equal(await recoverWithCode(deps as never, code.words), 'ok');
  const id = verifyIdentity(chain)!;
  assert.equal(id.keys[id.keys.length - 1], saved[0].accountSignPub);
  assert.equal(uploaded.version, 4);
  assert.deepEqual(uploaded.devices.map((x: { device_id: string }) => x.device_id), ['d_new']);
  assert.ok(checkDeviceList(uploaded, { accountSignPub: saved[0].accountSignPub }).ok);
});
