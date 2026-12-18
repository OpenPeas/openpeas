// Account disabled. The whole page says only this, with no bottom tabs. The text is a draft.
// "Sign in with another account" goes back to the sign-in page; after an administrator restores it, signing in with the same account carries on without scanning again (the device key and connected computers were not cleared).
import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../ui/primitives';
import { FullNote } from '../../ui/page';
import { useSession } from '../../services/session';
import { getServerConfig } from '../../services/api';

export function DisabledScreen() {
  const { t: tr } = useTranslation();
  const { disabled, leaveDisabled } = useSession();
  const [server, setServer] = useState<string | null>(null);
  useEffect(() => {
    getServerConfig()
      .then((c) => setServer(c.name))
      .catch(() => setServer(null));
  }, []);
  const name = server ?? 'OpenPeas';
  const email = disabled?.email ?? null;
  return (
    <FullNote title={tr('disabled.title')} body={email ? tr('disabled.body', { email, server: name }) : tr('disabled.bodyNoEmail', { server: name })}>
      <Button label={tr('disabled.switch')} onPress={leaveDisabled} />
    </FullNote>
  );
}
