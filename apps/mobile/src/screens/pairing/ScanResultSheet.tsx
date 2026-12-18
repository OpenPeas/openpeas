// The bottom drawer for scan results (the scan error cases, and "Added").
import React, { useState } from 'react';
import { Text } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Button, Group, Row } from '../../ui/primitives';
import { Sheet } from '../../ui/Sheet';
import { useDevicesView } from './ComputersScreen';
import { stateText } from './deviceText';
import { removeDevice } from '../../pairing/store.ts';
import { useTheme } from '../../theme/ThemeProvider';
import type { ScanOutcome } from '../../pairing/flow.ts';
import { Done } from './PairingSheets';

const TEXT: Record<Exclude<ScanOutcome, 'error' | 'connected' | 'APE5'>, { title: string; body: string; button: string }> = {
  APE1: { title: 'expired', body: 'expiredBody', button: 'scanAgain' },
  APE2: { title: 'computerOtherAccount', body: 'computerOtherAccountBody', button: 'gotIt' },
  APE3: { title: 'serverDiff', body: 'serverDiffBody', button: 'gotIt' },
  APE4: { title: 'limitPc', body: 'limitPcBody', button: 'dontAdd' },
  scanned_already: { title: 'scannedAlready', body: 'scannedAlreadyBody', button: 'scanAgain' },
  pc_removed: { title: 'scannedAlready', body: 'scannedAlreadyBody', button: 'scanAgain' },
  not_ours: { title: 'notOurs', body: 'notOursBody', button: 'scanAgain' },
  update_app: { title: 'updateApp', body: 'updateAppBody', button: 'gotIt' },
  network: { title: 'netError', body: 'netErrorBody', button: 'gotIt' },
};

/** An empty outcome means collapsed (always mounted, so it can slide down when collapsed) */
export function ScanResultSheet({ outcome, pcName, onClose }: { outcome?: ScanOutcome | null; pcName?: string; onClose: () => void }) {
  const { t: tr } = useTranslation();
  const name = pcName ?? '';
  // Connected, or connected long ago: a green check, one sentence, the same sheet as "Added"
  if (outcome === 'connected' || outcome === 'APE5') {
    return (
      <Sheet visible onDismiss={onClose}>
        <Done title={tr(outcome === 'connected' ? 'pairing.connectedTitle' : 'pairing.alreadyLinked')} body={tr(outcome === 'connected' ? 'pairing.connectedBody' : 'pairing.alreadyLinkedBody', { name })} askNotify={outcome === 'connected'} onDone={onClose} />
      </Sheet>
    );
  }
  const x = outcome ? TEXT[outcome === 'error' ? 'network' : outcome] : null;
  const full = outcome === 'APE4';
  return (
    <Sheet visible={!!x} onDismiss={onClose} grouped={full} title={x ? tr(`pairing.${x.title}`) : undefined} body={x ? tr(`pairing.${x.body}`, { name }) : undefined}>
      {full ? <LimitList onRemoved={onClose} /> : null}
      {x ? <Button label={tr(`pairing.${x.button}`)} kind={full ? 'secondary' : 'primary'} onPress={onClose} /> : null}
    </Sheet>
  );
}

/** The account already has 5 computers: list each computer and "Remove" on the spot, with ones offline for a long time first. After removing, close it, and scanning again can add. */
function LimitList({ onRemoved }: { onRemoved: () => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const { view } = useDevicesView();
  const [busy, setBusy] = useState(false);
  // A sheet on top of a sheet (system Modal on Modal) is unstable on iOS: the no-network notice is written within this layer
  const [err, setErr] = useState(false);
  const now = Date.now();
  const pcs = [...(view?.computers ?? [])].sort((a, b) => (a.state === 'online' ? 1 : 0) - (b.state === 'online' ? 1 : 0) || (a.since ?? 0) - (b.since ?? 0));
  if (!pcs.length) return null;
  const remove = async (id: string) => {
    setBusy(true);
    setErr(false);
    try {
      await removeDevice(id);
      onRemoved();
    } catch {
      setErr(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Group>
        {pcs.map((p, i) => (
          <Row key={p.id} title={p.label} subtitle={stateText(p, now, tr)} value={tr('computers.remove')} valueDanger chevron={false} onPress={busy ? undefined : () => void remove(p.id)} last={i === pcs.length - 1} />
        ))}
      </Group>
      {err ? <Text style={{ color: t.redText, fontSize: 15, lineHeight: 21, paddingHorizontal: 18 }}>{tr('computers.needNet')}</Text> : null}
    </>
  );
}
