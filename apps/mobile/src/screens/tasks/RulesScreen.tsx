// A project's auto-approve rules (entry is on the project tasks page; the message is auto.rule.add).
// What can be done now: pick one from the commands recently used in this project, choose "Auto-allow" or "Deny outright", and send it to the computer; when an allow rule meets "something that must always ask you" the computer does not save it, and this page says which one was hit.
// What cannot be done (the protocol has no support): listing the rules this project already has and deleting them, listing "things that must always ask you", and the "recently used commands" the computer keeps.
import React, { useCallback, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../../theme/ThemeProvider';
import { BigButton } from '../../ui/buttons';
import { shortProject } from '../../ui/fmt.ts';
import { cardStyle, CmdBox, MONO } from '../../ui/kit';
import { Page } from '../../ui/page';
import { Group, GroupHead, Muted } from '../../ui/primitives';
import { Sheet } from '../../ui/Sheet';
import { sync, useAuto, useSendStatus, useSync } from '../../sync/store.ts';
import { splitQid } from '../../sync/multi.ts';
import { addResult, recentCommands, rulesOf } from './rulesModel.ts';

export function RulesScreen({ route }: { route: any }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const project: string = route.params?.project ?? '';
  const projectId: string | undefined = route.params?.projectId;
  const pc = projectId ? splitQid(projectId).pc : null;
  const s = useSync();
  const auto = useAuto();
  useFocusEffect(
    useCallback(() => {
      sync.requestAuto();
    }, []),
  );
  const cmds = useMemo(() => {
    const mine = (id: string) => !pc || splitQid(id).pc === pc;
    return recentCommands({
      items: (auto?.items ?? []).filter((x) => !pc || x.pc === pc),
      cards: (s.ledger?.cards ?? []).filter((c) => mine(c.id)),
      tasks: (s.ledger?.tasks ?? []).filter((x) => mine(x.id)),
      project,
    });
  }, [auto, s.ledger, project, pc]);
  // The rules for this project returned by the computer (auto.state.rules), which can be deleted; revoking uses the rule's id (auto.rule.revoke).
  const localProject = projectId ? splitQid(projectId).id : '';
  const mine = rulesOf((auto?.rules ?? []).filter((x) => !pc || x.pc === pc), localProject);
  const [picked, setPicked] = useState<string | null>(null);
  const [sent, setSent] = useState<{ msg: string; cmd: string; kind: 'allow' | 'deny' } | null>(null);
  const status = useSendStatus(sent?.msg ?? null);
  const r = addResult(status);

  const add = (kind: 'allow' | 'deny') => {
    if (!picked || !projectId) return;
    const msg = sync.addRule(projectId, kind, picked);
    setPicked(null);
    if (msg) setSent({ msg, cmd: picked, kind });
  };

  const resultText =
    !sent || r.kind === 'idle'
      ? null
      : r.kind === 'sending'
        ? tr('rules.sending')
        : r.kind === 'applied'
          ? tr(sent.kind === 'allow' ? 'rules.addedAllow' : 'rules.addedDeny', { project: shortProject(project) })
          : r.kind === 'baseline'
            ? r.rule
              ? tr('rules.baseline', { rule: r.rule })
              : tr('rules.baselineNoName')
            : r.kind === 'unsent'
              ? tr('rules.unsent')
              : r.kind === 'tooBroad'
                ? tr('rules.tooBroad')
                : tr('rules.failed');
  const bad = r.kind === 'baseline' || r.kind === 'failed' || r.kind === 'unsent' || r.kind === 'tooBroad';

  return (
    <Page title={tr('rules.title')} sub={shortProject(project)}>
      {resultText ? (
        <View style={[cardStyle(t), styles.result]} accessibilityLiveRegion="polite">
          <Text style={{ color: bad ? t.redText : t.text, fontSize: 17, lineHeight: 23, fontWeight: '600' }}>{resultText}</Text>
          {sent ? <Text style={[styles.mono, { color: t.textSub }]}>{sent.cmd}</Text> : null}
        </View>
      ) : null}
      <GroupHead>{tr('rules.yours')}</GroupHead>
      {mine.length === 0 ? (
        <Muted>{tr('rules.noneYet')}</Muted>
      ) : (
        <Group>
          {mine.map((x, i) => (
            <React.Fragment key={x.id}>
              <View style={styles.row}>
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={[styles.mono, { color: t.text }]}>{x.pattern}</Text>
                  <Text style={{ color: x.kind === 'allow' ? t.greenText : t.redText, fontSize: 15, lineHeight: 20 }}>{tr(x.kind === 'allow' ? 'rules.allow' : 'rules.deny')}</Text>
                </View>
                <Pressable accessibilityRole="button" onPress={() => sync.revokeRule(x.pc, x.id)} hitSlop={12} style={({ pressed }) => ({ opacity: pressed ? 0.4 : 1 })}>
                  <Text style={{ color: t.redText, fontSize: 17 }}>{tr('rules.remove')}</Text>
                </Pressable>
              </View>
              {i < mine.length - 1 ? <View style={[styles.sep, { backgroundColor: t.separator }]} /> : null}
            </React.Fragment>
          ))}
        </Group>
      )}
      <GroupHead>{tr('rules.recent')}</GroupHead>
      {cmds.length === 0 ? (
        <Muted>{tr('rules.noCommands')}</Muted>
      ) : (
        <Group>
          {cmds.map((c, i) => (
            <React.Fragment key={c}>
              <Pressable accessibilityRole="button" accessibilityLabel={`${tr('rules.add')} ${c}`} onPress={() => setPicked(c)} style={({ pressed }) => [styles.row, pressed ? { backgroundColor: t.secondary } : null]}>
                <Text numberOfLines={2} style={[styles.mono, { flex: 1, color: t.text }]}>{c}</Text>
                <Text style={{ color: t.accentText, fontSize: 17, fontWeight: '600' }}>{tr('rules.add')}</Text>
              </Pressable>
              {i < cmds.length - 1 ? <View style={[styles.sep, { backgroundColor: t.separator }]} /> : null}
            </React.Fragment>
          ))}
        </Group>
      )}
      <Muted>{tr('rules.exactNote')}</Muted>
      <Muted>{tr('rules.baselineNote')}</Muted>

      <Sheet visible={picked !== null} onDismiss={() => setPicked(null)} title={tr('rules.sheetTitle', { project: shortProject(project) })}>
        <CmdBox text={picked ?? ''} />
        <BigButton n={1} label={tr('rules.allow')} feel="done" onPress={() => add('allow')} />
        <BigButton n={3} label={tr('rules.deny')} feel="done" onPress={() => add('deny')} />
      </Sheet>
    </Page>
  );
}

const styles = StyleSheet.create({
  row: { minHeight: 56, paddingVertical: 12, paddingLeft: 18, paddingRight: 16, flexDirection: 'row', alignItems: 'center', gap: 14 },
  mono: { fontFamily: MONO, fontSize: 15, lineHeight: 21 },
  sep: { height: StyleSheet.hairlineWidth, marginLeft: 18 },
  result: { padding: 18, gap: 8 },
});
