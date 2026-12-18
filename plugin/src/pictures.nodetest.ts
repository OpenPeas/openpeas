// Images pasted on the computer are shown in the conversation (`images` of `prompt`).

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type MediaSlice, pictureId, readPictures } from './pictures.ts'

test('PI1 reading pasted images: slices are joined; ones that cannot be read, are not images, are too big or of an unaccepted type are not carried', async () => {
  const slices: Record<string, MediaSlice[]> = {
    a: [
      { type: 'image', mediaType: 'image/png', base64: 'AAA', size: 6, next: 3 },
      { type: 'image', mediaType: 'image/png', base64: 'BBB', size: 6 },
    ],
    b: [{ unreadable: 'too big' }],
    c: [{ type: 'image', mediaType: 'image/svg+xml', base64: 'x', size: 1 }],
    d: [{ type: 'image', mediaType: 'image/jpeg', base64: 'x', size: 13 * 1024 * 1024 }],
  }
  const asked: unknown[] = []
  let n = 0
  const got = await readPictures(
    [
      { type: 'image', filename: 'shot.png', id: 'a' },
      { type: 'image', id: 'b' },
      { type: 'image', id: 'c' },
      { type: 'image', id: 'd' },
      { type: 'document', id: 'e' },
      { type: 'image' },
    ],
    async (q) => {
      asked.push(q)
      return slices[q.id]![q.offset === undefined ? 0 : 1]!
    },
    () => `im_t${++n}xxxxx`,
  )
  assert.deepEqual(got, [{ id: 'im_t1xxxxx', name: 'shot.png', mime: 'image/png', data: 'AAABBB' }])
  assert.deepEqual(asked.slice(0, 2), [{ id: 'a' }, { id: 'a', offset: 3 }])
})

test('PI2 the image id has the shape the core accepts: im_ plus lowercase letters, digits and -', () => {
  for (const r of [0, 0.5, 0.999999])
    assert.match(
      pictureId(Date.now(), () => r),
      /^im_[a-z0-9-]{6,60}$/,
    )
})
