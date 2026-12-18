// The compose box at the bottom of popup pages and the "write an entrust" page (new task, entrust and write entrust are the same one, looking like the task conversation box):
// a full-width line to write on top (three lines high to start, size 17), selected image files laid out under the text, and the bottom row has "+", the microphone, (an optional bottom-right item) and the round send button.
// Microphone: tap to record, the transcribed text goes at the cursor, and you review it before sending (useWriteVoice).
import React, { useRef, useState } from 'react';
import { Keyboard, StyleSheet, TextInput, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../theme/ThemeProvider';
import { writeBox } from './writeBox.ts';
import { porcelain } from './gel';
import { txt } from '../theme/tokens';
import { ComposerIcon, RoundAct } from './composer';
import { AttachButton } from '../screens/task/ModelCorner';
import { AttachSheet } from '../screens/task/AttachSheet';
import { PickedStrip } from '../screens/task/PickedStrip';
import type { AttachFrom } from '../screens/task/menus.ts';
import type { Picked } from '../sync/upload.ts';
import { useVoiceConfig, useVoicePrefs } from '../voice/store';
import { voicePrefs } from '../voice/prefs';
import { joinSaid } from '../voice/model';
import { DictationBar, useDictation } from '../voice/dictate';
import { IntroSheet, PermSheet, voiceGate } from '../voice/ui';

/** The microphone set: recorded text is inserted at the cursor. sheets must be placed in the page (the explanation and the permission request, two sheets) */
export function useWriteVoice(o: { setText: (f: (cur: string) => string) => void; onUsed?: () => void; onNote: (key: string) => void; /** when leaving this page while recording or transcribing, it still finishes and puts the text in (setText must write into the draft, useDraft) */ keep?: boolean }) {
  const voiceCfg = useVoiceConfig();
  useVoicePrefs();
  const [sheet, setSheet] = useState<null | 'intro' | 'perm'>(null);
  const sel = useRef({ start: 0, end: 0 });
  const dict = useDictation({
    gate: () => voiceGate({ consented: voicePrefs.consented(), showIntro: () => (Keyboard.dismiss(), setSheet('intro')), showPerm: () => (Keyboard.dismiss(), setSheet('perm')) }),
    onText: (said) => {
      o.setText((cur) => {
        const at = Math.min(sel.current.end, cur.length);
        const head = joinSaid(cur.slice(0, at), said);
        sel.current = { start: head.length, end: head.length };
        return head + cur.slice(at);
      });
      o.onUsed?.();
    },
    onNote: o.onNote,
    keep: o.keep,
  });
  const onIntroOk = async () => {
    setSheet(null);
    await voicePrefs.setConsented(true);
    setTimeout(dict.start, 350); // record after the explanation sheet has closed (the system asks when permission has not been given)
  };
  const sheets = (
    <>
      <IntroSheet visible={sheet === 'intro'} provider={voiceCfg?.provider ?? ''} onOk={() => void onIntroOk()} onLater={() => setSheet(null)} />
      <PermSheet visible={sheet === 'perm'} onClose={() => setSheet(null)} />
    </>
  );
  return { dict, on: !!voiceCfg, sel, sheets };
}

export type WriteVoice = ReturnType<typeof useWriteVoice>;

export function WriteField({
  text,
  onChangeText,
  voice,
  files,
  onAddFiles,
  onRemoveFile,
  busy,
  placeholder,
  autoFocus,
  corner,
  send,
  label,
  maxLength = 4000,
  chat,
}: {
  text: string;
  onChangeText: (s: string) => void;
  voice: WriteVoice;
  /** Selected image files; if not given there is no "+" */
  files?: Picked[];
  /** Newly selected (not yet deduplicated) */
  onAddFiles?: (f: Picked[]) => void;
  onRemoveFile?: (f: Picked) => void;
  /** Sending: the text, "+" and microphone cannot be tapped */
  busy?: boolean;
  placeholder?: string;
  autoFocus?: boolean;
  /** Left of the send button (the model and thinking depth on the new task page) */
  corner?: React.ReactNode;
  send: { say: string; status?: 'busy' | 'done'; disabled?: boolean; onPress: () => void };
  /** Read by the screen reader; if not given it is "write a message" */
  label?: string;
  maxLength?: number;
  /** Like the task conversation page's compose box: one line high, grows by itself when more is written (used by the write-entrust page); if not set it is the new task page's three lines high */
  chat?: boolean;
}) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const [attach, setAttach] = useState<AttachFrom | null>(null);
  const { dict } = voice;
  return (
    <View style={chat ? [porcelain(t.bg === '#000000'), st.chatBox] : [writeBox.box, { backgroundColor: t.card, borderCurve: 'continuous' }]}>
      {dict.phase.kind !== 'idle' && !text ? null : (
        <TextInput
          autoFocus={autoFocus}
          multiline
          maxLength={maxLength}
          editable={!busy && dict.phase.kind === 'idle'}
          value={text}
          onChangeText={onChangeText}
          onSelectionChange={(e) => (voice.sel.current = e.nativeEvent.selection)}
          placeholder={placeholder}
          placeholderTextColor={t.textSub}
          accessibilityLabel={label ?? tr('common.writeLabel')}
          style={[chat ? st.chatInput : writeBox.input, { color: t.text }]}
        />
      )}
      {files && onRemoveFile ? <PickedStrip files={files} disabled={busy} onRemove={onRemoveFile} style={chat ? st.chatFiles : st.files} /> : null}
      {dict.phase.kind !== 'idle' ? (
        <DictationBar inset={!chat} d={dict} />
      ) : (
        <View style={chat ? st.chatFoot : writeBox.foot}>
          {files && onAddFiles ? <AttachButton disabled={busy} onPick={setAttach} /> : null}
          {voice.on ? <ComposerIcon name="mic" else="plus" say={tr('voice.micLabel')} disabled={busy} onPress={() => (Keyboard.dismiss(), dict.start())} /> : null}
          <View style={st.left} />
          {corner}
          <RoundAct act="send" say={send.say} status={send.status} disabled={send.disabled} onPress={send.onPress} />
        </View>
      )}
      {files && onAddFiles ? (
        // only select for now, upload when sending
        <AttachSheet visible={!!attach} from={attach} taskId="" onClose={() => setAttach(null)} onPicked={(list) => onAddFiles(list.filter((f) => !files.some((y) => y.uri === f.uri)))} />
      ) : null}
    </View>
  );
}

const st = StyleSheet.create({
  files: { paddingHorizontal: 6, paddingBottom: 4 },
  left: { flex: 1, minWidth: 0, justifyContent: 'center', paddingLeft: 2 },
  // these numbers are the same as the task conversation page's (TaskDetailScreen's dock, input, foot, files)
  chatBox: { borderRadius: 28, borderCurve: 'continuous' },
  chatInput: { minHeight: 46, maxHeight: 188, paddingHorizontal: 18, paddingTop: 13, paddingBottom: 4, ...txt.body, textAlignVertical: 'top' },
  chatFoot: { flexDirection: 'row', alignItems: 'center', gap: 2, paddingLeft: 8, paddingRight: 8, paddingBottom: 8 },
  chatFiles: { paddingHorizontal: 14, paddingTop: 6 },
});
