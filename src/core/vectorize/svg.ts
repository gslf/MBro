import svgpath from 'svgpath';
import { Mat, Path, Pt, dist, flattenPath, pointInRings, polyArea, segmentBezier, splitBezier } from '../geom';

const delta = (a: Pt, b: Pt) => ({ x: a.x - b.x, y: a.y - b.y });

/** Keep the author's corners and control points. Normalize shorthand and
 * relative commands before splitting subpaths (including relative moves). */
export function svgPaths(data: string, matrix: Mat): Path[] {
  const paths: Path[] = [];
  let path: Path;
  svgpath(data).abs().unshort().unarc().matrix(matrix).iterate((s, _, x, y) => {
    if (s[0] === 'M') {
      path = { nodes: [{ x: s[1], y: s[2] }], closed: false };
      paths.push(path);
      return;
    }
    if (!path) return;
    if (s[0] === 'Z' || s[0] === 'z') {
      path.closed = true;
      const first = path.nodes[0], last = path.nodes.at(-1)!;
      if (path.nodes.length > 2 && dist(first, last) < 1e-6) {
        if (last.hi) first.hi = last.hi;
        path.nodes.pop();
      }
      return;
    }
    if (path.closed) {
      path = { nodes: [{ x, y }], closed: false };
      paths.push(path);
    }
    const a = path.nodes.at(-1)!;
    switch (s[0]) {
      case 'L': path.nodes.push({ x: s[1], y: s[2] }); break;
      case 'H': path.nodes.push({ x: s[1], y }); break;
      case 'V': path.nodes.push({ x, y: s[1] }); break;
      case 'C':
        a.ho = { x: s[1] - a.x, y: s[2] - a.y };
        path.nodes.push({ x: s[5], y: s[6], hi: { x: s[3] - s[5], y: s[4] - s[6] } });
        break;
      case 'Q':
        a.ho = { x: (s[1] - a.x) * 2 / 3, y: (s[2] - a.y) * 2 / 3 };
        path.nodes.push({ x: s[3], y: s[4], hi: { x: (s[1] - s[3]) * 2 / 3, y: (s[2] - s[4]) * 2 / 3 } });
        break;
    }
  });
  // The fill engine requires at least three anchors, even for a lens
  // consisting of two arcs or a single curve with a straight closing edge.
  for (const p of paths) {
    if (p.nodes.length !== 2) continue;
    const curve = segmentBezier(p, 0);
    if (!curve) continue;
    const [l, r] = splitBezier(curve, 0.5);
    p.nodes[0].ho = delta(l[1], l[0]);
    p.nodes[1].hi = delta(r[2], r[3]);
    p.nodes.splice(1, 0, { ...l[3], hi: delta(l[2], l[3]), ho: delta(r[1], r[0]) });
  }
  return paths.filter((p) => p.nodes.length >= 2 && p.nodes.every((n) => Number.isFinite(n.x) && Number.isFinite(n.y)));
}

/** Separate disjoint filled islands without detaching counters from letters.
 * Track winding so a nonzero nested contour need not be a hole. */
export function splitIslands(paths: Path[], rule: 'evenodd' | 'nonzero'): Path[][] {
  const rings = paths.map((path, index) => {
    const poly = flattenPath(path);
    const area = polyArea(poly);
    return { path, index, poly, area, winding: 0, group: [] as Path[] };
  }).sort((a, b) => Math.abs(b.area) - Math.abs(a.area));
  const groups = [];
  for (let i = 0; i < rings.length; i++) {
    const ring = rings[i];
    let parent;
    for (let j = i - 1; j >= 0; j--) {
      const other = rings[j];
      if (ring.poly.every((p) => pointInRings(p, [other.poly]))) {
        parent = other;
        break;
      }
    }
    const before = parent?.winding ?? 0;
    ring.winding = rule === 'evenodd' ? 1 - before : before + Math.sign(ring.area);
    if (parent && before !== 0) ring.group = parent.group;
    else groups.push(ring);
    ring.group.push(ring.path);
  }
  return groups.sort((a, b) => a.index - b.index).map((r) => r.group);
}
