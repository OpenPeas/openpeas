// QR code image ("My QR code" page, the card on the empty contacts page): people/qrcode.ts builds the dot matrix and this draws the dark blocks as one SVG path, leaving a 4-module white border around (needed for scanning).
// The code is always dark blocks on white (also in dark mode) so it scans; ref gives access to the SVG's toDataURL to save it as an image.
import React, { forwardRef, useMemo } from 'react';
import Svg, { Path, Rect } from 'react-native-svg';
import { encodeQr } from '../people/qrcode.ts';

/** One path of the dark blocks, placed in a square at (x, y) with side length side (including the 4-module white border): used when drawing into another SVG */
export function qrPath(value: string, x: number, y: number, side: number): string {
  const q = encodeQr(value);
  const one = side / (q.size + 8);
  return q.modules.map((row, r) => row.map((on, c) => (on ? `M${x + (c + 4) * one} ${y + (r + 4) * one}h${one}v${one}h-${one}z` : '')).join('')).join('');
}

/**
 * The more refined way of drawing (the card of My QR code): connected dark blocks become one piece with round ends; the three corner "eyes" are drawn separately as rounded rings.
 * The positions of black and white do not move at all, only the corners are smoothed, so it still scans. Drawn at (x, y) with side length side, with no white border (the card outside must leave 4 modules).
 */
export function roundQr(value: string, x: number, y: number, side: number): { body: string; eyes: string } {
  const { size, modules } = encodeQr(value);
  const u = side / size;
  const eye = (r: number, c: number) => (r < 7 && (c < 7 || c >= size - 7)) || (r >= size - 7 && c < 7);
  const on = (r: number, c: number) => r >= 0 && c >= 0 && r < size && c < size && modules[r][c] && !eye(r, c);
  // a rounded square; how much to round each of the four corners (top-left, top-right, bottom-right, bottom-left)
  const block = (bx: number, by: number, w: number, [a, b, c, d]: number[]) =>
    `M${bx + a} ${by}H${bx + w - b}A${b} ${b} 0 0 1 ${bx + w} ${by + b}V${by + w - c}A${c} ${c} 0 0 1 ${bx + w - c} ${by + w}H${bx + d}A${d} ${d} 0 0 1 ${bx} ${by + w - d}V${by + a}A${a} ${a} 0 0 1 ${bx + a} ${by}Z`;
  let body = '';
  for (let r = 0; r < size; r++)
    for (let c = 0; c < size; c++) {
      if (!on(r, c)) continue;
      const [up, right, down, left] = [on(r - 1, c), on(r, c + 1), on(r + 1, c), on(r, c - 1)];
      const q = (p: boolean, n: boolean) => (p || n ? 0.01 : 0.5) * u;
      body += block(x + c * u, y + r * u, u, [q(up, left), q(up, right), q(down, right), q(down, left)]);
    }
  const eyes = [[0, 0], [0, size - 7], [size - 7, 0]]
    .map(([r, c]) => {
      const at = (n: number, w: number, k: number) => block(x + (c + n) * u, y + (r + n) * u, w * u, Array(4).fill(k * u));
      return at(0, 7, 2.2) + at(1, 5, 1.4) + at(2, 3, 1);
    })
    .join('');
  return { body, eyes };
}

/** One image drawn the way described above (without the white border) */
export function RoundQr({ value, size, color, label }: { value: string; size: number; color: string; label?: string }) {
  const { body, eyes } = useMemo(() => roundQr(value, 0, 0, size), [value, size]);
  return (
    <Svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} accessibilityRole="image" accessibilityLabel={label}>
      <Path d={body} fill={color} />
      <Path d={eyes} fill={color} fillRule="evenodd" />
    </Svg>
  );
}

export const QrCode = forwardRef<Svg, { value: string; size: number; label?: string }>(function QrCode({ value, size, label }, ref) {
  const { d, n } = useMemo(() => {
    const q = encodeQr(value);
    const quiet = 4;
    let path = '';
    q.modules.forEach((row, y) => {
      // dark blocks connected in the same row are merged into one segment, making the path much shorter
      for (let x = 0; x < q.size; x++) {
        if (!row[x]) continue;
        let w = 1;
        while (x + w < q.size && row[x + w]) w++;
        path += `M${x + quiet} ${y + quiet}h${w}v1h-${w}z`;
        x += w - 1;
      }
    });
    return { d: path, n: q.size + quiet * 2 };
  }, [value]);
  return (
    <Svg ref={ref} width={size} height={size} viewBox={`0 0 ${n} ${n}`} accessibilityRole="image" accessibilityLabel={label}>
      <Rect x={0} y={0} width={n} height={n} fill="#FFFFFF" />
      <Path d={d} fill="#000000" />
    </Svg>
  );
});
