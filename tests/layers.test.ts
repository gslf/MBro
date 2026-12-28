import { describe, expect, it } from 'vitest';
import { flattenPath, pointInRings, polyArea, segmentBezier } from '../src/core/geom';
import { readProject } from '../src/core/io/project';
import { defaultParams, hasFill, isLine, newDesign, palette, strokeParams } from '../src/core/model';
import { TRACE_OBJECT_DEFAULTS, moveInSequence, traceToObjects } from '../src/core/ops';
import { buildPlan, StitchCache, ST } from '../src/core/stitch/plan';
import { generateObject } from '../src/core/stitch/generate';
import { linkBorders } from '../src/core/vectorize/borders';
import { svgPaths, splitIslands } from '../src/core/vectorize/svg';
import { VECTORIZE_DEFAULTS, vectorize } from '../src/core/vectorize/trace';

function trace(pixel: (x: number, y: number) => number[] | null, settings = {}) {
  const width = 160, height = 100;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const rgb = pixel(x, y);
    data.set(rgb ? [...rgb, 255] : [0, 0, 255, 0], (y * width + x) * 4);
  }
  return vectorize({ data, width, height }, { ...VECTORIZE_DEFAULTS, widthMm: 80, overlap: 0, ...settings });
}

const red = [255, 0, 0], green = [0, 160, 0];
const mixed = () => trace((x, y) => {
  if (y >= 10 && y < 40 && ((x >= 10 && x < 40) || (x >= 50 && x < 80))) return red;
  if (y >= 60 && y < 63 && x >= 10 && x < 110) return red;
  return null;
});

describe('editable bitmap layers', () => {
  it('creates independent shapes and a measured centreline in one colour', () => {
    const tr = mixed();
    expect([tr.layers.length, tr.shapeCount, tr.lineCount]).toEqual([1, 2, 1]);
    const d = newDesign();
    const [a, b, line] = traceToObjects(d, tr, {
      ...TRACE_OBJECT_DEFAULTS, outline: 'zigzag', outlineWidth: 2.4, outlineColor: '#112233',
    });
    expect(d.objects).toHaveLength(3);
    expect(d.objects.every((o) => !o.group)).toBe(true);
    expect(a.stroke?.sp.width).toBe(2.4);
    expect(palette(d)[a.stroke!.ci]).toBe('#112233');
    expect(isLine(line)).toBe(true);
    expect(line.stroke).toBeUndefined();
    expect(line.paths[0].closed).toBe(false);
    expect(line.paths[0].nodes).toHaveLength(2);
    expect(line.sp.type).toBe('satinline');
    expect(line.sp.width).toBeCloseTo(1.5, 1);
    a.sp = defaultParams('cross');
    a.stroke!.sp.width = 3;
    a.paths[0].nodes[0].x -= 5;
    expect(b.sp.type).toBe('tatami');
    expect(b.stroke!.sp.width).toBe(2.4);
    expect(generateObject(a, null).filter((b) => b.stroke).flatMap((b) => b.pts).some((p) => p.x <= a.paths[0].nodes[0].x)).toBe(true);
    moveInSequence(d, [line], 'first');
    const restored = readProject(JSON.stringify(d));
    expect(restored.objects).toEqual([line, a, b]);
    const plan = buildPlan(restored, new StitchCache());
    expect(plan.o[plan.c.indexOf(ST)]).toBe(line.id);
    expect(plan.colors).toContain('#112233');
  });

  it('keeps thin coloured detail beside a different solid colour', () => {
    const tr = trace((x, y) => y < 30 && x < 50 ? red : x > 45 && x < 130 && y === 70 ? green : null);
    expect(tr.layers.map((l) => l.color)).toEqual(['#FF0000', '#00A000']);
    expect(tr.lineCount).toBe(1);
  });

  it('keeps one-pixel diagonals, branches and closed outlines editable', () => {
    const tr = trace((x, y) => {
      if (x === y && x < 35) return red;
      if ((x === 70 && y >= 20 && y <= 80) || (y === 50 && x >= 45 && x <= 95)) return red;
      if (Math.abs(Math.hypot(x - 125, y - 50) - 20) < 1.5) return red;
      return null;
    });
    expect(tr.lineCount).toBe(6);
    expect(tr.shapeCount).toBe(0);
    const d = newDesign();
    const lines = traceToObjects(d, tr, { ...TRACE_OBJECT_DEFAULTS, lineStitch: 'none' });
    expect(lines.every(isLine)).toBe(true);
    expect(lines.filter((o) => o.paths[0].closed)).toHaveLength(1);
    expect(lines.some(hasFill)).toBe(false);
    expect(buildPlan(d, new StitchCache()).stats.stitches).toBe(0);
  });

  it('links only matching borders and retains the original separate layers when a colour is omitted', () => {
    const tr = trace((x, y) => {
      const r = Math.hypot(x - 60, y - 50);
      return r < 30 ? green : r < 33 ? red : null;
    }, { overlap: 0.2 });
    expect(tr.lineCount).toBe(1);
    const layers = linkBorders(tr.layers, tr.scale, 0.2);
    expect(layers).toHaveLength(1);
    const d = newDesign();
    const [badge] = traceToObjects(d, { ...tr, layers }, { ...TRACE_OBJECT_DEFAULTS, matchThreads: false });
    expect(badge.sp.type).toBe('tatami');
    expect(badge.stroke?.sp.type).toBe('satinline');
    expect(palette(d)[badge.stroke!.ci]).toBe('#FF0000');
    expect(tr.layers).toHaveLength(2);
    for (const layer of tr.layers) expect(linkBorders([layer], tr.scale, 0.2)).toEqual([layer]);
  });

  it('honours the width cutoff and retains holes with detection disabled', () => {
    const tr = trace((x, y) => Math.abs(Math.hypot(x - 60, y - 50) - 25) < 2 ? red : null, { lineMaxMm: 0 });
    expect(tr.lineCount).toBe(0);
    expect(tr.layers[0].shapes[0].paths).toHaveLength(2);
  });

  it('fits a disk to four cubic segments within 1% of the pixel area', () => {
    const tr = trace((x, y) => Math.hypot(x - 80, y - 50) < 30 ? red : [255, 255, 255]);
    const layer = tr.layers[0], path = layer.shapes[0].paths[0];
    const expected = layer.pixels * tr.scale ** 2;
    expect(expected).toBe(702.25);
    expect(path.nodes).toHaveLength(4);
    expect(path.nodes.every((n) => n.hi && n.ho)).toBe(true);
    expect(Math.abs(Math.abs(polyArea(flattenPath(path))) / expected - 1)).toBeLessThan(0.01);
  });

  it('does not pull hidden blue into a blurred red edge', () => {
    const tr = trace((x, y) => x > 30 && x < 90 && y >= 10 && y < 80 ? red : null, { blur: 3 });
    expect(tr.layers.map((l) => l.color)).toEqual(['#FF0000']);
    expect(Math.abs(polyArea(flattenPath(tr.layers[0].shapes[0].paths[0])))).toBeCloseTo(59 * 70 / 4, -1);
  });

  it('changes the actual coverage of a running stitch when changing width', () => {
    const d = newDesign();
    const line = traceToObjects(d, mixed(), TRACE_OBJECT_DEFAULTS).find(isLine)!;
    line.sp = strokeParams(d, 'run', 2)!;
    const points = generateObject(line, null).flatMap((b) => b.pts);
    expect(Math.max(...points.map((p) => p.y)) - Math.min(...points.map((p) => p.y))).toBeCloseTo(1.6);
  });
});

describe('SVG geometry', () => {
  it('retains explicit cubic controls and transforms relative moves after close', () => {
    const paths = svgPaths('M10 10h10v10h-10z m20 0c0 10 5 10 5 0s5 -10 5 0', [2, 0, 0, 3, 10, 5]);
    expect(paths[0].nodes).toHaveLength(4);
    expect(paths[1].nodes[0]).toMatchObject({ x: 70, y: 35, ho: { x: 0, y: 30 } });
    expect(segmentBezier(paths[1], 1)?.[1]).toEqual({ x: 80, y: 5 });
  });

  it('splits islands including nested islands while preserving counters', () => {
    const paths = svgPaths('M0 0h90v90h-90Z M5 5h80v80h-80Z M20 20h40v40h-40Z M110 0h10v10h-10Z', [1, 0, 0, 1, 0, 0]);
    expect(splitIslands(paths, 'evenodd').map((p) => p.length)).toEqual([2, 1, 1]);
    expect(splitIslands(paths, 'nonzero').map((p) => p.length)).toEqual([3, 1]);
    const pt = { x: 10, y: 10 }, rings = paths.map((p) => p.nodes);
    expect(pointInRings(pt, rings, 'nonzero')).toBe(true);
    expect(pointInRings(pt, rings, 'evenodd')).toBe(false);
  });
});
