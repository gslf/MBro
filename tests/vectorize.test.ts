import { describe, expect, it } from 'vitest';
import { VECTORIZE_DEFAULTS, vectorize } from '../src/core/vectorize/trace';
import { flattenPath, polyArea } from '../src/core/geom';

function synth(w = 200, h = 160) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let c = [255, 255, 255];
    if (Math.hypot(x - 60, y - 80) < 40) c = [220, 20, 30];
    if (Math.hypot(x - 60, y - 80) < 15) c = [255, 255, 255];
    if (x > 120 && x < 180 && y > 40 && y < 120) c = [20, 40, 200];
    data.set([...c, 255], (y * w + x) * 4);
  }
  return { data, width: w, height: h };
}

describe('vectorizer', () => {
  it('traces coloured regions with holes', () => {
    const r = vectorize(synth(), { ...VECTORIZE_DEFAULTS, blur: 0, widthMm: 100, overlap: 0 });
    expect(r.layers.length).toBe(3); // red ring, blue square, enclosed white disc
    const red = r.layers.find((l) => l.color.startsWith('#D') || l.color.startsWith('#E'))!;
    expect(red).toBeTruthy();
    expect(red.shapes.length).toBe(1);
    expect(red.shapes[0].paths.length).toBe(2); // ring: outer + hole
    const area = Math.abs(polyArea(flattenPath(red.shapes[0].paths[0])));
    const expected = Math.PI * 40 * 40 * 0.25; // 0.5 mm per px
    expect(Math.abs(area - expected) / expected).toBeLessThan(0.03);
    const blue = r.layers.find((l) => l.color.endsWith('C8'))!;
    const a2 = Math.abs(polyArea(flattenPath(blue.shapes[0].paths[0])));
    expect(Math.abs(a2 - 59 * 79 * 0.25) / (59 * 79 * 0.25)).toBeLessThan(0.03);
    console.log('nodes', r.nodeCount, 'shapes', r.shapeCount, red.shapes[0].paths.map((p) => p.nodes.length), blue.shapes[0].paths[0].nodes.length);
  });
  it('black and white mode and stacked layering work', () => {
    const bw = vectorize(synth(), { ...VECTORIZE_DEFAULTS, mode: 'bw', threshold: 200, background: 'none' });
    expect(bw.layers.length).toBe(1);
    expect(bw.layers[0].shapes.length).toBe(2);
    const st = vectorize(synth(), { ...VECTORIZE_DEFAULTS, blur: 0, layering: 'stacked' });
    expect(st.layers.length).toBe(3);
  });
});
