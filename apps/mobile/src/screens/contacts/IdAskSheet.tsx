// The computer picked a name and asks me to confirm claiming this ID on the phone (claim on the computer, the phone only taps once):
// App When the app is open it slides up from the bottom (also what a tapped push opens). One thing per screen: title, big address, which computer it was started on; a solid 'Confirm' and grey 'Not me'.
// Tapping 'Confirm' runs the real-device check on the spot and claims it, then changes to 'Claimed, go and look on the computer'; if the check fails or the quota is full it is written as on the claim-ID screen. Void if not tapped within 10 minutes.
import React, { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import RNDeviceInfo from 'react-native-device-info';
import { useTheme } from '../../theme/ThemeProvider';
import { Sheet } from '../../ui/Sheet';
import { PillButton } from '../../ui/kit';
import { haptic } from '../../ui/native';
import { b64encode } from '../../sync/wire.ts';
import { phoneProof } from '../../people/native.ts';
import { answerIdAsk, dropIdAsk, usePeople } from '../../people/store.ts';
import { ID_HOST, type ClaimOutcome, type PhoneProof } from '../../people/ids.ts';
import { syncSnapshot } from '../../sync/store.ts';
import { pcNamesOf } from '../ask/incomingPc.ts';

export function IdAskSheet() {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const a = usePeople((s) => s.idAsk);
  const has = usePeople((s) => !!s.myId?.name);
  const [busy, setBusy] = useState(false);
  const [got, setGot] = useState<ClaimOutcome | null>(null);
  const over = !!a?.expires_at && Date.parse(a.expires_at) < Date.now();
  const visible = !!a && !over && (!has || !!got);
  if (!a) return null;
  const pc = pcNamesOf(syncSnapshot())[a.from_device] ?? tr('idAsk.yourComputer');
  const proof = async (hash: Uint8Array): Promise<PhoneProof | null> => (await phoneProof(b64encode(hash), `sim-${RNDeviceInfo.getUniqueIdSync?.() ?? 'dev'}`)) as PhoneProof | null;
  const go = async (yes: boolean) => {
    haptic(yes ? 'done' : 'pick');
    setBusy(true);
    const r = await answerIdAsk(a, yes, proof).catch(() => ({ kind: 'net' }) as ClaimOutcome);
    setBusy(false);
    if (yes) setGot(r);
  };
  const ok = got?.kind === 'ok' || got?.kind === 'mine';
  const why = got && !ok ? tr(got.kind === 'phone' ? 'idAsk.phone' : got.kind === 'taken' ? 'idAsk.taken' : got.kind === 'busy' ? 'idAsk.busy' : 'idAsk.other') : null;
  return (
    <Sheet visible={visible} onDismiss={() => (setGot(null), ok ? dropIdAsk() : undefined)} title={ok ? tr('idAsk.done') : tr('idAsk.title')}>
      <View style={styles.wrap}>
        <Text selectable style={[styles.addr, { color: t.text }]}>{`${ID_HOST}/u/${a.name}`}</Text>
        <Text style={[styles.note, { color: t.textSub }]}>{ok ? tr('idAsk.doneNote') : tr('idAsk.note', { pc })}</Text>
        {why ? <Text accessibilityLiveRegion="polite" style={[styles.note, { color: t.redText }]}>{why}</Text> : null}
        {ok ? (
          <PillButton kind="primary" feel="done" label={tr('idAsk.ok')} onPress={() => (setGot(null), dropIdAsk())} />
        ) : (
          <>
            <PillButton kind="primary" feel="done" label={tr('idAsk.confirm')} status={busy ? 'busy' : undefined} disabled={busy} onPress={() => void go(true)} />
            <PillButton kind="secondary" label={tr('idAsk.notMe')} disabled={busy} onPress={() => void go(false)} />
          </>
        )}
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 14, paddingTop: 4, paddingBottom: 8 },
  addr: { fontSize: 22, lineHeight: 28, fontWeight: '700', textAlign: 'center' },
  note: { fontSize: 15, lineHeight: 21, textAlign: 'center' },
});
