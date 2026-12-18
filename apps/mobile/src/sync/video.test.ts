// Before sending a video, compress it so the short side is 720, then check it against 100 MB and 180 seconds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prepareVideo, needsCompress, SHORT_SIDE } from './video.ts';
import type { Picked } from './upload.ts';

const v = (over: Partial<Picked> = {}): Picked => ({ uri: 'file:///tmp/a.mov', name: 'IMG_0001.MOV', size: 300 * 1024 * 1024, mime: 'video/quicktime', kind: 'video', durationS: 60, ...over });

test('VC-1 compress only when the short side is over 720; 720 or less, or size unknown, is still handed to the compressor (the native side decides)', () => {
  assert.equal(SHORT_SIDE, 720);
  assert.equal(needsCompress(1080, 1920), true);
  assert.equal(needsCompress(1920, 1080), true);
  assert.equal(needsCompress(720, 1280), false);
  assert.equal(needsCompress(480, 640), false);
});

test('VC-2 check the duration first: over 180 seconds is not compressed and is refused at once; after compressing, check the compressed file (mp4) against 100 MB', async () => {
  let calls = 0;
  const compress = async () => (calls++, { path: '/tmp/out.mp4', size: 40 * 1024 * 1024, durationS: 60 });
  assert.deepEqual(await prepareVideo(v({ durationS: 200 }), compress), { ok: false, reason: 'too_long' });
  assert.equal(calls, 0, 'too long ones are not compressed');
  const r = await prepareVideo(v(), compress);
  assert.ok(r.ok);
  assert.deepEqual(r.ok && [r.file.uri, r.file.size, r.file.mime, r.file.name, r.file.kind, r.compressed], ['file:///tmp/out.mp4', 40 * 1024 * 1024, 'video/mp4', 'IMG_0001.mp4', 'video', true]);
});

test('VC-3 still over 100 MB after compressing is refused at once; if the duration was not available at selection time, use the one measured after compressing', async () => {
  assert.deepEqual(await prepareVideo(v(), async () => ({ path: '/tmp/out.mp4', size: 120 * 1024 * 1024, durationS: 170 })), { ok: false, reason: 'too_large' });
  assert.deepEqual(await prepareVideo(v({ durationS: undefined }), async () => ({ path: '/tmp/o.mp4', size: 1000, durationS: 181 })), { ok: false, reason: 'too_long' });
});

test('VC-4 native says no compression needed (already no more than 720): send as is; compression failed: if the original is within the limit send it, if over, refuse as usual', async () => {
  const small = v({ size: 5 * 1024 * 1024 });
  const same = await prepareVideo(small, async () => null);
  assert.ok(same.ok && same.file === small && !same.compressed);
  const failedSmall = await prepareVideo(small, async () => {
    throw new Error('codec');
  });
  assert.ok(failedSmall.ok && failedSmall.file === small);
  assert.deepEqual(
    await prepareVideo(v(), async () => {
      throw new Error('codec');
    }),
    { ok: false, reason: 'too_large' },
  );
});

test('VC-5 non-video does not go through here', async () => {
  const img: Picked = { uri: 'file:///a.jpg', name: 'a.jpg', size: 10, mime: 'image/jpeg', kind: 'image' };
  const r = await prepareVideo(img, async () => {
    throw new Error('should not be called');
  });
  assert.ok(r.ok && r.file === img);
});
