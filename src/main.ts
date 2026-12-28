// MBro – embroidery digitizing studio. Application shell: menus, tool rail,
// context bar, status bar, stitch player, keyboard shortcuts and file handling.

import './styles.css';
import { matAround, matRotate, matScale, bboxValid, reverseNodes } from './core/geom';
import { Design, EmbObject, FILL_TYPES, HOOPS, OUTLINE_TYPES, STITCH_LABELS, StitchType, StrokeChoice, clone, ensureColor, hoopSize, isFillType, isLine, isOutlineType, newDesign, palette, defaultParams } from './core/model';
import {
  alignObjects,
  breakApart,
  distributeObjects,
  duplicateObjects,
  importStitchFile,
  optimizeSequence,
  regenerateText,
  selectionBBox,
  sequenceByColor,
  shapeObjects,
  toManualStitches,
  transformObjects,
} from './core/ops';
import { STITCH_EXTENSIONS, readStitchFile } from './core/io/stitchfile';
import { COLOR, ST } from './core/stitch/plan';
import { FONTS, loadFont } from './core/text';
import { nearestThread } from './core/threads';
import { registerBuiltinFonts } from './fonts';
import { App, STORAGE_KEY } from './ui/app';
import { readProject } from './core/io/project';
import {
  arrayDialog,
  blendDialog,
  circleDialog,
  densityDialog,
  exportDialog,
  fillHolesDialog,
  helpDialog,
  message,
  mirrorCopyDialog,
  offsetDialog,
  overlapDialog,
  settingsDialog,
  teamNamesDialog,
  vectorizeDialog,
  worksheet,
} from './ui/dialogs';
import { clear, download, h, pickFile } from './ui/dom';
import { version } from '../package.json';
import { Panels } from './ui/panels';
import { exportSvg, importSvg } from './ui/svgio';
import { LOGO_SVG } from './ui/logo';
import { photoStitchDialog } from './ui/photostitch';
import { bastingDialog, checkDialog, knockdownDialog, multiHoopDialog } from './ui/production';
import { smartColorSort } from './core/extras';
import { Tools } from './ui/tools';
import { View } from './ui/view';

registerBuiltinFonts();

const app = new App();
const root = document.getElementById('app')!;

// ---------------------------------------------------------------------------
// Layout skeleton
// ---------------------------------------------------------------------------
const menubar = h('nav', { id: 'menubar' });
const context = h('div', { id: 'context' });
const rail = h('aside', { id: 'rail' });
const canvas = h('canvas', { id: 'canvas', tabIndex: 0 });
const player = h('div', { id: 'player', class: 'hidden' });
const stage = h('div', { id: 'stage' }, canvas, player);
const dock = h('aside', { id: 'dock' });
const statusbar = h('footer', { id: 'statusbar' });
root.append(h('header', { id: 'top' }, h('div', { class: 'brand' }, h('span', { class: 'logo', innerHTML: LOGO_SVG }), h('b', null, 'MBro'), h('span', null, 'embroidery studio')), menubar), context, h('main', null, rail, stage, dock), statusbar);

const view = new View(app, canvas);
const tools = new Tools(app, view);
const panels = new Panels(app, dock);
tools.onTextCreated = () => {
  panels.focusText = true;
  panels.show('props');
};

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------
let clipboard: EmbObject[] = [];
let clipboardColors: string[] = [];
const sel = () => app.selected();
const needSel = (n = 1) => {
  if (app.sel.size >= n) return true;
  app.setStatus(n > 1 ? `Select at least ${n} objects first.` : 'Select an object first.');
  return false;
};

function readFileAs(file: File, how: 'text' | 'buffer' | 'dataurl'): Promise<any> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    if (how === 'text') r.readAsText(file);
    else if (how === 'buffer') r.readAsArrayBuffer(file);
    else r.readAsDataURL(file);
  });
}

async function ensureFonts(d: Design) {
  const ids = new Set(d.objects.filter((o) => o.text).map((o) => o.text!.font));
  for (const id of ids) {
    if (FONTS.some((f) => f.id === id)) await loadFont(id);
    else for (const o of d.objects) if (o.text && o.text.font === id) o.text.font = FONTS[0].id; // user font not available any more
  }
  await loadFont(FONTS[0].id);
}

function loadImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not decode the image'));
    img.src = dataUrl;
  });
}

async function openFiles(files: File[], imageMode: 'ask' | 'trace' | 'backdrop' | 'photo' = 'ask') {
  for (const file of files) {
    const ext = file.name.toLowerCase().split('.').pop() ?? '';
    const base = file.name.replace(/\.[^.]+$/, '');
    try {
      if (ext === 'mbro' || ext === 'json') {
        const d = readProject(await readFileAs(file, 'text'));
        await ensureFonts(d);
        for (const o of d.objects) if (o.kind === 'text') regenerateText(o);
        if (app.dirty && !confirm('Discard unsaved changes and open this project?')) return;
        app.setDesign(d);
      } else if (STITCH_EXTENSIONS.includes(ext)) {
        const f = readStitchFile(file.name, new Uint8Array(await readFileAs(file, 'buffer')));
        if (!f.c.includes(ST)) throw new Error('No stitches found in this file.');
        app.edit((d) => {
          const objs = importStitchFile(d, f, base);
          app.sel = new Set(objs.map((o) => o.id));
          if (d.objects.length === objs.length) d.name = base;
        });
        view.fitDesign();
        app.setStatus(`Imported ${file.name} as manual stitch objects (one per colour block).`);
      } else if (ext === 'svg') {
        const text = await readFileAs(file, 'text');
        app.edit((d) => {
          const objs = importSvg(d, text, false);
          if (!objs.length) throw new Error('No visible SVG shapes with a supported fill or stroke.');
          app.selectImported(objs);
        });
        view.fitDesign();
      } else if (['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp'].includes(ext) || file.type.startsWith('image/')) {
        const url: string = await readFileAs(file, 'dataurl');
        const img = await loadImage(url);
        if (imageMode === 'backdrop') placeBackdrop(img, url);
        else if (imageMode === 'photo') photoStitchDialog(app, view, img, base);
        else vectorizeDialog(app, view, img, url);
      } else {
        message('Unsupported file', `"${file.name}" is not a supported file type. MBro opens .mbro projects, .jef/.dst/.exp/.pes/.pec/.sew/.jpx/.xxx stitch files, .svg vectors and bitmap images.`);
      }
    } catch (err) {
      console.error(err);
      message('Could not open file', `${file.name}: ${(err as Error).message}`);
    }
  }
}

function placeBackdrop(img: HTMLImageElement, url: string) {
  const hoop = hoopSize(app.design);
  const k = Math.min((hoop.w * 0.9) / img.naturalWidth, (hoop.h * 0.9) / img.naturalHeight);
  const w = img.naturalWidth * k, hh = img.naturalHeight * k;
  app.edit((d) => (d.bg = { src: url, x: -w / 2, y: -hh / 2, w, h: hh, opacity: 0.6, visible: true, locked: true }));
  app.setStatus('Backdrop inserted. Trace over it with the digitizing tools; adjust it from View ▸ Backdrop.');
}

const cmd = {
  newDesign() {
    if (app.dirty && !confirm('Discard the current design and start a new one?')) return;
    app.setDesign(newDesign());
  },
  async open() {
    openFiles(await pickFile('.mbro,.json,.jef,.dst,.exp,.pes,.pec,.sew,.jpx,.xxx,.svg,image/*', true));
  },
  async save() {
    const snapshot = JSON.stringify(app.design);
    if (!await download(`${app.design.name || 'design'}.mbro`, snapshot, 'application/json')) return;
    if (JSON.stringify(app.design) !== snapshot) return;
    app.dirty = false;
    app.emit('status');
  },
  async traceImage() {
    openFiles(await pickFile('image/*'), 'trace');
  },
  async photoStitch() {
    openFiles(await pickFile('image/*'), 'photo');
  },
  async backdrop() {
    openFiles(await pickFile('image/*'), 'backdrop');
  },
  exportMachine: (fmt: 'jef' | 'dst' | 'exp' = 'jef') => exportDialog(app, view, fmt),
  exportSvg: () => download(`${app.design.name || 'design'}.svg`, exportSvg(app.design, app.currentPlan(), true), 'image/svg+xml'),
  exportPng() {
    view.renderImage(12).toBlob((b) => b && download(`${app.design.name || 'design'}.png`, b, 'image/png'));
  },
  del() {
    if (app.sel.size) app.edit((d) => (d.objects = d.objects.filter((o) => !app.sel.has(o.id))));
  },
  copy() {
    clipboard = clone(sel());
    clipboardColors = palette(app.design).slice();
  },
  cut() {
    cmd.copy();
    cmd.del();
  },
  paste() {
    if (!clipboard.length) return;
    app.edit((d) => {
      const groups = new Map<number, number>();
      const pasteColor = (index: number) => {
        const hex = clipboardColors[index] ?? '#000000';
        return palette(d)[index] === hex ? index : ensureColor(d, hex);
      };
      const copies = clone(clipboard).map((o) => {
        o.id = d.nextId++;
        if (o.group) {
          if (!groups.has(o.group)) groups.set(o.group, d.nextGroup++);
          o.group = groups.get(o.group)!;
        }
        o.ci = pasteColor(o.ci);
        if (o.stroke) o.stroke.ci = pasteColor(o.stroke.ci);
        return o;
      });
      transformObjects(copies, [1, 0, 0, 1, 4, 4]);
      d.objects.push(...copies);
      app.sel = new Set(copies.map((o) => o.id));
    });
  },
  duplicate() {
    if (!needSel()) return;
    app.edit((d) => {
      const c = duplicateObjects(d, sel(), 5, 5);
      app.sel = new Set(c.map((o) => o.id));
    });
  },
  selectAll: () => app.select(app.design.objects.filter((o) => o.visible && !o.locked).map((o) => o.id)),
  group() {
    if (!needSel(2)) return;
    app.edit((d) => {
      const g = d.nextGroup++;
      sel().forEach((o) => (o.group = g));
    });
  },
  ungroup: () => needSel() && app.edit(() => sel().forEach((o) => (o.group = 0))),
  lock: () => needSel() && app.edit(() => { sel().forEach((o) => (o.locked = true)); app.sel.clear(); }),
  unlockAll: () => app.edit((d) => d.objects.forEach((o) => (o.locked = false))),
  showAll: () => app.edit((d) => d.objects.forEach((o) => (o.visible = true))),
  mirror(axis: 'h' | 'v') {
    if (!needSel()) return;
    const b = selectionBBox(sel());
    app.edit(() => transformObjects(sel(), matAround(axis === 'h' ? matScale(-1, 1) : matScale(1, -1), (b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2)));
  },
  rotate(deg: number) {
    if (!needSel()) return;
    const b = selectionBBox(sel());
    app.edit(() => transformObjects(sel(), matAround(matRotate((deg * Math.PI) / 180), (b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2)));
  },
  align: (m: Parameters<typeof alignObjects>[1]) => needSel() && app.edit(() => alignObjects(sel(), m)),
  distribute: (a: 'h' | 'v') => needSel(3) && app.edit(() => distributeObjects(sel(), a)),
  shape(op: Parameters<typeof shapeObjects>[2]) {
    if (!needSel(2)) return;
    app.edit((d) => {
      const r = shapeObjects(d, sel(), op);
      app.sel = new Set(r.map((o) => o.id));
    });
  },
  breakApart() {
    if (!needSel()) return;
    app.edit((d) => {
      const r = breakApart(d, sel());
      if (r.length) app.sel = new Set(r.map((o) => o.id));
    });
  },
  toManual() {
    if (!needSel()) return;
    const plan = app.currentPlan();
    app.edit((d) => {
      const r = toManualStitches(d, sel(), plan);
      app.sel = new Set(r.map((o) => o.id));
    });
    app.setStatus('Converted to manual stitches: edit individual needle points with the Reshape tool.');
  },
  convert(type: StitchType) {
    if (!needSel()) return;
    app.edit(() =>
      sel().forEach((o) => {
        if (o.kind === 'manual' || o.kind === 'column') return;
        if (isFillType(type) && !o.paths.some((p) => p.closed)) o.paths.forEach((p) => (p.closed = true));
        const a = o.sp.angle;
        if (o.kind === 'shape') {
          if (isFillType(type) && isOutlineType(o.sp.type)) o.stroke = { sp: o.sp, ci: o.ci };
          o.line = type === 'none' ? isLine(o) : isOutlineType(type);
          if (o.line && o.stroke) o.ci = o.stroke.ci;
          if (!isFillType(type)) delete o.stroke;
        }
        o.sp = defaultParams(type);
        o.sp.angle = a;
      }),
    );
  },
  closeShape: () => needSel() && app.edit(() => sel().forEach((o) => {
    if (o.kind !== 'shape' || o.paths.some((p) => p.nodes.length < 3)) return;
    o.paths.forEach((p) => (p.closed = true));
    if (isOutlineType(o.sp.type)) {
      o.stroke = { sp: o.sp, ci: o.ci };
      o.sp = defaultParams('none');
    }
    delete o.line;
  })),
  reverse: () => needSel() && app.edit(() => sel().forEach((o) => o.kind !== 'text' && o.paths.forEach((p) => reverseNodes(p.nodes)))),
  togglePlayer() {
    app.sim.on = !app.sim.on;
    app.sim.playing = false;
    if (app.sim.on) app.sim.pos = 0;
    app.emit('sim');
  },
  toggle(flag: keyof typeof app.show) {
    app.show[flag] = !app.show[flag];
    app.emit('view', 'flags');
  },
};

// ---------------------------------------------------------------------------
// Menus
// ---------------------------------------------------------------------------
type Item = { label: string; key?: string; run: () => void; checked?: () => boolean } | null;
const menus: [string, Item[]][] = [
  ['File', [
    { label: 'New design', run: cmd.newDesign },
    { label: 'Open / import…', key: 'Ctrl+O', run: cmd.open },
    { label: 'Save project (.mbro)', key: 'Ctrl+S', run: cmd.save },
    null,
    { label: 'Auto-digitize image…', key: 'Ctrl+I', run: cmd.traceImage },
    { label: 'Photo stitch…', key: 'Ctrl+Shift+I', run: cmd.photoStitch },
    { label: 'Insert image as backdrop…', run: cmd.backdrop },
    null,
    { label: 'Export JEF (Janome / Elna)…', key: 'Ctrl+E', run: () => cmd.exportMachine('jef') },
    { label: 'Export DST…', run: () => cmd.exportMachine('dst') },
    { label: 'Export EXP…', run: () => cmd.exportMachine('exp') },
    { label: 'Export SVG (shapes + stitches)', run: cmd.exportSvg },
    { label: 'Export PNG preview', run: cmd.exportPng },
    null,
    { label: 'Production worksheet (print)…', key: 'Ctrl+P', run: () => worksheet(app, view) },
    { label: 'Design settings (hoop, fabric)…', run: () => settingsDialog(app, view) },
  ]],
  ['Edit', [
    { label: 'Undo', key: 'Ctrl+Z', run: () => app.undo() },
    { label: 'Redo', key: 'Ctrl+Y', run: () => app.redo() },
    null,
    { label: 'Cut', key: 'Ctrl+X', run: cmd.cut },
    { label: 'Copy', key: 'Ctrl+C', run: cmd.copy },
    { label: 'Paste', key: 'Ctrl+V', run: cmd.paste },
    { label: 'Duplicate', key: 'Ctrl+D', run: cmd.duplicate },
    { label: 'Delete', key: 'Del', run: cmd.del },
    null,
    { label: 'Select all', key: 'Ctrl+A', run: cmd.selectAll },
    { label: 'Deselect', key: 'Esc', run: () => app.select([]) },
  ]],
  ['View', [
    { label: 'Realistic stitches', key: 'T', run: () => cmd.toggle('realistic'), checked: () => app.show.realistic },
    { label: 'Stitches', key: 'S', run: () => cmd.toggle('stitches'), checked: () => app.show.stitches },
    { label: 'Object shapes', key: 'L', run: () => cmd.toggle('shapes'), checked: () => app.show.shapes },
    { label: 'Needle points', key: '.', run: () => cmd.toggle('needles'), checked: () => app.show.needles },
    { label: 'Connectors (jumps)', key: 'J', run: () => cmd.toggle('jumps'), checked: () => app.show.jumps },
    { label: 'Function symbols (trim / stop / colour)', run: () => cmd.toggle('functions'), checked: () => app.show.functions },
    { label: 'Underlay', key: 'U', run: () => cmd.toggle('underlay'), checked: () => app.show.underlay },
    { label: 'Dim unselected objects', run: () => cmd.toggle('unselectedDim'), checked: () => app.show.unselectedDim },
    { label: 'Density map', run: () => cmd.toggle('density'), checked: () => app.show.density },
    null,
    { label: 'Hoop', key: 'Shift+H', run: () => cmd.toggle('hoop'), checked: () => app.show.hoop },
    { label: 'Grid', key: 'G', run: () => cmd.toggle('grid'), checked: () => app.show.grid },
    { label: 'Snap to grid (1 mm)', run: () => { app.snap = !app.snap; app.emit('flags'); }, checked: () => app.snap },
    { label: 'Backdrop image', key: 'D', run: () => cmd.toggle('bg'), checked: () => app.show.bg },
    { label: 'Backdrop: lighter / darker', run: () => app.design.bg && app.edit((d) => (d.bg!.opacity = d.bg!.opacity > 0.7 ? 0.2 : d.bg!.opacity + 0.2)) },
    { label: 'Backdrop: remove', run: () => app.design.bg && app.edit((d) => (d.bg = null)) },
    null,
    { label: 'Zoom to fit design', key: '0', run: () => view.fitDesign() },
    { label: 'Zoom to hoop', key: '/', run: () => view.fitHoop() },
    { label: 'Zoom to selection', key: 'Shift+0', run: () => view.fitSelection() },
    { label: 'Actual size (1:1)', key: '1', run: () => { const c = view.toWorld(view.width / 2, view.height / 2); view.zoom = 96 / 25.4; view.ox = view.width / 2 - c.x * view.zoom; view.oy = view.height / 2 - c.y * view.zoom; app.emit('view'); } },
    null,
    { label: 'Stitch player', key: 'Shift+R', run: cmd.togglePlayer, checked: () => app.sim.on },
  ]],
  ['Arrange', [
    { label: 'Group', key: 'Ctrl+G', run: cmd.group },
    { label: 'Ungroup', key: 'Ctrl+U', run: cmd.ungroup },
    { label: 'Lock', run: cmd.lock },
    { label: 'Unlock all', run: cmd.unlockAll },
    { label: 'Show all', run: cmd.showAll },
    null,
    { label: 'Align left', run: () => cmd.align('left') },
    { label: 'Align right', run: () => cmd.align('right') },
    { label: 'Align top', run: () => cmd.align('top') },
    { label: 'Align bottom', run: () => cmd.align('bottom') },
    { label: 'Centre horizontally', run: () => cmd.align('hcenter') },
    { label: 'Centre vertically', run: () => cmd.align('vcenter') },
    { label: 'Centre in hoop', run: () => cmd.align('center-hoop') },
    { label: 'Distribute horizontally', run: () => cmd.distribute('h') },
    { label: 'Distribute vertically', run: () => cmd.distribute('v') },
    null,
    { label: 'Mirror horizontally', key: 'Ctrl+1', run: () => cmd.mirror('h') },
    { label: 'Mirror vertically', key: 'Alt+1', run: () => cmd.mirror('v') },
    { label: 'Rotate 90° right', run: () => cmd.rotate(90) },
    { label: 'Rotate 90° left', run: () => cmd.rotate(-90) },
  ]],
  ['Object', [
    { label: 'Convert to tatami fill', key: 'Shift+M', run: () => cmd.convert('tatami') },
    { label: 'Convert to satin fill', key: 'Shift+I', run: () => cmd.convert('satin') },
    { label: 'Convert to run outline', run: () => cmd.convert('run') },
    { label: 'Convert to satin line', run: () => cmd.convert('satinline') },
    { label: 'Convert to appliqué', run: () => cmd.convert('applique') },
    { label: 'Convert to artwork (no stitches)', run: () => cmd.convert('none') },
    null,
    { label: 'Close shape', run: cmd.closeShape },
    { label: 'Reverse stitch direction', run: cmd.reverse },
    { label: 'Break apart', key: 'Ctrl+K', run: cmd.breakApart },
    { label: 'Convert to manual stitches (stitch edit)', run: cmd.toManual },
    null,
    { label: 'Weld', run: () => cmd.shape('weld') },
    { label: 'Intersect', run: () => cmd.shape('intersect') },
    { label: 'Exclude (XOR)', run: () => cmd.shape('exclude') },
    { label: 'Trim front object', run: () => cmd.shape('trim-front') },
    { label: 'Trim back objects', run: () => cmd.shape('trim-back') },
    { label: 'Divide', run: () => cmd.shape('divide') },
    { label: 'Remove overlaps…', key: 'Ctrl+Shift+E', run: () => overlapDialog(app) },
    { label: 'Fill holes…', run: () => fillHolesDialog(app) },
    { label: 'Outlines and offsets…', key: 'Ctrl+Shift+O', run: () => offsetDialog(app) },
    { label: 'Colour blending…', run: () => blendDialog(app) },
  ]],
  ['Layout', [
    { label: 'Mirror-copy…', run: () => mirrorCopyDialog(app) },
    { label: 'Copy array…', run: () => arrayDialog(app) },
    { label: 'Circle layout / wreath…', run: () => circleDialog(app) },
    { label: 'Team names…', run: () => teamNamesDialog(app) },
    null,
    { label: 'Sequence by colour', run: () => app.edit((d) => sequenceByColor(d)) },
    { label: 'Optimise sequence (branching)', key: 'I', run: () => app.edit((d) => optimizeSequence(d, sel())) },
    { label: 'Process stitches (density)…', run: () => densityDialog(app) },
  ]],
  ['Production', [
    { label: 'Check design…', key: 'F7', run: () => checkDialog(app, view) },
    null,
    { label: 'Smart colour sort (keeps overlaps)', run: () => app.edit((d) => { const b = app.plan.colors.length; const r = smartColorSort(d); app.setStatus(`Colour blocks: ${b} → ${r.blocks}.`); }) },
    { label: 'Basting box…', run: () => bastingDialog(app) },
    { label: 'Knockdown stitch (towels, fleece)…', run: () => knockdownDialog(app) },
    null,
    { label: 'Multi-hooping (split large designs)…', run: () => multiHoopDialog(app, view) },
  ]],
  ['Help', [
    { label: 'Keyboard shortcuts', key: 'F1', run: helpDialog },
    ...(window.mbroDesktop ? [{ label: 'Check for updates…', run: () => window.mbroDesktop!.checkUpdates() }] : []),
    { label: 'About MBro', run: () => message(`About MBro ${version}`, 'MBro is an independent embroidery digitizing studio. It creates Janome / Elna JEF files (plus DST and EXP) from shapes you digitize by hand, lettering, SVG artwork or auto-digitized bitmap images. Everything runs locally on your computer.') },
  ]],
];

let openMenu: HTMLElement | null = null;
const closeMenu = () => {
  openMenu?.remove();
  openMenu = null;
  menubar.querySelectorAll('.open').forEach((e) => e.classList.remove('open'));
};
document.addEventListener('mousedown', (e) => {
  if (openMenu && !openMenu.contains(e.target as Node) && !(e.target as HTMLElement).closest('#menubar')) closeMenu();
});
for (const [title, items] of menus) {
  const btn = h('button', { class: 'menu-btn' }, title);
  const show = () => {
    closeMenu();
    const r = btn.getBoundingClientRect();
    openMenu = h(
      'div',
      { class: 'menu', style: { left: r.left + 'px', top: r.bottom + 'px' } },
      items.map((it) =>
        it === null
          ? h('hr')
          : h('button', { onclick: () => { closeMenu(); it.run(); } }, h('span', { class: 'check' }, it.checked?.() ? '✓' : ''), h('span', { class: 'lbl' }, it.label), h('kbd', null, it.key ?? '')),
      ),
    );
    document.body.appendChild(openMenu);
    btn.classList.add('open');
  };
  btn.addEventListener('click', () => (btn.classList.contains('open') ? closeMenu() : show()));
  btn.addEventListener('mouseenter', () => openMenu && show());
  menubar.appendChild(btn);
}

// ---------------------------------------------------------------------------
// Tool rail
// ---------------------------------------------------------------------------
const ICON: Record<string, string> = {
  select: '<path d="M5 3l12 9-5 1 3 6-2 1-3-6-4 4z"/>',
  reshape: '<path d="M4 18C6 8 14 6 20 6" fill="none"/><rect x="2" y="16" width="4" height="4"/><circle cx="12" cy="8.5" r="2.2"/><rect x="18" y="4" width="4" height="4"/>',
  open: '<path d="M3 18l5-9 5 6 6-10" fill="none"/><circle cx="3" cy="18" r="1.6"/><circle cx="19" cy="5" r="1.6"/>',
  closed: '<path d="M4 17l2-10 9-3 5 8-6 7z" fill-opacity=".35"/>',
  column: '<path d="M3 8c6-4 12-4 18 0M3 16c6-4 12-4 18 0" fill="none"/><path d="M5 7v8M9 5.6v8M13 5.3v8M17 5.9v8M20 7.3v8" stroke-width="1"/>',
  'freehand-open': '<path d="M3 15c3-8 5 4 8-3s5-6 10-4" fill="none"/>',
  'freehand-closed': '<path d="M6 8c5-6 14-2 12 5s-12 8-14 3 0-6 2-8z" fill-opacity=".35"/>',
  rect: '<rect x="4" y="6" width="16" height="12" fill-opacity=".35"/>',
  ellipse: '<ellipse cx="12" cy="12" rx="8" ry="6" fill-opacity=".35"/>',
  polygon: '<path d="M12 3l8 6-3 10H7L4 9z" fill-opacity=".35"/>',
  star: '<path d="M12 3l2.6 5.8 6.4.6-4.8 4.2 1.4 6.2L12 16.6 6.4 19.8l1.4-6.2L3 9.4l6.4-.6z" fill-opacity=".35"/>',
  heart: '<path d="M12 20S3 14 3 8.5A4.5 4.5 0 0112 6a4.5 4.5 0 019 2.5C21 14 12 20 12 20z" fill-opacity=".35"/>',
  hole: '<path d="M4 4h16v16H4z M9 9v6h6V9z" fill-rule="evenodd" fill-opacity=".35"/>',
  text: '<path d="M5 6V4h14v2M12 4v16M9 20h6" fill="none"/>',
  pen: '<path d="M4 20c2-9 6-13 14-15" fill="none"/><circle cx="4" cy="20" r="1.8"/><circle cx="18" cy="5" r="1.8"/><path d="M4 20l6-1M18 5l-5 3" fill="none" stroke-width="1"/>',
  line: '<path d="M4 19L20 5" fill="none"/><circle cx="4" cy="19" r="1.8"/><circle cx="20" cy="5" r="1.8"/>',
  knife: '<path d="M4 20L18 4l2 2-9 11z" fill-opacity=".35"/><path d="M4 20l5-1" fill="none"/>',
  measure: '<path d="M3 17L17 3l4 4L7 21z" fill-opacity=".2"/><path d="M7 13l2 2M10 10l2 2M13 7l2 2" fill="none"/>',
  pan: '<path d="M12 3v18M3 12h18M12 3l-3 3M12 3l3 3M12 21l-3-3M12 21l3-3M3 12l3-3M3 12l3 3M21 12l-3-3M21 12l-3 3" fill="none"/>',
  zoom: '<circle cx="10" cy="10" r="6" fill="none"/><path d="M15 15l6 6M7 10h6M10 7v6" fill="none"/>',
  image: '<rect x="3" y="5" width="18" height="14" fill="none"/><path d="M3 16l5-5 4 4 3-3 6 6" fill="none"/><circle cx="16" cy="9" r="1.6"/>',
};
const RAIL: ([string, string, string] | null)[] = [
  ['select', 'Select (V)', 'Select'],
  ['reshape', 'Reshape nodes & stitch angle (H)', 'Reshape'],
  null,
  ['pen', 'Pen – Bézier curves (W)', 'Pen'],
  ['line', 'Straight line (\\)', 'Line'],
  ['closed', 'Digitize closed shape (F)', 'Closed'],
  ['open', 'Digitize open shape (N)', 'Open'],
  ['column', 'Digitize blocks – satin column (B)', 'Blocks'],
  ['freehand-closed', 'Freehand closed shape', 'Free fill'],
  ['freehand-open', 'Freehand open shape', 'Free line'],
  ['rect', 'Rectangle (R)', 'Rect'],
  ['ellipse', 'Ellipse / circle (E)', 'Ellipse'],
  ['polygon', 'Polygon', 'Polygon'],
  ['star', 'Star', 'Star'],
  ['heart', 'Heart', 'Heart'],
  ['hole', 'Digitize hole in the selected fill', 'Hole'],
  null,
  ['text', 'Lettering (A)', 'Text'],
  ['image', 'Auto-digitize image…', 'Image'],
  null,
  ['knife', 'Knife (K)', 'Knife'],
  ['measure', 'Measure (M)', 'Measure'],
  ['pan', 'Pan (P)', 'Pan'],
  ['zoom', 'Zoom (Z)', 'Zoom'],
];
const railButtons = new Map<string, HTMLElement>();
for (const r of RAIL) {
  if (!r) {
    rail.appendChild(h('hr'));
    continue;
  }
  const [id, title, label] = r;
  const b = h('button', { class: id === app.tool ? 'tool active' : 'tool', title, onclick: () => (id === 'image' ? cmd.traceImage() : app.setTool(id)) });
  b.innerHTML = `<svg viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round">${ICON[id]}</svg><span>${label}</span>`;
  rail.appendChild(b);
  railButtons.set(id, b);
}

// ---------------------------------------------------------------------------
// Context bar
// ---------------------------------------------------------------------------
function renderContext() {
  clear(context);
  const d = app.design;
  const tgl = (label: string, on: boolean, run: () => void, title: string) => h('button', { class: 'tgl' + (on ? ' on' : ''), onclick: run, title }, label);
  const fillSel = h('select', { title: 'Fill of new closed shapes', onchange: (e: Event) => { app.curFill = (e.target as HTMLSelectElement).value as StitchType; app.emit('panel'); view.request(); } }, (['none', ...FILL_TYPES] as StitchType[]).map((t) => h('option', { value: t, selected: t === app.curFill }, t === 'none' ? 'No fill' : STITCH_LABELS[t])));
  const strokeSel = h('select', { title: 'Stroke of new shapes and lines. Auto = satin for strokes of 1 mm or wider, running stitch below.', onchange: (e: Event) => { app.curStroke = (e.target as HTMLSelectElement).value as StrokeChoice; app.emit('panel'); view.request(); } }, (['none', 'auto', ...OUTLINE_TYPES] as StrokeChoice[]).map((t) => h('option', { value: t, selected: t === app.curStroke }, t === 'none' ? 'No stroke' : t === 'auto' ? 'Auto (satin by width)' : STITCH_LABELS[t as StitchType])));
  const widthIn = h('input', { type: 'number', min: 0.2, max: 12, step: 0.1, value: app.curStrokeWidth, class: 'mini', title: 'Stroke width (mm)', onchange: (e: Event) => { app.curStrokeWidth = Math.max(0.2, Math.min(12, +(e.target as HTMLInputElement).value || 2.5)); renderContext(); view.request(); } });
  widthIn.addEventListener('keydown', (e) => e.stopPropagation());
  const colorChip = (ci: number, title: string, pick: (i: number) => void) => {
    const btn = h('button', { class: 'chip', style: { background: palette(d)[ci] ?? '#000000' }, title });
    btn.onclick = (ev: MouseEvent) => {
      ev.stopPropagation();
      document.querySelector('.color-pop')?.remove();
      const pop = h('div', { class: 'color-pop' }, palette(d).map((c, i) => h('button', { class: 'chip' + (i === ci ? ' active' : ''), style: { background: c }, title: nearestThread(c).name, onclick: () => { pop.remove(); pick(i); app.emit('panel'); view.request(); } })));
      const r = btn.getBoundingClientRect();
      pop.style.left = r.left + 'px';
      pop.style.top = r.bottom + 6 + 'px';
      document.body.appendChild(pop);
      setTimeout(() => window.addEventListener('pointerdown', (e2) => { if (!pop.contains(e2.target as Node)) pop.remove(); }, { once: true, capture: true }));
    };
    return btn;
  };
  const nodeBtn = (label: string, op: string, title: string) => h('button', { class: 'btn sm', title, onclick: () => tools.nodeOp(op) }, label);
  const hoopSel = h('select', { title: 'Hoop', onchange: (e: Event) => { const v = (e.target as HTMLSelectElement).value; if (v === 'custom') settingsDialog(app, view); else { app.edit((dd) => (dd.hoop = { ...HOOPS.find((x) => x.id === v)! })); view.fitHoop(); } } }, HOOPS.map((x) => h('option', { value: x.id, selected: x.id === d.hoop.id }, x.name)));
  const ctxItems: (HTMLElement | null)[] = [
    h('div', { class: 'grp' }, h('button', { class: 'btn sm', onclick: () => app.undo(), disabled: !app.canUndo, title: 'Undo (Ctrl+Z)' }, '↶'), h('button', { class: 'btn sm', onclick: () => app.redo(), disabled: !app.canRedo, title: 'Redo (Ctrl+Y)' }, '↷')),
    h('div', { class: 'grp' }, h('span', { class: 'cap' }, 'Fill'), fillSel, colorChip(app.curColor, 'Fill colour', (i) => (app.curColor = i))),
    h('div', { class: 'grp' }, h('span', { class: 'cap' }, 'Stroke'), strokeSel, widthIn, h('span', { class: 'cap' }, 'mm'), colorChip(app.curStrokeColor, 'Stroke colour', (i) => (app.curStrokeColor = i))),
    h('div', { class: 'grp' }, tgl('Live', app.livePreview, () => { app.livePreview = !app.livePreview; renderContext(); }, 'Show the stitches while a shape is being drawn')),
    app.tool === 'reshape'
      ? h('div', { class: 'grp' }, h('span', { class: 'cap' }, 'Nodes'),
          nodeBtn('Corner', 'corner', 'Make the selected nodes sharp corners'),
          nodeBtn('Smooth', 'smooth', 'Make the selected nodes automatically smooth (Space toggles)'),
          nodeBtn('Bézier', 'bezier', 'Give the selected nodes editable Bézier handles (Q)'),
          nodeBtn('Delete', 'delete', 'Delete the selected nodes (Del)'),
          nodeBtn('Break', 'break', 'Break the path at the selected node'),
          nodeBtn('Open/close', 'close', 'Open or close the path'))
      : null,
    ['polygon', 'star'].includes(app.tool) ? h('div', { class: 'grp' }, h('span', { class: 'cap' }, app.tool === 'star' ? 'Points' : 'Sides'), h('input', { type: 'number', min: 3, max: 24, value: tools.polySides, class: 'mini', onchange: (e: Event) => (tools.polySides = Math.max(3, Math.min(24, +(e.target as HTMLInputElement).value || 5))) })) : null,
    h('div', { class: 'grp' }, h('span', { class: 'cap' }, 'Hoop'), hoopSel),
    h('div', { class: 'grp right' },
      tgl('Realistic', app.show.realistic, () => cmd.toggle('realistic'), 'Realistic thread rendering (T)'),
      tgl('Shapes', app.show.shapes, () => cmd.toggle('shapes'), 'Show object outlines (L)'),
      tgl('Needles', app.show.needles, () => cmd.toggle('needles'), 'Show needle points (.)'),
      tgl('Jumps', app.show.jumps, () => cmd.toggle('jumps'), 'Show connectors (J)'),
      tgl('Density', app.show.density, () => cmd.toggle('density'), 'Stitch density heat map'),
      tgl('▶ Player', app.sim.on, cmd.togglePlayer, 'Stitch player (Shift+R)'),
      h('button', { class: 'btn primary sm', onclick: () => cmd.exportMachine('jef'), title: 'Export machine file (Ctrl+E)' }, 'Export JEF'),
    ),
  ];
  context.append(...(ctxItems.filter(Boolean) as HTMLElement[]));
}

// ---------------------------------------------------------------------------
// Stitch player
// ---------------------------------------------------------------------------
let lastTick = 0;
function tick(t: number) {
  if (app.sim.on && app.sim.playing) {
    const dt = Math.min(0.1, (t - lastTick) / 1000);
    app.sim.pos = Math.min(app.plan.x.length, app.sim.pos + Math.max(1, Math.round(app.sim.speed * dt)));
    if (app.sim.pos >= app.plan.x.length) app.sim.playing = false;
    app.emit('sim');
  }
  lastTick = t;
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);

function travelColor(dir: number) {
  const p = app.plan;
  let i = app.sim.pos;
  if (dir > 0) {
    i++;
    while (i < p.x.length && p.c[i - 1] !== COLOR) i++;
  } else {
    i -= 2;
    while (i > 0 && p.c[i - 1] !== COLOR) i--;
  }
  app.sim.pos = Math.max(0, Math.min(p.x.length, i));
  app.emit('sim');
}

function renderPlayer() {
  player.classList.toggle('hidden', !app.sim.on);
  if (!app.sim.on) return;
  const p = app.plan, n = p.x.length, pos = app.sim.pos;
  let stitches = 0, ci = 0;
  for (let i = 0; i < pos; i++) {
    if (p.c[i] === ST) stitches++;
    else if (p.c[i] === COLOR) ci++;
  }
  let slider = player.querySelector<HTMLInputElement>('input[type=range].pos');
  if (!slider) {
    clear(player);
    slider = h('input', { type: 'range', class: 'pos', min: 0, max: n, step: 1 });
    slider.addEventListener('input', () => {
      app.sim.pos = +slider!.value;
      app.sim.playing = false;
      app.emit('sim');
    });
    const speed = h('input', { type: 'range', min: 20, max: 6000, step: 20, value: app.sim.speed, title: 'Playback speed (stitches per second)' });
    speed.addEventListener('input', () => (app.sim.speed = +speed.value));
    player.append(
      h('button', { class: 'btn sm', title: 'Start', onclick: () => { app.sim.pos = 0; app.emit('sim'); } }, '⏮'),
      h('button', { class: 'btn sm', title: 'Previous colour (PgUp)', onclick: () => travelColor(-1) }, '◀◀'),
      h('button', { class: 'btn sm play', title: 'Play / pause (Space)', onclick: () => { if (app.sim.pos >= app.plan.x.length) app.sim.pos = 0; app.sim.playing = !app.sim.playing; app.emit('sim'); } }, '▶'),
      h('button', { class: 'btn sm', title: 'Next colour (PgDn)', onclick: () => travelColor(1) }, '▶▶'),
      h('button', { class: 'btn sm', title: 'End', onclick: () => { app.sim.pos = app.plan.x.length; app.emit('sim'); } }, '⏭'),
      slider,
      h('span', { class: 'cap' }, 'Speed'),
      speed,
      h('span', { class: 'count' }),
      h('button', { class: 'btn sm', title: 'Close the stitch player', onclick: cmd.togglePlayer }, '✕'),
    );
  }
  slider.max = String(n);
  slider.value = String(pos);
  player.querySelector('.play')!.textContent = app.sim.playing ? '⏸' : '▶';
  const c = p.colors[Math.min(ci, p.colors.length - 1)] ?? '#000';
  const count = player.querySelector('.count') as HTMLElement;
  count.innerHTML = '';
  count.append(h('i', { class: 'swatch', style: { background: c } }), ` ${stitches.toLocaleString('en-US')} / ${p.stats.stitches.toLocaleString('en-US')} · colour ${Math.min(ci + 1, p.colors.length)}/${p.colors.length}`);
}

// ---------------------------------------------------------------------------
// Status bar
// ---------------------------------------------------------------------------
const stMsg = h('span', { class: 'msg' });
const stPos = h('span');
const stInfo = h('span');
const stZoom = h('span');
statusbar.append(stMsg, stPos, stInfo, stZoom);
function renderStatus() {
  const s = app.plan.stats;
  stMsg.textContent = app.saveWarning || app.status || tools.active.hint;
  stMsg.title = app.saveWarning;
  stMsg.classList.toggle('bad', !!app.saveWarning);
  stPos.textContent = `X ${tools.cursor.x.toFixed(1)}  Y ${(-tools.cursor.y).toFixed(1)} mm`;
  const hoop = hoopSize(app.design);
  const fits = s.stitches === 0 || (s.x0 >= -hoop.w / 2 && s.x1 <= hoop.w / 2 && s.y0 >= -hoop.h / 2 && s.y1 <= hoop.h / 2);
  stInfo.textContent = `${s.stitches.toLocaleString('en-US')} stitches · ${app.plan.colors.length} colours · ${s.width.toFixed(1)} × ${s.height.toFixed(1)} mm${fits ? '' : ' · OUTSIDE HOOP'}`;
  stInfo.classList.toggle('bad', !fits);
  stZoom.textContent = `${Math.round((view.zoom / (96 / 25.4)) * 100)}%`;
}

// ---------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------
app.on((what) => {
  if (what.has('fit')) view.fitHoop();
  view.request();
  if (what.has('tool')) {
    railButtons.forEach((b, id) => b.classList.toggle('active', id === app.tool));
    if (!what.has('layers')) app.status = '';
  }
  if (what.has('tool') || what.has('design') || what.has('flags') || what.has('panel') || what.has('sim') || what.has('sel')) renderContext();
  if (what.has('sim') || what.has('plan')) renderPlayer();
  renderStatus();
  document.title = `${app.dirty ? '• ' : ''}${app.design.name} – MBro`;
});

const TOOL_KEYS: Record<string, string> = { w: 'pen', '\\': 'line', v: 'select', o: 'select', h: 'reshape', n: 'open', f: 'closed', b: 'column', r: 'rect', e: 'ellipse', a: 'text', k: 'knife', m: 'measure', p: 'pan', z: 'zoom' };

window.addEventListener('keydown', (ev) => {
  const t = ev.target as HTMLElement;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT') && !(t as HTMLInputElement).type?.match(/range|checkbox|color/)) return;
  if (document.querySelector('.modal-back')) return;
  const ctrl = ev.ctrlKey || ev.metaKey;
  const key = ev.key.length === 1 ? ev.key.toLowerCase() : ev.key;
  const done = () => {
    ev.preventDefault();
  };
  if (key === ' ' && !tools.spaceDown && !(app.tool === 'reshape')) {
    if (app.sim.on) {
      app.sim.playing = !app.sim.playing;
      app.emit('sim');
    } else tools.spaceDown = true;
    return done();
  }
  // stitch player travel
  if (app.sim.on && !ctrl && ['ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End'].includes(key)) {
    const step = ev.shiftKey ? 10 : ev.altKey ? 100 : 1;
    if (key === 'ArrowLeft') app.sim.pos = Math.max(0, app.sim.pos - step);
    else if (key === 'ArrowRight') app.sim.pos = Math.min(app.plan.x.length, app.sim.pos + step);
    else if (key === 'Home') app.sim.pos = 0;
    else if (key === 'End') app.sim.pos = app.plan.x.length;
    else return travelColor(key === 'PageDown' ? 1 : -1), done();
    app.emit('sim');
    return done();
  }
  if (!ctrl && tools.key(ev)) return done();
  if (ctrl) {
    const map: Record<string, () => void> = {
      z: () => (ev.shiftKey ? app.redo() : app.undo()),
      y: () => app.redo(),
      c: cmd.copy,
      x: cmd.cut,
      v: cmd.paste,
      d: cmd.duplicate,
      a: cmd.selectAll,
      g: cmd.group,
      u: cmd.ungroup,
      s: cmd.save,
      o: cmd.open,
      e: () => (ev.shiftKey ? overlapDialog(app) : cmd.exportMachine('jef')),
      i: () => (ev.shiftKey ? cmd.photoStitch() : cmd.traceImage()),
      p: () => worksheet(app, view),
      k: cmd.breakApart,
      '1': () => cmd.mirror('h'),
    };
    if (ev.shiftKey && key === 'o') return offsetDialog(app), done();
    if (map[key]) {
      map[key]();
      return done();
    }
    return;
  }
  if (ev.altKey && key === '1') return cmd.mirror('v'), done();
  if (ev.shiftKey) {
    const map: Record<string, () => void> = { r: cmd.togglePlayer, h: () => cmd.toggle('hoop'), m: () => cmd.convert('tatami'), i: () => cmd.convert('satin'), ')': () => view.fitSelection(), '0': () => view.fitSelection(), '=': () => view.fitSelection() };
    if (map[key]) return map[key](), done();
  }
  switch (key) {
    case 'Delete':
    case 'Backspace':
      cmd.del();
      return done();
    case 'Escape':
      if (app.tool !== 'select') app.setTool('select');
      else app.select([]);
      return done();
    case 'F7':
      return checkDialog(app, view), done();
    case 'F1':
      helpDialog();
      return done();
    case 't':
      return cmd.toggle('realistic'), done();
    case 's':
      return cmd.toggle('stitches'), done();
    case 'l':
      return cmd.toggle('shapes'), done();
    case '.':
      return cmd.toggle('needles'), done();
    case 'j':
      return cmd.toggle('jumps'), done();
    case 'g':
      return cmd.toggle('grid'), done();
    case 'u':
      return cmd.toggle('underlay'), done();
    case 'd':
      return cmd.toggle('bg'), done();
    case 'i':
      return app.edit((d) => optimizeSequence(d, sel())), done();
    case '0':
      return view.fitDesign(), done();
    case '/':
      return view.fitHoop(), done();
    case '1':
      return menus[2][1].find((m) => m?.key === '1')!.run(), done();
    case '+':
    case '=':
      return view.zoomAt(view.width / 2, view.height / 2, 1.25), done();
    case '-':
      return view.zoomAt(view.width / 2, view.height / 2, 0.8), done();
  }
  if (!ev.shiftKey && !ev.altKey && TOOL_KEYS[key]) {
    app.setTool(TOOL_KEYS[key]);
    return done();
  }
});
window.addEventListener('keyup', (ev) => {
  if (ev.key === ' ') tools.spaceDown = false;
});
window.addEventListener('beforeunload', (e) => {
  if (app.dirty) e.preventDefault();
});
window.addEventListener('pagehide', () => app.flushAutosave());

// drag & drop files
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => {
  e.preventDefault();
  const files = Array.from(e.dataTransfer?.files ?? []);
  if (files.length) openFiles(files);
});
// paste images from the clipboard
window.addEventListener('paste', (e) => {
  const files = Array.from(e.clipboardData?.files ?? []).filter((f) => f.type.startsWith('image/'));
  if (files.length) openFiles(files);
});

// ---------------------------------------------------------------------------
// Start-up
// ---------------------------------------------------------------------------
(async () => {
  await loadFont(FONTS[0].id);
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const d = readProject(raw);
      await ensureFonts(d);
      for (const o of d.objects) if (o.kind === 'text') regenerateText(o);
      if (!app.dirty) {
        app.setDesign(d);
        if (d.objects.length || d.bg) app.setStatus('Restored the design you were working on.');
      }
    }
  } catch {
    app.setStatus('Could not restore the autosave. Open a saved .mbro project.');
  }
  view.fitHoop();
  app.emit('view', 'panel');
  // preload the remaining fonts in the background
  for (const f of FONTS) loadFont(f.id).catch(() => undefined);
})();

// expose for debugging / automated tests
(window as any).mbro = { app, view, tools, cmd, bboxValid, openFiles };
