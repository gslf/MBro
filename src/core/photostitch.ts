// Photo stitch: turns a photograph into needle points.
//
// Five renderings share one image pipeline (levels, tone, clarity, sharpening,
// background removal, shape mask with feathered edge):
//   paint  - thread painting: the photo is reduced to a few thread colours with
//            error-diffusion dithering on the stitch grid, then every colour is
//            sewn as rows of staggered stitches, travelling hidden under the
//            colours that are sewn later.
//   lines  - one thread, parallel rows whose satin width follows the darkness.
//   spiral - the same modulation along one spiral from the centre outwards.
//   cmyk   - four modulated line screens (yellow, magenta, cyan, black).
//   single - one continuous line that visits weighted stipple points (TSP art).
//
// Everything is pure and deterministic: the same image and parameters always
// give the same stitches. Units are millimetres, centred on the origin, Y down.

import { Pt } from './geom';
import { JANOME_THREADS, hexToRgb, rgbToHex } from './threads';

export interface PhotoImage {
  width: number;
  height: number;
  /** RGBA, 8 bits per channel. */
  data: Uint8ClampedArray | Uint8Array;
}

export type PhotoStyle = 'paint' | 'lines' | 'spiral' | 'cmyk' | 'single';

export interface PhotoParams {
  style: PhotoStyle;
  /** Finished width in mm; the height follows the image aspect ratio. */
  widthMm: number;
  seed: number;

  // --- image ---
  autoLevels: boolean;
  brightness: number; // -100..100
  contrast: number; // -100..100
  gamma: number; // 0.3..3, above 1 lightens midtones
  saturation: number; // -100..100
  /** Local contrast (large-radius unsharp mask), 0..100. */
  clarity: number;
  /** Fine detail sharpening, 0..100. */
  sharpen: number;
  /** Noise reduction radius in pixels of the working image. */
  smooth: number;

  // --- mask ---
  background: 'none' | 'auto';
  bgTolerance: number; // 0..100
  shape: 'rect' | 'rounded' | 'ellipse';
  /** Width of the soft, ragged edge in mm (0 = hard edge). */
  feather: number;

  // --- thread painting ---
  colors: number; // 2..16
  threads: 'janome' | 'free';
  dither: number; // 0..100
  rowSpacing: number; // mm between rows
  /** Shortest patch of one colour along a row, mm (one stitch). */
  grain: number;
  stitchLen: number; // mm
  angle: number; // degrees
  /** Randomness of needle positions, 0..100. */
  random: number;
  /** How far colours overshoot into each other at patch ends, 0..100. */
  blend: number;
  order: 'light' | 'dark' | 'trims';
  /** Gaps up to this length are crossed with one stitch, mm. */
  bridge: number;
  /** Longest travel run hidden under later colours, mm. */
  maxTravel: number;
  /** Travel runs may also cross colours this close to the thread (Lab distance); 0 = only fully hidden. */
  travelTolerance: number;
  /** Colour specks of at most this many grid cells are absorbed by their surroundings. */
  despeckle: number;
  /** Leave areas close to the fabric colour unstitched. */
  skipFabric: boolean;
  underlay: boolean;

  // --- lines / spiral / cmyk ---
  lineSpacing: number; // mm between lines
  /** Widest satin as a percentage of the line spacing. */
  maxWidth: number;
  /** Distance between needle points along a line (satin density), mm. */
  zigSpacing: number;
  /** Below this width the line becomes a plain running stitch, mm. */
  minWidth: number;
  runLen: number; // running stitch length, mm
  lineAngle: number;
  /** Light thread on dark fabric. */
  invert: boolean;
  threadColor: string;
  /** Spiral centre, percent of the image. */
  centerX: number;
  centerY: number;

  // --- single line ---
  points: number;
  relax: number;
  bean: boolean;
  smoothPath: boolean;
}

export const PHOTO_DEFAULTS: PhotoParams = {
  style: 'paint',
  widthMm: 100,
  seed: 1,
  autoLevels: true,
  brightness: 0,
  contrast: 10,
  gamma: 1,
  saturation: 10,
  clarity: 25,
  sharpen: 30,
  smooth: 0,
  background: 'none',
  bgTolerance: 25,
  shape: 'rect',
  feather: 0,
  colors: 8,
  threads: 'janome',
  dither: 75,
  rowSpacing: 0.45,
  grain: 1.2,
  stitchLen: 2.6,
  angle: 0,
  random: 60,
  blend: 40,
  order: 'light',
  bridge: 3.5,
  maxTravel: 40,
  despeckle: 1,
  travelTolerance: 10,
  skipFabric: false,
  underlay: true,
  lineSpacing: 1.6,
  maxWidth: 92,
  zigSpacing: 0.45,
  minWidth: 0.45,
  runLen: 2.2,
  lineAngle: 0,
  invert: false,
  threadColor: '#000000',
  centerX: 50,
  centerY: 50,
  points: 2500,
  relax: 6,
  bean: true,
  smoothPath: true,
};

export interface PhotoLayer {
  name: string;
  color: string;
  /** Needle points; a new path means the thread is cut or jumps. */
  paths: Pt[][];
  stitches: number;
}

export interface PhotoResult {
  layers: PhotoLayer[];
  widthMm: number;
  heightMm: number;
  stitches: number;
  /** Thread cuts inside layers (gaps longer than `trimDist`). */
  trims: number;
  /** The image after adjustments and masking, for display. */
  processed: PhotoImage;
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------
function prng(seed: number): () => number {
  let a = (seed | 0) + 0x9e3779b9;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const lum = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b;

function toLab(r: number, g: number, b: number): [number, number, number] {
  const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  const R = lin(r), G = lin(g), B = lin(b);
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f((0.4124564 * R + 0.3575761 * G + 0.1804375 * B) / 0.95047);
  const fy = f(0.2126729 * R + 0.7151522 * G + 0.072175 * B);
  const fz = f((0.0193339 * R + 0.119192 * G + 0.9503041 * B) / 1.08883);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

function fromLab(L: number, a: number, b: number): [number, number, number] {
  const fy = (L + 16) / 116, fx = fy + a / 500, fz = fy - b / 200;
  const fi = (t: number) => (t * t * t > 0.008856 ? t * t * t : (t - 16 / 116) / 7.787);
  const X = fi(fx) * 0.95047, Y = fi(fy), Z = fi(fz) * 1.08883;
  const gam = (c: number) => clamp01(c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);
  return [gam(3.2404542 * X - 1.5371385 * Y - 0.4985314 * Z), gam(-0.969266 * X + 1.8760108 * Y + 0.041556 * Z), gam(0.0556434 * X - 0.2040259 * Y + 1.0572252 * Z)];
}

const hexLab = (hex: string) => {
  const [r, g, b] = hexToRgb(hex);
  return toLab(r / 255, g / 255, b / 255);
};

/** Two box-blur passes: a cheap approximation of a Gaussian. */
function blur(src: Float32Array, w: number, h: number, radius: number): Float32Array {
  const r = Math.max(1, Math.round(radius));
  let a = src;
  for (let pass = 0; pass < 2; pass++) {
    const t = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      let s = 0;
      const o = y * w;
      for (let x = -r; x <= r; x++) s += a[o + Math.min(w - 1, Math.max(0, x))];
      for (let x = 0; x < w; x++) {
        t[o + x] = s / (2 * r + 1);
        s += a[o + Math.min(w - 1, x + r + 1)] - a[o + Math.max(0, x - r)];
      }
    }
    const u = new Float32Array(w * h);
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let y = -r; y <= r; y++) s += t[Math.min(h - 1, Math.max(0, y)) * w + x];
      for (let y = 0; y < h; y++) {
        u[y * w + x] = s / (2 * r + 1);
        s += t[Math.min(h - 1, y + r + 1) * w + x] - t[Math.max(0, y - r) * w + x];
      }
    }
    a = u;
  }
  return a;
}

// ---------------------------------------------------------------------------
// Image preparation
// ---------------------------------------------------------------------------
interface Prep {
  w: number;
  h: number;
  W: number; // mm
  H: number; // mm
  r: Float32Array;
  g: Float32Array;
  b: Float32Array;
  /** 0 = outside the picture, 1 = fully stitched, in between = feathered edge. */
  cover: Float32Array;
}

function prepare(img: PhotoImage, p: PhotoParams): Prep {
  const w = img.width, h = img.height, n = w * h;
  const W = p.widthMm, H = (p.widthMm * h) / w;
  let r: Float32Array = new Float32Array(n), g: Float32Array = new Float32Array(n), b: Float32Array = new Float32Array(n);
  const cover = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    r[i] = img.data[i * 4] / 255;
    g[i] = img.data[i * 4 + 1] / 255;
    b[i] = img.data[i * 4 + 2] / 255;
    cover[i] = img.data[i * 4 + 3] >= 128 ? 1 : 0;
  }

  // background removal: flood from the border over pixels close to the border colour
  if (p.background === 'auto') {
    let br = 0, bg = 0, bb = 0, bn = 0;
    const border: number[] = [];
    for (let x = 0; x < w; x++) border.push(x, (h - 1) * w + x);
    for (let y = 1; y < h - 1; y++) border.push(y * w, y * w + w - 1);
    for (const i of border) if (cover[i]) (br += r[i]), (bg += g[i]), (bb += b[i]), bn++;
    if (bn) {
      const ref = toLab(br / bn, bg / bn, bb / bn);
      const tol = 3 + p.bgTolerance * 0.45;
      const near = (i: number) => {
        const l = toLab(r[i], g[i], b[i]);
        return Math.hypot(l[0] - ref[0], l[1] - ref[1], l[2] - ref[2]) <= tol;
      };
      const seen = new Uint8Array(n);
      const stack: number[] = [];
      for (const i of border) if (!seen[i] && (seen[i] = 1) && (!cover[i] || near(i))) stack.push(i);
      while (stack.length) {
        const i = stack.pop()!;
        cover[i] = 0;
        const x = i % w;
        const nb = [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w];
        for (const j of nb) if (j >= 0 && j < n && !seen[j] && (seen[j] = 1) && (!cover[j] || near(j))) stack.push(j);
      }
    }
  }

  if (p.smooth > 0) {
    r = blur(r, w, h, p.smooth);
    g = blur(g, w, h, p.smooth);
    b = blur(b, w, h, p.smooth);
  }

  // levels: stretch the 0.5 % .. 99.5 % luminance range of the visible pixels
  let lo = 0, hi = 1;
  if (p.autoLevels) {
    const hist = new Uint32Array(256);
    let cnt = 0;
    for (let i = 0; i < n; i++) if (cover[i]) hist[Math.min(255, (lum(r[i], g[i], b[i]) * 255) | 0)]++, cnt++;
    let acc = 0, a = 0, z = 255;
    for (let k = 0; k < 256; k++) {
      acc += hist[k];
      if (acc >= cnt * 0.005) {
        a = k;
        break;
      }
    }
    acc = 0;
    for (let k = 255; k >= 0; k--) {
      acc += hist[k];
      if (acc >= cnt * 0.005) {
        z = k;
        break;
      }
    }
    if (z - a > 12) (lo = a / 255), (hi = z / 255);
  }
  const ck = p.contrast >= 0 ? 1 + p.contrast / 50 : 1 + p.contrast / 100;
  const ig = 1 / Math.max(0.05, p.gamma);
  const sat = 1 + p.saturation / 100;
  const tone = (c: number) => Math.pow(clamp01(((c - lo) / (hi - lo) + p.brightness / 200 - 0.5) * ck + 0.5), ig);
  for (let i = 0; i < n; i++) {
    const R = tone(r[i]), G = tone(g[i]), B = tone(b[i]);
    const l = lum(R, G, B);
    r[i] = clamp01(l + (R - l) * sat);
    g[i] = clamp01(l + (G - l) * sat);
    b[i] = clamp01(l + (B - l) * sat);
  }

  // clarity (large radius) and sharpening (small radius) on the luminance
  const unsharp = (radius: number, amount: number) => {
    if (amount <= 0) return;
    const L = new Float32Array(n);
    for (let i = 0; i < n; i++) L[i] = lum(r[i], g[i], b[i]);
    const B = blur(L, w, h, radius);
    for (let i = 0; i < n; i++) {
      const d = (L[i] - B[i]) * amount;
      r[i] = clamp01(r[i] + d);
      g[i] = clamp01(g[i] + d);
      b[i] = clamp01(b[i] + d);
    }
  };
  unsharp(Math.max(3, Math.max(w, h) / 24), p.clarity / 100);
  unsharp(1, (p.sharpen / 100) * 1.5);

  // shape mask with feathered edge (distances in mm)
  if (p.shape !== 'rect' || p.feather > 0) {
    const rad = p.shape === 'rounded' ? 0.16 * Math.min(W, H) : 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (!cover[i]) continue;
        const mx = ((x + 0.5) / w - 0.5) * W, my = ((y + 0.5) / h - 0.5) * H;
        let d: number; // distance to the edge, positive inside
        if (p.shape === 'ellipse') {
          const k = Math.hypot(mx / (W / 2), my / (H / 2));
          d = (1 - k) * Math.min(W, H) * 0.5;
        } else {
          const qx = Math.abs(mx) - (W / 2 - rad), qy = Math.abs(my) - (H / 2 - rad);
          d = -(Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - rad);
        }
        cover[i] = p.feather > 0 ? clamp01(d / p.feather) : d >= 0 ? 1 : 0;
      }
    }
  }
  return { w, h, W, H, r, g, b, cover };
}

/** Bilinear sample at a position in mm (origin = picture centre). */
function sample(a: Float32Array, pr: Prep, x: number, y: number): number {
  const fx = (x / pr.W + 0.5) * pr.w - 0.5, fy = (y / pr.H + 0.5) * pr.h - 0.5;
  const x0 = Math.max(0, Math.min(pr.w - 1, Math.floor(fx))), y0 = Math.max(0, Math.min(pr.h - 1, Math.floor(fy)));
  const x1 = Math.min(pr.w - 1, x0 + 1), y1 = Math.min(pr.h - 1, y0 + 1);
  const tx = clamp01(fx - x0), ty = clamp01(fy - y0);
  const top = a[y0 * pr.w + x0] * (1 - tx) + a[y0 * pr.w + x1] * tx;
  const bot = a[y1 * pr.w + x0] * (1 - tx) + a[y1 * pr.w + x1] * tx;
  return top * (1 - ty) + bot * ty;
}

const inside = (pr: Prep, x: number, y: number) => Math.abs(x) <= pr.W / 2 && Math.abs(y) <= pr.H / 2;

// ---------------------------------------------------------------------------
// Row-run sequencing (shared by thread painting and its underlay)
// ---------------------------------------------------------------------------
interface Seg {
  j: number;
  a: number;
  b: number;
}

interface RowGrid {
  R: number;
  C: number;
  rs: number; // row spacing
  cell: number; // cell length along the row
  ux: number;
  uy: number;
  vx: number;
  vy: number;
}

function makeGrid(pr: Prep, angle: number, rs: number, cell: number): RowGrid {
  const th = (angle * Math.PI) / 180;
  const ux = Math.cos(th), uy = Math.sin(th);
  const U = Math.abs((pr.W / 2) * ux) + Math.abs((pr.H / 2) * uy), V = Math.abs((pr.W / 2) * uy) + Math.abs((pr.H / 2) * ux);
  return { R: Math.max(1, Math.floor((2 * V) / rs)), C: Math.max(1, Math.floor((2 * U) / cell)), rs, cell, ux, uy, vx: -uy, vy: ux };
}
const rowV = (G: RowGrid, j: number) => (j + 0.5 - G.R / 2) * G.rs;
const cellU = (G: RowGrid, i: number) => (i + 0.5 - G.C / 2) * G.cell;
const toXY = (G: RowGrid, u: number, v: number): Pt => ({ x: u * G.ux + v * G.vx, y: u * G.uy + v * G.vy });

/** Runs of `label` in every row. */
function rowSegments(G: RowGrid, labels: Int16Array, label: number): Seg[][] {
  const rows: Seg[][] = [];
  for (let j = 0; j < G.R; j++) {
    const row: Seg[] = [];
    let i = 0;
    while (i < G.C) {
      if (labels[j * G.C + i] !== label) {
        i++;
        continue;
      }
      let k = i;
      while (k < G.C && labels[j * G.C + k] === label) k++;
      row.push({ j, a: (i - G.C / 2) * G.cell, b: (k - G.C / 2) * G.cell });
      i = k;
    }
    rows.push(row);
  }
  return rows;
}

interface SeqOpts {
  stitchLen: number;
  random: number; // 0..1
  blend: number; // mm of overshoot at patch ends
  bridge: number;
  maxTravel: number;
  /** May a travel run between two points stay hidden? */
  hidden: (u0: number, v0: number, u1: number, v1: number) => boolean;
  /** A detour (u, v pairs) that stays hidden when the straight line does not. */
  route?: (u0: number, v0: number, u1: number, v1: number) => number[] | null;
  /** Called when a segment has been sewn. */
  done?: (s: Seg) => void;
}

/** Sews all segments, always continuing with the nearest one left. */
function sequence(G: RowGrid, rows: Seg[][], o: SeqOpts, rnd: () => number): Pt[][] {
  const paths: Pt[][] = [];
  let path: Pt[] = [];
  let left = 0;
  for (const r of rows) left += r.length;
  let cu = 0, cv = 0, have = false;
  let cj = rows.findIndex((r) => r.length);
  while (left > 0) {
    // nearest segment end, searching rows outwards from the current one
    let best: Seg | null = null, bestD = Infinity, bestEnd = 0, bestIdx = 0;
    if (!have) {
      best = rows[cj][0];
      bestEnd = 0;
    } else {
      for (let d = 0; d < G.R; d++) {
        if (d * G.rs >= bestD) break;
        for (const j of d === 0 ? [cj] : [cj - d, cj + d]) {
          if (j < 0 || j >= G.R) continue;
          const row = rows[j];
          if (!row.length) continue;
          let lo = 0, hi = row.length;
          while (lo < hi) {
            const m = (lo + hi) >> 1;
            if (row[m].a <= cu) lo = m + 1;
            else hi = m;
          }
          const dv = rowV(G, j) - cv;
          for (const k of [lo - 1, lo]) {
            if (k < 0 || k >= row.length) continue;
            const s = row[k];
            const da = Math.hypot(s.a - cu, dv), db = Math.hypot(s.b - cu, dv);
            if (da < bestD) (bestD = da), (best = s), (bestEnd = 0), (bestIdx = k);
            if (db < bestD) (bestD = db), (best = s), (bestEnd = 1), (bestIdx = k);
          }
        }
      }
    }
    const s = best!;
    const row = rows[s.j];
    row.splice(have ? bestIdx : 0, 1);
    left--;
    const v = rowV(G, s.j);
    const over = () => (rnd() - 0.35) * o.blend;
    let from = (bestEnd === 0 ? s.a : s.b) + (bestEnd === 0 ? -over() : over());
    let to = (bestEnd === 0 ? s.b : s.a) + (bestEnd === 0 ? over() : -over());
    if (Math.abs(to - from) < 0.6) {
      from = bestEnd === 0 ? s.a : s.b;
      to = bestEnd === 0 ? s.b : s.a;
    }
    if (have) {
      const gap = Math.hypot(from - cu, v - cv);
      if (gap > o.bridge) {
        if (gap <= o.maxTravel && o.hidden(cu, cv, from, v)) {
          const n = Math.max(1, Math.round(gap / 2.6));
          for (let k = 1; k < n; k++) path.push(toXY(G, cu + ((from - cu) * k) / n, cv + ((v - cv) * k) / n));
        } else {
          const via = gap <= o.maxTravel && o.route ? o.route(cu, cv, from, v) : null;
          if (via) for (let k = 0; k < via.length; k += 2) path.push(toXY(G, via[k], via[k + 1]));
          else {
            if (path.length > 1) paths.push(path);
            path = [];
          }
        }
      }
    }
    path.push(toXY(G, from, v));
    const len = Math.abs(to - from), dir = Math.sign(to - from) || 1;
    const n = Math.max(1, Math.round(len / o.stitchLen));
    const step = len / n;
    const phase = ((s.j * 0.618034) % 1) - 0.5;
    let last = 0;
    for (let k = 1; k < n; k++) {
      let t = (k + phase * 0.7 + (rnd() - 0.5) * o.random * 0.8) * step;
      t = Math.max(last + step * 0.35, Math.min(len - step * 0.35, t));
      if (t <= last) continue;
      last = t;
      path.push(toXY(G, from + dir * t, v));
    }
    path.push(toXY(G, to, v));
    o.done?.(s);
    cu = to;
    cv = v;
    cj = s.j;
    have = true;
  }
  if (path.length > 1) paths.push(path);
  return paths;
}

// ---------------------------------------------------------------------------
// Thread painting
// ---------------------------------------------------------------------------
interface PalEntry {
  hex: string;
  name: string;
  lab: [number, number, number];
  skip?: boolean;
}

const THREAD_LABS = JANOME_THREADS.map((t) => ({ t, lab: hexLab(t.rgb) }));

/** K-means in Lab, then (optionally) snapped to distinct Janome threads. */
function pickPalette(labs: Float32Array, count: number, p: PhotoParams, rnd: () => number): PalEntry[] {
  const n = labs.length / 3;
  const K = Math.max(1, Math.min(p.colors, n));
  const cen: number[][] = [];
  const d2 = new Float64Array(n).fill(Infinity);
  let pick = Math.floor(rnd() * n);
  for (let k = 0; k < K; k++) {
    cen.push([labs[pick * 3], labs[pick * 3 + 1], labs[pick * 3 + 2]]);
    let tot = 0;
    for (let i = 0; i < n; i++) {
      const c = cen[k];
      const d = (labs[i * 3] - c[0]) ** 2 + (labs[i * 3 + 1] - c[1]) ** 2 + (labs[i * 3 + 2] - c[2]) ** 2;
      if (d < d2[i]) d2[i] = d;
      tot += d2[i];
    }
    let t = rnd() * tot;
    pick = n - 1;
    for (let i = 0; i < n; i++) {
      t -= d2[i];
      if (t <= 0) {
        pick = i;
        break;
      }
    }
  }
  const sum = new Float64Array(K * 4);
  for (let it = 0; it < 14; it++) {
    sum.fill(0);
    for (let i = 0; i < n; i++) {
      let bk = 0, bd = Infinity;
      for (let k = 0; k < K; k++) {
        const c = cen[k];
        const d = (labs[i * 3] - c[0]) ** 2 + (labs[i * 3 + 1] - c[1]) ** 2 + (labs[i * 3 + 2] - c[2]) ** 2;
        if (d < bd) (bd = d), (bk = k);
      }
      sum[bk * 4] += labs[i * 3];
      sum[bk * 4 + 1] += labs[i * 3 + 1];
      sum[bk * 4 + 2] += labs[i * 3 + 2];
      sum[bk * 4 + 3]++;
    }
    for (let k = 0; k < K; k++) if (sum[k * 4 + 3]) cen[k] = [sum[k * 4] / sum[k * 4 + 3], sum[k * 4 + 1] / sum[k * 4 + 3], sum[k * 4 + 2] / sum[k * 4 + 3]];
  }
  // Dithering can only mix colours inside the palette's hull, so push the
  // centres outwards a little: highlights and shadows stay reachable.
  const mean = [0, 0, 0];
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) mean[c] += labs[i * 3 + c] / n;
  const stretch = 1 + (0.22 * p.dither) / 100;
  void count;
  const out: PalEntry[] = [];
  const used = new Set<number>();
  for (const c of cen) {
    const L = Math.max(0, Math.min(100, mean[0] + (c[0] - mean[0]) * stretch));
    const a = mean[1] + (c[1] - mean[1]) * stretch, b = mean[2] + (c[2] - mean[2]) * stretch;
    if (p.threads === 'janome') {
      let bi = -1, bd = Infinity;
      THREAD_LABS.forEach((t, i) => {
        if (used.has(i)) return;
        const d = (t.lab[0] - L) ** 2 + (t.lab[1] - a) ** 2 + (t.lab[2] - b) ** 2;
        if (d < bd) (bd = d), (bi = i);
      });
      if (bi < 0) continue;
      used.add(bi);
      const t = THREAD_LABS[bi];
      out.push({ hex: t.t.rgb, name: `${t.t.name} ${t.t.code}`, lab: t.lab });
    } else {
      const [r, g, bb] = fromLab(L, a, b);
      const hex = rgbToHex(r * 255, g * 255, bb * 255);
      if (out.some((e) => e.hex === hex)) continue;
      out.push({ hex, name: hex, lab: hexLab(hex) });
    }
  }
  return out;
}

function paint(pr: Prep, p: PhotoParams, fabric: string, rnd: () => number): PhotoLayer[] {
  const G = makeGrid(pr, p.angle, Math.max(0.25, p.rowSpacing), Math.max(0.6, p.grain));
  const { R, C } = G;
  const labs = new Float32Array(R * C * 3);
  const labels = new Int16Array(R * C).fill(-1);
  let valid = 0;
  for (let j = 0; j < R; j++) {
    const v = rowV(G, j);
    for (let i = 0; i < C; i++) {
      const u = cellU(G, i);
      const c = toXY(G, u, v);
      if (!inside(pr, c.x, c.y)) continue;
      const cov = sample(pr.cover, pr, c.x, c.y);
      if (cov <= 0.02 || (cov < 0.98 && rnd() > cov * cov)) continue;
      let r = 0, g = 0, b = 0;
      for (const f of [-0.33, 0, 0.33]) {
        const q = toXY(G, u + f * G.cell, v);
        r += sample(pr.r, pr, q.x, q.y) / 3;
        g += sample(pr.g, pr, q.x, q.y) / 3;
        b += sample(pr.b, pr, q.x, q.y) / 3;
      }
      const l = toLab(r, g, b);
      const k = j * C + i;
      labs[k * 3] = l[0];
      labs[k * 3 + 1] = l[1];
      labs[k * 3 + 2] = l[2];
      labels[k] = 0;
      valid++;
    }
  }
  if (!valid) return [];

  // palette from a subsample of the valid cells
  const stepS = Math.max(1, Math.floor(valid / 12000));
  const sub: number[] = [];
  let cnt = 0;
  for (let k = 0; k < R * C; k++) if (labels[k] === 0 && cnt++ % stepS === 0) sub.push(labs[k * 3], labs[k * 3 + 1], labs[k * 3 + 2]);
  const pal = pickPalette(Float32Array.from(sub), valid, p, rnd);
  if (p.skipFabric) pal.push({ hex: fabric, name: 'Fabric', lab: hexLab(fabric), skip: true });

  // serpentine Floyd-Steinberg error diffusion in Lab on the stitch grid
  const k = p.dither / 100;
  let cur = new Float32Array((C + 2) * 3), nxt = new Float32Array((C + 2) * 3);
  for (let j = 0; j < R; j++) {
    const dir = j % 2 ? -1 : 1;
    nxt.fill(0);
    for (let s = 0; s < C; s++) {
      const i = dir > 0 ? s : C - 1 - s;
      const c = j * C + i;
      if (labels[c] < 0) continue;
      const e = (i + 1) * 3;
      const lim = (x: number) => Math.max(-32, Math.min(32, x));
      const L = labs[c * 3] + lim(cur[e]) * k, a = labs[c * 3 + 1] + lim(cur[e + 1]) * k, b = labs[c * 3 + 2] + lim(cur[e + 2]) * k;
      let bi = 0, bd = Infinity;
      for (let q = 0; q < pal.length; q++) {
        const t = pal[q].lab;
        const d = (t[0] - L) ** 2 + (t[1] - a) ** 2 + (t[2] - b) ** 2;
        if (d < bd) (bd = d), (bi = q);
      }
      labels[c] = bi;
      const t = pal[bi].lab;
      const err = [L - t[0], a - t[1], b - t[2]];
      for (let ch = 0; ch < 3; ch++) {
        cur[e + dir * 3 + ch] += (err[ch] * 7) / 16;
        nxt[e - dir * 3 + ch] += (err[ch] * 3) / 16;
        nxt[e + ch] += (err[ch] * 5) / 16;
        nxt[e + dir * 3 + ch] += err[ch] / 16;
      }
    }
    [cur, nxt] = [nxt, cur];
  }

  // absorb specks: tiny islands of one colour cost a trim each and are invisible anyway
  if (p.despeckle > 0) {
    const seen = new Uint8Array(R * C);
    const comp: number[] = [];
    for (let s0 = 0; s0 < R * C; s0++) {
      if (seen[s0] || labels[s0] < 0) continue;
      const l = labels[s0];
      comp.length = 0;
      comp.push(s0);
      seen[s0] = 1;
      const votes = new Map<number, number>();
      for (let h = 0; h < comp.length && comp.length <= p.despeckle; h++) {
        const c = comp[h], ci = c % C, cj = (c / C) | 0;
        for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
          const i = ci + di, j = cj + dj;
          if ((!di && !dj) || i < 0 || j < 0 || i >= C || j >= R) continue;
          const n = j * C + i;
          if (labels[n] === l) {
            if (!seen[n]) (seen[n] = 1), comp.push(n);
          } else if (labels[n] >= 0) votes.set(labels[n], (votes.get(labels[n]) ?? 0) + (dj ? 1 : 3));
        }
      }
      if (comp.length <= p.despeckle && votes.size) {
        let bl = l, bv = 0;
        for (const [k2, v2] of votes) if (v2 > bv) (bv = v2), (bl = k2);
        for (const c of comp) labels[c] = bl;
      } else for (const c of comp) seen[c] = 1;
    }
  }

  // stitch order
  const segs = pal.map((_, q) => rowSegments(G, labels, q));
  const count = segs.map((rows) => rows.reduce((s, r) => s + r.length, 0));
  const ids = pal.map((_, q) => q).filter((q) => !pal[q].skip && count[q] > 0);
  if (p.order === 'light') ids.sort((x, y) => pal[y].lab[0] - pal[x].lab[0]);
  else if (p.order === 'dark') ids.sort((x, y) => pal[x].lab[0] - pal[y].lab[0]);
  else ids.sort((x, y) => count[y] - count[x]);
  const rank = new Int16Array(pal.length).fill(-1);
  ids.forEach((q, n) => (rank[q] = n));

  const labelAt = (u: number, v: number) => {
    const i = Math.floor(u / G.cell + C / 2), j = Math.floor(v / G.rs + R / 2);
    return i < 0 || j < 0 || i >= C || j >= R ? -1 : labels[j * C + i];
  };
  const layers: PhotoLayer[] = [];
  const stamp = new Int32Array(R * C), parent = new Int32Array(R * C), best = new Float32Array(R * C), sewn = new Uint8Array(R * C);
  let gen = 0;
  for (const q of ids) {
    // What a travel run costs per cell: free under a later colour or under this
    // colour's own rows that are still to come, dearer on top of rows already
    // sewn, dearest across a merely similar colour. 0 = may not be crossed.
    const near = pal.map((e, l) => !e.skip && rank[l] >= 0 && Math.hypot(e.lab[0] - pal[q].lab[0], e.lab[1] - pal[q].lab[1], e.lab[2] - pal[q].lab[2]) <= p.travelTolerance);
    const cost = (c: number): number => {
      const l = labels[c];
      if (l < 0) return 0;
      if (l === q) return sewn[c] ? 2.5 : 1;
      if (rank[l] > rank[q]) return 1;
      return near[l] ? 6 : 0;
    };
    const cellOf = (u: number, v: number) => {
      const i = Math.floor(u / G.cell + C / 2), j = Math.floor(v / G.rs + R / 2);
      return i < 0 || j < 0 || i >= C || j >= R ? -1 : j * C + i;
    };
    // cheapest detour (Dijkstra on the stitch grid, inside a window around both ends)
    const route = (u0: number, v0: number, u1: number, v1: number): number[] | null => {
      const cl = (x: number, n: number) => Math.max(0, Math.min(n - 1, x));
      const si = cl(Math.floor(u0 / G.cell + C / 2), C), sj = cl(Math.floor(v0 / G.rs + R / 2), R);
      const ti = cl(Math.floor(u1 / G.cell + C / 2), C), tj = cl(Math.floor(v1 / G.rs + R / 2), R);
      const mi = Math.ceil(p.maxTravel / 3 / G.cell), mj = Math.ceil(p.maxTravel / 3 / G.rs);
      const i0 = Math.max(0, Math.min(si, ti) - mi), i1 = Math.min(C - 1, Math.max(si, ti) + mi);
      const j0 = Math.max(0, Math.min(sj, tj) - mj), j1 = Math.min(R - 1, Math.max(sj, tj) + mj);
      const start = sj * C + si, goal = tj * C + ti;
      if (start === goal) return [];
      gen++;
      const heap: number[] = []; // pairs (distance, cell)
      const push = (d: number, c: number) => {
        let k = heap.length;
        heap.push(d, c);
        while (k > 0) {
          const par = (((k >> 1) - 1) >> 1) << 1;
          if (heap[par] <= d) break;
          heap[k] = heap[par];
          heap[k + 1] = heap[par + 1];
          k = par;
        }
        heap[k] = d;
        heap[k + 1] = c;
      };
      const pop = () => {
        const c = heap[1], n = heap.length - 2;
        const d = heap[n], cc = heap[n + 1];
        heap.length = n;
        let k = 0;
        while (n > 0) {
          let ch = 2 * k + 2;
          if (ch >= n) break;
          if (ch + 2 < n && heap[ch + 2] < heap[ch]) ch += 2;
          if (heap[ch] >= d) break;
          heap[k] = heap[ch];
          heap[k + 1] = heap[ch + 1];
          k = ch;
        }
        if (n > 0) (heap[k] = d), (heap[k + 1] = cc);
        return c;
      };
      // A*: the straight distance to the goal never overestimates (cheapest cell costs 1)
      const H = (c: number) => Math.hypot(((c % C) - ti) * G.cell, (((c / C) | 0) - tj) * G.rs);
      // fallback when no acceptable detour exists: straight across, if nothing forbids it
      const straight = (): number[] | null => {
        const gap = Math.hypot(u1 - u0, v1 - v0);
        const n = Math.max(2, Math.ceil(gap / (G.rs * 0.9)));
        for (let k = 1; k < n; k++) {
          const c = cellOf(u0 + ((u1 - u0) * k) / n, v0 + ((v1 - v0) * k) / n);
          if (c < 0 || !cost(c)) return null;
        }
        const m = Math.max(1, Math.round(gap / 2.6)), out: number[] = [];
        for (let k = 1; k < m; k++) out.push(u0 + ((u1 - u0) * k) / m, v0 + ((v1 - v0) * k) / m);
        return out;
      };
      stamp[start] = gen;
      best[start] = 0;
      push(H(start), start);
      let found = false;
      for (let guard = 0; heap.length && guard < 40000; guard++) {
        const f0 = heap[0];
        const c = pop();
        const d0 = best[c];
        if (f0 > d0 + H(c) + 1e-4) continue;
        if (c === goal) {
          found = true;
          break;
        }
        const ci = c % C, cj = (c / C) | 0;
        for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
          const i = ci + di, j = cj + dj;
          if ((!di && !dj) || i < i0 || i > i1 || j < j0 || j > j1) continue;
          const n = j * C + i;
          const w = n === goal ? 1 : cost(n);
          if (!w) continue;
          const nd = d0 + w * Math.hypot(di * G.cell, dj * G.rs);
          if (stamp[n] === gen && best[n] <= nd) continue;
          stamp[n] = gen;
          best[n] = nd;
          parent[n] = c;
          push(nd + H(n), n);
        }
      }
      if (!found) return straight();
      const cells: number[] = [];
      for (let c = parent[goal]; c !== start; c = parent[c]) cells.push(c);
      cells.reverse();
      const out: number[] = [];
      let lu = u0, lv = v0, len = 0;
      for (const c of cells) {
        const u = cellU(G, c % C), v = rowV(G, (c / C) | 0);
        const d = Math.hypot(u - lu, v - lv);
        if (d >= 2.4) {
          out.push(u, v);
          len += d;
          lu = u;
          lv = v;
        }
      }
      return len > p.maxTravel * 1.6 ? straight() : out;
    };
    // the straight line is taken only when it is completely free
    const hidden = (u0: number, v0: number, u1: number, v1: number) => {
      const n = Math.max(2, Math.ceil(Math.hypot(u1 - u0, v1 - v0) / (G.rs * 0.9)));
      for (let s = 1; s < n; s++) {
        const c = cellOf(u0 + ((u1 - u0) * s) / n, v0 + ((v1 - v0) * s) / n);
        if (c < 0 || cost(c) !== 1) return false;
      }
      return true;
    };
    const done = (sg: Seg) => {
      const a = Math.round(sg.a / G.cell + C / 2), b = Math.round(sg.b / G.cell + C / 2);
      for (let i = a; i < b; i++) sewn[sg.j * C + i] = 1;
    };
    const paths = sequence(G, segs[q], { stitchLen: p.stitchLen, random: p.random / 100, blend: (p.blend / 100) * G.cell * 0.9, bridge: p.bridge, maxTravel: p.maxTravel, hidden, route, done }, rnd);
    layers.push({ name: pal[q].name, color: pal[q].hex, paths, stitches: 0 });
  }

  // open lattice underlay across the rows, sewn first in the first colour
  if (p.underlay && layers.length) {
    const U = makeGrid(pr, p.angle + 90, 2.4, 1.2);
    const ul = new Int16Array(U.R * U.C).fill(-1);
    for (let j = 0; j < U.R; j++) {
      for (let i = 0; i < U.C; i++) {
        const c = toXY(U, cellU(U, i), rowV(U, j));
        const l = labelAt(c.x * G.ux + c.y * G.uy, c.x * G.vx + c.y * G.vy);
        if (l >= 0 && !pal[l].skip) ul[j * U.C + i] = 0;
      }
    }
    const up = sequence(U, rowSegments(U, ul, 0), { stitchLen: 3, random: 0.3, blend: 0, bridge: 3.6, maxTravel: 60, hidden: (u0, v0, u1, v1) => {
      const n = Math.max(2, Math.ceil(Math.hypot(u1 - u0, v1 - v0) / 1));
      for (let s = 1; s < n; s++) {
        const i = Math.floor((u0 + ((u1 - u0) * s) / n) / U.cell + U.C / 2), j = Math.floor((v0 + ((v1 - v0) * s) / n) / U.rs + U.R / 2);
        if (i < 0 || j < 0 || i >= U.C || j >= U.R || ul[j * U.C + i] < 0) return false;
      }
      return true;
    } }, rnd);
    layers[0].paths = [...up, ...layers[0].paths];
  }
  return layers;
}

// ---------------------------------------------------------------------------
// Modulated lines (lines, spiral, CMYK)
// ---------------------------------------------------------------------------
interface CSample {
  x: number;
  y: number;
  nx: number;
  ny: number;
}

/** Tone function: 0..1 = satin width fraction, negative = outside the picture. */
type Tone = (x: number, y: number) => number;

function modulate(lines: CSample[][], tone: Tone, maxW: number, p: PhotoParams): Pt[][] {
  const paths: Pt[][] = [];
  let path: Pt[] = [];
  const cut = () => {
    if (path.length > 1) paths.push(path);
    path = [];
  };
  const joinMax = Math.max(3.2, p.lineSpacing * 2.2);
  let side = 1;
  for (const line of lines) {
    let sinceRun = Infinity, zig = false, lastC: CSample | null = null;
    let first = true;
    for (const s of line) {
      const t = tone(s.x, s.y);
      if (t < 0) {
        if (lastC && !zig && sinceRun > 0.3) path.push({ x: lastC.x, y: lastC.y });
        cut();
        lastC = null;
        sinceRun = Infinity;
        zig = false;
        first = false;
        continue;
      }
      if (first || !lastC) {
        // entering the picture: join to the previous row when it is close
        const last = path[path.length - 1];
        if (last && Math.hypot(last.x - s.x, last.y - s.y) > joinMax) cut();
        path.push({ x: s.x, y: s.y });
        sinceRun = 0;
        first = false;
        lastC = s;
        continue;
      }
      const w = t * maxW;
      const step = Math.hypot(s.x - lastC.x, s.y - lastC.y);
      if (w < p.minWidth) {
        sinceRun += step;
        if (zig || sinceRun >= p.runLen) {
          path.push({ x: s.x, y: s.y });
          sinceRun = 0;
        }
        zig = false;
      } else {
        side = -side;
        path.push({ x: s.x + (s.nx * side * w) / 2, y: s.y + (s.ny * side * w) / 2 });
        zig = true;
        sinceRun = 0;
      }
      lastC = s;
    }
    if (lastC && (zig || sinceRun > 0.3)) path.push({ x: lastC.x, y: lastC.y });
  }
  cut();
  return paths;
}

function rowLines(pr: Prep, angle: number, spacing: number, ds: number): CSample[][] {
  const G = makeGrid(pr, angle, spacing, ds);
  const lines: CSample[][] = [];
  for (let j = 0; j < G.R; j++) {
    const v = rowV(G, j);
    const line: CSample[] = [];
    for (let i = 0; i <= G.C; i++) {
      const u = (i - G.C / 2) * ds;
      const q = toXY(G, j % 2 ? -u : u, v);
      line.push({ x: q.x, y: q.y, nx: G.vx, ny: G.vy });
    }
    lines.push(line);
  }
  return lines;
}

function spiralLine(pr: Prep, p: PhotoParams): CSample[][] {
  const cx = (p.centerX / 100 - 0.5) * pr.W, cy = (p.centerY / 100 - 0.5) * pr.H;
  const rMax = Math.hypot(pr.W / 2 + Math.abs(cx), pr.H / 2 + Math.abs(cy));
  const S = p.lineSpacing, ds = p.zigSpacing;
  const line: CSample[] = [];
  let th = 0;
  for (let guard = 0; guard < 400000; guard++) {
    const r = (S * th) / (2 * Math.PI);
    if (r > rMax) break;
    const c = Math.cos(th), s = Math.sin(th);
    line.push({ x: cx + r * c, y: cy + r * s, nx: c, ny: s });
    th += ds / Math.max(r, S * 0.35);
  }
  return [line];
}

const layerOf = (name: string, color: string, paths: Pt[][]): PhotoLayer => ({ name, color, paths, stitches: 0 });

function monoTone(pr: Prep, p: PhotoParams): Tone {
  return (x, y) => {
    if (!inside(pr, x, y)) return -1;
    const cov = sample(pr.cover, pr, x, y);
    if (cov <= 0.02) return -1;
    const l = lum(sample(pr.r, pr, x, y), sample(pr.g, pr, x, y), sample(pr.b, pr, x, y));
    return clamp01(p.invert ? l : 1 - l) * cov;
  };
}

function threadFor(p: PhotoParams, hex: string): { hex: string; name: string } {
  if (p.threads !== 'janome') return { hex, name: hex };
  const l = hexLab(hex);
  let best = THREAD_LABS[0], bd = Infinity;
  for (const t of THREAD_LABS) {
    const d = (t.lab[0] - l[0]) ** 2 + (t.lab[1] - l[1]) ** 2 + (t.lab[2] - l[2]) ** 2;
    if (d < bd) (bd = d), (best = t);
  }
  return { hex: best.t.rgb, name: `${best.t.name} ${best.t.code}` };
}

function cmyk(pr: Prep, p: PhotoParams): PhotoLayer[] {
  const maxW = (p.lineSpacing * p.maxWidth) / 100;
  const chan = (which: number): Tone => (x, y) => {
    if (!inside(pr, x, y)) return -1;
    const cov = sample(pr.cover, pr, x, y);
    if (cov <= 0.02) return -1;
    const r = sample(pr.r, pr, x, y), g = sample(pr.g, pr, x, y), b = sample(pr.b, pr, x, y);
    const k = 1 - Math.max(r, g, b);
    if (which === 3) return clamp01(k) * cov;
    const d = 1 - k;
    if (d < 0.02) return 0;
    return clamp01((1 - [r, g, b][which] - k) / d) * (0.35 + 0.65 * d) * cov;
  };
  const defs: [string, string, number, number][] = [
    ['Yellow', '#FFE600', 2, 0],
    ['Magenta', '#E4007F', 1, 75],
    ['Cyan', '#00A0E9', 0, 15],
    ['Black', '#000000', 3, 45],
  ];
  const out: PhotoLayer[] = [];
  for (const [name, hex, which, ang] of defs) {
    const tone = chan(which);
    // skip a channel the picture hardly uses
    let peak = 0;
    for (let y = -0.5; y <= 0.5; y += 0.05) for (let x = -0.5; x <= 0.5; x += 0.05) peak = Math.max(peak, tone(x * pr.W * 0.98, y * pr.H * 0.98));
    if (peak * maxW < p.minWidth) continue;
    const t = threadFor(p, hex);
    out.push(layerOf(`${name} · ${t.name}`, t.hex, modulate(rowLines(pr, p.lineAngle + ang, p.lineSpacing, p.zigSpacing), tone, maxW, p)));
  }
  return out;
}

// ---------------------------------------------------------------------------
// Single continuous line
// ---------------------------------------------------------------------------
function singleLine(pr: Prep, p: PhotoParams, rnd: () => number): Pt[][] {
  const k = Math.min(1, 180 / Math.max(pr.w, pr.h));
  const gw = Math.max(8, Math.round(pr.w * k)), gh = Math.max(8, Math.round(pr.h * k));
  const tone = monoTone(pr, p);
  const dens = new Float32Array(gw * gh);
  const cdf = new Float64Array(gw * gh);
  let total = 0;
  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      const t = tone(((x + 0.5) / gw - 0.5) * pr.W, ((y + 0.5) / gh - 0.5) * pr.H);
      const d = t > 0 ? Math.pow(t, 2) : 0;
      dens[y * gw + x] = d;
      total += d;
      cdf[y * gw + x] = total;
    }
  }
  if (total <= 0) return [];
  const N = Math.max(50, Math.min(9000, Math.round(p.points)));
  const px = new Float32Array(N), py = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const t = rnd() * total;
    let lo = 0, hi = gw * gh - 1;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (cdf[m] < t) lo = m + 1;
      else hi = m;
    }
    px[i] = (lo % gw) + rnd();
    py[i] = Math.floor(lo / gw) + rnd();
  }

  // spatial hash
  const cs = Math.max(1.5, Math.sqrt((gw * gh) / N) * 1.6);
  const hw = Math.ceil(gw / cs) + 1, hh = Math.ceil(gh / cs) + 1;
  const bucket = (x: number, y: number) => Math.min(hh - 1, Math.max(0, Math.floor(y / cs))) * hw + Math.min(hw - 1, Math.max(0, Math.floor(x / cs)));
  const build = (alive?: Uint8Array) => {
    const cells: number[][] = Array.from({ length: hw * hh }, () => []);
    for (let i = 0; i < N; i++) if (!alive || alive[i]) cells[bucket(px[i], py[i])].push(i);
    return cells;
  };
  const nearest = (cells: number[][], x: number, y: number, skip: Uint8Array | null): number => {
    const bx = Math.min(hw - 1, Math.max(0, Math.floor(x / cs))), by = Math.min(hh - 1, Math.max(0, Math.floor(y / cs)));
    let best = -1, bd = Infinity;
    for (let r = 0; r < Math.max(hw, hh); r++) {
      if (best >= 0 && bd <= ((r - 1) * cs) ** 2) break;
      for (let yy = by - r; yy <= by + r; yy++) {
        if (yy < 0 || yy >= hh) continue;
        const edge = yy === by - r || yy === by + r;
        for (let xx = bx - r; xx <= bx + r; xx += edge ? 1 : Math.max(1, 2 * r)) {
          if (xx < 0 || xx >= hw) continue;
          for (const i of cells[yy * hw + xx]) {
            if (skip && skip[i]) continue;
            const d = (px[i] - x) ** 2 + (py[i] - y) ** 2;
            if (d < bd) (bd = d), (best = i);
          }
        }
      }
    }
    return best;
  };

  // weighted Lloyd relaxation: even spacing, density follows the tone
  for (let it = 0; it < p.relax; it++) {
    const cells = build();
    const sx = new Float64Array(N), sy = new Float64Array(N), sw = new Float64Array(N);
    for (let y = 0; y < gh; y++) {
      for (let x = 0; x < gw; x++) {
        const d = dens[y * gw + x];
        if (d <= 0) continue;
        const i = nearest(cells, x + 0.5, y + 0.5, null);
        sx[i] += (x + 0.5) * d;
        sy[i] += (y + 0.5) * d;
        sw[i] += d;
      }
    }
    for (let i = 0; i < N; i++) if (sw[i] > 0) (px[i] = sx[i] / sw[i]), (py[i] = sy[i] / sw[i]);
  }

  // tour: nearest neighbour, then 2-opt
  const done = new Uint8Array(N);
  const cells = build();
  const tour = new Int32Array(N);
  let c = 0, bestStart = Infinity;
  for (let i = 0; i < N; i++) if (px[i] + py[i] < bestStart) (bestStart = px[i] + py[i]), (c = i);
  for (let n = 0; n < N; n++) {
    tour[n] = c;
    done[c] = 1;
    if (n < N - 1) c = nearest(cells, px[c], py[c], done);
  }
  const D = (i: number, j: number) => Math.hypot(px[tour[i]] - px[tour[j]], py[tour[i]] - py[tour[j]]);
  const passes = N <= 3000 ? 10 : N <= 6000 ? 5 : 3;
  for (let pass = 0; pass < passes; pass++) {
    let improved = false;
    for (let i = 0; i < N - 2; i++) {
      const d1 = D(i, i + 1);
      for (let j = i + 2; j < N - 1; j++) {
        if (D(i, j) + D(i + 1, j + 1) < d1 + D(j, j + 1) - 1e-6) {
          for (let a = i + 1, b = j; a < b; a++, b--) {
            const t = tour[a];
            tour[a] = tour[b];
            tour[b] = t;
          }
          improved = true;
          break;
        }
      }
    }
    if (!improved) break;
  }

  let pts: Pt[] = [];
  for (let n = 0; n < N; n++) pts.push({ x: (px[tour[n]] / gw - 0.5) * pr.W, y: (py[tour[n]] / gh - 0.5) * pr.H });
  if (p.smoothPath && pts.length > 3) {
    const sm: Pt[] = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[Math.max(0, i - 1)], b = pts[i], c2 = pts[i + 1], d = pts[Math.min(pts.length - 1, i + 2)];
      const sub = Math.max(1, Math.min(6, Math.ceil(Math.hypot(c2.x - b.x, c2.y - b.y) / 0.8)));
      for (let s = 0; s < sub; s++) {
        const t = s / sub, t2 = t * t, t3 = t2 * t;
        sm.push({
          x: 0.5 * (2 * b.x + (c2.x - a.x) * t + (2 * a.x - 5 * b.x + 4 * c2.x - d.x) * t2 + (3 * b.x - a.x - 3 * c2.x + d.x) * t3),
          y: 0.5 * (2 * b.y + (c2.y - a.y) * t + (2 * a.y - 5 * b.y + 4 * c2.y - d.y) * t2 + (3 * b.y - a.y - 3 * c2.y + d.y) * t3),
        });
      }
    }
    sm.push(pts[pts.length - 1]);
    pts = sm;
  }
  // resample to the stitch length
  const out: Pt[] = [pts[0]];
  let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    let a = pts[i - 1];
    const b = pts[i];
    let seg = Math.hypot(b.x - a.x, b.y - a.y);
    while (acc + seg >= p.runLen) {
      const t = (p.runLen - acc) / seg;
      a = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
      out.push(a);
      seg = Math.hypot(b.x - a.x, b.y - a.y);
      acc = 0;
    }
    acc += seg;
  }
  if (acc > 0.4) out.push(pts[pts.length - 1]);
  if (!p.bean) return [out];
  const bean: Pt[] = [out[0]];
  for (let i = 1; i < out.length; i++) bean.push(out[i], out[i - 1], out[i]);
  return [bean];
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------
export function photoStitch(img: PhotoImage, params: PhotoParams, fabric = '#FFFFFF', trimDist = 3): PhotoResult {
  const p = { ...params };
  p.zigSpacing = Math.max(0.25, p.zigSpacing);
  p.lineSpacing = Math.max(0.6, p.lineSpacing);
  p.runLen = Math.max(0.8, p.runLen);
  p.stitchLen = Math.max(1, p.stitchLen);
  const pr = prepare(img, p);
  const rnd = prng(p.seed * 9973 + 7);
  let layers: PhotoLayer[];
  const mono = threadFor(p, p.threadColor);
  const maxW = (p.lineSpacing * p.maxWidth) / 100;
  if (p.style === 'paint') layers = paint(pr, p, fabric, rnd);
  else if (p.style === 'lines') layers = [layerOf(mono.name, mono.hex, modulate(rowLines(pr, p.lineAngle, p.lineSpacing, p.zigSpacing), monoTone(pr, p), maxW, p))];
  else if (p.style === 'spiral') layers = [layerOf(mono.name, mono.hex, modulate(spiralLine(pr, p), monoTone(pr, p), maxW, p))];
  else if (p.style === 'cmyk') layers = cmyk(pr, p);
  else layers = [layerOf(mono.name, mono.hex, singleLine(pr, p, rnd))];

  layers = layers.filter((l) => l.paths.length);
  let stitches = 0, trims = 0;
  // lock stitch: one short stitch forward and back wherever the thread starts or is cut
  const lock = (at: Pt, toward: Pt): Pt[] => {
    const d = Math.hypot(toward.x - at.x, toward.y - at.y) || 1;
    const k = Math.min(0.7, d * 0.5) / d;
    return [{ x: at.x + (toward.x - at.x) * k, y: at.y + (toward.y - at.y) * k }, { x: at.x, y: at.y }];
  };
  for (const l of layers) {
    const cutBefore = l.paths.map((q, i) => {
      if (i === 0) return true;
      const a = l.paths[i - 1][l.paths[i - 1].length - 1];
      return Math.hypot(a.x - q[0].x, a.y - q[0].y) > trimDist;
    });
    l.paths = l.paths.map((q, i) => {
      const out = q.slice();
      if (cutBefore[i]) out.unshift(q[0], ...lock(q[0], q[1]));
      if (i === l.paths.length - 1 || cutBefore[i + 1]) out.push(...lock(q[q.length - 1], q[q.length - 2]));
      return out;
    });
    trims += cutBefore.filter(Boolean).length - 1;
    l.stitches = l.paths.reduce((s, q) => s + q.length, 0);
    stitches += l.stitches;
  }
  const data = new Uint8ClampedArray(pr.w * pr.h * 4);
  for (let i = 0; i < pr.w * pr.h; i++) {
    data[i * 4] = pr.r[i] * 255;
    data[i * 4 + 1] = pr.g[i] * 255;
    data[i * 4 + 2] = pr.b[i] * 255;
    data[i * 4 + 3] = pr.cover[i] * 255;
  }
  return { layers, widthMm: pr.W, heightMm: pr.H, stitches, trims, processed: { width: pr.w, height: pr.h, data } };
}
