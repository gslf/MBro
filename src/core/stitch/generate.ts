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
import { EmbObject, StitchParams, fillRule, isFillType, isRun } from '../model';
import { motifById } from './motifs';
import { Router } from './route';

/** A travel run longer than this (mm) costs more than a trim. */
const MAX_TRAVEL = 150;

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
  /** Where the needle should preferably end up (the entry of the next object). */
  exitHint: Pt | null = null;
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
    // through the shape, then around the holes; only jump when the two points
    // are not connected through the shape at all
    const walk = walkBoundary(a, p, rings);
    const walkLen = walk ? polyLength(walk) : Infinity;
    const straight = segmentInside(a, p, rings);
    const run = (path: Poly) => {
      const rs = resampleKeepCorners(path, len);
      for (let i = 1; i < rs.length; i++) this.to(rs[i]);
    };
    if (this.underlay) {
      // underlay is covered completely: the shortest inside path wins
      if (straight) return this.runTo(p, len);
      const route = this.router(rings).path(a, p);
      const routeLen = route ? polyLength(route) : Infinity;
      if (Math.min(routeLen, walkLen) <= MAX_TRAVEL) return run(routeLen <= walkLen ? route! : walk!);
    } else {
      if (walk && walkLen < d * 4 + 15) return run(walk);
      if (straight) return this.runTo(p, len);
      // around the holes, over ground that is still to be stitched when that is not much longer
      const router = this.router(rings);
      const direct = router.path(a, p);
      const directLen = direct ? polyLength(direct) : Infinity;
      const hidden = directLen <= MAX_TRAVEL ? router.path(a, p, true) : null;
      if (hidden && polyLength(hidden) <= Math.min(MAX_TRAVEL, directLen * 1.5 + 5)) return run(hidden);
      if (directLen <= MAX_TRAVEL) return run(direct!);
      if (walkLen <= MAX_TRAVEL) return run(walk!);
    }
    this.cut();
    this.to(p);
  }
  private routers = new Map<Poly[], Router>();
  private stitched: number[] = [];
  private stitchedDone = new Map<Router, number>();
  /** Remembers a cover stitch, so that later travel runs can avoid stitched ground. */
  covered(a: Pt, b: Pt) {
    this.stitched.push(a.x, a.y, b.x, b.y);
  }
  /** Lazily built path finder of a shape; one per ring set. */
  router(rings: Poly[]): Router {
    let r = this.routers.get(rings);
    if (!r) this.routers.set(rings, (r = new Router(rings)));
    const s = this.stitched;
    for (let k = this.stitchedDone.get(r) ?? 0; k < s.length; k += 4) r.cover(s[k], s[k + 1], s[k + 2], s[k + 3]);
    this.stitchedDone.set(r, s.length);
    return r;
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
 * Travel inside an object is hidden under its own stitches, the connector to
 * the next object is not (and becomes a trim when it is long): finishing near
 * the next object is worth more than the same distance inside.
 */
const END_WEIGHT = 2.5;

/** Distance matrix (row-major) between the given points, or null to use straight distances. */
type Metric = (pts: Pt[]) => Float64Array | null;

/** A run of rows that can be stitched back and forth without leaving the shape. */
interface Section {
  segs: Seg[];
  /** The four corners: first row left / right, last row left / right. */
  corners: Pt[];
  /** Entry and exit corner of the four ways to stitch it: bit 0 = start at the last row, bit 1 = start at the right end. */
  entry: number[];
  exit: number[];
}

/** Splits the rows into sections: chains of segments with exactly one neighbour above and below. */
function buildSections(rows: Seg[][]): Section[] {
  const up = new Map<Seg, Seg[]>(), down = new Map<Seg, Seg[]>();
  for (const row of rows) for (const s of row) {
    up.set(s, []);
    down.set(s, []);
  }
  for (let r = 0; r + 1 < rows.length; r++) {
    for (const s of rows[r]) {
      for (const t of rows[r + 1]) {
        if (t.a >= s.b || t.b <= s.a) continue;
        up.get(s)!.push(t);
        down.get(t)!.push(s);
      }
    }
  }
  const single = (s: Seg): Seg | null => {
    const u = up.get(s)!;
    return u.length === 1 && down.get(u[0])!.length === 1 ? u[0] : null;
  };
  const out: Section[] = [];
  for (const row of rows) {
    for (const s of row) {
      const d = down.get(s)!;
      if (d.length === 1 && single(d[0]) === s) continue; // continues a section from below
      const segs: Seg[] = [];
      for (let c: Seg | null = s; c; c = single(c)) segs.push(c);
      const f = segs[0], l = segs[segs.length - 1];
      const flip = segs.length % 2 === 1;
      const entry: number[] = [], exit: number[] = [];
      const corners: Pt[] = [{ x: f.a, y: f.y }, { x: f.b, y: f.y }, { x: l.a, y: l.y }, { x: l.b, y: l.y }];
      for (let v = 0; v < 4; v++) {
        const top = (v & 1) === 1, right = (v & 2) === 2;
        entry.push((top ? 2 : 0) + (right ? 1 : 0));
        // the needle alternates sides, so the exit side follows from the row count
        const exitRight = flip ? !right : right;
        exit.push((top ? 0 : 2) + (exitRight ? 1 : 0));
      }
      out.push({ segs, corners, entry, exit });
    }
  }
  return out;
}

/**
 * Chooses the order of the sections and the way each one is stitched so that
 * the travel between them is as short as possible (open travelling-salesman
 * tour: nearest neighbour, then or-opt / 2-opt moves, the four directions per
 * section solved exactly for every candidate order).
 */
function planSections(secs: Section[], start: Pt | null, end: Pt | null, metric?: Metric): { sec: Section; v: number }[] {
  const n = secs.length;
  if (!n) return [];
  // points: four corners per section, then the start and the end
  const pts: Pt[] = [];
  for (const s of secs) pts.push(...s.corners);
  const S = start ? pts.push(start) - 1 : -1;
  const E = end ? pts.push(end) - 1 : -1;
  const N = pts.length;
  let m: Float64Array | null = (metric && n > 1 && metric(pts)) || null;
  if (!m && N <= 1600) {
    m = new Float64Array(N * N);
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) m[i * N + j] = Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y);
  }
  const d: (i: number, j: number) => number = m ? (i, j) => m![i * N + j] : (i, j) => Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y);
  const en = (i: number, v: number) => 4 * i + secs[i].entry[v];
  const ex = (i: number, v: number) => 4 * i + secs[i].exit[v];
  const dp = new Float64Array(4), nx = new Float64Array(4);
  const cost = (order: number[]): number => {
    for (let v = 0; v < 4; v++) dp[v] = S >= 0 ? d(S, en(order[0], v)) : 0;
    for (let i = 1; i < order.length; i++) {
      const p = order[i - 1], c = order[i];
      for (let w = 0; w < 4; w++) {
        const target = en(c, w);
        let best = Infinity;
        for (let v = 0; v < 4; v++) {
          const t = dp[v] + d(ex(p, v), target);
          if (t < best) best = t;
        }
        nx[w] = best;
      }
      dp.set(nx);
    }
    const l = order[order.length - 1];
    let best = Infinity;
    for (let v = 0; v < 4; v++) best = Math.min(best, dp[v] + (E >= 0 ? END_WEIGHT * d(ex(l, v), E) : 0));
    return best;
  };
  // nearest neighbour start
  let order: number[] = [];
  const left = new Set<number>(secs.map((_, i) => i));
  let pos = S;
  while (left.size) {
    let bi = -1, bd = Infinity, bv = 0;
    for (const i of left) {
      for (let v = 0; v < 4; v++) {
        const t = pos >= 0 ? d(pos, en(i, v)) : -secs[i].segs.length; // no start: begin with the largest section
        if (t < bd) {
          bd = t;
          bi = i;
          bv = v;
        }
      }
    }
    order.push(bi);
    left.delete(bi);
    pos = ex(bi, bv);
  }
  if (n > 2) {
    let best = cost(order);
    let budget = Math.floor(4e6 / (n * 16));
    let improved = true;
    while (improved && budget > 0) {
      improved = false;
      // or-opt: move a chain of 1..3 sections elsewhere, optionally reversed
      for (let len = 1; len <= 3 && budget > 0; len++) {
        for (let i = 0; i + len <= n && budget > 0; i++) {
          const chain = order.slice(i, i + len);
          const rest = [...order.slice(0, i), ...order.slice(i + len)];
          for (let j = 0; j <= rest.length && budget > 0; j++) {
            if (j === i) continue;
            for (const ch of len > 1 ? [chain, chain.slice().reverse()] : [chain]) {
              const cand = [...rest.slice(0, j), ...ch, ...rest.slice(j)];
              budget--;
              const c = cost(cand);
              if (c < best - 1e-6) {
                best = c;
                order = cand;
                improved = true;
              }
            }
            if (improved) break;
          }
          if (improved) break;
        }
        if (improved) break;
      }
      if (improved) continue;
      // 2-opt: reverse a stretch of the tour
      for (let i = 0; i < n - 1 && budget > 0 && !improved; i++) {
        for (let j = i + 1; j < n && budget > 0; j++) {
          const cand = [...order.slice(0, i), ...order.slice(i, j + 1).reverse(), ...order.slice(j + 1)];
          budget--;
          const c = cost(cand);
          if (c < best - 1e-6) {
            best = c;
            order = cand;
            improved = true;
            break;
          }
        }
      }
    }
  }
  // exact directions for the final order (dynamic programme with back-tracking)
  const back: number[][] = [];
  const cur = [0, 0, 0, 0].map((_, v) => (S >= 0 ? d(S, en(order[0], v)) : 0));
  for (let i = 1; i < n; i++) {
    const p = order[i - 1], c = order[i];
    const nextCost = [0, 0, 0, 0], from = [0, 0, 0, 0];
    for (let w = 0; w < 4; w++) {
      let lo = Infinity;
      for (let v = 0; v < 4; v++) {
        const t = cur[v] + d(ex(p, v), en(c, w));
        if (t < lo) {
          lo = t;
          from[w] = v;
        }
      }
      nextCost[w] = lo;
    }
    back.push(from);
    for (let w = 0; w < 4; w++) cur[w] = nextCost[w];
  }
  let v = 0, lo = Infinity;
  for (let w = 0; w < 4; w++) {
    const t = cur[w] + (E >= 0 ? END_WEIGHT * d(ex(order[n - 1], w), E) : 0);
    if (t < lo) {
      lo = t;
      v = w;
    }
  }
  const vs = new Array<number>(n);
  for (let i = n - 1; i >= 0; i--) {
    vs[i] = v;
    if (i > 0) v = back[i - 1][v];
  }
  return order.map((o, i) => ({ sec: secs[o], v: vs[i] }));
}

/**
 * Stitches the row segments section by section (boustrophedon inside a
 * section), calling `emit` for each segment and `travel` to reach the next
 * section. `end` is where the needle should preferably finish.
 */
function sequenceRows(
  rows: Seg[][],
  start: Pt | null,
  emit: (s: Seg, fromLeft: boolean, sectionStart: boolean) => Pt,
  travel: (p: Pt) => void,
  end: Pt | null = null,
  metric?: Metric,
) {
  let pos = start;
  for (const { sec, v } of planSections(buildSections(rows), start, end, metric)) {
    const segs = v & 1 ? sec.segs.slice().reverse() : sec.segs;
    if (pos) travel(sec.corners[sec.entry[v]]);
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      const fromLeft: boolean = i === 0 ? (v & 2) === 0 : Math.abs(pos!.x - s.a) <= Math.abs(pos!.x - s.b);
      pos = emit(s, fromLeft, i === 0);
      s.used = true;
    }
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
  /** Shape that travel runs may use; defaults to the rings being filled. */
  travelRings?: Poly[];
  /** Row segments shorter than this are left out (mm). */
  minSeg?: number;
}

/** Row based fill of one polygon (with holes). */
function rowFill(b: Builder, rings: Poly[], sp: StitchParams, o: RowOpts, rnd: () => number) {
  const a = rad(o.angle);
  const rot = rotateRings(rings, -a);
  const rowSpacing = o.mode === 'satin' ? o.spacing / 2 : o.spacing;
  const rows = scanRows(rot, rowSpacing, o.underlay ? undefined : sp, o.phase ?? 0.5);
  if (o.minSeg) for (let r = 0; r < rows.length; r++) rows[r] = rows[r].filter((s) => s.b - s.a >= o.minSeg!);
  const travelRings = o.travelRings ?? rings;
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
    if (!o.underlay) b.covered(un(s.a, s.y), un(s.b, s.y));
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
  // plan with real walking distances while that stays cheap; a missing connection costs a trim
  const metric: Metric = (pts) => {
    const router = b.router(travelRings);
    return router.cells * pts.length <= 2e7 ? router.distances(pts.map((p) => un(p.x, p.y)), 60) : null;
  };
  // the cover stitches are what the object ends with: finish them near the next object
  const end = !o.underlay && b.exitHint ? rotatePt(b.exitHint, -a) : null;
  sequenceRows(rows, start, emit, (p) => b.travel(un(p.x, p.y), travelRings, Math.max(1.5, o.len)), end, metric);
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
function fillUnderlay(b: Builder, ex: ExPoly, sp: StitchParams, rnd: () => number, rings: Poly[] = exRings(ex)) {
  const ul = sp.underlay;
  if (ul === 'none' || ul === 'center') return;
  const inner = offsetRings(exRings(ex), -Math.max(0.1, sp.underlayInset));
  if (!inner.length) return;
  b.setUnderlay(true);
  // Narrow shapes break up into many islands when inset. The slivers anchor
  // nothing and only cost travel, so they are left out.
  const minArea = Math.max(0.6, sp.underlayLen * 0.3);
  const all: Poly[] = [];
  for (const e of inner) if (Math.abs(polyArea(e.outer)) >= minArea) all.push(e.outer, ...e.holes.filter((h) => h.length >= 3));
  if (!all.length) {
    b.setUnderlay(false);
    return;
  }
  if (ul.startsWith('edge')) {
    // one continuous run: always continue with the ring that is nearest along
    // the inside of the shape, walking there under the stitches to come
    const todo = all.slice();
    while (todo.length) {
      let bi = 0;
      const pos = b.pos;
      if (pos && b.cur.length && todo.length > 1) {
        const near = todo.map((r, i) => ({ i, n: nearestOnPoly(pos, r, true) })).sort((p, q) => p.n.d - q.n.d).slice(0, 3);
        bi = near[0].i;
        if (near[1] && near[1].n.d < near[0].n.d * 3 + 4) {
          const router = b.router(rings);
          let bd = Infinity;
          for (const c of near) {
            const path = segmentInside(pos, c.n.pt, rings) ? [pos, c.n.pt] : router.path(pos, c.n.pt);
            const d = path ? polyLength(path) : c.n.d + 1000;
            if (d < bd) {
              bd = d;
              bi = c.i;
            }
          }
        }
      } else if (pos && todo.length > 1) {
        let bd = Infinity;
        todo.forEach((r, i) => {
          const d = nearestOnPoly(pos, r, true).d;
          if (d < bd) {
            bd = d;
            bi = i;
          }
        });
      }
      runRing(b, todo.splice(bi, 1)[0], sp.underlayLen, rings, sp.underlayLen);
    }
  }
  const satinTop = sp.type === 'satin' || sp.type === 'zigzagfill';
  const base = { len: sp.underlayLen, pull: 0, feather: 0, underlay: true, travelRings: rings, minSeg: 0.8 };
  if (ul.endsWith('tatami')) {
    rowFill(b, all, sp, { ...base, spacing: sp.underlaySpacing, angle: sp.angle + (satinTop ? 0 : 90), mode: 'tatami' }, rnd);
  } else if (ul.endsWith('zigzag')) {
    rowFill(b, all, sp, { ...base, spacing: sp.underlaySpacing * 2, angle: sp.angle, mode: 'satin' }, rnd);
    if (ul === 'double-zigzag') rowFill(b, all, sp, { ...base, spacing: sp.underlaySpacing * 2, angle: sp.angle + 12, mode: 'satin', phase: 0.25 }, rnd);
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
      fillUnderlay(b, ex, sp, rnd, rings);
      rowFill(b, rings, sp, { spacing: Math.max(0.15, sp.spacing), len: sp.stitchLen, angle: sp.angle, mode: 'tatami', pull: sp.pullComp, feather: sp.feather, underlay: false }, rnd);
      break;
    case 'satin':
    case 'zigzagfill':
      fillUnderlay(b, ex, sp, rnd, rings);
      rowFill(b, rings, sp, { spacing: Math.max(0.15, sp.spacing), len: sp.stitchLen, angle: sp.angle, mode: 'satin', pull: sp.pullComp, feather: sp.feather, underlay: false }, rnd);
      break;
    case 'contour':
      genContour(b, ex, sp, false);
      break;
    case 'spiral':
      genContour(b, ex, sp, true);
      break;
    case 'radial':
      fillUnderlay(b, ex, { ...sp, underlay: sp.underlay.startsWith('edge') ? 'edge' : 'none' }, rnd, rings);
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

/**
 * Stitches of one object. `hint` is where the previous object ended and
 * `exitHint` where the next one is: with closest join the object starts near
 * the first and ends near the second.
 */
export function generateObject(obj: EmbObject, hint: Pt | null, exitHint: Pt | null = null): Block[] {
  const st = obj.stroke;
  const stroked = !!st && st.sp.type !== 'none' && obj.kind === 'shape';
  const blocks = generateMain(obj, hint, stroked ? null : exitHint);
  if (st && stroked) {
    let pos = hint;
    for (const b of blocks) if (b.pts.length) pos = b.pts[b.pts.length - 1];
    const sb = generateMain({ ...obj, sp: st.sp, stroke: undefined, id: obj.id + 500009 }, pos, exitHint);
    for (const b of sb) b.stroke = true;
    blocks.push(...sb);
  }
  return blocks;
}

function generateMain(obj: EmbObject, hint: Pt | null, exitHint: Pt | null): Block[] {
  const sp = obj.sp;
  const rnd = prng(obj.id * 7919 + 13);
  const start = sp.closestJoin ? hint : null;
  const b = new Builder(start);
  const exit = sp.closestJoin ? exitHint : null;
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
    const exs = toExPolys(objectRings(obj), fillRule(obj));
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
      b.exitHint = todo.length ? null : exit; // only the last region decides where the object ends
      genFillEx(b, ex, sp, rnd);
      pos = b.pos;
    }
    return b.finish();
  }

  // outline types: every path is stitched on its own
  for (const p of obj.paths) {
    if (p.nodes.length < 2) continue;
    const poly = flattenPath(p);
    // A single thread cannot change diameter. Sew wider runs as parallel
    // tracks, alternating direction to keep travel at the ends of the line.
    const rows = sp.parallel && isRun(sp.type) ? Math.min(30, Math.max(1, Math.round(sp.width / 0.4))) : 1;
    for (let i = 0; i < rows; i++) {
      const row = rows === 1 ? poly : offsetPolyline(poly, (i / (rows - 1) - 0.5) * (sp.width - 0.4), p.closed);
      genOutlinePath(b, i % 2 ? row.reverse() : row, p.closed, sp, rnd);
    }
  }
  return b.finish();
}
