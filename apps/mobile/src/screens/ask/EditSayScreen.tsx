// "Change it" (not yet sent) and "Change the request" (after sending): say what to change, the clone changes it, and I see the result first.
// The receiving side's "Needs changes" (unhappy with the delivery) and "Change it" for a drafted message also use this page (whole page since 2026-12-12; it used to pop up from the bottom).
import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../../theme/ThemeProvider';
import { BigButton } from '../../ui/buttons';
import { useDraft } from '../../ui/drafts.ts';
import { noOrphan } from '../../ui/fmt.ts';
import { Page } from '../../ui/page';
import { Head, styles as s, useAskToast } from './parts';
import { isWeb } from '../../people/repo.ts';
import { askBook, pcAwake, peerName, useAsk, useAskDraft } from '../../people/ask/app.ts';

/** draft: change this draft; ask: change this already-sent item; take: the item I took on, where what is "Needs changes" or changing the drafted message (about says which part) */
export function EditSayScreen(props: { navigation: any; route: any }) {
  return props.route.params?.take ? <TakeSay {...props} /> : <Edit {...props} />;
}

function Edit({ navigation, route }: { navigation: any; route: any }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const d = useAskDraft(route.params?.draft);
  const r = useAsk(d?.revise_of?.ask_id ?? route.params?.ask);
  const [text, setText] = useDraft(`ask-edit:${route.params?.draft ?? route.params?.ask}`, '', (x) => !x);
  const [gone, setGone] = useState(false);
  const name = r ? peerName(r.peer) : '';
  const asleep = !pcAwake(d?.pc ?? r?.self.pc);
  const can = !!text.trim() && !gone && (d ? d.stage === 'ready' : !!r);
  const [toast, say] = useAskToast('ask-edit');
  const go = async () => {
    const b = askBook();
    if (!can || !b) return;
    setGone(true);
    // Not saved: what was written is still there and can be sent again (the toast explains)
    if (!(d ? await b.reviseDraft(d.draft_id, text) : r && (await b.startRevision(r.ask_id, text)))) return say(tr('ask.notSentNow')), setGone(false);
    setText('');
    navigation.goBack();
  };
  return (
    <Page modal title={tr(r ? 'ask.changeAsk' : 'ask.edit')} typing toast={toast} footer={<BigButton n={1} label={tr('ask.letChange')} disabled={!can} feel="done" onPress={() => void go()} />}>
      <Say label={tr('ask.editWhat')} text={text} setText={setText} notes={r ? [tr('ask.changeHow1', { n: r.f.version + 1 }), tr('ask.changeHow2', { name })] : [tr('ask.editHow1'), tr('ask.editHow2')]}>
        {asleep ? <Text style={[s.sub, { color: t.textSub, marginTop: 6 }]}>{tr('ask.pcAsleepChange')}</Text> : null}
      </Say>
    </Page>
  );
}

function Say({ label, text, setText, notes, children }: { label: string; text: string; setText: (x: string) => void; notes: string[]; children?: React.ReactNode }) {
  const t = useTheme();
  return (
    <>
      <Head title={label} />
      <TextInput autoFocus multiline scrollEnabled={false} maxLength={4000} value={text} onChangeText={setText} accessibilityLabel={label} style={[st.input, { color: t.text, backgroundColor: t.card }]} />
      <View style={{ paddingHorizontal: 18, gap: 2 }}>
        {notes.map((x) => (
          <Text key={x} lineBreakStrategyIOS="standard" style={[s.sub, { color: t.textSub }]}>{noOrphan(x)}</Text>
        ))}
        {children}
      </View>
    </>
  );
}

/** The item I took on: "Needs changes" (only said to my own clone) or "Change it" for the drafted message */
function TakeSay({ navigation, route }: { navigation: any; route: any }) {
  const { t: tr } = useTranslation();
  const { take: id, what, about } = route.params as { take: string; what: 'more' | 'words'; about?: string };
  const r = useAsk(id);
  const more = what === 'more';
  // Fill in the line that failed to send last time
  const [text, setText] = useDraft(`ask-take:${id}:${more ? 'more' : about}`, (more && r?.self.take_err?.kept) || '', (x) => !x);
  const name = r ? peerName(r.peer) : '';
  const gone = !r;
  useEffect(() => {
    if (gone) navigation.goBack();
  }, [gone, navigation]);
  if (!r) return null;
  const can = !!text.trim();
  const go = () => {
    const said = text.trim();
    if (!said) return;
    void askBook()?.take(id, more ? { what: 'rework', text: said } : { what: 'words', about, text: said });
    setText('');
    navigation.goBack();
  };
  return (
    <Page modal title={tr(more ? 'ask.in.more' : 'ask.in.edit')} typing footer={<BigButton n={1} label={tr('ask.letChange')} disabled={!can} feel="done" onPress={go} />}>
      <Say label={tr(more ? 'ask.in.moreHint' : 'ask.in.editHint')} text={text} setText={setText} notes={more ? [tr('ask.in.moreNote1', { name }), tr(r && isWeb(r.peer) ? 'ask.in.webMoreNote2' : 'ask.in.moreNote2', { name })] : [tr('ask.in.editNote')]} />
    </Page>
  );
}
const st = StyleSheet.create({ input: { minHeight: 110, borderRadius: 24, borderCurve: 'continuous', paddingHorizontal: 18, paddingTop: 15, paddingBottom: 15, fontSize: 17, lineHeight: 25, textAlignVertical: 'top' } });
