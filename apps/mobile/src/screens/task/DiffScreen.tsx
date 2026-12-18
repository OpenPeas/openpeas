// Changes page: one card per file with line-by-line changes; if there are several hunks the first is shown, and a long new file shows only its start.
// Data is requested from the PC when opened. Files like `.env` get only a card header, no content.
import React, { memo, useCallback, useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Group, Muted } from '../../ui/primitives';
import { Empty, Page } from '../../ui/page';
import { ConnLine } from '../../ui/Conn';
import { DiffBlock } from '../../ui/Diff';
import { PillButton } from '../../ui/kit';
import { useTheme } from '../../theme/ThemeProvider';
import { sync, useSyncPick, useTaskDiff, useTaskDetail } from '../../sync/store.ts';
import { firstChunk, diffErrorKey } from './diffModel.ts';
import { changedFiles } from './model.ts';
import { lines } from '../../ui/fmt.ts';
import type { TaskDiff } from '../../sync/ledger.ts';

export function DiffScreen({ route }: { route: any }) {
  const { t: tr } = useTranslation();
  const s = useSyncPick((v) => ({ relayUp: v.relayUp }));
  const id: string = route.params?.id ?? '';
  const diff = useTaskDiff(id);
  const detail = useTaskDetail(id);
  // The "N files changed" count is the same number as on the card and the conversation page (see changedFiles in task/model.ts)
  const { uncommitted, stage } = useSyncPick((v) => {
    const x = v.ledger?.tasks.find((y) => y.id === id);
    return { uncommitted: x?.uncommitted, stage: x?.stage };
  });
  const [open, setOpen] = useState<Set<string>>(new Set());
  const expand = useCallback((path: string) => setOpen((o) => new Set([...o, path])), []);

  useEffect(() => {
    if (id && s.relayUp) sync.requestDiff(id);
  }, [id, s.relayUp]);

  const files = diff?.files ?? [];
  const add = files.reduce((n, f) => n + f.add, 0);
  const del = files.reduce((n, f) => n + f.del, 0);
  const committed = detail?.changes?.committed;
  // The top shows how many files and whether still changing; lines added/removed go on the first row (English, French and Spanish together don't fit on top). The half that is 0 is omitted
  const ok = !!diff && !diffErrorKey(diff);
  const all = stage ? changedFiles({ uncommitted, stage }, files.length + (diff?.more ?? 0)) : files.length + (diff?.more ?? 0);
  const sum = ok ? tr(committed ? 'diff.summaryCommitted' : 'diff.summary', { n: all }) : undefined;
  // Only the first 200 are listed: unlisted = total minus listed (the total is the one above, same as on the card)
  const unlisted = diff?.more ? Math.max(0, all - files.length) : 0;
  const total = ok ? lines(add, del, tr) : undefined;
  return (
    <Page title={tr('detail.changes')} sub={sum}>
      {/* The PC can't provide the changes (task.diff error) */}
      {diffErrorKey(diff) ? <Empty title={tr(diffErrorKey(diff)!)} /> : diff ? null : <ConnLine text={tr('diff.loading')} />}
      {total ? <Muted>{total}</Muted> : null}
      {files.map((f) => (
        <FileCard key={f.path} f={f} expanded={open.has(f.path)} onExpand={expand} />
      ))}
      {unlisted ? <Muted>{tr('diff.moreFiles', { n: unlisted })}</Muted> : null}
    </Page>
  );
}

/** One file's changes: not redrawn if the content is unchanged (each step on the detail page and opening other files don't touch it; long diffs run to hundreds of lines). */
const FileCard = memo(function FileCard({ f, expanded, onExpand }: { f: TaskDiff['files'][number]; expanded: boolean; onExpand: (path: string) => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const c = firstChunk(f, expanded);
  const cut = f.path.lastIndexOf('/') + 1;
  return (
    <Group style={styles.card}>
      <View style={styles.head}>
        {/* File name first, with the folder it's in below at a smaller size */}
        <Text selectable style={{ color: t.text, fontSize: 17, lineHeight: 22, fontWeight: '600' }}>{f.path.slice(cut)}</Text>
        {cut ? <Text style={{ color: t.textSub, fontSize: 14, lineHeight: 19 }}>{f.path.slice(0, cut - 1)}</Text> : null}
        <View style={styles.counts}>
          {f.new ? <Text style={{ color: t.greenText, fontSize: 15, fontWeight: '600' }}>{tr('detail.newFile')}</Text> : null}
          {f.add ? <Text style={{ color: t.greenText, fontSize: 15 }}>{tr('fmt.linesAdd', { n: f.add })}</Text> : null}
          {f.del ? <Text style={{ color: t.redText, fontSize: 15 }}>{tr('fmt.linesDel', { n: f.del })}</Text> : null}
        </View>
      </View>
      {f.hidden ? null : (
        <>
          {c.lines.length ? <DiffBlock lines={c.lines} /> : null}
          {c.moreHunks > 0 ? <Text style={{ color: t.textSub, fontSize: 15, lineHeight: 20, paddingHorizontal: 6 }}>{tr('diff.moreHunks', { n: c.moreHunks })}</Text> : null}
          {c.moreLines > 0 || c.moreHunks > 0 ? <PillButton compact label={c.moreHunks > 0 ? tr('diff.expandFile') : tr('diff.expandLines', { n: c.moreLines })} onPress={() => onExpand(f.path)} /> : null}
        </>
      )}
    </Group>
  );
});

const styles = StyleSheet.create({
  card: { padding: 12, gap: 10 },
  head: { paddingHorizontal: 6, paddingTop: 4, gap: 1 },
  counts: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 10, marginTop: 3 },
});
