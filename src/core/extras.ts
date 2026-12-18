// Production helpers: design check, basting, knockdown stitch, overlap-safe
// colour sort and multi-hooping (splitting a design over several hoopings).

import { BBox, Poly, Pt, bboxOfPolys, exRings, matTranslate, offsetRings, polyArea, toExPolys } from './geom';
import { Design, EmbObject, clone, colorOf, ensureColor, hoopSize, isFillType, makeObject } from './model';
import { objectBBox, polyToPath, ringsOf, transformObject } from './ops';
import { Plan, ST, StitchCache, buildPlan } from './stitch/plan';

// ---------------------------------------------------------------------------
// Design check
// ---------------------------------------------------------------------------
export type FixId = 'center' | 'overlaps' | 'colorsort' | 'fabric' | 'knockdown' | 'optimize' | 'split';

export interface Issue {
  level: 'error' | 'warn' | 'info';
  title: string;
  detail: string;
  /** Objects involved (for "Select"). */
  ids?: number[];
  /** Where to look (design coordinates). */
  at?: Pt;
  fix?: FixId;
  fixLabel?: string;
}

/** Largest sewing field a plain JEF file can declare. */
export const JEF_MAX = { w: 200, h: 200 };

export interface DensityCell {
  x: number;
  y: number;
  /** Thread length per area (mm / mm²); a normal single fill is about 2.5. */
  v: number;
}

/** Top-stitch thread coverage on a square grid. */
export function densityGrid(plan: Plan, cell = 2): DensityCell[] {
  const m = new Map<string, number>();
  let px = 0, py = 0, prev = false;
  for (let i = 0; i < plan.x.length; i++) {
    const x = plan.x[i], y = plan.y[i];
    if (plan.c[i] === ST) {
      if (prev && !plan.u[i]) {
        const l = Math.hypot(x - px, y - py);
        const n = Math.max(1, Math.ceil(l / (cell / 2)));
        for (let k = 0; k < n; k++) {
          const t = (k + 0.5) / n;
          const key = Math.floor((px + (x - px) * t) / cell) + ',' + Math.floor((py + (y - py) * t) / cell);
          m.set(key, (m.get(key) ?? 0) + l / n);
        }
      }
      prev = true;
    } else prev = false;
    px = x;
    py = y;
  }
  const out: DensityCell[] = [];
  for (const [k, len] of m) {
    const [cx, cy] = k.split(',').map(Number);
    out.push({ x: (cx + 0.5) * cell, y: (cy + 0.5) * cell, v: len / (cell * cell) });
  }
  return out;
}

const overlap = (a: BBox, b: BBox, margin = 0) => a.x0 < b.x1 - margin && b.x0 < a.x1 - margin && a.y0 < b.y1 - margin && b.y0 < a.y1 - margin;

export function checkDesign(d: Design, plan: Plan): Issue[] {
  const out: Issue[] = [];
  const s = plan.stats;
  const hoop = hoopSize(d);
  if (!s.stitches) {
    out.push({ level: 'info', title: 'The design has no stitches', detail: 'Draw or auto-digitize something first.' });
    return out;
  }
  const visible = d.objects.filter((o) => o.visible && (o.sp.type !== 'none' || o.stroke));

  // ---- hoop
  const tooBig = s.width > hoop.w || s.height > hoop.h;
  if (tooBig) {
    out.push({
      level: 'error',
      title: 'Design is larger than the hoop',
      detail: `${s.width.toFixed(1)} × ${s.height.toFixed(1)} mm does not fit ${hoop.w} × ${hoop.h} mm. Choose a larger hoop, scale the design down, or split it over several hoopings.`,
      fix: 'split',
      fixLabel: 'Multi-hooping…',
    });
  } else if (s.x0 < -hoop.w / 2 || s.x1 > hoop.w / 2 || s.y0 < -hoop.h / 2 || s.y1 > hoop.h / 2) {
    out.push({ level: 'error', title: 'Design crosses the hoop edge', detail: 'It fits the hoop but is not centred in it.', fix: 'center', fixLabel: 'Centre in hoop' });
  } else {
    const m = Math.min(s.x0 + hoop.w / 2, hoop.w / 2 - s.x1, s.y0 + hoop.h / 2, hoop.h / 2 - s.y1);
    if (m < 2 && !(s.width > hoop.w - 4 || s.height > hoop.h - 4)) out.push({ level: 'warn', title: 'Design is very close to the hoop edge', detail: `Only ${m.toFixed(1)} mm clearance on one side.`, fix: 'center', fixLabel: 'Centre in hoop' });
  }
  if (!tooBig && (s.width > JEF_MAX.w || s.height > JEF_MAX.h)) {
    out.push({ level: 'warn', title: 'Larger than the biggest standard JEF hoop', detail: `JEF files declare hoops up to ${JEF_MAX.w} × ${JEF_MAX.h} mm. Whether a larger design loads depends on the machine model; splitting it into hoopings is the safe route.`, fix: 'split', fixLabel: 'Multi-hooping…' });
  }

  if (s.stitches > 100000) out.push({ level: 'warn', title: `${s.stitches.toLocaleString('en-US')} stitches`, detail: 'JEF files are commonly limited to 100,000 stitches. Lower the density, remove overlaps or split the design.', fix: 'overlaps', fixLabel: 'Remove overlaps' });
  if (s.colorChanges + s.stops > 254) out.push({ level: 'error', title: 'Too many thread changes', detail: 'A JEF file holds at most 254 thread changes and stops.', fix: 'colorsort', fixLabel: 'Smart colour sort' });
  if (!tooBig && !d.hoopRotated && s.width > s.height * 1.15 && hoop.h > hoop.w && s.height <= hoop.w && s.width <= hoop.h) out.push({ level: 'info', title: 'Landscape design in a portrait hoop', detail: 'The machine will not turn the design for you. The export dialog rotates the file by 90° when that is needed to fit.' });

  // ---- density
  const cells = densityGrid(plan, 2);
  const hot = cells.filter((c) => c.v > 6.5);
  if (hot.length >= 3) {
    const worst = hot.reduce((a, b) => (b.v > a.v ? b : a));
    const ids = visible.filter((o) => { const b = objectBBox(o); return hot.some((c) => c.x >= b.x0 && c.x <= b.x1 && c.y >= b.y0 && c.y <= b.y1); }).map((o) => o.id);
    out.push({
      level: hot.length > 12 || worst.v > 9 ? 'error' : 'warn',
      title: 'Very dense areas',
      detail: `${(hot.length * 4).toFixed(0)} mm² carry more than about 2½ layers of stitching (peak ${(worst.v / 2.5).toFixed(1)} layers). Expect thread breaks, needle deflection and stiff, puckered fabric.`,
      ids,
      at: { x: worst.x, y: worst.y },
      fix: 'overlaps',
      fixLabel: 'Remove overlaps',
    });
  }

  // ---- stitch lengths
  let long = 0, tiny = 0, px = 0, py = 0, prev = false;
  const longIds = new Set<number>();
  for (let i = 0; i < plan.x.length; i++) {
    if (plan.c[i] === ST) {
      if (prev) {
        const l = Math.hypot(plan.x[i] - px, plan.y[i] - py);
        if (l > 7.5) {
          long++;
          longIds.add(plan.o[i]);
        } else if (l < 0.5 && l > 0.01) tiny++;
      }
      prev = true;
    } else prev = false;
    px = plan.x[i];
    py = plan.y[i];
  }
  if (long > 0) out.push({ level: 'warn', title: `${long} stitches longer than 7.5 mm`, detail: 'Long floats snag and loop in use. Lower "Auto split above" on wide satins or switch the object to a tatami fill.', ids: [...longIds] });
  if (tiny > s.stitches * 0.04 && tiny > 40) out.push({ level: 'warn', title: `${tiny} stitches shorter than 0.5 mm`, detail: 'Many tiny stitches cause thread breaks and bird-nesting. Raise the small stitch filter in Design settings or simplify small details.' });

  // ---- satin widths and lettering
  const widthOf = (o: EmbObject) => (o.sp.type === 'satinline' ? o.sp.width : o.stroke?.sp.type === 'satinline' ? o.stroke.sp.width : null);
  const narrow = visible.filter((o) => { const w = widthOf(o); return w !== null && w < 1; });
  if (narrow.length) out.push({ level: 'warn', title: `${narrow.length} satin line(s) narrower than 1 mm`, detail: 'Satin this narrow sinks into the fabric and may cut it. Use a run or triple run instead, or widen it to at least 1.2 mm.', ids: narrow.map((o) => o.id) });
  const wide = visible.filter((o) => { const w = widthOf(o); return w !== null && w > 9 && (o.sp.type === 'satinline' ? o.sp : o.stroke!.sp).maxStitch === 0; });
  if (wide.length) out.push({ level: 'warn', title: `${wide.length} satin line(s) wider than 9 mm without auto split`, detail: 'Turn auto split back on so the stitches are divided.', ids: wide.map((o) => o.id) });
  const smallText = visible.filter((o) => o.kind === 'text' && o.text && o.text.size < 5 && (o.sp.type === 'satin' || o.sp.type === 'tatami'));
  if (smallText.length) out.push({ level: 'warn', title: 'Lettering smaller than 5 mm', detail: 'Filled letters this small close up. Use a run stitch, a simpler font, 60 wt thread with a 65/9 needle, or make the text bigger.', ids: smallText.map((o) => o.id) });

  // ---- fabric related
  const stretchy = ['knit', 'pique', 'fleece', 'towel'].includes(d.settings.fabric);
  const bare = visible.filter((o) => {
    if (o.kind === 'manual') return false;
    const b = objectBBox(o);
    const big = Math.min(b.x1 - b.x0, b.y1 - b.y0) > 4;
    return big && (o.sp.type === 'tatami' || o.sp.type === 'satin') && o.sp.underlay === 'none';
  });
  if (bare.length) out.push({ level: stretchy ? 'warn' : 'info', title: `${bare.length} fill(s) without underlay`, detail: 'Underlay anchors the fabric to the stabiliser and stops the cover stitches from sinking or shifting.', ids: bare.map((o) => o.id), fix: 'fabric', fixLabel: 'Apply fabric settings' });
  if (['fleece', 'towel'].includes(d.settings.fabric) && !d.objects.some((o) => o.name.startsWith('Knockdown'))) {
    out.push({ level: 'info', title: 'High-pile fabric without a knockdown stitch', detail: 'A light knockdown layer flattens the pile so the design does not disappear into it. Use water-soluble topping as well.', fix: 'knockdown', fixLabel: 'Add knockdown' });
  }

  // ---- sequence
  const blocks = plan.colors.length;
  const distinct = new Set(plan.colors).size;
  if (blocks > distinct) {
    const saved = blocks - smartColorSort(clone(d), true).blocks;
    if (saved > 0) out.push({ level: 'info', title: `${saved} thread change(s) can be saved`, detail: `The design uses ${distinct} colours in ${blocks} colour blocks. Reordering keeps every overlap as it is.`, fix: 'colorsort', fixLabel: 'Smart colour sort' });
  }
  if (s.trims > 25 && s.trims > visible.length * 0.6) out.push({ level: 'info', title: `${s.trims} trims`, detail: 'Every trim costs time and leaves two thread tails. Optimising the sequence shortens the travel between objects.', fix: 'optimize', fixLabel: 'Optimise sequence' });

  if (!out.length) out.push({ level: 'info', title: 'No problems found', detail: 'Still make a test stitch-out on the real fabric and stabiliser.' });
  const rank = { error: 0, warn: 1, info: 2 };
  return out.sort((a, b) => rank[a.level] - rank[b.level]);
}

// ---------------------------------------------------------------------------
// Overlap-safe colour sort
// ---------------------------------------------------------------------------
/**
 * Reorders objects to minimise thread changes without changing which object
 * lies on top of which: an object never moves in front of / behind another
 * one that it overlaps. With `dry` the design is left untouched.
 */
export function smartColorSort(d: Design, dry = false): { blocks: number } {
  const objs = d.objects;
  const n = objs.length;
  const boxes = objs.map(objectBBox);
  const colorKey = (o: EmbObject) => `${o.ci}`;
  // deps[j] = objects that must be stitched before j
  const deps: number[][] = objs.map(() => []);
  for (let j = 0; j < n; j++) for (let i = 0; i < j; i++) if (objs[i].ci !== objs[j].ci && overlap(boxes[i], boxes[j], 0.3)) deps[j].push(i);
  // objects with a stroke in another colour, groups and stops stay where they are relative to everything they touch
  const done = new Array<boolean>(n).fill(false);
  const order: number[] = [];
  let cur = '';
  while (order.length < n) {
    const ready: number[] = [];
    for (let j = 0; j < n; j++) if (!done[j] && deps[j].every((i) => done[i])) ready.push(j);
    let pick = ready.filter((j) => colorKey(objs[j]) === cur);
    if (!pick.length) {
      // choose the colour that unlocks the most work, earliest object first on ties
      const count = new Map<string, number>();
      for (const j of ready) count.set(colorKey(objs[j]), (count.get(colorKey(objs[j])) ?? 0) + 1);
      let best = ready[0];
      for (const j of ready) if ((count.get(colorKey(objs[j])) ?? 0) > (count.get(colorKey(objs[best])) ?? 0)) best = j;
      cur = colorKey(objs[best]);
      pick = ready.filter((j) => colorKey(objs[j]) === cur);
    }
    for (const j of pick) {
      done[j] = true;
      order.push(j);
    }
  }
  let blocks = 0, last = '';
  for (const j of order) {
    const o = objs[j];
    if (!o.visible || (o.sp.type === 'none' && !o.stroke)) continue;
    for (const k of o.stroke && o.sp.type !== 'none' ? [`${o.ci}`, `${o.stroke.ci}`] : [o.sp.type === 'none' && o.stroke ? `${o.stroke.ci}` : `${o.ci}`]) {
      if (k !== last) blocks++;
      last = k;
    }
  }
  if (!dry) d.objects = order.map((j) => objs[j]);
  return { blocks };
}

// ---------------------------------------------------------------------------
// Basting and knockdown
// ---------------------------------------------------------------------------
/** Adds a long-stitch basting box around the whole design, stitched first. */
export function addBasting(d: Design, plan: Plan, margin = 5, stitchLen = 6): EmbObject | null {
  const s = plan.stats;
  if (!s.stitches) return null;
  d.objects = d.objects.filter((o) => o.name !== 'Basting box');
  const x0 = s.x0 - margin, y0 = s.y0 - margin, x1 = s.x1 + margin, y1 = s.y1 + margin;
  const first = d.objects.find((o) => o.visible && o.sp.type !== 'none');
  const o = makeObject(d, 'shape', [{ nodes: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }], closed: true }], 'run', first?.ci ?? 0, 'Basting box');
  o.sp.stitchLen = stitchLen;
  o.sp.closestJoin = false;
  o.trimAfter = 'always';
  d.objects.unshift(o);
  return o;
}

/**
 * Adds a light, open fill under the given objects (or the whole design) that
 * flattens the pile of towels and fleece. Stitched first, in a colour close to
 * the fabric.
 */
export function addKnockdown(d: Design, objs: EmbObject[], margin = 3, spacing = 2, crosshatch = true): EmbObject[] {
  const src = (objs.length ? objs : d.objects).filter((o) => o.visible && !o.name.startsWith('Knockdown') && o.name !== 'Basting box');
  const rings: Poly[] = [];
  for (const o of src) {
    if (o.kind === 'manual') {
      const b = objectBBox(o);
      rings.push([{ x: b.x0, y: b.y0 }, { x: b.x1, y: b.y0 }, { x: b.x1, y: b.y1 }, { x: b.x0, y: b.y1 }]);
    } else rings.push(...ringsOf(o));
  }
  if (!rings.length) return [];
  // grow, merge and drop the holes so the pile is flattened everywhere under the design
  const grown = offsetRings(toExPolys(rings, 'nonzero').flatMap(exRings), margin);
  const outers = toExPolys(grown.map((e) => e.outer), 'nonzero').filter((e) => Math.abs(polyArea(e.outer)) > 4);
  if (!outers.length) return [];
  const fabric = d.colorways[d.colorway].fabric || '#FFFFFF';
  const ci = ensureColor(d, fabric);
  const out: EmbObject[] = [];
  for (const angle of crosshatch ? [45, 135] : [45]) {
    const o = makeObject(d, 'shape', outers.map((e) => polyToPath(e.outer, 0.15)), 'tatami', ci, 'Knockdown');
    o.sp.spacing = spacing;
    o.sp.stitchLen = 3.5;
    o.sp.angle = angle;
    o.sp.underlay = 'none';
    o.sp.pullComp = 0;
    o.sp.pattern = 'standard';
    out.push(o);
  }
  const basting = d.objects.findIndex((o) => o.name === 'Basting box');
  d.objects.splice(basting + 1, 0, ...out);
  return out;
}

// ---------------------------------------------------------------------------
// Multi-hooping
// ---------------------------------------------------------------------------
export interface Hooping {
  /** Hoop centre in design coordinates. */
  cx: number;
  cy: number;
  ids: number[];
}

export interface SplitResult {
  hoopings: Hooping[];
  /** Objects too large for a single hooping. */
  unplaced: number[];
  cols: number;
  rows: number;
  /** Registration marks shared by consecutive hoopings (design coordinates). */
  marks: Pt[][];
}

const fitsIn = (b: BBox, cx: number, cy: number, w: number, h: number) => b.x0 >= cx - w / 2 && b.x1 <= cx + w / 2 && b.y0 >= cy - h / 2 && b.y1 <= cy + h / 2;

/**
 * Lays out the smallest grid of hoop positions that covers the design and
 * assigns every object to one hooping. Objects are never cut: one that does
 * not fit inside a single sewing field is reported as unplaced.
 */
export function planHoopings(d: Design, overlapMm = 20, margin = 3): SplitResult {
  const hoop = hoopSize(d);
  const w = hoop.w - margin * 2, h = hoop.h - margin * 2;
  const objs = d.objects.filter((o) => o.visible && (o.sp.type !== 'none' || o.stroke));
  const boxes = new Map(objs.map((o) => [o.id, objectBBox(o)]));
  const all = bboxOfPolys([[...boxes.values()].flatMap((b) => [{ x: b.x0, y: b.y0 }, { x: b.x1, y: b.y1 }])]);
  const W = all.x1 - all.x0, H = all.y1 - all.y0;
  const count = (len: number, field: number) => (len <= field ? 1 : Math.ceil((len - overlapMm) / Math.max(1, field - overlapMm)));
  const cols = count(W, w), rows = count(H, h);
  const centre = (lo: number, len: number, field: number, n: number, i: number) => (n === 1 ? lo + len / 2 : lo + field / 2 + ((len - field) * i) / (n - 1));
  const hoopings: Hooping[] = [];
  for (let r = 0; r < rows; r++) {
    for (let k = 0; k < cols; k++) {
      const c = r % 2 === 0 ? k : cols - 1 - k; // serpentine, so consecutive hoopings are neighbours
      hoopings.push({ cx: centre(all.x0, W, w, cols, c), cy: centre(all.y0, H, h, rows, r), ids: [] });
    }
  }
  const unplaced: number[] = [];
  for (const o of objs) {
    const b = boxes.get(o.id)!;
    const mx = (b.x0 + b.x1) / 2, my = (b.y0 + b.y1) / 2;
    let best = -1, bd = Infinity;
    hoopings.forEach((hp, i) => {
      if (!fitsIn(b, hp.cx, hp.cy, w, h)) return;
      const dd = Math.hypot(hp.cx - mx, hp.cy - my);
      if (dd < bd) {
        bd = dd;
        best = i;
      }
    });
    if (best < 0) unplaced.push(o.id);
    else hoopings[best].ids.push(o.id);
  }
  // registration marks: two points inside the overlap of each pair of consecutive hoopings
  const marks: Pt[][] = [];
  for (let i = 0; i + 1 < hoopings.length; i++) {
    const a = hoopings[i], b = hoopings[i + 1];
    const x0 = Math.max(a.cx, b.cx) - w / 2, x1 = Math.min(a.cx, b.cx) + w / 2, y0 = Math.max(a.cy, b.cy) - h / 2, y1 = Math.min(a.cy, b.cy) + h / 2;
    if (x1 - x0 < 6 || y1 - y0 < 6) {
      marks.push([]);
      continue;
    }
    const horizontal = Math.abs(a.cx - b.cx) > Math.abs(a.cy - b.cy);
    const mx = (x0 + x1) / 2, my = (y0 + y1) / 2;
    marks.push(horizontal ? [{ x: mx, y: y0 + 4 }, { x: mx, y: y1 - 4 }] : [{ x: x0 + 4, y: my }, { x: x1 - 4, y: my }]);
  }
  return { hoopings: hoopings.filter((hp, i) => hp.ids.length || i === 0), unplaced, cols, rows, marks: hoopings.some((hp, i) => !hp.ids.length && i > 0) ? [] : marks };
}

const crossAt = (d: Design, p: Pt, ci: number, name: string): EmbObject => {
  const r = 3;
  const o = makeObject(d, 'shape', [
    { nodes: [{ x: p.x - r, y: p.y }, { x: p.x + r, y: p.y }, { x: p.x, y: p.y }, { x: p.x, y: p.y - r }, { x: p.x, y: p.y + r }], closed: false },
  ], 'run', ci, name);
  o.sp.stitchLen = 3;
  o.sp.closestJoin = false;
  o.trimAfter = 'always';
  return o;
};

/**
 * Builds one design per hooping, centred on its hoop. With `marks`, hooping N
 * ends by stitching two registration crosses and hooping N+1 starts by
 * stitching the same crosses (followed by a STOP), so the fabric can be
 * re-hooped until the needle drops into the existing crosses.
 */
export function splitDesign(d: Design, split: SplitResult, marks = true): { design: Design; plan: Plan; hooping: Hooping }[] {
  const out: { design: Design; plan: Plan; hooping: Hooping }[] = [];
  split.hoopings.forEach((hp, i) => {
    const part = clone({ ...d, bg: null });
    part.name = `${d.name} ${i + 1}`;
    const keep = new Set(hp.ids);
    part.objects = part.objects.filter((o) => keep.has(o.id));
    const ci = part.objects[0]?.ci ?? 0;
    if (marks) {
      const before = split.marks[i - 1] ?? [], after = split.marks[i] ?? [];
      if (before.length) {
        const cs = before.map((p, k) => crossAt(part, p, ci, `Registration ${i}-${k + 1}`));
        cs[cs.length - 1].stopAfter = true;
        part.objects.unshift(...cs);
      }
      if (after.length) part.objects.push(...after.map((p, k) => crossAt(part, p, part.objects[part.objects.length - 1]?.ci ?? ci, `Registration ${i + 1}-${k + 1}`)));
    }
    const m = matTranslate(-hp.cx, -hp.cy);
    for (const o of part.objects) transformObject(o, m);
    out.push({ design: part, plan: buildPlan(part, new StitchCache()), hooping: hp });
  });
  return out;
}

export { colorOf, isFillType };
