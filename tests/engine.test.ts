import { describe, expect, it } from 'vitest';
import { writeFileSync } from 'node:fs';
import { newDesign, makeObject, FILL_TYPES, OUTLINE_TYPES, Design } from '../src/core/model';
import { StitchCache, buildPlan, ST, JUMP, TRIM, COLOR, STOP } from '../src/core/stitch/plan';
import { readJef, writeJef, writeDst, readDst, writeExp, readExp } from '../src/core/io/stitchfile';
import { Path } from '../src/core/geom';

const rect = (x: number, y: number, w: number, h: number): Path => ({ closed: true, nodes: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }] });
const circle = (cx: number, cy: number, r: number): Path => ({ closed: true, nodes: Array.from({ length: 12 }, (_, i) => ({ x: cx + r * Math.cos((i * Math.PI) / 6), y: cy + r * Math.sin((i * Math.PI) / 6), c: true })) });

function sample(): Design {
  const d = newDesign();
  let i = 0;
  for (const t of FILL_TYPES) {
    const col = i % 4, row = Math.floor(i / 4);
    const o = makeObject(d, 'shape', [circle(-40 + col * 26, -35 + row * 26, 11), circle(-40 + col * 26, -35 + row * 26, 4)], t, i % 5);
    d.objects.push(o);
    i++;
  }
  for (const t of OUTLINE_TYPES) {
    const o = makeObject(d, 'shape', [{ closed: false, nodes: [{ x: -50, y: 40 + i }, { x: -20, y: 45 + i, c: true }, { x: 10, y: 38 + i, c: true }, { x: 50, y: 42 + i }] }], t, i % 5);
    d.objects.push(o);
    i += 1;
  }
  const col = makeObject(d, 'column', [
    { closed: false, nodes: [{ x: -50, y: -52 }, { x: 0, y: -56, c: true }, { x: 50, y: -52 }] },
    { closed: false, nodes: [{ x: -50, y: -48 }, { x: 0, y: -50, c: true }, { x: 50, y: -48 }] },
  ], 'column', 2);
  d.objects.push(col);
  return d;
}

describe('stitch engine', () => {
  const d = sample();
  const plan = buildPlan(d, new StitchCache());
  it('generates stitches for every stitch type', () => {
    const per = new Map<number, number>();
    for (let i = 0; i < plan.c.length; i++) if (plan.c[i] === ST) per.set(plan.o[i], (per.get(plan.o[i]) ?? 0) + 1);
    for (const o of d.objects) {
      console.log(o.sp.type.padEnd(12), per.get(o.id) ?? 0);
      expect(per.get(o.id) ?? 0, o.sp.type).toBeGreaterThan(5);
    }
    for (const v of [...plan.x, ...plan.y]) expect(Number.isFinite(v)).toBe(true);
  });
  it('respects the maximum stitch length', () => {
    expect(plan.stats.maxStitch).toBeLessThanOrEqual(12.01);
    console.log(JSON.stringify({ ...plan.stats, perColor: plan.stats.perColor.length }));
  });
  it('round-trips through JEF', () => {
    const bytes = writeJef(plan, { center: false, date: new Date(2026, 0, 2, 3, 4, 5) });
    writeFileSync('/tmp/claude-1000/s/614731111217/scratchpad/out/sample.jef', bytes);
    const f = readJef(bytes);
    const count = (a: number[], v: number) => a.filter((q) => q === v).length;
    expect(count(f.c, ST)).toBe(count(plan.c, ST));
    expect(count(f.c, COLOR)).toBe(count(plan.c, COLOR));
    expect(count(f.c, STOP)).toBe(count(plan.c, STOP));
    expect(count(f.c, TRIM)).toBe(count(plan.c, TRIM));
    // positions agree within rounding
    const a: number[][] = [], b: number[][] = [];
    plan.c.forEach((c, i) => c === ST && a.push([plan.x[i], plan.y[i]]));
    f.c.forEach((c, i) => c === ST && b.push([f.x[i], f.y[i]]));
    let worst = 0;
    a.forEach((p, i) => (worst = Math.max(worst, Math.abs(p[0] - b[i][0]), Math.abs(p[1] - b[i][1]))));
    expect(worst).toBeLessThanOrEqual(0.051);
    const dv = new DataView(bytes.buffer);
    expect(dv.getUint32(0, true)).toBe(0x74 + dv.getUint32(0x18, true) * 8);
    expect((bytes.length - dv.getUint32(0, true)) / 2).toBe(dv.getUint32(0x1c, true));
  });
  it('round-trips through DST and EXP', () => {
    const count = (a: number[], v: number) => a.filter((q) => q === v).length;
    const dst = readDst(writeDst(plan, 'sample', false));
    expect(count(dst.c, ST)).toBe(count(plan.c, ST));
    expect(count(dst.c, COLOR)).toBe(count(plan.c, COLOR) + count(plan.c, STOP));
    const exp = readExp(writeExp(plan, false));
    expect(count(exp.c, ST)).toBe(count(plan.c, ST));
    void JUMP;
  });
});
