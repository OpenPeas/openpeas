// Sign-in state: the session's refresh token is stored in the system keychain (iOS Keychain, Android Keystore).
// The phone does not store the account password (it is sent to the server only at the moment of signing in; remembering the password is left to the system password autofill).
import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import { api, getServerConfig, IDP_REAUTH_API_VERSION, setOnAccountDisabled, setOnUnauthorized, type ApiError, type SessionTokens } from './api';
import { TERMS_VERSION } from '../screens/pairing/legal.ts';
import { isAccountDisabled } from './disabled.ts';
import { clearVoice } from '../voice/store';
import { clearSentPics } from '../sync/sentPicsFs';
import { accessToken, clearSession, loadLastEmail, loadSaved, saveLastEmail, saveSession, setSessionLostHandler, sessionLost, type SavedAccount } from './tokens.ts';
import { afterAccountDeleted, afterForget, afterSignIn, afterSignOut, beforeSwitchAccount, checkRemovedAfterSessionLost, existingIdentity, thisDeviceId } from '../pairing/store.ts';
import { startPush, stopPush } from '../push/push.ts';
import { startLiveActivity, stopLiveActivity } from '../liveactivity/liveActivity.ts';
import { takeResumedSession } from './resume.ts';
import { providerProfile } from './signIn';
import { clearPeople, markFreshLogin } from '../people/store.ts';

type Account = SavedAccount | null; // email is what was entered at sign-in (the account service's sign-in endpoint returns only the account id)
type SessionState = {
  ready: boolean;
  account: Account;
  /** Sign in with email and password. switching: switch to a different account (confirmed beforehand), clearing the previous account's keys and PCs first */
  signIn: (email: string, password: string, switching?: boolean) => Promise<void>;
  /** Sign up or forgot password: submit the verification code and password, and sign in once set */
  signUp: (challengeId: string, code: string, password: string, email: string, switching?: boolean) => Promise<void>;
  /** Apple and Google sign-in: idToken comes from the system sign-in sheet (services/signIn.ts), and email is the one in the id_token (null for a hidden email or none given) */
  /** nonce: the original server nonce that providerToken returned (old servers have none) */
  signInWith: (provider: 'apple' | 'google', idToken: string, email: string | null, switching?: boolean, nonce?: string) => Promise<void>;
  /**
   * Sign in once more with Apple or Google before account deletion. When the account the server returns differs from the current one (another Apple account was chosen) the session is not saved and
   * that session is signed out, throwing code=other_account: "confirm it is you" must not quietly switch to another account and then delete that one.
   */
  reauthWith: (provider: 'apple' | 'google', idToken: string, nonce?: string) => Promise<void>;
  /** Change password. A wrong old password throws invalid_credentials. */
  changePassword: (current: string, next: string) => Promise<void>;
  signOut: () => Promise<void>;
  /** Delete the account. Requires having signed in within the last 5 minutes, otherwise throws reauth_required. */
  deleteAccount: () => Promise<void>;
  /** The email remembered after sign-out */
  lastEmail: string | null;
  /** What the top of the sign-in page says: after account deletion, or after this phone was removed (the "Sign in again" case) */
  notice: 'deleted' | 'removed' | null;
  /** Sign out; when tapping "Sign in again" after being removed, pass 'removed' */
  signOutWith: (notice: 'removed' | null) => Promise<void>;
  /**
   * "This is someone else's phone, sign out and wipe": the server revokes the session and removes this phone,
   * the device clears the keychain and local data and goes back to the sign-in page without writing "Last signed in as". When offline it throws and clears nothing (the UI says a connection is needed).
   */
  signOutClean: () => Promise<void>;
  /**
   * Account disabled by an administrator: after the API returns 403 account_disabled the whole page is replaced by the disabled page. email is that account's email (null if unknown).
   * The session is cleared; the device key and connected PCs are kept, and signing in again with the same account after recovery picks up where it left off.
   */
  disabled: { email: string | null } | null;
  /** "Sign in with a different account": back to the sign-in page (the last email is still pre-filled, and signing in with the same account after recovery picks up where it left off) */
  leaveDisabled: () => void;
  /**
   * Move (people/moveFlow.ts): switch to the account on the new server. Unlike signing in with another account, nothing is cleared (contacts, keys, and chat history all go along);
   * before calling, moveFlow has already switched the address and re-attached the local data to the new account. Afterwards it registers the phone, connects to PCs, and registers push as usual.
   */
  adoptMoved: (session: SessionTokens, account: SavedAccount) => Promise<void>;
};

const Ctx = createContext<SessionState | null>(null);

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [ready, setReady] = useState(false);
  const [account, setAccount] = useState<Account>(null);
  const [lastEmail, setLastEmail] = useState<string | null>(null);
  const [notice, setNotice] = useState<'deleted' | 'removed' | null>(null);
  const [disabled, setDisabled] = useState<{ email: string | null } | null>(null);
  const accountRef = useRef<Account>(null);
  accountRef.current = account;
  const lastEmailRef = useRef<string | null>(null);
  lastEmailRef.current = lastEmail;

  // Account disabled: whichever request hits it first goes to the disabled page; like an invalid sign-in it clears only the sign-in, not the device key or connected PCs
  useEffect(() => {
    let clearing = false;
    setOnAccountDisabled(() => {
      const email = accountRef.current?.email ?? lastEmailRef.current ?? null;
      setDisabled((d) => d ?? { email });
      if (clearing) return;
      clearing = true;
      (async () => {
        const saved = await loadSaved().catch(() => null);
        await clearSession().catch(() => {});
        afterSignOut();
        const e = saved?.account.email ?? null;
        if (e) {
          await saveLastEmail(e).catch(() => {});
          setLastEmail(e);
        }
        setAccount(null);
        clearing = false;
      })();
    });
    return () => setOnAccountDisabled(null);
  }, []);
  // Rejected at sign-in (identity check passed, the account is disabled): the disabled page shows this sign-in's email, and the form shows no separate error
  const loginGuard = async (email: string | null, run: () => Promise<void>) => {
    try {
      await run();
    } catch (e) {
      if (isAccountDisabled(e)) {
        setDisabled({ email: email ? email.trim().toLowerCase() : null });
        return;
      }
      throw e;
    }
  };

  // Sign-in invalid (the server returned 401 and no new token can be obtained): like signing out it clears only the sign-in, goes back to the sign-in page, and pre-fills the email
  useEffect(() => {
    let handling = false;
    setSessionLostHandler(() => {
      if (handling) return;
      handling = true;
      (async () => {
        const saved = await loadSaved();
        await clearSession().catch(() => {});
        await clearVoice().catch(() => {});
        await clearSentPics().catch(() => {});
        afterSignOut();
        // Another phone changed the password: this phone's device credential is void too; ask once, and if it was removed the sign-in page says "removed"
        await checkRemovedAfterSessionLost().catch(() => {});
        if (saved?.account.email) {
          await saveLastEmail(saved.account.email).catch(() => {});
          setLastEmail(saved.account.email);
        }
        setAccount(null);
        handling = false;
      })();
    });
    setOnUnauthorized(sessionLost);
    return () => {
      setSessionLostHandler(null);
      setOnUnauthorized(null);
    };
  }, []);

  useEffect(() => {
    (async () => {
      try {
        // Switch the server address, restore the sign-in, register the phone, connect to PCs, register push (services/resume.ts; if the Android background task already started it, take the same one)
        const resumed = takeResumedSession();
        setLastEmail(await loadLastEmail().catch(() => null));
        const acct = await resumed.account;
        if (acct) setAccount(acct);
      } catch {
        // If the keychain cannot be read, treat it as signed out and do not block startup.
      } finally {
        setReady(true);
      }
    })();
  }, []);

  // After a successful sign-in all paths are the same: when switching account clear the previous one first, save the session, register the phone, connect to PCs, register push
  const finish = async (r: { session: SessionTokens; account: { id: string } }, email: string | null, switching?: boolean, method: SavedAccount['method'] = 'email', hint?: { name: string | null; picture: string | null }) => {
    if (switching) {
      await beforeSwitchAccount();
      await clearPeople();
      await clearVoice({ prefs: true });
      await clearSentPics().catch(() => {});
      await saveLastEmail(null);
      setLastEmail(null);
    }
    const acct: SavedAccount = { ...r.account, ...(email ? { email: email.trim().toLowerCase() } : {}), method };
    await saveSession(r.session, acct);
    // Just signed in: if no name or avatar has been set, show "What's your name?" before the home page
    markFreshLogin(hint);
    setNotice(null);
    setAccount(acct);
    void afterSignIn().then(() => Promise.all([startPush(), startLiveActivity()]));
  };

  const value: SessionState = {
    ready,
    account,
    lastEmail,
    notice,
    disabled,
    leaveDisabled() {
      setDisabled(null);
    },
    async adoptMoved(session, acct) {
      // The push token on the old server need not be deleted: when the old server turns this account into a stand-in the devices are voided together; and a dead old server cannot push anyway
      await saveSession(session, acct);
      if (acct.email) await saveLastEmail(acct.email).catch(() => {});
      setNotice(null);
      setAccount(acct);
      void afterSignIn().then(() => Promise.all([startPush(), startLiveActivity()]));
    },
    async signIn(email, password, switching) {
      await loginGuard(email, async () => finish(await api.emailLogin(email, password), email, switching));
    },
    async signUp(challengeId, code, password, email, switching) {
      // Password reset: carry this phone's device signature so this phone stays in the account (not sent when switching account: this phone belongs to the original account)
      const id = switching ? null : await existingIdentity();
      await loginGuard(email, async () => finish(await api.emailVerify(challengeId, code, password, id ?? undefined, TERMS_VERSION), email, switching));
    },
    async signInWith(provider, idToken, email, switching, nonce) {
      await loginGuard(email, async () => finish(await api.providerLogin(provider, idToken, undefined, TERMS_VERSION, nonce), email, switching, provider, providerProfile(idToken)));
    },
    async reauthWith(provider, idToken, nonce) {
      // Only confirm, do not create an account: formerly re-signing in with Apple / Google created a new account on the server for the wrong account when the wrong one was picked (SS-6).
      // Old servers lack this endpoint: do not fall back to the sign-in endpoint, tell the user to update the server (the official server is already new; self-hosted servers never offer Apple or Google anyway)
      const c = await getServerConfig().catch(() => null);
      if (!nonce || (c?.api_version ?? 1) < IDP_REAUTH_API_VERSION) throw Object.assign(new Error('server_too_old'), { code: 'server_too_old' });
      const tok = await accessToken();
      if (!tok || !account) throw Object.assign(new Error('unauthenticated'), { code: 'unauthenticated', status: 401 });
      try {
        await api.reauthProvider(tok, provider, idToken, nonce);
      } catch (e) {
        if ((e as ApiError)?.code === 'other_account') throw Object.assign(new Error('other_account'), { code: 'other_account' });
        throw e;
      }
    },
    async changePassword(current, next) {
      const tok = await accessToken();
      if (!tok) throw Object.assign(new Error('unauthenticated'), { code: 'unauthenticated', status: 401 });
      await api.changePassword(tok, current, next);
    },
    async signOutWith(n) {
      try {
        const saved = await loadSaved();
        if (saved) await api.logout(saved.session.access_token).catch(() => {});
        // After sign-out no more push for this account; the Dynamic Island is dismissed and the token deleted
        await stopPush();
        await stopLiveActivity();
      } finally {
        // Sign-out clears only the sign-in, not the device key or connected PCs
        await clearSession();
        // Delete all recordings (together on sign-out and on account deletion)
        await clearVoice();
        await clearSentPics().catch(() => {});
        await clearPeople().catch(() => {});
        afterSignOut();
        if (account?.email) {
          await saveLastEmail(account.email);
          setLastEmail(account.email);
        }
        setNotice(n);
        setAccount(null);
      }
    },
    async signOut() {
      await value.signOutWith(null);
    },
    async signOutClean() {
      const saved = await loadSaved();
      const deviceId = await thisDeviceId();
      if (saved && deviceId) {
        // First sign out and remove this phone (if offline, stop here and clear nothing); then also delete the push token (the server deletes it after removal too; if signing is not possible, never mind)
        await api.logout(saved.session.access_token, deviceId);
        await stopPush();
        await stopLiveActivity();
      }
      await clearSession();
      await clearVoice({ prefs: true });
      await clearSentPics().catch(() => {});
      await clearPeople().catch(() => {});
      await afterForget();
      await saveLastEmail(null);
      setLastEmail(null);
      setNotice(null);
      setAccount(null);
    },
    async deleteAccount() {
      const tok = await accessToken();
      if (!tok) throw Object.assign(new Error('reauth_required'), { code: 'reauth_required', status: 403 });
      await api.deleteAccount(tok);
      // No more push for this account and the Dynamic Island is dismissed (both sign-out paths did this; account deletion missed it)
      await stopPush().catch(() => {});
      await stopLiveActivity().catch(() => {});
      // Account gone: clear the sign-in, device key, connected PCs, and last email, and also delete recordings and voice settings
      await clearSession();
      await clearVoice({ prefs: true });
      await clearSentPics().catch(() => {});
      await saveLastEmail(null);
      setLastEmail(null);
      await clearPeople().catch(() => {});
      await afterAccountDeleted();
      setNotice('deleted');
      setAccount(null);
    },
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}


export function useSession(): SessionState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useSession must be used inside SessionProvider');
  return v;
}
