// Server config: can be fetched without signing in.
// The phone and computer remember only one account service address; the relay address, server name, supported sign-in methods and download address are all fetched from here.
// So people running their own server need not change the App, and the official server can change the relay address without shipping a new version.

import type { FastifyInstance } from 'fastify'
import type { Ctx } from '../context.ts'
import { checkInput } from '../http-input.ts'
import { peopleOf, termsCurrent } from '../people/common.ts'
import { serverKey, serverOrigin } from '../people/identity.ts'
import { clonePolicy } from '../clone/policy.ts'
import { VOICE_MAX_SEC } from '../voice/routes.ts'
import { webOf } from '../web/config.ts'
import { webSealer } from '../web/envelope.ts'

// API version (compatibility contract): an integer that only increases.
// When request fields or endpoints are added later, the server ships first and increments this number, and clients send the new fields only after seeing a new enough version (an old server answers 400 to unknown fields, BE-45).
// Version 2 (BE-30): adds POST /v1/push/event.
// Version 3 (BE-68): adds PUT and DELETE /v1/live-activity/token and POST /v1/push/live-activity; the response gains live_activity_plain.
// Version 4: the three requests that can create an account (email/verify, apple, google) gain the optional field terms_version,
// server-config gains privacy_url and terms_url.
// Version 5: server-config gains voice, adds POST /v1/voice/transcribe.
// Version 6: server-config gains min_app_version; requests may carry X-CouchShip-Client, and old clients get 426 upgrade_required.
// Version 7: adds POST /v1/auth/nonce; apple and google must carry nonce, with optional authorization_code and server_auth_code.
// Version 8: adds four endpoints for linking sign-in methods, /v1/account/link/...; the providers in GET /v1/me are unchanged.
// Version 9: adds POST /v1/account/reauth/apple and /google, which re-confirm the person with Apple or Google, only confirming and never creating an account.
// Version 10: contacts, mailbox, clone, web (architecture-people.md 15.1). S1 ships first: profile, contacts, blocks, reports, keys,
// device list, accepting the terms again (POST /v1/terms/accept); server-config gains terms_version and people_min_app_version.
// S6a (same version): public names, clone settings, web sign-in and visitor chat; server-config gains clone_policy, web_box_pub and web_sign_pub.
// Version 11: the foundation of unified ID (architecture-identity.md): identity records (PUT and GET /v1/people/identity, GET /v1/people/ids),
// device list gains person_id, envelope version 2; for devices registered with people/2, person ids in the contacts endpoints are all ps_...; server-config gains server and server_sign_pub.
// Version 12: short IDs (architecture-identity sections 4 and 5): /v1/ids/check, ticket, email/start, email/verify, claim, rename, me, settings, /v1/ids/{name};
// the add-person request card adds from_id for adds by ID and no longer carries an email; when the registry is on, POST /v1/clone/address returns 409 use_phone.
// Version 13: servers interoperate: /.well-known/couchship, /v1/peer/requests, /v1/peer/deliver, GET /v1/ids/person/{person id};
// the add-person endpoint gains server and person (when the other person is on another server).
export const API_VERSION = 13

export function registerServerConfigRoutes(app: FastifyInstance, ctx: Ctx): void {
  app.get('/v1/server-config', async (req, reply) => {
    checkInput(req)
    const c = ctx.config
    const keys = webOf(ctx).keys
    const sealer = keys ? webSealer(keys) : null
    reply.header('Cache-Control', 'public, max-age=300')
    return {
      schema: 1,
      api_version: API_VERSION,
      name: c.serverName ?? 'CouchShip',
      // This server's public address (written into "which server I am on" and envelopes); null if not configured, and the client uses the one it connected to
      server: serverOrigin(ctx) || null,
      server_sign_pub: serverKey(ctx).pub,
      relay_url: c.relayPublicUrl ?? null,
      login_methods: c.loginMethods ?? ['email'],
      downloads: c.downloads ?? {},
      // Whether live-activity pushes carry plain text (LIVE_ACTIVITY_PLAIN)
      live_activity_plain: c.liveActivityPlain !== false,
      // Privacy policy and terms of use: absent if not configured, and the App uses the website's
      ...(c.privacyUrl ? { privacy_url: c.privacyUrl } : {}),
      ...(c.termsUrl ? { terms_url: c.termsUrl } : {}),
      // Whether voice is available: when null the phone shows no microphone button
      voice: ctx.voice ? { provider: ctx.voice.displayName, max_sec: VOICE_MAX_SEC } : null,
      // Minimum client version: the phone and Mac compare themselves and show a full-page update prompt when lower
      min_app_version: c.minAppVersion ?? { ios: null, android: null, mac: null },
      // Current terms version: accounts below it get 428 terms_required from the contacts endpoints, and the App shows the terms dialog (architecture 13.5)
      terms_version: termsCurrent(ctx),
      // Minimum client version the contacts feature needs (architecture 15.1 item 8); below it only the contacts page prompts to update
      people_min_app_version: peopleOf(ctx).minAppVersion ?? { ios: null, android: null, mac: null },
      // The clone's master switch (architecture 14.4): whether the clone can reply directly and build things on the spot. When it changes the server rings the doorbell {"t":"config"} to online computers
      clone_policy: await clonePolicy(ctx),
      // Two public keys the server uses to seal envelopes and sign for web visitors (protocol-people section 9); null = this server has no web chat
      web_box_pub: sealer?.boxPub ?? null,
      web_sign_pub: sealer?.signPub ?? null,
    }
  })
}
