// Add contact (a standalone page with add by email address, add by QR code, and my own QR code).
// Top to bottom: enter the other person's email or ID (typed and sent right on this page), scan their QR code (pushes a full-screen camera), the 'My QR code' row (shows my email, tap for the full-page code).
// Unified ID: input containing @ is treated as an email as before; an ID or link first asks the server who it is, and the sheet asks 'Add {name} as a contact?' and only sends after a tap.
// Opening the app from someone else's ID link (route.params.link) also lands on this page, name filled in, going straight to the lookup.
// Whether or not the other person has registered, it always lands on 'Request sent' (does not reveal whether they have an account); errors are written on the line under the input, no popup.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Keyboard, StyleSheet, Text, TextInput, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useFocusEffect } from '@react-navigation/native';
import { useTheme } from '../../theme/ThemeProvider';
import { radius } from '../../theme/tokens';
import { Avatar } from '../../ui/Avatar';
import { cardStyle, PillButton } from '../../ui/kit';
import { Sym } from '../../ui/native';
import { Page } from '../../ui/page';
import { Group, Row } from '../../ui/primitives';
import { checkAddEmail, nameOf, type ContactView } from '../../people/model.ts';
import { canReachOtherServers, ids, people, usePeople } from '../../people/store.ts';
import { localCheck, lookupAt } from '../../people/ids.ts';
import { parseScanned } from '../../people/qr.ts';
import { AddContactHost, addFlow } from './AddContactSheet';
import { openContact } from './nav';

let pages = 0;

/** Coming in from someone's link: the name, and the in-person code carried in the link */
export type AddLink = { name: string; code?: { code: string; fpr: string | null; person: string } };

export function AddContactScreen({ navigation, route }: { navigation: any; route?: { params?: { link?: AddLink } } }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const s = usePeople();
  const [at] = useState(() => `add-${++pages}`);
  const [email, setEmail] = useState('');
  const [why, setWhy] = useState<null | { key: string; contact?: ContactView }>(null);
  const [looking, setLooking] = useState(false);
  const input = useRef<TextInput>(null);
  useEffect(() => {
    addFlow.enter(at);
    return () => addFlow.leave(at);
  }, [at]);
  // back from the scan page after tapping 'enter email instead': the keyboard pops up ready to type
  useFocusEffect(
    useCallback(() => {
      if (!addFlow.takeEmail()) return;
      const timer = setTimeout(() => input.current?.focus(), 450);
      return () => clearTimeout(timer);
    }, []),
  );

  /** What was entered is an ID or link: first ask the server who it is, then show 'Add {name} as a contact?'. viaLink: came in from a link; if it points to myself or someone already added, go straight to that page */
  const lookUp = async (given?: string, link?: AddLink) => {
    const raw = (given ?? email).trim();
    const p = parseScanned(raw);
    const name = p.kind === 'public_name' ? p.name : raw.toLowerCase().replace(/^@/, '');
    // an ID on another server (unified ID, block 3): that server's own address
    const far = p.kind === 'public_name' && p.server && canReachOtherServers() ? p.server : null;
    // pasted an in-person code (/add#...): same as a scan, send directly
    if (p.kind === 'code') {
      Keyboard.dismiss();
      setEmail('');
      return void people.scan(p.code, p.fpr, p.person).then((id) => (id ? openContact({ navigate: (n, params) => navigation.replace(n, params) }, id) : addFlow.show('sent', at)));
    }
    if (localCheck(name)) return setWhy({ key: 'addById.noSuch' });
    setLooking(true);
    try {
      const r = far ? await lookupAt(far, name) : await ids.lookup(name);
      if (!r) throw Object.assign(new Error('none'), { status: 404 });
      // tapped a link to myself: open my QR code; to someone already a contact: open the chat with them
      if (r.person_id === s.person) return link ? navigation.replace('MyCode') : setWhy({ key: 'addById.self' });
      const already = s.data.contacts.find((c) => c.account_id === r.person_id);
      if (already) return link ? openContact({ navigate: (n, params) => navigation.replace(n, params) }, already.account_id) : setWhy({ key: 'contactAdd.already', contact: already });
      Keyboard.dismiss();
      addFlow.confirm({ who: r, far, code: link?.code ?? null }, at);
    } catch (e) {
      const st = (e as { status?: number }).status;
      setWhy({ key: st === 404 ? 'addById.noSuch' : st === 0 ? 'addById.net' : 'pickId.other' });
    } finally {
      setLooking(false);
    }
  };
  const isEmail = email.includes('@') && !/^https?:/i.test(email.trim());
  // came in from someone's link: fill in the name and go straight to the lookup
  const link = route?.params?.link;
  useEffect(() => {
    if (!link) return;
    setEmail(link.name);
    void lookUp(link.name, link);
  }, [link]); // eslint-disable-line react-hooks/exhaustive-deps

  const send = () => {
    if (!isEmail) return void lookUp();
    const c = checkAddEmail(email, { email: s.email }, s.data.contacts, s.data.blocks.map((b) => b.email));
    if (!c.ok) {
      const key = c.why === 'bad' ? 'contactAdd.badEmail' : c.why === 'self' ? 'contactAdd.selfEmail' : c.why === 'blocked' ? 'contactAdd.blocked' : 'contactAdd.already';
      return setWhy({ key, contact: c.contact });
    }
    people.add({ by: 'email', email: c.email });
    Keyboard.dismiss();
    setEmail('');
    addFlow.show('sent', at);
  };
  const red = !!why || s.tooMany;

  return (
    <>
      <Page title={tr('contactAdd.title')} typing>
        <View style={[cardStyle(t), styles.mail]}>
          <Text accessibilityRole="header" style={{ color: t.text, fontSize: 17, lineHeight: 22, fontWeight: '600' }}>{tr('addById.byId')}</Text>
          <TextInput
            ref={input}
            value={email}
            onChangeText={(v) => (setEmail(v), setWhy(null))}
            placeholder={tr('addById.byIdSub')}
            placeholderTextColor={t.textSub}
            keyboardType="email-address"
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType={isEmail ? 'send' : 'next'}
            onSubmitEditing={() => email.trim() && send()}
            accessibilityLabel={tr('addById.byId')}
            style={[styles.field, { backgroundColor: t.grouped, color: t.text }]}
          />
          <Text accessibilityLiveRegion="polite" style={{ color: red ? t.redText : t.textSub, fontSize: 15, lineHeight: 20 }}>
            {why ? tr(why.key, { name: why.contact ? nameOf(why.contact) : '' }) : s.tooMany ? tr('contactAdd.tooMany') : tr(isEmail ? 'contactAdd.emailNote' : 'addById.hint')}
          </Text>
          {why?.contact ? (
            // go talk to them: this page closes, and returning from the chat goes straight back to the original page
            <PillButton label={tr('contactAdd.goTalk', { name: nameOf(why.contact) })} onPress={() => openContact({ navigate: (name, params) => navigation.replace(name, params) }, why.contact!.account_id)} />
          ) : (
            <PillButton kind="primary" feel="done" label={tr(isEmail ? 'contactAdd.send' : 'addById.next')} status={looking ? 'busy' : undefined} disabled={!email.trim() || looking} onPress={send} />
          )}
        </View>
        <Group>
          <Row title={tr('contactAdd.byScan')} leading={<View style={styles.lead}><Sym name="qrcode.viewfinder" else="camera" size={24} color={t.text} weight="medium" /></View>} onPress={() => (Keyboard.dismiss(), navigation.navigate('ScanContact'))} last />
        </Group>
        {/* Let the other person add me: the email is visible directly, tap for the full-page code */}
        <Group>
          <Row title={tr('myCode.row')} subtitle={s.email ?? undefined} leading={<Avatar name={s.data.me?.name} email={s.email} photo={s.data.me?.avatar} size={40} />} onPress={() => (Keyboard.dismiss(), navigation.navigate('MyCode'))} last />
        </Group>
      </Page>
      <AddContactHost at={at} />
    </>
  );
}

const styles = StyleSheet.create({
  // same width as the avatar on the line below, so the two lines of text align
  lead: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  mail: { paddingHorizontal: 18, paddingTop: 16, paddingBottom: 18, gap: 12 },
  field: { minHeight: 50, borderRadius: radius.cmd, borderCurve: 'continuous', paddingHorizontal: 14, fontSize: 17, paddingVertical: 0 },
});
