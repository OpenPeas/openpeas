// Forced update: when the version is lower than the server-configured min_app_version this is the only page, no bottom tabs are shown and there is no way back.
// The whole page says just this one thing (FullNote in ui/page.tsx): app icon, title, a paragraph of explanation, and at the bottom two version numbers and an orange button.
import React from 'react';
import { Image, Linking } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Button } from '../ui/primitives';
import { FullNote } from '../ui/page';
import { storeUrl } from './model.ts';
import type { ForceUpdate } from './useForceUpdate';

const ICON = require('../assets/app-icon.png');

export function ForceUpdateScreen({ fu }: { fu: ForceUpdate }) {
  const { t: tr } = useTranslation();
  return (
    <FullNote
      image={<Image source={ICON} style={{ width: 88, height: 88, borderRadius: 20, marginBottom: 8 }} accessibilityIgnoresInvertColors />}
      title={tr('update.title')}
      body={tr('update.body', { server: fu.cfg?.name || 'OpenPeas' })}
      small={fu.min ? tr('update.versions', { current: fu.current, min: fu.min }) : undefined}
    >
      <Button label={tr('update.go')} onPress={() => void Linking.openURL(storeUrl(fu.cfg, fu.platform)).catch(() => {})} />
    </FullNote>
  );
}
