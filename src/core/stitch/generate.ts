// Stitch generation: turns one design object into blocks of needle points.
// A block is a continuous run of stitches; the planner decides how blocks are
// connected (plain stitch, or tie-off + trim + jump).

import {
  ArcSampler,
  ExPoly,
  Poly,
  Pt,
  bboxOfPolys,
  chaikin,
  dist,
  exRings,
  flattenPath,
  lerp,
  nearestOnPoly,
  offsetPolyline,
  offsetRings,
  pointInRings,
  polyArea,
  polyCentroid,
  polyLength,
  prng,
  rad,
  resample,
  resampleKeepCorners,
  rotatePt,
  toExPolys,
} from '../geom';
import { EmbObject, StitchParams, isFillType } from '../model';
import { motifById } from './motifs';

export interface Block {
  pts: Pt[];
  travelBefore?: 'jump' | 'trim';
  /** A machine STOP is inserted before this block (appliqué steps). */
  stopBefore?: boolean;
  underlay?: boolean;
  /** Block belongs to the object's stroke (uses the stroke colour). */
  stroke?: boolean;
}

// ---------------------------------------------------------------------------
// Builder: accumulates points into blocks and knows how to travel inside a shape
// ---------------------------------------------------------------------------
class Builder {
  blocks: Block[] = [];
  cur: Pt[] = [];
  pos: Pt | null;
  underlay = false;
  constructor(start: Pt | null) {
    this.pos = start;
  }
  to(p: Pt) {
    this.cur.push({ x: p.x, y: p.y });
    this.pos = p;
  }
  /**
   * Switches between underlay and cover stitches. The block is split (without a
   * gap) so that renderers and statistics can tell the two layers apart.
   */
  setUnderlay(v: boolean) {
    if (v === this.underlay) return;
    if (this.cur.length > 1) {
      const last = this.cur[this.cur.length - 1];
      this.blocks.push({ pts: this.cur, underlay: this.underlay, stopBefore: this.stopFlag || undefined });
      this.stopFlag = false;
      this.cur = [{ x: last.x, y: last.y }];
    }
    this.underlay = v;
  }
  /** Set before cut(): the block started after the cut is preceded by a machine STOP. */
  stopNext = false;
  private stopFlag = false;
  /** Ends the current block; the next point starts a new one (jump). */
  cut() {
    if (this.cur.length > 1) {
      this.blocks.push({ pts: this.cur, underlay: this.underlay, stopBefore: this.stopFlag || undefined });
      this.stopFlag = false;
    }
    this.cur = [];
    if (this.stopNext) {
      this.stopFlag = true;
      this.stopNext = false;
    }
  }
  line(pts: Pt[]) {
    for (const p of pts) this.to(p);
  }
  runTo(p: Pt, len: number) {
    if (!this.pos || this.cur.length === 0) {
      this.to(p);
      return;
    }
    const d = dist(this.pos, p);
    if (d < 0.05) return;
    const n = Math.max(1, Math.round(d / len));
    const a = this.pos;
    for (let i = 1; i <= n; i++) this.to(lerp(a, p, i / n));
  }
  /**
   * Moves to `p` staying inside the shape when possible: straight run if the
   * segment is inside, otherwise a run along the boundary, otherwise a jump.
   */
  travel(p: Pt, rings: Poly[], len: number) {
    if (!this.pos || this.cur.length === 0) {
      this.cut();
      this.to(p);
      return;
    }
    const a = this.pos;
    const d = dist(a, p);
    if (d < 0.05) return;
    if (d <= len * 1.2) {
      this.runTo(p, len);
      return;
    }
    // prefer travelling along the edge (hidden by the row ends), then straight
    // through the shape, and only jump when neither is possible
    const walk = walkBoundary(a, p, rings);
    if (walk && polyLength(walk) < d * 4 + 15) {
      const rs = resample(walk, len);
      for (let i = 1; i < rs.length; i++) this.to(rs[i]);
      return;
    }
    if (segmentInside(a, p, rings)) {
      this.runTo(p, len);
      return;
    }
    this.cut();
    this.to(p);
  }
  finish(): Block[] {
    this.cut();
    return this.blocks;
  }
}

function segmentInside(a: Pt, b: Pt, rings: Poly[]): boolean {
  const d = dist(a, b);
  const n = Math.max(2, Math.ceil(d / 0.6));
  for (let i = 1; i < n; i++) {
    if (!pointInRings(lerp(a, b, i / n), rings)) return false;
  }
  return true;
}

/** Path along a ring boundary between two points that both lie close to the same ring. */
function walkBoundary(a: Pt, b: Pt, rings: Poly[]): Poly | null {
  let best: Poly | null = null;
  let bestD = 1.5;
  for (const r of rings) {
    if (r.length < 3) continue;
    const na = nearestOnPoly(a, r, true);
    if (na.d > bestD) continue;
    const nb = nearestOnPoly(b, r, true);
    if (nb.d > 1.5) continue;
    const n = r.length;
    const fwd: Poly = [a];
    if (na.i === nb.i && nb.t >= na.t) {
      fwd.push(b);
    } else {
      for (let k = (na.i + 1) % n, guard = 0; guard <= n; k = (k + 1) % n, guard++) {
        fwd.push(r[k]);
        if (k === nb.i) break;
      }
      fwd.push(b);
    }
    const back: Poly = [a];
    if (na.i === nb.i && nb.t <= na.t) {
      back.push(b);
    } else {
      for (let k = na.i, guard = 0; guard <= n; k = (k - 1 + n) % n, guard++) {
        back.push(r[k]);
        if (k === (nb.i + 1) % n) break;
      }
      back.push(b);
    }
    best = polyLength(fwd) <= polyLength(back) ? fwd : back;
    bestD = na.d;
  }
  return best;
}

// ---------------------------------------------------------------------------
// Scanline rows
// ---------------------------------------------------------------------------
interface Seg {
  a: number;
  b: number;
  y: number;
  row: number;
  used: boolean;
}

function rotateRings(rings: Poly[], a: number): Poly[] {
  if (a === 0) return rings;
  return rings.map((r) => r.map((p) => rotatePt(p, a)));
}

function gradientFactor(sp: StitchParams, t: number): number {
  if (sp.gradient <= 0) return 1;
  const g = 4 * sp.gradient;
  switch (sp.gradientProfile) {
    case 'reverse':
      return 1 + g * (1 - t);
    case 'center-dense':
      return 1 + g * Math.abs(2 * t - 1);
    case 'center-open':
      return 1 + g * (1 - Math.abs(2 * t - 1));
    default:
      return 1 + g * t;
  }
}

/** Scans rings (already rotated so that rows are horizontal). */
function scanRows(rings: Poly[], spacing: number, sp?: StitchParams, phase = 0.5): Seg[][] {
  const bb = bboxOfPolys(rings);
  const rows: Seg[][] = [];
  if (!(bb.y1 > bb.y0) || spacing <= 0.01) return rows;
  const h = bb.y1 - bb.y0;
  // collect edges once
  const ex: number[] = [];
  for (const r of rings) {
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      if (r[i].y !== r[j].y) ex.push(r[j].x, r[j].y, r[i].x, r[i].y);
    }
  }
  let y = bb.y0 + spacing * phase;
  let row = 0;
  const xs: number[] = [];
  while (y < bb.y1 && row < 20000) {
    xs.length = 0;
    for (let k = 0; k < ex.length; k += 4) {
      const y1 = ex[k + 1], y2 = ex[k + 3];
      if (y1 <= y !== y2 <= y) xs.push(ex[k] + ((y - y1) * (ex[k + 2] - ex[k])) / (y2 - y1));
    }
    xs.sort((p, q) => p - q);
    const segs: Seg[] = [];
    for (let k = 0; k + 1 < xs.length; k += 2) {
      if (xs[k + 1] - xs[k] > 0.05) segs.push({ a: xs[k], b: xs[k + 1], y, row, used: false });
    }
    rows.push(segs);
    row++;
    y += spacing * (sp ? gradientFactor(sp, (y - bb.y0) / h) : 1);
  }
  return rows;
}

/**
 * Orders row segments into continuous sections (boustrophedon), calling
 * `emit` for each segment and `travel` whenever it has to move to a segment
 * that is not adjacent to the current one.
 */
function sequenceRows(
  rows: Seg[][],
  start: Pt | null,
  emit: (s: Seg, fromLeft: boolean, sectionStart: boolean) => Pt,
  travel: (p: Pt) => void,
) {
  let remaining = 0;
  for (const r of rows) remaining += r.length;
  let pos = start;
  let cur: Seg | null = null;
  let dir = 1;
  let sectionStart = true;
  const pick = (r: number, ref: Seg, px: number): Seg | null => {
    const row = rows[r];
    if (!row) return null;
    let best: Seg | null = null, bd = Infinity;
    for (const s of row) {
      if (s.used || s.a >= ref.b || s.b <= ref.a) continue;
      const d = Math.min(Math.abs(s.a - px), Math.abs(s.b - px));
      if (d < bd) {
        bd = d;
        best = s;
      }
    }
    return best;
  };
  while (remaining > 0) {
    if (!cur) {
      let best: Seg | null = null, bd = Infinity;
      for (const row of rows) {
        for (const s of row) {
          if (s.used) continue;
          if (!pos) {
            best = s;
            bd = 0;
            break;
          }
          const d = Math.min(Math.hypot(s.a - pos.x, s.y - pos.y), Math.hypot(s.b - pos.x, s.y - pos.y));
          if (d < bd) {
            bd = d;
            best = s;
          }
        }
        if (best && !pos) break;
      }
      cur = best!;
      const up = pick(cur.row + 1, cur, cur.a), down = pick(cur.row - 1, cur, cur.a);
      dir = up ? 1 : down ? -1 : 1;
      if (pos) {
        const left = Math.abs(pos.x - cur.a) <= Math.abs(pos.x - cur.b);
        travel({ x: left ? cur.a : cur.b, y: cur.y });
      }
      sectionStart = true;
    }
    const fromLeft: boolean = pos ? Math.abs(pos.x - cur.a) <= Math.abs(pos.x - cur.b) : true;
    pos = emit(cur, fromLeft, sectionStart);
    sectionStart = false;
    cur.used = true;
    remaining--;
    let next = pick(cur.row + dir, cur, pos.x);
    if (!next) {
      next = pick(cur.row - dir, cur, pos.x);
      if (next) dir = -dir;
    }
    cur = next;
  }
}

function tri(x: number): number {
  const f = x - Math.floor(x);
  return f < 0.5 ? f * 2 : 2 - f * 2;
}

function rowPhase(sp: StitchParams, row: number, rnd: () => number): number {
  switch (sp.pattern) {
    case 'brick':
      return (row % 2) * 0.5;
    case 'diagonal':
      return (row * 0.125) % 1;
    case 'chevron':
      return tri(row / 8) * 0.5;
    case 'wave':
      return 0.25 + 0.25 * Math.sin((row * 2 * Math.PI) / 12);
    case 'diamond':
      return tri(row / 6) * 0.5 + (row % 2) * 0.5;
    case 'ripple':
      return 0.5 + 0.45 * Math.sin((row * 2 * Math.PI) / 24);
    case 'random':
      return rnd();
    default:
      return (row * sp.offsetFrac) % 1;
  }
}

interface RowOpts {
  spacing: number;
  len: number;
  angle: number;
  mode: 'tatami' | 'satin';
  pull: number;
  feather: number;
  underlay: boolean;
  phase?: number;
}

/** Row based fill of one polygon (with holes). */
function rowFill(b: Builder, rings: Poly[], sp: StitchParams, o: RowOpts, rnd: () => number) {
  const a = rad(o.angle);
  const rot = rotateRings(rings, -a);
  const rowSpacing = o.mode === 'satin' ? o.spacing / 2 : o.spacing;
  const rows = scanRows(rot, rowSpacing, o.underlay ? undefined : sp, o.phase ?? 0.5);
  const un = (x: number, y: number): Pt => rotatePt({ x, y }, a);
  const start = b.pos && b.cur.length ? rotatePt(b.pos, -a) : b.pos ? rotatePt(b.pos, -a) : null;
  const jitter = o.underlay ? 0 : sp.randomness;
  const ends = (s: Seg): [number, number] => {
    let x0 = s.a - o.pull, x1 = s.b + o.pull;
    if (o.feather > 0) {
      if (sp.featherSide !== 'end') x0 += (rnd() - 0.35) * o.feather;
      if (sp.featherSide !== 'start') x1 -= (rnd() - 0.35) * o.feather;
      if (x1 - x0 < 0.3) {
        const m = (s.a + s.b) / 2;
        x0 = m - 0.15;
        x1 = m + 0.15;
      }
    }
    return [x0, x1];
  };
  const emit = (s: Seg, fromLeft: boolean, sectionStart: boolean): Pt => {
    const [x0, x1] = ends(s);
    const from = fromLeft ? x0 : x1, to = fromLeft ? x1 : x0;
    const dirn = to >= from ? 1 : -1;
    if (o.mode === 'satin') {
      if (sectionStart) b.to(un(from, s.y));
      const w = Math.abs(to - from);
      const max = o.underlay ? 0 : sp.maxStitch;
      if (max > 0 && w > max) {
        const n = Math.ceil(w / max);
        const shift = (s.row % 3) / 3 - 0.33;
        for (let k = 1; k < n; k++) {
          const f = (k + shift * 0.6) / n;
          if (f > 0.08 && f < 0.92) b.to(un(from + (to - from) * f, s.y));
        }
      }
      b.to(un(to + (jitter ? (rnd() - 0.5) * jitter : 0), s.y));
    } else {
      const L = Math.max(0.5, o.len);
      const ph = o.underlay ? (s.row % 2) * 0.5 : rowPhase(sp, s.row, rnd);
      b.to(un(from, s.y));
      const lo = Math.min(from, to), hi = Math.max(from, to);
      const gap = Math.min(L * 0.3, 1.2);
      const k0 = Math.ceil((lo + gap - ph * L) / L), k1 = Math.floor((hi - gap - ph * L) / L);
      if (dirn > 0) {
        for (let k = k0; k <= k1; k++) b.to(un(k * L + ph * L + (jitter ? (rnd() - 0.5) * jitter : 0), s.y + (jitter ? (rnd() - 0.5) * jitter * 0.5 : 0)));
      } else {
        for (let k = k1; k >= k0; k--) b.to(un(k * L + ph * L + (jitter ? (rnd() - 0.5) * jitter : 0), s.y + (jitter ? (rnd() - 0.5) * jitter * 0.5 : 0)));
      }
      b.to(un(to, s.y));
    }
    return { x: to, y: s.y };
  };
  sequenceRows(rows, start, emit, (p) => b.travel(un(p.x, p.y), rings, Math.max(1.5, o.len)));
}

// ---------------------------------------------------------------------------
// Line helpers
// ---------------------------------------------------------------------------

/** Rotates a closed polyline so that it starts at the point nearest to `p`. */
function startNear(poly: Poly, p: Pt | null): Poly {
  if (!p || poly.length < 2) return poly;
  const n = nearestOnPoly(p, poly, true);
  const out: Poly = [n.pt];
  for (let k = 1; k <= poly.length; k++) out.push(poly[(n.i + k) % poly.length]);
  return out; // ends at poly[n.i]; caller closes back to out[0]
}

function runRing(b: Builder, ring: Poly, len: number, rings: Poly[], travelLen: number) {
  const r = startNear(ring, b.pos);
  const pts = resampleKeepCorners([...r, r[0]], len);
  b.travel(pts[0], rings, travelLen);
  for (let i = b.cur.length ? 1 : 0; i < pts.length; i++) b.to(pts[i]);
}

function beanify(pts: Pt[], repeats: number): Pt[] {
  const n = Math.max(1, Math.floor(repeats));
  const extra = Math.floor((n - 1) / 2);
  if (extra <= 0) return pts;
  const out: Pt[] = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    out.push(pts[i]);
    for (let k = 0; k < extra; k++) out.push(pts[i - 1], pts[i]);
  }
  return out;
}

function normalsOf(pts: Pt[], closed: boolean): Pt[] {
  const off = offsetPolyline(pts, 1, closed);
  return off.map((q, i) => {
    const dx = q.x - pts[i].x, dy = q.y - pts[i].y;
    const l = Math.hypot(dx, dy) || 1;
    return { x: dx / l, y: dy / l };
  });
}

// ---------------------------------------------------------------------------
// Satin column between two rails
// ---------------------------------------------------------------------------
interface ColumnInput {
  A: Poly;
  B: Poly;
  /** Corresponding arc-length break points along each rail (optional). */
  marksA?: number[];
  marksB?: number[];
}

function columnMapper(c: ColumnInput) {
  const sa = new ArcSampler(c.A), sb = new ArcSampler(c.B);
  let ta = [0, sa.total], tb = [0, sb.total];
  if (c.marksA && c.marksB && c.marksA.length === c.marksB.length && c.marksA.length >= 2) {
    const cum = (poly: Poly, marks: number[]) => {
      const acc = [0];
      for (let i = 1; i < poly.length; i++) acc.push(acc[i - 1] + dist(poly[i - 1], poly[i]));
      return marks.map((m) => acc[Math.min(m, acc.length - 1)]);
    };
    ta = cum(c.A, c.marksA);
    tb = cum(c.B, c.marksB);
  }
  const cumC = [0];
  for (let j = 1; j < ta.length; j++) cumC.push(cumC[j - 1] + (ta[j] - ta[j - 1] + (tb[j] - tb[j - 1])) / 2);
  const total = cumC[cumC.length - 1];
  const at = (u: number): { a: Pt; b: Pt } => {
    const s = Math.max(0, Math.min(1, u)) * total;
    let j = 0;
    while (j < cumC.length - 2 && cumC[j + 1] < s) j++;
    const l = cumC[j + 1] - cumC[j];
    const t = l < 1e-9 ? 0 : (s - cumC[j]) / l;
    return { a: sa.at(ta[j] + (ta[j + 1] - ta[j]) * t).p, b: sb.at(tb[j] + (tb[j + 1] - tb[j]) * t).p };
  };
  return { at, total };
}

function columnZigzag(b: Builder, m: ReturnType<typeof columnMapper>, spacing: number, opts: { pull: number; inset: number; max: number; shortening: boolean; reverse: boolean; jitter: number; feather: number; rnd: () => number }) {
  const n = Math.max(2, Math.ceil(m.total / (spacing / 2)));
  let prevA: Pt | null = null, prevB: Pt | null = null;
  for (let k = 0; k <= n; k++) {
    const u = opts.reverse ? 1 - k / n : k / n;
    const { a, b: bb } = m.at(u);
    const w = dist(a, bb);
    const dx = w > 1e-9 ? (a.x - bb.x) / w : 0, dy = w > 1e-9 ? (a.y - bb.y) / w : 0;
    const onA = k % 2 === 0;
    let ext = opts.pull - opts.inset;
    if (opts.feather > 0) ext -= opts.rnd() * opts.feather;
    if (opts.jitter > 0) ext += (opts.rnd() - 0.5) * opts.jitter;
    if (opts.shortening) {
      const prev = onA ? prevA : prevB;
      const base = onA ? a : bb;
      if (prev && dist(prev, base) < spacing * 0.55 && (k >> 1) % 2 === 1) ext -= w * 0.3;
    }
    if (ext < -w * 0.45) ext = -w * 0.45;
    const p: Pt = onA ? { x: a.x + dx * ext, y: a.y + dy * ext } : { x: bb.x - dx * ext, y: bb.y - dy * ext };
    if (opts.max > 0 && b.pos && b.cur.length) {
      const d = dist(b.pos, p);
      if (d > opts.max) {
        const parts = Math.ceil(d / opts.max);
        const from = b.pos;
        const shift = ((k % 3) - 1) * 0.2;
        for (let i = 1; i < parts; i++) b.to(lerp(from, p, Math.min(0.92, Math.max(0.08, (i + shift) / parts))));
      }
    }
    b.to(p);
    if (onA) prevA = a;
    else prevB = bb;
  }
}

function columnRun(b: Builder, m: ReturnType<typeof columnMapper>, len: number, frac: number, reverse: boolean) {
  const n = Math.max(1, Math.round(m.total / len));
  for (let k = 0; k <= n; k++) {
    const u = reverse ? 1 - k / n : k / n;
    const { a, b: bb } = m.at(u);
    b.to(lerp(a, bb, frac));
  }
}

function genColumn(b: Builder, c: ColumnInput, sp: StitchParams, rnd: () => number) {
  if (c.A.length < 2 || c.B.length < 2) return;
  const m = columnMapper(c);
  if (m.total < 0.2) return;
  const mid = m.at(0.5);
  const width = dist(mid.a, mid.b) || 1;
  const insetF = Math.min(0.3, sp.underlayInset / width);
  const ul = sp.underlay;
  b.setUnderlay(true);
  const zz = (reverse: boolean, spacing: number) =>
    columnZigzag(b, m, spacing, { pull: 0, inset: Math.min(sp.underlayInset, width * 0.3), max: 0, shortening: false, reverse, jitter: 0, feather: 0, rnd });
  if (ul === 'center') {
    columnRun(b, m, sp.underlayLen, 0.5, false);
    columnRun(b, m, sp.underlayLen, 0.5, true);
  } else if (ul === 'edge') {
    columnRun(b, m, sp.underlayLen, insetF, false);
    columnRun(b, m, sp.underlayLen, 1 - insetF, true);
  } else if (ul === 'zigzag' || ul === 'tatami') {
    zz(false, sp.underlaySpacing * 2);
    zz(true, sp.underlaySpacing * 2);
  } else if (ul === 'double-zigzag') {
    zz(false, sp.underlaySpacing);
    zz(true, sp.underlaySpacing);
  } else if (ul === 'center+zigzag') {
    columnRun(b, m, sp.underlayLen, 0.5, false);
    zz(true, sp.underlaySpacing);
  } else if (ul === 'edge+zigzag' || ul === 'edge+tatami') {
    columnRun(b, m, sp.underlayLen, insetF, false);
    columnRun(b, m, sp.underlayLen, 1 - insetF, true);
    zz(false, sp.underlaySpacing * 2);
    zz(true, sp.underlaySpacing * 2);
  }
  b.setUnderlay(false);
  columnZigzag(b, m, Math.max(0.15, sp.spacing), { pull: sp.pullComp, inset: 0, max: sp.maxStitch, shortening: sp.shortening, reverse: false, jitter: sp.randomness, feather: sp.feather, rnd });
}

// ---------------------------------------------------------------------------
// Outline stitch types
// ---------------------------------------------------------------------------
function orientForJoin(pl: Poly, closed: boolean, hint: Pt | null, join: boolean): Poly {
  if (!join || !hint || pl.length < 2) return closed ? [...pl, pl[0]] : pl;
  if (closed) {
    const r = startNear(pl, hint);
    return [...r, r[0]];
  }
  return dist(hint, pl[pl.length - 1]) < dist(hint, pl[0]) ? pl.slice().reverse() : pl;
}

function genOutlinePath(b: Builder, plIn: Poly, closed: boolean, sp: StitchParams, rnd: () => number) {
  if (plIn.length < 2) return;
  const pl = orientForJoin(plIn, closed, b.pos, sp.closestJoin); // explicit closing point included
  const len = Math.max(0.4, sp.stitchLen);
  b.cut();
  const jit = (p: Pt): Pt => (sp.randomness > 0 ? { x: p.x + (rnd() - 0.5) * sp.randomness, y: p.y + (rnd() - 0.5) * sp.randomness } : p);
  switch (sp.type) {
    case 'run': {
      const pts = resampleKeepCorners(pl, len).map(jit);
      const passes = Math.max(1, Math.floor(sp.repeats));
      for (let k = 0; k < passes; k++) {
        const seq = k % 2 === 0 ? pts : pts.slice().reverse();
        for (let i = k === 0 ? 0 : 1; i < seq.length; i++) b.to(seq[i]);
      }
      break;
    }
    case 'triple':
    case 'sculpture': {
      const pts = resampleKeepCorners(pl, len).map(jit);
      b.line(beanify(pts, Math.max(3, sp.repeats | 1)));
      break;
    }
    case 'backstitch': {
      const pts = resampleKeepCorners(pl, len).map(jit);
      b.to(pts[0]);
      if (pts.length > 1) b.to(pts[1]);
      for (let i = 2; i < pts.length; i++) {
        b.to(pts[i]);
        b.to(pts[i - 1]);
      }
      b.to(pts[pts.length - 1]);
      break;
    }
    case 'stem': {
      const pts = resample(pl, len);
      const nr = normalsOf(pts, false);
      const w = sp.width / 2;
      for (let i = 0; i < pts.length - 1; i++) {
        const j = Math.min(pts.length - 1, i + 2);
        b.to({ x: pts[i].x - nr[i].x * w, y: pts[i].y - nr[i].y * w });
        b.to({ x: pts[j].x + nr[j].x * w, y: pts[j].y + nr[j].y * w });
      }
      break;
    }
    case 'zigzag': {
      const pts = resample(pl, Math.max(0.3, sp.spacing) / 2);
      const nr = normalsOf(pts, false);
      const w = sp.width / 2;
      pts.forEach((p, i) => {
        const s = i % 2 === 0 ? w : -w;
        b.to({ x: p.x + nr[i].x * s, y: p.y + nr[i].y * s });
      });
      break;
    }
    case 'estitch': {
      const pts = resample(pl, Math.max(0.8, sp.spacing));
      const nr = normalsOf(pts, false);
      pts.forEach((p, i) => {
        b.to(p);
        b.to({ x: p.x + nr[i].x * sp.width, y: p.y + nr[i].y * sp.width });
        b.to(p);
      });
      break;
    }
    case 'satinline': {
      const c = resample(pl, 0.5);
      const A = offsetPolyline(c, sp.width / 2, false), B = offsetPolyline(c, -sp.width / 2, false);
      genColumn(b, { A, B }, sp, rnd);
      break;
    }
    case 'motifrun': {
      const m = motifById(sp.motif);
      const s = new ArcSampler(pl);
      const size = Math.max(1, sp.motifSize);
      const gap = Math.max(0, sp.spacing > 0.6 ? sp.spacing - 0.4 : 0); // extra gap between motifs
      const n = Math.max(1, Math.round(s.total / (size + gap)));
      const cell = s.total / n;
      const h = size;
      for (let k = 0; k < n; k++) {
        for (const [u, v] of m.pts) {
          const q = s.at((k + u) * cell);
          b.to({ x: q.p.x - q.ty * v * h, y: q.p.y + q.tx * v * h });
        }
      }
      break;
    }
    case 'applique': {
      // 1. placement line, STOP, 2. tack-down, STOP, 3. cover stitch
      const pts = resampleKeepCorners(pl, len);
      b.line(pts);
      b.stopNext = true;
      b.cut();
      b.line(pts);
      b.stopNext = true;
      b.cut();
      const c = resample(pl, 0.5);
      const A = offsetPolyline(c, sp.width / 2, false), B = offsetPolyline(c, -sp.width / 2, false);
      genColumn(b, { A, B }, { ...sp, underlay: 'none' }, rnd);
      break;
    }
  }
  b.cut();
}

// ---------------------------------------------------------------------------
// Fill stitch types
// ---------------------------------------------------------------------------
function fillUnderlay(b: Builder, ex: ExPoly, sp: StitchParams, rnd: () => number) {
  const ul = sp.underlay;
  if (ul === 'none' || ul === 'center') return;
  const inner = offsetRings(exRings(ex), -Math.max(0.1, sp.underlayInset));
  if (!inner.length) return;
  const rings = exRings(ex);
  b.setUnderlay(true);
  const all: Poly[] = [];
  for (const e of inner) all.push(...exRings(e));
  if (ul.startsWith('edge')) {
    for (const r of all) runRing(b, r, sp.underlayLen, rings, sp.underlayLen);
  }
  const satinTop = sp.type === 'satin' || sp.type === 'zigzagfill';
  if (ul.endsWith('tatami')) {
    rowFill(b, all, sp, { spacing: sp.underlaySpacing, len: sp.underlayLen, angle: sp.angle + (satinTop ? 0 : 90), mode: 'tatami', pull: 0, feather: 0, underlay: true }, rnd);
  } else if (ul.endsWith('zigzag')) {
    rowFill(b, all, sp, { spacing: sp.underlaySpacing * 2, len: sp.underlayLen, angle: sp.angle, mode: 'satin', pull: 0, feather: 0, underlay: true }, rnd);
    if (ul === 'double-zigzag') rowFill(b, all, sp, { spacing: sp.underlaySpacing * 2, len: sp.underlayLen, angle: sp.angle + 12, mode: 'satin', pull: 0, feather: 0, underlay: true, phase: 0.25 }, rnd);
  }
  b.setUnderlay(false);
}

function genContour(b: Builder, ex: ExPoly, sp: StitchParams, spiral: boolean) {
  const rings = exRings(ex);
  const step = Math.max(0.25, sp.spacing);
  const levels: ExPoly[][] = [];
  for (let k = 0; k < 600; k++) {
    const lv = offsetRings(rings, -(step / 2 + k * step));
    if (!lv.length) break;
    levels.push(lv);
  }
  const simple = (lv: ExPoly[] | undefined) => !!lv && lv.length === 1 && lv[0].holes.length === 0;
  for (let k = 0; k < levels.length; k++) {
    const lv = levels[k];
    if (spiral && simple(lv) && simple(levels[k + 1])) {
      const r = startNear(lv[0].outer, b.pos);
      const pts = resample([...r, r[0]], Math.max(0.6, sp.stitchLen));
      const inner = levels[k + 1][0].outer;
      b.travel(pts[0], rings, sp.stitchLen);
      for (let i = 1; i < pts.length; i++) {
        const t = i / (pts.length - 1);
        b.to(lerp(pts[i], nearestOnPoly(pts[i], inner, true).pt, t));
      }
      continue;
    }
    // nearest-first over the rings of this level
    const todo: Poly[] = [];
    for (const e of lv) todo.push(...exRings(e));
    while (todo.length) {
      let bi = 0, bd = Infinity;
      if (b.pos) {
        todo.forEach((r, i) => {
          const d = nearestOnPoly(b.pos!, r, true).d;
          if (d < bd) {
            bd = d;
            bi = i;
          }
        });
      }
      const r = todo.splice(bi, 1)[0];
      if (r.length >= 3 && Math.abs(polyArea(r)) > 0.05) runRing(b, r, Math.max(0.6, sp.stitchLen), rings, sp.stitchLen);
    }
  }
}

function genRadial(b: Builder, ex: ExPoly, sp: StitchParams, rnd: () => number) {
  const rings = exRings(ex);
  let c = polyCentroid(ex.outer);
  if (!pointInRings(c, rings)) {
    const bb = bboxOfPolys([ex.outer]);
    c = { x: (bb.x0 + bb.x1) / 2, y: (bb.y0 + bb.y1) / 2 };
  }
  const centreInside = pointInRings(c, rings);
  /** Stitched span [from, to] along the ray at angle th. */
  const reach = (th: number): [number, number] => {
    const dx = Math.cos(th), dy = Math.sin(th);
    const ts: number[] = [];
    for (const r of rings) {
      for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
        const ax = r[j].x - c.x, ay = r[j].y - c.y, ex2 = r[i].x - r[j].x, ey = r[i].y - r[j].y;
        const den = dx * ey - dy * ex2;
        if (Math.abs(den) < 1e-12) continue;
        const t = (ax * ey - ay * ex2) / den;
        const u = (ax * dy - ay * dx) / den;
        if (t > 1e-6 && u >= 0 && u < 1) ts.push(t);
      }
    }
    ts.sort((p, q) => p - q);
    if (centreInside) return ts.length ? [0, ts[0]] : [0, 0];
    return ts.length >= 2 ? [ts[0], ts[1]] : [0, 0];
  };
  const a0 = rad(sp.angle);
  let th = a0, k = 0;
  const hole = 0.5;
  b.cut();
  while (th < a0 + Math.PI * 2 && k < 40000) {
    const [r0, r] = reach(th);
    if (r - r0 > hole + 0.3) {
      const span = r - r0;
      const inner = r0 > 0 ? r0 - sp.pullComp + (k % 2 ? 0 : Math.min(span * 0.15, 0.8)) : Math.max(hole, span * [0.12, 0.45, 0.25, 0.6][k % 4]);
      const ro = r + sp.pullComp - (sp.feather > 0 ? rnd() * sp.feather : 0);
      const po = { x: c.x + Math.cos(th) * ro, y: c.y + Math.sin(th) * ro };
      if (sp.maxStitch > 0 && b.pos && b.cur.length && dist(b.pos, po) > sp.maxStitch) {
        const from = b.pos, n = Math.ceil(dist(from, po) / sp.maxStitch);
        for (let i = 1; i < n; i++) b.to(lerp(from, po, (i + ((k % 3) - 1) * 0.2) / n));
      }
      b.to(po);
      const th2 = th + Math.max(0.15, sp.spacing) / Math.max(r, 1) / 2;
      const pi = { x: c.x + Math.cos(th2) * inner, y: c.y + Math.sin(th2) * inner };
      if (sp.maxStitch > 0 && dist(po, pi) > sp.maxStitch) {
        const n = Math.ceil(dist(po, pi) / sp.maxStitch);
        for (let i = 1; i < n; i++) b.to(lerp(po, pi, (i + ((k % 3) - 1) * 0.2) / n));
      }
      b.to(pi);
    }
    th += Math.max(0.15, sp.spacing) / Math.max(r, 1);
    k++;
  }
}

function genStipple(b: Builder, ex: ExPoly, sp: StitchParams, rnd: () => number) {
  const rings = exRings(ex);
  const inner = offsetRings(rings, -Math.max(0.2, sp.spacing * 0.2));
  const test: Poly[] = [];
  for (const e of inner) test.push(...exRings(e));
  if (!test.length) return;
  const S = Math.max(1, sp.spacing) * 2; // coarse cell
  const bb = bboxOfPolys(test);
  const nx = Math.max(1, Math.ceil((bb.x1 - bb.x0) / S)), ny = Math.max(1, Math.ceil((bb.y1 - bb.y0) / S));
  if (nx * ny > 400000) return;
  const ox = bb.x0 + (bb.x1 - bb.x0 - nx * S) / 2, oy = bb.y0 + (bb.y1 - bb.y0 - ny * S) / 2;
  const inside = new Uint8Array(nx * ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) if (pointInRings({ x: ox + (i + 0.5) * S, y: oy + (j + 0.5) * S }, test)) inside[j * nx + i] = 1;
  // edges bitmask per cell: 1 up, 2 right, 4 down, 8 left
  const edges = new Uint8Array(nx * ny);
  const comp = new Int32Array(nx * ny).fill(-1);
  const DX = [0, 1, 0, -1], DY = [-1, 0, 1, 0], BIT = [1, 2, 4, 8], OPP = [4, 8, 1, 2];
  let nc = 0;
  const seeds: number[] = [];
  for (let s = 0; s < nx * ny; s++) {
    if (!inside[s] || comp[s] >= 0) continue;
    seeds.push(s);
    comp[s] = nc;
    const stack = [s];
    while (stack.length) {
      const cur = stack[stack.length - 1];
      const cx = cur % nx, cy = (cur / nx) | 0;
      const dirs = [0, 1, 2, 3].sort(() => rnd() - 0.5);
      let moved = false;
      for (const d of dirs) {
        const x = cx + DX[d], y = cy + DY[d];
        if (x < 0 || y < 0 || x >= nx || y >= ny) continue;
        const nb = y * nx + x;
        if (!inside[nb] || comp[nb] >= 0) continue;
        comp[nb] = nc;
        edges[cur] |= BIT[d];
        edges[nb] |= OPP[d];
        stack.push(nb);
        moved = true;
        break;
      }
      if (!moved) stack.pop();
    }
    nc++;
  }
  // sub-cell centres: 0 TL, 1 TR, 2 BR, 3 BL
  const SX = [0.25, 0.75, 0.75, 0.25], SY = [0.25, 0.25, 0.75, 0.75];
  const loops: Poly[] = [];
  for (const s of seeds) {
    const loop: Poly = [];
    let cell = s, sub = 0, guard = 0;
    do {
      const cx = cell % nx, cy = (cell / nx) | 0;
      loop.push({ x: ox + (cx + SX[sub]) * S, y: oy + (cy + SY[sub]) * S });
      // sub k looks towards direction k (TL->up, TR->right, BR->down, BL->left)
      if (edges[cell] & BIT[sub]) {
        cell = (cy + DY[sub]) * nx + cx + DX[sub];
        sub = (sub + 3) % 4;
      } else {
        sub = (sub + 1) % 4;
      }
    } while ((cell !== s || sub !== 0) && ++guard < nx * ny * 8);
    if (loop.length >= 4) loops.push(loop);
  }
  while (loops.length) {
    let bi = 0, bd = Infinity;
    if (b.pos) {
      loops.forEach((l, i) => {
        const d = nearestOnPoly(b.pos!, l, true).d;
        if (d < bd) {
          bd = d;
          bi = i;
        }
      });
    }
    const l = chaikin(loops.splice(bi, 1)[0], 2, true);
    runRing(b, l, Math.max(0.8, sp.stitchLen), rings, sp.stitchLen);
  }
}

function genCross(b: Builder, ex: ExPoly, sp: StitchParams) {
  const rings = exRings(ex);
  const a = rad(sp.angle);
  const rot = rotateRings(rings, -a);
  const c = Math.max(1, sp.motifSize);
  const bb = bboxOfPolys(rot);
  // grid aligned to the design origin so neighbouring objects line up
  const i0 = Math.floor(bb.x0 / c), i1 = Math.ceil(bb.x1 / c), j0 = Math.floor(bb.y0 / c), j1 = Math.ceil(bb.y1 / c);
  const un = (x: number, y: number): Pt => rotatePt({ x, y }, a);
  const passes = Math.max(1, Math.floor(sp.repeats));
  for (let j = j0; j < j1; j++) {
    let run: number[] = [];
    const flush = () => {
      if (!run.length) return;
      const x0 = run[0] * c, n = run.length, y = j * c;
      b.travel(un(x0, y), rings, 2);
      for (let pass = 0; pass < passes; pass++) {
        for (let k = pass === 0 && b.cur.length ? 1 : 0; k <= n; k++) b.to(un(x0 + k * c, k % 2 ? y + c : y));
        b.to(un(x0 + n * c, n % 2 ? y : y + c));
        for (let k = n - 1; k >= 0; k--) b.to(un(x0 + k * c, k % 2 ? y : y + c));
        b.to(un(x0, y));
      }
      run = [];
    };
    for (let i = i0; i < i1; i++) {
      if (pointInRings({ x: (i + 0.5) * c, y: (j + 0.5) * c }, rot)) run.push(i);
      else flush();
    }
    flush();
  }
}

function genMotifFill(b: Builder, ex: ExPoly, sp: StitchParams) {
  const rings = exRings(ex);
  const a = rad(sp.angle);
  const rot = rotateRings(rings, -a);
  const size = Math.max(1.5, sp.motifSize);
  const m = motifById(sp.motif);
  const rows = scanRows(rot, size + Math.max(0, sp.spacing - 0.4));
  const un = (x: number, y: number): Pt => rotatePt({ x, y }, a);
  const start = b.pos ? rotatePt(b.pos, -a) : null;
  sequenceRows(
    rows,
    start,
    (s, fromLeft) => {
      const n = Math.floor((s.b - s.a) / size);
      if (n < 1) return { x: fromLeft ? s.a : s.b, y: s.y };
      const margin = (s.b - s.a - n * size) / 2;
      const x0 = s.a + margin;
      const stagger = 0;
      if (fromLeft) {
        for (let k = 0; k < n; k++) for (const [u, v] of m.pts) b.to(un(x0 + stagger + (k + u) * size, s.y + v * size));
        return { x: x0 + n * size, y: s.y };
      }
      for (let k = n - 1; k >= 0; k--) for (let q = m.pts.length - 1; q >= 0; q--) b.to(un(x0 + (k + m.pts[q][0]) * size, s.y + m.pts[q][1] * size));
      return { x: x0, y: s.y };
    },
    (p) => b.travel(un(p.x, p.y), rings, 2.5),
  );
}

function genFillEx(b: Builder, ex: ExPoly, sp: StitchParams, rnd: () => number) {
  const rings = exRings(ex);
  switch (sp.type) {
    case 'tatami':
    case 'trapunto':
      fillUnderlay(b, ex, sp, rnd);
      rowFill(b, rings, sp, { spacing: Math.max(0.15, sp.spacing), len: sp.stitchLen, angle: sp.angle, mode: 'tatami', pull: sp.pullComp, feather: sp.feather, underlay: false }, rnd);
      break;
    case 'satin':
    case 'zigzagfill':
      fillUnderlay(b, ex, sp, rnd);
      rowFill(b, rings, sp, { spacing: Math.max(0.15, sp.spacing), len: sp.stitchLen, angle: sp.angle, mode: 'satin', pull: sp.pullComp, feather: sp.feather, underlay: false }, rnd);
      break;
    case 'contour':
      genContour(b, ex, sp, false);
      break;
    case 'spiral':
      genContour(b, ex, sp, true);
      break;
    case 'radial':
      fillUnderlay(b, ex, { ...sp, underlay: sp.underlay.startsWith('edge') ? 'edge' : 'none' }, rnd);
      genRadial(b, ex, sp, rnd);
      break;
    case 'stipple':
      genStipple(b, ex, sp, rnd);
      break;
    case 'cross':
      genCross(b, ex, sp);
      break;
    case 'motiffill':
      genMotifFill(b, ex, sp);
      break;
  }
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/** Flattened rings of an object, with the optional shape offset applied. */
export function objectRings(obj: EmbObject): Poly[] {
  let rings = obj.paths.filter((p) => p.nodes.length >= 3).map((p) => flattenPath({ ...p, closed: true }));
  if (obj.sp.inset) {
    const off = offsetRings(rings, obj.sp.inset);
    rings = [];
    for (const e of off) rings.push(...exRings(e));
  }
  return rings;
}

export function generateObject(obj: EmbObject, hint: Pt | null): Block[] {
  const blocks = generateMain(obj, hint);
  const st = obj.stroke;
  if (st && st.sp.type !== 'none' && obj.kind === 'shape') {
    let pos = hint;
    for (const b of blocks) if (b.pts.length) pos = b.pts[b.pts.length - 1];
    const sb = generateMain({ ...obj, sp: st.sp, stroke: undefined, id: obj.id + 500009 }, pos);
    for (const b of sb) b.stroke = true;
    blocks.push(...sb);
  }
  return blocks;
}

function generateMain(obj: EmbObject, hint: Pt | null): Block[] {
  const sp = obj.sp;
  const rnd = prng(obj.id * 7919 + 13);
  const start = sp.closestJoin ? hint : null;
  const b = new Builder(start);
  if (sp.type === 'none') return [];

  if (obj.kind === 'manual' || sp.type === 'manual') {
    return obj.paths.map((p) => ({ pts: p.nodes.map(({ x, y }) => ({ x, y })), travelBefore: p.travelBefore }));
  }

  if (obj.kind === 'column' || sp.type === 'column') {
    if (obj.paths.length >= 2) {
      const mA: number[] = [], mB: number[] = [];
      const A = flattenPath(obj.paths[0], 0.35, mA), B = flattenPath(obj.paths[1], 0.35, mB);
      let input: ColumnInput = { A, B, marksA: mA, marksB: mB };
      if (start && A.length && dist(start, A[A.length - 1]) + 1 < dist(start, A[0])) {
        const rev = (m: number[], n: number) => m.map((v) => n - 1 - v).reverse();
        input = { A: A.slice().reverse(), B: B.slice().reverse(), marksA: rev(mA, A.length), marksB: rev(mB, B.length) };
      }
      genColumn(b, input, { ...sp, type: 'column' }, rnd);
    }
    return b.finish();
  }

  if (isFillType(sp.type)) {
    const exs = toExPolys(objectRings(obj), obj.kind === 'text' ? 'nonzero' : 'evenodd');
    // nearest-first ordering of the separate regions
    let pos = start;
    const todo = exs.filter((e) => Math.abs(polyArea(e.outer)) > 0.2);
    if (obj.kind === 'text') {
      // keep reading order for lettering
      todo.sort((p, q) => bboxOfPolys([p.outer]).x0 - bboxOfPolys([q.outer]).x0);
    }
    while (todo.length) {
      let bi = 0;
      if (pos && obj.kind !== 'text') {
        let bd = Infinity;
        todo.forEach((e, i) => {
          const d = nearestOnPoly(pos!, e.outer, true).d;
          if (d < bd) {
            bd = d;
            bi = i;
          }
        });
      }
      const ex = todo.splice(bi, 1)[0];
      b.cut();
      if (obj.kind === 'text') b.pos = pos ?? null;
      genFillEx(b, ex, sp, rnd);
      pos = b.pos;
    }
    return b.finish();
  }

  // outline types: every path is stitched on its own
  for (const p of obj.paths) {
    if (p.nodes.length < 2) continue;
    genOutlinePath(b, flattenPath(p), p.closed, sp, rnd);
  }
  return b.finish();
}
