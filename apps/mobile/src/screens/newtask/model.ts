// Picking a project for a new task. Pure functions, tested in Node.
import type { Ledger, Project } from '../../sync/ledger.ts';
import { pcOf, qid, splitQid } from '../../sync/multi.ts';
import { runningByProject, runningKey } from '../tasks/model.ts';
import { shortProject } from '../../ui/fmt.ts';
import type { MenuEntry } from '../../ui/native/menuButtonView.ts';

/** new_folder: chosen on the phone via "New folder", not created yet; when sent the computer creates it first and then opens. */
export type ProjectRow = Project & { doing: number; new_folder?: { in: string; name: string } };

/** Folders Claude itself discards after use (spare, scratch area, temp folders) are nobody's project and are not listed (same rule as the Mac). */
export const throwaway = (path: string) => ['/.claude/', '/tmp/claude-', '/var/folders/', '/Library/Application Support/'].some((x) => path.includes(x));

/** Most recently used on top; if the computer gave no project list, use the projects seen in tasks. The count only includes tasks running on the same computer (same as "Running" on Home; it used to count everything opened but not wrapped up, which once showed "640 in progress"). */
export function projectRows(l: Ledger): ProjectRow[] {
  // "N running": the same rule and the same number as Home "Running" (tasks/model.ts isRunning).
  // It used to count everything busy, including ignored ones and ones stopped waiting for your answer. Count first: going through all tasks for each project is very slow when there are many projects and tasks
  const running = runningByProject(l.tasks, l.cards);
  const doing = (p: Project) => running.get(runningKey(pcOf(p.id), p.name)) ?? 0;
  let list: Project[];
  if (l.projects && l.projects.length) list = l.projects.filter((p) => !throwaway(p.path));
  else {
    const seen = new Map<string, string>();
    for (const t of l.tasks) {
      const prev = seen.get(t.project);
      if (!prev || Date.parse(t.last_activity) > Date.parse(prev)) seen.set(t.project, t.last_activity);
    }
    list = [...seen].map(([name, last]) => ({ id: name, name, path: '', git: true, exists: true, last_used: last }));
  }
  return list
    .map((p) => ({ ...p, doing: doing(p) }))
    .sort((a, b) => (a.exists === b.exists ? (Date.parse(b.last_used) || 0) - (Date.parse(a.last_used) || 0) : a.exists ? -1 : 1));
}

/** Menu shown when tapping the project on the writing page: the 12 most recently used (the selected one is always in), grouped by computer when several are connected; same names get the path. At the end "All projects" and "New folder". */
export const PROJECTS_IN_MENU = 12;
export function projectMenu(rows: ProjectRow[], picked: ProjectRow, o: { canNew: boolean }, tr: (key: string) => string): MenuEntry[] {
  const live = rows.filter((r) => r.exists);
  const top = live.slice(0, PROJECTS_IN_MENU);
  const list = top.some((r) => r.id === picked.id) ? top : [picked, ...top.slice(0, PROJECTS_IN_MENU - 1)];
  const item = (r: ProjectRow): MenuEntry => {
    const twin = list.some((x) => x !== r && shortProject(x.name) === shortProject(r.name) && x.pc_label === r.pc_label);
    return { id: r.id, title: shortProject(r.name), on: r.id === picked.id, ...(twin && r.path ? { sub: r.path } : {}) };
  };
  const pcs = [...new Set(list.map((r) => r.pc_label ?? ''))];
  const groups: MenuEntry[] = pcs.length > 1 ? pcs.map((pc) => ({ title: pc, inline: true, children: list.filter((r) => (r.pc_label ?? '') === pc).map(item) })) : [{ inline: true, children: list.map(item) }];
  const more: MenuEntry[] = [
    ...(live.length > PROJECTS_IN_MENU ? [{ id: 'all', title: tr('newtask.allProjects'), symbol: 'square.grid.2x2' }] : []),
    ...(o.canNew ? [{ id: 'new', title: tr('newtask.newFolder'), symbol: 'folder.badge.plus' }] : []),
  ];
  return more.length ? [...groups, { inline: true, children: more }] : groups;
}

/** The parent folder of a path; empty when already at the top. */
export function parentDir(path: string): string {
  const p = path.replace(/\/+$/, '');
  const i = p.lastIndexOf('/');
  return i > 0 ? p.slice(0, i) : '';
}

export type FolderPlace = { pc: string; pc_label?: string; dir: string };

/**
 * Where a new folder can go: the level of folders where used projects live (the computer only accepts these),
 * the level with more projects first, ties by most recent use. Computers are counted separately.
 */
export function folderPlaces(rows: ProjectRow[]): FolderPlace[] {
  const by = new Map<string, FolderPlace & { n: number; last: number }>();
  for (const r of rows) {
    if (!r.exists || !r.path || r.new_folder) continue;
    const dir = parentDir(r.path);
    if (!dir) continue;
    const pc = pcOf(r.id);
    const key = `${pc}\n${dir}`;
    const last = Date.parse(r.last_used) || 0;
    const x = by.get(key);
    if (x) {
      x.n += 1;
      x.last = Math.max(x.last, last);
    } else by.set(key, { pc, pc_label: r.pc_label, dir, n: 1, last });
  }
  return [...by.values()].sort((a, b) => b.n - a.n || b.last - a.last).map(({ pc, pc_label, dir }) => ({ pc, pc_label, dir }));
}

/** Whether a new folder name can be used: same rules as on the computer (engine.rs folder_name_ok). */
export function folderNameOk(name: string): boolean {
  const n = name.trim();
  const bad = (c: string) => c === '/' || c === '\\' || c === ':' || c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127;
  return n.length > 0 && [...n].length <= 80 && !n.startsWith('.') && ![...n].some(bad);
}

/** The row used by the writing page after choosing "New folder": not a git repo, the folder counts as present. */
export function newFolderRow(place: FolderPlace, name: string, nowIso: string): ProjectRow {
  const n = name.trim();
  const path = `${place.dir}/${n}`;
  return {
    id: place.pc ? qid(place.pc, `new:${path}`) : `new:${path}`,
    name: n,
    path,
    git: false,
    exists: true,
    last_used: nowIso,
    pc_label: place.pc_label,
    doing: 0,
    new_folder: { in: place.dir, name: n },
  };
}

/** project_id of task.new: empty for a new folder (only the computer prefix is kept so we know which one to send to); an old computer replies "unknown project" instead of opening in the wrong place. */
export function newTaskProjectId(p: ProjectRow): string {
  if (!p.new_folder) return p.id;
  const { pc } = splitQid(p.id);
  return pc ? qid(pc, '') : '';
}

/** The English reasons the computer gives when it could not create the folder, turned into phone wording (unrecognized ones are shown as is). */
export const FOLDER_REASONS: Record<string, string> = {
  'a folder with that name is already there': 'newtask.folderExists',
  'that folder name cannot be used': 'newtask.folderBadName',
  'new folders go next to a project on this computer': 'newtask.folderPlace',
  'the folder could not be made': 'newtask.folderFail',
};
