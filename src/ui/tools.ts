// Canvas tools: selection / transform, reshape, digitizing, shapes, knife, measure.

import { Mat, PNode, Path, Pt, segmentBezier, splitBezier, dist, flattenPath, matAround, matMul, matRotate, matScale, matTranslate, nearestOnPoly, simplify, bboxValid, BBox } from '../core/geom';
import { Design, EmbObject, clone, isFillType, makeObject, makeStyledObject, palette } from '../core/model';
import { generateObject } from '../core/stitch/generate';
import { knifeObjects, objectBBox, selectionBBox, transformObject } from '../core/ops';
import { defaultText, textPaths } from '../core/text';
import { App } from './app';
import { View } from './view';

export interface PE {
  p: Pt;
  sx: number;
  sy: number;
  button: number;
  shift: boolean;
  ctrl: boolean;
  alt: boolean;
}

export interface Tool {
  id: string;
  cursor: string;
  hint: string;
  down?(e: PE): void;
  move?(e: PE): void;
  up?(e: PE): void;
  dbl?(e: PE): void;
  /** Returns true when the key was handled. */
  key?(ev: KeyboardEvent): boolean;
  draw?(ctx: CanvasRenderingContext2D, v: View): void;
  leave?(): void;
  enter?(): void;
}

const ANGLE_TYPES = ['tatami', 'satin', 'zigzagfill', 'trapunto', 'motiffill', 'cross', 'radial'];

export class Tools {
  tools = new Map<string, Tool>();
  active!: Tool;
  private panning: { sx: number; sy: number; ox: number; oy: number } | null = null;
  spaceDown = false;
  cursor: Pt = { x: 0, y: 0 };
  /** Options of the shape tools. */
  polySides = 5;
  starRatio = 0.5;
  /** Node operations of the Reshape tool: corner, smooth, bezier, delete, break, close. */
  nodeOp: (op: string) => void = () => {};
  /** Called by the text tool so the UI can focus the text field. */
  onTextCreated: (() => void) | null = null;

  constructor(public app: App, public view: View) {
    this.register();
    this.active = this.tools.get('select')!;
    const c = view.canvas;
    c.addEventListener('pointerdown', (ev) => this.onDown(ev));
    c.addEventListener('pointermove', (ev) => this.onMove(ev));
    c.addEventListener('pointerup', (ev) => this.onUp(ev));
    c.addEventListener('dblclick', (ev) => this.active.dbl?.(this.pe(ev)));
    c.addEventListener('contextmenu', (ev) => ev.preventDefault());
    c.addEventListener(
      'wheel',
      (ev) => {
        ev.preventDefault();
        const r = c.getBoundingClientRect();
        if (ev.ctrlKey || !ev.shiftKey) view.zoomAt(ev.clientX - r.left, ev.clientY - r.top, Math.exp(-ev.deltaY * 0.0015));
        else {
          view.ox -= ev.deltaY;
          app.emit('view');
        }
      },
      { passive: false },
    );
    view.overlay = (ctx, v) => this.active.draw?.(ctx, v);
    app.on((what) => {
      if (what.has('tool')) this.activate(app.tool);
    });
  }

  activate(id: string) {
    const t = this.tools.get(id);
    if (!t || t === this.active) return;
    this.active.leave?.();
    this.active = t;
    t.enter?.();
    this.view.canvas.style.cursor = t.cursor;
    this.app.setStatus(t.hint);
    this.view.request();
  }

  private pe(ev: MouseEvent): PE {
    const r = this.view.canvas.getBoundingClientRect();
    const sx = ev.clientX - r.left, sy = ev.clientY - r.top;
    let p = this.view.toWorld(sx, sy);
    if (this.app.snap) p = { x: Math.round(p.x), y: Math.round(p.y) };
    return { p, sx, sy, button: ev.button, shift: ev.shiftKey, ctrl: ev.ctrlKey || ev.metaKey, alt: ev.altKey };
  }

  private onDown(ev: PointerEvent) {
    this.view.canvas.setPointerCapture(ev.pointerId);
    const e = this.pe(ev);
    if (ev.button === 1 || this.spaceDown || this.active.id === 'pan') {
      this.panning = { sx: e.sx, sy: e.sy, ox: this.view.ox, oy: this.view.oy };
      this.view.canvas.style.cursor = 'grabbing';
      return;
    }
    this.active.down?.(e);
  }
  private onMove(ev: PointerEvent) {
    const e = this.pe(ev);
    this.cursor = e.p;
    if (this.panning) {
      this.view.ox = this.panning.ox + e.sx - this.panning.sx;
      this.view.oy = this.panning.oy + e.sy - this.panning.sy;
      this.app.emit('view');
      return;
    }
    this.active.move?.(e);
    this.app.emit('cursor');
  }
  private onUp(ev: PointerEvent) {
    if (this.panning) {
      this.panning = null;
      this.view.canvas.style.cursor = this.active.cursor;
      return;
    }
    this.active.up?.(this.pe(ev));
  }

  key(ev: KeyboardEvent): boolean {
    return this.active.key?.(ev) ?? false;
  }

  // -------------------------------------------------------------------------
  private register() {
    const { app, view } = this;
    const add = (t: Tool) => this.tools.set(t.id, t);
    const px = (n: number) => n / view.zoom;
    const self = this;
    const sub2 = (a: Pt, b: Pt): Pt => ({ x: a.x - b.x, y: a.y - b.y });
    const snap15 = (from: Pt, p: Pt): Pt => {
      const a = Math.round(Math.atan2(p.y - from.y, p.x - from.x) / (Math.PI / 12)) * (Math.PI / 12);
      const l = dist(p, from);
      return { x: from.x + Math.cos(a) * l, y: from.y + Math.sin(a) * l };
    };
    // ------------------------------------------- new objects + live stitch preview
    const newObject = (d: Design, paths: Path[], closedShape: boolean, name?: string) =>
      makeStyledObject(d, paths, closedShape, app.curFill, app.curColor, app.curStroke, app.curStrokeWidth, app.curStrokeColor, name);
    let pvKey = '';
    let pvBlocks: { pts: Pt[]; color: string }[] = [];
    /** Draws the stitches the shape being drawn would produce with the current fill / stroke. */
    const drawPreview = (ctx: CanvasRenderingContext2D, v: View, paths: Path[], closedShape: boolean) => {
      if (!app.livePreview) return;
      const key = JSON.stringify([paths, closedShape, app.curFill, app.curStroke, app.curStrokeWidth, app.curColor, app.curStrokeColor]);
      if (key !== pvKey) {
        pvKey = key;
        pvBlocks = [];
        try {
          const d = app.design;
          const o = newObject({ ...d, nextId: 0 } as Design, clone(paths), closedShape);
          const pal = palette(d);
          for (const b of generateObject(o, null)) pvBlocks.push({ pts: b.pts, color: (b.stroke && o.stroke ? pal[o.stroke.ci] : pal[o.ci]) ?? '#000000' });
        } catch {
          pvBlocks = [];
        }
      }
      ctx.save();
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.lineWidth = Math.max(0.32, 1 / v.zoom);
      ctx.globalAlpha = 0.9;
      for (const b of pvBlocks) {
        if (b.pts.length < 2) continue;
        ctx.strokeStyle = b.color;
        ctx.beginPath();
        ctx.moveTo(b.pts[0].x, b.pts[0].y);
        for (let i = 1; i < b.pts.length; i++) ctx.lineTo(b.pts[i].x, b.pts[i].y);
        ctx.stroke();
      }
      ctx.restore();
    };
    const drawNode = (ctx: CanvasRenderingContext2D, z: number, n: PNode, s: number, fill: string) => {
      ctx.fillStyle = fill;
      ctx.strokeStyle = '#1b1d22';
      ctx.lineWidth = 1 / z;
      ctx.beginPath();
      if (n.c || n.hi || n.ho) ctx.arc(n.x, n.y, s, 0, Math.PI * 2);
      else ctx.rect(n.x - s, n.y - s, s * 2, s * 2);
      ctx.fill();
      ctx.stroke();
    };
    const drawHandles = (ctx: CanvasRenderingContext2D, z: number, n: PNode) => {
      for (const hd of [n.hi, n.ho]) {
        if (!hd) continue;
        ctx.strokeStyle = '#2d7ff9';
        ctx.lineWidth = 1 / z;
        ctx.beginPath();
        ctx.moveTo(n.x, n.y);
        ctx.lineTo(n.x + hd.x, n.y + hd.y);
        ctx.stroke();
        ctx.fillStyle = '#fff';
        ctx.beginPath();
        ctx.arc(n.x + hd.x, n.y + hd.y, 3 / z, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    };

    // ---------------------------------------------------------------- select
    type Drag =
      | { kind: 'move'; start: Pt; orig: EmbObject[]; moved: boolean }
      | { kind: 'scale'; start: Pt; orig: EmbObject[]; box: BBox; hx: number; hy: number; moved: boolean }
      | { kind: 'rotate'; start: Pt; orig: EmbObject[]; cx: number; cy: number; moved: boolean }
      | { kind: 'marquee'; start: Pt; cur: Pt; add: boolean };
    let drag: Drag | null = null;
    const applyLive = (orig: EmbObject[], m: Mat) => {
      const byId = new Map(app.design.objects.map((o) => [o.id, o]));
      for (const src of orig) {
        const o = byId.get(src.id);
        if (!o) continue;
        const c = clone(src);
        transformObject(c, m);
        o.paths = c.paths;
        o.sp.angle = c.sp.angle;
        if (o.text && c.text) o.text.m = c.text.m;
      }
    };
    const handles = (b: BBox) => {
      const xm = (b.x0 + b.x1) / 2, ym = (b.y0 + b.y1) / 2;
      return [
        { x: b.x0, y: b.y0, hx: -1, hy: -1 }, { x: xm, y: b.y0, hx: 0, hy: -1 }, { x: b.x1, y: b.y0, hx: 1, hy: -1 },
        { x: b.x1, y: ym, hx: 1, hy: 0 }, { x: b.x1, y: b.y1, hx: 1, hy: 1 }, { x: xm, y: b.y1, hx: 0, hy: 1 },
        { x: b.x0, y: b.y1, hx: -1, hy: 1 }, { x: b.x0, y: ym, hx: -1, hy: 0 },
      ];
    };
    add({
      id: 'select',
      cursor: 'default',
      hint: 'Select: click an object, Shift+click adds, drag to move, handles scale/rotate. Alt+click picks inside a group.',
      down(e) {
        const sel = app.selected();
        const b = selectionBBox(sel);
        if (sel.length && bboxValid(b) && e.button === 0) {
          const rot = { x: (b.x0 + b.x1) / 2, y: b.y0 - px(26) };
          if (dist(e.p, rot) < px(8)) {
            drag = { kind: 'rotate', start: e.p, orig: clone(sel), cx: (b.x0 + b.x1) / 2, cy: (b.y0 + b.y1) / 2, moved: false };
            return;
          }
          for (const h of handles(b)) {
            if (dist(e.p, h) < px(7)) {
              drag = { kind: 'scale', start: e.p, orig: clone(sel), box: b, hx: h.hx, hy: h.hy, moved: false };
              return;
            }
          }
        }
        const hit = view.hit(e.p);
        if (hit) {
          const unit = e.alt ? [hit] : app.withGroups([hit]);
          if (e.shift) {
            if (app.sel.has(hit.id)) for (const o of unit) app.sel.delete(o.id);
            else for (const o of unit) app.sel.add(o.id);
            app.emit('sel');
          } else if (!app.sel.has(hit.id)) {
            app.select(unit.map((o) => o.id));
          }
          if (e.button === 0) drag = { kind: 'move', start: e.p, orig: clone(app.selected()), moved: false };
        } else {
          drag = { kind: 'marquee', start: e.p, cur: e.p, add: e.shift };
        }
      },
      move(e) {
        if (!drag) return;
        if (drag.kind === 'marquee') {
          drag.cur = e.p;
          view.request();
          return;
        }
        if (!drag.moved) {
          if (dist(e.p, drag.start) < px(3)) return;
          drag.moved = true;
          app.pushUndo();
          app.dragging = true;
        }
        let m: Mat;
        if (drag.kind === 'move') {
          let dx = e.p.x - drag.start.x, dy = e.p.y - drag.start.y;
          if (e.ctrl) {
            if (Math.abs(dx) > Math.abs(dy)) dy = 0;
            else dx = 0;
          }
          m = matTranslate(dx, dy);
        } else if (drag.kind === 'scale') {
          const b = drag.box;
          const w = b.x1 - b.x0 || 1, h = b.y1 - b.y0 || 1;
          const ax = e.alt ? (b.x0 + b.x1) / 2 : drag.hx > 0 ? b.x0 : drag.hx < 0 ? b.x1 : (b.x0 + b.x1) / 2;
          const ay = e.alt ? (b.y0 + b.y1) / 2 : drag.hy > 0 ? b.y0 : drag.hy < 0 ? b.y1 : (b.y0 + b.y1) / 2;
          const k = e.alt ? 2 : 1;
          let sx = drag.hx ? 1 + (k * drag.hx * (e.p.x - drag.start.x)) / w : 1;
          let sy = drag.hy ? 1 + (k * drag.hy * (e.p.y - drag.start.y)) / h : 1;
          if (drag.hx && drag.hy && !e.shift) sx = sy = Math.abs(sx - 1) > Math.abs(sy - 1) ? sx : sy; // proportional
          if (Math.abs(sx) < 0.02) sx = 0.02;
          if (Math.abs(sy) < 0.02) sy = 0.02;
          m = matAround(matScale(sx, sy), ax, ay);
          app.status = `Scale ${(sx * 100).toFixed(0)}% × ${(sy * 100).toFixed(0)}%  →  ${(w * Math.abs(sx)).toFixed(1)} × ${(h * Math.abs(sy)).toFixed(1)} mm`;
          app.emit('status');
        } else {
          let a = Math.atan2(e.p.y - drag.cy, e.p.x - drag.cx) - Math.atan2(drag.start.y - drag.cy, drag.start.x - drag.cx);
          if (e.ctrl) a = (Math.round((a * 180) / Math.PI / 15) * 15 * Math.PI) / 180;
          m = matAround(matRotate(a), drag.cx, drag.cy);
          app.status = `Rotate ${((a * 180) / Math.PI).toFixed(1)}°`;
          app.emit('status');
        }
        applyLive(drag.orig, m);
        app.emit('view');
      },
      up(e) {
        const d = drag;
        drag = null;
        if (!d) return;
        if (d.kind === 'marquee') {
          const x0 = Math.min(d.start.x, d.cur.x), x1 = Math.max(d.start.x, d.cur.x), y0 = Math.min(d.start.y, d.cur.y), y1 = Math.max(d.start.y, d.cur.y);
          if (x1 - x0 < px(3) && y1 - y0 < px(3)) {
            if (!d.add) app.select([]);
          } else {
            const inside = app.design.objects.filter((o) => {
              if (!o.visible || o.locked) return false;
              const b = objectBBox(o);
              return bboxValid(b) && b.x0 >= x0 && b.x1 <= x1 && b.y0 >= y0 && b.y1 <= y1;
            });
            app.select(app.withGroups(inside).map((o) => o.id), d.add);
          }
          view.request();
          return;
        }
        if (d.moved) {
          app.dragging = false;
          app.afterEdit();
        } else if (d.kind === 'move' && !e.shift) {
          // plain click on an already selected object: narrow the selection to it
          const hit = view.hit(e.p);
          if (hit && app.sel.size > 1) app.select((e.alt ? [hit] : app.withGroups([hit])).map((o) => o.id));
        }
      },
      key(ev) {
        const step = ev.shiftKey ? 5 : ev.altKey ? 0.1 : 0.5;
        const dx = ev.key === 'ArrowLeft' ? -step : ev.key === 'ArrowRight' ? step : 0;
        const dy = ev.key === 'ArrowUp' ? -step : ev.key === 'ArrowDown' ? step : 0;
        if ((dx || dy) && app.sel.size && !app.sim.on) {
          app.edit(() => app.selected().forEach((o) => transformObject(o, matTranslate(dx, dy))));
          return true;
        }
        return false;
      },
      draw(ctx, v) {
        const z = v.zoom;
        if (drag?.kind === 'marquee') {
          ctx.lineWidth = 1 / z;
          ctx.setLineDash([4 / z, 3 / z]);
          ctx.strokeStyle = '#2d7ff9';
          ctx.fillStyle = '#2d7ff91c';
          const r = [Math.min(drag.start.x, drag.cur.x), Math.min(drag.start.y, drag.cur.y), Math.abs(drag.cur.x - drag.start.x), Math.abs(drag.cur.y - drag.start.y)] as const;
          ctx.fillRect(...r);
          ctx.strokeRect(...r);
          ctx.setLineDash([]);
        }
        const sel = app.selected();
        if (!sel.length) return;
        const b = selectionBBox(sel);
        if (!bboxValid(b)) return;
        ctx.lineWidth = 1 / z;
        ctx.strokeStyle = '#2d7ff9';
        ctx.strokeRect(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0);
        const s = 4 / z;
        ctx.fillStyle = '#fff';
        for (const h of handles(b)) {
          ctx.fillRect(h.x - s, h.y - s, s * 2, s * 2);
          ctx.strokeRect(h.x - s, h.y - s, s * 2, s * 2);
        }
        const rx = (b.x0 + b.x1) / 2, ry = b.y0 - 26 / z;
        ctx.beginPath();
        ctx.moveTo(rx, b.y0);
        ctx.lineTo(rx, ry);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(rx, ry, 5 / z, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      },
    });

    // --------------------------------------------------------------- reshape
    let nodeSel = new Set<string>(); // "pathIndex:nodeIndex"
    let nodeDrag: { start: Pt; orig: Path[]; moved: boolean } | null = null;
    let angleDrag: { cx: number; cy: number; moved: boolean } | null = null;
    let nodeMarquee: { start: Pt; cur: Pt } | null = null;
    let handleDrag: { pi: number; ni: number; which: 'hi' | 'ho'; sym: boolean; moved: boolean } | null = null;
    const showHandlesFor = (o: EmbObject, pi: number, ni: number) => o.paths.reduce((s, p) => s + p.nodes.length, 0) <= 60 || nodeSel.has(`${pi}:${ni}`);
    /** Live stitch regeneration while reshaping (skipped for very heavy designs). */
    const liveEdit = () => {
      if (app.plan.x.length < 60000) app.emit('design', 'view');
      else {
        app.dragging = true;
        app.emit('view');
      }
    };
    const target = (): EmbObject | null => {
      const s = app.selected();
      return s.length ? s[0] : null;
    };
    const angleHandle = (o: EmbObject) => {
      const b = objectBBox(o);
      const cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
      const r = Math.max(6, Math.min(40, Math.hypot(b.x1 - b.x0, b.y1 - b.y0) * 0.35));
      const a = (o.sp.angle * Math.PI) / 180;
      return { cx, cy, r, x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r };
    };
    add({
      id: 'reshape',
      cursor: 'crosshair',
      hint: 'Reshape: drag nodes and Bézier handles (Alt = move one handle only, Shift = equal lengths), Alt+drag a node to pull out handles, click the outline to add a node, Space toggles corner/smooth, Q converts to Bézier handles, Delete removes. Drag the round handle to set the stitch angle.',
      enter() {
        nodeSel = new Set();
      },
      down(e) {
        const o = target();
        if (o && o.kind !== 'text') {
          if (ANGLE_TYPES.includes(o.sp.type)) {
            const h = angleHandle(o);
            if (dist(e.p, h) < px(9)) {
              angleDrag = { cx: h.cx, cy: h.cy, moved: false };
              return;
            }
          }
          // Bézier handle hit
          if (o.kind !== 'manual') {
            for (let pi = 0; pi < o.paths.length; pi++) {
              const nodes = o.paths[pi].nodes;
              for (let ni = 0; ni < nodes.length; ni++) {
                if (!showHandlesFor(o, pi, ni)) continue;
                const n = nodes[ni];
                for (const which of ['ho', 'hi'] as const) {
                  const hd = n[which];
                  if (hd && Math.hypot(hd.x, hd.y) > px(2) && dist(e.p, { x: n.x + hd.x, y: n.y + hd.y }) < px(6)) {
                    handleDrag = { pi, ni, which, sym: false, moved: false };
                    return;
                  }
                }
              }
            }
          }
          // node hit
          for (let pi = 0; pi < o.paths.length; pi++) {
            const nodes = o.paths[pi].nodes;
            for (let ni = 0; ni < nodes.length; ni++) {
              if (dist(e.p, nodes[ni]) < px(7)) {
                const k = `${pi}:${ni}`;
                if (e.alt && o.kind !== 'manual') {
                  // Alt+drag pulls a fresh pair of symmetric handles out of the node
                  nodeSel = new Set([k]);
                  handleDrag = { pi, ni, which: 'ho', sym: true, moved: false };
                  return;
                }
                if (e.button === 2) {
                  app.edit(() => (nodes[ni].c = !nodes[ni].c));
                  return;
                }
                if (e.shift) {
                  if (nodeSel.has(k)) nodeSel.delete(k);
                  else nodeSel.add(k);
                } else if (!nodeSel.has(k)) nodeSel = new Set([k]);
                nodeDrag = { start: e.p, orig: clone(o.paths), moved: false };
                view.request();
                return;
              }
            }
          }
          // insert a node on the outline
          if (o.kind !== 'manual' || true) {
            for (let pi = 0; pi < o.paths.length; pi++) {
              const path = o.paths[pi];
              if (path.nodes.length < 2) continue;
              const marks: number[] = [];
              const flat = o.kind === 'manual' ? path.nodes : flattenPath(path, 0.3, marks);
              const near = nearestOnPoly(e.p, flat, path.closed);
              if (near.d < px(6)) {
                let seg = near.i;
                if (o.kind !== 'manual') {
                  seg = 0;
                  for (let k = 0; k < marks.length; k++) if (marks[k] <= near.i) seg = k;
                }
                app.edit(() => {
                  let node: PNode = { x: near.pt.x, y: near.pt.y };
                  const n1 = path.nodes[seg], n2 = path.nodes[(seg + 1) % path.nodes.length];
                  const bz = o.kind !== 'manual' && (n1.ho || n2.hi) ? segmentBezier(path, seg) : null;
                  if (bz) {
                    // exact split of a Bézier segment: the curve keeps its shape
                    const k = (marks[seg + 1] ?? flat.length) - marks[seg];
                    const tt = Math.max(0.03, Math.min(0.97, (near.i - marks[seg] + near.t) / Math.max(1, k)));
                    const [L, R] = splitBezier(bz, tt);
                    n1.ho = sub2(L[1], n1);
                    n2.hi = sub2(R[2], n2);
                    node = { x: L[3].x, y: L[3].y, c: true, hi: sub2(L[2], L[3]), ho: sub2(R[1], L[3]) };
                  } else if (e.button === 2 || (path.nodes[seg].c && path.nodes[(seg + 1) % path.nodes.length].c)) node.c = true;
                  path.nodes.splice(seg + 1, 0, node);
                  if (o.kind === 'column' && o.paths.length >= 2) {
                    // keep both rails in step: add the matching node on the other rail
                    const other = o.paths[1 - pi];
                    if (other && other.nodes.length > seg + 1) {
                      const a = other.nodes[seg], b = other.nodes[seg + 1];
                      other.nodes.splice(seg + 1, 0, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, c: node.c });
                    }
                  }
                });
                nodeSel = new Set([`${pi}:${seg + 1}`]);
                nodeDrag = { start: e.p, orig: clone(o.paths), moved: true };
                return;
              }
            }
          }
        }
        const hit = view.hit(e.p);
        if (hit && hit !== o) {
          app.select([hit.id]);
          nodeSel = new Set();
          return;
        }
        if (o) nodeMarquee = { start: e.p, cur: e.p };
        else if (!hit) app.select([]);
      },
      move(e) {
        const o = target();
        if (!o) return;
        if (angleDrag) {
          if (!angleDrag.moved) {
            angleDrag.moved = true;
            app.pushUndo();
            app.dragging = true;
          }
          let a = (Math.atan2(e.p.y - angleDrag.cy, e.p.x - angleDrag.cx) * 180) / Math.PI;
          if (e.ctrl) a = Math.round(a / 15) * 15;
          o.sp.angle = Math.round((((a % 180) + 180) % 180) * 10) / 10;
          app.setStatus(`Stitch angle ${o.sp.angle}°`);
          app.emit('view', 'props');
          return;
        }
        if (nodeMarquee) {
          nodeMarquee.cur = e.p;
          view.request();
          return;
        }
        if (handleDrag) {
          const n = o.paths[handleDrag.pi]?.nodes[handleDrag.ni];
          if (!n) return;
          if (!handleDrag.moved) {
            if (dist(e.p, n) < px(3) && handleDrag.sym) return;
            handleDrag.moved = true;
            app.pushUndo();
          }
          const hd = { x: e.p.x - n.x, y: e.p.y - n.y };
          const other = handleDrag.which === 'hi' ? 'ho' : 'hi';
          n[handleDrag.which] = hd;
          n.c = true;
          const oh = n[other];
          const l = Math.hypot(hd.x, hd.y) || 1e-9;
          if (handleDrag.sym) n[other] = { x: -hd.x, y: -hd.y };
          else if (oh && !e.alt) {
            const ol = e.shift ? l : Math.hypot(oh.x, oh.y);
            n[other] = { x: (-hd.x / l) * ol, y: (-hd.y / l) * ol };
          }
          liveEdit();
          return;
        }
        if (!nodeDrag) return;
        if (!nodeDrag.moved) {
          if (dist(e.p, nodeDrag.start) < px(2)) return;
          nodeDrag.moved = true;
          app.pushUndo();
        }
        const dx = e.p.x - nodeDrag.start.x, dy = e.p.y - nodeDrag.start.y;
        for (const k of nodeSel) {
          const [pi, ni] = k.split(':').map(Number);
          const src = nodeDrag.orig[pi]?.nodes[ni];
          const dst = o.paths[pi]?.nodes[ni];
          if (src && dst) {
            dst.x = src.x + dx;
            dst.y = src.y + dy;
          }
        }
        liveEdit();
      },
      up() {
        const o = target();
        if (nodeMarquee && o) {
          const m = nodeMarquee;
          nodeMarquee = null;
          const x0 = Math.min(m.start.x, m.cur.x), x1 = Math.max(m.start.x, m.cur.x), y0 = Math.min(m.start.y, m.cur.y), y1 = Math.max(m.start.y, m.cur.y);
          nodeSel = new Set();
          if (x1 - x0 > px(3) || y1 - y0 > px(3)) {
            o.paths.forEach((p, pi) => p.nodes.forEach((n, ni) => n.x >= x0 && n.x <= x1 && n.y >= y0 && n.y <= y1 && nodeSel.add(`${pi}:${ni}`)));
          } else if (!view.hit(m.start)) app.select([]);
          view.request();
          return;
        }
        const moved = (nodeDrag && nodeDrag.moved) || (angleDrag && angleDrag.moved) || (handleDrag && handleDrag.moved);
        handleDrag = null;
        nodeDrag = null;
        angleDrag = null;
        if (moved) {
          app.dragging = false;
          app.afterEdit();
        }
      },
      key(ev) {
        const o = target();
        if (!o || !nodeSel.size) return false;
        const picks = [...nodeSel].map((k) => k.split(':').map(Number) as [number, number]);
        if (ev.key === 'Delete' || ev.key === 'Backspace') {
          app.edit(() => {
            for (const [pi, ni] of picks.sort((a, b) => b[1] - a[1])) {
              const p = o.paths[pi];
              if (p && p.nodes.length > (p.closed ? 3 : 2)) p.nodes.splice(ni, 1);
            }
          });
          nodeSel = new Set();
          return true;
        }
        if (ev.key === ' ') {
          const anySmooth = picks.some(([pi, ni]) => { const n = o.paths[pi]?.nodes[ni]; return n && (n.c || n.hi || n.ho); });
          self.nodeOp(anySmooth ? 'corner' : 'smooth');
          return true;
        }
        if (ev.key === 'q' || ev.key === 'Q') return self.nodeOp('bezier'), true;
        const step = ev.shiftKey ? 2 : 0.2;
        const dx = ev.key === 'ArrowLeft' ? -step : ev.key === 'ArrowRight' ? step : 0;
        const dy = ev.key === 'ArrowUp' ? -step : ev.key === 'ArrowDown' ? step : 0;
        if (dx || dy) {
          app.edit(() => picks.forEach(([pi, ni]) => {
            const n = o.paths[pi]?.nodes[ni];
            if (n) {
              n.x += dx;
              n.y += dy;
            }
          }));
          return true;
        }
        return false;
      },
      draw(ctx, v) {
        const o = target();
        const z = v.zoom;
        if (nodeMarquee) {
          ctx.lineWidth = 1 / z;
          ctx.setLineDash([4 / z, 3 / z]);
          ctx.strokeStyle = '#2d7ff9';
          ctx.strokeRect(Math.min(nodeMarquee.start.x, nodeMarquee.cur.x), Math.min(nodeMarquee.start.y, nodeMarquee.cur.y), Math.abs(nodeMarquee.cur.x - nodeMarquee.start.x), Math.abs(nodeMarquee.cur.y - nodeMarquee.start.y));
          ctx.setLineDash([]);
        }
        if (!o) return;
        if (o.kind === 'text') return;
        const tooMany = o.paths.reduce((s, p) => s + p.nodes.length, 0) > 6000;
        ctx.lineWidth = 1.2 / z;
        const s = (o.kind === 'manual' ? 2.6 : 4) / z;
        if (!tooMany) {
          o.paths.forEach((p, pi) =>
            p.nodes.forEach((n, ni) => {
              const selected = nodeSel.has(`${pi}:${ni}`);
              if (o.kind !== 'manual' && showHandlesFor(o, pi, ni)) drawHandles(ctx, z, n);
              drawNode(ctx, z, n, s, selected ? '#ff3d8b' : n.c || n.hi || n.ho ? '#7dd3fc' : '#fde047');
              ctx.lineWidth = 1.2 / z;
            }),
          );
        }
        if (ANGLE_TYPES.includes(o.sp.type)) {
          const h = angleHandle(o);
          ctx.strokeStyle = '#16a34a';
          ctx.lineWidth = 1.5 / z;
          ctx.beginPath();
          ctx.moveTo(2 * h.cx - h.x, 2 * h.cy - h.y);
          ctx.lineTo(h.x, h.y);
          ctx.stroke();
          ctx.fillStyle = '#16a34a';
          ctx.beginPath();
          ctx.arc(h.x, h.y, 6 / z, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = '#fff';
          ctx.stroke();
        }
      },
    });

    this.nodeOp = (op: string) => {
      const o = target();
      if (!o || o.kind === 'text' || o.kind === 'manual') return;
      const picks = [...nodeSel].map((k) => k.split(':').map(Number) as [number, number]).filter(([pi, ni]) => o.paths[pi]?.nodes[ni]);
      if (!picks.length && op !== 'close') {
        app.setStatus('Select one or more nodes with the Reshape tool first.');
        return;
      }
      const third = (a: Pt, b: Pt): Pt => ({ x: (b.x - a.x) / 3, y: (b.y - a.y) / 3 });
      app.edit(() => {
        if (op === 'corner' || op === 'smooth') {
          for (const [pi, ni] of picks) {
            const n = o.paths[pi].nodes[ni];
            delete n.hi;
            delete n.ho;
            if (op === 'smooth') n.c = true;
            else delete n.c;
          }
        } else if (op === 'bezier') {
          const calc = picks.map(([pi, ni]) => {
            const p = o.paths[pi], N = p.nodes.length, n = p.nodes[ni];
            const hasNext = p.closed || ni < N - 1, hasPrev = p.closed || ni > 0;
            const nb = hasNext ? segmentBezier(p, ni) : null;
            const pb = hasPrev ? segmentBezier(p, (ni - 1 + N) % N) : null;
            return {
              n,
              ho: hasNext ? (nb ? sub2(nb[1], n) : third(n, p.nodes[(ni + 1) % N])) : undefined,
              hi: hasPrev ? (pb ? sub2(pb[2], n) : third(n, p.nodes[(ni - 1 + N) % N])) : undefined,
            };
          });
          for (const c of calc) {
            c.n.c = true;
            if (c.ho) c.n.ho = c.ho;
            if (c.hi) c.n.hi = c.hi;
          }
        } else if (op === 'delete') {
          for (const [pi, ni] of picks.sort((a, b) => b[1] - a[1])) {
            const p = o.paths[pi];
            if (p.nodes.length > (p.closed ? 3 : 2)) p.nodes.splice(ni, 1);
          }
        } else if (op === 'break') {
          const [pi, ni] = picks[0];
          const p = o.paths[pi], N = p.nodes.length;
          if (p.closed) {
            const nodes = [...p.nodes.slice(ni), ...p.nodes.slice(0, ni), clone(p.nodes[ni])];
            delete nodes[0].hi;
            delete nodes[nodes.length - 1].ho;
            p.nodes = nodes;
            p.closed = false;
          } else if (ni > 0 && ni < N - 1) {
            const a = p.nodes.slice(0, ni + 1), b = [clone(p.nodes[ni]), ...p.nodes.slice(ni + 1)];
            delete a[a.length - 1].ho;
            delete b[0].hi;
            p.nodes = a;
            o.paths.splice(pi + 1, 0, { nodes: b, closed: false });
          }
        } else if (op === 'close') {
          const which = picks.length ? new Set(picks.map((k) => k[0])) : null;
          o.paths.forEach((p, pi) => (!which || which.has(pi)) && p.nodes.length >= 3 && (p.closed = !p.closed));
        }
      });
      if (op === 'delete' || op === 'break') nodeSel = new Set();
      view.request();
    };

    // ----------------------------------------------------- point digitizing
    let pts: PNode[] = [];
    const constrain = (e: PE): Pt => {
      if (!e.ctrl || !pts.length) return e.p;
      const last = pts[pts.length - 1];
      const a = Math.round(Math.atan2(e.p.y - last.y, e.p.x - last.x) / (Math.PI / 12)) * (Math.PI / 12);
      const l = dist(e.p, last);
      return { x: last.x + Math.cos(a) * l, y: last.y + Math.sin(a) * l };
    };
    const drawPoints = (ctx: CanvasRenderingContext2D, v: View, closed: boolean, cursor: Pt | null) => {
      const z = v.zoom;
      const nodes = cursor ? [...pts, { x: cursor.x, y: cursor.y }] : pts;
      if (nodes.length >= 2) {
        ctx.beginPath();
        v.tracePath(ctx, { nodes, closed: closed && nodes.length > 2 });
        ctx.lineWidth = 1.4 / z;
        ctx.strokeStyle = '#ff3d8b';
        ctx.stroke();
      }
      const s = 3.5 / z;
      for (const n of pts) {
        ctx.fillStyle = n.c ? '#7dd3fc' : '#fde047';
        ctx.strokeStyle = '#1b1d22';
        ctx.lineWidth = 1 / z;
        ctx.beginPath();
        if (n.c) ctx.arc(n.x, n.y, s, 0, Math.PI * 2);
        else ctx.rect(n.x - s, n.y - s, s * 2, s * 2);
        ctx.fill();
        ctx.stroke();
      }
    };
    const pointTool = (id: string, closed: boolean, hint: string, finish: (nodes: PNode[]) => void, min: number) => {
      const done = () => {
        if (pts.length >= min) finish(pts);
        pts = [];
        view.request();
      };
      add({
        id,
        cursor: 'crosshair',
        hint,
        enter() {
          pts = [];
        },
        leave() {
          if (pts.length >= min) finish(pts);
          pts = [];
        },
        down(e) {
          const p = constrain(e);
          if (closed && pts.length >= 3 && dist(p, pts[0]) < px(8)) {
            done();
            return;
          }
          pts.push({ x: p.x, y: p.y, c: e.button === 2 ? true : undefined });
          view.request();
        },
        move() {
          view.request();
        },
        dbl() {
          // the double click already added two points on the same spot: drop one
          if (pts.length >= 2 && dist(pts[pts.length - 1], pts[pts.length - 2]) < px(3)) pts.pop();
          done();
        },
        key(ev) {
          if (ev.key === 'Enter') {
            done();
            return true;
          }
          if (ev.key === 'Backspace') {
            pts.pop();
            view.request();
            return true;
          }
          if (ev.key === 'Escape' && pts.length) {
            pts = [];
            view.request();
            return true;
          }
          return false;
        },
        draw: (ctx, v) => {
          if (id !== 'hole' && pts.length >= (closed ? 2 : 1)) drawPreview(ctx, v, [{ nodes: [...pts, { x: this.cursor.x, y: this.cursor.y }], closed }], closed);
          drawPoints(ctx, v, closed, pts.length ? this.cursor : null);
        },
      });
    };
    const HINT = 'Left click = corner point, right click = curve point, Enter or double-click to finish, Backspace removes the last point, Esc cancels, Ctrl constrains to 15°.';
    const addShape = (paths: Path[], closedShape: boolean, name?: string) => {
      app.edit((d) => {
        const o = newObject(d, paths, closedShape, name);
        d.objects.push(o);
        app.sel = new Set([o.id]);
      });
    };
    pointTool('open', false, 'Digitize open shape (outline). ' + HINT, (n) => addShape([{ nodes: n.slice(), closed: false }], false), 2);
    pointTool('closed', true, 'Digitize closed shape (fill or closed outline). ' + HINT, (n) => addShape([{ nodes: n.slice(), closed: true }], true), 3);
    pointTool(
      'hole',
      true,
      'Digitize a hole inside the selected fill object. ' + HINT,
      (n) => {
        const o = target();
        if (!o || o.kind !== 'shape' || !isFillType(o.sp.type)) {
          app.setStatus('Select a single fill object first, then digitize the hole.');
          return;
        }
        app.edit(() => o.paths.push({ nodes: n.slice(), closed: true }));
      },
      3,
    );

    // satin column: points are entered in pairs on alternate sides
    add({
      id: 'column',
      cursor: 'crosshair',
      hint: 'Digitize blocks (satin column): click pairs of points on alternate sides of the column. Left = corner, right = curve, Enter to finish.',
      enter() {
        pts = [];
      },
      leave() {
        pts = [];
      },
      down(e) {
        pts.push({ x: e.p.x, y: e.p.y, c: e.button === 2 ? true : undefined });
        view.request();
      },
      move() {
        view.request();
      },
      key(ev) {
        if (ev.key === 'Enter') {
          const n = pts.length - (pts.length % 2);
          if (n >= 4) {
            const a: PNode[] = [], b: PNode[] = [];
            for (let i = 0; i < n; i += 2) {
              a.push(pts[i]);
              b.push(pts[i + 1]);
            }
            app.edit((d) => {
              const o = makeObject(d, 'column', [{ nodes: a, closed: false }, { nodes: b, closed: false }], 'column', app.curColor);
              d.objects.push(o);
              app.sel = new Set([o.id]);
            });
          }
          pts = [];
          view.request();
          return true;
        }
        if (ev.key === 'Backspace') {
          pts.pop();
          view.request();
          return true;
        }
        if (ev.key === 'Escape' && pts.length) {
          pts = [];
          view.request();
          return true;
        }
        return false;
      },
      draw: (ctx, v) => {
        const z = v.zoom;
        const a: PNode[] = [], b: PNode[] = [];
        const all = [...pts, { x: this.cursor.x, y: this.cursor.y }];
        all.forEach((p, i) => (i % 2 ? b : a).push(p));
        ctx.lineWidth = 1.4 / z;
        ctx.strokeStyle = '#ff3d8b';
        for (const rail of [a, b]) {
          if (rail.length < 2) continue;
          ctx.beginPath();
          v.tracePath(ctx, { nodes: rail, closed: false });
          ctx.stroke();
        }
        ctx.strokeStyle = '#ff3d8b88';
        ctx.beginPath();
        for (let i = 0; i < Math.min(a.length, b.length); i++) {
          ctx.moveTo(a[i].x, a[i].y);
          ctx.lineTo(b[i].x, b[i].y);
        }
        ctx.stroke();
        const s = 3.5 / z;
        pts.forEach((n) => {
          ctx.fillStyle = n.c ? '#7dd3fc' : '#fde047';
          ctx.fillRect(n.x - s, n.y - s, s * 2, s * 2);
        });
      },
    });

    // -------------------------------------------------------------- freehand
    let stroke: Pt[] | null = null;
    const freehand = (id: string, closed: boolean) =>
      add({
        id,
        cursor: 'crosshair',
        hint: `Freehand ${closed ? 'closed' : 'open'} shape: press and drag to draw; the line is smoothed on release.`,
        down(e) {
          stroke = [e.p];
        },
        move(e) {
          if (stroke && dist(e.p, stroke[stroke.length - 1]) > px(2)) {
            stroke.push(e.p);
            view.request();
          }
        },
        up() {
          const s = stroke;
          stroke = null;
          if (!s || s.length < 4) return;
          const simp = simplify(s, Math.max(0.25, px(2.5)), false);
          if (simp.length < (closed ? 3 : 2)) return;
          const nodes: PNode[] = simp.map((p, i) => ({ x: p.x, y: p.y, c: closed || (i > 0 && i < simp.length - 1) ? true : undefined }));
          addShape([{ nodes, closed }], closed);
        },
        draw(ctx, v) {
          if (!stroke || stroke.length < 2) return;
          ctx.beginPath();
          ctx.moveTo(stroke[0].x, stroke[0].y);
          for (const p of stroke) ctx.lineTo(p.x, p.y);
          ctx.lineWidth = 1.4 / v.zoom;
          ctx.strokeStyle = '#ff3d8b';
          ctx.stroke();
        },
      });
    freehand('freehand-open', false);
    freehand('freehand-closed', true);

    // ------------------------------------------------------------ pen (Bézier)
    let pen: PNode[] = [];
    let penDrag = false;
    const penFinish = (closed: boolean) => {
      const n = pen;
      pen = [];
      penDrag = false;
      if (closed && n.length < 3) closed = false;
      if (n.length >= 2) addShape([{ nodes: n, closed }], closed, 'Path');
      view.request();
    };
    add({
      id: 'pen',
      cursor: 'crosshair',
      hint: 'Pen: click = corner node, click and drag = smooth Bézier node (hold Alt while dragging for a sharp handle). Click the first node to close, Enter or double-click to finish an open path, Backspace removes the last node, Esc cancels, Ctrl constrains to 15°.',
      enter() {
        pen = [];
      },
      leave() {
        if (pen.length >= 2) penFinish(false);
        pen = [];
      },
      down(e) {
        if (pen.length >= 2 && dist(e.p, pen[0]) < px(8)) {
          penFinish(true);
          return;
        }
        const last = pen[pen.length - 1];
        const p = e.ctrl && last ? snap15(last, e.p) : e.p;
        pen.push({ x: p.x, y: p.y });
        penDrag = true;
        view.request();
      },
      move(e) {
        if (penDrag && pen.length) {
          const n = pen[pen.length - 1];
          const dx = e.p.x - n.x, dy = e.p.y - n.y;
          if (Math.hypot(dx, dy) > px(4)) {
            n.c = true;
            n.ho = { x: dx, y: dy };
            if (!e.alt) n.hi = { x: -dx, y: -dy };
          }
        }
        view.request();
      },
      up() {
        penDrag = false;
      },
      dbl() {
        if (pen.length >= 2 && dist(pen[pen.length - 1], pen[pen.length - 2]) < px(3)) pen.pop();
        penFinish(false);
      },
      key(ev) {
        if (ev.key === 'Enter') return penFinish(false), true;
        if (ev.key === 'Backspace') {
          pen.pop();
          view.request();
          return true;
        }
        if (ev.key === 'Escape' && pen.length) {
          pen = [];
          view.request();
          return true;
        }
        return false;
      },
      draw: (ctx, v) => {
        if (!pen.length) return;
        const z = v.zoom;
        const closing = pen.length >= 3 && dist(this.cursor, pen[0]) < px(8);
        const nodes = penDrag || closing ? pen : [...pen, { x: this.cursor.x, y: this.cursor.y }];
        const path: Path = { nodes, closed: closing };
        if (nodes.length >= 2) {
          drawPreview(ctx, v, [path], closing);
          ctx.beginPath();
          v.tracePath(ctx, path);
          ctx.lineWidth = 1.4 / z;
          ctx.strokeStyle = '#ff3d8b';
          ctx.stroke();
        }
        pen.forEach((n, i) => {
          if (i >= pen.length - 2) drawHandles(ctx, z, n);
          drawNode(ctx, z, n, 3.5 / z, i === 0 && closing ? '#ff3d8b' : n.c ? '#7dd3fc' : '#fde047');
        });
      },
    });

    // ------------------------------------------------------------------ line
    let seg2: { a: Pt; b: Pt } | null = null;
    add({
      id: 'line',
      cursor: 'crosshair',
      hint: 'Line: drag to draw a straight line with the current stroke. Ctrl constrains to 15°.',
      down(e) {
        seg2 = { a: e.p, b: e.p };
      },
      move(e) {
        if (seg2) {
          seg2.b = e.ctrl ? snap15(seg2.a, e.p) : e.p;
          view.request();
        }
      },
      up() {
        const s = seg2;
        seg2 = null;
        if (!s || dist(s.a, s.b) < px(4)) return;
        addShape([{ nodes: [{ x: s.a.x, y: s.a.y }, { x: s.b.x, y: s.b.y }], closed: false }], false, 'Line');
      },
      draw(ctx, v) {
        if (!seg2) return;
        const path: Path = { nodes: [seg2.a, seg2.b], closed: false };
        if (dist(seg2.a, seg2.b) > px(4)) drawPreview(ctx, v, [path], false);
        ctx.beginPath();
        v.tracePath(ctx, path);
        ctx.lineWidth = 1.4 / v.zoom;
        ctx.strokeStyle = '#ff3d8b';
        ctx.stroke();
      },
    });

    // ---------------------------------------------------------- basic shapes
    let box: { a: Pt; b: Pt } | null = null;
    const shapeNodes = (kind: string, a: Pt, b: Pt, e?: PE): PNode[] => {
      let x0 = a.x, y0 = a.y, x1 = b.x, y1 = b.y;
      if (e?.ctrl) {
        const s = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0));
        x1 = x0 + Math.sign(x1 - x0 || 1) * s;
        y1 = y0 + Math.sign(y1 - y0 || 1) * s;
      }
      if (e?.shift) {
        x0 = a.x - (x1 - a.x);
        y0 = a.y - (y1 - a.y);
      }
      const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, rx = Math.abs(x1 - x0) / 2, ry = Math.abs(y1 - y0) / 2;
      if (kind === 'rect') return [{ x: cx - rx, y: cy - ry }, { x: cx + rx, y: cy - ry }, { x: cx + rx, y: cy + ry }, { x: cx - rx, y: cy + ry }];
      if (kind === 'ellipse') return Array.from({ length: 12 }, (_, i) => ({ x: cx + rx * Math.cos((i * Math.PI) / 6), y: cy + ry * Math.sin((i * Math.PI) / 6), c: true }));
      const n = Math.max(3, this.polySides);
      const out: PNode[] = [];
      if (kind === 'star') {
        for (let i = 0; i < n * 2; i++) {
          const r = i % 2 ? this.starRatio : 1;
          const t = -Math.PI / 2 + (i * Math.PI) / n;
          out.push({ x: cx + rx * r * Math.cos(t), y: cy + ry * r * Math.sin(t) });
        }
      } else if (kind === 'heart') {
        for (let i = 0; i < 24; i++) {
          const t = (i / 24) * Math.PI * 2;
          const hx = 16 * Math.sin(t) ** 3, hy = 13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t);
          out.push({ x: cx + (hx / 17) * rx, y: cy - ((hy + 2.5) / 15) * ry, c: i !== 0 && i !== 12 ? true : undefined });
        }
      } else {
        for (let i = 0; i < n; i++) {
          const t = -Math.PI / 2 + (i * 2 * Math.PI) / n;
          out.push({ x: cx + rx * Math.cos(t), y: cy + ry * Math.sin(t) });
        }
      }
      return out;
    };
    for (const kind of ['rect', 'ellipse', 'polygon', 'star', 'heart']) {
      let lastE: PE | undefined;
      add({
        id: kind,
        cursor: 'crosshair',
        hint: `${kind[0].toUpperCase() + kind.slice(1)}: drag to draw. Ctrl keeps proportions, Shift draws from the centre.`,
        down(e) {
          box = { a: e.p, b: e.p };
          lastE = e;
        },
        move(e) {
          if (box) {
            box.b = e.p;
            lastE = e;
            view.request();
          }
        },
        up(e) {
          const b = box;
          box = null;
          if (!b || dist(b.a, b.b) < px(4)) return;
          addShape([{ nodes: shapeNodes(kind, b.a, b.b, e), closed: true }], true, kind[0].toUpperCase() + kind.slice(1));
        },
        draw(ctx, v) {
          if (!box) return;
          if (dist(box.a, box.b) > px(4)) drawPreview(ctx, v, [{ nodes: shapeNodes(kind, box.a, box.b, lastE), closed: true }], true);
          ctx.beginPath();
          v.tracePath(ctx, { nodes: shapeNodes(kind, box.a, box.b, lastE), closed: true });
          ctx.lineWidth = 1.4 / v.zoom;
          ctx.strokeStyle = '#ff3d8b';
          ctx.stroke();
        },
      });
    }

    // ------------------------------------------------------------------ text
    add({
      id: 'text',
      cursor: 'text',
      hint: 'Lettering: click where the text should go, then edit it in the Properties panel.',
      down: (e) => {
        app.edit((d) => {
          const tp = defaultText();
          tp.m = matTranslate(e.p.x, e.p.y);
          const o = makeObject(d, 'text', textPaths(tp), 'satin', app.curColor, 'Lettering');
          o.text = tp;
          o.sp.angle = 60;
          o.sp.underlay = 'edge';
          d.objects.push(o);
          app.sel = new Set([o.id]);
        });
        app.setTool('select');
        this.onTextCreated?.();
      },
    });

    // ----------------------------------------------------------------- knife
    let cut: { a: Pt; b: Pt } | null = null;
    add({
      id: 'knife',
      cursor: 'crosshair',
      hint: 'Knife: drag a line across fill objects to cut them (selected objects only, or all objects when nothing is selected).',
      down(e) {
        cut = { a: e.p, b: e.p };
      },
      move(e) {
        if (cut) {
          cut.b = e.p;
          view.request();
        }
      },
      up() {
        const c = cut;
        cut = null;
        if (!c || dist(c.a, c.b) < px(4)) return;
        // extend slightly so the blade fully crosses the outline
        const l = dist(c.a, c.b), ux = (c.b.x - c.a.x) / l, uy = (c.b.y - c.a.y) / l;
        const line = [{ x: c.a.x - ux * 0.5, y: c.a.y - uy * 0.5 }, { x: c.b.x + ux * 0.5, y: c.b.y + uy * 0.5 }];
        app.edit((d) => {
          const objs = app.sel.size ? app.selected() : d.objects.filter((o) => o.visible && !o.locked);
          const parts = knifeObjects(d, objs, line);
          if (parts.length) app.sel = new Set(parts.map((o) => o.id));
          app.setStatus(parts.length ? `Cut into ${parts.length} objects.` : 'Nothing was cut: the line must cross a fill object completely.');
        });
        view.request();
      },
      draw(ctx, v) {
        if (!cut) return;
        ctx.beginPath();
        ctx.moveTo(cut.a.x, cut.a.y);
        ctx.lineTo(cut.b.x, cut.b.y);
        ctx.lineWidth = 1.5 / v.zoom;
        ctx.setLineDash([5 / v.zoom, 3 / v.zoom]);
        ctx.strokeStyle = '#e02424';
        ctx.stroke();
        ctx.setLineDash([]);
      },
    });

    // --------------------------------------------------------------- measure
    let ruler: { a: Pt; b: Pt } | null = null;
    add({
      id: 'measure',
      cursor: 'crosshair',
      hint: 'Measure: drag to measure a distance and angle.',
      down(e) {
        ruler = { a: e.p, b: e.p };
      },
      move(e) {
        if (ruler && (e as PE)) {
          ruler.b = e.p;
          const dx = ruler.b.x - ruler.a.x, dy = ruler.b.y - ruler.a.y;
          app.setStatus(`Length ${Math.hypot(dx, dy).toFixed(2)} mm   ΔX ${dx.toFixed(2)}  ΔY ${dy.toFixed(2)}   angle ${((Math.atan2(-dy, dx) * 180) / Math.PI).toFixed(1)}°`);
          view.request();
        }
      },
      up() {
        /* keep the ruler visible until the next drag */
      },
      leave() {
        ruler = null;
      },
      draw(ctx, v) {
        if (!ruler) return;
        ctx.beginPath();
        ctx.moveTo(ruler.a.x, ruler.a.y);
        ctx.lineTo(ruler.b.x, ruler.b.y);
        ctx.lineWidth = 1.5 / v.zoom;
        ctx.strokeStyle = '#2d7ff9';
        ctx.stroke();
        const l = dist(ruler.a, ruler.b);
        ctx.save();
        ctx.translate((ruler.a.x + ruler.b.x) / 2, (ruler.a.y + ruler.b.y) / 2);
        ctx.scale(1 / v.zoom, 1 / v.zoom);
        ctx.font = '12px system-ui, sans-serif';
        const label = `${l.toFixed(2)} mm`;
        const w = ctx.measureText(label).width + 10;
        ctx.fillStyle = '#2d7ff9';
        ctx.fillRect(6, -22, w, 18);
        ctx.fillStyle = '#fff';
        ctx.fillText(label, 11, -9);
        ctx.restore();
      },
    });

    // ------------------------------------------------------------ pan / zoom
    add({ id: 'pan', cursor: 'grab', hint: 'Pan: drag the view. (Middle mouse button or Space+drag works in every tool.)' });
    let zbox: { a: Pt; b: Pt } | null = null;
    add({
      id: 'zoom',
      cursor: 'zoom-in',
      hint: 'Zoom: click to zoom in, Alt+click to zoom out, drag a box to zoom to it.',
      down(e) {
        zbox = { a: e.p, b: e.p };
      },
      move(e) {
        if (zbox) {
          zbox.b = e.p;
          view.request();
        }
      },
      up(e) {
        const b = zbox;
        zbox = null;
        if (!b) return;
        if (dist(b.a, b.b) < px(5)) view.zoomAt(e.sx, e.sy, e.alt || e.button === 2 ? 0.5 : 2);
        else view.fitBox(Math.min(b.a.x, b.b.x), Math.min(b.a.y, b.b.y), Math.max(b.a.x, b.b.x), Math.max(b.a.y, b.b.y), 10);
      },
      draw(ctx, v) {
        if (!zbox) return;
        ctx.lineWidth = 1 / v.zoom;
        ctx.setLineDash([4 / v.zoom, 3 / v.zoom]);
        ctx.strokeStyle = '#2d7ff9';
        ctx.strokeRect(Math.min(zbox.a.x, zbox.b.x), Math.min(zbox.a.y, zbox.b.y), Math.abs(zbox.b.x - zbox.a.x), Math.abs(zbox.b.y - zbox.a.y));
        ctx.setLineDash([]);
      },
    });
    void matMul;
  }
}
