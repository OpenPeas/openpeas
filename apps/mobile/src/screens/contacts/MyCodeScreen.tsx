// My QR code ('Me > Account > My QR code'; also reached by tapping the code on the empty contacts page, and 'My QR code' on the 'Add contact' page and the scan page):
// Just the MyCodeCard card with the code enlarged to be easy to scan. For someone with their own web page the code is that web address: scanning without the app opens the page, scanning inside the app adds directly (people/qr.ts).
import React from 'react';
import { useWindowDimensions } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Page } from '../../ui/page';
import { MyCodeCard } from './MyCodeCard';

/** modal/** modal: reached from the scan page, the system makes it a sheet pushed up from the bottom (the scan page itself is a covering full-screen page) */
export function MyCodeScreen({ route }: { route?: { params?: { modal?: boolean } } }) {
  const { t: tr } = useTranslation();
  const win = useWindowDimensions();
  return (
    <Page title={tr('myCode.row')} modal={!!route?.params?.modal}>
      <MyCodeCard side={Math.round(Math.min(win.width - 104, 320))} />
    </Page>
  );
}
