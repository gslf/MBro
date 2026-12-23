// Production dialogs: design check, basting, knockdown, multi-hooping.

import { Issue, addBasting, addKnockdown, checkDesign, planHoopings, smartColorSort, splitDesign } from '../core/extras';
import { rotatePlan, writeJef } from '../core/io/stitchfile';
import { hoopSize } from '../core/model';
import { applyFabricToAll, objectBBox, optimizeSequence, removeOverlaps, selectionBBox, transformObjects } from '../core/ops';
import { matTranslate } from '../core/geom';
import { App } from './app';
import { message, openDialog } from './dialogs';
import { checkField, clear, download, h, numField } from './dom';
import { View } from './view';

const SVG = 'http://www.w3.org/2000/svg';
const svgEl = (tag: string, attrs: Record<string, string | number>, text?: string) => {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  if (text !== undefined) e.textContent = text;
  return e;
};

export function centerInHoop(app: App) {
  app.edit((d) => {
    const objs = d.objects.filter((o) => o.visible);
    if (!objs.length) return;
    const b = selectionBBox(objs);
    transformObjects(objs, matTranslate(-(b.x0 + b.x1) / 2, -(b.y0 + b.y1) / 2));
  });
}

// ---------------------------------------------------------------------------
// Design check
// ---------------------------------------------------------------------------
export function checkDialog(app: App, view: View) {
  const body = h('div', { class: 'check-list' });
  let dlg: { close: () => void } | null = null;
  const runFix = (is: Issue) => {
    switch (is.fix) {
      case 'center':
        centerInHoop(app);
        break;
      case 'overlaps':
        app.edit((d) => removeOverlaps(d, d.objects.filter((o) => o.visible && !o.locked)));
        break;
      case 'colorsort':
        app.edit((d) => smartColorSort(d));
        break;
      case 'fabric':
        app.edit((d) => {
          applyFabricToAll(d);
          for (const o of d.objects) if (o.sp.type === 'satin' && o.sp.underlay === 'none') o.sp.underlay = 'edge+zigzag';
          for (const o of d.objects) if (o.sp.type === 'tatami' && o.sp.underlay === 'none') o.sp.underlay = 'edge+tatami';
        });
        break;
      case 'knockdown':
        app.edit((d) => addKnockdown(d, []));
        break;
      case 'optimize':
        app.edit((d) => optimizeSequence(d, d.objects));
        break;
      case 'split':
        dlg?.close();
        multiHoopDialog(app, view);
        return;
    }
    app.replan();
    render();
  };
  const render = () => {
    clear(body);
    const issues = checkDesign(app.design, app.plan);
    const n = { error: 0, warn: 0, info: 0 };
    issues.forEach((i) => n[i.level]++);
    body.append(h('p', { class: 'hint' }, `${n.error} problem(s), ${n.warn} warning(s), ${n.info} note(s). Checked against the ${hoopSize(app.design).w} × ${hoopSize(app.design).h} mm hoop and the "${app.design.settings.fabric}" fabric preset.`));
    for (const is of issues) {
      body.append(
        h(
          'div',
          { class: 'issue ' + is.level },
          h('b', null, is.level === 'error' ? 'Problem' : is.level === 'warn' ? 'Warning' : 'Note'),
          h('div', { class: 'issue-text' }, h('strong', null, is.title), h('span', null, is.detail)),
          h(
            'div',
            { class: 'issue-actions' },
            is.ids?.length
              ? h('button', { class: 'btn sm', onclick: () => { app.select(is.ids!); if (is.at) view.fitBox(is.at.x - 15, is.at.y - 15, is.at.x + 15, is.at.y + 15, 20); else { const b = selectionBBox(app.selected()); view.fitBox(b.x0, b.y0, b.x1, b.y1, 40); } dlg?.close(); } }, 'Show')
              : null,
            is.fix ? h('button', { class: 'btn sm primary', onclick: () => runFix(is) }, is.fixLabel ?? 'Fix') : null,
          ),
        ),
      );
    }
  };
  render();
  dlg = openDialog('Check design', body, [{ label: 'Re-check', action: () => (render(), false) }, { label: 'Close', primary: true }], '');
}

// ---------------------------------------------------------------------------
// Basting and knockdown
// ---------------------------------------------------------------------------
export function bastingDialog(app: App) {
  if (!app.plan.stats.stitches) return message('Basting box', 'The design has no stitches yet.');
  const v = { margin: 5, len: 6 };
  openDialog(
    'Basting box',
    h('div', null,
      numField('Distance from the design', v.margin, (x) => (v.margin = x), { min: 0, max: 30, step: 0.5, unit: 'mm' }),
      numField('Stitch length', v.len, (x) => (v.len = x), { min: 3, max: 12, step: 0.5, unit: 'mm' }),
      h('p', { class: 'hint' }, 'Sews a loose rectangle around the design before anything else. It holds floated fabric, topping or stabiliser in place and shows exactly where the design will land. Remove the stitches afterwards. Running the command again replaces the existing box.')),
    [{ label: 'Cancel' }, { label: 'Add', primary: true, action: () => app.edit((d) => void addBasting(d, app.plan, v.margin, v.len)) }],
    'narrow',
  );
}

export function knockdownDialog(app: App) {
  if (!app.design.objects.length) return message('Knockdown stitch', 'The design is empty.');
  const v = { margin: 3, spacing: 2, cross: true };
  const n = app.selected().length;
  openDialog(
    'Knockdown stitch',
    h('div', null,
      numField('Extend beyond the design', v.margin, (x) => (v.margin = x), { min: 0, max: 15, step: 0.5, unit: 'mm' }),
      numField('Row spacing', v.spacing, (x) => (v.spacing = x), { min: 0.8, max: 5, step: 0.1, unit: 'mm' }),
      checkField('Cross-hatch (two layers at 45° and 135°)', v.cross, (x) => (v.cross = x)),
      h('p', { class: 'hint' }, `Adds a light open fill under ${n ? 'the selected objects' : 'the whole design'}, stitched first in the fabric colour, to flatten the pile of towels, fleece and velvet. Thread it with a colour that matches the fabric.`)),
    [{ label: 'Cancel' }, { label: 'Add', primary: true, action: () => app.edit((d) => { const o = addKnockdown(d, app.selected(), v.margin, v.spacing, v.cross); app.sel = new Set(o.map((x) => x.id)); }) }],
    'narrow',
  );
}

// ---------------------------------------------------------------------------
// Multi-hooping
// ---------------------------------------------------------------------------
const HOOP_COLORS = ['#3b82f6', '#f97316', '#22c55e', '#e11d48', '#a855f7', '#14b8a6', '#eab308', '#64748b'];

export function multiHoopDialog(app: App, view: View) {
  const d = app.design;
  if (!app.plan.stats.stitches) return message('Multi-hooping', 'The design has no stitches yet.');
  const v = { overlap: 20, margin: 3, marks: true };
  const hoop = hoopSize(d);
  const body = h('div', { class: 'mh' });
  let split = planHoopings(d, v.overlap, v.margin);
  const render = () => {
    clear(body);
    split = planHoopings(d, v.overlap, v.margin);
    const objs = d.objects.filter((o) => o.visible);
    const all = selectionBBox(objs);
    const pad = 12;
    const x0 = Math.min(all.x0, ...split.hoopings.map((p) => p.cx - hoop.w / 2)) - pad, y0 = Math.min(all.y0, ...split.hoopings.map((p) => p.cy - hoop.h / 2)) - pad;
    const x1 = Math.max(all.x1, ...split.hoopings.map((p) => p.cx + hoop.w / 2)) + pad, y1 = Math.max(all.y1, ...split.hoopings.map((p) => p.cy + hoop.h / 2)) + pad;
    const svg = svgEl('svg', { viewBox: `${x0} ${y0} ${x1 - x0} ${y1 - y0}`, class: 'mh-svg' });
    const which = new Map<number, number>();
    split.hoopings.forEach((p, i) => p.ids.forEach((id) => which.set(id, i)));
    for (const o of objs) {
      const b = objectBBox(o);
      const i = which.get(o.id);
      svg.appendChild(svgEl('rect', { x: b.x0, y: b.y0, width: Math.max(0.5, b.x1 - b.x0), height: Math.max(0.5, b.y1 - b.y0), fill: i === undefined ? '#ef4444' : HOOP_COLORS[i % HOOP_COLORS.length], 'fill-opacity': i === undefined ? 0.8 : 0.45, stroke: 'none' }));
    }
    split.hoopings.forEach((p, i) => {
      const c = HOOP_COLORS[i % HOOP_COLORS.length];
      svg.appendChild(svgEl('rect', { x: p.cx - hoop.w / 2, y: p.cy - hoop.h / 2, width: hoop.w, height: hoop.h, fill: 'none', stroke: c, 'stroke-width': 1.2, rx: 4 }));
      svg.appendChild(svgEl('text', { x: p.cx - hoop.w / 2 + 4, y: p.cy - hoop.h / 2 + 11, fill: c, 'font-size': 9, 'font-weight': 700 }, String(i + 1)));
      svg.appendChild(svgEl('path', { d: `M${p.cx - 3} ${p.cy}h6M${p.cx} ${p.cy - 3}v6`, stroke: c, 'stroke-width': 0.6, fill: 'none' }));
    });
    if (v.marks) for (const pair of split.marks) for (const m of pair) svg.appendChild(svgEl('path', { d: `M${m.x - 3} ${m.y}h6M${m.x} ${m.y - 3}v6`, stroke: '#111', 'stroke-width': 0.8, fill: 'none' }));
    body.append(
      h('div', { class: 'mh-side' },
        numField('Overlap between hoopings', v.overlap, (x) => { v.overlap = x; render(); }, { min: 0, max: 80, step: 1, unit: 'mm', title: 'Larger overlaps give more room to assign whole objects to one hooping.' }),
        numField('Safety margin inside the hoop', v.margin, (x) => { v.margin = x; render(); }, { min: 0, max: 15, step: 0.5, unit: 'mm' }),
        checkField('Stitch registration crosses', v.marks, (x) => { v.marks = x; render(); }, 'Each hooping ends with two crosses; the next one starts by sewing the same crosses and then stops.'),
        h('table', { class: 'info' },
          h('tr', null, h('th', null, 'Hoop'), h('td', null, `${hoop.w} × ${hoop.h} mm`)),
          h('tr', null, h('th', null, 'Design'), h('td', null, `${(all.x1 - all.x0).toFixed(0)} × ${(all.y1 - all.y0).toFixed(0)} mm`)),
          h('tr', null, h('th', null, 'Hoopings'), h('td', null, `${split.hoopings.length} (${split.cols} × ${split.rows})`)),
          ...split.hoopings.map((p, i) => h('tr', null, h('th', null, h('i', { class: 'swatch', style: { background: HOOP_COLORS[i % HOOP_COLORS.length] } }), ` Hooping ${i + 1}`), h('td', null, `${p.ids.length} object(s), centre ${p.cx.toFixed(1)}, ${p.cy.toFixed(1)}`))),
        ),
        split.unplaced.length
          ? h('p', { class: 'warn' }, `${split.unplaced.length} object(s) (red) are too large for one hooping and are left out. Cut them with the Knife tool or use Break apart, then try again.`, ' ', h('button', { class: 'btn sm', onclick: () => { app.select(split.unplaced); dlg.close(); } }, 'Select them'))
          : null,
        h('p', { class: 'hint' }, 'Objects are never cut in half: each one is sewn completely in the hooping it fits best. Mark the hoop centres on the fabric (the worksheet coordinates are listed above, relative to the design centre), hoop for file 1, sew it, then re-hoop so that the first cross of file 2 drops exactly into the cross already sewn.'),
      ),
      h('div', { class: 'mh-view' }, svg as unknown as HTMLElement),
    );
  };
  render();
  const dlg = openDialog(
    'Multi-hooping',
    body,
    [
      { label: 'Cancel' },
      {
        label: 'Export JEF files',
        primary: true,
        action: async () => {
          const parts = splitDesign(d, split, v.marks).filter((p) => p.plan.stats.stitches > 0);
          if (!parts.length) return false;
          const base = (d.name || 'DESIGN').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 6).toUpperCase() || 'DESIGN';
          for (const [i, part] of parts.entries()) {
            const bytes = writeJef(d.hoopRotated ? rotatePlan(part.plan) : part.plan, { center: false, hoop: d.hoop });
            if (!await download(`${base}${i + 1}.jef`, bytes as BlobPart)) return false;
          }
          app.setStatus(`Exported ${parts.length} hooping files (${base}1.jef … ${base}${parts.length}.jef).`);
        },
      },
    ],
    'wide',
  );
  void view;
}
