import { describe, expect, it } from 'vitest';
import { addBasting, addKnockdown, checkDesign, planHoopings, smartColorSort, splitDesign } from '../src/core/extras';
import { Path } from '../src/core/geom';
import { Design, HOOPS, makeObject, newDesign } from '../src/core/model';
import { readJef, writeJef } from '../src/core/io/stitchfile';
import { StitchCache, buildPlan } from '../src/core/stitch/plan';

const rect = (x: number, y: number, w: number, h: number): Path => ({ closed: true, nodes: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }] });
const add = (d: Design, x: number, y: number, w: number, h: number, ci: number) => {
  const o = makeObject(d, 'shape', [rect(x, y, w, h)], 'tatami', ci);
  d.objects.push(o);
  return o;
};
const plan = (d: Design) => buildPlan(d, new StitchCache());

describe('smart colour sort', () => {
  it('merges colour blocks but never reorders overlapping objects', () => {
    const d = newDesign();
    const a = add(d, -40, -40, 20, 20, 0); // blue, alone
    const b = add(d, 0, 0, 20, 20, 1); // red, under c
    const c = add(d, 10, 10, 20, 20, 0); // blue, on top of b
    const e = add(d, -40, 20, 10, 10, 1); // red, alone
    expect(plan(d).colors.length).toBe(4);
    smartColorSort(d);
    const order = d.objects.map((o) => o.id);
    expect(order.indexOf(b.id)).toBeLessThan(order.indexOf(c.id));
    expect(plan(d).colors.length).toBe(2);
    expect(new Set(order)).toEqual(new Set([a.id, b.id, c.id, e.id]));
  });
});

describe('design check', () => {
  it('flags a design that is larger than the hoop and stacked fills', () => {
    const d = newDesign();
    d.hoop = { ...HOOPS.find((h) => h.id === 'a126')! };
    add(d, -90, -20, 180, 40, 0);
    let issues = checkDesign(d, plan(d));
    expect(issues[0].level).toBe('error');
    expect(issues[0].fix).toBe('split');
    const d2 = newDesign();
    for (let i = 0; i < 4; i++) add(d2, -15, -15, 30, 30, i);
    issues = checkDesign(d2, plan(d2));
    expect(issues.some((i) => i.fix === 'overlaps')).toBe(true);
    const d3 = newDesign();
    add(d3, -15, -15, 30, 30, 0);
    expect(checkDesign(d3, plan(d3)).every((i) => i.level === 'info')).toBe(true);
  });
});

describe('basting and knockdown', () => {
  it('are stitched first and surround the design', () => {
    const d = newDesign();
    add(d, -10, -10, 20, 20, 0);
    d.colorways[0].fabric = '#EEEEEE';
    const kd = addKnockdown(d, [], 3, 2, true);
    expect(kd.length).toBe(2);
    addBasting(d, plan(d), 5, 6);
    expect(d.objects[0].name).toBe('Basting box');
    expect(d.objects[1].name).toBe('Knockdown');
    const s = plan(d).stats;
    expect(s.width).toBeGreaterThan(35);
    expect(s.width).toBeLessThan(37.5);
    addBasting(d, plan(d), 5, 6);
    expect(d.objects.filter((o) => o.name === 'Basting box').length).toBe(1);
  });
});

describe('multi-hooping', () => {
  it('covers a wide design with several hoopings that each fit the hoop', () => {
    const d = newDesign();
    d.hoop = { ...HOOPS.find((h) => h.id === 'a126')! };
    for (let i = 0; i < 6; i++) add(d, -150 + i * 50, -20, 40, 40, i % 2);
    const split = planHoopings(d, 20, 3);
    expect(split.hoopings.length).toBeGreaterThanOrEqual(3);
    expect(split.unplaced.length).toBe(0);
    expect(split.hoopings.reduce((s, h) => s + h.ids.length, 0)).toBe(6);
    const parts = splitDesign(d, split, true);
    for (const p of parts) {
      const s = p.plan.stats;
      expect(s.x0).toBeGreaterThanOrEqual(-63);
      expect(s.x1).toBeLessThanOrEqual(63);
      expect(s.y0).toBeGreaterThanOrEqual(-55);
      expect(s.y1).toBeLessThanOrEqual(55);
      const back = readJef(writeJef(p.plan, { center: false, hoop: d.hoop }));
      expect(back.c.filter((c) => c === 0).length).toBe(s.stitches);
    }
    // registration crosses of consecutive files sit on the same fabric position
    const m0 = parts[0].design.objects.filter((o) => o.name.startsWith('Registration')).map((o) => ({ x: o.paths[0].nodes[2].x + parts[0].hooping.cx, y: o.paths[0].nodes[2].y + parts[0].hooping.cy }));
    const m1 = parts[1].design.objects.filter((o) => o.name.startsWith('Registration 1-')).map((o) => ({ x: o.paths[0].nodes[2].x + parts[1].hooping.cx, y: o.paths[0].nodes[2].y + parts[1].hooping.cy }));
    expect(m0.length).toBe(2);
    expect(m1.length).toBe(2);
    m0.forEach((p, i) => { expect(p.x).toBeCloseTo(m1[i].x, 5); expect(p.y).toBeCloseTo(m1[i].y, 5); });
    const big = newDesign();
    big.hoop = { ...HOOPS.find((h) => h.id === 'a126')! };
    add(big, -150, -20, 300, 40, 0);
    expect(planHoopings(big).unplaced.length).toBe(1);
  });
});
