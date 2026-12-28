// Application state: the open design, selection, view options, undo history
// and the current stitch plan.

import { Design, EmbObject, StitchType, StrokeChoice, clone, newDesign, palette } from '../core/model';
import { Plan, StitchCache, buildPlan } from '../core/stitch/plan';
import { regenerateText } from '../core/ops';

export interface ShowFlags {
  stitches: boolean;
  realistic: boolean;
  shapes: boolean;
  needles: boolean;
  jumps: boolean;
  hoop: boolean;
  grid: boolean;
  bg: boolean;
  underlay: boolean;
  functions: boolean;
  density: boolean;
  unselectedDim: boolean;
}

export type Listener = (what: Set<string>) => void;

export const STORAGE_KEY = 'mbro.autosave.v1';

export class App {
  design: Design = newDesign();
  sel = new Set<number>();
  tool = 'select';
  plan: Plan;
  cache = new StitchCache();
  show: ShowFlags = { stitches: true, realistic: true, shapes: false, needles: false, jumps: true, hoop: true, grid: true, bg: true, underlay: true, functions: true, density: false, unselectedDim: false };
  /** Stitch type used by the digitizing tools. */
  curFill: StitchType = 'tatami';
  /** Stroke of new objects: `auto` = running stitch for hairlines, satin for wider strokes. */
  curStroke: StrokeChoice = 'auto';
  curStrokeWidth = 2.5;
  curStrokeColor = 4;
  /** Show the stitches of a shape while it is being drawn. */
  livePreview = true;
  curColor = 0;
  /** Stitch player state: `pos` is a record index into the plan (-1 = off). */
  sim = { on: false, pos: 0, playing: false, speed: 400 };
  /** True while a drag is in progress: stitches of the selection are not regenerated. */
  dragging = false;
  dirty = false;
  status = '';
  saveWarning = '';
  snap = false;

  private undoStack: Design[] = [];
  private redoStack: Design[] = [];
  private listeners: Listener[] = [];
  private pending = new Set<string>();
  private scheduled = false;
  private planDirty = false;

  constructor() {
    this.plan = buildPlan(this.design, this.cache);
  }

  on(l: Listener) {
    this.listeners.push(l);
  }

  /** Notifies listeners on the next animation frame. `what`: design, sel, view, tool, plan, sim. */
  emit(...what: string[]) {
    for (const w of what) this.pending.add(w);
    if (what.includes('design')) this.planDirty = true;
    if (this.scheduled) return;
    this.scheduled = true;
    requestAnimationFrame(() => {
      this.scheduled = false;
      if (this.planDirty && !this.dragging) this.replan();
      const p = this.pending;
      this.pending = new Set();
      for (const l of this.listeners) l(p);
    });
  }

  replan() {
    this.planDirty = false;
    const t0 = performance.now();
    this.plan = buildPlan(this.design, this.cache);
    this.pending.add('plan');
    const dt = performance.now() - t0;
    if (dt > 400) console.info(`Stitch plan rebuilt in ${dt.toFixed(0)} ms`);
    if (this.sim.pos > this.plan.x.length) this.sim.pos = this.plan.x.length;
    this.autosave();
  }

  /** Synchronous commands can run before the next animation frame. */
  currentPlan(): Plan {
    if (this.planDirty) this.replan();
    return this.plan;
  }

  private snapshot(): Design {
    const { bg, ...rest } = this.design;
    return { ...clone(rest), bg: bg && { ...bg } };
  }

  /** Runs an edit with an undo snapshot taken first. */
  edit(fn: (d: Design) => void) {
    const before = this.snapshot();
    const selection = new Set(this.sel);
    try {
      fn(this.design);
    } catch (error) {
      this.design = before;
      this.sel = selection;
      this.emit('design', 'sel');
      throw error;
    }
    this.pushUndo(before);
    this.afterEdit();
  }

  pushUndo(before = this.snapshot()) {
    this.undoStack.push(before);
    if (this.undoStack.length > 80) this.undoStack.shift();
    this.redoStack = [];
  }

  afterEdit() {
    this.dirty = true;
    const last = palette(this.design).length - 1;
    this.curColor = Math.min(this.curColor, last);
    this.curStrokeColor = Math.min(this.curStrokeColor, last);
    // drop selection entries that no longer exist
    const ids = new Set(this.design.objects.map((o) => o.id));
    for (const id of [...this.sel]) if (!ids.has(id)) this.sel.delete(id);
    this.emit('design', 'sel');
  }

  undo() {
    const s = this.undoStack.pop();
    if (!s) return;
    this.redoStack.push(this.snapshot());
    this.design = s;
    this.afterEdit();
  }

  redo() {
    const s = this.redoStack.pop();
    if (!s) return;
    this.undoStack.push(this.snapshot());
    this.design = s;
    this.afterEdit();
  }

  get canUndo() {
    return this.undoStack.length > 0;
  }
  get canRedo() {
    return this.redoStack.length > 0;
  }

  setDesign(d: Design) {
    for (const o of d.objects) if (o.kind === 'text' && o.paths.length === 0) regenerateText(o);
    this.design = d;
    this.undoStack = [];
    this.redoStack = [];
    this.sel.clear();
    this.cache.clear();
    this.dirty = false;
    this.status = '';
    this.saveWarning = '';
    this.sim.on = false;
    this.sim.playing = false;
    this.curColor = 0;
    this.curStrokeColor = Math.min(4, palette(d).length - 1);
    this.emit('design', 'sel', 'view', 'fit');
  }

  selected(): EmbObject[] {
    return this.design.objects.filter((o) => this.sel.has(o.id));
  }

  selectImported(objects: EmbObject[]) {
    this.setTool('select');
    this.select(objects.length ? [objects[0].id] : []);
    this.emit('layers');
    this.setStatus(`Imported ${objects.length} layers. Drag to reorder, or choose Edit to change stitches and geometry.`);
  }

  select(ids: number[], add = false) {
    if (!add) this.sel.clear();
    for (const id of ids) this.sel.add(id);
    this.emit('sel');
  }

  /** Expands a set of objects to whole groups. */
  withGroups(objs: EmbObject[]): EmbObject[] {
    const groups = new Set(objs.filter((o) => o.group).map((o) => o.group));
    if (!groups.size) return objs;
    return this.design.objects.filter((o) => objs.includes(o) || (o.group && groups.has(o.group)));
  }

  setTool(t: string) {
    this.tool = t;
    this.emit('tool');
  }

  setStatus(s: string) {
    this.status = s;
    this.emit('status');
  }

  private saveTimer = 0;
  private autosave() {
    clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => this.flushAutosave(), 800);
  }

  flushAutosave() {
    if (!this.saveTimer && !this.planDirty) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = 0;
    const save = (d: Design) => {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(d));
        return true;
      } catch {
        return false;
      }
    };
    let warning = '';
    if (!save(this.design)) {
      warning = this.design.bg && save({ ...this.design, bg: null })
        ? 'Backdrop omitted from autosave. Save the .mbro project to keep it.'
        : 'Autosave failed. Save the .mbro project to keep your changes.';
    }
    if (this.saveWarning !== warning) {
      this.saveWarning = warning;
      this.emit('status');
    }
  }
}
