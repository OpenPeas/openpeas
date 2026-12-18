// Recovery code ("Me > Account > Recovery code", mockups id-v1/16, 17).
// Screen 1: what it is for, what to do without it, never give it to anyone; "Generate recovery code" (if one exists it says "Regenerate", "the old one is invalidated immediately").
// Screen 2: 12 words in two numbered columns; "Save as image" (system share, words only, no name or ID), "I've written it down" (only then is it submitted, needs Face ID or the lock-screen passcode).
// Going back without saving or tapping "I've written it down": ask once; "Don't need it" counts as not generated (nothing was submitted, the old one stays valid).
// [Not done] this page is not masked in the system app-switcher preview (needs native work), noted for later.
import React, { useState } from 'react';
import { Share, StyleSheet, Text, View } from 'react-native';
import { Sheet } from '../../ui/Sheet';
import { useTranslation } from 'react-i18next';
import { useNavigation } from '@react-navigation/native';
import { useTheme } from '../../theme/ThemeProvider';
import { Page } from '../../ui/page';
import { PillButton, cardStyle } from '../../ui/kit';
import { haptic } from '../../ui/native';
import { newRecoveryCode } from '../../people/recovery.ts';
import { saveRecoveryCode, usePeople } from '../../people/store.ts';

export function RecoveryCodeScreen() {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const nav = useNavigation<any>();
  const s = usePeople();
  const [code, setCode] = useState<{ words: string[]; pub: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const had = !!s.data.recoveryAt;

  // Leaving without saving: a block at the bottom asks once (confirmations are always a bottom white card, not a system dialog)
  const [leaving, setLeaving] = useState<unknown>(null);
  React.useEffect(() => {
    if (!code) return;
    return nav.addListener('beforeRemove', (e: { preventDefault: () => void; data: { action: unknown } }) => {
      e.preventDefault();
      setLeaving(e.data.action);
    });
  }, [code, nav]);
  const leaveSheet = (
    <Sheet visible={leaving !== null} onDismiss={() => setLeaving(null)} title={tr('recovery.leaveTitle')}>
      <View style={{ gap: 10 }}>
        <PillButton kind="primary" label={tr('recovery.back')} onPress={() => setLeaving(null)} />
        <PillButton label={tr('recovery.drop')} onPress={() => {
          const a = leaving;
          setLeaving(null);
          setCode(null);
          setTimeout(() => nav.dispatch(a), 0);
        }} />
      </View>
    </Sheet>
  );

  const done = async () => {
    if (!code) return;
    setBusy(true);
    setErr(null);
    const r = await saveRecoveryCode(code.pub);
    setBusy(false);
    if (r === 'auth') return;
    if (r !== 'ok') return setErr(tr(r === 'net' ? 'pickId.net' : 'pickId.other'));
    haptic('done');
    setCode(null);
    setTimeout(() => nav.goBack(), 0);
  };

  if (!code)
    return (
      <Page title={tr('recovery.row')}>
        <View style={[cardStyle(t), styles.card]}>
          <Text accessibilityRole="header" style={[styles.title, { color: t.text }]}>{tr('recovery.title')}</Text>
          <Text style={[styles.body, { color: t.textSub }]}>{tr('recovery.sub')}</Text>
          <Text style={[styles.body, { color: t.text }]}>{tr('recovery.without')}</Text>
          <Text style={[styles.body, { color: t.redText }]}>{tr('recovery.secret')}</Text>
        </View>
        <PillButton kind="primary" label={tr(had ? 'recovery.remake' : 'recovery.make')} onPress={() => (haptic('pick'), setCode(newRecoveryCode()))} />
        {had ? <Text style={{ color: t.textSub, fontSize: 14, textAlign: 'center' }}>{tr('recovery.remakeNote')}</Text> : null}
      </Page>
    );

  return (
    <Page title={tr('recovery.row')}>
      <View style={[cardStyle(t), styles.card]}>
        <Text accessibilityRole="header" style={[styles.title, { color: t.text }]}>{tr('recovery.keepTitle')}</Text>
        <Text style={[styles.body, { color: t.textSub }]}>{tr('recovery.keepSub')}</Text>
        <View style={styles.grid} accessible accessibilityLabel={code.words.map((w, i) => `${i + 1} ${w}`).join(', ')}>
          {code.words.map((w, i) => (
            <View key={i} style={styles.cell}>
              <Text style={{ color: t.textFaint, width: 24, fontVariant: ['tabular-nums'] }}>{i + 1}</Text>
              <Text selectable style={{ color: t.text, fontSize: 18, fontWeight: '600' }}>{w}</Text>
            </View>
          ))}
        </View>
      </View>
      {err ? <Text accessibilityLiveRegion="polite" style={{ color: t.redText, fontSize: 15, textAlign: 'center' }}>{err}</Text> : null}
      <PillButton kind="primary" label={tr('recovery.saveImage')} onPress={() => void Share.share({ message: code.words.map((w, i) => `${i + 1}. ${w}`).join('\n') }).catch(() => {})} />
      <PillButton label={tr('recovery.done')} status={busy ? 'busy' : undefined} onPress={done} />
      {leaveSheet}
    </Page>
  );
}

const styles = StyleSheet.create({
  card: { gap: 12, paddingVertical: 20, paddingHorizontal: 20 },
  title: { fontSize: 22, lineHeight: 28, fontWeight: '700' },
  body: { fontSize: 16, lineHeight: 22 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', rowGap: 10, marginTop: 6 },
  cell: { width: '50%', flexDirection: 'row', alignItems: 'center' },
});
