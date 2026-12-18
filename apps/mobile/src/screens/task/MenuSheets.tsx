// The sheet that opens when tapping the task name or "More" (TDM1): what the task is called, when it started;
// one row each for permissions, changes, usage, tap to view or change (previously spread above the conversation and filling the first screen); below are compact memory (sends /compact for you), slash commands (fills in "/" in the composer), ignore.
// Slash commands also can't run in a window that was stopped on the PC (verified), so those two items are grayed out with the reason.
// Split-off tasks (phone and Mac put it here the same way): "Split from 'X'" goes up to the parent,
// "N split off from here" opens a page listing them; with neither, the group doesn't appear. Nothing extra above the conversation (the conversation page opens straight to the conversation).
import React, { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Sheet } from '../../ui/Sheet';
import { Group, Muted, Row } from '../../ui/primitives';
import { useTheme } from '../../theme/ThemeProvider';
import { Busy } from '../../ui/buttons';
import { flat } from '../../ui/fmt.ts';
import { MenuButton } from '../../ui/menu';
import { Sym } from '../../ui/native';
import { computerOf, sync, useSendStatus, useSyncPick } from '../../sync/store.ts';
import type { Task } from '../../sync/ledger.ts';
import { pickedTier, tierMenu } from './menus.ts';
import { isMode, modeMenu, modeOf, offeredModes } from './modes.ts';
import { tierPillText } from './tier.ts';

/**
 * The permissions row (TDTF1~TDTF3): tapping opens a system menu on the spot; "Ask every time" and "Regular auto" swap anytime; official auto can only be chosen when starting a new task.
 * Regular auto reverts to "Ask every time" when its time is up on the PC. The result the PC returns is authoritative after a change (task.tier.result).
 */
function TierRow({ task, online, last }: { task: Task; online: boolean; last: boolean }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const [msgId, setMsgId] = useState<string | null>(null);
  const st = useSendStatus(msgId);
  const now = Date.now();
  const out = st?.kind === 'done' ? st.result.outcome : undefined;
  const busy = !!msgId && !out && st?.kind !== 'expired';
  // The PC recognizes the five official modes (the task carries mode): this row is the official mode picker, changeable anytime, same as the PC's bottom bar
  const modes = !!task.mode;
  // Which modes the PC hosting this task recognizes (Don't ask is only recognized by newer PCs)
  const { pcModes } = useSyncPick((x) => ({ pcModes: offeredModes(computerOf(x, task.id)?.computer).join(',') }));
  const bad = out && out !== 'applied'
    ? tr(modes ? (out === 'needs_computer' ? 'mode.needsComputer' : out === 'new_task_only' ? 'mode.dontAskStarted' : 'mode.failed') : out === 'official_locked' ? 'tierSheet.locked' : 'tierSheet.failed')
    : st?.kind === 'expired' ? tr('pane.expired') : undefined;
  const value = modes ? tr(`mode.${modeOf(task)}`) : flat(tierPillText(task, now, tr));
  const label = modes ? tr('mode.title') : tr('detail.tierPill');
  return (
    <>
      <MenuButton
            feel="pick"
        items={modes ? modeMenu({ mode: modeOf(task), offered: pcModes.split(',').filter(isMode), started: true }, tr) : tierMenu({ tier: task.tier, running: true }, tr)}
        title={modes ? tr('mode.note') : tr(task.tier === 'official' ? 'tierSheet.officialNote' : 'tierSheet.autoNote')}
        say={`${label} ${value}`}
        onPick={(id) => {
          if (modes) {
            if (isMode(id) && id !== modeOf(task)) setMsgId(sync.setMode(task.id, id));
            return;
          }
          if (id === 'auto-more') return; // The row in "Details" is just an explanation
          const p = pickedTier(id);
          if (p.tier !== 'official') setMsgId(sync.setTier(task.id, p.tier));
        }}
      >
        <Row title={label} value={value} last right={busy ? <Busy color={t.textSub} scale={0.7} /> : <View style={styles.pick}><Sym name="chevron.up.chevron.down" else="chevronDownSmall" size={12} color={t.textSub} /></View>} />
      </MenuButton>
      {bad || (busy && !online) ? <Text accessibilityLiveRegion="polite" style={[styles.note, { color: bad ? t.redText : t.textSub }]}>{bad ?? tr(modes ? 'mode.queued' : 'tierSheet.queued')}</Text> : null}
      {last ? null : <View style={[styles.sep, { backgroundColor: t.separator }]} />}
    </>
  );
}

type Props = {
  visible: boolean;
  title: string;
  sub: string;
  task: Task;
  /** A new task just sent whose PC hasn't set it up yet: nothing below works now, so write one line and don't list them */
  opening?: boolean;
  /** The top group "People" (peopleMenu.tsx) */
  people?: React.ReactNode;
  online: boolean;
  changes?: string;
  onChanges: () => void;
  used?: string;
  onUsed: () => void;
  stopped: boolean;
  /** Name of the parent (only if found) */
  splitFrom?: string;
  onSplitFrom: () => void;
  /** How many were split off from here */
  splits: number;
  onSplits: () => void;
  onClose: () => void;
  onCompact: () => void;
  onSlash: () => void;
  onHide: () => void;
};
export function MenuSheet(p: Props) {
  const { t: tr } = useTranslation();
  const hidden = !!p.task.hidden;
  if (p.opening)
    return (
      <Sheet grouped visible={p.visible} onDismiss={p.onClose} title={p.title} body={p.sub || undefined}>
        <Muted>{tr('detail.openingLater')}</Muted>
      </Sheet>
    );
  return (
    <Sheet grouped visible={p.visible} onDismiss={p.onClose} title={p.title} body={p.sub || undefined}>
      {p.people}
      <Group>
        <TierRow task={p.task} online={p.online} last={!p.changes && !p.used} />
        {p.changes ? <Row title={tr('detail.changes')} value={p.changes} onPress={p.onChanges} last={!p.used} /> : null}
        {p.used ? <Row title={tr('detail.used')} value={p.used} onPress={p.onUsed} last /> : null}
      </Group>
      {p.splitFrom || p.splits > 0 ? (
        <Group>
          {p.splitFrom ? <Row title={tr('split.from', { name: p.splitFrom })} onPress={p.onSplitFrom} last={!(p.splits > 0)} /> : null}
          {p.splits > 0 ? <Row title={tr('split.many', { n: p.splits })} onPress={p.onSplits} last /> : null}
        </Group>
      ) : null}
      <Group>
        <Row title={tr('menu.compact')} subtitle={tr('menu.compactDesc')} onPress={p.onCompact} chevron={false} disabled={p.stopped} />
        <Row title={tr('menu.slash')} subtitle={tr('menu.slashDesc')} onPress={p.onSlash} chevron={false} disabled={p.stopped} />
        {/* Ignore: only removes it from the list */}
        <Row title={tr(hidden ? 'tasks.unhide' : 'menu.hide')} subtitle={tr(hidden ? 'menu.unhideDesc' : 'menu.hideDesc')} onPress={p.onHide} chevron={false} last />
      </Group>
      {p.stopped ? <Muted>{tr('menu.stoppedNote')}</Muted> : null}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  note: { fontSize: 15, lineHeight: 20, paddingHorizontal: 18, paddingBottom: 12, marginTop: -4 },
  sep: { height: StyleSheet.hairlineWidth, marginLeft: 18 },
  pick: { marginRight: -5 }, // The icon has padding around it, so shift it right a bit to line up with the arrows in the rows below
});
