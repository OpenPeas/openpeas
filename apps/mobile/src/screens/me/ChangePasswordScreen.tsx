// Me > Account > Change password (same look as the delete-account page).
// Needs the old password; once changed this phone keeps working, other phones in the account are signed out (the server invalidates their sessions), then back to the account page with a short notice.
import React, { useState } from 'react';
import { Text } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Button, Muted } from '../../ui/primitives';
import { useTheme } from '../../theme/ThemeProvider';
import { useSession } from '../../services/session';
import { Page } from '../../ui/page';
import { useErrText } from '../pairing/EmailForms';
import { FieldCard, PasswordRow } from '../pairing/AuthUI';
import { useNotice } from '../../ui/kit';

export function ChangePasswordScreen({ navigation }: { navigation: any }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const notice = useNotice();
  const errText = useErrText();
  const { changePassword } = useSession();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true);
    setErr(null);
    try {
      await changePassword(current, next);
      await notice(tr('account.changed'));
      navigation.goBack();
    } catch (e) {
      const code = (e as { code?: string })?.code;
      if (code === 'invalid_credentials' || code === 'weak_password') setErr(errText(e, 'change'));
      else notice(errText(e, 'change'));
      if (code === 'invalid_credentials') setCurrent('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Page title={tr('account.changePassword')} typing>
      <FieldCard>
        <PasswordRow label={tr('account.oldPassword')} placeholder="" value={current} onChange={(v) => { setCurrent(v); setErr(null); }} kind="current" />
        <PasswordRow label={tr('pairing.newPassword')} placeholder={tr('login.pwPlaceholder')} value={next} onChange={(v) => { setNext(v); setErr(null); }} kind="new" onSubmit={submit} />
      </FieldCard>
      <Text accessibilityLiveRegion={err ? 'polite' : 'none'} style={{ color: err ? t.redText : t.textSub, fontSize: 15, lineHeight: 20, paddingHorizontal: 18 }}>{err ?? tr('account.changeNote')}</Text>
      <Button label={tr('account.changeGo')} onPress={submit} disabled={busy || current.length === 0 || next.length === 0} />
      <Muted>{tr('account.forgotOld')}</Muted>
    </Page>
  );
}
