// Privacy and open source (reflowed to match the rest of the app: no round-background icons).
// The sign-in page "Privacy and open source" pushes up from the bottom, closed with the X at the top left. The content is hard-coded in the app, readable offline.
// Before the repository is public (legal.ts REPO_URL not configured) the sign-in page has no entry, and this page cannot be reached.
import React from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../../theme/ThemeProvider';
import { PillButton } from '../../ui/kit';
import { Page } from '../../ui/page';
import { Group, GroupHead, Muted, Row } from '../../ui/primitives';
import { REPO_URL } from './legal.ts';
import { openInApp, useOpenLegal, useServerConfig } from './legalLinks.ts';
import { devShot } from './devShot.ts';

export function PrivacyOpenSourceScreen() {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const openLegal = useOpenLegal(useServerConfig());
  const repo = devShot()?.repo ?? REPO_URL;
  const rows: [string, string][] = [
    ['privacy.e2eTitle', 'privacy.e2eBody'],
    ['privacy.builtinTitle', 'privacy.builtinBody'],
    ['privacy.noAiTitle', 'privacy.noAiBody'],
  ];
  return (
    <Page modal title="">
      <View style={{ paddingHorizontal: 18, gap: 8 }}>
        <Image source={require('../../assets/app-icon.png')} style={{ width: 64, height: 64, borderRadius: 14.4, marginBottom: 6 }} accessibilityIgnoresInvertColors accessible={false} />
        <Text accessibilityRole="header" style={{ color: t.text, fontSize: 24, lineHeight: 31, fontWeight: '700' }}>{tr('privacy.title')}</Text>
        <Text style={{ color: t.textSub, fontSize: 17, lineHeight: 25 }}>{tr('privacy.lead')}</Text>
      </View>
      {repo ? <PillButton kind="primary" label={tr('privacy.viewSource')} onPress={() => openInApp(repo)} style={{ marginTop: 6 }} /> : null}
      <GroupHead>{tr('privacy.how')}</GroupHead>
      <Group>
        {rows.map(([title, body], i) => (
          <View key={title}>
            <View style={{ gap: 3, paddingVertical: 14, paddingHorizontal: 18 }}>
              <Text style={{ color: t.text, fontSize: 17, lineHeight: 23, fontWeight: '600' }}>{tr(title)}</Text>
              <Text style={{ color: t.textSub, fontSize: 15, lineHeight: 21 }}>{tr(body)}</Text>
            </View>
            {i < rows.length - 1 ? <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: t.separator, marginLeft: 18 }} /> : null}
          </View>
        ))}
      </Group>
      <Muted>{tr('privacy.exceptions')}</Muted>
      <Group>
        <Row title={tr('login.privacy')} onPress={() => openLegal('privacy')} />
        <Row title={tr('login.terms')} onPress={() => openLegal('terms')} last />
      </Group>
    </Page>
  );
}
