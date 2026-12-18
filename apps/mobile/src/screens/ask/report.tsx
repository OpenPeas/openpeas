// Anything the other person says can be long-pressed to report (store requirement): what they say and what their clone writes on these item pages show "Copy" and "Report" on long press.
// The report sheet is the same one as the conversation page, with this line attached.
import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Group, Row } from '../../ui/primitives';
import { Sheet } from '../../ui/Sheet';
import { copyText, haptic } from '../../ui/native';
import { people } from '../../people/store.ts';
import type { ChatMsg } from '../../people/repo.ts';
import { ReportOne } from '../contacts/ContactChatScreen';

export type TheirWords = { msg_id: string; text: string; at: number; clone?: boolean };

/** Returns: the sheet to place in the page, and the function to call on long press */
export function useReport(peer: string, name: string, askId: string, say: (s: string) => void): [React.ReactNode, (w: TheirWords) => void] {
  const { t: tr } = useTranslation();
  const [menu, setMenu] = useState<TheirWords | null>(null);
  const [of, setOf] = useState<ChatMsg | null>(null);
  const report = (w: TheirWords) => {
    setMenu(null);
    const m: ChatMsg = { msg_id: w.msg_id, peer, dir: 'in', type: 'chat.say', state: 'sent', created_ms: w.at, server_ms: w.at, sent_at: new Date(w.at).toISOString(), from_device: null, by: w.clone ? 'clone' : 'human', text: w.text, context: { ask_id: askId }, retracted: false, revealed: false, masked: false, unknown: false };
    // Wait until the previous sheet has closed before showing: on iPhone two at once leave one that does not appear
    setTimeout(() => setOf(m), 350);
  };
  return [
    <React.Fragment key="report">
      <Sheet visible={!!menu} onDismiss={() => setMenu(null)}>
        {menu ? (
          <Group>
            <Row title={tr('common.copy')} chevron={false} onPress={() => (copyText(menu.text), setMenu(null))} />
            <Row title={tr(menu.clone ? 'contactChat.reportClone' : 'contactChat.report')} danger chevron={false} last onPress={() => report(menu)} />
          </Group>
        ) : null}
      </Sheet>
      <ReportOne
        m={of}
        name={name}
        accountId={peer}
        onDismiss={() => setOf(null)}
        onSent={(alsoBlock) => {
          setOf(null);
          say(tr('contactProfile.reportSent'));
          if (alsoBlock) people.block(peer);
        }}
      />
    </React.Fragment>,
    (w) => (haptic('pick'), setMenu(w)),
  ];
}
