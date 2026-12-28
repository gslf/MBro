// Canvas viewport: renders hoop, artwork, object shapes and stitches.

import { Path, Pt, bboxValid, flattenPath, pointInRings, nearestOnPoly, segmentBezier } from '../core/geom';
import { Design, EmbObject, colorOf, hoopSize, fillRule, hasFill, isLine, palette, strokeWidth } from '../core/model';
import { objectBBox, selectionBBox } from '../core/ops';
import { COLOR, END, JUMP, Plan, ST, STOP, TRIM } from '../core/stitch/plan';
import { luminance, shade } from '../core/threads';
import { App } from './app';

interface StitchGroup {
  start: number;
  end: number;
  color: string;
  obj: number;
  underlay: boolean;
  /** Paths bucketed by stitch direction for the sheen effect. */
  buckets: Path2D[];
  flat: Path2D;
  jumps: Path2D;
  count: number;
}

const BUCKETS = 6;

export class View {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  zoom = 5; // px per mm
  ox = 0;
  oy = 0;
  dpr = 1;
  /** Extra drawing supplied by the active tool (in mm coordinates). */
  overlay: ((ctx: CanvasRenderingContext2D, v: View) => void) | null = null;
  private groups: StitchGroup[] = [];
  private groupsPlan: Plan | null = null;
  private bgImg: HTMLImageElement | null = null;
  private bgSrc = '';
  private raf = 0;
  private density: { canvas: HTMLCanvasElement; x0: number; y0: number; cell: number; plan: Plan } | null = null;

  constructor(public app: App, canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d')!;
    new ResizeObserver(() => this.resize()).observe(canvas.parentElement!);
    this.resize();
  }

  resize() {
    const r = this.canvas.parentElement!.getBoundingClientRect();
    this.dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.max(10, Math.floor(r.width * this.dpr));
    this.canvas.height = Math.max(10, Math.floor(r.height * this.dpr));
    this.canvas.style.width = r.width + 'px';
    this.canvas.style.height = r.height + 'px';
    this.request();
  }

  get width() {
    return this.canvas.width / this.dpr;
  }
  get height() {
    return this.canvas.height / this.dpr;
  }

  toScreen(p: Pt): Pt {
    return { x: p.x * this.zoom + this.ox, y: p.y * this.zoom + this.oy };
  }
  toWorld(x: number, y: number): Pt {
    return { x: (x - this.ox) / this.zoom, y: (y - this.oy) / this.zoom };
  }

  zoomAt(sx: number, sy: number, factor: number) {
    const w = this.toWorld(sx, sy);
    this.zoom = Math.max(0.4, Math.min(160, this.zoom * factor));
    this.ox = sx - w.x * this.zoom;
    this.oy = sy - w.y * this.zoom;
    this.app.emit('view');
  }

  fitBox(x0: number, y0: number, x1: number, y1: number, margin = 30) {
    const w = Math.max(1, x1 - x0), h = Math.max(1, y1 - y0);
    this.zoom = Math.max(0.4, Math.min(160, Math.min((this.width - margin * 2) / w, (this.height - margin * 2) / h)));
    this.ox = this.width / 2 - ((x0 + x1) / 2) * this.zoom;
    this.oy = this.height / 2 - ((y0 + y1) / 2) * this.zoom;
    this.app.emit('view');
  }

  fitHoop() {
    const h = hoopSize(this.app.design);
    this.fitBox(-h.w / 2, -h.h / 2, h.w / 2, h.h / 2, 40);
  }

  fitDesign() {
    const b = selectionBBox(this.app.design.objects);
    if (bboxValid(b)) this.fitBox(b.x0, b.y0, b.x1, b.y1, 50);
    else this.fitHoop();
  }

  fitSelection() {
    const b = selectionBBox(this.app.selected());
    if (bboxValid(b)) this.fitBox(b.x0, b.y0, b.x1, b.y1, 80);
  }

  request() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.draw();
    });
  }

  // -------------------------------------------------------------------------
  // Hit testing
  // -------------------------------------------------------------------------
  hit(p: Pt, tol = 6 / this.zoom): EmbObject | null {
    const objs = this.app.design.objects;
    for (let i = objs.length - 1; i >= 0; i--) {
      const o = objs[i];
      if (!o.visible || o.locked) continue;
      const b = objectBBox(o);
      const stroke = o.stroke?.sp ?? (isLine(o) ? o.sp : undefined);
      const reach = Math.max(tol, stroke ? strokeWidth(stroke) / (stroke.type === 'estitch' ? 1 : 2) : 0);
      if (p.x < b.x0 - reach || p.x > b.x1 + reach || p.y < b.y0 - reach || p.y > b.y1 + reach) continue;
      if (o.kind === 'manual') {
        for (const pa of o.paths) if (pa.nodes.length > 1 && nearestOnPoly(p, pa.nodes, false).d < tol) return o;
        continue;
      }
      if (o.kind === 'column' && o.paths.length >= 2) {
        const a = flattenPath(o.paths[0], 1), bb = flattenPath(o.paths[1], 1);
        if (pointInRings(p, [[...a, ...bb.reverse()]])) return o;
        continue;
      }
      const filled = hasFill(o) || o.kind === 'text';
      const polys = o.paths.map((pa) => flattenPath(pa, 1));
      if (filled && pointInRings(p, polys, fillRule(o))) return o;
      for (let k = 0; k < polys.length; k++) {
        if (polys[k].length > 1 && nearestOnPoly(p, polys[k], o.paths[k].closed).d < reach) return o;
      }
    }
    return null;
  }

  // -------------------------------------------------------------------------
  // Stitch groups (cached Path2D objects in mm coordinates)
  // -------------------------------------------------------------------------
  private buildGroups(plan: Plan, from = 0, to = plan.x.length): StitchGroup[] {
    const groups: StitchGroup[] = [];
    let ci = 0;
    // colour index at `from`
    for (let i = 0; i < from; i++) if (plan.c[i] === COLOR) ci++;
    let g: StitchGroup | null = null;
    const open = (i: number): StitchGroup => {
      const ng: StitchGroup = { start: i, end: i, color: plan.colors[ci] ?? '#000000', obj: plan.o[i], underlay: plan.u[i] === 1, buckets: [], flat: new Path2D(), jumps: new Path2D(), count: 0 };
      for (let k = 0; k < BUCKETS; k++) ng.buckets.push(new Path2D());
      groups.push(ng);
      return ng;
    };
    let px = 0, py = 0, prev = -1;
    for (let i = from; i < to; i++) {
      const c = plan.c[i], x = plan.x[i], y = plan.y[i];
      if (c === COLOR) {
        ci++;
        g = null;
      }
      if (!g || g.obj !== plan.o[i] || g.underlay !== (plan.u[i] === 1) || g.count > 4000) g = open(i);
      g.end = i + 1;
      if (c === ST) {
        if (prev === ST) {
          const dx = x - px, dy = y - py;
          if (dx !== 0 || dy !== 0) {
            let a = Math.atan2(dy, dx);
            if (a < 0) a += Math.PI;
            const b = Math.min(BUCKETS - 1, Math.floor((a / Math.PI) * BUCKETS));
            g.buckets[b].moveTo(px, py);
            g.buckets[b].lineTo(x, y);
            g.flat.moveTo(px, py);
            g.flat.lineTo(x, y);
            g.count++;
          }
        }
      } else if (c === JUMP && i > 0) {
        g.jumps.moveTo(px, py);
        g.jumps.lineTo(x, y);
      }
      px = x;
      py = y;
      prev = c;
    }
    return groups;
  }

  private drawGroup(ctx: CanvasRenderingContext2D, g: StitchGroup, alpha: number) {
    const app = this.app;
    if (g.underlay && !app.show.underlay) return;
    const thread = 0.42;
    const px = thread * this.zoom;
    ctx.globalAlpha = alpha;
    if (app.show.realistic && px >= 1.3) {
      ctx.lineCap = 'round';
      // slightly wider when zoomed out so anti-aliasing gaps do not reveal the underlay
      ctx.lineWidth = px < 4 ? thread * 1.35 : thread;
      const dark = luminance(g.color) < 0.12;
      for (let b = 0; b < BUCKETS; b++) {
        // sheen: threads catching the light are brighter
        const t = Math.abs(Math.cos(((b + 0.5) / BUCKETS) * Math.PI - 0.9));
        ctx.strokeStyle = shade(g.color, dark ? t * 0.28 : -0.3 + t * 0.42);
        ctx.stroke(g.buckets[b]);
      }
      if (px > 3) {
        ctx.lineWidth = thread * 0.3;
        ctx.strokeStyle = shade(g.color, 0.45);
        ctx.globalAlpha = alpha * 0.35;
        ctx.stroke(g.flat);
      }
    } else {
      ctx.lineCap = 'butt';
      ctx.lineWidth = Math.max(app.show.realistic ? thread : 0.12, 1 / this.zoom);
      ctx.strokeStyle = g.color;
      ctx.stroke(g.flat);
    }
    ctx.globalAlpha = 1;
  }

  // -------------------------------------------------------------------------
  // Drawing
  // -------------------------------------------------------------------------
  tracePath(ctx: CanvasRenderingContext2D, p: Path) {
    const n = p.nodes.length;
    if (!n) return;
    ctx.moveTo(p.nodes[0].x, p.nodes[0].y);
    const segs = p.closed ? n : n - 1;
    for (let i = 0; i < segs; i++) {
      const b = segmentBezier(p, i);
      const q = p.nodes[(i + 1) % n];
      if (b) ctx.bezierCurveTo(b[1].x, b[1].y, b[2].x, b[2].y, b[3].x, b[3].y);
      else ctx.lineTo(q.x, q.y);
    }
    if (p.closed) ctx.closePath();
  }

  private drawShape(ctx: CanvasRenderingContext2D, d: Design, o: EmbObject, selected: boolean) {
    const color = colorOf(d, o);
    ctx.beginPath();
    if (o.kind === 'manual') {
      for (const p of o.paths) {
        if (!p.nodes.length) continue;
        ctx.moveTo(p.nodes[0].x, p.nodes[0].y);
        for (let i = 1; i < p.nodes.length; i++) ctx.lineTo(p.nodes[i].x, p.nodes[i].y);
      }
    } else {
      for (const p of o.paths) this.tracePath(ctx, p);
    }
    const artwork = o.sp.type === 'none' && !o.stroke;
    if (artwork && !selected && hasFill(o)) {
      ctx.globalAlpha = 0.45;
      ctx.fillStyle = color;
      ctx.fill(fillRule(o));
      ctx.globalAlpha = 1;
    }
    const edge = o.stroke ? palette(d)[o.stroke.ci] ?? color : color;
    ctx.lineWidth = artwork && isLine(o) && !selected ? o.sp.width : (selected ? 1.6 : 1) / this.zoom;
    ctx.strokeStyle = selected ? '#ff3d8b' : artwork ? color : luminance(edge) > 0.75 ? '#555c' : edge;
    if (!selected && !artwork) ctx.setLineDash([4 / this.zoom, 3 / this.zoom]);
    ctx.stroke();
    ctx.setLineDash([]);
    if (o.kind === 'column' && o.paths.length >= 2 && selected) {
      // rungs between corresponding rail nodes
      ctx.beginPath();
      const a = o.paths[0].nodes, b = o.paths[1].nodes;
      for (let i = 0; i < Math.min(a.length, b.length); i++) {
        ctx.moveTo(a[i].x, a[i].y);
        ctx.lineTo(b[i].x, b[i].y);
      }
      ctx.lineWidth = 0.8 / this.zoom;
      ctx.strokeStyle = '#ff3d8b88';
      ctx.stroke();
    }
  }

  private densityMap(plan: Plan) {
    if (this.density && this.density.plan === plan) return this.density;
    const s = plan.stats;
    const cell = 1; // mm
    const w = Math.max(1, Math.ceil(s.width / cell) + 2), h = Math.max(1, Math.ceil(s.height / cell) + 2);
    const acc = new Float32Array(w * h);
    let px = 0, py = 0, prev = -1;
    for (let i = 0; i < plan.x.length; i++) {
      const x = plan.x[i], y = plan.y[i];
      if (plan.c[i] === ST && prev === ST) {
        const len = Math.hypot(x - px, y - py);
        const n = Math.max(1, Math.ceil(len / 0.5));
        for (let k = 0; k < n; k++) {
          const t = (k + 0.5) / n;
          const cx = Math.floor((px + (x - px) * t - s.x0) / cell) + 1, cy = Math.floor((py + (y - py) * t - s.y0) / cell) + 1;
          if (cx >= 0 && cy >= 0 && cx < w && cy < h) acc[cy * w + cx] += len / n;
        }
      }
      px = x;
      py = y;
      prev = plan.c[i];
    }
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const cx2 = c.getContext('2d')!;
    const img = cx2.createImageData(w, h);
    for (let i = 0; i < w * h; i++) {
      // thread length per mm²: ~2.5 mm is a normal single fill layer, above 7 is very dense
      const v = acc[i] / (cell * cell);
      if (v <= 0.05) continue;
      const t = Math.min(1, v / 9);
      const r = t < 0.5 ? 0 + t * 2 * 255 : 255, g = t < 0.5 ? 200 : 200 * (1 - (t - 0.5) * 2), b = t < 0.5 ? 255 * (1 - t * 2) : 0;
      img.data[i * 4] = r;
      img.data[i * 4 + 1] = g;
      img.data[i * 4 + 2] = b;
      img.data[i * 4 + 3] = 215;
    }
    cx2.putImageData(img, 0, 0);
    this.density = { canvas: c, x0: s.x0 - cell, y0: s.y0 - cell, cell, plan };
    return this.density;
  }

  draw() {
    const { ctx, app } = this;
    const d = app.design;
    const W = this.canvas.width, H = this.canvas.height;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#23262d';
    ctx.fillRect(0, 0, W, H);
    ctx.setTransform(this.zoom * this.dpr, 0, 0, this.zoom * this.dpr, this.ox * this.dpr, this.oy * this.dpr);
    const z = this.zoom;
    const hoop = hoopSize(d);
    const fabric = d.colorways[d.colorway].fabric;

    // fabric + hoop
    if (app.show.hoop) {
      const r = 8;
      ctx.beginPath();
      ctx.roundRect(-hoop.w / 2 - 6, -hoop.h / 2 - 6, hoop.w + 12, hoop.h + 12, r + 6);
      ctx.fillStyle = '#3a3f4a';
      ctx.fill();
      ctx.beginPath();
      ctx.roundRect(-hoop.w / 2, -hoop.h / 2, hoop.w, hoop.h, r);
      ctx.fillStyle = fabric;
      ctx.fill();
    } else {
      const wv = this.toWorld(0, 0), wv2 = this.toWorld(this.width, this.height);
      ctx.fillStyle = fabric;
      ctx.fillRect(wv.x, wv.y, wv2.x - wv.x, wv2.y - wv.y);
    }

    // grid
    if (app.show.grid && z > 1.2) {
      const light = luminance(fabric) > 0.5;
      const x0 = app.show.hoop ? -hoop.w / 2 : this.toWorld(0, 0).x, x1 = app.show.hoop ? hoop.w / 2 : this.toWorld(this.width, 0).x;
      const y0 = app.show.hoop ? -hoop.h / 2 : this.toWorld(0, 0).y, y1 = app.show.hoop ? hoop.h / 2 : this.toWorld(0, this.height).y;
      const step = z > 14 ? 1 : 10;
      ctx.lineWidth = 1 / z;
      for (const major of [false, true]) {
        ctx.beginPath();
        for (let x = Math.ceil(x0 / step) * step; x <= x1 + 1e-6; x += step) {
          if ((Math.round(x) % 10 === 0) !== major && step === 1) continue;
          if (step === 10 && !major) continue;
          ctx.moveTo(x, y0);
          ctx.lineTo(x, y1);
        }
        for (let y = Math.ceil(y0 / step) * step; y <= y1 + 1e-6; y += step) {
          if ((Math.round(y) % 10 === 0) !== major && step === 1) continue;
          if (step === 10 && !major) continue;
          ctx.moveTo(x0, y);
          ctx.lineTo(x1, y);
        }
        ctx.strokeStyle = light ? (major ? '#0000001f' : '#0000000d') : major ? '#ffffff26' : '#ffffff12';
        ctx.stroke();
      }
      // centre cross
      ctx.beginPath();
      ctx.moveTo(-4, 0);
      ctx.lineTo(4, 0);
      ctx.moveTo(0, -4);
      ctx.lineTo(0, 4);
      ctx.strokeStyle = light ? '#00000055' : '#ffffff66';
      ctx.stroke();
    }

    // reference image
    if (d.bg && d.bg.visible && app.show.bg) {
      if (this.bgSrc !== d.bg.src) {
        this.bgSrc = d.bg.src;
        this.bgImg = new Image();
        this.bgImg.onload = () => this.request();
        this.bgImg.src = d.bg.src;
      }
      if (this.bgImg && this.bgImg.complete && this.bgImg.naturalWidth) {
        ctx.globalAlpha = d.bg.opacity;
        ctx.drawImage(this.bgImg, d.bg.x, d.bg.y, d.bg.w, d.bg.h);
        ctx.globalAlpha = 1;
      }
    }

    // artwork-only objects are always drawn
    for (const o of d.objects) if (o.visible && o.sp.type === 'none' && !o.stroke) this.drawShape(ctx, d, o, false);

    // stitches
    const plan = app.plan;
    if (app.show.stitches) {
      if (this.groupsPlan !== plan) {
        this.groups = this.buildGroups(plan);
        this.groupsPlan = plan;
      }
      const limit = app.sim.on ? app.sim.pos : plan.x.length;
      const dim = app.show.unselectedDim && app.sel.size > 0;
      for (const g of this.groups) {
        if (app.dragging && app.sel.has(g.obj)) continue;
        if (g.start >= limit) break;
        const alpha = dim && !app.sel.has(g.obj) ? 0.18 : 1;
        if (g.end <= limit) this.drawGroup(ctx, g, alpha);
        else for (const pg of this.buildGroups(plan, g.start, limit)) this.drawGroup(ctx, pg, alpha);
        if (app.show.jumps) {
          ctx.lineWidth = 1 / z;
          ctx.setLineDash([3 / z, 3 / z]);
          ctx.strokeStyle = '#ff7a00cc';
          ctx.stroke(g.jumps);
          ctx.setLineDash([]);
        }
      }
      if (app.show.needles && z > 6) {
        ctx.fillStyle = '#000000b0';
        const r = Math.min(0.12, 1.6 / z);
        const a = this.toWorld(0, 0), b = this.toWorld(this.width, this.height);
        ctx.beginPath();
        for (let i = 0; i < limit; i++) {
          if (plan.c[i] !== ST) continue;
          const x = plan.x[i], y = plan.y[i];
          if (x < a.x || x > b.x || y < a.y || y > b.y) continue;
          ctx.moveTo(x + r, y);
          ctx.arc(x, y, r, 0, Math.PI * 2);
        }
        ctx.fill();
      }
      if (app.show.functions && z > 2.5) {
        const s = 5 / z;
        for (let i = 0; i < limit; i++) {
          const c = plan.c[i];
          if (c !== TRIM && c !== STOP && c !== COLOR) continue;
          const x = plan.x[i], y = plan.y[i];
          ctx.beginPath();
          if (c === TRIM) {
            ctx.moveTo(x, y - s);
            ctx.lineTo(x + s, y + s * 0.8);
            ctx.lineTo(x - s, y + s * 0.8);
            ctx.closePath();
            ctx.fillStyle = '#ff7a00';
          } else if (c === STOP) {
            ctx.rect(x - s * 0.8, y - s * 0.8, s * 1.6, s * 1.6);
            ctx.fillStyle = '#e02424';
          } else {
            ctx.arc(x, y, s * 0.8, 0, Math.PI * 2);
            ctx.fillStyle = '#7c3aed';
          }
          ctx.fill();
          ctx.lineWidth = 1 / z;
          ctx.strokeStyle = '#fff';
          ctx.stroke();
        }
      }
    }

    if (app.show.density && plan.stats.stitches > 0) {
      const dm = this.densityMap(plan);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(dm.canvas, dm.x0, dm.y0, dm.canvas.width * dm.cell, dm.canvas.height * dm.cell);
      ctx.imageSmoothingEnabled = true;
    }

    // object shapes
    for (const o of d.objects) {
      const sel = app.sel.has(o.id);
      if (!o.visible || (o.sp.type === 'none' && !o.stroke && !sel)) continue;
      if (sel || app.show.shapes || !app.show.stitches || (app.dragging && sel)) this.drawShape(ctx, d, o, sel);
    }

    // stitch player needle
    if (app.sim.on && app.sim.pos > 0 && app.sim.pos <= plan.x.length) {
      const i = app.sim.pos - 1;
      const x = plan.x[i], y = plan.y[i];
      ctx.lineWidth = 1.5 / z;
      ctx.strokeStyle = '#e02424';
      ctx.beginPath();
      ctx.arc(x, y, 6 / z, 0, Math.PI * 2);
      ctx.moveTo(x - 12 / z, y);
      ctx.lineTo(x + 12 / z, y);
      ctx.moveTo(x, y - 12 / z);
      ctx.lineTo(x, y + 12 / z);
      ctx.stroke();
    }

    // hoop limits warning
    if (app.show.hoop && plan.stats.stitches > 0) {
      const s = plan.stats;
      if (s.x0 < -hoop.w / 2 || s.x1 > hoop.w / 2 || s.y0 < -hoop.h / 2 || s.y1 > hoop.h / 2) {
        ctx.lineWidth = 2 / z;
        ctx.strokeStyle = '#e02424';
        ctx.setLineDash([6 / z, 4 / z]);
        ctx.strokeRect(-hoop.w / 2, -hoop.h / 2, hoop.w, hoop.h);
        ctx.setLineDash([]);
      }
    }

    if (this.overlay) this.overlay(ctx, this);
    void END;
  }

  /** Renders the design to an off-screen canvas (PNG export, worksheet, thumbnails). */
  renderImage(pxPerMm: number, opts: { hoop: boolean; background: boolean } = { hoop: false, background: true }): HTMLCanvasElement {
    const app = this.app, d = app.design;
    const s = app.currentPlan().stats;
    const hoop = hoopSize(d);
    const b = opts.hoop || s.stitches === 0 ? { x0: -hoop.w / 2, y0: -hoop.h / 2, x1: hoop.w / 2, y1: hoop.h / 2 } : { x0: s.x0 - 3, y0: s.y0 - 3, x1: s.x1 + 3, y1: s.y1 + 3 };
    const c = document.createElement('canvas');
    c.width = Math.ceil((b.x1 - b.x0) * pxPerMm);
    c.height = Math.ceil((b.y1 - b.y0) * pxPerMm);
    const ctx = c.getContext('2d')!;
    if (opts.background) {
      ctx.fillStyle = d.colorways[d.colorway].fabric;
      ctx.fillRect(0, 0, c.width, c.height);
    }
    ctx.setTransform(pxPerMm, 0, 0, pxPerMm, -b.x0 * pxPerMm, -b.y0 * pxPerMm);
    const saved = { zoom: this.zoom, real: app.show.realistic };
    this.zoom = pxPerMm;
    app.show.realistic = true;
    for (const g of this.buildGroups(app.plan)) this.drawGroup(ctx, g, 1);
    this.zoom = saved.zoom;
    app.show.realistic = saved.real;
    return c;
  }
}
