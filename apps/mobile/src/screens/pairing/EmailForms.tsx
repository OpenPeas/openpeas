// Password parts used in "Me": re-confirm before deleting the account, change password. The boxes are the same kind as on the sign-in page (FieldCard in AuthUI).
// - PasswordLoginForm: re-confirm before deleting.
// - useErrText: error messages, rules in authErrors.ts.
import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../ui/primitives';
import { useNotice } from '../../ui/kit';
import { authError, type AuthStep } from './authErrors.ts';
import { EmailRow, FieldCard, PasswordRow } from './AuthUI';

/** Text for an error code (rules in authErrors.ts). */
export function useErrText() {
  const { t: tr } = useTranslation();
  return (e: unknown, where: AuthStep = 'login') => {
    const r = authError(e, where);
    return tr(r.key, r.params);
  };
}

type LoginProps = {
  initialEmail?: string;
  /** When confirming before deleting, the email is this account's and cannot be changed */
  lockEmail?: boolean;
  submitLabel: string;
  /** Ask once before signing in (switching account); return false to not sign in */
  before?: (email: string) => Promise<boolean>;
  onSubmit: (email: string, password: string) => Promise<void>;
  /** Tell the outside when the email changes ("Forgot password" carries the email over) */
  onEmailChange?: (email: string) => void;
};

export function PasswordLoginForm({ initialEmail = '', lockEmail, submitLabel, before, onSubmit, onEmailChange }: LoginProps) {
  const notice = useNotice();
  const errText = useErrText();
  const { t: tr } = useTranslation();
  const [email, setEmail] = useState(initialEmail);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const ready = email.includes('@') && password.length > 0 && !busy;

  const submit = async () => {
    if (!ready) return;
    const e = email.trim();
    if (before && !(await before(e))) return;
    setBusy(true);
    try {
      await onSubmit(e, password);
    } catch (err) {
      notice(errText(err, 'login'));
      setPassword('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <FieldCard>
        <EmailRow
          value={email}
          editable={!lockEmail}
          onChange={(v) => {
            setEmail(v);
            onEmailChange?.(v.trim());
          }}
        />
        <PasswordRow label={tr('pairing.passwordLabel')} placeholder="" value={password} onChange={setPassword} kind="current" onSubmit={submit} />
      </FieldCard>
      <Button label={submitLabel} onPress={submit} disabled={!ready} />
    </>
  );
}
