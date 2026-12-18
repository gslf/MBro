// Application state: the open design, selection, view options, undo history
// and the current stitch plan.

import { Design, EmbObject, StitchType, StrokeChoice, clone, newDesign } from '../core/model';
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

const STORAGE_KEY = 'mbro.autosave.v1';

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

  private snapshot(): Design {
    const bg = this.design.bg;
    this.design.bg = null;
    const c = clone(this.design);
    this.design.bg = bg;
    c.bg = bg; // background images are immutable and shared between snapshots
    return c;
  }

  /** Runs an edit with an undo snapshot taken first. */
  edit(fn: (d: Design) => void) {
    this.pushUndo();
    fn(this.design);
    this.afterEdit();
  }

  pushUndo() {
    this.undoStack.push(this.snapshot());
    if (this.undoStack.length > 80) this.undoStack.shift();
    this.redoStack = [];
  }

  afterEdit() {
    this.dirty = true;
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
    this.design = d;
    for (const o of d.objects) if (o.kind === 'text' && o.paths.length === 0) regenerateText(o);
    this.undoStack = [];
    this.redoStack = [];
    this.sel.clear();
    this.cache.clear();
    this.dirty = false;
    this.sim.on = false;
    this.curColor = 0;
    this.emit('design', 'sel', 'view', 'fit');
  }

  selected(): EmbObject[] {
    return this.design.objects.filter((o) => this.sel.has(o.id));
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
    this.saveTimer = window.setTimeout(() => {
      try {
        const bg = this.design.bg;
        // large reference images are not autosaved
        if (bg && bg.src.length > 1_500_000) this.design.bg = null;
        localStorage.setItem(STORAGE_KEY, JSON.stringify(this.design));
        this.design.bg = bg;
      } catch {
        /* storage full or unavailable */
      }
    }, 800);
  }

  restoreAutosave(): boolean {
    try {
      const s = localStorage.getItem(STORAGE_KEY);
      if (!s) return false;
      const d = JSON.parse(s) as Design;
      if (d.app !== 'mbro' || !Array.isArray(d.objects)) return false;
      this.setDesign(d);
      return d.objects.length > 0;
    } catch {
      return false;
    }
  }
}
