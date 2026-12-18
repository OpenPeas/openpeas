// Who is calling the endpoint: a sign-in session (phone) or a device signature (computer and phone).
import type { FastifyRequest } from 'fastify'
import { assertAccountActive } from '../admin/disabled.ts'
import type { Ctx } from '../context.ts'
import { q } from '../db.ts'
import { consumeChallenge, loadDevice } from '../devices/routes.ts'
import { forbidden, unauth } from '../errors.ts'
import { verifyEd25519 } from '../security/crypto.ts'
import { actionMessage } from '../security/messages.ts'
import { requireSession } from './routes.ts'

export interface DeviceActor {
  account_id: string
  device_id: string
  device: any
}

// Device signature verification: a nonce can be used only once (void whether or not the signature is right), and the signature content binds the method and path.
// Account ownership is not checked: a computer that has shown a code is not yet attached to an account, and still has to be able to look up its own code.
export async function verifyDeviceRequest(ctx: Ctx, req: FastifyRequest): Promise<any> {
  const deviceId = req.headers['x-device-id']
  const nonce = req.headers['x-nonce']
  const signature = req.headers['x-signature']
  if (typeof deviceId !== 'string' || typeof nonce !== 'string' || typeof signature !== 'string') throw unauth()
  const device = await loadDevice(ctx, deviceId)
  if (!device) throw unauth()
  const fresh = await consumeChallenge(ctx, deviceId, nonce)
  if (!fresh) throw unauth()
  const path = req.url.split('?')[0]
  if (!verifyEd25519(device.sign_public_key, actionMessage(deviceId, nonce, req.method, path), signature))
    throw unauth()
  if (device.status === 'revoked') throw forbidden('This device has been removed from the account', 'device_removed')
  await assertAccountActive(ctx.db, device.account_id)
  // Last seen: recorded on every signed request. A computer's "online" depends on it (online in GET /v1/access, see access/service.ts)
  const now = ctx.now()
  await q(ctx.db, 'UPDATE devices SET last_seen_ms = $2 WHERE id = $1', [deviceId, now])
  return { ...device, last_seen_ms: now }
}

// An active device in the account (computer or phone). Only device signatures are allowed, not sign-in sessions.
export async function requireDeviceActor(ctx: Ctx, req: FastifyRequest): Promise<DeviceActor> {
  const device = await verifyDeviceRequest(ctx, req)
  // No reason given: only unbound (the computer is not yet connected to an account) and disabled (credential expired, recovered by redoing the challenge) get here, and neither was removed;
  // a removed one (revoked) already got a 403 with device_removed in verifyDeviceRequest
  if (!device.account_id || device.status !== 'active') throw forbidden('This device is not in an account yet')
  return { account_id: device.account_id as string, device_id: device.id, device }
}

// Account management endpoints: a phone's sign-in session, or the signature of an active device in the account.
export async function requireActor(
  ctx: Ctx,
  req: FastifyRequest,
): Promise<{ account_id: string; device_id?: string; device?: any }> {
  if (req.headers.authorization) {
    const s = await requireSession(ctx, req)
    return { account_id: s.account_id }
  }
  return requireDeviceActor(ctx, req)
}
