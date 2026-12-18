// The "People" group at the top of "···": one person per row, add a person, choose this window only or the whole project, swipe left or long-press to remove.
// Adding and removing are only recorded on my side; the other person does not know. One sheet, one step replaces another, never two stacked.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Animated, PanResponder, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../../theme/ThemeProvider';
import { Avatar } from '../../ui/Avatar';
import { BigButton, tone, toneText } from '../../ui/buttons';
import { noOrphan, shortProject } from '../../ui/fmt.ts';
import { PillButton } from '../../ui/kit';
import { haptic, RowMenu, Sym } from '../../ui/native';
import { Group, Row } from '../../ui/primitives';
import { Sheet } from '../../ui/Sheet';
import { nameOf, type ContactView } from '../../people/model.ts';
import type { Win } from '../../people/window.ts';
import { projectWhere, windowBook, type Here } from '../../people/windowApp.ts';
import type { Project, Task } from '../../sync/ledger.ts';
import { decideAxis, settleTo, swipeOffset, type Axis } from '../tasks/swipeAxis.ts';

/** Show the next sheet only after this one has closed: two stacked make the system show nothing */
const AFTER = 350;
const NOTE_MS = 2600;

export function Face({ c, size }: { c?: ContactView; size: number }) {
  return <Avatar name={c?.name || c?.publicName || (c ? nameOf(c) : '')} email={c?.email} photo={c?.avatar} uri={c?.publicAvatarUrl} size={size} />;
}

/** The group inside "···". note: a line shown below when someone was just removed and nothing was saved */
export function PeopleGroup({ here, note, onAdd, onOpen, onRemove }: { here: Here[]; note?: string | null; onAdd: () => void; onOpen: (h: Here) => void; onRemove: (h: Here) => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  return (
    <View style={{ gap: 6 }}>
      <Text accessibilityRole="header" style={[styles.head, { color: t.textSub }]}>{tr('task.people.title')}</Text>
      <Group>
        {here.map((h) => (
          <PersonRow key={h.contact.account_id} h={h} onOpen={() => onOpen(h)} onRemove={() => onRemove(h)} />
        ))}
        <Row
          title={tr('task.people.add')}
          chevron={false}
          onPress={onAdd}
          leading={
            <View style={[styles.plus, tone(t, 3)]}>
              <Sym name="plus" else="plus" size={14} weight="semibold" color={t.accentText} />
            </View>
          }
          last
        />
      </Group>
      {note ? <Text accessibilityLiveRegion="polite" style={[styles.note, { color: t.textSub }]}>{noOrphan(note)}</Text> : null}
    </View>
  );
}

/** One person: tap to open the conversation with him; swipe left to reveal a red "Remove", long-press for the system menu (on Android long-press also reveals that button) */
function PersonRow({ h, onOpen, onRemove }: { h: Here; onOpen: () => void; onRemove: () => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const name = nameOf(h.contact);
  const scope = tr(h.scope === 'project' ? 'task.people.allProject' : 'task.people.here');
  const label = tr('task.people.remove');
  const x = useRef(new Animated.Value(0)).current;
  const open = useRef(false);
  const axis = useRef<Axis>(null);
  const settle = (to: number) => {
    open.current = to !== 0;
    Animated.spring(x, { toValue: to, useNativeDriver: true, bounciness: 0, speed: 20 }).start();
  };
  const pan = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_, g) => (axis.current = decideAxis(null, g.dx, g.dy)) === 'h',
        onPanResponderMove: (_, g) => x.setValue(swipeOffset(open.current, RED, RED, g.dx)),
        onPanResponderRelease: (_, g) => settle(settleTo(open.current, RED, g.dx, g.vx)),
        onPanResponderTerminate: () => settle(0),
        onPanResponderTerminationRequest: () => false,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [x],
  );
  const remove = () => {
    haptic('done');
    settle(0);
    onRemove();
  };
  return (
    <View style={{ overflow: 'hidden' }}>
      {/* A screen reader uses the "actions" on this row for removing, so the button below is not read on its own */}
      <Animated.View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={[StyleSheet.absoluteFill, styles.under, { opacity: x.interpolate({ inputRange: [-12, 0], outputRange: [1, 0], extrapolate: 'clamp' }) }]}>
        <Pressable accessibilityRole="button" accessibilityLabel={`${label}，${name}`} onPress={remove} style={[styles.red, { backgroundColor: t.redText }]}>
          <Text numberOfLines={1} adjustsFontSizeToFit style={{ color: '#FFFFFF', fontSize: 16, fontWeight: '600' }}>{label}</Text>
        </Pressable>
      </Animated.View>
      <Animated.View style={{ transform: [{ translateX: x }], backgroundColor: t.card }} {...pan.panHandlers}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${name}，${scope}`}
          accessibilityActions={[{ name: 'remove', label }]}
          onAccessibilityAction={(e) => e.nativeEvent.actionName === 'remove' && remove()}
          onPress={() => (open.current ? settle(0) : onOpen())}
          onLongPress={Platform.OS === 'ios' ? () => {} : () => (haptic('pick'), settle(-RED))}
          delayLongPress={400}
          style={({ pressed }) => [styles.row, pressed ? { backgroundColor: t.secondary } : null]}
        >
          <RowMenu items={[{ id: 'remove', title: label, symbol: 'person.badge.minus', danger: true, feel: 'done' }]} corner={0} onPick={onRemove} />
          <View pointerEvents="none"><Face c={h.contact} size={30} /></View>
          <Text pointerEvents="none" numberOfLines={1} style={{ flex: 1, color: t.text, fontSize: 17, lineHeight: 24 }}>{name}</Text>
          <Text pointerEvents="none" style={{ color: t.textSub, fontSize: 16, lineHeight: 21 }}>{scope}</Text>
          <View pointerEvents="none"><Sym name="chevron.right" else="chevronRight" size={14} color={t.chevron} /></View>
        </Pressable>
      </Animated.View>
      <View style={[styles.sep, { backgroundColor: t.separator }]} />
    </View>
  );
}
const RED = 96;

type Step = null | { k: 'add' } | { k: 'scope'; c: ContactView } | { k: 'remove'; h: Here };
/** The steps for adding and removing people. menu(true) puts the "···" sheet back */
export function usePeopleFlow({ task, win, windowName, contacts, projects, here, menu, onAddContact }: { task?: Pick<Task, 'id' | 'project'>; win: Win; windowName: string; contacts: readonly ContactView[]; projects: readonly Project[]; here: Here[]; menu: (on: boolean) => void; onAddContact: () => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const [step, setStep] = useState<Step>(null);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    if (!note) return;
    const timer = setTimeout(() => setNote(null), NOTE_MS);
    return () => clearTimeout(timer);
  }, [note]);
  const then = (f: () => void) => setTimeout(f, AFTER);
  const open = (s: Step) => (menu(false), then(() => setStep(s)));
  const back = () => (setStep(null), then(() => menu(true)));
  const done = (r: Promise<'ok' | 'same' | 'fail'> | undefined, ok?: string) =>
    void (r ?? Promise.resolve('fail' as const)).then((x) => (x === 'fail' ? setNote(tr('ask.notSaved')) : ok ? setNote(ok) : undefined));

  const add = (c: ContactView, all: boolean) => {
    if (!task) return;
    haptic('done');
    done(windowBook()?.add(win, c.account_id, all ? projectWhere(task, projects) : { scope: 'window', task_id: win.task_id }));
    back();
  };
  const remove = (h: Here, all: boolean) => {
    const name = nameOf(h.contact);
    done(windowBook()?.remove(win, h.contact.account_id, all ? 'project' : 'window'), all ? undefined : tr('task.people.removed', { name }));
  };

  const inside = new Set(here.map((h) => h.contact.account_id));
  const real = contacts.filter((c) => !c.webOnly);
  const left = real.filter((c) => !inside.has(c.account_id));
  // The text inside is still there during the closing moment: keep the previous step's
  const last = useRef<Step>(null);
  if (step) last.current = step;
  const s = step ?? last.current;
  const name = s?.k === 'scope' ? nameOf(s.c) : s?.k === 'remove' ? nameOf(s.h.contact) : '';
  const sheet = (
    <Sheet
      visible={!!step}
      onDismiss={() => setStep(null)}
      onBack={step?.k === 'add' ? back : step?.k === 'scope' ? () => setStep({ k: 'add' }) : undefined}
      title={s?.k === 'add' ? tr('task.people.add') : s?.k === 'scope' ? tr('task.people.where', { name }) : s?.k === 'remove' ? tr('task.people.removeWhere', { name }) : undefined}
      body={s?.k === 'scope' ? tr('task.people.whereNote', { name }) : s?.k === 'remove' ? tr('task.people.removeNote', { name }) : undefined}
    >
      {s?.k === 'add' ? (
        left.length ? (
          <View style={{ gap: 12 }}>
            <Group>
              {left.map((c, i) => (
                <Row key={c.account_id} title={nameOf(c)} leading={<Face c={c} size={36} />} chevron={false} onPress={() => (haptic('pick'), setStep({ k: 'scope', c }))} last={i === left.length - 1} />
              ))}
            </Group>
            <Text style={[styles.foot, { color: t.textSub }]}>{noOrphan(tr('task.people.addNote'))}</Text>
          </View>
        ) : (
          <View style={{ gap: 14 }}>
            <Text style={[styles.empty, { color: t.textBody }]}>{noOrphan(tr(real.length ? 'task.people.allHere' : 'task.people.none'))}</Text>
            <BigButton n={1} label={tr('ask.addContact')} onPress={() => (setStep(null), then(onAddContact))} />
          </View>
        )
      ) : s?.k === 'scope' ? (
        <View style={{ gap: 10 }}>
          <Choice label={tr('task.people.onlyHere')} note={tr('task.people.onlyHereNote', { window: windowName })} onPress={() => add(s.c, false)} />
          {win.project ? <Choice label={tr('task.people.allProject')} note={tr('task.people.allProjectNote', { project: shortProject(win.project) })} onPress={() => add(s.c, true)} /> : null}
          <PillButton label={tr('task.people.notNow')} onPress={back} />
        </View>
      ) : s?.k === 'remove' ? (
        <View style={{ gap: 10 }}>
          <PillButton danger label={tr('task.people.removeHere')} feel="done" onPress={() => (remove(s.h, false), back())} />
          <PillButton danger label={tr('task.people.removeAll')} feel="done" onPress={() => (remove(s.h, true), back())} />
          <PillButton label={tr('task.people.removeNo')} onPress={back} />
        </View>
      ) : null}
    </Sheet>
  );
  return {
    sheet,
    note,
    onAdd: () => open({ k: 'add' }),
    /** Only ask for ones added by the whole project; ones for this window only are removed directly */
    onRemove: (h: Here) => (h.scope === 'project' ? open({ k: 'remove', h }) : remove(h, false)),
  };
}

/** Two equal-weight buttons: under each name, what choosing it will do */
function Choice({ label, note, onPress }: { label: string; note: string; onPress: () => void }) {
  const t = useTheme();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`${label}，${note}`} onPress={onPress} style={({ pressed }) => [styles.choice, tone(t, 3), { opacity: pressed ? 0.75 : 1 }]}>
      <Text style={{ color: toneText(t, 3), fontSize: 17, lineHeight: 23, fontWeight: '600' }}>{label}</Text>
      <Text lineBreakStrategyIOS="standard" style={{ color: t.textBody, fontSize: 15, lineHeight: 20 }}>{noOrphan(note)}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  head: { fontSize: 14, lineHeight: 20, paddingHorizontal: 18 },
  plus: { width: 30, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center' },
  note: { fontSize: 14, lineHeight: 19, textAlign: 'center', paddingTop: 4 },
  row: { minHeight: 54, flexDirection: 'row', alignItems: 'center', gap: 11, paddingLeft: 18, paddingRight: 16, paddingVertical: 8 },
  sep: { height: StyleSheet.hairlineWidth, marginLeft: 59 },
  under: { flexDirection: 'row', justifyContent: 'flex-end' },
  red: { width: RED, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 8 },
  foot: { fontSize: 14, lineHeight: 20, textAlign: 'center', paddingHorizontal: 18 },
  empty: { fontSize: 17, lineHeight: 25, textAlign: 'center' },
  choice: { borderRadius: 22, borderCurve: 'continuous', paddingHorizontal: 18, paddingVertical: 12, minHeight: 50, justifyContent: 'center', gap: 2 },
});
