// Images and files carried by a task: images show a thumbnail and open full size on tap, files are one per row and open in the system preview. Shared by three places: the look before sending, entrusted-out ones, and received ones.
import React, { useMemo, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../../theme/ThemeProvider';
import { Spinner } from '../../ui/kit';
import { Sym } from '../../ui/native';
import { fileOf } from '../../people/chat.ts';
import { fileSize } from '../../people/chatView.ts';
import { previewFile } from '../../people/native.ts';
import type { FileRef } from '../../people/repo.ts';
import { attachmentsOf, isPicture } from '../../people/ask/files.ts';
import { Block, styles as s } from './parts';
import { Pictures, Thumb } from './ReviewSheets';

export function AskFiles({ brief, say }: { /** the fields of a task, the brief of a draft */ brief: unknown; /** say something when it cannot be opened */ say?: (x: string) => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  // Keep the same reference for the same batch of files: a task update does not refetch images
  const key = attachmentsOf(brief).map((x) => x.blob_id).join();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const files = useMemo(() => attachmentsOf(brief), [key]);
  const pics = useMemo(() => files.filter(isPicture), [files]);
  const [big, setBig] = useState<number | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const [bad, setBad] = useState(false);
  if (!files.length) return null;
  const open = async (x: FileRef) => {
    if (opening) return;
    setOpening(x.blob_id);
    setBad(false);
    const p = await fileOf(x).catch(() => null);
    const ok = !!p && (await Promise.resolve(previewFile(p, x.mime, x.name)).catch(() => false));
    setOpening(null);
    if (!ok) say ? say(tr('ask.fileGone')) : setBad(true);
  };
  return (
    <Block gap={8}>
      <Text accessibilityRole="header" style={[s.small, { color: t.textSub }]}>{tr('ask.secFiles')}</Text>
      {pics.length ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {pics.map((x, i) => <Thumb key={x.blob_id} f={x} onPress={() => setBig(i)} />)}
        </View>
      ) : null}
      {files.filter((x) => !isPicture(x)).map((x) => (
        <Pressable key={x.blob_id} accessibilityRole="button" accessibilityLabel={x.name} onPress={() => void open(x)} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44, opacity: pressed ? 0.5 : 1 })}>
          <Sym name="doc" else="file" size={20} weight="regular" color={t.textBody} />
          <Text numberOfLines={2} style={[s.body, { flex: 1, color: t.text }]}>{x.name}</Text>
          {opening === x.blob_id ? <Spinner small color={t.textSub} /> : <Text style={[s.small, { color: t.textSub }]}>{fileSize(x.size)}</Text>}
        </Pressable>
      ))}
      {bad ? <Text style={[s.small, { color: t.redText }]}>{tr('ask.fileGone')}</Text> : null}
      <Pictures files={pics} at={big} onClose={() => setBig(null)} />
    </Block>
  );
}
