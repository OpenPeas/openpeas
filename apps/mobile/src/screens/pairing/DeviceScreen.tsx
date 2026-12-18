// One computer or another phone: name (can be renamed), status, joined the account, in use; remove -> confirm.
import { useSecureScreen } from '../../ui/secureScreen';
import React, { useState } from 'react';
import { View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Group, Muted, Row } from '../../ui/primitives';
import { Empty, Page } from '../../ui/page';
import { removeDevice } from '../../pairing/store.ts';
import { RenameSheet } from './RenameSheet';
import { pcSubtitle, useDevicesView } from './ComputersScreen';
import { dateText, platformText, stateText } from './deviceText';
import { useConfirm, useNotice } from '../../ui/kit';

export function DeviceScreen({ navigation, route }: { navigation: any; route: any }) {
  useSecureScreen(); // Android blocks screenshots
  const { t: tr, i18n } = useTranslation();
  const confirm = useConfirm();
  const notice = useNotice();
  const { view, linked, accessOf } = useDevicesView();
  const [rename, setRename] = useState<null | { id: string; label: string; title: string }>(null);
  const d = view ? [...view.computers, ...view.phones].find((x) => x.id === route.params?.id) : undefined;
  if (!d) {
    // Already removed (here or on another device): nothing to look at
    return <Page title=""><Empty title={tr('computers.gone')} /></Page>;
  }
  const pc = d.kind === 'pc';
  const confirmRemove = () => {
    confirm({ title: tr(pc ? 'computers.removePcTitle' : 'computers.removePhoneTitle', { name: d.label }), body: tr(pc ? 'computers.removePcBody' : 'computers.removePhoneBody'), confirm: tr('computers.remove'), cancel: tr('computers.keep'), feel: 'done' }).then(async (ok) => {
      if (!ok) return;
      try {
        await removeDevice(d.id);
        // When the last computer is removed the whole navigation has already switched to the onboarding page, this page is gone, no need to go back
        if (navigation.canGoBack()) navigation.goBack();
      } catch {
        notice(tr('computers.needNet'));
      }
    });
  };
  const platform = platformText(d.platform, tr);
  return (
    <View style={{ flex: 1 }}>
      <Page title={d.label}>
        <Group>
          <Row title={tr('computers.name')} value={d.label} onPress={() => setRename({ id: d.id, label: d.label, title: tr(pc ? 'computers.renamePc' : 'computers.name') })} />
          <Row title={tr('computers.status')} value={pc ? pcSubtitle(d, stateText(d, Date.now(), tr), linked, accessOf, tr) : stateText(d, Date.now(), tr)} chevron={false} />
          <Row title={tr('computers.joined')} value={dateText(d.joinedAt, i18n.language)} chevron={false} last={pc || !platform} />
          {!pc && platform ? <Row title={tr('computers.platform')} value={platform} chevron={false} last /> : null}
        </Group>
        <Group style={{ marginTop: 12 }}>
          <Row title={tr(pc ? 'computers.removePc' : 'computers.removePhone')} danger onPress={confirmRemove} last />
        </Group>
        <Muted>{tr(pc ? 'computers.removePcNote' : 'computers.removePhoneNote')}</Muted>
      </Page>
      <RenameSheet target={rename} onClose={() => setRename(null)} />
    </View>
  );
}
