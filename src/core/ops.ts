// Editing operations on a design. All functions mutate the design passed in;
// the UI layer takes an undo snapshot before calling them.

import {
  BBox,
  ExPoly,
  Mat,
  PNode,
  Path,
  Poly,
  Pt,
  bboxValid,
  booleanOp,
  dist,
  emptyBBox,
  exRings,
  flattenPath,
  growBBox,
  matApply,
  matAround,
  matMul,
  matRotate,
  matScale,
  matTranslate,
  offsetRings,
  polyArea,
  simplify,
  strokeToRings,
  toExPolys,
} from './geom';
import { Design, EmbObject, StitchType, clone, colorOf, defaultParams, ensureColor, isFillType, makeObject, applyFabric, palette, STITCH_LABELS } from './model';
import { StitchFile } from './io/stitchfile';
import { ST, JUMP, TRIM, COLOR, STOP, END, Plan, StitchCache, buildPlan } from './stitch/plan';
import { textPaths } from './text';
import { TraceResult } from './vectorize/trace';
import { nearestThread } from './threads';

export function objectBBox(o: EmbObject): BBox {
  const b = emptyBBox();
  for (const p of o.paths) {
    if (o.kind === 'manual' || o.kind === 'text') for (const n of p.nodes) growBBox(b, n.x, n.y);
    else for (const q of flattenPath(p, 1)) growBBox(b, q.x, q.y);
  }
  return b;
}

export function selectionBBox(objs: EmbObject[]): BBox {
  const b = emptyBBox();
  for (const o of objs) {
    const ob = objectBBox(o);
    if (bboxValid(ob)) {
      growBBox(b, ob.x0, ob.y0);
      growBBox(b, ob.x1, ob.y1);
    }
  }
  return b;
}

export function transformObject(o: EmbObject, m: Mat) {
  const lin = (h: { x: number; y: number }) => ({ x: m[0] * h.x + m[2] * h.y, y: m[1] * h.x + m[3] * h.y });
  for (const p of o.paths)
    p.nodes = p.nodes.map((n) => {
      const q = matApply(m, n);
      if (n.hi) q.hi = lin(n.hi);
      if (n.ho) q.ho = lin(n.ho);
      return q;
    });
  // a mirroring transform flips the winding but not the node order, so handles stay valid
  if (o.text) o.text.m = matMul(m, o.text.m);
  // keep the stitch angle attached to the shape
  const a = (o.sp.angle * Math.PI) / 180;
  const dx = m[0] * Math.cos(a) + m[2] * Math.sin(a), dy = m[1] * Math.cos(a) + m[3] * Math.sin(a);
  if (Math.hypot(dx, dy) > 1e-9) {
    let deg = (Math.atan2(dy, dx) * 180) / Math.PI;
    deg = ((deg % 180) + 180) % 180;
    o.sp.angle = Math.round(deg * 10) / 10;
  }
}

export function transformObjects(objs: EmbObject[], m: Mat) {
  for (const o of objs) transformObject(o, m);
}

export function regenerateText(o: EmbObject) {
  if (o.kind === 'text' && o.text) o.paths = textPaths(o.text);
}

export type AlignMode = 'left' | 'right' | 'top' | 'bottom' | 'hcenter' | 'vcenter' | 'center-hoop';

export function alignObjects(objs: EmbObject[], mode: AlignMode) {
  if (!objs.length) return;
  const all = mode === 'center-hoop' ? { x0: 0, y0: 0, x1: 0, y1: 0 } : selectionBBox(objs);
  if (mode === 'center-hoop') {
    const b = selectionBBox(objs);
    transformObjects(objs, matTranslate(-(b.x0 + b.x1) / 2, -(b.y0 + b.y1) / 2));
    return;
  }
  // groups move as one unit
  for (const unit of units(objs)) {
    const b = selectionBBox(unit);
    let dx = 0, dy = 0;
    if (mode === 'left') dx = all.x0 - b.x0;
    if (mode === 'right') dx = all.x1 - b.x1;
    if (mode === 'top') dy = all.y0 - b.y0;
    if (mode === 'bottom') dy = all.y1 - b.y1;
    if (mode === 'hcenter') dx = (all.x0 + all.x1) / 2 - (b.x0 + b.x1) / 2;
    if (mode === 'vcenter') dy = (all.y0 + all.y1) / 2 - (b.y0 + b.y1) / 2;
    transformObjects(unit, matTranslate(dx, dy));
  }
}

function units(objs: EmbObject[]): EmbObject[][] {
  const map = new Map<string, EmbObject[]>();
  for (const o of objs) {
    const k = o.group ? 'g' + o.group : 'o' + o.id;
    if (!map.has(k)) map.set(k, []);
    map.get(k)!.push(o);
  }
  return [...map.values()];
}

export function distributeObjects(objs: EmbObject[], axis: 'h' | 'v') {
  const us = units(objs).map((u) => ({ u, b: selectionBBox(u) }));
  if (us.length < 3) return;
  const c = (b: BBox) => (axis === 'h' ? (b.x0 + b.x1) / 2 : (b.y0 + b.y1) / 2);
  us.sort((p, q) => c(p.b) - c(q.b));
  const first = c(us[0].b), last = c(us[us.length - 1].b);
  us.forEach((e, i) => {
    const target = first + ((last - first) * i) / (us.length - 1);
    const d = target - c(e.b);
    transformObjects(e.u, axis === 'h' ? matTranslate(d, 0) : matTranslate(0, d));
  });
}

export function duplicateObjects(d: Design, objs: EmbObject[], dx = 0, dy = 0): EmbObject[] {
  const groupMap = new Map<number, number>();
  const out: EmbObject[] = [];
  for (const o of objs) {
    const c = clone(o);
    c.id = d.nextId++;
    if (c.group) {
      if (!groupMap.has(c.group)) groupMap.set(c.group, d.nextGroup++);
      c.group = groupMap.get(c.group)!;
    }
    transformObject(c, matTranslate(dx, dy));
    out.push(c);
  }
  // insert right after the last source object
  const idx = Math.max(...objs.map((o) => d.objects.indexOf(o)));
  d.objects.splice(idx + 1, 0, ...out);
  return out;
}

// ---------------------------------------------------------------------------
// Shaping
// ---------------------------------------------------------------------------
export const ringsOf = (o: EmbObject): Poly[] => {
  if (o.kind === 'column' && o.paths.length >= 2) {
    const a = flattenPath(o.paths[0]), b = flattenPath(o.paths[1]);
    return [[...a, ...b.reverse()]];
  }
  if (!isFillType(o.sp.type) && o.sp.type !== 'none' && o.kind === 'shape') {
    // outlines are shaped by their stroke area
    const w = ['satinline', 'zigzag', 'estitch', 'stem', 'applique'].includes(o.sp.type) ? o.sp.width : 0.6;
    const out: Poly[] = [];
    for (const p of o.paths) for (const e of strokeToRings(flattenPath(p), w, p.closed)) out.push(...exRings(e));
    return out;
  }
  const rs = o.paths.filter((p) => p.nodes.length >= 3).map((p) => flattenPath({ ...p, closed: true }));
  if (o.kind === 'text') {
    const out: Poly[] = [];
    for (const e of toExPolys(rs, 'nonzero')) out.push(...exRings(e));
    return out;
  }
  return rs;
};

export function polyToPath(poly: Poly, tol = 0.05): Path {
  return { closed: true, nodes: simplify(poly, tol, true).map((p) => ({ x: p.x, y: p.y })) };
}

function exToObject(d: Design, e: ExPoly, like: EmbObject, type?: StitchType): EmbObject {
  const o = clone(like);
  o.id = d.nextId++;
  o.kind = 'shape';
  delete o.text;
  o.paths = exRings(e).map((r) => polyToPath(r));
  if (type) o.sp = { ...o.sp, type };
  else if (!isFillType(o.sp.type) && o.sp.type !== 'none') o.sp = { ...defaultParams('tatami'), angle: o.sp.angle };
  return o;
}

/** Boolean shaping of the selected objects. Returns the new objects. */
export function shapeObjects(d: Design, objs: EmbObject[], op: 'weld' | 'intersect' | 'exclude' | 'trim-front' | 'trim-back' | 'divide'): EmbObject[] {
  if (objs.length < 2) return [];
  const ordered = objs.slice().sort((a, b) => d.objects.indexOf(a) - d.objects.indexOf(b));
  const first = ordered[0], last = ordered[ordered.length - 1];
  const insertAt = d.objects.indexOf(last) + 1;
  let created: EmbObject[] = [];
  const mk = (exs: ExPoly[], like: EmbObject) => exs.filter((e) => Math.abs(polyArea(e.outer)) > 0.3).map((e) => exToObject(d, e, like));
  if (op === 'weld') {
    let acc = toExPolys(ringsOf(first));
    for (const o of ordered.slice(1)) acc = booleanOp(acc.flatMap(exRings), ringsOf(o), 'union');
    created = mk(acc, last);
  } else if (op === 'intersect') {
    let acc = toExPolys(ringsOf(first));
    for (const o of ordered.slice(1)) acc = booleanOp(acc.flatMap(exRings), ringsOf(o), 'intersection');
    created = mk(acc, last);
  } else if (op === 'exclude') {
    let acc = toExPolys(ringsOf(first));
    for (const o of ordered.slice(1)) acc = booleanOp(acc.flatMap(exRings), ringsOf(o), 'xor');
    created = mk(acc, last);
  } else if (op === 'trim-front') {
    // the front (last stitched) object is cut by everything behind it
    const clip = ordered.slice(0, -1).flatMap(ringsOf);
    created = mk(booleanOp(ringsOf(last), toExPolys(clip).flatMap(exRings), 'difference'), last);
    d.objects.splice(insertAt, 0, ...created);
    d.objects = d.objects.filter((o) => o !== last);
    return created;
  } else if (op === 'trim-back') {
    // objects behind are cut by the front object (remove overlaps)
    const clip = ringsOf(last);
    for (const o of ordered.slice(0, -1)) {
      const parts = mk(booleanOp(ringsOf(o), clip, 'difference'), o).map((p) => ({ ...p, sp: clone(o.sp) }));
      const i = d.objects.indexOf(o);
      d.objects.splice(i, 1, ...parts);
      created.push(...parts);
    }
    return created;
  } else if (op === 'divide') {
    // every object keeps its own part, intersections become separate objects owned by the front object
    for (let i = 0; i < ordered.length; i++) {
      let mine = toExPolys(ringsOf(ordered[i]));
      for (let j = i + 1; j < ordered.length; j++) mine = booleanOp(mine.flatMap(exRings), ringsOf(ordered[j]), 'difference');
      created.push(...mk(mine, ordered[i]));
    }
  }
  d.objects.splice(insertAt, 0, ...created);
  d.objects = d.objects.filter((o) => !objs.includes(o));
  return created;
}

/**
 * Remove overlaps: every object is cut by the objects stitched after it,
 * leaving `overlap` mm underneath so no gaps appear.
 */
export function removeOverlaps(d: Design, objs: EmbObject[], overlap = 0.8): number {
  let changed = 0;
  const targets = objs.filter((o) => isFillType(o.sp.type) && o.kind !== 'manual');
  for (const o of targets) {
    const i = d.objects.indexOf(o);
    const above = d.objects.slice(i + 1).filter((x) => x.visible && (isFillType(x.sp.type) || x.kind === 'column'));
    if (!above.length) continue;
    let clip = toExPolys(above.flatMap(ringsOf), 'nonzero');
    if (overlap > 0) clip = offsetRings(clip.flatMap(exRings), -overlap);
    if (!clip.length) continue;
    const before = toExPolys(ringsOf(o), o.kind === 'text' ? 'nonzero' : 'evenodd');
    const res = booleanOp(before.flatMap(exRings), clip.flatMap(exRings), 'difference');
    const areaB = before.reduce((s, e) => s + Math.abs(polyArea(e.outer)) - e.holes.reduce((t, h) => t + Math.abs(polyArea(h)), 0), 0);
    const areaA = res.reduce((s, e) => s + Math.abs(polyArea(e.outer)) - e.holes.reduce((t, h) => t + Math.abs(polyArea(h)), 0), 0);
    if (areaB - areaA < 0.5) continue;
    o.kind = 'shape';
    delete o.text;
    o.paths = res.filter((e) => Math.abs(polyArea(e.outer)) > 0.3).flatMap((e) => exRings(e).map((r) => polyToPath(r)));
    changed++;
  }
  d.objects = d.objects.filter((o) => o.paths.length > 0);
  return changed;
}

/** Creates outline / offset objects around the selection. */
export function createOffsets(d: Design, objs: EmbObject[], opts: { offset: number; count: number; type: StitchType; ci: number; common: boolean; holes: boolean; join: 'round' | 'miter' }): EmbObject[] {
  const out: EmbObject[] = [];
  const sets: Poly[][] = opts.common ? [toExPolys(objs.flatMap(ringsOf), 'nonzero').flatMap(exRings)] : objs.map(ringsOf);
  for (const rings of sets) {
    for (let k = 0; k < opts.count; k++) {
      const delta = opts.offset * (opts.count === 1 ? 1 : k + (opts.offset === 0 ? 0 : 1));
      const exs = delta === 0 ? toExPolys(rings, 'nonzero') : offsetRings(rings, delta, opts.join);
      for (const e of exs) {
        const paths = (opts.holes ? exRings(e) : [e.outer]).map((r) => polyToPath(r));
        const o = makeObject(d, 'shape', paths, opts.type, opts.ci, 'Offset');
        out.push(o);
      }
    }
  }
  d.objects.push(...out);
  return out;
}

/** Fills the holes of the selected objects with new objects. */
export function fillHoles(d: Design, objs: EmbObject[], overlap: number, ci: number): EmbObject[] {
  const out: EmbObject[] = [];
  for (const o of objs) {
    for (const e of toExPolys(ringsOf(o), o.kind === 'text' ? 'nonzero' : 'evenodd')) {
      for (const h of e.holes) {
        const grown = overlap !== 0 ? offsetRings([h], overlap) : toExPolys([h]);
        for (const g of grown) out.push(makeObject(d, 'shape', [polyToPath(g.outer)], 'tatami', ci, 'Hole fill'));
      }
    }
  }
  // holes are stitched before their parent so the parent overlaps them
  if (out.length) {
    const idx = Math.min(...objs.map((o) => d.objects.indexOf(o)));
    d.objects.splice(idx, 0, ...out);
  }
  return out;
}

/** Splits multi-region objects (and lettering) into one object per region. */
export function breakApart(d: Design, objs: EmbObject[]): EmbObject[] {
  const out: EmbObject[] = [];
  for (const o of objs) {
    const i = d.objects.indexOf(o);
    let parts: EmbObject[];
    if (isFillType(o.sp.type) || o.sp.type === 'none') {
      const exs = toExPolys(ringsOf(o), o.kind === 'text' ? 'nonzero' : 'evenodd');
      if (o.kind === 'text') exs.sort((a, b) => Math.min(...a.outer.map((p) => p.x)) - Math.min(...b.outer.map((p) => p.x)));
      parts = exs.map((e) => exToObject(d, e, o, o.sp.type));
    } else {
      parts = o.paths.map((p) => {
        const c = clone(o);
        c.id = d.nextId++;
        c.paths = [clone(p)];
        return c;
      });
    }
    if (parts.length) {
      d.objects.splice(i, 1, ...parts);
      out.push(...parts);
    }
  }
  return out;
}

/** Knife: cuts closed objects along a polyline. */
export function knifeObjects(d: Design, objs: EmbObject[], line: Poly): EmbObject[] {
  const out: EmbObject[] = [];
  const blade = strokeToRings(line, 0.02, false).flatMap(exRings);
  for (const o of objs) {
    if (!isFillType(o.sp.type) && o.sp.type !== 'none') continue;
    const res = booleanOp(ringsOf(o), blade, 'difference', o.kind === 'text' ? 'nonzero' : 'evenodd', 'nonzero');
    if (res.length < 2) continue;
    const parts = res.filter((e) => Math.abs(polyArea(e.outer)) > 0.3).map((e) => exToObject(d, e, o, o.sp.type));
    const i = d.objects.indexOf(o);
    d.objects.splice(i, 1, ...parts);
    out.push(...parts);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------
export function arrayCopy(d: Design, objs: EmbObject[], cols: number, rows: number, gapX: number, gapY: number): EmbObject[] {
  const b = selectionBBox(objs);
  const stepX = b.x1 - b.x0 + gapX, stepY = b.y1 - b.y0 + gapY;
  const out: EmbObject[] = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    if (r === 0 && c === 0) continue;
    const copies = duplicateObjects(d, objs, 0, 0);
    transformObjects(copies, matTranslate(c * stepX, r * stepY));
    // move the copies to the end so the array stitches in reading order
    d.objects = d.objects.filter((o) => !copies.includes(o)).concat(copies);
    out.push(...copies);
  }
  return out;
}

export function circleCopy(d: Design, objs: EmbObject[], count: number, cx: number, cy: number, mirrorAlternate: boolean): EmbObject[] {
  const out: EmbObject[] = [];
  const b = selectionBBox(objs);
  const ax = (b.x0 + b.x1) / 2;
  for (let k = 1; k < count; k++) {
    const copies = duplicateObjects(d, objs, 0, 0);
    let m = matAround(matRotate((k * 2 * Math.PI) / count), cx, cy);
    if (mirrorAlternate && k % 2 === 1) m = matMul(m, matAround(matScale(-1, 1), ax, 0));
    transformObjects(copies, m);
    d.objects = d.objects.filter((o) => !copies.includes(o)).concat(copies);
    out.push(...copies);
  }
  return out;
}

export function mirrorCopy(d: Design, objs: EmbObject[], mode: 'h' | 'v' | 'both', ax: number, ay: number): EmbObject[] {
  const out: EmbObject[] = [];
  const mk = (sx: number, sy: number) => {
    const copies = duplicateObjects(d, objs, 0, 0);
    transformObjects(copies, matAround(matScale(sx, sy), ax, ay));
    d.objects = d.objects.filter((o) => !copies.includes(o)).concat(copies);
    out.push(...copies);
  };
  if (mode === 'h' || mode === 'both') mk(-1, 1);
  if (mode === 'v' || mode === 'both') mk(1, -1);
  if (mode === 'both') mk(-1, -1);
  return out;
}

// ---------------------------------------------------------------------------
// Sequence
// ---------------------------------------------------------------------------
export function moveInSequence(d: Design, objs: EmbObject[], where: 'up' | 'down' | 'first' | 'last') {
  const set = new Set(objs);
  const arr = d.objects;
  if (where === 'first') d.objects = [...arr.filter((o) => set.has(o)), ...arr.filter((o) => !set.has(o))];
  else if (where === 'last') d.objects = [...arr.filter((o) => !set.has(o)), ...arr.filter((o) => set.has(o))];
  else if (where === 'up') {
    for (let i = 1; i < arr.length; i++) if (set.has(arr[i]) && !set.has(arr[i - 1])) [arr[i - 1], arr[i]] = [arr[i], arr[i - 1]];
  } else {
    for (let i = arr.length - 2; i >= 0; i--) if (set.has(arr[i]) && !set.has(arr[i + 1])) [arr[i + 1], arr[i]] = [arr[i], arr[i + 1]];
  }
}

/** Groups objects of the same colour together, keeping the first-appearance order of colours. */
export function sequenceByColor(d: Design) {
  const order: number[] = [];
  for (const o of d.objects) if (!order.includes(o.ci)) order.push(o.ci);
  d.objects = order.flatMap((ci) => d.objects.filter((o) => o.ci === ci));
}

/** Up to `max` points spread along the outline of an object. */
function outlineSample(o: EmbObject, max = 48): Pt[] {
  const all: Pt[] = [];
  for (const p of o.paths) {
    if (o.kind === 'manual') all.push(...p.nodes);
    else all.push(...flattenPath(p, 1));
  }
  if (all.length <= max) return all;
  const out: Pt[] = [];
  for (let k = 0; k < max; k++) out.push(all[Math.floor((k * all.length) / max)]);
  return out;
}

/** Smallest distance between two point sets. */
function setDist(a: Pt[], b: Pt[]): number {
  let best = Infinity;
  for (const p of a) {
    for (const q of b) {
      const d = (p.x - q.x) * (p.x - q.x) + (p.y - q.y) * (p.y - q.y);
      if (d < best) best = d;
    }
  }
  return best === Infinity ? 0 : Math.sqrt(best);
}

/**
 * Shortest open tour through `n` stops (nearest neighbour, then 2-opt and
 * or-opt until nothing improves). `first` / `last` are the costs of starting
 * and ending at a stop (the fixed neighbours of the run), `d` the cost between
 * two stops.
 */
function shortestTour(n: number, d: (i: number, j: number) => number, first: (i: number) => number, last: (i: number) => number): number[] {
  const left = new Set<number>(Array.from({ length: n }, (_, i) => i));
  let order: number[] = [];
  let cur = -1;
  while (left.size) {
    let bi = -1, bd = Infinity;
    for (const i of left) {
      const c = cur < 0 ? first(i) : d(cur, i);
      if (c < bd) {
        bd = c;
        bi = i;
      }
    }
    order.push(bi);
    left.delete(bi);
    cur = bi;
  }
  if (n < 3) {
    if (n === 2 && first(order[1]) + last(order[0]) < first(order[0]) + last(order[1])) order.reverse();
    return order;
  }
  const total = (o: number[]) => {
    let c = first(o[0]) + last(o[n - 1]);
    for (let i = 1; i < n; i++) c += d(o[i - 1], o[i]);
    return c;
  };
  let best = total(order);
  let budget = Math.max(2000, Math.floor(4e7 / (n * n)));
  let improved = true;
  while (improved && budget-- > 0) {
    improved = false;
    // 2-opt: reverse a stretch
    for (let i = 0; i < n - 1 && !improved; i++) {
      for (let j = i + 1; j < n; j++) {
        const before = (i ? d(order[i - 1], order[i]) : first(order[i])) + (j < n - 1 ? d(order[j], order[j + 1]) : last(order[j]));
        const after = (i ? d(order[i - 1], order[j]) : first(order[j])) + (j < n - 1 ? d(order[i], order[j + 1]) : last(order[i]));
        if (after < before - 1e-6) {
          const cand = [...order.slice(0, i), ...order.slice(i, j + 1).reverse(), ...order.slice(j + 1)];
          best = total(cand);
          order = cand;
          improved = true;
          break;
        }
      }
    }
    if (improved) continue;
    // or-opt: move a chain of 1..3 stops
    for (let len = 1; len <= 3 && !improved; len++) {
      for (let i = 0; i + len <= n && !improved; i++) {
        const chain = order.slice(i, i + len);
        const rest = [...order.slice(0, i), ...order.slice(i + len)];
        for (let j = 0; j <= rest.length; j++) {
          if (j === i) continue;
          const cand = [...rest.slice(0, j), ...chain, ...rest.slice(j)];
          const c = total(cand);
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
  return order;
}

/** Trims and total jump length of the design as it would be stitched now. */
function sequenceScore(d: Design): [number, number] {
  const plan = buildPlan(d, new StitchCache());
  let jump = 0, px = 0, py = 0, has = false;
  for (let i = 0; i < plan.c.length; i++) {
    if (plan.c[i] === JUMP && has) jump += Math.hypot(plan.x[i] - px, plan.y[i] - py);
    if (plan.c[i] === ST) {
      px = plan.x[i];
      py = plan.y[i];
      has = true;
    }
  }
  return [plan.stats.trims, jump];
}

/**
 * Branching / travel optimisation: within each run of same-coloured objects,
 * reorders them so that the connectors between them are as short as possible.
 * Distances are measured between the real outlines (the stitches start and
 * end at the points nearest to the neighbours), and the result is checked
 * against the real stitch plan: the sequence is only changed when that saves
 * trims or jump length.
 */
export function optimizeSequence(d: Design, objs: EmbObject[]) {
  const set = new Set(objs.length ? objs : d.objects);
  for (const o of d.objects) if (set.has(o) && o.kind !== 'manual') o.sp.closestJoin = true;
  const original = d.objects.slice();
  const pts = new Map<EmbObject, Pt[]>();
  const sample = (o: EmbObject) => {
    let p = pts.get(o);
    if (!p) pts.set(o, (p = outlineSample(o, d.objects.length > 200 ? 24 : 48)));
    return p;
  };
  const out: EmbObject[] = [];
  let i = 0;
  while (i < original.length) {
    const o = original[i];
    if (!set.has(o)) {
      out.push(o);
      i++;
      continue;
    }
    let j = i;
    while (j < original.length && set.has(original[j]) && original[j].ci === o.ci && isFillType(original[j].sp.type) === isFillType(o.sp.type)) j++;
    const run = original.slice(i, j);
    // fixed neighbours of the run: only those sewn with the same thread matter
    const prev = out.length && out[out.length - 1].ci === o.ci ? sample(out[out.length - 1]) : null;
    const next = j < original.length && original[j].ci === o.ci ? sample(original[j]) : null;
    const n = run.length;
    const m = new Float64Array(n * n);
    for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) m[a * n + b] = m[b * n + a] = setDist(sample(run[a]), sample(run[b]));
    const first = run.map((r) => (prev ? setDist(prev, sample(r)) : 0));
    const last = run.map((r) => (next ? setDist(sample(r), next) : 0));
    const order = shortestTour(n, (a, b) => m[a * n + b], (a) => first[a], (a) => last[a]);
    for (const k of order) out.push(run[k]);
    i = j;
  }
  // keep the new sequence only when the real stitch plan confirms the gain
  const before = sequenceScore(d);
  d.objects = out;
  const after = sequenceScore(d);
  if (after[0] > before[0] || (after[0] === before[0] && after[1] >= before[1])) d.objects = original;
}

// ---------------------------------------------------------------------------
// Conversions
// ---------------------------------------------------------------------------

/** Both imported files and frozen stitch plans have absolute needle positions. */
function manualBlocks(f: StitchFile, from: number, to: number, color: number) {
  const blocks: { paths: EmbObject['paths']; color: number; stop: boolean }[] = [];
  let paths: EmbObject['paths'] = [];
  let nodes: PNode[] = [];
  let travelBefore: 'jump' | 'trim' | undefined;
  const flushPath = () => {
    if (nodes.length) paths.push({ closed: false, nodes, travelBefore });
    nodes = [];
  };
  const flushBlock = (stop: boolean) => {
    flushPath();
    if (paths.length) blocks.push({ paths, color, stop });
    paths = [];
    travelBefore = undefined;
  };
  for (let i = from; i < to; i++) {
    const c = f.c[i];
    if (c === ST) nodes.push({ x: f.x[i], y: f.y[i] });
    else if (c === JUMP || c === TRIM) {
      const wasTrimmed = !nodes.length && travelBefore === 'trim';
      flushPath();
      if (paths.length) travelBefore = c === TRIM || wasTrimmed ? 'trim' : 'jump';
    } else if (c === COLOR || c === STOP) {
      flushBlock(c === STOP);
      if (c === COLOR) color++;
    } else if (c === END) break;
  }
  flushBlock(false);
  return blocks;
}

/** Freeze the selection in sewing order, retaining thread changes and appliqué stops. */
export function toManualStitches(d: Design, objs: EmbObject[], plan: Plan): EmbObject[] {
  const selected = new Set(objs.map((o) => o.id));
  const ranges = new Map<number, { from: number; to: number; color: number }>();
  let color = 0;
  for (let i = 0; i < plan.c.length; i++) {
    const id = plan.o[i];
    if (selected.has(id)) {
      const range = ranges.get(id);
      if (range) range.to = i + 1;
      else ranges.set(id, { from: i, to: i + 1, color });
    }
    if (plan.c[i] === COLOR) color++;
  }
  const out: EmbObject[] = [];
  d.objects = d.objects.flatMap((o) => {
    const range = ranges.get(o.id);
    if (!range) return [o];
    const blocks = manualBlocks(plan, range.from, range.to, range.color);
    if (!blocks.length) return [o];
    const group = o.group || (blocks.length > 1 ? d.nextGroup++ : 0);
    return blocks.map((block, i) => {
      const ci = o.stroke && plan.colors[block.color] !== colorOf(d, o) ? o.stroke.ci : o.ci;
      const m = makeObject(d, 'manual', block.paths, 'manual', ci, o.name + ' (stitches)');
      m.sp.tieIn = m.sp.tieOff = m.sp.closestJoin = false;
      m.group = group;
      m.locked = o.locked;
      m.stopAfter = block.stop || (i === blocks.length - 1 && o.stopAfter);
      if (i === blocks.length - 1) m.trimAfter = o.trimAfter;
      out.push(m);
      return m;
    });
  });
  return out;
}

/** Imports a decoded machine file as manual-stitch objects (one per colour block). */
export function importStitchFile(d: Design, f: StitchFile, name: string): EmbObject[] {
  const out = manualBlocks(f, 0, f.c.length, 0).map(({ paths, color, stop }) => {
    const ci = ensureColor(d, f.colors[color] ?? '#000000');
    const o = makeObject(d, 'manual', paths, 'manual', ci, `${name} · colour ${color + 1}`);
    o.sp.tieIn = o.sp.tieOff = o.sp.closestJoin = false;
    if (stop) o.stopAfter = true;
    return o;
  });
  if (out.length > 1) {
    const g = d.nextGroup++;
    for (const o of out) o.group = g;
  }
  d.objects.push(...out);
  return out;
}

export interface TraceToObjectsOptions {
  fill: StitchType;
  /** Regions narrower than this (mm) are stitched as satin. 0 disables. */
  satinBelow: number;
  outline: 'none' | 'run' | 'triple' | 'satinline';
  outlineColor: string | 'same';
  angleMode: 'fixed' | 'auto' | 'alternate';
  angle: number;
  matchThreads: boolean;
  perColorObject: boolean;
}

export const TRACE_OBJECT_DEFAULTS: TraceToObjectsOptions = {
  fill: 'tatami',
  satinBelow: 6,
  outline: 'none',
  outlineColor: 'same',
  angleMode: 'auto',
  angle: 45,
  matchThreads: true,
  perColorObject: false,
};

/** Principal axis angle (degrees) of a node cloud. */
function principalAngle(pts: Pt[]): number {
  let mx = 0, my = 0;
  for (const p of pts) {
    mx += p.x;
    my += p.y;
  }
  mx /= pts.length;
  my /= pts.length;
  let sxx = 0, syy = 0, sxy = 0;
  for (const p of pts) {
    sxx += (p.x - mx) ** 2;
    syy += (p.y - my) ** 2;
    sxy += (p.x - mx) * (p.y - my);
  }
  return (0.5 * Math.atan2(2 * sxy, sxx - syy) * 180) / Math.PI;
}

/** Turns a trace result into design objects. */
export function traceToObjects(d: Design, tr: TraceResult, opt: TraceToObjectsOptions): EmbObject[] {
  const out: EmbObject[] = [];
  const group = d.nextGroup++;
  let n = 0;
  for (const layer of tr.layers) {
    const hex = opt.matchThreads ? nearestThread(layer.color).rgb : layer.color;
    const ci = ensureColor(d, hex);
    const mkShape = (paths: Path[], area: number) => {
      const flat = flattenPath(paths[0], 1);
      let perim = 0;
      for (let i = 0; i < flat.length; i++) perim += dist(flat[i], flat[(i + 1) % flat.length]);
      const width = perim > 0 ? (2 * area) / perim : 99;
      const narrow = opt.satinBelow > 0 && width * 2 < opt.satinBelow && isFillType(opt.fill);
      const type: StitchType = narrow ? 'satin' : opt.fill;
      const o = makeObject(d, 'shape', paths, type, ci, `${STITCH_LABELS[type].split(' ')[0]} ${++n}`);
      if (opt.angleMode === 'fixed') o.sp.angle = opt.angle;
      else if (opt.angleMode === 'alternate') o.sp.angle = n % 2 ? opt.angle : (opt.angle + 90) % 180;
      else {
        const a = principalAngle(flat);
        o.sp.angle = Math.round((((narrow ? a + 90 : a + 45) % 180) + 180) % 180);
      }
      o.group = group;
      out.push(o);
      if (opt.outline !== 'none') {
        const oc = opt.outlineColor === 'same' ? ci : ensureColor(d, opt.outlineColor);
        const ol = makeObject(d, 'shape', clone(paths), opt.outline, oc, `Outline ${n}`);
        ol.group = group;
        outlines.push(ol);
      }
    };
    const outlines: EmbObject[] = [];
    if (opt.perColorObject) {
      const paths = layer.shapes.flatMap((s) => s.paths);
      if (paths.length) mkShape(paths, layer.shapes.reduce((s, x) => s + x.area, 0));
    } else {
      for (const s of layer.shapes) mkShape(s.paths, s.area);
    }
    out.push(...outlines);
  }
  d.objects.push(...out);
  return out;
}

/** Global density change (Process stitches): scales spacing / length of the given objects. */
export function processDensity(objs: EmbObject[], spacingPct: number, lengthPct: number) {
  for (const o of objs) {
    o.sp.spacing = Math.max(0.15, +(o.sp.spacing * (spacingPct / 100)).toFixed(3));
    o.sp.stitchLen = Math.max(0.5, +(o.sp.stitchLen * (lengthPct / 100)).toFixed(2));
  }
}

/** Re-applies the design's fabric preset to existing objects. */
export function applyFabricToAll(d: Design) {
  for (const o of d.objects) if (o.kind !== 'manual') applyFabric(d, o.sp);
}

/** Two layered accordion fills in two colours (colour blending). */
export function colorBlend(d: Design, o: EmbObject, ci2: number): EmbObject[] {
  if (!isFillType(o.sp.type)) return [];
  o.sp.type = 'tatami';
  o.sp.gradient = 0.6;
  o.sp.gradientProfile = 'linear';
  o.sp.underlay = 'none';
  const top = clone(o);
  top.id = d.nextId++;
  top.ci = ci2;
  top.sp.gradientProfile = 'reverse';
  top.name = o.name + ' blend';
  const g = o.group || d.nextGroup++;
  o.group = top.group = g;
  d.objects.splice(d.objects.indexOf(o) + 1, 0, top);
  return [o, top];
}

/** Drops palette entries that no object uses and re-indexes objects. */
export function cleanPalette(d: Design) {
  const used = [...new Set(d.objects.flatMap((o) => (o.stroke ? [o.ci, o.stroke.ci] : [o.ci])))].sort((a, b) => a - b);
  const map = new Map<number, number>();
  used.forEach((ci, i) => map.set(ci, i));
  for (const cw of d.colorways) cw.colors = used.map((ci) => cw.colors[ci] ?? '#000000');
  for (const o of d.objects) {
    o.ci = map.get(o.ci) ?? 0;
    if (o.stroke) o.stroke.ci = map.get(o.stroke.ci) ?? 0;
  }
  if (!palette(d).length) for (const cw of d.colorways) cw.colors.push('#000000');
}

export { colorOf };
