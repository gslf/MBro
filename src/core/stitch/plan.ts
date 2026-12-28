// Stitch plan: the linear machine program (stitches, jumps, trims, colour
// changes, stops) built from all objects of a design, plus statistics.

import { Pt, dist, lerp, nearestOnPoly } from '../geom';
import { Design, EmbObject, colorOf, palette } from '../model';
import { Block, generateObject } from './generate';

export const ST = 0, JUMP = 1, TRIM = 2, COLOR = 3, STOP = 4, END = 5;

export interface Plan {
  x: number[];
  y: number[];
  /** Command per record (ST, JUMP, TRIM, COLOR, STOP, END). */
  c: number[];
  /** Object id per record. */
  o: number[];
  /** 1 when the record belongs to an underlay block. */
  u: number[];
  /** Thread colour of each colour block, in stitching order. */
  colors: string[];
  stats: PlanStats;
}

export interface ColorStat {
  color: string;
  stitches: number;
  /** Top thread length in mm. */
  length: number;
}

export interface PlanStats {
  stitches: number;
  jumps: number;
  trims: number;
  colorChanges: number;
  stops: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  width: number;
  height: number;
  threadLen: number;
  bobbinLen: number;
  minStitch: number;
  maxStitch: number;
  perColor: ColorStat[];
  /** Estimated run time in seconds. */
  time: number;
}

interface CacheEntry {
  key: string;
  blocks: Block[];
}

/** Per-object stitch cache keyed by the object's geometry + parameters + entry hint. */
export class StitchCache {
  private map = new Map<number, CacheEntry>();
  get(obj: EmbObject, hint: Pt | null, exit: Pt | null = null): Block[] {
    const join = obj.sp.closestJoin || obj.stroke?.sp.closestJoin;
    const h = (join && hint ? `${hint.x},${hint.y}` : '') + (join && exit ? `>${exit.x},${exit.y}` : '');
    const key = h + '|' + JSON.stringify([obj.kind, obj.fillRule, obj.paths, obj.sp, obj.stroke?.sp]);
    const e = this.map.get(obj.id);
    if (e && e.key === key) return e.blocks;
    let blocks: Block[];
    try {
      blocks = generateObject(obj, hint, exit);
    } catch (err) {
      console.error('Stitch generation failed for object', obj.id, err);
      blocks = [];
    }
    this.map.set(obj.id, { key, blocks });
    return blocks;
  }
  prune(ids: Set<number>) {
    for (const k of this.map.keys()) if (!ids.has(k)) this.map.delete(k);
  }
  clear() {
    this.map.clear();
  }
}

/** Removes too-short stitches and splits too-long ones. */
function conditionBlock(pts: Pt[], minLen: number, maxLen: number): Pt[] {
  const out: Pt[] = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (out.length) {
      const q = out[out.length - 1];
      const d = dist(p, q);
      if (d < minLen) {
        if (i === pts.length - 1 && out.length > 1) {
          const endLen = dist(out[out.length - 2], p);
          if (endLen >= minLen && endLen <= maxLen) out[out.length - 1] = p;
        }
        continue;
      }
      if (d > maxLen) {
        const n = Math.ceil(d / maxLen);
        for (let k = 1; k < n; k++) out.push(lerp(q, p, k / n));
      }
    }
    out.push(p);
  }
  return out;
}

interface FlatBlock {
  pts: Pt[];
  travelBefore?: 'jump' | 'trim';
  obj: EmbObject;
  color: string;
  underlay: boolean;
  stopBefore: boolean;
  lastOfObject: boolean;
}

/** Point of an object's outline nearest to `p` (rounded, so that it is a stable cache key). */
function nearestOutlinePoint(o: EmbObject, p: Pt): Pt | null {
  let best: Pt | null = null, bd = Infinity;
  for (const pa of o.paths) {
    if (!pa.nodes.length) continue;
    const n = pa.nodes.length > 1 ? nearestOnPoly(p, pa.nodes, pa.closed) : { pt: pa.nodes[0], d: dist(p, pa.nodes[0]) };
    if (n.d < bd) {
      bd = n.d;
      best = n.pt;
    }
  }
  return best && { x: Math.round(best.x * 10) / 10, y: Math.round(best.y * 10) / 10 };
}

function roughCentre(o: EmbObject): Pt | null {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const pa of o.paths) for (const n of pa.nodes) {
    if (n.x < x0) x0 = n.x;
    if (n.y < y0) y0 = n.y;
    if (n.x > x1) x1 = n.x;
    if (n.y > y1) y1 = n.y;
  }
  return x0 <= x1 ? { x: (x0 + x1) / 2, y: (y0 + y1) / 2 } : null;
}

export function buildPlan(d: Design, cache: StitchCache, only?: Set<number>): Plan {
  const s = d.settings;
  const maxLen = Math.min(12.7, s.maxStitch);
  if (!(maxLen > 0)) throw new Error('Maximum stitch length must be positive.');
  const flat: FlatBlock[] = [];
  let hint: Pt | null = null;
  const ids = new Set<number>();
  const sewn = (o: EmbObject) => o.visible && !(o.sp.type === 'none' && !o.stroke) && (!only || only.has(o.id));
  // last thread of an object and first thread of the next: the exit only matters when they match
  const lastColor = (o: EmbObject) => (o.stroke && o.stroke.sp.type !== 'none' && o.kind === 'shape' ? palette(d)[o.stroke.ci] ?? '#000000' : colorOf(d, o));
  const firstColor = (o: EmbObject) => (o.sp.type === 'none' && o.stroke ? palette(d)[o.stroke.ci] ?? '#000000' : colorOf(d, o));
  for (let oi = 0; oi < d.objects.length; oi++) {
    const obj = d.objects[oi];
    ids.add(obj.id);
    if (!sewn(obj)) continue;
    // where the next object of the same thread is, so that this one can end next to it
    let exit: Pt | null = null;
    let next: EmbObject | undefined;
    for (let k = oi + 1; k < d.objects.length && !next; k++) if (sewn(d.objects[k])) next = d.objects[k];
    if (next && firstColor(next) === lastColor(obj) && !obj.stopAfter) {
      const c = roughCentre(obj);
      if (c) exit = nearestOutlinePoint(next, c);
    }
    const blocks = cache.get(obj, hint, exit);
    const startIdx = flat.length;
    for (const b of blocks) {
      const manual = obj.kind === 'manual';
      const pts = conditionBlock(b.pts, manual ? 0 : s.minStitch, maxLen);
      if (pts.length < (manual ? 1 : 2)) continue;
      const color = b.stroke && obj.stroke ? palette(d)[obj.stroke.ci] ?? '#000000' : colorOf(d, obj);
      flat.push({ pts, obj, color, travelBefore: b.travelBefore, underlay: !!b.underlay, stopBefore: !!b.stopBefore, lastOfObject: false });
    }
    if (flat.length > startIdx) {
      flat[flat.length - 1].lastOfObject = true;
      const lp = flat[flat.length - 1].pts;
      hint = lp[lp.length - 1];
    }
  }
  if (!only) cache.prune(ids);

  const plan: Plan = { x: [], y: [], c: [], o: [], u: [], colors: [], stats: null as unknown as PlanStats };
  const push = (x: number, y: number, c: number, o: number, u = 0) => {
    plan.x.push(x);
    plan.y.push(y);
    plan.c.push(c);
    plan.o.push(o);
    plan.u.push(u);
  };

  // connector before each block
  type Conn = 'start' | 'stitch' | 'jump' | 'trim' | 'color' | 'stop';
  const conn: Conn[] = [];
  for (let i = 0; i < flat.length; i++) {
    const b = flat[i];
    if (i === 0) {
      conn.push('start');
      continue;
    }
    const prev = flat[i - 1];
    const prevEnd = prev.pts[prev.pts.length - 1];
    if (b.color !== prev.color) conn.push('color');
    else if (b.stopBefore || (prev.lastOfObject && prev.obj.stopAfter)) conn.push('stop');
    else if (!prev.lastOfObject && b.travelBefore) conn.push(b.travelBefore);
    else {
      const gap = dist(prevEnd, b.pts[0]);
      const rule = prev.lastOfObject ? prev.obj.trimAfter ?? 'auto' : 'auto';
      if (rule === 'always' && gap > 0.05) conn.push('trim');
      else if (rule === 'never') conn.push('stitch');
      else conn.push(gap > s.trimDist ? 'trim' : 'stitch');
    }
  }

  const tie = Math.max(0.3, s.tieLen);
  for (let i = 0; i < flat.length; i++) {
    const b = flat[i];
    const id = b.obj.id, u = b.underlay ? 1 : 0;
    const c = conn[i];
    const p0 = b.pts[0];
    if (c === 'start') {
      plan.colors.push(b.color);
      push(p0.x, p0.y, JUMP, id, u);
    } else if (c === 'stitch') {
      // Travel stitches also have to respect the machine's length limit.
      const last = plan.x.length - 1;
      const from = { x: plan.x[last], y: plan.y[last] };
      const steps = Math.ceil(dist(from, p0) / maxLen);
      for (let k = 1; k < steps; k++) {
        const q = lerp(from, p0, k / steps);
        push(q.x, q.y, ST, id, u);
      }
    } else {
      const last = plan.x.length - 1;
      if (c !== 'jump') push(plan.x[last], plan.y[last], c === 'color' ? COLOR : c === 'stop' ? STOP : TRIM, id, u);
      if (c === 'color') plan.colors.push(b.color);
      push(p0.x, p0.y, JUMP, id, u);
    }
    const fresh = c !== 'stitch';
    push(p0.x, p0.y, ST, id, u);
    if (fresh && b.obj.sp.tieIn && b.obj.kind !== 'manual') {
      const p1 = b.pts[1];
      const l = dist(p0, p1) || 1;
      const t = Math.min(tie, l * 0.9);
      const q = { x: p0.x + ((p1.x - p0.x) / l) * t, y: p0.y + ((p1.y - p0.y) / l) * t };
      push(q.x, q.y, ST, id, u);
      push(p0.x, p0.y, ST, id, u);
    }
    for (let k = 1; k < b.pts.length; k++) push(b.pts[k].x, b.pts[k].y, ST, id, u);
    const nextC = conn[i + 1];
    const ends = i === flat.length - 1 || nextC !== 'stitch';
    if (ends && b.obj.sp.tieOff && b.obj.kind !== 'manual') {
      const pn = b.pts[b.pts.length - 1], pm = b.pts[b.pts.length - 2];
      const l = dist(pn, pm) || 1;
      const t = Math.min(tie, l * 0.9);
      const q = { x: pn.x + ((pm.x - pn.x) / l) * t, y: pn.y + ((pm.y - pn.y) / l) * t };
      push(q.x, q.y, ST, id, u);
      push(pn.x, pn.y, ST, id, u);
    }
  }
  if (plan.x.length) {
    const last = plan.x.length - 1;
    push(plan.x[last], plan.y[last], TRIM, plan.o[last]);
    push(plan.x[last], plan.y[last], END, plan.o[last]);
  }
  plan.stats = computeStats(plan, d);
  return plan;
}

export function computeStats(plan: Plan, d: Design): PlanStats {
  const st: PlanStats = {
    stitches: 0, jumps: 0, trims: 0, colorChanges: 0, stops: 0,
    x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity, width: 0, height: 0,
    threadLen: 0, bobbinLen: 0, minStitch: Infinity, maxStitch: 0, perColor: [], time: 0,
  };
  let ci = 0;
  const ensure = () => {
    while (st.perColor.length <= ci) st.perColor.push({ color: plan.colors[st.perColor.length] ?? '#000000', stitches: 0, length: 0 });
    return st.perColor[ci];
  };
  const thickness = 0.6; // thread travelling through the fabric per stitch (mm)
  let px = 0, py = 0, prevSt = false;
  for (let i = 0; i < plan.x.length; i++) {
    const c = plan.c[i], x = plan.x[i], y = plan.y[i];
    if (c === ST) {
      st.stitches++;
      const pc = ensure();
      pc.stitches++;
      if (x < st.x0) st.x0 = x;
      if (y < st.y0) st.y0 = y;
      if (x > st.x1) st.x1 = x;
      if (y > st.y1) st.y1 = y;
      if (prevSt) {
        const l = Math.hypot(x - px, y - py);
        pc.length += l + thickness;
        if (l > st.maxStitch) st.maxStitch = l;
        if (l > 0.01 && l < st.minStitch) st.minStitch = l;
      }
      prevSt = true;
    } else {
      prevSt = false;
      if (c === JUMP) st.jumps++;
      else if (c === TRIM) st.trims++;
      else if (c === COLOR) {
        st.colorChanges++;
        ci++;
      } else if (c === STOP) st.stops++;
    }
    px = x;
    py = y;
  }
  if (st.stitches === 0) {
    st.x0 = st.y0 = st.x1 = st.y1 = 0;
    st.minStitch = 0;
  }
  if (st.minStitch === Infinity) st.minStitch = 0;
  st.width = st.x1 - st.x0;
  st.height = st.y1 - st.y0;
  for (const pc of st.perColor) st.threadLen += pc.length;
  st.bobbinLen = st.threadLen * 0.4;
  const s = d.settings;
  st.time = (st.stitches / Math.max(100, s.spm)) * 60 + st.colorChanges * s.colorChangeSec + st.trims * s.trimSec + st.stops * s.colorChangeSec;
  return st;
}
