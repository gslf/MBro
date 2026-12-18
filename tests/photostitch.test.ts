import { describe, expect, it } from 'vitest';
import { PHOTO_DEFAULTS, PhotoImage, PhotoParams, photoStitch } from '../src/core/photostitch';
import { JANOME_THREADS } from '../src/core/threads';

/** Synthetic "photo": colour gradient with a dark disc and a bright patch. */
function picture(w = 120, h = 90): PhotoImage {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const disc = Math.hypot(x - w * 0.35, y - h * 0.5) < h * 0.28;
      const patch = x > w * 0.7 && y < h * 0.4;
      data[i] = disc ? 40 : patch ? 250 : 120 + (x / w) * 120;
      data[i + 1] = disc ? 30 : patch ? 240 : 90 + (y / h) * 120;
      data[i + 2] = disc ? 60 : patch ? 200 : 200 - (x / w) * 120;
      data[i + 3] = 255;
    }
  }
  return { width: w, height: h, data };
}
const P = (o: Partial<PhotoParams>): PhotoParams => ({ ...PHOTO_DEFAULTS, widthMm: 80, ...o });
const maxStep = (paths: { x: number; y: number }[][]) => {
  let m = 0;
  for (const p of paths) for (let i = 1; i < p.length; i++) m = Math.max(m, Math.hypot(p[i].x - p[i - 1].x, p[i].y - p[i - 1].y));
  return m;
};
const within = (r: ReturnType<typeof photoStitch>, slack: number) => {
  for (const l of r.layers) for (const p of l.paths) for (const q of p) {
    expect(Math.abs(q.x)).toBeLessThanOrEqual(r.widthMm / 2 + slack);
    expect(Math.abs(q.y)).toBeLessThanOrEqual(r.heightMm / 2 + slack);
  }
};

describe('photo stitch', () => {
  it('thread painting uses distinct Janome threads and covers the picture', () => {
    const r = photoStitch(picture(), P({ style: 'paint', colors: 6 }));
    expect(r.heightMm).toBeCloseTo(60, 5);
    expect(r.layers.length).toBeGreaterThanOrEqual(3);
    expect(r.layers.length).toBeLessThanOrEqual(6);
    const hexes = r.layers.map((l) => l.color);
    expect(new Set(hexes).size).toBe(hexes.length);
    for (const h of hexes) expect(JANOME_THREADS.some((t) => t.rgb === h)).toBe(true);
    within(r, 1.5);
    // thread length of the cover rows ~ area / row spacing
    let len = 0;
    for (const l of r.layers) for (const p of l.paths) for (let i = 1; i < p.length; i++) len += Math.hypot(p[i].x - p[i - 1].x, p[i].y - p[i - 1].y);
    const ideal = (80 * 60) / PHOTO_DEFAULTS.rowSpacing;
    expect(len).toBeGreaterThan(ideal * 0.95);
    expect(len).toBeLessThan(ideal * 1.6);
    // light colours first, the darkest last
    const lum = (h: string) => parseInt(h.slice(1, 3), 16) * 0.3 + parseInt(h.slice(3, 5), 16) * 0.59 + parseInt(h.slice(5, 7), 16) * 0.11;
    expect(lum(hexes[0])).toBeGreaterThan(lum(hexes[hexes.length - 1]));
    for (const l of r.layers) expect(maxStep(l.paths)).toBeLessThanOrEqual(8);
  });

  it('is deterministic and the seed changes the result', () => {
    const a = photoStitch(picture(), P({ style: 'paint' }));
    const b = photoStitch(picture(), P({ style: 'paint' }));
    const c = photoStitch(picture(), P({ style: 'paint', seed: 5 }));
    expect(JSON.stringify(a.layers)).toBe(JSON.stringify(b.layers));
    expect(JSON.stringify(a.layers)).not.toBe(JSON.stringify(c.layers));
  });

  it('later colours hide travel: far fewer trims than colour patches', () => {
    const r = photoStitch(picture(), P({ style: 'paint', colors: 8 }));
    expect(r.trims).toBeLessThan(r.stitches / 150);
  });

  it('skip-fabric leaves fabric-coloured areas unstitched', () => {
    const full = photoStitch(picture(), P({ style: 'paint', underlay: false }), '#FAF0C8');
    const skip = photoStitch(picture(), P({ style: 'paint', underlay: false, skipFabric: true }), '#FAF0C8');
    expect(skip.stitches).toBeLessThan(full.stitches * 0.97);
    expect(skip.layers.some((l) => l.name === 'Fabric')).toBe(false);
  });

  it('modulated lines: one thread, satin wide in the dark, running stitch in the light', () => {
    const p = P({ style: 'lines', autoLevels: false, contrast: 0, clarity: 0, sharpen: 0 });
    const r = photoStitch(picture(), p);
    expect(r.layers.length).toBe(1);
    expect(r.trims).toBe(0);
    within(r, p.lineSpacing);
    const pts = r.layers[0].paths.flat();
    const span = (x0: number, x1: number, y0: number, y1: number) => {
      const q = pts.filter((t) => t.x > x0 && t.x < x1 && t.y > y0 && t.y < y1);
      return q.length;
    };
    // dark disc centre at x = -12 mm, y = 0; bright patch top right
    const dark = span(-18, -6, -6, 6), light = span(28, 38, -28, -16);
    expect(dark).toBeGreaterThan(light * 3);
  });

  it('spiral is one continuous path', () => {
    const r = photoStitch(picture(90, 90), P({ style: 'spiral', shape: 'ellipse' }));
    expect(r.layers.length).toBe(1);
    // only the outermost turn, where it grazes the edge, may be interrupted
    expect(r.trims).toBeLessThanOrEqual(6);
    expect(r.layers[0].paths[0].length).toBeGreaterThan(r.stitches * 0.8);
    expect(r.stitches).toBeGreaterThan(2000);
  });

  it('CMYK makes up to four screens, black last', () => {
    const r = photoStitch(picture(), P({ style: 'cmyk', threads: 'free' }));
    expect(r.layers.length).toBeGreaterThanOrEqual(3);
    expect(r.layers[r.layers.length - 1].name.startsWith('Black')).toBe(true);
  });

  it('single line visits the picture in one path with bounded stitches', () => {
    const p = P({ style: 'single', points: 800, bean: false });
    const r = photoStitch(picture(), p);
    expect(r.layers.length).toBe(1);
    expect(r.layers[0].paths.length).toBe(1);
    expect(maxStep(r.layers[0].paths)).toBeLessThanOrEqual(p.runLen + 0.01);
    const bean = photoStitch(picture(), { ...p, bean: true });
    expect(bean.stitches).toBeGreaterThan(r.stitches * 2.5);
  });

  it('background removal and ellipse mask reduce the stitched area', () => {
    const white = picture();
    for (let y = 0; y < white.height; y++) for (let x = 0; x < white.width; x++) {
      if (Math.hypot(x - 60, y - 45) > 30) white.data.set([255, 255, 255, 255], (y * white.width + x) * 4);
    }
    const all = photoStitch(white, P({ style: 'paint', underlay: false }));
    const cut = photoStitch(white, P({ style: 'paint', underlay: false, background: 'auto' }));
    expect(cut.stitches).toBeLessThan(all.stitches * 0.75);
    const ell = photoStitch(picture(), P({ style: 'paint', underlay: false, shape: 'ellipse', feather: 4 }));
    const rect = photoStitch(picture(), P({ style: 'paint', underlay: false }));
    expect(ell.stitches).toBeLessThan(rect.stitches * 0.85);
  });
});
