// Pictures pasted on the computer (`prompt` `images`): read while the
// prompt is being sent (`$.prompt.media` answers only then), each given an id of this plugin's, and
// posted to the core on its own with `POST /v1/images`, so the conversation on the Mac and the
// phones shows the picture, not only its name.

/** One slice as `$.prompt.media` answers it (the type file's `PromptMedia`). */
export type MediaSlice =
  | { type: 'image' | 'document'; mediaType: string; base64: string; size: number; next?: number }
  | { unreadable: string }
  | { deny: string }

export type Attached = { type: string; mediaType?: string; filename?: string; id?: string }

export type Picture = { id: string; name?: string; mime: string; data: string }

/** Largest picture read, decoded; the core takes no more (`images::MAX_BYTES`). */
export const MAX_PICTURE = 12 * 1024 * 1024
/** Most pictures read from one prompt. */
export const MAX_PICTURES = 8

const TAKEN = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/gif', 'image/webp', 'image/heic'])

/** An id the core takes: `im_`, then lowercase letters, digits and `-`. */
export function pictureId(now: number, rand: () => number): string {
  return `im_${now.toString(36)}-${Math.floor(rand() * 36 ** 8)
    .toString(36)
    .padStart(8, '0')}`
}

/** Reads the pasted pictures; one that cannot be read, is too large or of a type not taken is left out. */
export async function readPictures(
  attached: readonly Attached[],
  media: (a: { id: string; offset?: number }) => Promise<MediaSlice>,
  newId: () => string,
): Promise<Picture[]> {
  const out: Picture[] = []
  for (const a of attached) {
    if (out.length >= MAX_PICTURES) break
    if (a.type !== 'image' || !a.id) continue
    let data = ''
    let mime: string | undefined
    let offset: number | undefined
    let ok = true
    for (let i = 0; i < 16; i++) {
      const s = await media({ id: a.id, ...(offset === undefined ? {} : { offset }) }).catch(() => null)
      if (!s || !('base64' in s) || s.type !== 'image' || s.size > MAX_PICTURE) {
        ok = false
        break
      }
      mime = s.mediaType
      data += s.base64
      if (s.next === undefined) break
      offset = s.next
    }
    if (!ok || !mime || !TAKEN.has(mime) || !data) continue
    out.push({ id: newId(), ...(a.filename ? { name: a.filename } : {}), mime, data })
  }
  return out
}
