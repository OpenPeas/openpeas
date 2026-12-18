// Sheets that pop up under the review page (2.2, 2.4, 3.1, 3.2, 3.4 of the review spec): open one item, waiting on you, accept what is done first, send back, hand to whom to continue.
import React, { useEffect, useState } from 'react';
import { Image, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRaised, useTheme } from '../../theme/ThemeProvider';
import { Sheet } from '../../ui/Sheet';
import { BigButton, tone } from '../../ui/buttons';
import { Tick } from './incomingParts';
import { Group } from '../../ui/primitives';
import { Spinner } from '../../ui/kit';
import { Drop } from '../../ui/gel';
import { haptic, Sym } from '../../ui/native';
import { noOrphan } from '../../ui/fmt.ts';
import { useDraft } from '../../ui/drafts.ts';
import { Person } from './parts';
import { Meant } from './Meant';
import { fileOf } from '../../people/chat.ts';
import type { FileRef } from '../../people/repo.ts';
import type { AskRec } from '../../people/ask/book.ts';
import type { Task } from '../../sync/ledger.ts';
import { splitQid } from '../../sync/multi.ts';
import { coreSaid } from '../../people/ask/coreSaid.ts';
import { howChecked } from '../../people/ask/view.ts';
import { deliveredOf, partSplit, pickAllFirst, rejectDefault, sayLine, type DecideLine, type Picks, type ReviewLine, type ReviewView } from './reviewModel.ts';

export const isImage = (f: FileRef) => (f.mime ?? '').startsWith('image/');

/** The mark in front of a line: green check, orange question mark, empty circle, gray arrow, gray number */
export function Mark({ l, i }: { l: Pick<ReviewLine, 'mark'>; i: number }) {
  const t = useTheme();
  if (l.mark === 'ok') return <Sym name="checkmark.circle.fill" else="checkDone" size={22} color={t.okMark} weight="regular" />;
  if (l.mark === 'doubt') return <Sym name="questionmark.circle.fill" else="typeQuestion" size={22} color={t.accent} weight="regular" />;
  if (l.mark === 'moved') return <Sym name="arrow.right.circle" else="arrowRight" size={22} color={t.textFaint} weight="regular" />;
  if (l.mark === 'missing') return <View style={[styles.circle, { borderColor: t.accent }]} />;
  return (
    <View style={[styles.circle, { borderColor: t.textFaint, alignItems: 'center', justifyContent: 'center' }]}>
      <Text style={{ color: t.textSub, fontSize: 13, fontWeight: '600' }}>{i + 1}</Text>
    </View>
  );
}

// ================================================================ open one item to look (2.4)
export function ItemSheet({ r, v, itemId, name, onClose }: { r: AskRec; v: ReviewView; itemId: string | null; name: string; onClose: () => void }) {
  const t = useRaised(); // Drawer background: in dark mode a white card; the input is one step brighter than the drawer, otherwise the edge is not visible
  const { t: tr } = useTranslation();
  const [more, setMore] = useState(false);
  const [big, setBig] = useState<number | null>(null);
  useEffect(() => setMore(false), [itemId]);
  const i = itemId ? v.lines.findIndex((l) => l.item_id === itemId) : -1;
  const l = i >= 0 ? v.lines[i] : null;
  const d = l ? deliveredOf(r, l.item_id) : null;
  const check = l && r.self.check ? r.self.check.items.find((x) => x.item_id === l.item_id) : undefined;
  const shots = (d?.evidence ?? []).filter(isImage);
  const nFiles = d?.files.length ?? 0;
  const say = l ? sayLine(r, l, name, tr as never) : null;
  return (
    <Sheet visible={!!l && l.tap} onDismiss={onClose} title={l?.text}>
      {l ? (
        <View style={{ gap: 12 }}>
          <Group style={styles.card}>
            <View style={styles.by}>
              <Person account={r.peer} size={20} />
              <Text style={[styles.small, { flexShrink: 1, color: t.textSub }]}>{tr('ask.review.theyWrote', { name })}</Text>
            </View>
            <Pair k={tr('ask.review.where')} v={d?.where ?? tr('ask.review.notSaid')} />
            <Pair k={tr('ask.review.how')} v={d ? howChecked(d.how_verified, tr as never) : tr('ask.review.notSaid')} />
            {shots.length ? (
              <View style={styles.shots}>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
                  {shots.map((f, k) => (
                    <Thumb key={f.blob_id} f={f} onPress={() => setBig(k)} />
                  ))}
                </ScrollView>
                <Text style={[styles.small, { color: t.textSub }]}>{tr('ask.review.shots', { n: shots.length })}</Text>
              </View>
            ) : null}
          </Group>
          {l.mark === 'ok' || l.mark === 'doubt' || l.mark === 'missing' ? (
            <Group style={styles.card}>
              <View style={styles.by}>
                <Mark l={l} i={i} />
                <Text style={[styles.bold, { flex: 1, color: l.mark === 'ok' ? t.text : t.accentText }]}>{l.mark === 'ok' ? tr('ask.review.cloneOk') : l.mark === 'doubt' ? tr('ask.review.doubtTitle') : tr('ask.review.missingTitle')}</Text>
              </View>
              {check?.note ? <Text style={[styles.body, { color: t.textBody }]}>{noOrphan(coreSaid(check.note, tr as never))}</Text> : null}
              {say ? <Meant sel x={say} style={[styles.body, { color: t.textBody }]} /> : null}
            </Group>
          ) : null}
          {l.mark === 'doubt' && l.tone === 'orange' ? <Text style={[styles.small, { color: t.textSub, paddingHorizontal: 4 }]}>{noOrphan(tr('ask.review.hintDoubt', { name }))}</Text> : null}
          {l.mark === 'missing' && l.tone === 'orange' ? <Text style={[styles.small, { color: t.textSub, paddingHorizontal: 4 }]}>{noOrphan(tr('ask.review.hintMissing', { name }))}</Text> : null}
          {nFiles || d?.tests.length ? (
            <Group>
              <Pressable accessibilityRole="button" accessibilityState={{ expanded: more }} onPress={() => (haptic('pick'), setMore(!more))} style={({ pressed }) => [styles.row, pressed ? { backgroundColor: t.secondary } : null]}>
                <Text style={[styles.body, { flex: 1, color: t.text }]}>{tr('ask.review.details')}</Text>
                {nFiles ? <Text style={[styles.small, { color: t.textSub }]}>{tr('ask.review.files', { n: nFiles })}</Text> : null}
                <Sym name={more ? 'chevron.up' : 'chevron.down'} else={more ? 'chevronUp' : 'chevronDown'} size={13} color={t.chevron} />
              </Pressable>
              {more ? (
                <View style={{ paddingHorizontal: 16, paddingBottom: 12, gap: 4 }}>
                  {d!.files.map((x) => (
                    <Text key={x} selectable style={[styles.small, { color: t.textBody }]}>{x}</Text>
                  ))}
                  {d!.tests.map((x) => (
                    <Text key={x} selectable style={[styles.small, { color: t.textSub }]}>{x}</Text>
                  ))}
                </View>
              ) : null}
            </Group>
          ) : null}
        </View>
      ) : null}
      <Pictures files={shots} at={big} onClose={() => setBig(null)} />
    </Sheet>
  );
}

function Pair({ k, v }: { k: string; v: string }) {
  const t = useTheme();
  return (
    <View style={styles.pair}>
      <Text style={[styles.small, { width: 72, color: t.textSub }]}>{k}</Text>
      <Text selectable style={[styles.body, { flex: 1, color: t.text }]}>{noOrphan(v)}</Text>
    </View>
  );
}

/** undefined means still loading, null means not retrievable */
function useFile(f: FileRef | null) {
  const [path, setPath] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    setPath(undefined);
    if (f) void fileOf(f).then((p) => live && setPath(p ?? null), () => live && setPath(null));
    return () => {
      live = false;
    };
  }, [f]);
  return path;
}

/** small: the small image at the right of the list row; more: how many more images follow */
export function Thumb({ f, onPress, small, more }: { f: FileRef; onPress: () => void; small?: boolean; more?: number }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const path = useFile(f);
  const uri = path ? `file://${path}` : f.thumb_jpeg_b64 ? `data:image/jpeg;base64,${f.thumb_jpeg_b64}` : null;
  return (
    <Pressable accessibilityRole="imagebutton" accessibilityLabel={tr('ask.review.shot')} onPress={onPress} hitSlop={small ? 6 : undefined} style={[styles.thumb, small ? styles.thumbSmall : null, { backgroundColor: t.secondary, borderColor: small ? t.chevron : t.separator }]}>
      {uri ? <Image source={{ uri }} style={StyleSheet.absoluteFill} resizeMode="cover" /> : path === null ? <Sym name="photo" else="file" size={20} weight="regular" color={t.textFaint} /> : <Spinner small />}
      {more ? (
        <View style={styles.more}>
          <Text style={{ color: '#FFFFFF', fontSize: 13, fontWeight: '600' }}>{`+${more}`}</Text>
        </View>
      ) : null}
    </Pressable>
  );
}

/** View the large image: swipe left and right to switch, pinch to zoom */
export function Pictures({ files, at, onClose }: { files: FileRef[]; at: number | null; onClose: () => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  return (
    <Modal visible={at !== null} transparent animationType="fade" onRequestClose={onClose}>
      <View style={[styles.full, { backgroundColor: t.bg }]}>
        <ScrollView horizontal pagingEnabled contentOffset={{ x: (at ?? 0) * width, y: 0 }} showsHorizontalScrollIndicator={false}>
          {files.map((f) => (
            <Big key={f.blob_id} f={f} width={width} />
          ))}
        </ScrollView>
        <Drop height={44} say={tr('detail.pictureClose')} onPress={onClose} style={{ position: 'absolute', top: insets.top + 5, right: 16, width: 44 }} icon={<Sym name="xmark" else="closeSmall" size={16} color={t.text} />} />
      </View>
    </Modal>
  );
}
function Big({ f, width }: { f: FileRef; width: number }) {
  const t = useTheme();
  const path = useFile(f);
  return (
    <ScrollView style={{ width }} maximumZoomScale={4} centerContent contentContainerStyle={{ flexGrow: 1, justifyContent: 'center' }}>
      {path ? <Image source={{ uri: `file://${path}` }} style={{ width, aspectRatio: 0.75 }} resizeMode="contain" /> : path === null ? <View style={{ alignItems: 'center' }}><Sym name="photo" else="file" size={40} weight="regular" color={t.textFaint} /></View> : <Spinner />}
    </ScrollView>
  );
}

// ================================================================ waiting on you (step 2 of 2.2)
/** at: which delivery. Selection or text half done is still there when you leave and return */
export function DecideCard({ at, lines, name, picks, onDone, canDone }: { at: string; lines: DecideLine[]; name: string; picks: Picks; onDone: (p: Picks) => void; canDone: (lines: DecideLine[], p: Picks) => boolean }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const [draft, setDraft] = useDraft<Picks>(`ask-decide:${at}`, picks, (x) => !Object.keys(x).length);
  const n = lines.length;
  const set = (id: string, chose: string, own?: boolean) => (haptic('pick'), setDraft({ ...draft, [id]: own ? { chose, own: true } : { chose } }));
  return (
      <View style={[styles.decide, { backgroundColor: t.card }]}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: t.accentText }} />
          <Text accessibilityRole="header" style={[styles.bold, { flexShrink: 1, color: t.accentText }]}>{tr('ask.review.leftBy', { name, n })}</Text>
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <BigButton n={3} label={tr('ask.review.allFirst', { name })} onPress={() => (haptic('pick'), setDraft(pickAllFirst(lines, draft)))} style={{ paddingHorizontal: 16, flexShrink: 1 }} />
          <Text lineBreakStrategyIOS="standard" style={[styles.small, { flex: 1, minWidth: 96, color: t.textSub }]}>{noOrphan(tr('ask.review.allFirstNote'))}</Text>
        </View>
        {lines.map((d, i) => {
          const p = draft[d.decision_id];
          return (
            <View key={d.decision_id} style={{ gap: 8 }}>
              <Text style={[styles.small, { color: t.accentText }]}>{tr(d.kind === 'clone_decided' ? 'ask.review.nthClone' : 'ask.review.nthDiffers', { i: i + 1, n })}</Text>
              <Text style={[styles.bold, { color: t.text }]}>{d.text}</Text>
              <Text style={[styles.small, { color: t.textSub }]}>{d.kind === 'clone_decided' ? tr('ask.review.cloneAnswered', { name, what: d.chose }) : (d.why ?? tr('ask.review.differsWhy', { name, what: d.chose }))}</Text>
              {d.options.map((o, k) => (
                <Choice key={o} on={!!p && !p.own && p.chose === o} label={o} note={k === 0 ? tr('ask.review.theyDo', { name }) : tr('ask.review.theyRedo', { name })} onPress={() => set(d.decision_id, o)} />
              ))}
              <Choice on={!!p?.own} label={tr('ask.review.own')} onPress={() => set(d.decision_id, p?.own ? p.chose : '', true)} />
              {p?.own ? (
                <TextInput value={p.chose} onChangeText={(x) => setDraft({ ...draft, [d.decision_id]: { chose: x, own: true } })} autoFocus placeholder={tr('ask.review.ownHint')} placeholderTextColor={t.textFaint} accessibilityLabel={tr('ask.review.own')} multiline style={[styles.input, { color: t.text, backgroundColor: t.grouped }]} />
              ) : null}
            </View>
          );
        })}
        <BigButton n={1} label={tr('ask.review.decided')} disabled={!canDone(lines, draft)} feel="done" onPress={() => (onDone(draft), setDraft({}))} />
        <Text lineBreakStrategyIOS="standard" style={[styles.small, { color: t.textSub, textAlign: 'center' }]}>{noOrphan(tr('ask.review.decidedNote', { name }))}</Text>
      </View>
  );
}

function Choice({ on, label, note, onPress }: { on: boolean; label: string; note?: string; onPress: () => void }) {
  const t = useTheme();
  return (
    <Pressable accessibilityRole="radio" accessibilityState={{ checked: on }} accessibilityLabel={[label, note].filter(Boolean).join('，')} onPress={onPress} style={({ pressed }) => [styles.choice, tone(t, on ? 2 : 3), { opacity: pressed ? 0.75 : 1 }]}>
      <Tick on={on} />
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={[styles.body, { color: t.text, fontWeight: '600' }]}>{label}</Text>
        {note ? <Text style={[styles.small, { color: t.textSub }]}>{note}</Text> : null}
      </View>
    </Pressable>
  );
}

// ================================================================ accept what is done first (3.2)
/** Tick some: one row each, a checkbox in front (shared by "accept what is done first" and "have them check it" when sent back or unchecked) */
function Ticks({ lines, ids, onFlip }: { lines: ReviewLine[]; ids: string[]; onFlip: (id: string) => void }) {
  const t = useTheme();
  return (
    <Group>
      {lines.map((l, i) => {
        const on = ids.includes(l.item_id);
        return (
          <Pressable key={l.item_id} accessibilityRole="checkbox" accessibilityState={{ checked: on }} accessibilityLabel={l.text} onPress={() => onFlip(l.item_id)} style={({ pressed }) => [styles.row, i ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.separator } : null, pressed ? { backgroundColor: t.secondary } : null]}>
            <Tick on={on} many />
            <Text style={[styles.body, { flex: 1, color: t.text }]}>{l.text}</Text>
          </Pressable>
        );
      })}
    </Group>
  );
}
function useTicks(visible: boolean): [string[], (id: string) => void] {
  const [ids, setIds] = useState<string[]>([]);
  useEffect(() => {
    if (visible) setIds([]);
  }, [visible]);
  return [ids, (id) => (haptic('pick'), setIds((x) => (x.includes(id) ? x.filter((y) => y !== id) : [...x, id])))];
}
/** Whether, at the moment of opening, it is in the "not checked, the person ticks" state: it does not switch when my clone finishes checking while the sheet is up (review follow-up item 1) */
function useFrozen<T>(visible: boolean, now: T): T {
  const [x, setX] = useState(now);
  useEffect(() => {
    if (visible) setX(now);
  }, [visible]); // eslint-disable-line react-hooks/exhaustive-deps
  return visible ? x : now;
}

/** Accept what is done first, with one confirmation. My clone has not checked (v.manual): first let the person tick which items are done; the split used to confirm is the same one that is sent (partSplit) */
export function PartialSheet({ visible, r, v, name, onClose, onConfirm }: { visible: boolean; r: AskRec; v: ReviewView; name: string; onClose: () => void; onConfirm: (okIds?: string[]) => void }) {
  const t = useRaised(); // Drawer background: in dark mode a white card; the input is one step brighter than the drawer, otherwise the edge is not visible
  const { t: tr } = useTranslation();
  const [ids, flip] = useTicks(visible);
  const manual = useFrozen(visible, v.manual);
  const lines = useFrozen(visible, v.lines);
  const split = partSplit(r, manual ? ids : undefined);
  const textOf = (id: string) => r.f.items.find((i) => i.item_id === id)?.text ?? '';
  const n = split.keep.length;
  const can = n > 0 && split.move.length > 0;
  return (
    <Sheet visible={visible} onDismiss={onClose} title={manual && !n ? tr('ask.review.whichDone') : tr('ask.review.partAsk', { n })} body={can ? tr('ask.review.partAskBody', { m: split.move.length, name }) : undefined}>
      <View style={{ gap: 12 }}>
        {manual ? <Ticks lines={lines} ids={ids} onFlip={flip} /> : null}
        {can ? (
          <Group style={styles.card}>
            {split.move.map((id) => (
              <Text key={id} style={[styles.body, { color: t.text }]}>{`· ${textOf(id)}`}</Text>
            ))}
          </Group>
        ) : null}
        <BigButton n={1} label={n ? tr('ask.review.partYes', { n }) : tr('ask.review.partial')} disabled={!can} feel="done" onPress={can ? () => onConfirm(manual ? ids : undefined) : undefined} />
        <BigButton n={3} label={tr('ask.review.think')} onPress={onClose} />
      </View>
    </Sheet>
  );
}
/** "Have {name} check it" when my clone has not checked: first tick which items to check, and it cannot be tapped with none ticked */
export function EvidenceSheet({ visible, v, name, onClose, onConfirm }: { visible: boolean; v: ReviewView; name: string; onClose: () => void; onConfirm: (ids: string[]) => void }) {
  const { t: tr } = useTranslation();
  const [ids, flip] = useTicks(visible);
  const lines = useFrozen(visible, v.lines);
  return (
    <Sheet visible={visible} onDismiss={onClose} title={tr('ask.review.whichProof', { name })}>
      <View style={{ gap: 12 }}>
        <Ticks lines={lines} ids={ids} onFlip={flip} />
        <BigButton n={1} label={tr('ask.review.evidence', { name })} disabled={!ids.length} feel="done" onPress={ids.length ? () => onConfirm(ids) : undefined} />
      </View>
    </Sheet>
  );
}
export function RejectSheet({ visible, v, name, onClose, onSend }: { visible: boolean; v: ReviewView; name: string; onClose: () => void; onSend: (ids: string[], text: string, manual: boolean) => void }) {
  const t = useRaised(); // Drawer background: in dark mode a white card; the input is one step brighter than the drawer, otherwise the edge is not visible
  const { t: tr } = useTranslation();
  const [ids, setIds] = useState<string[]>([]);
  const [text, setText] = useState('');
  useEffect(() => {
    if (visible) (setIds(rejectDefault(v.lines)), setText(''));
  }, [visible]); // eslint-disable-line react-hooks/exhaustive-deps
  const flip = (id: string) => (haptic('pick'), setIds((x) => (x.includes(id) ? x.filter((y) => y !== id) : [...x, id])));
  const manual = useFrozen(visible, v.manual);
  return (
    <Sheet visible={visible} onDismiss={onClose} title={tr('ask.review.reject')}>
      <View style={{ gap: 12 }}>
        <Text style={[styles.small, { color: t.textSub }]}>{tr('ask.review.whichBad')}</Text>
        <Ticks lines={v.lines.filter((l) => l.mark !== 'moved')} ids={ids} onFlip={flip} />
        <Text style={[styles.small, { color: t.textSub }]}>{tr('ask.review.sayWhy', { name })}</Text>
        <TextInput value={text} onChangeText={setText} multiline accessibilityLabel={tr('ask.review.sayWhy', { name })} style={[styles.input, { minHeight: 88, color: t.text, backgroundColor: t.card }]} />
        <Text style={[styles.small, { color: t.textSub }]}>{tr('ask.review.ownWords')}</Text>
        <BigButton n={1} label={tr('ask.review.rejectTo', { name })} disabled={!ids.length || !text.trim()} feel="done" onPress={() => onSend(ids, text.trim(), manual)} />
      </View>
    </Sheet>
  );
}

// ================================================================ hand to whom to continue (step 2 of 3.1)
export function ContinueSheet({ visible, name, project, windows, projects, onClose, onPick, onNew }: { visible: boolean; name: string; project: string; windows: Task[]; /** When the item's project is unknown: after tapping "Start a new task", first pick which project to open it in */ projects?: { id: string; name: string }[]; onClose: () => void; onPick: (x: { id: string; raw: string; title: string }) => void; onNew: (projectId?: string) => void }) {
  const t = useRaised(); // Drawer background: in dark mode a white card; the input is one step brighter than the drawer, otherwise the edge is not visible
  const { t: tr } = useTranslation();
  const [where, setWhere] = useState(false);
  useEffect(() => setWhere(false), [visible]);
  return (
    <Sheet visible={visible} onDismiss={onClose} title={tr(where ? 'ask.in.whereQ' : 'ask.review.toWhom')}>
      {where && projects ? (
        <Group>
          {projects.map((p, i) => (
            <Pressable key={p.id} accessibilityRole="button" accessibilityLabel={p.name} onPress={() => onNew(p.id)} style={({ pressed }) => [styles.row, i ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.separator } : null, pressed ? { backgroundColor: t.secondary } : null]}>
              <Text numberOfLines={1} style={[styles.body, { flex: 1, color: t.text }]}>{p.name}</Text>
              <Sym name="chevron.right" else="chevronRight" size={14} color={t.chevron} />
            </Pressable>
          ))}
        </Group>
      ) : (
      <View style={{ gap: 10 }}>
        {windows.length ? (
          <>
            <Text style={[styles.small, { color: t.textSub, paddingHorizontal: 4 }]}>{tr('ask.review.openIn', { project })}</Text>
            <Group>
              {windows.map((w, i) => {
                const title = w.asked || w.name;
                return (
                  <Pressable key={w.id} accessibilityRole="button" accessibilityLabel={title} onPress={() => onPick({ id: w.id, raw: splitQid(w.id).id, title })} style={({ pressed }) => [styles.row, i ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.separator } : null, pressed ? { backgroundColor: t.secondary } : null]}>
                    <Text numberOfLines={2} style={[styles.body, { flex: 1, color: t.text }]}>{title}</Text>
                    <Sym name="chevron.right" else="chevronRight" size={14} color={t.chevron} />
                  </Pressable>
                );
              })}
            </Group>
          </>
        ) : null}
        <Group>
          <Pressable accessibilityRole="button" onPress={() => (projects ? (haptic('pick'), setWhere(true)) : onNew())} style={({ pressed }) => [styles.row, pressed ? { backgroundColor: t.secondary } : null]}>
            <Sym name="plus" else="plus" size={17} color={t.accent} weight="medium" />
            <Text style={[styles.body, { flex: 1, color: t.text }]}>{tr('ask.review.newTask')}</Text>
          </Pressable>
        </Group>
        <Text style={[styles.small, { color: t.textSub, paddingHorizontal: 4 }]}>{tr('ask.review.toWhomNote', { name })}</Text>
      </View>
      )}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  decide: { borderRadius: 24, borderCurve: 'continuous', paddingHorizontal: 18, paddingTop: 15, paddingBottom: 18, gap: 16 },
  card: { padding: 16, gap: 10 },
  by: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  pair: { flexDirection: 'row', alignItems: 'baseline', gap: 12 },
  shots: { gap: 6 },
  thumbSmall: { width: 46, height: 46, borderRadius: 10 },
  more: { position: 'absolute', right: 0, bottom: 0, paddingHorizontal: 5, borderTopLeftRadius: 8, backgroundColor: 'rgba(0,0,0,0.55)' },
  thumb: { width: 72, height: 72, borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  full: { flex: 1 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 12, minHeight: 52 },
  bold: { fontSize: 17, lineHeight: 23, fontWeight: '600' },
  body: { fontSize: 16, lineHeight: 22 },
  small: { fontSize: 14, lineHeight: 19 },
  choice: { flexDirection: 'row', alignItems: 'center', gap: 12, borderRadius: 16, borderCurve: 'continuous', paddingHorizontal: 14, paddingVertical: 12, minHeight: 52 },
  circle: { width: 22, height: 22, borderRadius: 11, borderWidth: 1.5 },
  input: { fontSize: 17, lineHeight: 22, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 10, minHeight: 48 },
});
