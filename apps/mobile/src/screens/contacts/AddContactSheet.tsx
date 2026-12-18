// Sheets that slide up from the bottom when adding a contact:
// a question first when coming in from someone's code; after typing an ID (or tapping an ID link) and finding the person, ask 'Add {name} as a contact?'; request sent.
// How to add (enter email or ID, scan a code, my QR code) is on the separate AddContactScreen page.
// Whether or not the other person has registered, it always lands on 'Request sent' (does not reveal whether they have an account).
// Whether the sheet is open is kept at module level: when the scan page has scanned something and goes back, it must pop up again (AddContactHost is mounted on the contacts page and the 'Add contact' page).
import React, { useSyncExternalStore } from 'react';
import { Linking, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useNavigation } from '@react-navigation/native';
import { useRaised } from '../../theme/ThemeProvider';
import { Sheet } from '../../ui/Sheet';
import { PillButton } from '../../ui/kit';
import { Sym } from '../../ui/native';
import { Avatar } from '../../ui/Avatar';
import { isMine } from '../../people/qr.ts';
import { people, usePeople } from '../../people/store.ts';
import type { IdLookup } from '../../people/ids.ts';
import { openContact } from './nav';

// 'confirm''confirm': the typed ID or tapped link resolved to someone; first confirm it is them
type Step = 'ask' | 'confirm' | 'sent';
let open = false;
let step: Step = 'sent';
/** Which page should show it now: only that page's sheet comes up (the contacts page and the 'Add contact' page exist at the same time, and two sheets popping together would not show in the system) */
const CONTACTS = 'contacts';
let host = CONTACTS;
/** A code scanned with the phone's own camera or an app-opening link: ask first, send only after a tap (anyone can make a link, so opening one must not send my name and avatar) */
let asked: { code: string; fpr: string | null; person?: string } | null = null;
/** The person found. far: they are on another server (unified ID, block 3), that server's address; code: the tapped link carries an in-person code, so sending follows the scan path */
export type Found = { who: IdLookup; far: string | null; code: { code: string; fpr: string | null; person: string } | null };
let found: Found | null = null;
/** Tapped 'enter email instead' on the scan page: when the 'Add contact' page returns to front, bring up the keyboard */
let wantEmail = false;
const ls = new Set<() => void>();
const emit = () => ls.forEach((l) => l());
export const addFlow = {
  /** at/** at: which page; if omitted, stay with the current page */
  show(s: Step, at?: string) {
    open = true;
    if (at) host = at;
    step = s;
    emit();
  },
  ask(code: string, fpr: string | null, person?: string) {
    asked = { code, fpr, ...(person ? { person } : {}) };
    addFlow.show('ask', CONTACTS);
  },
  /** Found the person: ask 'Add {name} as a contact?' */
  confirm(f: Found, at?: string) {
    found = f;
    addFlow.show('confirm', at);
  },
  hide() {
    open = false;
    emit();
  },
  /** The 'Add contact' page opened: later sheets belong to it */
  enter(at: string) {
    host = at;
    emit();
  },
  /** That page is gone (left): close any still open, and later sheets go back to the contacts page */
  leave(at: string) {
    if (host !== at) return;
    host = CONTACTS;
    if (open) addFlow.hide();
  },
  typeEmail() {
    wantEmail = true;
  },
  takeEmail(): boolean {
    const was = wantEmail;
    wantEmail = false;
    return was;
  },
};
const useFlow = () => useSyncExternalStore((l) => (ls.add(l), () => ls.delete(l)), () => `${open}|${step}|${host}`);

export function AddContactHost({ at = CONTACTS }: { at?: string }) {
  const t = useRaised(); // sheet background: in dark mode a white card, the input is one step lighter than the sheet, otherwise the edge is invisible
  const { t: tr } = useTranslation();
  const nav = useNavigation<any>();
  useFlow();
  const s = usePeople();
  const on = open && host === at;

  const sendAsked = () => {
    const x = asked;
    asked = null;
    if (!x) return addFlow.hide();
    addFlow.show('sent');
    // already a contact: do not send, go to the chat with them (same as scanning inside the app)
    void people.scan(x.code, x.fpr, x.person).then((id) => id && (addFlow.hide(), openContact(nav, id)));
  };
  const sendFound = () => {
    const f = found;
    if (!f) return addFlow.hide();
    if (f.code && f.code.person === f.who.person_id) void people.scan(f.code.code, f.code.fpr, f.code.person);
    else people.add(f.far ? { by: 'public_name', name: f.who.name, server: f.far } : { by: 'public_name', name: f.who.name });
    addFlow.show('sent');
  };
  const mine = step === 'ask' && !!asked && isMine({ kind: 'code', ...asked }, s.data);
  const who = found?.who;
  const whoName = who ? (who.card?.display_name ?? who.name) : '';

  return (
    <Sheet visible={on} onDismiss={addFlow.hide} noClose={step === 'sent'}>
      {step === 'ask' ? (
        <View style={{ alignItems: 'center', gap: 8, paddingTop: 4 }}>
          <Text accessibilityRole="header" style={{ color: t.text, fontSize: 22, lineHeight: 28, fontWeight: '700', textAlign: 'center' }}>{tr(mine ? 'contactAdd.ownCode' : 'contactAdd.askTitle')}</Text>
          {mine ? null : <Text style={{ color: t.textSub, fontSize: 16, lineHeight: 22, textAlign: 'center' }}>{tr('contactAdd.askBody')}</Text>}
          {mine ? (
            <PillButton label={tr('contactAdd.ok')} onPress={addFlow.hide} style={{ alignSelf: 'stretch', marginTop: 12 }} />
          ) : (
            <PillButton kind="primary" feel="done" label={tr('contactAdd.send')} onPress={sendAsked} style={{ alignSelf: 'stretch', marginTop: 12 }} />
          )}
        </View>
      ) : step === 'confirm' && who ? (
        <View style={{ alignItems: 'center', gap: 8, paddingTop: 4 }}>
          <Avatar name={whoName} photo={who.card?.avatar_url} size={64} />
          <Text accessibilityRole="header" style={{ color: t.text, fontSize: 22, lineHeight: 28, fontWeight: '700', textAlign: 'center', marginTop: 6 }}>{tr('addById.confirm', { name: whoName })}</Text>
          <Text selectable style={{ color: t.textSub, fontSize: 15 }}>{who.name}</Text>
          {who.clone && who.url ? (
            <Text accessibilityRole="link" onPress={() => void Linking.openURL(who.url!)} style={{ color: t.accentText, fontSize: 16, fontWeight: '600', marginTop: 4 }}>{tr('addById.clone', { name: whoName })}</Text>
          ) : null}
          <PillButton kind="primary" feel="done" label={tr('addById.send')} onPress={sendFound} style={{ alignSelf: 'stretch', marginTop: 12 }} />
          <PillButton label={tr('addById.notNow')} onPress={addFlow.hide} style={{ alignSelf: 'stretch' }} />
          <Text style={{ color: t.textSub, fontSize: 14, lineHeight: 19, textAlign: 'center' }}>{tr('addById.see', { name: whoName })}</Text>
        </View>
      ) : (
        <View style={{ alignItems: 'center', gap: 8, paddingTop: 4 }}>
          {/* Too many added today (this block is still open when the server turns it back): tick closes it, the title becomes not sent, nothing said about the other person */}
          {s.tooMany ? null : <Sym name="checkmark.circle.fill" else="checkDone" size={52} color={t.green} weight="regular" />}
          <Text accessibilityRole="header" style={{ color: t.text, fontSize: 22, lineHeight: 28, fontWeight: '700', marginTop: 6 }}>{tr(s.tooMany ? 'contactAdd.notSentTitle' : 'contactAdd.sentTitle')}</Text>
          <Text accessibilityLiveRegion="polite" style={{ color: s.tooMany ? t.redText : t.textSub, fontSize: 16, lineHeight: 22, textAlign: 'center' }}>{tr(s.tooMany ? 'contactAdd.tooMany' : 'contactAdd.sentBody')}</Text>
          <PillButton label={tr('contactAdd.ok')} onPress={addFlow.hide} style={{ alignSelf: 'stretch', marginTop: 12 }} />
        </View>
      )}
    </Sheet>
  );
}
