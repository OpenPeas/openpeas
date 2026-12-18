// For tests: hand an account its first identity record (normally done by bootstrap.ts) and return their person ID.
import type { Call } from './api.ts';
import { createIdentity, personIdOf, signHome } from './identity.ts';

export const TEST_SERVER = 'https://test.couchship.test';
export async function enroll(call: Call, local: string, acc: { accountSignPriv: string; accountSignPub: string }): Promise<string> {
  const now = new Date().toISOString();
  const record = createIdentity(acc, now);
  const person = personIdOf(record);
  await call('PUT', '/v1/people/identity', { record, home: signHome({ person_id: person, version: 1, server: TEST_SERVER, account_id: local, identity_seq: 0, issued_at: now }, acc.accountSignPriv) });
  return person;
}
