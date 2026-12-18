// The "+" on task details (TDM2): take a photo, pick from the library, pick a file, and send it to this window. Tapping "+" opens a system menu (menus.ts); this handles picking, uploading and where the upload has got to.
// Files are encrypted and uploaded in 1 MB chunks to account-service staging, then the PC is told; the PC puts them in the project's .phone-inbox/ and lets the window look.
// Video is first compressed on the phone to a short side of 720 (src/sync/video.ts), then checked: over 100 MB, or video over 180 seconds, is rejected on the spot.
import React, { useEffect, useRef, useState } from 'react';
import { PermissionsAndroid, Platform, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { launchCamera, launchImageLibrary, type Asset } from 'react-native-image-picker';
import { pick, keepLocalCopy, isErrorWithCode, errorCodes } from '@react-native-documents/picker';
import { Sheet } from '../../ui/Sheet';
import { useRaised, useTheme } from '../../theme/ThemeProvider';
import { sync, useSendPhase, useSendStatus } from '../../sync/store.ts';
import { splitQid } from '../../sync/multi.ts';
import { uploadFile, type Picked } from '../../sync/upload.ts';
import { prepareVideo } from '../../sync/video.ts';
import { compressVideo } from '../../sync/videoNative';
import { fileIo } from './fileIo.ts';
import { DELIVERED_HOLD_MS, Shake, Spinner } from '../../ui/kit';
import { BigButton } from '../../ui/buttons';
import { Sym, haptic } from '../../ui/native';
import { hasOwnPicker } from '../../sync/photosNative';
import { PhotoPicker } from './PhotoPicker';
import type { AttachFrom } from './menus.ts';


function fromAsset(a: Asset): Picked | null {
  if (!a.uri) return null;
  const video = (a.type ?? '').startsWith('video');
  return { uri: a.uri, name: a.fileName ?? (video ? 'video.mov' : 'photo.jpg'), size: a.fileSize ?? 0, mime: a.type ?? 'application/octet-stream', kind: video ? 'video' : 'image', durationS: video ? a.duration : undefined };
}

type Phase = { kind: 'pick' } | { kind: 'compressing'; name: string } | { kind: 'uploading'; name: string; done: number; total: number } | { kind: 'sent'; name: string; msgId: string; at: number } | { kind: 'error'; text: string };

type Props = {
  visible: boolean;
  taskId: string;
  onClose: () => void;
  onSent?: (file: Picked, msgId: string) => void;
  /** Which item was tapped in the "+" system menu: go straight to taking the photo / picking */
  from?: AttachFrom | null;
  /** One already chosen (chosen in a new task): upload as soon as it opens */
  start?: Picked;
  /** Pick only, don't upload yet (the new task isn't started): hand the choice to that page and close the sheet. The library can pick several at once; give them all. */
  onPicked?: (f: Picked[]) => void;
};

export function AttachSheet({ visible, taskId, onClose, onSent, start, from, onPicked }: Props) {
  const t = useTheme();
  const raised = useRaised();
  const { t: tr } = useTranslation();
  const [phase, setPhase] = useState<Phase>({ kind: 'pick' });
  // Our own photo picker (iOS, view large first then select); Android stays with the system one
  const [ownPicker, setOwnPicker] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const st = useSendStatus(phase.kind === 'sent' ? phase.msgId : null);
  // No reply in 5 seconds counts as "still sending"; only a dropped link or no reply in 30 seconds counts as not delivered
  const sendPh = useSendPhase(phase.kind === 'sent' ? phase.msgId : null, phase.kind === 'sent' ? phase.at : 0, taskId);

  useEffect(() => {
    if (!visible) return;
    setPhase({ kind: 'pick' });
    if (start) void send(start);
    else if (from) void (from === 'file' ? file() : media(from === 'camera'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, start, from]);

  const send = async (picked: Picked | null) => {
    if (!picked) return onClose();
    if (onPicked) return (onPicked([picked]), onClose());
    const core = sync.coreOf(taskId);
    if (!core) return setPhase({ kind: 'error', text: tr('attach.noComputer') });
    let f = picked;
    if (f.kind === 'video') {
      setPhase({ kind: 'compressing', name: f.name });
      const v = await prepareVideo(f, compressVideo);
      // File over 100 MB, video too long: just refused, a lighter "reminder"
      if (!v.ok) return (haptic('warn'), setPhase({ kind: 'error', text: tr(v.reason === 'too_large' ? 'attach.too_large_video' : `attach.${v.reason}`) }));
      f = v.file;
    }
    setPhase({ kind: 'uploading', name: f.name, done: 0, total: 1 });
    const ac = new AbortController();
    abortRef.current = ac;
    const r = await uploadFile(
      core,
      splitQid(taskId).id,
      f,
      fileIo(f),
      (p) => setPhase({ kind: 'uploading', name: f.name, done: p.done, total: p.total }),
      ac.signal,
    ).catch(() => ({ ok: false as const, reason: 'upload_failed' as const }));
    abortRef.current = null;
    if (!r.ok && r.reason === 'cancelled') return onClose();
    if (!r.ok) return setPhase({ kind: 'error', text: tr(`attach.${r.reason}`) });
    onSent?.(f, r.msgId);
    setPhase({ kind: 'sent', name: f.name, msgId: r.msgId, at: Date.now() });
  };

  const media = async (camera: boolean) => {
    // Photos are compressed to a long side of about 2000 at quality 0.8 before sending (originals of several MB upload slowly; Claude already shrinks images to a long side of 1500-ish, so what it sees is the same).
    // For the original, use "Choose file", which doesn't compress
    // Multi-select in the library with check marks, then tap "Add": up to 9 at a time; the system's own multi-select only checks on tapping a thumbnail without navigating away, and long-press shows the large image.
    // Multi-select only when picking without uploading (queued above the composer); taking a photo stays one at a time, since the system camera already has "Use Photo / Retake"
    const many = !camera && !!onPicked;
    if (many && hasOwnPicker) return setOwnPicker(true);
    const opts = { mediaType: 'mixed' as const, selectionLimit: many ? 9 : 1, videoQuality: 'high' as const, formatAsMp4: false, assetRepresentationMode: 'current' as const, maxWidth: 2000, maxHeight: 2000, quality: 0.8 as const };
    // The Android manifest declares the camera permission (needed for scanning codes), so the system camera must get this permission first, otherwise image-picker returns permission directly
    if (camera && Platform.OS === 'android' && (await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.CAMERA).catch(() => null)) !== PermissionsAndroid.RESULTS.GRANTED) {
      return setPhase({ kind: 'error', text: tr('attach.noPermission') });
    }
    const res = camera ? await launchCamera(opts) : await launchImageLibrary(opts);
    if (res.didCancel) return onClose();
    if (res.errorCode) return setPhase({ kind: 'error', text: res.errorCode === 'camera_unavailable' ? tr('attach.noCamera') : res.errorCode === 'permission' ? tr('attach.noPermission') : tr('attach.upload_failed') });
    if (many) {
      const list = (res.assets ?? []).map(fromAsset).filter((x): x is Picked => !!x);
      if (!list.length) return onClose();
      return (onPicked!(list), onClose());
    }
    await send(res.assets?.[0] ? fromAsset(res.assets[0]) : null);
  };

  const file = async () => {
    try {
      const [doc] = await pick();
      const [copy] = await keepLocalCopy({ files: [{ uri: doc.uri, fileName: doc.name ?? 'file' }], destination: 'cachesDirectory' });
      if (copy.status !== 'success') return setPhase({ kind: 'error', text: tr('attach.upload_failed') });
      await send({ uri: copy.localUri, name: doc.name ?? 'file', size: doc.size ?? 0, mime: doc.type ?? 'application/octet-stream', kind: 'file' });
    } catch (e) {
      if (isErrorWithCode(e) && e.code === errorCodes.OPERATION_CANCELED) return onClose();
      setPhase({ kind: 'error', text: tr('attach.upload_failed') });
    }
  };

  const result = phase.kind === 'sent' && st?.kind === 'done' ? st.result.outcome : null;
  // Same as feedback sent elsewhere: spinner while waiting for the PC; once accepted a green check for a second and the sheet closes itself; if not accepted or expired, red text with a light shake
  const saved = result === 'saved';
  const bad = (!!result && !saved && result !== 'queued') || (phase.kind === 'sent' && (sendPh === 'expired' || sendPh === 'failed'));
  const [shakeAt, setShakeAt] = useState(0);
  useEffect(() => {
    if (bad) setShakeAt(Date.now());
  }, [bad]);
  // The page passes a new onClose on every redraw; put it in a ref so the timer isn't reset constantly
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!saved || !visible) return;
    const timer = setTimeout(() => closeRef.current(), DELIVERED_HOLD_MS);
    return () => clearTimeout(timer);
  }, [saved, visible]);
  const sending = phase.kind === 'uploading' || phase.kind === 'compressing';
  const name = 'name' in phase ? phase.name : '';
  // Stop the one being uploaded: stops before the next chunk, doesn't notify the PC
  const stop = () => abortRef.current?.abort();
  // The PC received it and is waiting for the window to finish this turn (queued): worded like in the conversation; "PC has it saved" appears only when saved
  const status = result === 'queued'
    ? tr('detail.takenFile')
    : result
      ? tr(`attach.result.${result}`, { defaultValue: tr('attach.result.failed') })
      : phase.kind === 'sent'
        ? st?.kind === 'acked'
          ? tr('attach.waitingPc')
          : sendPh === 'expired'
            ? tr('pane.expired')
            : sendPh === 'failed'
              ? tr('pane.failed')
              : sendPh === 'queued'
                ? tr('detail.queuedBubble')
                : sendPh === 'slow'
                  ? tr('common.stillSending')
                  : tr('attach.sentToPc')
        : '';
  return (
    <>
    <Sheet
      visible={visible && phase.kind !== 'pick'}
      onDismiss={sending ? undefined : onClose}
      title={phase.kind === 'compressing' ? tr('attach.compressing') : phase.kind === 'uploading' ? tr('attach.uploading', { name }) : phase.kind === 'error' ? phase.text : name}
      body={phase.kind === 'compressing' ? tr('attach.compressingNote') : phase.kind === 'uploading' ? tr('attach.progress', { done: Math.min(phase.done + 1, phase.total), total: phase.total }) : undefined /* "chunk N" refers to the chunk being uploaded */}
    >
      {phase.kind === 'compressing' ? (
        <View style={styles.line}><Spinner /></View>
      ) : phase.kind === 'uploading' ? (
        <View style={[styles.bar, { backgroundColor: raised.card }]}>
          <View style={[styles.fill, { backgroundColor: t.primary, width: `${Math.round((phase.done / Math.max(1, phase.total)) * 100)}%` }]} />
        </View>
      ) : phase.kind === 'sent' ? (
        <Shake at={shakeAt}>
          <View style={styles.line} accessible accessibilityLiveRegion="polite">
            {saved ? <Sym name="checkmark" else="checkTiny" size={15} color={t.greenText} /> : !bad && result !== 'queued' ? <Spinner small color={t.textSub} /> : null}
            <Text style={{ flex: 1, color: saved ? t.greenText : bad ? t.redText : t.textSub, fontSize: 16, lineHeight: 22, fontWeight: saved ? '600' : '400' }}>{status}</Text>
          </View>
        </Shake>
      ) : null}
      {phase.kind === 'uploading' ? <BigButton n={3} label={tr('attach.stop')} feel="done" onPress={stop} /> : phase.kind === 'compressing' ? null : <BigButton n={3} label={tr('common.close')} onPress={onClose} />}
    </Sheet>
      <PhotoPicker
        visible={ownPicker}
        onCancel={() => (setOwnPicker(false), onClose())}
        onDone={(list) => {
          setOwnPicker(false);
          onPicked?.(list);
          onClose();
        }}
      />
    </>
  );
}

const styles = StyleSheet.create({
  line: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 8, minHeight: 30 },
  bar: { height: 6, borderRadius: 3, overflow: 'hidden', marginHorizontal: 8, marginBottom: 6 },
  fill: { height: 6 },
});
