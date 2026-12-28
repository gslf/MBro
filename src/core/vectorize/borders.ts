import { bboxOfPolys, flattenPath, nearestOnPoly, polyArea, polyLength, resample } from '../geom';
import type { TraceLayer, TraceShape } from './trace';

/** Recover a single-colour border around a solid fill. Do this after
 * omissions so either colour can be excluded without losing the other.
 * Reject ambiguous matches and never attach a stroke to unrelated holes. */
export function linkBorders(layers: TraceLayer[], scale: number, overlap: number): TraceLayer[] {
  const loops = layers.flatMap(({ shapes, color }) => shapes
    .filter((s) => s.lineWidth !== undefined && s.paths[0].closed)
    .map((s) => {
      const poly = flattenPath(s.paths[0]);
      const length = polyLength(poly, true);
      return { s, color, length, box: bboxOfPolys([poly]), samples: resample(poly, length / 32, true) };
    }));
  if (!loops.length) return layers;
  const pairs = new Map<TraceShape, TraceShape>();
  const used = new Set<TraceShape>();
  for (const layer of layers) for (const fill of layer.shapes) {
    if (fill.lineWidth !== undefined || fill.paths.length !== 1) continue;
    const poly = flattenPath(fill.paths[0]), box = bboxOfPolys([poly]);
    const length = polyLength(poly, true);
    const matches = loops.filter(({ s, color, length: perimeter, box: b, samples }) => {
      if (used.has(s) || color === layer.color || Math.abs(length - perimeter) > perimeter * 0.18) return false;
      const gap = s.lineWidth! / 2 - overlap;
      const tolerance = 1.5 * scale + 0.12 * s.lineWidth!;
      if ([box.x0 - b.x0, box.y0 - b.y0, b.x1 - box.x1, b.y1 - box.y1].some((v) => Math.abs(v - gap) > tolerance)) return false;
      const errors = samples.map((p) => Math.abs(nearestOnPoly(p, poly, true).d - Math.abs(gap)));
      return errors.every((v) => v < tolerance * 2) && errors.reduce((a, v) => a + v, 0) < tolerance * 0.65 * errors.length;
    });
    if (matches.length !== 1) continue;
    const { s, color } = matches[0];
    used.add(s);
    pairs.set(fill, {
      paths: s.paths,
      area: Math.abs(polyArea(flattenPath(s.paths[0]))),
      border: { color, width: s.lineWidth! },
    });
  }
  return layers.map((l) => ({ ...l, shapes: l.shapes.filter((s) => !used.has(s)).map((s) => pairs.get(s) ?? s) }))
    .filter((l) => l.shapes.length);
}
