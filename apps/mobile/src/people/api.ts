// Client for the contacts calls to the account service (architecture-people 15.1 items 1-23, api-account 2.15, samples in docs/protocol/samples/people/http/).
// Client only: the server side is written in parallel. How requests are sent is up to the caller (in the app a device-signed request, services/api.ts callAsDevice; in tests a fake server reply),
// so this file can be tested in Node (people/api.test.ts). Errors are thrown upward as the existing ApiError (status, code); the UI words them by code.
import type { HomeRecord, IdentityRecord, StoredIdentity } from './identity.ts';
import type { DeviceList } from './keys.ts';

export type Call = <T>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown) => Promise<T>;

export type Notify = 'all' | 'decisions' | 'muted';
export type Reach = 'ok' | 'needs_update' | 'unreachable';
export type Via = 'email' | 'code' | 'public_name' | 'public_link';

export type ContactRow = { account_id: string; email: string | null; since_ms: number; notify: Notify; sealed_profile_version: number | null; reach: Reach; /** Which of their codes I scanned to add them (returned only to the scanner) */ by_code?: string; /** Which server they are on: the server's address for someone on another server, null for someone on the same one as me; old servers don't send it */ server?: string | null };
export type PublicProfile = { display_name?: string; avatar_url?: string; one_liner?: string };
export type RequestRow = { request_id: string; from_account: string; from_email: string | null; via: Via; note?: string; /** The name and small avatar they attached when sending the request; absent from requests sent by older phones */ card?: RequestFace; public_profile?: PublicProfile; created_ms: number };
export type RequestFace = { name: string; avatar_jpeg_b64?: string };
export type BlockRow = { account_id: string; email?: string | null; public_profile?: PublicProfile; created_ms?: number; /** Which server they are on (address; someone on my own server is recorded as that server's address). The server gives null = same as mine; old servers don't send it */ server?: string | null };

/** All three can carry an extra note (one line of purpose, at most 200 characters). The add-contact page has no purpose box, so it is not sent */
/** server, person: the other side is on another server (the server accepts these only at api_version >= 13) */
export type AddBy = ({ by: 'email'; email: string } | { by: 'code'; code: string; server?: string; person?: string } | { by: 'public_name'; name: string; server?: string }) & { note?: string; /** My name and small avatar (JPEG <= 8 KB), shown only to the person receiving the request; filled in at send time */ card_name?: string; card_avatar_b64?: string };
export const ADD_NOTE_MAX = 200;

/** Report reasons (the five options in the contact profile spec); the server stores only this word and what the user wrote */
export type ReportReason = 'harassment' | 'scam' | 'impersonation' | 'inappropriate' | 'other';
export type ReportBody = {
  target_account: string;
  reason: ReportReason;
  /** The text written when "None of these, write my own" was chosen */
  note?: string;
  context: { thread?: string; ask_id?: string; page_id?: string };
  /** Included only if the user ticked "Attach the last 10 messages": the decrypted original text */
  attach_messages?: { msg_id: string; text: string; sent_at: string }[];
};

/**
 * From api_version 11 on, people use person ids (architecture-identity section 10): servers below 11 do not show the entry points for contacts and the clone.
 * Contacts switched to this version before public release; 10 was only used internally and is no longer supported.
 */
export const PEOPLE_API_VERSION = 11;

/** The user's own devices that registered a key but are not yet in the list (within 24 hours): an existing device uses this to verify the join signature and seal the challenge and welcome for it */
export type PendingDevice = { device_id: string; kind: string; name: string; box_pub: string; sign_pub: string; caps: string[]; registered_ms: number; pending: true };
export type DeviceListResp = { device_list: DeviceList; /** This person's identity record; absent for people who haven't upgraded */ identity?: StoredIdentity; pending_devices?: PendingDevice[] };
/** For upgrading: people I have dealt with; who the old id on that server is now */
export type IdRow = { was: string; person_id: string };
/** Maximum messages attached to a report (http-input array limit attach_messages <= 20; the UI says "Attach the last 10 messages") */
export const REPORT_ATTACH_MAX = 10;

const enc = encodeURIComponent;

export function peopleApi(call: Call) {
  return {
    // ---- Profile (1) ----
    putSealedProfile: (version: number, ciphertext: string) => call<Record<string, never>>('PUT', '/v1/profile/sealed', { version, ciphertext }),
    /** Whether a clone address has been created (only then is there a public profile) */
    cloneAddress: () => call<{ address?: string | null }>('GET', '/v1/clone/settings').then((r) => r.address ?? null),
    /** The public profile: the name and avatar shown on the web, in email, and on pages built later. A missing tagline stays as is; a missing avatar = no avatar */
    putPublicProfile: (p: { display_name: string; avatar_jpeg_b64?: string }) => call<Record<string, unknown>>('PUT', '/v1/profile/public', p),
    /** The user's or a contact's encrypted profile; 404 if never uploaded */
    getSealedProfile: (accountId: string) => call<{ account_id?: string; version: number; ciphertext: string; updated_ms?: number }>('GET', `/v1/profile/sealed/${enc(accountId)}`),
    /** An old account agrees to the new version of the terms (13.5) */
    acceptTerms: (termsVersion: number) => call<Record<string, never>>('POST', '/v1/terms/accept', { terms_version: termsVersion }),

    // ---- Contacts (2) ----
    /** Always 202 {ok:true}, whether or not that person exists (2.2); 429 own_daily_limit when today's own quota is used up */
    addContact: (by: AddBy) => call<{ ok: boolean }>('POST', '/v1/contacts/requests', by),
    /** Requests received (sent ones are not listed, so there is no withdraw either) */
    requests: () => call<{ items: RequestRow[] }>('GET', '/v1/contacts/requests'),
    accept: (requestId: string) => call<Record<string, unknown>>('POST', `/v1/contacts/requests/${enc(requestId)}/accept`, {}),
    /** Declining is not reported to the other side */
    decline: (requestId: string) => call<Record<string, unknown>>('POST', `/v1/contacts/requests/${enc(requestId)}/decline`, {}),
    contacts: () => call<{ items: ContactRow[] }>('GET', '/v1/contacts'),
    setNotify: (accountId: string, notify: Notify) => call<Record<string, unknown>>('PATCH', `/v1/contacts/${enc(accountId)}`, { notify }),
    removeContact: (accountId: string) => call<Record<string, never>>('DELETE', `/v1/contacts/${enc(accountId)}`),
    myCode: () => call<{ code: string }>('GET', '/v1/contacts/code'),
    rotateCode: () => call<{ code: string }>('POST', '/v1/contacts/code/rotate', {}),
    blocks: () => call<{ items: BlockRow[] }>('GET', '/v1/blocks'),
    block: (accountId: string) => call<Record<string, never>>('POST', '/v1/blocks', { account_id: accountId }),
    unblock: (accountId: string) => call<Record<string, never>>('DELETE', `/v1/blocks/${enc(accountId)}`),
    /** Delete the whole web conversation (it disappears for the visitor too) */
    dropWebThread: (thread: string) => call<Record<string, never>>('DELETE', `/v1/web/threads/${enc(thread)}`),
    report: (body: ReportBody) => call<{ report_id?: string }>('POST', '/v1/reports', body),

    // ---- Keys and device list (4.2, 4.3) ----
    putKeys: (body: { box_pub: string; sign_pub: string; caps: string[]; app_version: string }) => call<Record<string, never>>('PUT', '/v1/people/keys', body),
    /** My identity record; 404 if there is none yet */
    getIdentity: () => call<{ identity: StoredIdentity }>('GET', '/v1/people/identity'),
    /** Submit the first identity record (record + home), or only change "which server I am on" (home); when moving from another server submit the whole chain (records + home) */
    putIdentity: (b: { record?: IdentityRecord; records?: IdentityRecord[]; home: HomeRecord }) => call<{ identity: StoredIdentity }>('PUT', '/v1/people/identity', b),
    /** Moving: submit contacts and blocks on the new server */
    moveContacts: (items: { person_id: string; identity?: { records: unknown; home: unknown }; blocked?: boolean }[]) =>
      call<{ linked: number; waiting: number; skipped: number }>('POST', '/v1/people/move/contacts', { items }),
    /** Moving: tell the old server where I moved to (the new home, signed by the current account key) */
    moveAway: (home: HomeRecord) => call<{ moved_to: string }>('POST', '/v1/people/move/away', { home }),
    ids: () => call<{ items: IdRow[] }>('GET', '/v1/people/ids'),
    /** Append to the identity record (store, change the recovery code; exchange the recovery code for the account key) */
    appendIdentity: (records: IdentityRecord[]) => call<{ identity: StoredIdentity }>('POST', '/v1/people/identity/append', { records }),
    /** Accepted only while the server has no account key yet; 409 once it has one (this device must go through "tap Allow on another device") */
    putAccountKey: (accountSignPub: string) => call<Record<string, never>>('PUT', '/v1/people/account-key', { account_sign_pub: accountSignPub }),
    putDeviceList: (list: DeviceList) => call<Record<string, never>>('PUT', '/v1/people/device-list', list),
    /** Not returned while a pending request exists (so the initiator can't learn the other person registered); 404 if none */
    /** Fetching someone else's returns {device_list}; fetching your own adds pending_devices */
    getDeviceList: (accountId: string) => call<DeviceListResp>('GET', `/v1/people/device-list/${enc(accountId)}`),

    // ---- Push ----
    /**
     * When a conversation is opened and the unread count is cleared, tell the server which mailbox item was seen: if the desktop is open and had held back pushes, drop those before re-pushing.
     * With peer, the server drops only those held back for that sender (not other people's). Old servers lack this endpoint (404): returns false without error; other errors are thrown as usual
     */
    pushSeen: (uptoSeq: number, peer?: string) =>
      call<Record<string, unknown>>('POST', '/v1/people/push-seen', peer ? { upto_seq: uptoSeq, peer } : { upto_seq: uptoSeq }).then(
        () => true,
        (e: unknown) => {
          if ((e as { status?: number })?.status === 404) return false;
          throw e;
        },
      ),
  };
}
export type PeopleApi = ReturnType<typeof peopleApi>;

/** The clone and web visitor endpoints (owner side). */
export function cloneApi(call: Call) {
  return {
    /** Whether it has been woken, whether I chose online or offline, which computer it lives on, and whether that computer is on */
    settings: () => call<Record<string, unknown>>('GET', '/v1/clone/settings'),
    /** 409 home_offline when online is chosen but that computer is off; 409 conflict if not yet woken */
    setOnline: (online: boolean) => call<Record<string, unknown>>('PUT', '/v1/clone/online', { online }),
    threads: () => call<{ items: unknown[] }>('GET', '/v1/web/threads'),
    webReply: (thread: string, body: { text: string; by: 'owner'; client_id: string }) => call<{ reply_id: string; state: string; seq: number | null; server_ms: number }>('POST', `/v1/web/threads/${enc(thread)}/replies`, body),
    /** Sent only after approval: text is the edited version if edited. If the conversation moved on afterwards, 409 outdated */
    approveReply: (id: string, text?: string) => call<{ seq: number; server_ms: number }>('POST', `/v1/web/replies/${enc(id)}/approve`, text ? { text } : {}),
    /** This line will not be sent */
    /** Delete the intro page written for myself (made by someone else's clone) */
    deletePage: (id: string) => call<Record<string, unknown>>('DELETE', `/v1/clone/pages/${enc(id)}`),
    dropReply: (id: string) => call<Record<string, unknown>>('DELETE', `/v1/web/replies/${enc(id)}`),
  };
}
export type CloneApi = ReturnType<typeof cloneApi>;

/** Server error code -> which line the UI uses (i18n keys under contacts.*). Anything not listed falls back to "not connected" or "something went wrong". */
export function errorKey(e: unknown): 'net' | 'tooMany' | 'terms' | 'update' | 'other' {
  const code = (e as { code?: string })?.code;
  const status = (e as { status?: number })?.status;
  if (code === 'network' || status === 0) return 'net';
  if (code === 'own_daily_limit' || code === 'rate_limited' || status === 429) return 'tooMany';
  if (code === 'terms_required' || status === 428) return 'terms';
  if (code === 'upgrade_required' || status === 426) return 'update';
  return 'other';
}
