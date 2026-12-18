import { describe, expect, it } from 'vitest';
import { readJef, writeJef } from '../src/core/io/stitchfile';
import { Path, makeObject, makeStyledObject, newDesign, palette } from '../src/core/model';
import { importStitchFile, toManualStitches } from '../src/core/ops';
import { COLOR, END, JUMP, ST, STOP, TRIM, StitchCache, buildPlan } from '../src/core/stitch/plan';
import { exportSvg } from '../src/ui/svgio';

const line = (...xs: number[]): Path => ({ closed: false, nodes: xs.map((x) => ({ x, y: 0 })) });
const square: Path = { closed: true, nodes: [{ x: 0, y: 0 }, { x: 12, y: 0 }, { x: 12, y: 12 }, { x: 0, y: 12 }] };

describe('manual stitches', () => {
  it('keeps fill, outline, colourway indices and stops when freezing just one object', () => {
    const d = newDesign();
    const first = makeObject(d, 'shape', [line(-15, -12)], 'run', 3);
    const shape = makeStyledObject(d, [square], true, 'tatami', 1, 'applique', 2, 4);
    d.objects.push(first, shape);
    const before = buildPlan(d, new StitchCache());
    expect(before.stats.stops).toBe(2);
    const result = toManualStitches(d, [shape], before);
    expect(result.map((o) => o.ci)).toEqual([1, 4, 4, 4]);
    expect(result.every((o) => !o.stroke && o.kind === 'manual')).toBe(true);
    expect(d.objects[0]).toBe(first);
    const after = buildPlan(d, new StitchCache());
    expect(after.c).toEqual(before.c);
    expect(after.x).toEqual(before.x);
    expect(after.y).toEqual(before.y);
    expect(after.colors).toEqual(before.colors);
  });

  it('retains explicit jumps, trims, isolated needle drops and repeated points', () => {
    const d = newDesign();
    const c = [JUMP, ST, ST, JUMP, ST, TRIM, JUMP, ST, ST, JUMP, ST, STOP, JUMP, ST, COLOR, JUMP, ST, TRIM, END];
    const x = [0, 0, 0, 1, 1, 1, 2, 2, 3, 10, 10, 10, 11, 11, 11, 12, 12, 12, 12];
    const colors = palette(d).slice(0, 2);
    importStitchFile(d, { c, x, y: x.map(() => 0), colors }, 'test');
    const plan = buildPlan(d, new StitchCache());
    expect(plan.c).toEqual(c);
    expect(plan.x).toEqual(x);
    expect(plan.colors).toEqual(colors);
    expect(plan.stats.maxStitch).toBe(1);
  });

  it('splits sewn travel at the configured maximum even with trimming disabled', () => {
    const d = newDesign();
    d.settings.maxStitch = 3;
    const a = makeObject(d, 'manual', [line(0, 2)], 'manual', 0);
    a.trimAfter = 'never';
    d.objects.push(a, makeObject(d, 'manual', [line(21, 22)], 'manual', 0));
    const plan = buildPlan(d, new StitchCache());
    expect(plan.stats.maxStitch).toBeLessThanOrEqual(3);
    expect(plan.stats.jumps).toBe(1);
    expect(plan.stats.trims).toBe(1);
    expect(plan.stats.x1).toBe(22);
  });
});

describe('production export', () => {
  it('rebuilds the selected sequence without hidden objects or other colours', () => {
    const d = newDesign();
    const a = makeObject(d, 'manual', [line(-30, -22)], 'manual', 0);
    const b = makeObject(d, 'manual', [line(0, 2)], 'manual', 1);
    const c = makeObject(d, 'manual', [line(3, 5)], 'manual', 2);
    c.visible = false;
    d.objects.push(a, b, c);
    const plan = buildPlan(d, new StitchCache(), new Set([b.id, c.id]));
    expect(plan.colors).toEqual([palette(d)[1]]);
    expect(plan.stats.width).toBe(2);
    expect(readJef(writeJef(plan)).c.filter((c) => c === ST)).toHaveLength(2);
  });

  it.each([[50, 1], [51, 0], [110, 0], [126, 3], [140, 2], [200, 4], [210, 4]])(
    'chooses the smallest containing JEF hoop for a %d mm design', (width, code) => {
      const d = newDesign();
      d.objects.push(makeObject(d, 'manual', [line(0, width)], 'manual', 0));
      const bytes = writeJef(buildPlan(d, new StitchCache()));
      expect(new DataView(bytes.buffer).getUint32(0x20, true)).toBe(code);
    },
  );

  it('includes the offset when the design is not centred', () => {
    const d = newDesign();
    d.objects.push(makeObject(d, 'manual', [line(73, 79)], 'manual', 0));
    const bytes = writeJef(buildPlan(d, new StitchCache()), { center: false, hoop: d.hoop });
    expect(new DataView(bytes.buffer).getUint32(0x20, true)).toBe(4);
  });

  it('exports SVG outlines and marks generated preview lines for re-import', () => {
    const d = newDesign();
    d.objects.push(makeStyledObject(d, [square], true, 'tatami', 0, 'auto', 2.5, 1));
    const svg = exportSvg(d, buildPlan(d, new StitchCache()), true);
    expect(svg).toContain('fill="#0B2F84" fill-rule="evenodd" stroke="#FF0000" stroke-width="2.5"');
    expect(svg).toContain('data-mbro-preview="true"');
  });
});
