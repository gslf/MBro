// Geometry primitives shared by the stitch engine, the editor and the vectorizer.
// All coordinates are millimetres, Y grows downwards (screen convention).

import ClipperLib from 'clipper-lib';

export interface Pt {
  x: number;
  y: number;
}

/** A path node. `c` marks a curve (smooth) node, otherwise it is a corner. */
export interface PNode extends Pt {
  c?: boolean;
  /** Explicit Bézier handles, as offsets from the node: `hi` towards the previous node, `ho` towards the next. */
  hi?: Pt;
  ho?: Pt;
}

/** Reverses a node list in place, swapping the Bézier handles so the curve is unchanged. */
export function reverseNodes(nodes: PNode[]): PNode[] {
  nodes.reverse();
  for (const n of nodes) {
    const t = n.hi;
    n.hi = n.ho;
    n.ho = t;
    if (!n.hi) delete n.hi;
    if (!n.ho) delete n.ho;
  }
  return nodes;
}

export interface Path {
  nodes: PNode[];
  closed: boolean;
}

export type Poly = Pt[];

export interface BBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);
export const lerp = (a: Pt, b: Pt, t: number): Pt => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
export const rad = (deg: number) => (deg * Math.PI) / 180;

export function rotatePt(p: Pt, a: number, cx = 0, cy = 0): Pt {
  const c = Math.cos(a), s = Math.sin(a);
  const dx = p.x - cx, dy = p.y - cy;
  return { x: cx + dx * c - dy * s, y: cy + dx * s + dy * c };
}

export function emptyBBox(): BBox {
  return { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
}

export function growBBox(b: BBox, x: number, y: number) {
  if (x < b.x0) b.x0 = x;
  if (y < b.y0) b.y0 = y;
  if (x > b.x1) b.x1 = x;
  if (y > b.y1) b.y1 = y;
}

export function bboxOfPolys(polys: Poly[]): BBox {
  const b = emptyBBox();
  for (const p of polys) for (const q of p) growBBox(b, q.x, q.y);
  return b;
}

export function unionBBox(a: BBox, b: BBox): BBox {
  return { x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) };
}

export const bboxValid = (b: BBox) => b.x1 >= b.x0 && b.y1 >= b.y0;

// ---------------------------------------------------------------------------
// Affine matrices [a, b, c, d, e, f] :  x' = a x + c y + e ;  y' = b x + d y + f
// ---------------------------------------------------------------------------
export type Mat = [number, number, number, number, number, number];

export const matIdentity = (): Mat => [1, 0, 0, 1, 0, 0];
export const matTranslate = (tx: number, ty: number): Mat => [1, 0, 0, 1, tx, ty];
export const matScale = (sx: number, sy: number): Mat => [sx, 0, 0, sy, 0, 0];
export function matRotate(a: number): Mat {
  const c = Math.cos(a), s = Math.sin(a);
  return [c, s, -s, c, 0, 0];
}
export const matSkew = (kx: number, ky: number): Mat => [1, Math.tan(ky), Math.tan(kx), 1, 0, 0];
/** Returns m1 * m2 (m2 applied first). */
export function matMul(m1: Mat, m2: Mat): Mat {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}
/** Matrix applying `m` around the pivot (cx, cy). */
export function matAround(m: Mat, cx: number, cy: number): Mat {
  return matMul(matTranslate(cx, cy), matMul(m, matTranslate(-cx, -cy)));
}
export function matApply<T extends Pt>(m: Mat, p: T): T {
  return { ...p, x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] };
}

// ---------------------------------------------------------------------------
// Path flattening: corner nodes are joined by straight lines, curve nodes by a
// chord-length scaled Catmull-Rom spline (converted to cubic Béziers).
// ---------------------------------------------------------------------------

/** Cubic Bézier control points for the segment starting at node i. */
export function segmentBezier(path: Path, i: number): [Pt, Pt, Pt, Pt] | null {
  const n = path.nodes.length;
  const P1 = path.nodes[i];
  const P2 = path.nodes[(i + 1) % n];
  if (!P1.c && !P2.c && !P1.ho && !P2.hi) return null;
  const get = (k: number): PNode | null => {
    if (path.closed) return path.nodes[((k % n) + n) % n];
    return k < 0 || k >= n ? null : path.nodes[k];
  };
  const P0 = get(i - 1);
  const P3 = get(i + 2);
  const d12 = dist(P1, P2) || 1e-9;
  let c1: Pt, c2: Pt;
  if (P1.ho) {
    c1 = { x: P1.x + P1.ho.x, y: P1.y + P1.ho.y };
  } else if (P1.c && P0) {
    const k = d12 / (d12 + dist(P0, P1) || 1e-9) / 1.5;
    c1 = { x: P1.x + (P2.x - P0.x) * k * 0.5, y: P1.y + (P2.y - P0.y) * k * 0.5 };
  } else {
    c1 = lerp(P1, P2, 1 / 3);
  }
  if (P2.hi) {
    c2 = { x: P2.x + P2.hi.x, y: P2.y + P2.hi.y };
  } else if (P2.c && P3) {
    const k = d12 / (d12 + dist(P2, P3) || 1e-9) / 1.5;
    c2 = { x: P2.x - (P3.x - P1.x) * k * 0.5, y: P2.y - (P3.y - P1.y) * k * 0.5 };
  } else {
    c2 = lerp(P2, P1, 1 / 3);
  }
  return [P1, c1, c2, P2];
}

/** Splits a cubic at t (de Casteljau). */
export function splitBezier(b: [Pt, Pt, Pt, Pt], t: number): [[Pt, Pt, Pt, Pt], [Pt, Pt, Pt, Pt]] {
  const l = (p: Pt, q: Pt): Pt => ({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
  const a = l(b[0], b[1]), m = l(b[1], b[2]), c = l(b[2], b[3]);
  const d = l(a, m), e = l(m, c), f = l(d, e);
  return [[b[0], a, d, f], [f, e, c, b[3]]];
}

export function bezierPoint(b: [Pt, Pt, Pt, Pt], t: number): Pt {
  const u = 1 - t;
  const a = u * u * u, c = 3 * u * u * t, d = 3 * u * t * t, e = t * t * t;
  return { x: a * b[0].x + c * b[1].x + d * b[2].x + e * b[3].x, y: a * b[0].y + c * b[1].y + d * b[2].y + e * b[3].y };
}

/**
 * Flattens a path to a polyline. For closed paths the first point is NOT repeated.
 * `marks` (optional) receives the polyline index of every node.
 */
export function flattenPath(path: Path, step = 0.35, marks?: number[]): Poly {
  const out: Poly = [];
  const n = path.nodes.length;
  if (n === 0) return out;
  const segs = path.closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const P1 = path.nodes[i];
    marks?.push(out.length);
    out.push({ x: P1.x, y: P1.y });
    const b = segmentBezier(path, i);
    if (b) {
      const len = dist(b[0], b[1]) + dist(b[1], b[2]) + dist(b[2], b[3]);
      const k = Math.max(2, Math.min(240, Math.ceil(len / step)));
      for (let j = 1; j < k; j++) out.push(bezierPoint(b, j / k));
    }
  }
  if (!path.closed) {
    marks?.push(out.length);
    const last = path.nodes[n - 1];
    out.push({ x: last.x, y: last.y });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Polyline / polygon utilities
// ---------------------------------------------------------------------------

export function polyArea(p: Poly): number {
  let a = 0;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) a += (p[j].x + p[i].x) * (p[j].y - p[i].y);
  return a / 2;
}

export function polyLength(p: Poly, closed = false): number {
  let l = 0;
  for (let i = 1; i < p.length; i++) l += dist(p[i - 1], p[i]);
  if (closed && p.length > 1) l += dist(p[p.length - 1], p[0]);
  return l;
}

export function polyCentroid(p: Poly): Pt {
  let x = 0, y = 0;
  for (const q of p) {
    x += q.x;
    y += q.y;
  }
  return { x: x / (p.length || 1), y: y / (p.length || 1) };
}

/** Point in polygon with the same winding rule as the fill engine. */
export function pointInRings(pt: Pt, rings: Poly[], rule: 'evenodd' | 'nonzero' = 'evenodd'): boolean {
  let winding = 0;
  for (const r of rings) {
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const a = r[i], b = r[j];
      if (a.y > pt.y !== b.y > pt.y && pt.x < ((b.x - a.x) * (pt.y - a.y)) / (b.y - a.y) + a.x) winding += b.y > a.y ? 1 : -1;
    }
  }
  return rule === 'evenodd' ? winding % 2 !== 0 : winding !== 0;
}

export function distToSegment(p: Pt, a: Pt, b: Pt): { d: number; t: number } {
  const dx = b.x - a.x, dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  let t = l2 === 0 ? 0 : ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2;
  t = Math.max(0, Math.min(1, t));
  return { d: Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t)), t };
}

/** Nearest location on a polyline: segment index, parameter and distance. */
export function nearestOnPoly(p: Pt, poly: Poly, closed: boolean): { i: number; t: number; d: number; pt: Pt } {
  let best = { i: 0, t: 0, d: Infinity, pt: poly[0] ?? { x: 0, y: 0 } };
  const n = poly.length;
  const segs = closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const a = poly[i], b = poly[(i + 1) % n];
    const r = distToSegment(p, a, b);
    if (r.d < best.d) best = { i, t: r.t, d: r.d, pt: lerp(a, b, r.t) };
  }
  return best;
}

/** Resamples a polyline at (approximately) equal arc-length steps, keeping both ends. */
export function resample(poly: Poly, step: number, closed = false): Poly {
  const src = closed ? [...poly, poly[0]] : poly;
  if (src.length < 2) return src.slice();
  const total = polyLength(src);
  if (total < 1e-9) return [src[0]];
  const n = Math.max(1, Math.round(total / step));
  const d = total / n;
  const out: Poly = [src[0]];
  let acc = 0, next = d, k = 1;
  for (let i = 1; i < src.length && k < n; i++) {
    const a = src[i - 1], b = src[i];
    const l = dist(a, b);
    while (k < n && acc + l >= next - 1e-9) {
      out.push(lerp(a, b, l === 0 ? 0 : (next - acc) / l));
      next += d;
      k++;
    }
    acc += l;
  }
  out.push(src[src.length - 1]);
  return out;
}

/**
 * Resamples keeping sharp corners (so run stitches land exactly on them).
 */
export function resampleKeepCorners(poly: Poly, step: number, closed = false, cornerDeg = 35): Poly {
  const src = closed ? [...poly, poly[0]] : poly;
  if (src.length < 3) return resample(poly, step, closed);
  const cos = Math.cos(rad(cornerDeg));
  const cuts: number[] = [0];
  for (let i = 1; i < src.length - 1; i++) {
    const a = src[i - 1], b = src[i], c = src[i + 1];
    const ux = b.x - a.x, uy = b.y - a.y, vx = c.x - b.x, vy = c.y - b.y;
    const lu = Math.hypot(ux, uy), lv = Math.hypot(vx, vy);
    if (lu < 1e-9 || lv < 1e-9) continue;
    if ((ux * vx + uy * vy) / (lu * lv) < cos) cuts.push(i);
  }
  cuts.push(src.length - 1);
  const out: Poly = [];
  for (let k = 1; k < cuts.length; k++) {
    const part = resample(src.slice(cuts[k - 1], cuts[k] + 1), step);
    for (let j = k === 1 ? 0 : 1; j < part.length; j++) out.push(part[j]);
  }
  return out;
}

/** Point and unit tangent at arc-length `s` of a polyline. */
export class ArcSampler {
  private cum: number[] = [0];
  readonly total: number;
  private pts: Poly;
  private last = 0;
  constructor(poly: Poly, closed = false) {
    this.pts = closed ? [...poly, poly[0]] : poly;
    for (let i = 1; i < this.pts.length; i++) this.cum.push(this.cum[i - 1] + dist(this.pts[i - 1], this.pts[i]));
    this.total = this.cum[this.cum.length - 1];
  }
  at(s: number): { p: Pt; tx: number; ty: number } {
    const pts = this.pts, cum = this.cum;
    if (pts.length < 2) return { p: pts[0] ?? { x: 0, y: 0 }, tx: 1, ty: 0 };
    s = Math.max(0, Math.min(this.total, s));
    let i = this.last;
    if (cum[i] > s) i = 0;
    while (i < cum.length - 2 && cum[i + 1] < s) i++;
    this.last = i;
    const l = cum[i + 1] - cum[i];
    const a = pts[i], b = pts[i + 1];
    const t = l < 1e-12 ? 0 : (s - cum[i]) / l;
    let tx = b.x - a.x, ty = b.y - a.y;
    const tl = Math.hypot(tx, ty) || 1;
    tx /= tl;
    ty /= tl;
    return { p: { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }, tx, ty };
  }
}

/** Ramer-Douglas-Peucker simplification. */
export function simplify(poly: Poly, tol: number, closed = false): Poly {
  if (poly.length < 3 || tol <= 0) return poly.slice();
  if (closed) {
    // split at the two extreme points so the closing seam is treated fairly
    let far = 0, fd = -1;
    for (let i = 1; i < poly.length; i++) {
      const d = dist(poly[0], poly[i]);
      if (d > fd) {
        fd = d;
        far = i;
      }
    }
    const a = simplify(poly.slice(0, far + 1), tol);
    const b = simplify([...poly.slice(far), poly[0]], tol);
    return [...a.slice(0, -1), ...b.slice(0, -1)];
  }
  const keep = new Uint8Array(poly.length);
  keep[0] = keep[poly.length - 1] = 1;
  const stack: [number, number][] = [[0, poly.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop()!;
    let md = 0, mi = -1;
    for (let i = s + 1; i < e; i++) {
      const d = distToSegment(poly[i], poly[s], poly[e]).d;
      if (d > md) {
        md = d;
        mi = i;
      }
    }
    if (mi >= 0 && md > tol) {
      keep[mi] = 1;
      stack.push([s, mi], [mi, e]);
    }
  }
  return poly.filter((_, i) => keep[i]);
}

/** Chaikin corner cutting. */
export function chaikin(poly: Poly, iterations: number, closed: boolean): Poly {
  let p = poly;
  for (let k = 0; k < iterations; k++) {
    const out: Poly = [];
    const n = p.length;
    if (!closed) out.push(p[0]);
    const segs = closed ? n : n - 1;
    for (let i = 0; i < segs; i++) {
      const a = p[i], b = p[(i + 1) % n];
      out.push(lerp(a, b, 0.25), lerp(a, b, 0.75));
    }
    if (!closed) out.push(p[n - 1]);
    p = out;
  }
  return p;
}

/** Offsets an (open or closed) polyline sideways by `d` using averaged normals. */
export function offsetPolyline(poly: Poly, d: number, closed: boolean): Poly {
  const n = poly.length;
  const out: Poly = [];
  for (let i = 0; i < n; i++) {
    const prev = closed ? poly[(i - 1 + n) % n] : poly[Math.max(0, i - 1)];
    const next = closed ? poly[(i + 1) % n] : poly[Math.min(n - 1, i + 1)];
    const cur = poly[i];
    let ax = cur.x - prev.x, ay = cur.y - prev.y, bx = next.x - cur.x, by = next.y - cur.y;
    const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
    if (la > 1e-9) {
      ax /= la;
      ay /= la;
    }
    if (lb > 1e-9) {
      bx /= lb;
      by /= lb;
    }
    let tx = ax + bx, ty = ay + by;
    const tl = Math.hypot(tx, ty);
    if (tl < 1e-9) {
      tx = la > 1e-9 ? ax : bx;
      ty = la > 1e-9 ? ay : by;
    } else {
      tx /= tl;
      ty /= tl;
    }
    // miter length limited to 2x
    const cosHalf = Math.max(0.5, tx * (la > 1e-9 ? ax : bx) + ty * (la > 1e-9 ? ay : by));
    const m = d / cosHalf;
    out.push({ x: cur.x - ty * m, y: cur.y + tx * m });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Clipper wrappers (polygon offsetting and boolean operations)
// ---------------------------------------------------------------------------
const CS = 1000; // clipper integer scale: 1 unit = 1 micron

type CPath = { X: number; Y: number }[];
const toC = (polys: Poly[]): CPath[] => polys.map((p) => p.map((q) => ({ X: Math.round(q.x * CS), Y: Math.round(q.y * CS) })));
const fromC = (paths: CPath[]): Poly[] => paths.map((p) => p.map((q) => ({ x: q.X / CS, y: q.Y / CS })));

/** A polygon with holes. */
export interface ExPoly {
  outer: Poly;
  holes: Poly[];
}

export type FillRule = 'evenodd' | 'nonzero';
const rule = (r: FillRule) => (r === 'evenodd' ? ClipperLib.PolyFillType.pftEvenOdd : ClipperLib.PolyFillType.pftNonZero);

function treeToEx(tree: any): ExPoly[] {
  const ex = ClipperLib.JS.PolyTreeToExPolygons(tree) as { outer: CPath; holes: CPath[] }[];
  return ex
    .map((e) => ({ outer: fromC([e.outer])[0], holes: fromC(e.holes) }))
    .filter((e) => e.outer.length >= 3);
}

export type BoolOp = 'union' | 'difference' | 'intersection' | 'xor';

export function booleanOp(subject: Poly[], clip: Poly[], op: BoolOp, fill: FillRule = 'evenodd', clipFill: FillRule = fill): ExPoly[] {
  const c = new ClipperLib.Clipper();
  c.AddPaths(toC(subject), ClipperLib.PolyType.ptSubject, true);
  if (clip.length) c.AddPaths(toC(clip), ClipperLib.PolyType.ptClip, true);
  const tree = new ClipperLib.PolyTree();
  const ct = {
    union: ClipperLib.ClipType.ctUnion,
    difference: ClipperLib.ClipType.ctDifference,
    intersection: ClipperLib.ClipType.ctIntersection,
    xor: ClipperLib.ClipType.ctXor,
  }[op];
  c.Execute(ct, tree, rule(fill), rule(clipFill));
  return treeToEx(tree);
}

/** Normalises a ring set into non-overlapping polygons with holes. */
export function toExPolys(rings: Poly[], fill: FillRule = 'evenodd'): ExPoly[] {
  return booleanOp(rings.filter((r) => r.length >= 3), [], 'union', fill);
}

/** Offsets closed rings (positive grows, negative shrinks). */
export function offsetRings(rings: Poly[], delta: number, join: 'round' | 'miter' | 'square' = 'round'): ExPoly[] {
  const clean = toExPolys(rings);
  const input: Poly[] = [];
  for (const e of clean) input.push(e.outer, ...e.holes);
  if (!input.length) return [];
  const co = new ClipperLib.ClipperOffset(3, 0.03 * CS);
  const jt = { round: ClipperLib.JoinType.jtRound, miter: ClipperLib.JoinType.jtMiter, square: ClipperLib.JoinType.jtSquare }[join];
  co.AddPaths(toC(input), jt, ClipperLib.EndType.etClosedPolygon);
  const tree = new ClipperLib.PolyTree();
  co.Execute(tree, delta * CS);
  return treeToEx(tree);
}

/** Outline of an open polyline stroked with the given width. */
export function strokeToRings(poly: Poly, width: number, closed: boolean): ExPoly[] {
  const co = new ClipperLib.ClipperOffset(3, 0.03 * CS);
  co.AddPaths(toC([poly]), ClipperLib.JoinType.jtRound, closed ? ClipperLib.EndType.etClosedLine : ClipperLib.EndType.etOpenRound);
  const tree = new ClipperLib.PolyTree();
  co.Execute(tree, (width / 2) * CS);
  return treeToEx(tree);
}

export const exRings = (e: ExPoly): Poly[] => [e.outer, ...e.holes];

/** Deterministic pseudo random generator (mulberry32). */
export function prng(seed: number): () => number {
  let a = seed >>> 0 || 1;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
