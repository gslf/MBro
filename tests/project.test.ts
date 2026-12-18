import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readProject } from '../src/core/io/project';
import { makeObject, newDesign } from '../src/core/model';
import { App, STORAGE_KEY } from '../src/ui/app';

function project() {
  const d = newDesign();
  d.bg = { src: 'data:image/png;base64,abc', x: 0, y: 0, w: 12, h: 12, opacity: 0.5, visible: true, locked: true };
  d.objects.push(makeObject(d, 'shape', [{ closed: false, nodes: [{ x: 1, y: 2 }, { x: 3, y: 4 }] }], 'run', 1));
  return d;
}

describe('project files', () => {
  it('round-trips valid data and repairs stale ID counters', () => {
    const d = project();
    expect(readProject(JSON.stringify(d))).toEqual(d);
    d.nextId = 1;
    d.objects[0].group = 5;
    const loaded = readProject(JSON.stringify(d));
    expect(loaded.nextId).toBe(2);
    expect(loaded.nextGroup).toBe(6);
  });

  it('rejects unusable stitch settings, invalid palettes and damaged geometry', () => {
    const d = project();
    const read = () => readProject(JSON.stringify(d));
    d.settings.maxStitch = 0;
    expect(read).toThrow(/settings/);
    d.settings.maxStitch = 12;
    d.colorway = 4;
    expect(read).toThrow(/palette/);
    d.colorway = 0;
    d.objects[0].paths[0].nodes[0].x = NaN;
    expect(read).toThrow(/object/);
  });
});

describe('editing and recovery', () => {
  beforeEach(() => {
    vi.stubGlobal('requestAnimationFrame', vi.fn());
    vi.stubGlobal('window', { setTimeout: () => 1 });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('undoes and redoes changes to backdrop opacity independently', () => {
    const app = new App();
    app.setDesign(project());
    app.edit((d) => { d.bg!.opacity = 0.8; });
    app.undo();
    expect(app.design.bg!.opacity).toBe(0.5);
    app.redo();
    expect(app.design.bg!.opacity).toBe(0.8);
  });

  it('keeps the previous design, selection and redo history after a failed import', () => {
    const app = new App();
    app.setDesign(project());
    app.edit((d) => { d.name = 'Edited'; });
    app.undo();
    app.select([1]);
    expect(() => app.edit((d) => {
      d.objects = [];
      app.select([]);
      throw new Error('bad file');
    })).toThrow('bad file');
    expect(app.design).toEqual(project());
    expect(app.selected()).toHaveLength(1);
    expect(app.canUndo).toBe(false);
    app.redo();
    expect(app.design.name).toBe('Edited');
  });

  it('flushes pending edits, retries without the backdrop, and reports storage errors', () => {
    const app = new App();
    const fail = () => { throw new Error('Quota exceeded'); };
    const setItem = vi.fn().mockImplementationOnce(fail);
    vi.stubGlobal('localStorage', { setItem });
    app.setDesign(project());
    app.flushAutosave();
    expect(setItem).toHaveBeenLastCalledWith(STORAGE_KEY, JSON.stringify({ ...project(), bg: null }));
    expect(app.saveWarning).toMatch(/Backdrop omitted/);
    setItem.mockImplementation(fail);
    app.edit((d) => { d.name = 'Latest'; });
    app.flushAutosave();
    expect(app.saveWarning).toMatch(/failed/);
    expect(app.design.bg).toEqual(project().bg);
    setItem.mockReset();
    expect(app.currentPlan().stats.stitches).toBeGreaterThan(0);
    app.flushAutosave();
    expect(setItem).toHaveBeenCalledWith(STORAGE_KEY, JSON.stringify(app.design));
    expect(app.saveWarning).toBe('');
  });
});
