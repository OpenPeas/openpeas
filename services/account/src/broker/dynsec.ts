// Broker admin client: manages devices, roles and ACLs through $CONTROL/dynamic-security/v1 (Mosquitto dynamic security plugin).
// All pairing and revocation take effect live through here (verified).

import { randomUUID } from 'node:crypto'
import mqtt from 'mqtt'

const CONTROL = '$CONTROL/dynamic-security/v1'
const RESPONSE = '$CONTROL/dynamic-security/v1/response'

export class BrokerError extends Error {}

export class DynsecAdmin {
  private client: mqtt.MqttClient | null = null
  private waiting = new Map<string, (r: any) => void>()
  private url: string
  private user: string
  private password: string
  private serviceUser: string
  private servicePassword: string
  private service: mqtt.MqttClient | null = null

  constructor(url: string, user: string, password: string, serviceUser: string, servicePassword: string) {
    this.url = url
    this.user = user
    this.password = password
    this.serviceUser = serviceUser
    this.servicePassword = servicePassword
  }

  // Called at startup: the account service's own identity, may only publish under pp/v1/d/#, used to clean up retained messages.
  async ensureServiceIdentity(): Promise<void> {
    await this.tolerant([{ command: 'createRole', rolename: 'role-account-service', acls: [] }])
    await this.tolerant([
      {
        command: 'addRoleACL',
        rolename: 'role-account-service',
        acltype: 'publishClientSend',
        topic: 'pp/v1/d/#',
        allow: true,
      },
    ])
    // Unpairing and account deletion must find and clear every retained message between the pair (previously only the daily topic was cleared), so the service identity may subscribe to and receive pp/v1/d/#.
    // Everything received is end-to-end encrypted ciphertext; the account service looks only at topics and keeps no content.
    await this.tolerant([
      {
        command: 'addRoleACL',
        rolename: 'role-account-service',
        acltype: 'subscribePattern',
        topic: 'pp/v1/d/#',
        allow: true,
      },
    ])
    await this.tolerant([
      {
        command: 'addRoleACL',
        rolename: 'role-account-service',
        acltype: 'publishClientReceive',
        topic: 'pp/v1/d/#',
        allow: true,
      },
    ])
    await this.tolerant([
      {
        command: 'createClient',
        username: this.serviceUser,
        password: this.servicePassword,
        roles: [{ rolename: 'role-account-service' }],
      },
    ])
    await this.exec([
      { command: 'modifyClient', username: this.serviceUser, password: this.servicePassword },
      { command: 'enableClient', username: this.serviceUser },
    ])
  }

  // Ignore already-exists errors, throw the rest.
  private async tolerant(commands: Record<string, unknown>[]): Promise<void> {
    try {
      await this.exec(commands)
    } catch (e) {
      if (!/already/i.test((e as Error).message)) throw e
    }
  }

  async connect(): Promise<void> {
    if (this.client?.connected) return
    const client = await mqtt.connectAsync(this.url, {
      username: this.user,
      password: this.password,
      protocolVersion: 5,
      clean: true,
      clientId: `account-admin-${randomUUID().slice(0, 8)}`,
      reconnectPeriod: 1000,
      connectTimeout: 5000,
    })
    client.on('message', (topic, payload) => {
      if (topic !== RESPONSE) return
      const body = JSON.parse(payload.toString())
      for (const r of body.responses ?? []) {
        const fn = this.waiting.get(r.correlationData)
        if (fn) {
          this.waiting.delete(r.correlationData)
          fn(r)
        }
      }
    })
    await client.subscribeAsync(RESPONSE, { qos: 0 })
    this.client = client
  }

  /** Whether the admin connection is currently up (BE-63 metric, /healthz). mqtt.js reconnects by itself when it drops. */
  isConnected(): boolean {
    return this.client?.connected === true
  }

  async close(): Promise<void> {
    await this.client?.endAsync(true)
    await this.service?.endAsync(true)
    this.client = null
    this.service = null
  }

  // Run a batch of commands; throw if any one fails.
  async exec(commands: Record<string, unknown>[]): Promise<any[]> {
    await this.connect()
    const ids = commands.map(() => randomUUID())
    const replies = ids.map(
      (id) =>
        new Promise<any>((resolve, reject) => {
          const t = setTimeout(() => {
            this.waiting.delete(id)
            reject(new BrokerError('broker did not respond'))
          }, 5000)
          this.waiting.set(id, (r) => {
            clearTimeout(t)
            resolve(r)
          })
        }),
    )
    await this.client!.publishAsync(
      CONTROL,
      JSON.stringify({ commands: commands.map((c, i) => ({ ...c, correlationData: ids[i] })) }),
      { qos: 0 },
    )
    const results = await Promise.all(replies)
    const failed = results.find((r) => r.error)
    if (failed) throw new BrokerError(`broker command failed: ${failed.command} ${failed.error}`)
    return results
  }

  // Called once at startup: deny all publish and subscribe by default; only explicitly granted ones pass.
  async bootstrapDefaultDeny(): Promise<void> {
    await this.exec([
      {
        command: 'setDefaultACLAccess',
        acls: ['publishClientSend', 'publishClientReceive', 'subscribePattern', 'subscribeLiteral', 'unsubscribe'].map(
          (acltype) => ({ acltype, allow: false }),
        ),
      },
    ])
  }

  // New device: one role, one client, may only subscribe to and receive its own inbox.
  // clientid is pinned: the phone uses the device id, the computer uses "pc-" plus the device id (apps/mobile/src/sync/store.ts, crates/core/src/relay.rs),
  // so someone with their own credentials cannot connect with this clientId or kick this device off.
  async createDevice(deviceId: string, password: string, kind: 'phone' | 'pc' = 'phone'): Promise<void> {
    await this.exec([
      { command: 'createRole', rolename: roleOf(deviceId), acls: [] },
      {
        command: 'addRoleACL',
        rolename: roleOf(deviceId),
        acltype: 'subscribePattern',
        topic: `pp/v1/d/${deviceId}/#`,
        allow: true,
      },
      {
        command: 'addRoleACL',
        rolename: roleOf(deviceId),
        acltype: 'publishClientReceive',
        topic: `pp/v1/d/${deviceId}/#`,
        allow: true,
      },
      {
        command: 'createClient',
        username: deviceId,
        clientid: mqttClientIdOf(deviceId, kind),
        password,
        roles: [{ rolename: roleOf(deviceId) }],
      },
    ])
  }

  // Ensure this device's identity exists (BE-47: called when a computer joins an account by QR code): same role, ACL and client as createDevice; existing ones are reused without error.
  // Sent one by one: one "already exists" does not affect the others. The password is arbitrary here; the usable password is set when credentials are fetched (setPassword).
  async ensureDevice(deviceId: string, password: string, kind: 'phone' | 'pc' = 'pc'): Promise<void> {
    await this.tolerant([{ command: 'createRole', rolename: roleOf(deviceId), acls: [] }])
    await this.tolerant([
      {
        command: 'addRoleACL',
        rolename: roleOf(deviceId),
        acltype: 'subscribePattern',
        topic: `pp/v1/d/${deviceId}/#`,
        allow: true,
      },
    ])
    await this.tolerant([
      {
        command: 'addRoleACL',
        rolename: roleOf(deviceId),
        acltype: 'publishClientReceive',
        topic: `pp/v1/d/${deviceId}/#`,
        allow: true,
      },
    ])
    await this.tolerant([
      {
        command: 'createClient',
        username: deviceId,
        clientid: mqttClientIdOf(deviceId, kind),
        password,
        roles: [{ rolename: roleOf(deviceId) }],
      },
    ])
    // Identities created earlier were not bound to a clientid: add it (existing ones raise no error)
    await this.tolerant([{ command: 'setClientId', username: deviceId, clientid: mqttClientIdOf(deviceId, kind) }])
  }

  // Credential renewal: set a new password (the old one stops working immediately) and make sure the client is enabled.
  async setPassword(deviceId: string, password: string): Promise<void> {
    await this.exec([
      { command: 'modifyClient', username: deviceId, password },
      { command: 'enableClient', username: deviceId },
    ])
  }

  async disable(deviceId: string): Promise<void> {
    await this.exec([{ command: 'disableClient', username: deviceId }])
  }

  // Reclaim a device's identity on the broker (BE-45: called before creating the identity at phone registration and after a failed creation): client and role are deleted separately, "not found" is not an error.
  // Call only when the database has no such device (or this transaction just created it and has not committed): then any same-named identity on the broker can only be a leftover.
  async purgeDevice(deviceId: string): Promise<void> {
    for (const c of [
      { command: 'deleteClient', username: deviceId },
      { command: 'deleteRole', rolename: roleOf(deviceId) },
    ]) {
      try {
        await this.exec([c])
      } catch (e) {
        if (!/not found/i.test((e as Error).message)) throw e
      }
    }
  }

  async deleteDevice(deviceId: string): Promise<void> {
    await this.exec([
      { command: 'deleteClient', username: deviceId },
      { command: 'deleteRole', rolename: roleOf(deviceId) },
    ])
  }

  // Pairing: the computer can publish to the phone's inbox and the phone to the computer's inbox. Only topics starting with the sender itself are written.
  async addPair(pcId: string, phoneId: string): Promise<void> {
    await this.exec([
      {
        command: 'addRoleACL',
        rolename: roleOf(pcId),
        acltype: 'publishClientSend',
        topic: `pp/v1/d/${phoneId}/from/${pcId}/#`,
        allow: true,
      },
      {
        command: 'addRoleACL',
        rolename: roleOf(phoneId),
        acltype: 'publishClientSend',
        topic: `pp/v1/d/${pcId}/from/${phoneId}/#`,
        allow: true,
      },
    ])
  }

  // Delete one by one; "ACL not found" is not an error (BE-07): when the transaction that changes the password and removes it from the phone rolls back, ACLs already revoked on the broker are not restored,
  // and the pairing is still active in the database, so a retry must be able to run again.
  async removePair(pcId: string, phoneId: string): Promise<void> {
    for (const c of [
      {
        command: 'removeRoleACL',
        rolename: roleOf(pcId),
        acltype: 'publishClientSend',
        topic: `pp/v1/d/${phoneId}/from/${pcId}/#`,
      },
      {
        command: 'removeRoleACL',
        rolename: roleOf(phoneId),
        acltype: 'publishClientSend',
        topic: `pp/v1/d/${pcId}/from/${phoneId}/#`,
      },
    ]) {
      try {
        await this.exec([c])
      } catch (e) {
        if (!/not found/i.test((e as Error).message)) throw e
      }
    }
  }

  // Clear all retained messages under some topic prefixes: subscribe to "prefix/#", the broker immediately sends the retained messages below it,
  // collect topics for a short while, unsubscribe, then publish an empty retained message to each topic. Only topics are recorded; the content (ciphertext) is dropped.
  async clearRetainedUnder(prefixes: string[], waitMs = 300): Promise<number> {
    const svc = await this.serviceClient()
    const topics = new Set<string>()
    const onMsg = (topic: string, payload: Buffer, packet: { retain?: boolean }) => {
      if (packet.retain && payload.length > 0 && prefixes.some((p) => topic.startsWith(`${p}/`))) topics.add(topic)
    }
    svc.on('message', onMsg)
    try {
      const filters = prefixes.map((p) => `${p}/#`)
      await svc.subscribeAsync(filters, { qos: 1 })
      await new Promise((r) => setTimeout(r, waitMs))
      await svc.unsubscribeAsync(filters)
    } finally {
      svc.off('message', onMsg)
    }
    for (const t of topics) await svc.publishAsync(t, '', { qos: 1, retain: true })
    return topics.size
  }

  private async serviceClient(): Promise<mqtt.MqttClient> {
    if (!this.service?.connected) {
      this.service = await mqtt.connectAsync(this.url, {
        username: this.serviceUser,
        password: this.servicePassword,
        protocolVersion: 5,
        clean: true,
        clientId: `account-service-${randomUUID().slice(0, 8)}`,
        reconnectPeriod: 0,
        connectTimeout: 5000,
      })
    }
    return this.service
  }

  // Clear one retained message (publish an empty retained message). Sent with the account service's own identity, whose permission only reaches pp/v1/d/#.
  async clearRetained(topic: string): Promise<void> {
    await (await this.serviceClient()).publishAsync(topic, '', { qos: 1, retain: true })
  }

  /**
   * Doorbell (S2, architecture-people 3.4): publish a small payload-less message under the device's own topic to tell it to fetch its mailbox.
   * QoS 0, not retained, message expiry 30 seconds (MQTT 5 message expiry); sent with the account service's own identity (its permission already covers pp/v1/d/#, so no relay config change).
   * Only topics under pp/v1/d/{device}/from/svc/ are allowed; anything else is never sent.
   */
  async publishDoorbell(topic: string, payload: string): Promise<void> {
    if (!/^pp\/v1\/d\/d_[a-f0-9]{24}\/from\/svc\/[a-z]{1,16}$/.test(topic)) throw new Error('bad doorbell topic')
    await (await this.serviceClient()).publishAsync(topic, payload, {
      qos: 0,
      retain: false,
      properties: { messageExpiryInterval: 30 },
    })
  }
}

export const roleOf = (deviceId: string) => `role-${deviceId}`

/** The MQTT clientId a device must use to connect to the relay: the device id for a phone, pc-device id for a computer */
export const mqttClientIdOf = (deviceId: string, kind: 'phone' | 'pc'): string =>
  kind === 'pc' ? `pc-${deviceId}` : deviceId
