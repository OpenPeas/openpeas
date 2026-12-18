// Delete account: sign in again to confirm it's you -> "Delete account?" confirmation -> delete -> back to the login page with "Account deleted...".
// Only lists the sign-in methods linked to this account: email asks for the password once (no code), Apple and Google sign in again with the same method. The server requires a sign-in within the last 5 minutes; if it timed out, go back to step one.
import React, { useCallback, useState } from 'react';
import { useFocusEffect } from '@react-navigation/native';
import { useTranslation } from 'react-i18next';
import { Muted } from '../../ui/primitives';
import { useSession } from '../../services/session';
import { Page } from '../../ui/page';
import { PasswordLoginForm, useErrText } from '../pairing/EmailForms';
import { refreshDevices } from '../../pairing/store.ts';
import { useDevicesView } from '../pairing/ComputersScreen';
import { PillButton, useConfirm, useNotice } from '../../ui/kit';
import { AppleButton, GoogleButton } from '../pairing/ProviderButtons';
import { providerToken } from '../../services/signIn.ts';
import { providerErrorKey } from '../../services/idp.ts';

export function DeleteAccountScreen({ navigation }: { navigation: any }) {
  const { t: tr } = useTranslation();
  const confirm = useConfirm();
  const notice = useNotice();
  const errText = useErrText();
  const { account, signIn, reauthWith, deleteAccount } = useSession();
  // Only list this account's sign-in methods: Apple/Google users sign in again with the same one, email users type the password
  const method = account?.method ?? 'email';
  const [busy, setBusy] = useState(false);
  const reauthProvider = async (p: 'apple' | 'google') => {
    setBusy(true);
    try {
      const { idToken, nonce } = await providerToken(p);
      await reauthWith(p, idToken, nonce);
      setNote(null);
      setStep('confirm-delete');
      askDelete();
    } catch (e: any) {
      if (e?.code === 'other_account') notice(tr('account.otherAccount', { method: p === 'apple' ? 'Apple' : 'Google' }));
      else if (e?.code === 'server_too_old') notice(tr('account.reauthServerOld'));
      else {
        const k = providerErrorKey(e);
        if (k) notice(tr(k));
      }
    } finally {
      setBusy(false);
    }
  };
  const { view } = useDevicesView();
  const [step, setStep] = useState<'confirm-you' | 'confirm-delete'>('confirm-you');
  const [note, setNote] = useState<string | null>(null);
  useFocusEffect(
    useCallback(() => {
      refreshDevices();
    }, []),
  );

  const doDelete = async () => {
    try {
      // After deletion the root navigation switches to the login page itself, with "Account deleted..." at the top
      await deleteAccount();
    } catch (e: any) {
      if (e?.code === 'reauth_required') {
        setNote(tr('account.reauthAgain'));
        setStep('confirm-you');
      } else notice(errText(e));
    }
  };

  const body = [tr('account.deleteConfirmBody', { n: view?.counts.pcs ?? 0 }), tr('account.deleteAlso')];
  const askDelete = () => {
    confirm({ title: tr('account.deleteConfirmTitle'), body: body.join('\n\n'), confirm: tr('me.deleteAccount'), cancel: tr('account.keep'), feel: 'done' }).then((ok) => { if (ok) doDelete(); });
  };

  return (
    <Page title={tr(step === 'confirm-you' ? 'account.confirmYouTitle' : 'account.deleteConfirmTitle')} typing>
      {step === 'confirm-you' ? (
        <>
          <Muted>{note ?? tr(method === 'email' ? 'account.confirmYouBody' : 'account.confirmYouBodyProvider')}</Muted>
          {method !== 'email' ? (
            // Use the system Apple button and the dark Google style (button text must not be hand-written)
            method === 'apple' ? (
              <AppleButton mode="signIn" disabled={busy} onPress={() => reauthProvider(method)} />
            ) : (
              <GoogleButton mode="signIn" disabled={busy} onPress={() => reauthProvider(method)} />
            )
          ) : (
          <PasswordLoginForm
            initialEmail={account?.email ?? ''}
            lockEmail={!!account?.email}
            submitLabel={tr('account.confirmWithEmail')}
            onSubmit={async (email, password) => {
              await signIn(email, password);
              setNote(null);
              setStep('confirm-delete');
              askDelete();
            }}
          />
          )}
          <Muted>{tr('account.methodsNote')}</Muted>
        </>
      ) : (
        <>
          {body.map((x) => <Muted key={x}>{x}</Muted>)}
          <PillButton danger label={tr('me.deleteAccount')} onPress={askDelete} />
        </>
      )}
      <PillButton label={tr('account.keep')} onPress={() => navigation.goBack()} />
    </Page>
  );
}
