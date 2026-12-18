// Images and files attached when entrusting something: which are accepted, how big, how many; reading file references out of untrusted data. Pure functions, tested in Node.
import type { FileRef } from '../repo.ts';
import type { Picked } from '../../sync/upload.ts';

/** At most this many per item (the account service allows at most 10 files per message) */
export const ASK_FILES_MAX = 9;
/** Max 10 MB each (kept in step with ASK_ONE_MAX in the desktop core people/files.rs) */
export const ASK_FILE_MAX = 10 * 1024 * 1024;
const PICTURES = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'heic', 'heif'];
const DOCS = ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'csv'];
const ext = (name: string) => (/\.([^.]+)$/.exec(name)?.[1] ?? '').toLowerCase();

export const isPicture = (f: Pick<FileRef, 'name' | 'mime'>): boolean => f.mime.startsWith('image/') || PICTURES.includes(ext(f.name));

export type Refused = { why: 'type' | 'big' | 'empty' | 'many'; name: string };
/** More were picked: add the ones that fit, and say why for the first one that can't be added */
export function addFiles(had: Picked[], more: Picked[]): { files: Picked[]; refused?: Refused } {
  const files = [...had];
  let refused: Refused | undefined;
  for (const f of more) {
    if (files.some((x) => x.uri === f.uri)) continue;
    // The photo library sometimes gives a name with no extension, or the original is HEIC and has already been compressed to JPEG: name it by the real type
    const name = f.kind === 'image' && /^image\/(jpe?g)$/.test(f.mime) && !['jpg', 'jpeg'].includes(ext(f.name)) ? `${f.name.replace(/\.[^.]+$/, '') || 'photo'}.jpg` : f.name;
    const why = f.kind === 'video' || ![...PICTURES, ...DOCS].includes(ext(name)) ? 'type' : f.size <= 0 ? 'empty' : f.size > ASK_FILE_MAX ? 'big' : files.length >= ASK_FILES_MAX ? 'many' : null;
    if (why) refused ??= { why, name };
    else files.push({ ...f, name });
  }
  return { files, ...(refused ? { refused } : {}) };
}

/** Attachments carried by one item or one draft; unrecognised ones are skipped */
export function attachmentsOf(brief: unknown): FileRef[] {
  const l = (brief as { attachments?: unknown } | null | undefined)?.attachments;
  return (Array.isArray(l) ? l : []).filter((x): x is FileRef => !!x && typeof x.blob_id === 'string' && typeof x.file_key === 'string' && typeof x.sha256 === 'string' && typeof x.name === 'string' && typeof x.size === 'number').map((x) => (typeof x.mime === 'string' ? x : { ...x, mime: 'application/octet-stream' }));
}

/** Files mentioned by a message: reported to the account service together when sending so the other side can fetch them (item attachments, delivery screenshots). At most 10 */
export function blobIdsOf(plain: Record<string, unknown>): string[] {
  const items = Array.isArray(plain.items) ? (plain.items as { evidence?: unknown }[]) : [];
  const ids = [plain.attachments, ...items.map((i) => i?.evidence)].flatMap((l) => (Array.isArray(l) ? l : [])).map((f) => f?.blob_id);
  return [...new Set(ids.filter((x): x is string => typeof x === 'string'))].slice(0, 10);
}
