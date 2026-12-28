// Trace narrow connected components as strokes. Work in a padded mask so
// border pixels have the same neighbourhood as the rest of the drawing.
import { Path, Poly, polyLength, simplify } from '../geom';

export interface Centreline {
  path: Path;
  width: number;
}

// Zhang–Suen parallel thinning. A lookup table covers all 3×3 neighbourhoods.
// Bits run clockwise from north. Only remove pixels after a whole subpass.
const deletable = [0, 1].map((pass) => Uint8Array.from({ length: 256 }, (_, bits) => {
  let neighbours = 0, transitions = 0;
  for (let k = 0; k < 8; k++) {
    if (!(bits & (1 << k))) continue;
    neighbours++;
    if (!(bits & (1 << ((k + 1) % 8)))) transitions++;
  }
  if (neighbours < 2 || neighbours > 6 || transitions !== 1) return 0;
  const n = bits & 1, e = bits & 4, s = bits & 16, w = bits & 64;
  return Number(!(pass ? (n && e && w) || (n && s && w) : (n && e && s) || (e && s && w)));
}));

function skeleton(mask: Uint8Array, pixels: number[], stride: number, limit: number): number[] {
  const delta = [-stride, 1 - stride, 1, stride + 1, stride, stride - 1, -1, -stride - 1];
  for (let iter = 0; iter <= limit; iter++) {
    let removed = 0;
    for (const table of deletable) {
      const drop: number[] = [];
      for (const i of pixels) {
        if (!mask[i]) continue;
        let bits = 0;
        for (let k = 0; k < 8; k++) bits |= mask[i + delta[k]] << k;
        if (table[bits]) drop.push(i);
      }
      for (const i of drop) mask[i] = 0;
      removed += drop.length;
    }
    if (!removed) return pixels.filter((i) => mask[i]);
  }
  return []; // includes a solid core, keep the original region
}

function chains(mask: Uint8Array, indices: number[], stride: number) {
  const edges = new Map<number, Set<number>>();
  for (const i of indices) {
    const links = new Set<number>();
    for (const dx of [-1, 1]) {
      if (mask[i + dx]) links.add(i + dx);
      for (const dy of [-stride, stride]) {
        // Avoid a shortcut across the corner of an orthogonal path.
        if (!mask[i + dx] && !mask[i + dy] && mask[i + dx + dy]) links.add(i + dx + dy);
      }
    }
    for (const dy of [-stride, stride]) if (mask[i + dy]) links.add(i + dy);
    edges.set(i, links);
  }
  const ends = new Set(indices.filter((i) => edges.get(i)!.size !== 2));
  const result: Path[] = [];
  const point = (i: number) => ({ x: i % stride + 0.5, y: Math.floor(i / stride) + 0.5 });
  // Visit each undirected edge once. Start at tips and junctions, then
  // consume any remaining cycles, keeping them closed but unfilled.
  for (const start of [...ends, ...indices]) {
    const links = edges.get(start)!;
    while (links.size) {
      const nodes: Poly = [point(start)];
      let i = start;
      do {
        const next = edges.get(i)!.values().next().value!;
        edges.get(i)!.delete(next);
        edges.get(next)!.delete(i);
        i = next;
        if (i !== start) nodes.push(point(i));
      } while (!ends.has(i) && i !== start);
      result.push({ nodes, closed: i === start });
    }
  }
  return result;
}

/** Remove only successfully fitted components from the contour mask. */
export function extractLines(labels: Int16Array, w: number, h: number, maxWidth: number, tolerance: number, minPixels: number) {
  const result = new Map<number, Centreline[]>();
  const seen = new Uint8Array(labels.length);
  for (let seed = 0; seed < labels.length; seed++) {
    const color = labels[seed];
    if (color < 0 || seen[seed]) continue;
    const pixels = [seed];
    seen[seed] = 1;
    let x0 = w, y0 = h, x1 = 0, y1 = 0, perimeter = 0;
    for (const i of pixels) {
      const x = i % w, y = Math.floor(i / w);
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const j = i + dx + dy * w;
        if (x + dx < 0 || x + dx >= w || y + dy < 0 || y + dy >= h || labels[j] !== color) {
          if (!dx || !dy) perimeter++;
        } else if (!seen[j]) {
          pixels.push(j);
          seen[j] = 1;
        }
      }
    }
    // Reject compact patches before thinning. Lattice perimeter can
    // overestimate diagonal lengths by up to sqrt(2).
    const area = pixels.length;
    if (area < Math.max(4, minPixels) || 2 * area > perimeter * maxWidth || perimeter ** 2 < 24 * area) continue;
    // A solid straight bar has an exact centre and width, including
    // even pixel widths where a one-pixel skeleton is half a pixel off.
    const dx = x1 - x0 + 1, dy = y1 - y0 + 1;
    if (dx * dy === area && Math.min(dx, dy) <= maxWidth && Math.max(dx, dy) >= 4 * Math.min(dx, dy)) {
      const x = x0 + dx / 2, y = y0 + dy / 2;
      const nodes = dx > dy ? [{ x: x0, y }, { x: x1 + 1, y }] : [{ x, y: y0 }, { x, y: y1 + 1 }];
      const layer = result.get(color) ?? [];
      layer.push({ path: { nodes, closed: false }, width: Math.min(dx, dy) });
      result.set(color, layer);
      for (const i of pixels) labels[i] = -1;
      continue;
    }
    const stride = x1 - x0 + 3;
    const mask = new Uint8Array(stride * (y1 - y0 + 3));
    const local = pixels.map((i) => (Math.floor(i / w) - y0 + 1) * stride + i % w - x0 + 1);
    for (const i of local) mask[i] = 1;
    const thin = skeleton(mask, local, stride, Math.ceil(maxWidth));
    if (thin.length < 3) continue;
    const paths = chains(mask, thin, stride);
    const length = paths.reduce((s, p) => s + polyLength(p.nodes, p.closed), 0);
    const open = paths.some((p) => !p.closed);
    // Area ≈ length × width plus two end caps lost during erosion.
    const width = open ? 2 * area / (Math.sqrt(length * length + 4 * area) + length) : area / length;
    // Texture often leaves a dense network of stubs rather than distinct
    // strokes. Retain the whole region when the typical branch is stubby.
    if (width > maxWidth + 0.2 || length < paths.length * Math.max(3, width * 3)) continue;
    const lines: Centreline[] = [];
    for (const path of paths) {
      const nodes = simplify(path.nodes, Math.min(1.5, tolerance), path.closed);
      if (nodes.length < (path.closed ? 3 : 2)) continue;
      for (const p of nodes) {
        p.x += x0 - 1;
        p.y += y0 - 1;
      }
      lines.push({ path: { nodes, closed: path.closed }, width: Math.max(1, width) });
    }
    if (!lines.length) continue;
    const layer = result.get(color) ?? [];
    for (const line of lines) layer.push(line);
    result.set(color, layer);
    for (const i of pixels) labels[i] = -1;
  }
  return result;
}
