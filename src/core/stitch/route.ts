// Router: shortest path between two points that stays inside a shape (with
// holes). Used for travel runs, so that the needle can walk to the next part
// of an object under its own stitches instead of trimming the thread.

import { Poly, Pt, bboxOfPolys } from '../geom';

const SQRT2 = Math.SQRT2;
/** Extra cost factor for walking over cells that are already covered by stitches. */
const COVERED_COST = 1.6;

export class Router {
  readonly cell: number;
  private nx: number;
  private ny: number;
  private x0: number;
  private y0: number;
  private inside: Uint8Array;
  private covered: Uint8Array;
  private g: Float32Array;
  private came: Int32Array;
  private stamp: Int32Array;
  private closed: Int32Array;
  private tick = 0;
  private heapF: number[] = [];
  private heapI: number[] = [];

  constructor(rings: Poly[], cell = 0.35) {
    const bb = bboxOfPolys(rings);
    const w = Math.max(0, bb.x1 - bb.x0), h = Math.max(0, bb.y1 - bb.y0);
    // keep the grid small enough to stay interactive on very large shapes
    while ((w / cell + 2) * (h / cell + 2) > 600000) cell *= 1.25;
    this.cell = cell;
    this.x0 = bb.x0 - cell;
    this.y0 = bb.y0 - cell;
    this.nx = Math.max(1, Math.ceil(w / cell) + 2);
    this.ny = Math.max(1, Math.ceil(h / cell) + 2);
    const n = this.nx * this.ny;
    this.inside = new Uint8Array(n);
    this.covered = new Uint8Array(n);
    this.g = new Float32Array(n);
    this.came = new Int32Array(n);
    this.stamp = new Int32Array(n);
    this.closed = new Int32Array(n);
    this.rasterize(rings);
  }

  /** Even-odd scanline fill of the cell centres. */
  /** Number of cells inside the shape. */
  cells = 0;

  private rasterize(rings: Poly[]) {
    const ex: number[] = [];
    for (const r of rings) {
      for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
        if (r[i].y !== r[j].y) ex.push(r[j].x, r[j].y, r[i].x, r[i].y);
      }
    }
    const xs: number[] = [];
    for (let j = 0; j < this.ny; j++) {
      const y = this.y0 + (j + 0.5) * this.cell;
      xs.length = 0;
      for (let k = 0; k < ex.length; k += 4) {
        const y1 = ex[k + 1], y2 = ex[k + 3];
        if (y1 <= y !== y2 <= y) xs.push(ex[k] + ((y - y1) * (ex[k + 2] - ex[k])) / (y2 - y1));
      }
      xs.sort((p, q) => p - q);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const i0 = Math.max(0, Math.ceil((xs[k] - this.x0) / this.cell - 0.5));
        const i1 = Math.min(this.nx - 1, Math.floor((xs[k + 1] - this.x0) / this.cell - 0.5));
        for (let i = i0; i <= i1; i++) this.inside[j * this.nx + i] = 1;
        if (i1 >= i0) this.cells += i1 - i0 + 1;
      }
    }
  }

  private cx(i: number) {
    return this.x0 + ((i % this.nx) + 0.5) * this.cell;
  }
  private cy(i: number) {
    return this.y0 + (((i / this.nx) | 0) + 0.5) * this.cell;
  }
  private cellAt(x: number, y: number): number {
    const i = Math.floor((x - this.x0) / this.cell), j = Math.floor((y - this.y0) / this.cell);
    if (i < 0 || j < 0 || i >= this.nx || j >= this.ny) return -1;
    return j * this.nx + i;
  }

  /** Nearest inside cell to a point that may sit on (or just outside) the outline. */
  private snap(p: Pt): number {
    const c = this.cellAt(p.x, p.y);
    if (c >= 0 && this.inside[c]) return c;
    const ci = Math.floor((p.x - this.x0) / this.cell), cj = Math.floor((p.y - this.y0) / this.cell);
    const R = Math.max(3, Math.ceil(1.6 / this.cell));
    let best = -1, bd = Infinity;
    for (let j = Math.max(0, cj - R); j <= Math.min(this.ny - 1, cj + R); j++) {
      for (let i = Math.max(0, ci - R); i <= Math.min(this.nx - 1, ci + R); i++) {
        const k = j * this.nx + i;
        if (!this.inside[k]) continue;
        const d = Math.hypot(this.cx(k) - p.x, this.cy(k) - p.y);
        if (d < bd) {
          bd = d;
          best = k;
        }
      }
    }
    return best;
  }

  /** Marks the cells under a stitched segment as covered (travel prefers unstitched ground). */
  cover(ax: number, ay: number, bx: number, by: number) {
    const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / (this.cell * 0.5)));
    for (let k = 0; k <= n; k++) {
      const c = this.cellAt(ax + ((bx - ax) * k) / n, ay + ((by - ay) * k) / n);
      if (c >= 0) this.covered[c] = 1;
    }
  }

  private push(f: number, i: number) {
    const F = this.heapF, I = this.heapI;
    let k = F.length;
    F.push(f);
    I.push(i);
    while (k > 0) {
      const p = (k - 1) >> 1;
      if (F[p] <= f) break;
      F[k] = F[p];
      I[k] = I[p];
      k = p;
    }
    F[k] = f;
    I[k] = i;
  }
  private pop(): number {
    const F = this.heapF, I = this.heapI;
    const top = I[0];
    const f = F.pop()!, i = I.pop()!;
    const n = F.length;
    if (n) {
      let k = 0;
      for (;;) {
        let c = 2 * k + 1;
        if (c >= n) break;
        if (c + 1 < n && F[c + 1] < F[c]) c++;
        if (F[c] >= f) break;
        F[k] = F[c];
        I[k] = I[c];
        k = c;
      }
      F[k] = f;
      I[k] = i;
    }
    return top;
  }

  /** True when the straight segment only crosses inside cells; `slack` mm at both ends are not checked. */
  private clear(a: Pt, b: Pt, slackA: number, slackB: number): { ok: boolean; covered: number } {
    const d = Math.hypot(b.x - a.x, b.y - a.y);
    const n = Math.max(1, Math.ceil(d / (this.cell * 0.4)));
    let covered = 0;
    for (let k = 0; k <= n; k++) {
      const t = k / n;
      if (t * d < slackA || (1 - t) * d < slackB) continue;
      const c = this.cellAt(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t);
      if (c < 0 || !this.inside[c]) return { ok: false, covered };
      covered += this.covered[c];
    }
    return { ok: true, covered };
  }

  /**
   * Shortest inside path from `a` to `b` (both included), or null when the two
   * points are not connected through the shape. With `avoidCovered`, ground
   * that is already stitched costs more, which keeps travel runs hidden under
   * the stitches that are still to come.
   */
  path(a: Pt, b: Pt, avoidCovered = false): Poly | null {
    const s = this.snap(a), e = this.snap(b);
    if (s < 0 || e < 0) return null;
    if (s === e) return [a, b];
    const { nx, ny, inside, g, came, stamp, closed, cell } = this;
    const tick = ++this.tick;
    const ex = e % nx, ey = (e / nx) | 0;
    const hx = (i: number) => {
      const dx = Math.abs((i % nx) - ex), dy = Math.abs(((i / nx) | 0) - ey);
      return (Math.max(dx, dy) + (SQRT2 - 1) * Math.min(dx, dy)) * cell;
    };
    this.heapF.length = 0;
    this.heapI.length = 0;
    g[s] = 0;
    came[s] = -1;
    stamp[s] = tick;
    this.push(hx(s), s);
    let found = false;
    while (this.heapF.length) {
      const cur = this.pop();
      if (closed[cur] === tick) continue;
      closed[cur] = tick;
      if (cur === e) {
        found = true;
        break;
      }
      const x = cur % nx, y = (cur / nx) | 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= ny) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const xx = x + dx;
          if (xx < 0 || xx >= nx) continue;
          const nb = yy * nx + xx;
          if (!inside[nb] || closed[nb] === tick) continue;
          // no cutting across the corner of an outside cell
          if (dx && dy && (!inside[y * nx + xx] || !inside[yy * nx + x])) continue;
          let step = (dx && dy ? SQRT2 : 1) * cell;
          if (avoidCovered && this.covered[nb]) step *= COVERED_COST;
          const ng = g[cur] + step;
          if (stamp[nb] !== tick || ng < g[nb]) {
            stamp[nb] = tick;
            g[nb] = ng;
            came[nb] = cur;
            this.push(ng + hx(nb), nb);
          }
        }
      }
    }
    if (!found) return null;
    const cells: number[] = [];
    for (let c = e; c >= 0; c = came[c]) cells.push(c);
    cells.reverse();
    // string pulling: drop every way-point that the neighbours can see past
    const pts: Pt[] = [a, ...cells.map((c) => ({ x: this.cx(c), y: this.cy(c) })), b];
    const cov: number[] = [0, 0];
    for (const c of cells) cov.push(cov[cov.length - 1] + this.covered[c]);
    cov.push(cov[cov.length - 1]);
    const slack = cell * 2.5;
    const out: Pt[] = [a];
    let i = 0;
    const last = pts.length - 1;
    while (i < last) {
      let j = i + 1;
      // gallop forward, then settle on the farthest visible point
      let step = 1;
      let hi = i + 1;
      while (hi < last) {
        const t = Math.min(last, hi + step);
        if (!this.visible(pts, cov, i, t, last, slack, avoidCovered)) break;
        hi = t;
        step *= 2;
      }
      j = hi;
      for (let t = Math.min(last, hi + step); t > hi; t--) {
        if (this.visible(pts, cov, i, t, last, slack, avoidCovered)) {
          j = t;
          break;
        }
      }
      out.push(pts[j]);
      i = j;
    }
    return out;
  }

  // compact graph of the inside cells, built on first use by distances()
  private ids: Int32Array | null = null;
  private adjStart!: Int32Array;
  private adjTo!: Int32Array;
  private adjW!: Uint8Array;
  /** Connected part of the shape that each inside cell belongs to. */
  private comp!: Int32Array;

  private buildGraph() {
    const { nx, ny, inside } = this;
    const ids = new Int32Array(nx * ny).fill(-1);
    let m = 0;
    for (let i = 0; i < ids.length; i++) if (inside[i]) ids[i] = m++;
    const start = new Int32Array(m + 1), to = new Int32Array(m * 8), w = new Uint8Array(m * 8);
    let k = 0;
    for (let i = 0; i < ids.length; i++) {
      if (!inside[i]) continue;
      start[ids[i]] = k;
      const x = i % nx, y = (i / nx) | 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= ny) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const xx = x + dx;
          if (xx < 0 || xx >= nx) continue;
          const nb = yy * nx + xx;
          if (!inside[nb]) continue;
          if (dx && dy && (!inside[y * nx + xx] || !inside[yy * nx + x])) continue;
          to[k] = ids[nb];
          w[k++] = dx && dy ? 7 : 5; // 7/5 approximates the diagonal within 1%
        }
      }
    }
    start[m] = k;
    const comp = new Int32Array(m).fill(-1);
    const stack: number[] = [];
    for (let i = 0, c = 0; i < m; i++) {
      if (comp[i] >= 0) continue;
      comp[i] = c;
      stack.push(i);
      while (stack.length) {
        const cur = stack.pop()!;
        for (let q = start[cur]; q < start[cur + 1]; q++) {
          if (comp[to[q]] < 0) {
            comp[to[q]] = c;
            stack.push(to[q]);
          }
        }
      }
      c++;
    }
    this.comp = comp;
    this.ids = ids;
    this.adjStart = start;
    this.adjTo = to;
    this.adjW = w;
  }

  /**
   * Walking distance inside the shape between every pair of points (row-major
   * n x n matrix). Pairs that are not connected get the straight distance plus
   * `penalty`. Walks longer than `reach` are only estimated: what matters to
   * the planner is telling "next door" from "close, but around a hole".
   */
  distances(pts: Pt[], penalty: number, reach = 30): Float64Array {
    if (!this.ids) this.buildGraph();
    const ids = this.ids!, start = this.adjStart, to = this.adjTo, w = this.adjW;
    const m = start.length - 1;
    const n = pts.length;
    const out = new Float64Array(n * n);
    const INF = 0x7fffffff;
    // Points that lie close together and see each other share one flood: the
    // corners of neighbouring sections are often less than a millimetre apart.
    const G = 2.5;
    const rep = new Int32Array(n);
    const reps: number[] = [];
    const bucket = new Map<string, number[]>();
    for (let i = 0; i < n; i++) {
      const key = Math.floor(pts[i].x / G) + ',' + Math.floor(pts[i].y / G);
      let list = bucket.get(key);
      if (!list) bucket.set(key, (list = []));
      let r = -1;
      for (const c of list) {
        if (this.clear(pts[reps[c]], pts[i], this.cell, this.cell).ok) {
          r = c;
          break;
        }
      }
      if (r < 0) {
        r = reps.length;
        reps.push(i);
        list.push(r);
      }
      rep[i] = r;
    }
    const R = reps.length;
    const node = reps.map((i) => {
      const c = this.snap(pts[i]);
      return c < 0 ? -1 : ids[c];
    });
    const dist = new Int32Array(m);
    const buckets: number[][] = [[], [], [], [], [], [], [], []];
    const unit = this.cell / 5;
    const D = new Float64Array(R * R).fill(-1); // -1 = not reached
    const limit = Math.ceil(reach / unit);
    const comp = this.comp;
    for (let s = 0; s < R; s++) {
      const src = node[s];
      if (src < 0) continue;
      dist.fill(INF);
      dist[src] = 0;
      buckets[0].push(src);
      let pending = 1;
      for (let d = 0; pending > 0 && d <= limit; d++) {
        const b = buckets[d & 7];
        for (let q = 0; q < b.length; q++) {
          const cur = b[q];
          pending--;
          if (dist[cur] !== d) continue;
          for (let k = start[cur]; k < start[cur + 1]; k++) {
            const nb = to[k], nd = d + w[k];
            if (nd < dist[nb]) {
              dist[nb] = nd;
              buckets[nd & 7].push(nb);
              pending++;
            }
          }
        }
        b.length = 0;
      }
      for (const b of buckets) b.length = 0;
      // grid paths are a little longer than the pulled-straight run
      for (let t = 0; t < R; t++) if (node[t] >= 0 && dist[node[t]] <= limit) D[s * R + t] = dist[node[t]] * unit * 0.95;
    }
    for (let s = 0; s < n; s++) {
      for (let t = 0; t < n; t++) {
        const straight = Math.hypot(pts[s].x - pts[t].x, pts[s].y - pts[t].y);
        const a = node[rep[s]], b = node[rep[t]];
        const walk = D[rep[s] * R + rep[t]];
        // never report less than the straight line
        if (walk >= 0) out[s * n + t] = Math.max(straight, walk);
        else if (a >= 0 && b >= 0 && comp[a] === comp[b]) out[s * n + t] = Math.max(reach, straight * 1.5);
        else out[s * n + t] = straight + penalty;
      }
    }
    return out;
  }

  private visible(pts: Pt[], cov: number[], i: number, j: number, last: number, slack: number, avoidCovered: boolean): boolean {
    if (j === i + 1) return true;
    const r = this.clear(pts[i], pts[j], i === 0 ? slack : 0, j === last ? slack : 0);
    if (!r.ok) return false;
    // a shortcut must not drag the run over more stitched ground than the path it replaces
    if (avoidCovered && r.covered > 0 && cov[j + 1] - cov[i + 1] === 0) return false;
    return true;
  }
}
