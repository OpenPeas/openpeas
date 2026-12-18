// Me > About: version number, help, official website, contact us, privacy policy, user agreement, open source licenses, and the company name at the bottom.
// Looks like the 'Me' MeA (one row per group, white card), with a block on top for the app icon, name, slogan and version number.
// The open source license list is generated from pnpm-lock.yaml by scripts/gen-licenses.ts (licenses.json) and regenerated before release.
import React, { useCallback, useMemo, useState } from 'react';
import { useFocusEffect } from '@react-navigation/native';
import { FlatList, Image, Linking, Pressable, Share, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import RNDeviceInfo from 'react-native-device-info';
import { Group, Muted, RecordRow, Row } from '../../ui/primitives';
import { whenAt } from '../../ui/fmt.ts';
import { Page } from '../../ui/page';
import { BAR_H, TopBar } from '../../ui/TopBar';
import { Sym } from '../../ui/native';
import { MONO, PillButton, useNotice } from '../../ui/kit';
import { clearErrors, readErrors } from '../../errors/log.ts';
import { errorReport, type ErrorItem } from '../../errors/model.ts';
import { useTheme } from '../../theme/ThemeProvider';
import { radius } from '../../theme/tokens';
import { openInApp, useOpenLegal, useServerConfig } from '../pairing/legalLinks';
import { CONTACT_EMAIL, COPYRIGHT, SITE_LABEL, contactUrl, helpUrl, licenseRows, siteUrl, versionText, type LicenseFile } from './aboutModel.ts';

const ICON = require('../../assets/app-icon.png');

/** The summary on the 'Me' home row: 'Version 1.0.0 (1)'. */
export function useVersionText(): string {
  const { t: tr } = useTranslation();
  return versionText(RNDeviceInfo.getVersion(), RNDeviceInfo.getBuildNumber(), tr);
}

export function AboutScreen({ navigation }: { navigation: any }) {
  const t = useTheme();
  const { t: tr, i18n } = useTranslation();
  const version = useVersionText();
  // privacy policy, user agreement: a self-hosted server uses the address in its config, the official one uses the page of the website in the matching language (legal.ts)
  const openLegal = useOpenLegal(useServerConfig());
  const notice = useNotice();
  const errors = useErrors();
  const mail = async () => {
    // a phone with no mail set up (simulator, not signed in to mail) cannot open mailto: tell them the address
    const ok = await Linking.canOpenURL(contactUrl()).catch(() => false);
    if (ok) await Linking.openURL(contactUrl()).catch(() => notice(tr('about.mailFailed', { email: CONTACT_EMAIL })));
    else notice(tr('about.mailFailed', { email: CONTACT_EMAIL }));
  };
  return (
    <Page title={tr('about.title')}>
      <View style={styles.hero} accessible accessibilityLabel={`OpenPeas. ${tr('about.slogan')} ${version}`}>
        {/* the icon has a white background, so add a thin border to make the outline visible */}
        <Image source={ICON} style={[styles.icon, { borderColor: t.separator }]} accessibilityIgnoresInvertColors />
        <Text style={{ color: t.text, fontSize: 22, lineHeight: 28, fontWeight: '700' }}>OpenPeas</Text>
        <Text style={{ color: t.textSub, fontSize: 16, lineHeight: 22, textAlign: 'center' }}>{tr('about.slogan')}</Text>
        <Text style={{ color: t.textSub, fontSize: 14, lineHeight: 19 }}>{version}</Text>
      </View>
      <Group>
        <Row title={tr('about.help')} subtitle={tr('about.helpSub')} onPress={() => openInApp(helpUrl(i18n.language))} />
        <Row title={tr('about.website')} subtitle={SITE_LABEL} onPress={() => openInApp(siteUrl(i18n.language))} />
        <Row title={tr('about.contact')} subtitle={CONTACT_EMAIL} onPress={mail} last />
      </Group>
      <Group>
        <Row title={tr('about.privacy')} onPress={() => openLegal('privacy')} />
        <Row title={tr('about.terms')} onPress={() => openLegal('terms')} />
        <Row title={tr('about.licenses')} onPress={() => navigation.navigate('Licenses')} last={!errors.length} />
        {/* no row if there has been no error */}
        {errors.length ? <Row title={tr('about.errors')} onPress={() => navigation.navigate('Errors')} last /> : null}
      </Group>
      {/* the company name follows the website footer, the original English name in every language */}
      <Text style={{ color: t.textFaint, fontSize: 13, lineHeight: 18, textAlign: 'center', marginTop: 8 }}>{COPYRIGHT}</Text>
    </Page>
  );
}

function useErrors(): ErrorItem[] {
  const [list, setList] = useState<ErrorItem[]>([]);
  // after deleting, return to 'About' and that row must go with it: reread every time this page is returned to
  useFocusEffect(
    useCallback(() => {
      let on = true;
      void readErrors().then((l) => on && setList(l));
      return () => {
        on = false;
      };
    }, []),
  );
  return list;
}

/** Error log: only on this phone, they decide whether to send it. */
export function ErrorsScreen({ navigation }: { navigation: any }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const errors = useErrors();
  const [open, setOpen] = useState<string | null>(null);
  const version = `${RNDeviceInfo.getVersion()} (${RNDeviceInfo.getBuildNumber()})`;
  const now = Date.now();
  return (
    <Page
      title={tr('about.errors')}
      footer={
        errors.length ? (
          <View style={{ flexDirection: 'row-reverse', gap: 10 }}>
            <PillButton label={tr('about.errorsSend')} kind="primary" style={{ flex: 1.4 }} onPress={() => void Share.share({ message: errorReport(errors, version) }).catch(() => {})} />
            <PillButton label={tr('about.errorsClear')} style={{ flex: 1 }} feel="done" onPress={() => void clearErrors().then(() => navigation.goBack())} />
          </View>
        ) : undefined
      }
    >
      <Muted>{tr('about.errorsNote')}</Muted>
      {/* one row each: which day and time, what went wrong; the long raw text is only seen when opened */}
      <Group>
        {errors.map((x, i) => {
          const key = `${x.at}${x.kind}`;
          const [head, ...rest] = x.text.split('\n');
          return (
            <RecordRow key={key} title={head.slice(0, 160)} time={whenAt(x.at, now, tr) ?? ''} open={open === key} onPress={() => setOpen(open === key ? null : key)} last={i === errors.length - 1}>
              {open === key ? <Text selectable style={[styles.errorText, { color: t.textSub }]}>{rest.join('\n') || x.text}</Text> : null}
            </RecordRow>
          );
        })}
      </Group>
    </Page>
  );
}

let cachedFile: LicenseFile | null = null;
function licenseFile(): LicenseFile {
  // several hundred KB, only read once inside this page
  if (!cachedFile) cachedFile = require('./licenses.json') as LicenseFile;
  return cachedFile;
}

export function LicensesScreen({ navigation }: { navigation: any }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { t: tr } = useTranslation();
  const rows = useMemo(() => licenseRows(licenseFile()), []);
  const [open, setOpen] = useState<string | null>(null);
  return (
    <View style={{ flex: 1, backgroundColor: t.grouped }}>
    <FlatList
      contentInsetAdjustmentBehavior="never"
      contentContainerStyle={{ paddingHorizontal: 16, paddingTop: insets.top + BAR_H + 8, paddingBottom: insets.bottom + 32 }}
      data={rows}
      keyExtractor={(r) => r.key}
      initialNumToRender={20}
      ListHeaderComponent={
        <View style={{ marginBottom: 14 }}>
          <Muted>{tr('about.licensesNote')}</Muted>
        </View>
      }
      renderItem={({ item: r, index: i }) => {
        const expanded = open === r.key;
        const first = i === 0;
        const last = i === rows.length - 1;
        return (
          <View style={[{ backgroundColor: t.card }, first && styles.top, last && styles.bottom]}>
            <Pressable accessibilityRole="button" accessibilityState={{ expanded }} onPress={() => setOpen(expanded ? null : r.key)} style={({ pressed }) => [styles.row, pressed ? { backgroundColor: t.secondary } : null]}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={{ color: t.text, fontSize: 17, lineHeight: 22, fontWeight: '600' }} numberOfLines={2}>
                  {r.title}
                </Text>
                <Text style={{ color: t.textSub, fontSize: 15, lineHeight: 20, marginTop: 2 }}>{r.license}</Text>
              </View>
              <Sym name={expanded ? 'chevron.up' : 'chevron.down'} else={expanded ? 'chevronUp' : 'chevronDown'} size={12} color={t.textFaint} />
            </Pressable>
            {expanded ? (
              <Text selectable style={[styles.text, { color: t.textSub, backgroundColor: t.grouped }]}>
                {r.text ?? tr('about.noText')}
              </Text>
            ) : null}
            {last ? null : <View style={{ height: StyleSheet.hairlineWidth, marginLeft: 18, backgroundColor: t.separator }} />}
          </View>
        );
      }}
    />
    <TopBar top={insets.top} title={tr('about.licenses')} onBack={() => navigation.goBack()} />
    </View>
  );
}

const styles = StyleSheet.create({
  hero: { alignItems: 'center', gap: 4, paddingTop: 12, paddingBottom: 20, paddingHorizontal: 18 },
  icon: { width: 84, height: 84, borderRadius: 19, marginBottom: 10, borderWidth: StyleSheet.hairlineWidth },
  errorText: { fontFamily: MONO, fontSize: 13, lineHeight: 18, marginTop: 4 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 18, paddingRight: 16, paddingVertical: 12, minHeight: 60 },
  text: { fontFamily: MONO, fontSize: 13, lineHeight: 18, marginHorizontal: 14, marginBottom: 14, padding: 14, borderRadius: 16, overflow: 'hidden' },
  top: { borderTopLeftRadius: radius.group, borderTopRightRadius: radius.group, borderCurve: 'continuous', overflow: 'hidden' },
  bottom: { borderBottomLeftRadius: radius.group, borderBottomRightRadius: radius.group, borderCurve: 'continuous', overflow: 'hidden' },
});
