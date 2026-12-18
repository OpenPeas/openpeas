// New phone, "Device is gone, I have a recovery code" (not in the mockups, built to spec):
// One word per box; the first few letters show suggestions, tap one to fill it in; once all 12 are filled, "Get my ID back". On a mismatch show red "Doesn't match, check for typos"; at most 5 tries per hour (counted on this device).
// Grey text below: "The device is gone, old chat history cannot be recovered." [Scanning the code from an image is not done] (saving as an image currently only has words, no code).
import React, { useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useNavigation } from '@react-navigation/native';
import { useTheme } from '../../theme/ThemeProvider';
import { radius } from '../../theme/tokens';
import { Page } from '../../ui/page';
import { PillButton } from '../../ui/kit';
import { haptic } from '../../ui/native';
import { RECOVERY_WORDS, suggestWords } from '../../people/recovery.ts';
import { useRecoveryCode } from '../../people/store.ts';

const tries: number[] = [];
const TRIES_PER_HOUR = 5;

export function RecoverWordsScreen() {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const nav = useNavigation<any>();
  const [words, setWords] = useState<string[]>(Array(RECOVERY_WORDS).fill(''));
  const [at, setAt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const refs = useRef<(TextInput | null)[]>([]);
  const full = words.every((w) => w.trim().length > 0);
  const alts = suggestWords(words[at] ?? '');

  const put = (i: number, v: string) => {
    setErr(null);
    // Pasted a whole string: split and fill in
    const parts = v.trim().toLowerCase().split(/\s+/);
    if (parts.length > 1) {
      const next = [...words];
      parts.slice(0, RECOVERY_WORDS - i).forEach((p, k) => (next[i + k] = p));
      setWords(next);
      return;
    }
    setWords(words.map((w, k) => (k === i ? v.toLowerCase().replace(/\s/g, '') : w)));
  };
  const pick = (w: string) => {
    haptic('pick');
    put(at, w);
    if (at + 1 < RECOVERY_WORDS) refs.current[at + 1]?.focus();
  };
  const go = async () => {
    const hour = Date.now() - 3600_000;
    while (tries.length && tries[0] < hour) tries.shift();
    if (tries.length >= TRIES_PER_HOUR) return setErr(tr('recover.tooMany'));
    tries.push(Date.now());
    setBusy(true);
    const r = await useRecoveryCode(words);
    setBusy(false);
    if (r === 'ok') {
      haptic('done');
      return nav.goBack();
    }
    setErr(tr(r === 'bad_words' ? 'recover.bad' : r === 'net' ? 'pickId.net' : 'pickId.other'));
  };

  return (
    <Page title={tr('recover.title')}>
      <Text style={{ color: t.textSub, fontSize: 15, lineHeight: 21 }}>{tr('recover.hint')}</Text>
      <View style={styles.grid}>
        {words.map((w, i) => (
          <View key={i} style={[styles.cell, { backgroundColor: t.card }]}>
            <Text style={{ color: t.textFaint, width: 22 }}>{i + 1}</Text>
            <TextInput
              ref={(r) => {
                refs.current[i] = r;
              }}
              value={w}
              onChangeText={(v) => put(i, v)}
              onFocus={() => setAt(i)}
              autoCapitalize="none"
              autoCorrect={false}
              spellCheck={false}
              returnKeyType={i + 1 < RECOVERY_WORDS ? 'next' : 'done'}
              onSubmitEditing={() => (i + 1 < RECOVERY_WORDS ? refs.current[i + 1]?.focus() : full && void go())}
              accessibilityLabel={`${i + 1}`}
              style={{ flex: 1, color: t.text, fontSize: 17, paddingVertical: 0 }}
            />
          </View>
        ))}
      </View>
      {alts.length > 0 ? (
        <View style={styles.alts}>
          {alts.map((a) => (
            <Pressable key={a} accessibilityRole="button" onPress={() => pick(a)} style={[styles.alt, { backgroundColor: t.option }]}>
              <Text style={{ color: t.accentText, fontSize: 16, fontWeight: '600' }}>{a}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      {err ? <Text accessibilityLiveRegion="polite" style={{ color: t.redText, fontSize: 15, textAlign: 'center' }}>{err}</Text> : null}
      <PillButton kind="primary" feel="done" label={tr('recover.go')} disabled={!full || busy} status={busy ? 'busy' : undefined} onPress={go} />
      <Text style={{ color: t.textSub, fontSize: 14, lineHeight: 19, textAlign: 'center' }}>{tr('recover.lost')}</Text>
      {/* Original server also gone and no recovery code: recover on the official server with the email used to claim the ID */}
      <Text accessibilityRole="link" onPress={() => nav.navigate('RecoverMail')} style={{ color: t.accentText, fontSize: 15, fontWeight: '600', textAlign: 'center' }}>{tr('recoverMail.entry')}</Text>
    </Page>
  );
}

const styles = StyleSheet.create({
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  cell: { width: '48%', minHeight: 48, borderRadius: radius.group, borderCurve: 'continuous', paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center' },
  alts: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  alt: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999 },
});
