// Pick your ID (unified ID, sections 1 and 2; mockups 1-pick, 2-taken, 3-later).
// New users get it right after 'What is your name?', old users get it as soon as they open after upgrading; it must be chosen, with no 'Skip' and no back (the profile set in RootNavigator).
// On open a usable one is already filled in and the keyboard does not pop up; it checks once after a 0.3 s pause; tapping 'Use this one' checks the real phone once, claims it and enters the home page.
// If the phone fails the check or too many were claimed today: switches to the section 2 screen, 'Enter OpenPeas first' lets them in, and they claim later under 'Me > Account'.
// Also used for 'Me > Account > Claim an ID' (mode='later', with back) and 'Change ID' (mode='rename').
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useNavigation } from '@react-navigation/native';
import RNDeviceInfo from 'react-native-device-info';
import { useTheme } from '../../theme/ThemeProvider';
import { radius } from '../../theme/tokens';
import { PillButton } from '../../ui/kit';
import { useFooterLift } from '../../ui/footerLift';
import { haptic, Sym } from '../../ui/native';
import { firstGuess, ID_HOST, localCheck, outcomeOf, typed, type Dot, type PhoneProof } from '../../people/ids.ts';
import { latinOf, phoneProof } from '../../people/native.ts';
import { claimMyId, idLater, ids, setMyId, usePeople } from '../../people/store.ts';
import { b64encode } from '../../sync/wire.ts';

type Mode = 'first' | 'later' | 'rename';

export function PickIdScreen({ mode = 'first', onDone }: { mode?: Mode; onDone?: () => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const insets = useSafeAreaInsets();
  const lift = useFooterLift();
  const nav = useNavigation<any>();
  const s = usePeople();
  const [name, setName] = useState('');
  const [words, setWords] = useState('');
  const [dot, setDot] = useState<Dot>('checking');
  const [alts, setAlts] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<null | 'net' | 'other'>(null);
  const [blocked, setBlocked] = useState<null | 'phone' | 'busy'>(null);
  const [typing, setTyping] = useState(false);
  const seq = useRef(0);

  // the first one filled in for them: the pinyin or English of their name (converted by the system); when renaming, start from the current one
  useEffect(() => {
    let live = true;
    void (async () => {
      const latin = await latinOf(s.data.me?.name ?? '');
      if (!live) return;
      setWords(latin);
      setName(mode === 'rename' && s.myId?.name ? s.myId.name : firstGuess(latin, s.email));
    })();
    return () => {
      live = false;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // check once after a 0.3 s pause; this device first rejects too-short input and other characters
  useEffect(() => {
    if (!name) return;
    const bad = localCheck(name);
    if (bad) return setDot(bad);
    setDot('checking');
    const my = ++seq.current;
    const h = setTimeout(() => {
      ids.check(name, words).then(
        (r) => {
          if (my !== seq.current) return;
          setDot(mode === 'rename' && name === s.myId?.name ? 'available' : r.result);
          setAlts(r.suggestions);
        },
        () => my === seq.current && setDot('checking'),
      );
    }, 300);
    return () => clearTimeout(h);
  }, [name, words]); // eslint-disable-line react-hooks/exhaustive-deps

  const proof = async (hash: Uint8Array): Promise<PhoneProof | null> => (await phoneProof(b64encode(hash), `sim-${RNDeviceInfo.getUniqueIdSync?.() ?? 'dev'}`)) as PhoneProof | null;

  const go = async () => {
    if (dot !== 'available' || busy) return;
    setBusy(true);
    setErr(null);
    if (mode === 'rename') {
      try {
        setMyId(await ids.rename(name));
        haptic('done');
        setBusy(false);
        return onDone?.();
      } catch (e) {
        setBusy(false);
        const o = outcomeOf(e);
        return o.kind === 'taken' ? setDot('taken') : setErr(o.kind === 'net' ? 'net' : 'other');
      }
    }
    const r = await claimMyId(name, proof);
    setBusy(false);
    if (r.kind === 'ok' || r.kind === 'mine') {
      haptic('done');
      return onDone?.();
    }
    if (r.kind === 'taken') return setDot('taken');
    if (r.kind === 'phone' || r.kind === 'busy') return setBlocked(r.kind);
    setErr(r.kind === 'net' ? 'net' : 'other');
  };

  const dotText = useMemo(
    () =>
      ({
        available: 'pickId.dotAvailable',
        checking: 'pickId.dotChecking',
        taken: 'pickId.dotTaken',
        too_short: 'pickId.dotTooShort',
        bad_chars: 'pickId.dotBadChars',
        reserved: 'pickId.dotReserved',
      })[dot],
    [dot],
  );
  const dotColor = dot === 'available' ? t.green : dot === 'checking' ? t.textFaint : t.red;
  // 'Only English letters...' does not fit: move it to the line under the input block
  const longDot = dot === 'bad_chars';

  if (blocked) {
    return (
      <View style={[styles.blocked, { backgroundColor: t.grouped, paddingTop: insets.top + 80, paddingBottom: Math.max(insets.bottom, 16) }]}>
        <View style={{ flex: 1, gap: 12, alignItems: 'center' }}>
          <Text accessibilityRole="header" style={[styles.title, { color: t.text }]}>{tr(blocked === 'busy' ? 'pickId.busyTitle' : 'pickId.blockedTitle')}</Text>
          <Text style={[styles.sub, { color: t.textSub }]}>{tr('pickId.blockedSub')}</Text>
        </View>
        <View style={{ gap: 12 }}>
          <PillButton
            kind="primary"
            label={tr('pickId.enter')}
            onPress={() => {
              if (mode === 'first') idLater();
              onDone?.();
            }}
          />
          <PillButton label={tr('pickId.retry')} onPress={() => (setBlocked(null), void go())} />
        </View>
      </View>
    );
  }

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: t.grouped }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={[styles.wrap, { paddingTop: insets.top + (mode === 'first' ? 48 : 16) }]}>
        {mode !== 'first' && onDone ? (
          <Pressable accessibilityRole="button" accessibilityLabel={tr('common.close')} onPress={onDone} hitSlop={12} style={styles.close}>
            <Sym name="xmark" else="closeSmall" size={16} color={t.text} />
          </Pressable>
        ) : null}
        <Text accessibilityRole="header" style={[styles.title, { color: t.text }]}>{tr(mode === 'rename' ? 'idRows.renameTitle' : 'pickId.title')}</Text>
        <Text style={[styles.sub, { color: t.textSub }]}>{tr(mode === 'rename' ? 'idRows.renameNote' : 'pickId.sub')}</Text>

        <Pressable accessible={false} accessibilityRole="none" onPress={() => setTyping(true)} style={[styles.field, { backgroundColor: t.card }]}>
          <Text style={{ color: t.textSub, fontSize: 14 }}>{`${ID_HOST}/u/`}</Text>
          <View style={styles.row}>
            <TextInput
              value={name}
              onChangeText={(v) => (setName(typed(v)), setErr(null))}
              onFocus={() => setTyping(true)}
              onBlur={() => setTyping(false)}
              autoCapitalize="none"
              autoCorrect={false}
              spellCheck={false}
              keyboardType="ascii-capable"
              returnKeyType="done"
              onSubmitEditing={go}
              maxLength={40}
              multiline={false}
              accessibilityLabel={tr('pickId.label')}
              style={{ flex: 1, color: t.text, fontSize: 24, fontWeight: '700', paddingVertical: 0 }}
            />
            {longDot ? null : (
              <View style={styles.dot} accessibilityLiveRegion="polite">
                <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: dotColor }} />
                <Text style={{ color: dot === 'available' ? t.greenText : dot === 'checking' ? t.textSub : t.redText, fontSize: 15 }}>{tr(dotText)}</Text>
              </View>
            )}
          </View>
        </Pressable>
        {longDot ? (
          <Text accessibilityLiveRegion="polite" style={[styles.note, { color: t.redText }]}>
            {tr(dotText)}
            {mode === 'rename' ? null : <Text style={{ color: t.textSub }}>{` ${tr('pickId.public')}`}</Text>}
          </Text>
        ) : typing ? null : (
          // 'People who open the link will see your name and avatar.' is joined to the rules as one paragraph
          <Text style={[styles.note, { color: t.textSub }]}>{mode === 'rename' ? tr('pickId.rule') : joinLines(tr('pickId.rule'), tr('pickId.public'))}</Text>
        )}

        {alts.length > 0 ? (
          <View style={{ gap: 10, marginTop: 22 }}>
            <Text style={{ color: t.textSub, fontSize: 15 }}>{tr('pickId.alsoOk')}</Text>
            <View style={styles.alts}>
              {alts.map((a) => (
                <Pressable key={a} accessibilityRole="button" onPress={() => (haptic('pick'), setName(a))} style={[styles.alt, { backgroundColor: t.option }]}>
                  <Text style={{ color: t.accentText, fontSize: 16, fontWeight: '600' }}>{a}</Text>
                </Pressable>
              ))}
            </View>
          </View>
        ) : null}
      </ScrollView>

      <View style={[styles.footer, { paddingBottom: lift }]}>
        {err ? <Text accessibilityLiveRegion="polite" style={{ color: t.redText, fontSize: 15, textAlign: 'center' }}>{tr(err === 'net' ? 'pickId.net' : 'pickId.other')}</Text> : null}
        <PillButton kind="primary" feel="done" label={tr(mode === 'rename' ? 'idRows.renameSave' : 'pickId.use')} status={busy ? 'busy' : undefined} disabled={dot !== 'available' || busy} onPress={go} />
        {/* had an ID before but the old server is gone: get it back at the official server with the email used to claim the ID. Only shown when the official server has a record */}
        {mode !== 'rename' && s.myId?.directory ? (
          <Text accessibilityRole="link" onPress={() => nav.navigate('RecoverMail')} style={{ color: t.accentText, fontSize: 15, fontWeight: '600', textAlign: 'center' }}>
            {tr('recoverMail.entry')}
          </Text>
        ) : null}
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  wrap: { paddingHorizontal: 24, paddingBottom: 24, flexGrow: 1 },
  title: { fontSize: 30, lineHeight: 37, fontWeight: '700', textAlign: 'center' },
  sub: { fontSize: 17, lineHeight: 24, textAlign: 'center', marginTop: 8, marginBottom: 28 },
  field: { borderRadius: radius.group, borderCurve: 'continuous', paddingHorizontal: 18, paddingVertical: 14, gap: 4 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, flexWrap: 'wrap' },
  dot: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  note: { fontSize: 14, lineHeight: 19, paddingHorizontal: 18, marginTop: 8 },
  alts: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  alt: { paddingHorizontal: 16, paddingVertical: 10, borderRadius: 999 },
  footer: { paddingHorizontal: 24, paddingTop: 10, gap: 12, width: '100%', maxWidth: 560, alignSelf: 'center' },
  close: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', marginLeft: -10, marginBottom: 8 },
  blocked: { flex: 1, paddingHorizontal: 24, justifyContent: 'space-between' },
});

/** Two sentences joined into one paragraph: after a Chinese or Japanese full stop join directly, for other languages put a space between */
const joinLines = (a: string, b: string) => (/[。！？]$/.test(a) ? a + b : `${a} ${b}`);
