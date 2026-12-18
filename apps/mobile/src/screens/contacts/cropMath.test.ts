import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clampCrop, cropRect, doubleTapCrop, maxScale, minScale, panCrop, pinchCrop, startCrop } from './cropMath.ts';

const D = 300;
const wide = { w: 2000, h: 1000 };
const tall = { w: 1000, h: 1500 };
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-6, `${a} ≈ ${b}`);

test('on open: the short side exactly covers the frame, photo centred', () => {
  const c = startCrop(wide, D);
  near(c.s, 0.3);
  near(c.oy, 0);
  near(c.ox, (300 - 600) / 2);
  const r = cropRect(c, wide, D);
  near(r.x, 0.25);
  near(r.w, 0.5);
  near(r.y, 0);
  near(r.h, 1);
});

test('no empty edge when dragging: any direction is clamped', () => {
  const c = startCrop(tall, D);
  const left = panCrop(c, 10_000, 10_000, tall, D);
  near(left.ox, 0);
  near(left.oy, 0);
  const right = panCrop(c, -10_000, -10_000, tall, D);
  near(right.ox, D - tall.w * c.s);
  near(right.oy, D - tall.h * c.s);
  const r = cropRect(right, tall, D);
  near(r.x + r.w, 1);
  near(r.y + r.h, 1);
});

test('pinch: cannot shrink below covering the frame, cannot enlarge beyond 6x', () => {
  const c = startCrop(wide, D);
  near(pinchCrop(c, 0.1, { x: 150, y: 150 }, { x: 150, y: 150 }, wide, D).s, minScale(wide, D));
  near(pinchCrop(c, 100, { x: 150, y: 150 }, { x: 150, y: 150 }, wide, D).s, maxScale(wide, D));
});

test('pinch: the spot under the midpoint of the two fingers stays put', () => {
  const c = startCrop(wide, D);
  const at = { x: 100, y: 120 };
  const before = { x: (at.x - c.ox) / c.s, y: (at.y - c.oy) / c.s };
  const z = pinchCrop(c, 2, at, at, wide, D);
  near((at.x - z.ox) / z.s, before.x);
  near((at.y - z.oy) / z.s, before.y);
});

test('double tap: zoom to 2.5x, double tap again returns to covering the frame', () => {
  const c = startCrop(wide, D);
  const z = doubleTapCrop(c, { x: 150, y: 150 }, wide, D);
  near(z.s, minScale(wide, D) * 2.5);
  near(doubleTapCrop(z, { x: 150, y: 150 }, wide, D).s, minScale(wide, D));
});

test('the cropped part always lies within the photo and is square', () => {
  for (const img of [wide, tall, { w: 800, h: 800 }]) {
    let c = startCrop(img, D);
    c = pinchCrop(c, 3, { x: 30, y: 250 }, { x: 10, y: 290 }, img, D);
    c = clampCrop(c, img, D);
    const r = cropRect(c, img, D);
    assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.w <= 1 + 1e-9 && r.y + r.h <= 1 + 1e-9);
    near(r.w * img.w, r.h * img.h);
  }
});
