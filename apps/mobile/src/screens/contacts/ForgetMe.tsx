// Profile page 'Make {name}'s clone forget me' (for app contacts it goes end to end: contact.forget_me, and when they finish deleting they reply contact.forgotten).
// Only shown if they have a clone; tapping first says clearly what is forgotten and that the chat stays, once decided it is sent, and the right side says how far it has got.
import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Group, Row } from '../../ui/primitives';
import { useConfirm } from '../../ui/kit';
import { clone, cloneBox, useCloneRev } from '../../people/cloneApp.ts';

export function ForgetMe({ peer, name }: { peer: string; name: string }) {
  const { t: tr } = useTranslation();
  const confirm = useConfirm();
  useCloneRev();
  const [has, setHas] = useState(false);
  useEffect(() => {
    let live = true;
    void clone.theirs(peer).then((x) => live && setHas(x));
    return () => {
      live = false;
    };
  }, [peer]);
  if (!has) return null;
  const f = cloneBox().forgot[peer];
  const ask = async () => {
    if (await confirm({ title: tr('clone.forgetTitle', { name }), body: tr('clone.forgetBody'), confirm: tr('clone.forgetDo'), cancel: tr('contactProfile.think'), feel: 'done' })) clone.forgetMe(peer);
  };
  return (
    <Group>
      {/* once told and no reply yet it cannot be tapped again; if they chatted again after forgetting, it can be made to forget once more */}
      <Row title={tr('clone.forgetRow', { name })} value={f ? tr(f.done ? 'clone.forgot' : 'clone.forgetting') : undefined} onPress={f && !f.done ? undefined : () => void ask()} chevron={false} last />
    </Group>
  );
}
