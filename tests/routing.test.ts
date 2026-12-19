import { describe, expect, it } from 'vitest';
import { newDesign, makeObject, Design } from '../src/core/model';
import { StitchCache, buildPlan, ST, JUMP } from '../src/core/stitch/plan';
import { generateObject } from '../src/core/stitch/generate';
import { Router } from '../src/core/stitch/route';
import { optimizeSequence } from '../src/core/ops';
import { Path, Poly, dist, pointInRings, polyLength } from '../src/core/geom';

const rect = (x0: number, y0: number, x1: number, y1: number): Path => ({ closed: true, nodes: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }] });
const poly = (p: Path): Poly => p.nodes.map(({ x, y }) => ({ x, y }));

/** A frame with three windows: narrow bars that the inset underlay breaks into islands. */
const frame = (): Path[] => [rect(0, 0, 60, 40), rect(4, 4, 20, 36), rect(23, 4, 39, 36), rect(42, 4, 56, 36)];

/** Number of gaps between the blocks of one object (each one is a trim or a jump). */
function gaps(blocks: { pts: { x: number; y: number }[] }[]): number {
  let n = 0;
  for (let i = 1; i < blocks.length; i++) if (dist(blocks[i - 1].pts[blocks[i - 1].pts.length - 1], blocks[i].pts[0]) > 0.05) n++;
  return n;
}

describe('router', () => {
  const rings = frame().map(poly);
  const router = new Router(rings);
  it('walks around a hole instead of crossing it', () => {
    const a = { x: 2, y: 20 }, b = { x: 21.5, y: 20 };
    const path = router.path(a, b)!;
    expect(path).not.toBeNull();
    expect(polyLength(path)).toBeGreaterThan(dist(a, b) + 10);
    expect(polyLength(path)).toBeLessThan(60);
    // every part of the run stays inside the shape
    for (let i = 1; i < path.length; i++) {
      for (let k = 1; k < 10; k++) {
        const p = { x: path[i - 1].x + ((path[i].x - path[i - 1].x) * k) / 10, y: path[i - 1].y + ((path[i].y - path[i - 1].y) * k) / 10 };
        const near = [-0.4, 0, 0.4].some((dx) => [-0.4, 0, 0.4].some((dy) => pointInRings({ x: p.x + dx, y: p.y + dy }, rings)));
        expect(near).toBe(true);
      }
    }
  });
  it('reports unconnected points', () => {
    const two = new Router([poly(rect(0, 0, 10, 10)), poly(rect(20, 0, 30, 10))]);
    expect(two.path({ x: 5, y: 5 }, { x: 25, y: 5 })).toBeNull();
    const m = two.distances([{ x: 5, y: 5 }, { x: 25, y: 5 }, { x: 5, y: 9 }], 100);
    expect(m[0 * 3 + 1]).toBeGreaterThan(100);
    expect(m[0 * 3 + 2]).toBeLessThan(6);
  });
});

describe('travel inside an object', () => {
  for (const type of ['tatami', 'satin'] as const) {
    for (const underlay of ['edge+tatami', 'edge+zigzag', 'none'] as const) {
      it(`${type} with ${underlay} underlay is one continuous run`, () => {
        const d = newDesign();
        const o = makeObject(d, 'shape', frame(), type, 0);
        o.sp.underlay = underlay;
        o.sp.angle = 30;
        const blocks = generateObject(o, null);
        expect(blocks.length).toBeGreaterThan(0);
        expect(gaps(blocks)).toBe(0);
        // a connected shape needs no trim besides the final one
        d.objects.push(o);
        expect(buildPlan(d, new StitchCache()).stats.trims).toBe(1);
      });
    }
  }
  it('ends next to the following object', () => {
    const d = newDesign();
    const a = makeObject(d, 'shape', [rect(0, 0, 30, 20)], 'tatami', 0);
    const b = makeObject(d, 'shape', [rect(31, 15, 45, 20)], 'tatami', 0);
    a.sp.angle = b.sp.angle = 0;
    d.objects.push(a, b);
    const plan = buildPlan(d, new StitchCache());
    let last = { x: 0, y: 0 };
    for (let i = 0; i < plan.c.length; i++) if (plan.c[i] === ST && plan.o[i] === a.id) last = { x: plan.x[i], y: plan.y[i] };
    expect(last.x).toBeGreaterThan(25);
    expect(last.y).toBeGreaterThan(14);
    expect(plan.stats.trims).toBe(1);
  });
});

describe('sequence optimisation', () => {
  const jumpLength = (d: Design) => {
    const p = buildPlan(d, new StitchCache());
    let j = 0, px = 0, py = 0, has = false;
    for (let i = 0; i < p.c.length; i++) {
      if (p.c[i] === JUMP && has) j += Math.hypot(p.x[i] - px, p.y[i] - py);
      if (p.c[i] === ST) {
        px = p.x[i];
        py = p.y[i];
        has = true;
      }
    }
    return { trims: p.stats.trims, jump: j };
  };
  it('shortens the connectors and never makes the plan worse', () => {
    const d = newDesign();
    // a row of squares, sequenced in a scrambled order
    for (const k of [0, 5, 2, 7, 1, 6, 3, 4]) d.objects.push(makeObject(d, 'shape', [rect(k * 12, 0, k * 12 + 8, 8)], 'tatami', 0));
    const before = jumpLength(d);
    optimizeSequence(d, d.objects);
    const after = jumpLength(d);
    expect(after.trims).toBeLessThanOrEqual(before.trims);
    expect(after.jump).toBeLessThan(before.jump * 0.5);
    const xs = d.objects.map((o) => o.paths[0].nodes[0].x);
    const sorted = xs.slice().sort((p, q) => p - q);
    expect(xs.join() === sorted.join() || xs.join() === sorted.reverse().join()).toBe(true);
  });
});
