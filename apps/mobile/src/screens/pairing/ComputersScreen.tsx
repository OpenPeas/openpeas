// Me > Devices: this phone (can be renamed), the computers in the account (online status,
// ones not usable yet say "Waiting for you to allow on the computer", "Usable once the computer is online", "Not allowed"), add a computer, other phones, counts and the server.
// Devices come from the account service GET /v1/devices; whether a connected computer is online comes from the relay heartbeat (pairing/devicesModel.ts says where each item comes from).
import { useSecureScreen } from '../../ui/secureScreen';
import React, { useCallback, useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { useTranslation } from 'react-i18next';
import { Button, Group, GroupHead, Muted, Row } from '../../ui/primitives';
import { Page } from '../../ui/page';
import { Spinner } from '../../ui/kit';
import { Sym } from '../../ui/native';
import { useTheme } from '../../theme/ThemeProvider';
import { refreshAccess, refreshDevices, usePairing } from '../../pairing/store.ts';
import { getServerConfig } from '../../services/api';
import { devicesModel, MAX_PCS, MAX_PHONES } from '../../pairing/devicesModel.ts';
import { accessNoteKey, type RowState } from '../../pairing/access.ts';
import { useSyncPick } from '../../sync/store.ts';
import { RenameSheet } from './RenameSheet';
import { RemovedView, WaitingCheck } from './ConnectComputerScreen';
import { Sheet } from '../../ui/Sheet';
import { stateText } from './deviceText';

export function useDevicesView() {
  const { devices, devicesError, identityId, links, phone, access } = usePairing();
  const s = useSyncPick((v) => ({ computers: v.computers, minute: Math.floor(Date.now() / 60_000) }));
  const linked = new Set(links.map((l) => l.pcId));
  // Ones still connecting, or when the phone itself is not connected: use the last-online time the server gave first, and do not say it is offline
  const lives = s.computers.filter((c) => !c.connecting && !c.noLink).map((c) => ({ pcId: c.pc, online: c.online, lastSeenMs: c.lastSeen || null }));
  const view = devices ? devicesModel(devices, identityId, lives) : null;
  /** How this phone stands on each computer (GET /v1/access) */
  const accessOf = new Map<string, RowState>((access ?? []).map((a) => [a.pcId, a.state]));
  return { view, devicesError, linked, phone, accessOf };
}

/** The second line of a computer row: online status; connected ones add "Syncing this one"; ones not yet usable add the reason. Separated by space, no dot strings. */
export function pcSubtitle(c: { id: string }, base: string, linked: Set<string>, accessOf: Map<string, RowState>, tr: (k: string) => string): string {
  if (linked.has(c.id)) return `${base}  ${tr('computers.syncing')}`;
  const k = accessNoteKey(accessOf.get(c.id));
  return k ? `${base}  ${tr(k)}` : base;
}

export function ComputersScreen({ navigation, route }: { navigation: any; route?: any }) {
  useSecureScreen(); // Android blocks screenshots
  const t = useTheme();
  const { t: tr } = useTranslation();
  const { view, devicesError, linked, phone, accessOf } = useDevicesView();
  const { access } = usePairing();
  // Tapping a computer "Waiting for you to allow on the computer": pop up that block (check the number), without entering the device details
  const [waitingPc, setWaitingPc] = useState<string | null>(null);
  const waitingRow = waitingPc ? (access ?? []).find((a) => a.pcId === waitingPc && a.state === 'waiting') ?? null : null;
  // The server name is only shown on a line down here, coming from the server config
  const [server, setServer] = useState<string | null>(null);
  useEffect(() => {
    getServerConfig()
      .then((c) => setServer(c.name))
      .catch(() => setServer(null));
  }, []);
  const added: string | undefined = route?.params?.added;
  const [rename, setRename] = useState<null | { id: string; label: string; title: string }>(null);
  useFocusEffect(
    useCallback(() => {
      refreshDevices();
      refreshAccess();
    }, []),
  );
  const now = Date.now();

  if (phone.kind === 'removed') return <RemovedView navigation={navigation} />;

  return (
    <View style={{ flex: 1 }}>
      <Page title={tr('me.computers')}>
        {added ? (
          // "{computer name} added" (whether other phones can use it is ticked on that computer's "Connected" screen)
          <Group style={styles.added}>
            <Sym name="checkmark.circle.fill" else="checkDone" size={20} color={t.okMark} />
            <Text style={{ color: t.text, fontSize: 17, lineHeight: 22, fontWeight: '600', flex: 1 }}>{tr('pairing.addedBanner', { name: added })}</Text>
          </Group>
        ) : null}

        {!view ? (
          devicesError ? (
            <Group>
              <Row title={tr('computers.loadError')} subtitle={tr(`error.${devicesError}`, { defaultValue: '' }) || undefined} chevron={false} />
              <Row title={tr('computers.retry')} action onPress={() => refreshDevices()} last />
            </Group>
          ) : (
            <View style={styles.loading}>
              <Spinner small color={t.textSub} />
              <Text style={{ color: t.textSub, fontSize: 15 }}>{tr('computers.loading')}</Text>
            </View>
          )
        ) : (
          <>
            <GroupHead>{tr('computers.pcs')}</GroupHead>
            <Group>
              {view.computers.map((c) => (
                <Row
                  key={c.id}
                  title={c.label}
                  subtitle={pcSubtitle(c, stateText(c, now, tr), linked, accessOf, tr)}
                  subColor={accessOf.get(c.id) === 'waiting' && !linked.has(c.id) ? t.accentText : c.state === 'online' ? t.greenText : undefined}
                  onPress={() => (accessOf.get(c.id) === 'waiting' && !linked.has(c.id) ? setWaitingPc(c.id) : navigation.navigate('Device', { id: c.id }))}
                />
              ))}
              {view.computers.length === 0 ? <Row title={tr('me.computersNone')} chevron={false} /> : null}
              <Row title={tr('me.addComputer')} action onPress={() => navigation.navigate('ScanCode', { mode: 'add', from: tr('me.computers') })} last />
            </Group>

            <GroupHead>{tr('computers.phones')}</GroupHead>
            <Group>
              {view.self ? (
                <Row
                  title={view.self.label}
                  subtitle={tr('computers.thisPhone')}
                  onPress={() => setRename({ id: view.self!.id, label: view.self!.label, title: tr('computers.renameSelf') })}
                  last={view.phones.length === 0}
                />
              ) : null}
              {view.phones.map((p, i) => (
                <Row key={p.id} title={p.label} subtitle={stateText(p, now, tr)} onPress={() => navigation.navigate('Device', { id: p.id })} last={i === view.phones.length - 1} />
              ))}
            </Group>

            <Muted>{tr('computers.counts', { c: Math.min(view.counts.pcs, MAX_PCS), p: Math.min(view.counts.phones, MAX_PHONES), server: server ?? '—' })}</Muted>
          </>
        )}
      </Page>
      <RenameSheet target={rename} onClose={() => setRename(null)} />
      <Sheet visible={!!waitingRow} onDismiss={() => setWaitingPc(null)} title={tr('access.title')} body={waitingRow ? tr('access.waitAt', { name: waitingRow.label }) : undefined}>
        {waitingRow ? (
          <View style={{ paddingHorizontal: 8 }}>
            <WaitingCheck row={waitingRow} />
            <Button label={tr('pairing.ok')} kind="secondary" onPress={() => setWaitingPc(null)} style={{ marginTop: 18, marginHorizontal: -8 }} />
          </View>
        ) : null}
      </Sheet>
    </View>
  );
}

const styles = StyleSheet.create({
  loading: { flexDirection: 'row', gap: 10, alignItems: 'center', justifyContent: 'center', paddingVertical: 40 },
  added: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, minHeight: 52 },
});
