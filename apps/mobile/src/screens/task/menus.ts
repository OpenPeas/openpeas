// Which items are in the system menus (MenuButton in ui/menu.tsx): choose model and thinking depth, choose permission (TDTF1-3),
// add image or file (TDM2). Shared by the conversation page and new task. Pure functions, tested in Node.
import type { MenuEntry } from '../../ui/native/menuButtonView.ts';
import type { ModelInfo } from '../../sync/ledger.ts';
import { EFFORTS, effortText, isEffort, type Effort } from './modelEffort.ts';

type Tr = (key: string, opts?: Record<string, unknown>) => string;

/** One row per model, the one in use ticked; below it the "thinking depth" group lists its levels directly (it used to open another layer on tap). There is no "default" row (new tasks also always pick a concrete one); when the depth cannot be read from a task, no level is ticked (it runs per the computer's setting). off: the computer is offline, viewable but not changeable. */
export function modelMenu(o: { models: ModelInfo[]; model: string | null; effort: Effort | null; off?: boolean }, tr: Tr): MenuEntry[] {
  return [
    {
      inline: true,
      children: [
        ...o.models.map((m) => ({ id: `m:${m.id}`, title: m.label, on: o.model === m.id, disabled: !!o.off })),
      ],
    },
    // The levels are laid out directly in the menu, with a small grey heading "Thinking depth" above; one tap selects (it used to take another tap to see the levels)
    {
      inline: true,
      title: tr('modelEffort.menuEffort'),
      children: EFFORTS.map((e) => ({ id: `e:${e}`, title: effortText(e, tr), on: o.effort === e, disabled: !!o.off })),
    },
  ];
}
/** Which one was tapped: only the one tapped, null means "default" */
export function pickedModel(id: string): { model?: string | null; effort?: Effort | null } {
  const v = id.slice(2);
  if (id.startsWith('m:')) return { model: v || null };
  return { effort: isEffort(v) ? v : null };
}

export type Tier = 'ask' | 'auto' | 'official';
/** Permission: ask me every time, regular auto (after 2 hours or 8 hours it returns to ask-every-time by itself), official auto. running: for a task already running, official auto can be neither switched in nor out. */
/** Regular auto with no time limit: three levels, one row each, no 2-hour or 8-hour. */
export function tierMenu(o: { tier: Tier; running?: boolean }, tr: Tr): MenuEntry[] {
  const locked = !!o.running && o.tier === 'official';
  return [
    { id: 'ask', title: tr('task.tier.ask'), sub: tr('newtask.permAskDesc'), on: o.tier === 'ask', disabled: locked },
    { id: 'auto', title: tr('task.tier.auto'), sub: tr('newtask.permAutoDesc'), on: o.tier === 'auto', disabled: locked },
    { id: 'official', title: tr('task.tier.official'), sub: tr(o.running && !locked ? 'tierSheet.officialOnlyNew' : 'newtask.permOfficialDesc'), on: o.tier === 'official', disabled: !!o.running },
    // The other things regular auto still asks about go into the "Details" that is collapsed by default (only deleting things, uploading to the internet and publishing a new version are written up front)
    { title: tr('newtask.autoMore'), children: [{ id: 'auto-more', title: tr('newtask.autoMoreTitle'), sub: tr('newtask.autoMoreBody'), disabled: true }] },
  ];
}
export function pickedTier(id: string): { tier: Tier } {
  return { tier: id.split(':')[0] as Tier };
}

export type AttachFrom = 'camera' | 'library' | 'file';
export const attachMenu = (tr: Tr): MenuEntry[] => [
  { id: 'camera', title: tr('attach.camera'), symbol: 'camera' },
  { id: 'library', title: tr('attach.library'), symbol: 'photo.on.rectangle' },
  { id: 'file', title: tr('attach.file'), symbol: 'folder' },
];
