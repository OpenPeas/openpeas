// Entrust an item (page 2 of the entrust spec; laid out like the new-task page as a whole):
// In the middle: the other person's avatar, "Entrust to {name}", the project capsule and a one-line note; at the bottom, above the keyboard, the same composer as new task and task conversation.
// Tapping the round button: green check and light haptic right away; attached images and files upload first, then it goes to the "Write the entrust" page (the clone writes step by step on the computer).
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../../theme/ThemeProvider';
import { useDraft } from '../../ui/drafts.ts';
import { noOrphan, shortProject } from '../../ui/fmt.ts';
import { Glass, haptic, Sym } from '../../ui/native';
import { modalTop } from '../../ui/page';
import { BAR_H, TopBar } from '../../ui/TopBar';
import { Avatar } from '../../ui/Avatar';
import { MenuButton, type MenuEntry } from '../../ui/menu';
import { useModalKbPad } from '../../ui/modalKeyboard.ts';
import { useWriteVoice, WriteField } from '../../ui/WriteField';
import { Toast, useToast } from '../../voice/ui';
import { useAskToast } from './parts';
import { askBook, pcAwake, peerName, useAsks } from '../../people/ask/app.ts';
import { usePeople } from '../../people/store.ts';
import { pcOf, splitQid } from '../../sync/multi.ts';
import { useSync } from '../../sync/store.ts';
import { projectRows, type ProjectRow } from '../newtask/model';
import type { FileRef } from '../../people/repo.ts';
import { addFiles } from '../../people/ask/files.ts';
import { uploadBlob, type Picked } from '../../sync/upload.ts';
import { b64encode } from '../../sync/wire.ts';
import { fileIo } from '../task/fileIo.ts';

/** Index of "No project, just write" in the menu */
const NONE = '-none';

export function EntrustScreen({ navigation, route }: { navigation: any; route: any }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const insets = useSafeAreaInsets();
  useAsks();
  const peer: string = route.params?.peer;
  const name = peerName(peer);
  const who = usePeople((s) => s.data.contacts.find((c) => c.account_id === peer));
  const sync = useSync();
  const rows = useMemo(() => (sync.ledger ? projectRows(sync.ledger).filter((p) => p.exists) : []), [sync.ledger]);
  const [text, setText] = useDraft(`entrust:${peer}`, '', (x) => !x);
  const [picked, setPicked] = useState<string | null>(null);
  // No projects at all: only "No project, just write" is possible
  const none = picked === NONE || (!!sync.ledger && !rows.length);
  // Preselect the most recently used one (the spec already said to preselect)
  const project: ProjectRow | undefined = none ? undefined : (rows.find((r) => r.id === picked) ?? rows[0]);
  const pc = (project && pcOf(project.id)) || (sync.computers.length === 1 ? sync.computers[0].pc : undefined);
  const noPc = !sync.computers.length;
  const awake = !noPc && pcAwake(pc);
  // Tapped send: the round button shows a green check right away (repeated taps count once)
  const [gone, setGone] = useState(false);
  const ready = !!text.trim() && (!!project || none) && awake && !gone;
  const manyPcs = new Set(rows.map((r) => r.pc_label ?? '')).size > 1;
  const { rootRef, kbPad } = useModalKbPad();
  const top = modalTop(insets.top, true);

  const [askToast] = useAskToast(`entrust:${peer}`);
  const [toast, showToast] = useToast();
  // Insert the recorded text at the cursor: take the latest text (the recording callback was attached earlier)
  const textNow = useRef(text);
  textNow.current = text;
  const voice = useWriteVoice({ setText: (f) => setText(f(textNow.current)), onNote: (k) => showToast(tr(k)) });
  // Attached images and files: only picked now, uploaded when send is tapped; finished ones are remembered, and tapping again uploads only the ones that failed
  const [files, setFiles] = useState<Picked[]>([]);
  // Which one could not be added or uploaded: written above the composer
  const [bad, setBad] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const sent = useRef(new Map<string, FileRef>());
  const stop = useRef<AbortController | null>(null);
  // Closed this page halfway through uploading: stop uploading and do not entrust (the written text stays)
  useEffect(() => () => stop.current?.abort(), []);
  const onAdd = (list: Picked[]) => {
    const x = addFiles(files, list);
    setFiles(x.files);
    setBad(x.refused ? tr(`ask.file_${x.refused.why}`, { name: x.refused.name }) : null);
  };
  const upload = async (): Promise<FileRef[] | null> => {
    const ac = new AbortController();
    setBad(null);
    stop.current = ac;
    for (const f of files) {
      if (sent.current.has(f.uri)) continue;
      const r = await uploadBlob(f, fileIo(f), undefined, ac.signal).catch(() => ({ ok: false as const }));
      if (ac.signal.aborted) return null;
      if (!r.ok) return setBad(tr('ask.filesFailed')), null;
      sent.current.set(f.uri, { blob_id: r.up.blobId, file_key: b64encode(r.up.key), sha256: r.up.sha256, mime: f.mime, size: f.size, name: f.name });
    }
    return files.map((f) => sent.current.get(f.uri)!);
  };
  const send = async () => {
    const b = askBook();
    if (!ready || !b) return;
    setGone(true);
    haptic('big');
    // Only wait when there are images or files: the round button spins in place, with a line above "Uploading images and files..."
    if (files.length) setUploading(true);
    const attachments = await upload();
    setUploading(false);
    if (!attachments) return setGone(false);
    const id = await b.startDraft({ to: peer, said: text.trim(), attachments, ...(pc ? { pc } : {}), ...(project ? { project: splitQid(project.id).id, project_name: project.name } : {}) });
    // Not saved: what was written is still there and can be sent again (the toast explains)
    if (!id) return setGone(false);
    setText('');
    // Leave right after the green check has been visible: close this presented page first, then go to "Write the entrust" (same as the new-task page; cannot replace)
    setTimeout(() => {
      navigation.goBack();
      navigation.navigate('AskWrite', { id });
    }, 250);
  };

  const menu: MenuEntry[] = rows.length
    ? manyPcs
      ? [...new Set(rows.map((r) => r.pc_label ?? ''))].map((label) => ({ title: label, inline: true, children: rows.filter((r) => (r.pc_label ?? '') === label).map((r) => ({ id: r.id, title: shortProject(r.name), on: r.id === project?.id })) }))
      : [{ inline: true, children: rows.map((r) => ({ id: r.id, title: shortProject(r.name), on: r.id === project?.id })) }]
    : [{ id: NONE, title: tr('ask.skipProject'), on: true }];
  // The line under the capsule: when the computer is asleep or not yet connected, say why writing is not possible; otherwise say what the clone will do
  const note = noPc ? tr('ask.needPc') : !awake ? tr('ask.needAwake') : tr('ask.entrustHow');

  return (
    <View ref={rootRef} style={{ flex: 1, backgroundColor: t.grouped, paddingBottom: kbPad }}>
      <ScrollView keyboardShouldPersistTaps="handled" contentInsetAdjustmentBehavior="never" style={{ flex: 1 }} contentContainerStyle={[st.mid, { paddingTop: top + BAR_H }]}>
        <Avatar name={who?.name || who?.publicName || name} email={who?.email} photo={who?.avatar} uri={who?.publicAvatarUrl} size={kbPad ? 56 : 72} />
        <Text accessibilityRole="header" numberOfLines={2} style={[st.title, { color: t.text }]}>{tr('ask.to', { name })}</Text>
        <MenuButton feel="pick" items={menu} title={tr('ask.whichProject')} say={`${tr('ask.whichProject')} ${project ? project.name : tr('ask.skipProject')}`} disabled={gone} onPick={(id) => setPicked(id)}>
          {/* The home page's transparent glass (same as the project chip on the new-task page) */}
          <View style={st.where}>
            <Glass corner={23} />
            <Text numberOfLines={1} style={{ color: t.text, fontSize: 17, fontWeight: '600', flexShrink: 1 }}>{project ? tr('ask.inProject', { name: shortProject(project.name) }) : tr('ask.noProjectChip')}</Text>
            {project?.pc_label && manyPcs ? <Text numberOfLines={1} style={{ color: t.textSub, fontSize: 15, flexShrink: 1 }}>{project.pc_label}</Text> : null}
            <Sym name="chevron.up.chevron.down" else="chevronDownSmall" size={12} color={t.textSub} />
          </View>
        </MenuButton>
        <Text lineBreakStrategyIOS="standard" style={[st.note, { color: t.textSub }]}>{noOrphan(note)}</Text>
      </ScrollView>

      {/* Bottom: the same composer as new task and task conversation. flexShrink 0: when height runs short, the scrollable content above is what gets squeezed */}
      <View style={[st.bottom, { paddingBottom: kbPad ? 8 : Math.max(12, insets.bottom - 8) }]}>
        {bad || uploading ? (
          <Text accessibilityLiveRegion="polite" lineBreakStrategyIOS="standard" style={[st.above, { color: bad ? t.redText : t.textSub }]}>{bad ?? tr('ask.filesSending')}</Text>
        ) : null}
        <WriteField
          autoFocus
          text={text}
          onChangeText={setText}
          voice={voice}
          busy={gone}
          files={files}
          onAddFiles={onAdd}
          onRemoveFile={(f) => (setFiles((x) => x.filter((y) => y.uri !== f.uri)), setBad(null))}
          placeholder={tr('ask.sayHint', { name })}
          label={tr('ask.whatToDo', { name })}
          send={{ say: tr('ask.letWrite'), status: uploading ? 'busy' : gone ? 'done' : undefined, disabled: !ready, onPress: () => void send() }}
        />
      </View>

      <TopBar modal top={top} title="" onBack={() => navigation.goBack()} />
      {voice.sheets}
      <Toast text={askToast ?? toast} />
    </View>
  );
}

const st = StyleSheet.create({
  mid: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', gap: 12, paddingHorizontal: 24, paddingBottom: 12 },
  title: { fontSize: 22, lineHeight: 28, fontWeight: '700', textAlign: 'center', marginTop: 2 },
  where: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 46, borderRadius: 23, paddingLeft: 20, paddingRight: 16, maxWidth: 320 },
  note: { fontSize: 15, lineHeight: 20, textAlign: 'center', paddingHorizontal: 8 },
  bottom: { flexShrink: 0, paddingHorizontal: 12, paddingTop: 4, gap: 8 },
  above: { fontSize: 15, lineHeight: 20, paddingHorizontal: 14 },
});
