import { describe, expect, it } from 'vitest';
import { Path, bezierPoint, flattenPath, nearestOnPoly, reverseNodes, segmentBezier, splitBezier } from '../src/core/geom';
import { makeStyledObject, newDesign, strokeParams } from '../src/core/model';
import { transformObject } from '../src/core/ops';
import { generateObject } from '../src/core/stitch/generate';
import { StitchCache, buildPlan } from '../src/core/stitch/plan';

const curve = (): Path => ({
  closed: false,
  nodes: [
    { x: 0, y: 0, ho: { x: 10, y: -10 } },
    { x: 30, y: 0, hi: { x: -10, y: -10 }, ho: { x: 5, y: 5 } },
    { x: 50, y: 10 },
  ],
});

describe('Bézier paths', () => {
  it('uses explicit handles as control points', () => {
    const b = segmentBezier(curve(), 0)!;
    expect(b[1]).toEqual({ x: 10, y: -10 });
    expect(b[2]).toEqual({ x: 20, y: -10 });
    expect(bezierPoint(b, 0.5).y).toBeCloseTo(-7.5);
  });
  it('keeps the curve when reversed, split or rotated', () => {
    const a = flattenPath(curve(), 0.5);
    const r = curve();
    reverseNodes(r.nodes);
    for (const q of flattenPath(r, 0.5)) expect(nearestOnPoly(q, a, false).d).toBeLessThan(0.05);
    const [l, rr] = splitBezier(segmentBezier(curve(), 0)!, 0.4);
    expect(l[3]).toEqual(rr[0]);
    expect(nearestOnPoly(l[3], a, false).d).toBeLessThan(0.05);
    const d = newDesign();
    const o = makeStyledObject(d, [curve()], false, 'none', 0, 'auto', 3, 1);
    transformObject(o, [0, 1, -1, 0, 0, 0]);
    for (const q of flattenPath(o.paths[0], 0.5)) expect(nearestOnPoly({ x: q.y, y: -q.x }, a, false).d).toBeLessThan(0.05);
  });
});

describe('stroke and fill', () => {
  it('picks satin or run from the stroke width', () => {
    const d = newDesign();
    expect(strokeParams(d, 'auto', 3)!.type).toBe('satinline');
    expect(strokeParams(d, 'auto', 3)!.width).toBe(3);
    expect(strokeParams(d, 'auto', 0.5)!.type).toBe('run');
    expect(strokeParams(d, 'none', 3)).toBeNull();
  });
  it('stitches the fill first and the stroke after it in its own colour', () => {
    const d = newDesign();
    const sq: Path = { closed: true, nodes: [{ x: 0, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 20 }, { x: 0, y: 20 }] };
    const o = makeStyledObject(d, [sq], true, 'tatami', 0, 'auto', 3, 4);
    d.objects.push(o);
    const blocks = generateObject(o, null);
    const firstStroke = blocks.findIndex((b) => b.stroke);
    expect(firstStroke).toBeGreaterThan(0);
    expect(blocks.slice(firstStroke).every((b) => b.stroke)).toBe(true);
    const plan = buildPlan(d, new StitchCache());
    expect(plan.colors.length).toBe(2);
    const open = makeStyledObject(d, [curve()], false, 'tatami', 0, 'auto', 3, 4);
    expect(open.sp.type).toBe('satinline');
    expect(open.stroke).toBeUndefined();
    expect(generateObject(open, null).reduce((s, b) => s + b.pts.length, 0)).toBeGreaterThan(50);
  });
});
