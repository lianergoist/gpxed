#!/usr/bin/env node
// Generates the App Store header assets (the background of the product page
// and of the app's look in search results) from code:
//
//   node tools/store-header.mjs
//
// Writes mobile/store/header-5244x2950.png and header-3840x1646.png.
// Requires rsvg-convert and ImageMagick (apt install librsvg2-bin imagemagick).
//
// The picture is a topographic map in the icon's blue with a GPX track across
// it and the icon's orange point and pointer in the middle. It is drawn in
// units of the image height with (0, 0) in the centre, so both sizes show the
// same picture: the wide one just shows more to the sides. The track runs off
// both edges and the key element sits in the centre, so it stays in view when
// the App Store crops the image for portrait or landscape. There is no text:
// the App Store puts the app's name, icon and button on top.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, rmSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'mobile', 'store');
const SIZES = [[5244, 2950], [3840, 1646]];

const BLUE = '#1E4F7A';
const BLUE_DARK = '#123552';
const ORANGE = '#F2790F';
const INK = '#1F2A37';

// Terrain: a sum of hills and hollows (x, y, height, width).
const HILLS = [
  [-0.95, -0.30, 1.00, 0.30], [-0.55, 0.42, 0.70, 0.22], [-0.20, -0.42, 0.85, 0.20],
  [0.35, 0.35, 0.95, 0.26], [0.80, -0.38, 1.10, 0.28], [1.15, 0.30, 0.60, 0.20],
  [0.05, 0.05, -0.45, 0.18], [-0.60, -0.02, 0.35, 0.14], [0.62, 0.02, -0.30, 0.16],
  [-1.25, 0.25, 0.55, 0.18], [1.35, -0.10, 0.50, 0.16], [-0.30, 0.15, 0.30, 0.10],
];
const height = (x, y) => {
  let h = 0.04 * Math.sin(7 * x + 3 * y) + 0.03 * Math.cos(5 * y - 11 * x);
  for (const [cx, cy, a, w] of HILLS) h += a * Math.exp(-((x - cx) ** 2 + (y - cy) ** 2) / (2 * w * w));
  return h;
};

// Contour lines by marching squares, joined into polylines.
function contours(x0, x1, y0, y1, step, levels) {
  const nx = Math.ceil((x1 - x0) / step), ny = Math.ceil((y1 - y0) / step);
  const g = [];
  for (let j = 0; j <= ny; j++) {
    const row = [];
    for (let i = 0; i <= nx; i++) row.push(height(x0 + i * step, y0 + j * step));
    g.push(row);
  }
  const result = [];
  for (const level of levels) {
    const segs = [];
    const pt = (i, j, di, dj, a, b) => {
      const t = (level - a) / (b - a);
      return [x0 + (i + di * t) * step, y0 + (j + dj * t) * step];
    };
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const a = g[j][i], b = g[j][i + 1], c = g[j + 1][i + 1], d = g[j + 1][i];
      const e = [];
      if ((a > level) !== (b > level)) e.push(pt(i, j, 1, 0, a, b));
      if ((b > level) !== (c > level)) e.push(pt(i + 1, j, 0, 1, b, c));
      if ((d > level) !== (c > level)) e.push(pt(i, j + 1, 1, 0, d, c));
      if ((a > level) !== (d > level)) e.push(pt(i, j, 0, 1, a, d));
      if (e.length === 2) segs.push(e);
      else if (e.length === 4) segs.push([e[0], e[1]], [e[2], e[3]]);
    }
    result.push({ level, lines: join2(segs) });
  }
  return result;
}

function join2(segs) {
  const key = p => `${p[0].toFixed(5)},${p[1].toFixed(5)}`;
  const ends = new Map();
  segs.forEach((s, n) => {
    for (const p of s) { const k = key(p); (ends.get(k) || ends.set(k, []).get(k)).push(n); }
  });
  const used = new Uint8Array(segs.length);
  const lines = [];
  const extend = (line) => {
    for (;;) {
      const k = key(line[line.length - 1]);
      const n = (ends.get(k) || []).find(m => !used[m]);
      if (n === undefined) return;
      used[n] = 1;
      const s = segs[n];
      line.push(key(s[0]) === k ? s[1] : s[0]);
    }
  };
  segs.forEach((s, n) => {
    if (used[n]) return;
    used[n] = 1;
    const line = [s[0], s[1]];
    extend(line);
    line.reverse();
    extend(line);
    lines.push(line);
  });
  return lines;
}

// Smooth curve through points (Catmull-Rom as cubic Béziers).
function smooth(p) {
  let d = `M${f(p[0][0])} ${f(p[0][1])}`;
  for (let i = 0; i < p.length - 1; i++) {
    const p0 = p[Math.max(i - 1, 0)], p1 = p[i], p2 = p[i + 1], p3 = p[Math.min(i + 2, p.length - 1)];
    d += `C${f(p1[0] + (p2[0] - p0[0]) / 6)} ${f(p1[1] + (p2[1] - p0[1]) / 6)} ` +
      `${f(p2[0] - (p3[0] - p1[0]) / 6)} ${f(p2[1] - (p3[1] - p1[1]) / 6)} ${f(p2[0])} ${f(p2[1])}`;
  }
  return d;
}
const f = v => +v.toFixed(4);
const poly = l => 'M' + l.map(p => `${f(p[0])} ${f(p[1])}`).join('L');

// The track, lower left to upper right like the icon's, through the centre.
const TRACK = [
  [-1.75, 0.50], [-1.40, 0.36], [-1.08, 0.40], [-0.78, 0.24], [-0.46, 0.22],
  [-0.22, 0.08], [0, 0], [0.26, -0.10], [0.50, -0.06], [0.78, -0.22],
  [1.05, -0.20], [1.38, -0.36], [1.75, -0.44],
];
const WAYPOINTS = [1, 3, 5, 8, 10, 12].map(i => TRACK[i]);

function svg(w, h) {
  const hw = w / h / 2;
  const levels = [];
  for (let l = -0.4; l < 1.3; l += 0.055) levels.push(+l.toFixed(3));
  const lines = contours(-hw - 0.02, hw + 0.02, -0.52, 0.52, 0.004, levels);
  const thin = [], thick = [];
  lines.forEach(({ lines: ls }, n) => (n % 5 === 0 ? thick : thin).push(...ls.filter(l => l.length > 3).map(poly)));
  const track = smooth(TRACK);
  const dot = ([x, y]) => `<circle cx="${x}" cy="${y}" r="0.021" fill="#fff" stroke="${BLUE}" stroke-width="0.0065"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="${-hw} -0.5 ${2 * hw} 1">
<defs>
  <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="#245E90"/><stop offset="0.55" stop-color="${BLUE}"/><stop offset="1" stop-color="${BLUE_DARK}"/>
  </linearGradient>
  <radialGradient id="glow" cx="0" cy="0" r="0.75" gradientUnits="userSpaceOnUse">
    <stop offset="0" stop-color="#fff" stop-opacity="0.10"/><stop offset="1" stop-color="#fff" stop-opacity="0"/>
  </radialGradient>
  <linearGradient id="shade" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0.55" stop-color="${BLUE_DARK}" stop-opacity="0"/><stop offset="1" stop-color="${BLUE_DARK}" stop-opacity="0.55"/>
  </linearGradient>
  <filter id="soft" x="-0.1" y="-0.5" width="1.2" height="2"><feGaussianBlur stdDeviation="0.012"/></filter>
</defs>
<rect x="${-hw}" y="-0.5" width="${2 * hw}" height="1" fill="url(#bg)"/>
<rect x="${-hw}" y="-0.5" width="${2 * hw}" height="1" fill="url(#glow)"/>
<g fill="none" stroke="#fff" stroke-linejoin="round" stroke-linecap="round">
  <path d="${thin.join('')}" stroke-opacity="0.09" stroke-width="0.0018"/>
  <path d="${thick.join('')}" stroke-opacity="0.16" stroke-width="0.0032"/>
</g>
<rect x="${-hw}" y="-0.5" width="${2 * hw}" height="1" fill="url(#shade)"/>
<path d="${track}" fill="none" stroke="${INK}" stroke-opacity="0.45" stroke-width="0.03" filter="url(#soft)" transform="translate(0.006 0.012)"/>
<path d="${track}" fill="none" stroke="#fff" stroke-width="0.012" stroke-linejoin="round" stroke-linecap="round"/>
${WAYPOINTS.map(dot).join('\n')}
<circle cx="0" cy="0" r="0.058" fill="#fff" fill-opacity="0.16"/>
<circle cx="0" cy="0" r="0.029" fill="${ORANGE}" stroke="#fff" stroke-width="0.0075"/>
<path d="M0 0 L0 26 L7 20 L12 31 L17 29 L12 18 L21 18 Z" transform="translate(0.006 0.006) scale(0.0034)" fill="#fff" stroke="${INK}" stroke-width="2" stroke-linejoin="round"/>
</svg>
`;
}

mkdirSync(OUT, { recursive: true });
const tmp = mkdtempSync(join(tmpdir(), 'gpxed-header-'));
try {
  for (const [w, h] of SIZES) {
    const src = join(tmp, `header-${w}x${h}.svg`);
    const png = join(OUT, `header-${w}x${h}.png`);
    writeFileSync(src, svg(w, h));
    execFileSync('rsvg-convert', ['-w', String(w), '-h', String(h), src, '-o', png]);
    // No alpha channel, like the other App Store images.
    execFileSync('magick', [png, '-background', BLUE, '-alpha', 'remove', '-alpha', 'off', png]);
    console.log(`  ${png}`);
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
