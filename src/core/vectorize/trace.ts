// Bitmap vectorizer: colour reduction, clean-up and contour tracing.
// Works on plain RGBA buffers so it can run in the browser or in tests.

import { Path, Poly, Pt, bboxOfPolys, chaikin, exRings, offsetRings, pointInRings, polyArea, simplify } from '../geom';
import { extractLines } from './lines';
import { rgbToHex } from '../threads';

export interface RawImage {
  data: Uint8ClampedArray | Uint8Array;
  width: number;
  height: number;
}

export interface VectorizeParams {
  /** color: reduce to N colours. gray: N grey levels. bw: single threshold. */
  mode: 'color' | 'gray' | 'bw';
  /** Working resolution: the longest image side is resampled to this many pixels. */
  maxSize: number;
  // --- image adjustment ---
  brightness: number; // -100..100
  contrast: number; // -100..100
  gamma: number; // 0.2..3
  saturation: number; // -100..100
  blur: number; // box blur radius in px
  // --- colour reduction ---
  colors: number;
  quantizer: 'median' | 'kmeans';
  kmeansIter: number;
  /** Ignore anti-aliased edge pixels when choosing the palette (avoids halo colours). */
  edgeAware: boolean;
  /** Palette colours closer than this (0..255 RGB distance) are merged. */
  mergeDist: number;
  threshold: number; // bw mode, 0..255
  invert: boolean;
  // --- background ---
  alphaThreshold: number;
  background: 'none' | 'auto' | 'white' | 'color';
  bgColor: string;
  bgTolerance: number;
  /** Only remove background connected to the image border. */
  bgFlood: boolean;
  // --- clean up ---
  /** Majority filter passes that smooth the colour regions. */
  modeFilter: number;
  /** Regions smaller than this many pixels are absorbed by their neighbours. */
  despeckle: number;
  /** Shapes / holes smaller than this are dropped (mm²). */
  minArea: number;
  minHole: number;
  // --- curve fitting ---
  /** Simplification tolerance in pixels. */
  simplify: number;
  /** Corner cutting passes applied before simplification. */
  smoothIter: number;
  /** Turn angle (degrees) above which a node becomes a corner. */
  cornerAngle: number;
  /** Use curve nodes for non-corner points. */
  curves: boolean;
  /** Maximum width in mm for centreline detection. Zero keeps all fills. */
  lineMaxMm: number;
  // --- output ---
  layering: 'cutout' | 'stacked';
  /** Shapes are grown by this much (mm) to close gaps between neighbours. */
  overlap: number;
  order: 'area' | 'luminance' | 'palette';
  /** Width of the traced result in mm. */
  widthMm: number;
}

export const VECTORIZE_DEFAULTS: VectorizeParams = {
  mode: 'color',
  maxSize: 900,
  lineMaxMm: 2.5,
  brightness: 0,
  contrast: 0,
  gamma: 1,
  saturation: 0,
  blur: 0,
  colors: 6,
  quantizer: 'kmeans',
  kmeansIter: 8,
  edgeAware: true,
  mergeDist: 24,
  threshold: 128,
  invert: false,
  alphaThreshold: 128,
  background: 'auto',
  bgColor: '#FFFFFF',
  bgTolerance: 32,
  bgFlood: true,
  modeFilter: 0,
  despeckle: 10,
  minArea: 1.5,
  minHole: 0.5,
  simplify: 0.75,
  smoothIter: 1,
  cornerAngle: 55,
  curves: true,
  layering: 'cutout',
  overlap: 0.2,
  order: 'area',
  widthMm: 90,
};

export interface TraceShape {
  /** Set only on single-path centrelines, including unfilled loops. */
  lineWidth?: number;
  border?: { color: string; width: number };
  /** paths[0] is the outer boundary, the rest are holes. Coordinates in mm, centred on the origin. */
  paths: Path[];
  area: number;
}

export interface TraceLayer {
  color: string;
  shapes: TraceShape[];
  pixels: number;
}

export interface TraceResult {
  layers: TraceLayer[];
  /** Colour-reduced preview (RGBA, working resolution). */
  preview: RawImage;
  /** mm per working pixel. */
  scale: number;
  nodeCount: number;
  shapeCount: number;
  lineCount: number;
}

// ---------------------------------------------------------------------------
// Image adjustment
// ---------------------------------------------------------------------------
export function adjustImage(img: RawImage, p: VectorizeParams): RawImage {
  const { width: w, height: h } = img;
  const src = img.data;
  let out = new Uint8ClampedArray(src.length);
  const lut = new Uint8ClampedArray(256);
  const c = (259 * (p.contrast * 2.55 + 255)) / (255 * (259 - p.contrast * 2.55));
  for (let i = 0; i < 256; i++) {
    let v = i + p.brightness * 2.55;
    v = c * (v - 128) + 128;
    v = 255 * Math.pow(Math.max(0, Math.min(255, v)) / 255, 1 / Math.max(0.05, p.gamma));
    lut[i] = v;
  }
  const sat = 1 + p.saturation / 100;
  for (let i = 0; i < src.length; i += 4) {
    let r = lut[src[i]], g = lut[src[i + 1]], b = lut[src[i + 2]];
    if (sat !== 1) {
      const l = 0.299 * r + 0.587 * g + 0.114 * b;
      r = l + (r - l) * sat;
      g = l + (g - l) * sat;
      b = l + (b - l) * sat;
    }
    out[i] = r;
    out[i + 1] = g;
    out[i + 2] = b;
    out[i + 3] = src[i + 3];
  }
  const rad = Math.round(p.blur);
  if (rad > 0) {
    // Blur premultiplied colour and alpha together, then restore coverage.
    // Hidden RGB in transparent pixels must not tint the edge of a logo.
    for (let i = 0; i < out.length; i += 4) {
      for (let c = 0; c < 3; c++) out[i + c] *= out[i + 3] / 255;
    }
    for (let pass = 0; pass < 2; pass++) {
      const tmp = new Uint8ClampedArray(out.length);
      for (let y = 0; y < h; y++) {
        for (let ch = 0; ch < 4; ch++) {
          let sum = 0, n = 0;
          for (let x = -rad; x <= rad; x++) if (x >= 0 && x < w) {
            sum += out[(y * w + x) * 4 + ch];
            n++;
          }
          for (let x = 0; x < w; x++) {
            tmp[(y * w + x) * 4 + ch] = sum / n;
            const add = x + rad + 1, rem = x - rad;
            if (add < w) {
              sum += out[(y * w + add) * 4 + ch];
              n++;
            }
            if (rem >= 0) {
              sum -= out[(y * w + rem) * 4 + ch];
              n--;
            }
          }
        }
      }
      const tmp2 = new Uint8ClampedArray(out.length);
      for (let x = 0; x < w; x++) {
        for (let ch = 0; ch < 4; ch++) {
          let sum = 0, n = 0;
          for (let y = -rad; y <= rad; y++) if (y >= 0 && y < h) {
            sum += tmp[(y * w + x) * 4 + ch];
            n++;
          }
          for (let y = 0; y < h; y++) {
            tmp2[(y * w + x) * 4 + ch] = sum / n;
            const add = y + rad + 1, rem = y - rad;
            if (add < h) {
              sum += tmp[(add * w + x) * 4 + ch];
              n++;
            }
            if (rem >= 0) {
              sum -= tmp[(rem * w + x) * 4 + ch];
              n--;
            }
          }
        }
      }
      out = tmp2;
    }
    for (let i = 0; i < out.length; i += 4) {
      if (out[i + 3]) for (let c = 0; c < 3; c++) out[i + c] *= 255 / out[i + 3];
      out[i + 3] = src[i + 3];
    }
  }
  return { data: out, width: w, height: h };
}

// ---------------------------------------------------------------------------
// Background detection
// ---------------------------------------------------------------------------
function backgroundMask(img: RawImage, p: VectorizeParams): Uint8Array {
  const { width: w, height: h, data } = img;
  const bg = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) if (data[i * 4 + 3] < p.alphaThreshold) bg[i] = 1;
  if (p.background === 'none') return bg;
  let br = 255, bgc = 255, bb = 255;
  if (p.background === 'color') {
    const v = parseInt(p.bgColor.slice(1), 16);
    br = (v >> 16) & 255;
    bgc = (v >> 8) & 255;
    bb = v & 255;
  } else if (p.background === 'auto') {
    // most common colour along the image border (5 bit bins)
    const hist = new Map<number, [number, number, number, number]>();
    const add = (x: number, y: number) => {
      const i = (y * w + x) * 4;
      if (data[i + 3] < p.alphaThreshold) return;
      const k = ((data[i] >> 3) << 10) | ((data[i + 1] >> 3) << 5) | (data[i + 2] >> 3);
      const e = hist.get(k) ?? [0, 0, 0, 0];
      e[0]++;
      e[1] += data[i];
      e[2] += data[i + 1];
      e[3] += data[i + 2];
      hist.set(k, e);
    };
    for (let x = 0; x < w; x++) {
      add(x, 0);
      add(x, h - 1);
    }
    for (let y = 0; y < h; y++) {
      add(0, y);
      add(w - 1, y);
    }
    let best: [number, number, number, number] | null = null;
    for (const e of hist.values()) if (!best || e[0] > best[0]) best = e;
    // A mostly transparent border or a photo without a dominant border
    // colour offers no reliable evidence for removing a second background.
    if (!best || best[0] < (w + h) * 0.6) return bg;
    br = best[1] / best[0];
    bgc = best[2] / best[0];
    bb = best[3] / best[0];
  }
  const tol = p.bgTolerance;
  const near = (i: number) => {
    const j = i * 4;
    return Math.abs(data[j] - br) <= tol && Math.abs(data[j + 1] - bgc) <= tol && Math.abs(data[j + 2] - bb) <= tol;
  };
  if (!p.bgFlood) {
    for (let i = 0; i < w * h; i++) if (near(i)) bg[i] = 1;
    return bg;
  }
  const stack: number[] = [];
  const seed = (i: number) => {
    if (bg[i] !== 2 && (bg[i] === 1 || near(i))) {
      bg[i] = 2;
      stack.push(i);
    }
  };
  for (let x = 0; x < w; x++) {
    seed(x);
    seed((h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    seed(y * w);
    seed(y * w + w - 1);
  }
  while (stack.length) {
    const i = stack.pop()!;
    const x = i % w, y = (i / w) | 0;
    if (x > 0) seed(i - 1);
    if (x < w - 1) seed(i + 1);
    if (y > 0) seed(i - w);
    if (y < h - 1) seed(i + w);
  }
  for (let i = 0; i < w * h; i++) bg[i] = bg[i] ? 1 : 0;
  return bg;
}

// ---------------------------------------------------------------------------
// Colour quantization
// ---------------------------------------------------------------------------
type RGB = [number, number, number];

function quantize(img: RawImage, bg: Uint8Array, p: VectorizeParams): { labels: Int16Array; palette: RGB[] } {
  const { width: w, height: h, data } = img;
  const n = w * h;
  const labels = new Int16Array(n).fill(-1);
  if (p.mode === 'bw') {
    for (let i = 0; i < n; i++) {
      if (bg[i]) continue;
      const l = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
      const dark = l < p.threshold;
      if (dark !== p.invert) labels[i] = 0;
    }
    return { labels, palette: [[0, 0, 0]] };
  }
  const gray = p.mode === 'gray';
  // 15 bit histogram
  const cnt = new Float64Array(32768), sr = new Float64Array(32768), sg = new Float64Array(32768), sb = new Float64Array(32768);
  const blended = (i: number, step: number) => {
    const a = (i - step) * 4, b = (i + step) * 4;
    if (data[a + 3] < p.alphaThreshold || data[b + 3] < p.alphaThreshold) return false;
    const dr = data[b] - data[a], dg = data[b + 1] - data[a + 1], db = data[b + 2] - data[a + 2];
    const len2 = dr * dr + dg * dg + db * db;
    if (len2 < 36 * 36) return false;
    const r = data[i * 4] - data[a], g = data[i * 4 + 1] - data[a + 1], blue = data[i * 4 + 2] - data[a + 2];
    const t = (dr * r + dg * g + db * blue) / len2;
    return t > 0.02 && t < 0.98 && (r - dr * t) ** 2 + (g - dg * t) ** 2 + (blue - db * t) ** 2 < 24 * 24;
  };
  const fillHist = (skipEdges: boolean): number => {
    cnt.fill(0);
    sr.fill(0);
    sg.fill(0);
    sb.fill(0);
    let used = 0;
    for (let i = 0; i < n; i++) {
      if (bg[i]) continue;
      let r = data[i * 4], g = data[i * 4 + 1], b = data[i * 4 + 2];
      if (skipEdges) {
        // A blended edge lies between two different neighbours. A narrow
        // solid stroke is a local extremum, even when only one pixel wide.
        const x = i % w;
        if ((x > 0 && x + 1 < w && blended(i, 1)) ||
            (i >= w && i + w < n && blended(i, w))) continue;
      }
      if (gray) r = g = b = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
      const k = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
      cnt[k]++;
      sr[k] += r;
      sg[k] += g;
      sb[k] += b;
      used++;
    }
    return used;
  };
  let total = 0;
  for (let i = 0; i < n; i++) if (!bg[i]) total++;
  if (!p.edgeAware || fillHist(true) < total * 0.25) fillHist(false);
  const bins: number[] = [];
  for (let k = 0; k < 32768; k++) if (cnt[k] > 0) bins.push(k);
  if (!bins.length) return { labels, palette: [] };
  const mean = (k: number): RGB => [sr[k] / cnt[k], sg[k] / cnt[k], sb[k] / cnt[k]];
  // median cut
  let boxes: number[][] = [bins];
  const target = Math.max(1, Math.min(64, Math.round(p.colors)));
  while (boxes.length < target) {
    let bi = -1, best = 0, axis = 0;
    boxes.forEach((box, i) => {
      if (box.length < 2) return;
      const lo = [255, 255, 255], hi = [0, 0, 0];
      let weight = 0;
      for (const k of box) {
        const m = mean(k);
        weight += cnt[k];
        for (let a = 0; a < 3; a++) {
          if (m[a] < lo[a]) lo[a] = m[a];
          if (m[a] > hi[a]) hi[a] = m[a];
        }
      }
      for (let a = 0; a < 3; a++) {
        const score = (hi[a] - lo[a]) * Math.log(weight + 2);
        if (score > best) {
          best = score;
          bi = i;
          axis = a;
        }
      }
    });
    if (bi < 0) break;
    const box = boxes[bi].slice().sort((p1, p2) => mean(p1)[axis] - mean(p2)[axis]);
    let total = 0;
    for (const k of box) total += cnt[k];
    let acc = 0, cut = 1;
    for (let i = 0; i < box.length - 1; i++) {
      acc += cnt[box[i]];
      if (acc >= total / 2) {
        cut = i + 1;
        break;
      }
      cut = i + 1;
    }
    boxes.splice(bi, 1, box.slice(0, cut), box.slice(cut));
  }
  let palette: RGB[] = boxes.map((box) => {
    let t = 0, r = 0, g = 0, b = 0;
    for (const k of box) {
      t += cnt[k];
      r += sr[k];
      g += sg[k];
      b += sb[k];
    }
    return [r / t, g / t, b / t];
  });
  const nearest = (m: RGB, pal: RGB[]): number => {
    let bi = 0, bd = Infinity;
    for (let i = 0; i < pal.length; i++) {
      const d = (m[0] - pal[i][0]) ** 2 + (m[1] - pal[i][1]) ** 2 + (m[2] - pal[i][2]) ** 2;
      if (d < bd) {
        bd = d;
        bi = i;
      }
    }
    return bi;
  };
  if (p.quantizer === 'kmeans') {
    for (let it = 0; it < p.kmeansIter; it++) {
      const acc = palette.map(() => [0, 0, 0, 0]);
      for (const k of bins) {
        const a = acc[nearest(mean(k), palette)];
        a[0] += cnt[k];
        a[1] += sr[k];
        a[2] += sg[k];
        a[3] += sb[k];
      }
      palette = palette.map((c, i) => (acc[i][0] > 0 ? [acc[i][1] / acc[i][0], acc[i][2] / acc[i][0], acc[i][3] / acc[i][0]] : c));
    }
  }
  // Weight merged colours by their support so a rare shade does not
  // shift the hue of a large field by half the merge threshold.
  const weights = palette.map(() => 0);
  for (const k of bins) weights[nearest(mean(k), palette)] += cnt[k];
  // merge similar colours
  if (p.mergeDist > 0) {
    for (;;) {
      let bi = -1, bj = -1, bd = p.mergeDist;
      for (let i = 0; i < palette.length; i++) for (let j = i + 1; j < palette.length; j++) {
        const d = Math.hypot(palette[i][0] - palette[j][0], palette[i][1] - palette[j][1], palette[i][2] - palette[j][2]);
        if (d < bd) {
          bd = d;
          bi = i;
          bj = j;
        }
      }
      if (bi < 0) break;
      const t = weights[bj] / (weights[bi] + weights[bj] || 1);
      for (let c = 0; c < 3; c++) palette[bi][c] += t * (palette[bj][c] - palette[bi][c]);
      weights[bi] += weights[bj];
      weights.splice(bj, 1);
      palette.splice(bj, 1);
    }
  }
  const map = new Int16Array(32768).fill(-1);
  for (let i = 0; i < n; i++) {
    if (bg[i]) continue;
    let r = data[i * 4], g = data[i * 4 + 1], b = data[i * 4 + 2];
    if (gray) r = g = b = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
    const k = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    if (map[k] < 0) map[k] = nearest([r, g, b], palette);
    labels[i] = map[k];
  }
  return { labels, palette };
}

// ---------------------------------------------------------------------------
// Label map clean-up
// ---------------------------------------------------------------------------
function modeFilter(labels: Int16Array, w: number, h: number, nLabels: number): Int16Array {
  const out = new Int16Array(labels.length);
  const counts = new Uint8Array(nLabels + 1);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      counts.fill(0);
      let best = labels[y * w + x], bc = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          const l = labels[yy * w + xx] + 1;
          const c = ++counts[l];
          if (c > bc || (c === bc && l - 1 === labels[y * w + x])) {
            bc = c;
            best = l - 1;
          }
        }
      }
      const i = y * w + x, current = labels[i];
      // A one-pixel ridge has a minority colour even on a perfect line.
      const ridge = current >= 0 && counts[current + 1] <= 3 && counts[current + 1] >= 2;
      out[i] = bc >= 5 && !ridge ? best : current;
    }
  }
  return out;
}

function despeckle(labels: Int16Array, w: number, h: number, minPx: number, nLabels: number, diagonal: boolean) {
  if (minPx <= 1) return;
  const comp = new Int32Array(w * h).fill(-1);
  const stack: number[] = [];
  const members: number[] = [];
  const votes = new Int32Array(nLabels + 1);
  let id = 0;
  for (let s = 0; s < w * h; s++) {
    if (comp[s] >= 0) continue;
    const l = labels[s];
    members.length = 0;
    stack.push(s);
    comp[s] = id;
    votes.fill(0);
    while (stack.length) {
      const i = stack.pop()!;
      members.push(i);
      const x = i % w, y = (i / w) | 0;
      const visit = (j: number) => {
        if (labels[j] === l) {
          if (comp[j] < 0) {
            comp[j] = id;
            stack.push(j);
          }
        } else votes[labels[j] + 1]++;
      };
      if (x > 0) visit(i - 1);
      if (x < w - 1) visit(i + 1);
      if (y > 0) visit(i - w);
      if (y < h - 1) visit(i + w);
      if (diagonal && l >= 0) {
        if (x && y && labels[i - w - 1] === l) visit(i - w - 1);
        if (x && y + 1 < h && labels[i + w - 1] === l) visit(i + w - 1);
        if (x + 1 < w && y && labels[i - w + 1] === l) visit(i - w + 1);
        if (x + 1 < w && y + 1 < h && labels[i + w + 1] === l) visit(i + w + 1);
      }
    }
    if (members.length < minPx) {
      let best = -2, bv = 0;
      for (let k = 0; k <= nLabels; k++) if (votes[k] > bv) {
        bv = votes[k];
        best = k - 1;
      }
      if (best !== -2) {
        for (const i of members) labels[i] = best;
      }
    }
    id++;
  }
}

// ---------------------------------------------------------------------------
// Contour tracing on the pixel edge lattice
// ---------------------------------------------------------------------------
function traceMask(inside: (x: number, y: number) => boolean, w: number, h: number): Poly[] {
  const visited = new Uint8Array(w * h);
  const loops: Poly[] = [];
  const inb = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && inside(x, y);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (visited[y * w + x] || !inside(x, y) || inb(x, y - 1)) continue;
      // follow the boundary keeping the region on the right-hand side
      const loop: Poly = [];
      let vx = x, vy = y, d = 0;
      let guard = 0;
      do {
        loop.push({ x: vx, y: vy });
        if (d === 0) visited[vy * w + vx] = 1;
        // advance one edge
        if (d === 0) vx++;
        else if (d === 1) vy++;
        else if (d === 2) vx--;
        else vy--;
        // pixels ahead-right (R) and ahead-left (L)
        let R: boolean, L: boolean;
        if (d === 0) {
          R = inb(vx, vy);
          L = inb(vx, vy - 1);
        } else if (d === 1) {
          R = inb(vx - 1, vy);
          L = inb(vx, vy);
        } else if (d === 2) {
          R = inb(vx - 1, vy - 1);
          L = inb(vx - 1, vy);
        } else {
          R = inb(vx, vy - 1);
          L = inb(vx - 1, vy - 1);
        }
        if (!R) d = (d + 1) % 4;
        else if (L) d = (d + 3) % 4;
      } while ((vx !== x || vy !== y || d !== 0) && ++guard < 8 * w * h);
      loops.push(loop);
    }
  }
  return loops;
}

/** Replaces lattice vertices with edge midpoints (turns stair steps into diagonals). */
function midpoints(loop: Poly): Poly {
  const out: Poly = [];
  for (let i = 0; i < loop.length; i++) {
    const a = loop[i], b = loop[(i + 1) % loop.length];
    out.push({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  }
  return out;
}

// Recognise round outlines only when the vertices AND the edges agree.
// Four cubic segments keep a circular badge easy to edit at any resolution.
function fitEllipse(poly: Poly, tolerance: number): Path | null {
  if (poly.length < 12) return null;
  const b = bboxOfPolys([poly]);
  const x = (b.x0 + b.x1) / 2, y = (b.y0 + b.y1) / 2;
  const a = (b.x1 - b.x0) / 2, h = (b.y1 - b.y0) / 2;
  if (Math.min(a, h) < Math.max(5 * tolerance, Math.max(a, h) / 3)) return null;
  const factor = Math.sqrt(Math.abs(polyArea(poly)) / (Math.PI * a * h));
  if (Math.abs(factor - 1) > 0.04) return null;
  const rx = a * factor, ry = h * factor;
  const fits = (u: number, v: number) => Math.abs(Math.hypot((u - x) / rx, (v - y) / ry) - 1) * Math.max(rx, ry) <= tolerance;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length];
    if (!fits(p.x, p.y) || !fits((p.x + q.x) / 2, (p.y + q.y) / 2)) return null;
  }
  const k = 4 * (Math.SQRT2 - 1) / 3;
  return { closed: true, nodes: [
    { x: x + rx, y, hi: { x: 0, y: -k * ry }, ho: { x: 0, y: k * ry } },
    { x, y: y + ry, hi: { x: k * rx, y: 0 }, ho: { x: -k * rx, y: 0 } },
    { x: x - rx, y, hi: { x: 0, y: k * ry }, ho: { x: 0, y: -k * ry } },
    { x, y: y - ry, hi: { x: -k * rx, y: 0 }, ho: { x: k * rx, y: 0 } },
  ] };
}

function toNodes(poly: Poly, p: VectorizeParams, scale: number, closed = true): Path {
  if (p.curves && closed) {
    const ellipse = fitEllipse(poly, scale * Math.min(1.5, 0.6 + p.simplify));
    if (ellipse) return ellipse;
  }
  const n = poly.length;
  const cos = Math.cos((p.cornerAngle * Math.PI) / 180);
  return {
    closed,
    nodes: poly.map((q, i) => {
      if (!p.curves || (!closed && (i === 0 || i === n - 1))) return { x: q.x, y: q.y };
      const a = poly[(i - 1 + n) % n], b = poly[(i + 1) % n];
      const ux = q.x - a.x, uy = q.y - a.y, vx = b.x - q.x, vy = b.y - q.y;
      const lu = Math.hypot(ux, uy) || 1, lv = Math.hypot(vx, vy) || 1;
      const corner = (ux * vx + uy * vy) / (lu * lv) < cos;
      return corner ? { x: q.x, y: q.y } : { x: q.x, y: q.y, c: true };
    }),
  };
}

// ---------------------------------------------------------------------------
// Main entry
// ---------------------------------------------------------------------------
export function vectorize(input: RawImage, p: VectorizeParams): TraceResult {
  const img = adjustImage(input, p);
  const { width: w, height: h } = img;
  const bg = backgroundMask(img, p);
  const q = quantize(img, bg, p);
  let labels = q.labels;
  const nL = q.palette.length;
  for (let i = 0; i < p.modeFilter; i++) labels = modeFilter(labels, w, h, nL);
  const detect = p.lineMaxMm >= p.widthMm / w && p.layering === 'cutout';
  despeckle(labels, w, h, p.despeckle, nL, detect);

  const scale = p.widthMm / w; // mm per pixel
  const pix = new Array<number>(nL).fill(0);
  for (let i = 0; i < labels.length; i++) if (labels[i] >= 0) pix[labels[i]]++;

  // preview
  const prev = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const l = labels[i];
    if (l < 0) continue;
    prev[i * 4] = q.palette[l][0];
    prev[i * 4 + 1] = q.palette[l][1];
    prev[i * 4 + 2] = q.palette[l][2];
    prev[i * 4 + 3] = 255;
  }

  const lum = (c: RGB) => 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
  let order = q.palette.map((_, i) => i).filter((i) => pix[i] > 0);
  if (p.order === 'area') order.sort((a, b) => pix[b] - pix[a]);
  else if (p.order === 'luminance') order.sort((a, b) => lum(q.palette[b]) - lum(q.palette[a]));

  const refSign = Math.sign(polyArea([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }]));
  const ox = (w * scale) / 2, oy = (h * scale) / 2;
  const layers: TraceLayer[] = [];
  let nodeCount = 0, shapeCount = 0, lineCount = 0;
  const lines = detect ? extractLines(labels, w, h, p.lineMaxMm / scale, p.simplify, Math.max(p.despeckle, Math.min(0.5, p.minArea) / (scale * scale))) : null;
  const rank = new Int16Array(nL).fill(-1);
  order.forEach((l, k) => (rank[l] = k));

  order.forEach((label, k) => {
    const inside =
      p.layering === 'stacked'
        ? (x: number, y: number) => {
            const l = labels[y * w + x];
            return l >= 0 && rank[l] >= k;
          }
        : (x: number, y: number) => labels[y * w + x] === label;
    const loops = traceMask(inside, w, h);
    const outers: { poly: Poly; area: number; holes: Poly[] }[] = [];
    const holes: Poly[] = [];
    for (const raw of loops) {
      // Preserve precise square corners for axis-aligned rectangular regions.
      const corners = raw.filter((_, i) => {
        const a = raw[(i + raw.length - 1) % raw.length], b = raw[(i + 1) % raw.length];
        return a.x !== b.x && a.y !== b.y;
      });
      const rect = corners.length === 4;
      let poly = (rect ? corners : midpoints(raw)).map((q2) => ({ x: q2.x * scale - ox, y: q2.y * scale - oy }));
      const signed = polyArea(poly);
      const area = Math.abs(signed);
      const isOuter = Math.sign(signed) === refSign;
      if (area < (isOuter ? p.minArea : p.minHole)) continue;
      if (!rect && p.smoothIter > 0) poly = chaikin(poly, p.smoothIter, true);
      if (!rect) {
        const reduced = simplify(poly, p.simplify * scale, true);
        poly = reduced.length >= 3 ? reduced : simplify(poly, 0.2 * scale, true);
      }
      if (poly.length < 3) continue;
      if (isOuter) outers.push({ poly, area, holes: [] });
      else holes.push(poly);
    }
    outers.sort((a, b) => a.area - b.area);
    for (const hole of holes) {
      const probe: Pt = { x: (hole[0].x + hole[1].x) / 2, y: (hole[0].y + hole[1].y) / 2 };
      const parent = outers.find((o) => pointInRings(probe, [o.poly]));
      if (parent) parent.holes.push(hole);
    }
    const shapes: TraceShape[] = [];
    for (const o of outers.reverse()) {
      let groups: Poly[][] = [[o.poly, ...o.holes]];
      if (p.overlap !== 0) {
        groups = offsetRings([o.poly, ...o.holes], p.overlap).map((e) => exRings(e).map((r) => simplify(r, 0.04, true)));
      }
      for (const g of groups) {
        const paths = g.filter((r) => r.length >= 3).map((r) => toNodes(r, p, scale));
        if (!paths.length) continue;
        for (const pa of paths) nodeCount += pa.nodes.length;
        shapes.push({ paths, area: o.area });
        shapeCount++;
      }
    }
    for (const line of lines?.get(label) ?? []) {
      const nodes = line.path.nodes.map(({ x, y }) => ({ x: x * scale - ox, y: y * scale - oy }));
      const path = toNodes(nodes, p, scale, line.path.closed);
      shapes.push({ paths: [path], area: 0, lineWidth: line.width * scale });
      nodeCount += nodes.length;
      lineCount++;
    }
    if (shapes.length) {
      const c = q.palette[label];
      layers.push({ color: rgbToHex(c[0], c[1], c[2]), shapes, pixels: pix[label] });
    }
  });

  return { layers, preview: { data: prev, width: w, height: h }, scale, nodeCount, shapeCount, lineCount };
}
