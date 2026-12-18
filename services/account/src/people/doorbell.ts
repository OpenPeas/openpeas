// Doorbell (clone and contacts S2, architecture-people 3.4): when an item is stored in a mailbox, send each device under the recipient account that registered the contacts capability (people/1)
// a payload-less small message telling it to fetch: topic pp/v1/d/{device}/from/svc/people, {"t":"inbox","seq":N}, QoS 0, not retained, 30-second expiry.
// When an add-person request arrives or the other side accepts, send {"t":"contacts"} (tells it to refetch requests and the contact list).
// Old devices without the capability are not sent to (old versions cannot receive the new topic at all, section 12). A lost doorbell does not matter: the device fetches once when it connects to the relay, returns to the foreground, or receives a push.
// An error while ringing the doorbell is logged as one line and does not affect the response of sending the message.
import type { Ctx } from '../context.ts'
import { q } from '../db.ts'
import { PEOPLE_CAP } from '../contacts/blocks.ts'

export const DOORBELL_TOPIC = (deviceId: string) => `pp/v1/d/${deviceId}/from/svc/people`

// config: the clone's master switch changed, the computer rereads server-config at once (S6a, architecture-people 14.4)
// clone: the clone's online/offline state, home or settings changed, reread GET /v1/clone/settings (protocol-people section 9, "C5a addition")
export type Doorbell = { t: 'inbox'; seq: number } | { t: 'contacts' } | { t: 'config' } | { t: 'clone' }

/** Devices in the account that are in use and registered the contacts capability */
export async function peopleDevicesOf(ctx: Ctx, accountId: string): Promise<{ device_id: string; kind: string }[]> {
  return q<{ device_id: string; kind: string }>(
    ctx.db,
    `SELECT pd.device_id, d.kind FROM people_devices pd JOIN devices d ON d.id = pd.device_id AND d.account_id = pd.account_id
     WHERE pd.account_id = $1 AND d.status IN ('active', 'disabled') AND $2 = ANY (pd.caps)`,
    [accountId, PEOPLE_CAP],
  )
}

/** Ring each of these devices once; if deviceIds is not given, all devices in the account that registered the capability. */
export async function ring(ctx: Ctx, accountId: string, bell: Doorbell, deviceIds?: string[]): Promise<void> {
  try {
    const ids = deviceIds ?? (await peopleDevicesOf(ctx, accountId)).map((d) => d.device_id)
    const broker = ctx.broker as { publishDoorbell?: (topic: string, payload: string) => Promise<void> }
    if (typeof broker.publishDoorbell !== 'function') return
    const payload = JSON.stringify(bell)
    await Promise.all(ids.map((id) => broker.publishDoorbell!(DOORBELL_TOPIC(id), payload).catch(() => {})))
  } catch {
    ctx.warn?.('doorbell was not sent')
  }
}
