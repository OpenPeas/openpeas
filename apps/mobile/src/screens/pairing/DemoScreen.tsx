// Browse an example first: for people without the computer client yet, to see what it looks like once installed. The top of the page always says "This is an example",
// three pages drawn with the same card parts as Home: something waits for you to tap, see which step it is on, one-tap merge once fixed. All can be tapped to try and nothing is sent out; the last page leads to scanning.
import React, { useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../../theme/ThemeProvider';
import { space } from '../../theme/tokens';
import { BigButton } from '../../ui/buttons';
import { Button } from '../../ui/primitives';
import { PillButton, animateNextLayout } from '../../ui/kit';
import { Sym } from '../../ui/native';
import { Dial, dialColor, Head, Row, RowButton, rowCard } from '../pane/HomeRows';
import { useFooterLift } from '../../ui/footerLift';

export function DemoScreen({ navigation }: any) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const insets = useSafeAreaInsets();
  // Leave a gap between the button and the bottom edge, same as the onboarding pages
  const lift = useFooterLift();
  const [allowed, setAllowed] = useState(false);
  const [merged, setMerged] = useState(false);
  const steps = [tr('demo.step1'), tr('demo.step2'), tr('demo.step3')];
  return (
    <View style={{ flex: 1, backgroundColor: t.grouped }}>
      <ScrollView contentContainerStyle={[styles.wrap, { paddingTop: insets.top + 12, paddingBottom: insets.bottom + 120 }]}>
        <View style={[styles.badge, { backgroundColor: t.secondary }]} accessibilityRole="header">
          <Sym name="eye" else="photo" size={14} color={t.textSub} />
          <Text style={{ color: t.textSub, fontSize: 14, fontWeight: '600' }}>{tr('demo.banner')}</Text>
        </View>

        <Head title={tr('demo.waitHead')} />
        <View style={[rowCard(t), styles.card]}>
          <Text style={{ color: t.textBody, fontSize: 14 }}>my-app</Text>
          <Text style={{ color: t.text, fontSize: 19, lineHeight: 25, fontWeight: '700' }}>{tr('demo.waitTitle')}</Text>
          <Text style={{ color: t.blueFg, fontSize: 15, fontWeight: '600' }}>{tr('demo.waitImpact')}</Text>
          <View style={{ flexDirection: 'row', gap: 10 }}>
            {allowed ? (
              <BigButton n={1} status="done" label={tr('demo.allowed')} style={{ flex: 1 }} />
            ) : (
              <>
                <BigButton n={3} label={tr('pane.deny')} feel="done" onPress={() => {}} style={{ flex: 1 }} />
                <BigButton n={1} label={tr('pane.allow')} feel="done" onPress={() => (animateNextLayout(), setAllowed(true))} style={{ flex: 1.4 }} />
              </>
            )}
          </View>
        </View>
        <Text style={[styles.note, { color: t.textSub }]}>{tr('demo.waitNote')}</Text>

        <Head title={tr('demo.runHead')} />
        <View style={[rowCard(t), styles.card, { gap: 12 }]}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
            <Dial ring={{ n: 1, total: 3 }} color={dialColor(false, false)} />
            <View style={{ flex: 1 }}>
              <Text style={{ color: t.text, fontSize: 17, fontWeight: '700' }}>{tr('demo.atStep')}</Text>
              <Text style={{ color: t.textBody, fontSize: 15 }}>{steps[1]}</Text>
            </View>
          </View>
          {steps.map((x, i) => (
            <View key={x} style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <Sym name={i === 0 ? 'checkmark.circle.fill' : 'circle'} else={i === 0 ? 'checkOption' : 'typeQuestion'} size={20} color={i === 0 ? t.green : t.textFaint} />
              <Text style={{ color: i === 0 ? t.textSub : t.text, fontSize: 16, fontWeight: i === 1 ? '600' : '400' }}>{x}</Text>
            </View>
          ))}
        </View>
        <Text style={[styles.note, { color: t.textSub }]}>{tr('demo.runNote')}</Text>

        <Head title={tr('demo.doneHead')} />
        <Row
          project="my-app"
          title={tr('demo.doneTitle')}
          sub={merged ? tr('pane.mergedTo', { main: 'main' }) : tr('demo.doneSub')}
          subColor={merged ? t.greenText : undefined}
          onPress={() => {}}
          action={<RowButton label={merged ? '' : tr('home.btnMerge')} status={merged ? 'done' : undefined} feel="big" onPress={() => setMerged(true)} />}
        />
        <Text style={[styles.note, { color: t.textSub }]}>{tr('demo.doneNote')}</Text>
      </ScrollView>
      <View style={[styles.footer, { paddingBottom: lift, backgroundColor: t.grouped }]}>
        <Button label={tr('demo.connect')} onPress={() => navigation.navigate('SetupScan', { from: tr('demo.banner') })} />
        <PillButton label={tr('common.back')} onPress={() => navigation.goBack()} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { paddingHorizontal: space.gutter, gap: 12 },
  badge: { alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, height: 30, borderRadius: 15 },
  card: { paddingLeft: space.rowLeft, paddingRight: space.rowRight, paddingVertical: 16, gap: 8 },
  note: { fontSize: 14, lineHeight: 19, paddingHorizontal: 6, marginTop: -4 },
  footer: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingHorizontal: space.gutter, paddingTop: 10, gap: 8 },
});
