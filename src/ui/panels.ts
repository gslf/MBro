// Right-hand dockers: object properties, sequence, colours and design information.

import { bboxValid, matAround, matRotate, matScale, matTranslate } from '../core/geom';
import { Design, EmbObject, FILL_TYPES, OUTLINE_TYPES, STITCH_LABELS, StitchParams, StitchType, StrokeChoice, strokeParams, defaultParams, ensureColor, hoopSize, hasFill, fillRule, isFillType, isLine, isOutlineType, isRun, strokeWidth, palette, applyFabric } from '../core/model';
import { objectBBox, moveInSequence, optimizeSequence, regenerateText, selectionBBox, sequenceByColor, transformObjects, cleanPalette } from '../core/ops';
import { MOTIFS } from '../core/stitch/motifs';
import { ST } from '../core/stitch/plan';
import { FONTS, addFontFromBuffer, loadFont } from '../core/text';
import { JANOME_THREADS, luminance, nearestThread } from '../core/threads';
import { pathData } from './svgio';
import { App } from './app';
import { openDialog } from './dialogs';
import { button, checkField, clear, colorField, fmtTime, h, numField, pickFile, section, selectField } from './dom';

type FieldDef = (sp: StitchParams, set: (patch: Partial<StitchParams>) => void) => HTMLElement | null;

const UNDERLAYS: [string, string][] = [
  ['none', 'None'], ['center', 'Centre run'], ['edge', 'Edge run'], ['zigzag', 'Zigzag'], ['double-zigzag', 'Double zigzag'], ['tatami', 'Tatami'],
  ['center+zigzag', 'Centre run + zigzag'], ['edge+zigzag', 'Edge run + zigzag'], ['edge+tatami', 'Edge run + tatami'],
];

const F: Record<string, FieldDef> = {
  stitchLen: (sp, set) => numField('Stitch length', sp.stitchLen, (v) => set({ stitchLen: v }), { min: 0.4, max: 12, step: 0.1, unit: 'mm', title: 'Distance between needle penetrations along a run or a fill row.' }),
  spacing: (sp, set) => numField(isFillType(sp.type) || sp.type === 'column' || sp.type === 'satinline' ? 'Spacing (density)' : 'Spacing', sp.spacing, (v) => set({ spacing: v }), { min: 0.15, max: 20, step: 0.05, unit: 'mm', title: 'Distance between stitch rows. Smaller = denser. 0.40 mm is a normal fill.' }),
  angle: (sp, set) => numField('Stitch angle', sp.angle, (v) => set({ angle: ((v % 180) + 180) % 180 }), { min: -360, max: 360, step: 5, unit: '°', title: 'Direction of the stitch rows. Also adjustable with the Reshape tool.' }),
  width: (sp, set) => numField('Width', strokeWidth(sp), (v) => set(isRun(sp.type) ? { width: v, parallel: true } : { width: v }),
    { min: isRun(sp.type) ? 0.4 : 0.2, max: 12, step: 0.1, unit: 'mm', title: isRun(sp.type) ? 'Wider runs use parallel tracks at approximately 0.4 mm spacing.' : undefined }),
  repeats: (sp, set) => numField(sp.type === 'run' ? 'Passes' : 'Repeats', sp.repeats, (v) => set({ repeats: Math.round(v) }), { min: 1, max: 9, step: sp.type === 'run' ? 1 : 2, title: 'Run: number of passes over the line. Triple/sculpture run: stitches per segment (odd).' }),
  pattern: (sp, set) => selectField('Needle pattern', sp.pattern, [['standard', 'Standard offset'], ['brick', 'Brick'], ['diagonal', 'Diagonal'], ['chevron', 'Chevron'], ['wave', 'Wave'], ['diamond', 'Diamond'], ['ripple', 'Ripple'], ['random', 'Random']], (v) => set({ pattern: v }), 'How needle penetrations line up between rows (split pattern).'),
  offsetFrac: (sp, set) => (sp.pattern === 'standard' ? numField('Row offset', sp.offsetFrac, (v) => set({ offsetFrac: v }), { min: 0, max: 0.95, step: 0.05, title: 'Fraction of the stitch length each row is shifted by.' }) : null),
  pullComp: (sp, set) => numField('Pull compensation', sp.pullComp, (v) => set({ pullComp: v }), { min: 0, max: 1.5, step: 0.05, unit: 'mm', title: 'Stitches are lengthened by this much on each side to counter fabric pull.' }),
  maxStitch: (sp, set) => numField('Auto split above', sp.maxStitch, (v) => set({ maxStitch: v }), { min: 0, max: 12, step: 0.5, unit: 'mm', title: 'Satin stitches longer than this are split. 0 = never split.' }),
  underlay: (sp, set) => selectField('Underlay', sp.underlay, UNDERLAYS as any, (v) => set({ underlay: v as any }), 'Stabilising stitches sewn before the cover stitches.'),
  underlaySpacing: (sp, set) => (sp.underlay === 'none' || sp.underlay === 'center' || sp.underlay === 'edge' ? null : numField('Underlay spacing', sp.underlaySpacing, (v) => set({ underlaySpacing: v }), { min: 0.8, max: 8, step: 0.1, unit: 'mm' })),
  underlayLen: (sp, set) => (sp.underlay === 'none' ? null : numField('Underlay length', sp.underlayLen, (v) => set({ underlayLen: v }), { min: 1, max: 6, step: 0.1, unit: 'mm' })),
  underlayInset: (sp, set) => (sp.underlay === 'none' || sp.underlay === 'center' ? null : numField('Underlay margin', sp.underlayInset, (v) => set({ underlayInset: v }), { min: 0.1, max: 3, step: 0.1, unit: 'mm', title: 'Distance of the underlay from the edge of the shape.' })),
  feather: (sp, set) => numField('Jagged edge', sp.feather, (v) => set({ feather: v }), { min: 0, max: 8, step: 0.1, unit: 'mm', title: 'Random variation of the stitch ends (feathered / jagged edge). 0 = clean edge.' }),
  featherSide: (sp, set) => (sp.feather > 0 && sp.type !== 'column' && sp.type !== 'satinline' ? selectField('Jagged side', sp.featherSide, [['both', 'Both sides'], ['start', 'Side 1'], ['end', 'Side 2']], (v) => set({ featherSide: v })) : null),
  gradient: (sp, set) => numField('Accordion spacing', Math.round(sp.gradient * 100), (v) => set({ gradient: v / 100 }), { min: 0, max: 100, step: 5, unit: '%', title: 'Gradually opens the row spacing across the shape (gradient fill). 0 = even density.' }),
  gradientProfile: (sp, set) => (sp.gradient > 0 ? selectField('Gradient profile', sp.gradientProfile, [['linear', 'Dense → open'], ['reverse', 'Open → dense'], ['center-dense', 'Dense in the centre'], ['center-open', 'Open in the centre']], (v) => set({ gradientProfile: v })) : null),
  shortening: (sp, set) => checkField('Stitch shortening on curves', sp.shortening, (v) => set({ shortening: v }), 'Shortens every other stitch on the inside of tight curves to avoid thread build-up.'),
  randomness: (sp, set) => numField('Hand-stitch effect', sp.randomness, (v) => set({ randomness: v }), { min: 0, max: 3, step: 0.1, unit: 'mm', title: 'Random displacement of needle points for a hand-made look.' }),
  motif: (sp, set) => selectField('Motif', sp.motif, MOTIFS.map((m) => [m.id, m.name] as [string, string]), (v) => set({ motif: v })),
  motifSize: (sp, set) => numField(sp.type === 'cross' ? 'Cross size' : sp.type === 'motifrun' ? 'Motif width' : 'Motif size', sp.motifSize, (v) => set({ motifSize: v }), { min: 1, max: 40, step: 0.5, unit: 'mm' }),
  inset: (sp, set) => numField('Shape offset', sp.inset, (v) => set({ inset: v }), { min: -5, max: 5, step: 0.1, unit: 'mm', title: 'Grows (+) or shrinks (−) the shape before stitching.' }),
};

const TYPE_FIELDS: Record<StitchType, string[]> = {
  none: [],
  manual: [],
  run: ['width', 'stitchLen', 'repeats', 'randomness'],
  triple: ['width', 'stitchLen', 'repeats', 'randomness'],
  sculpture: ['width', 'stitchLen', 'repeats', 'randomness'],
  backstitch: ['width', 'stitchLen', 'randomness'],
  stem: ['stitchLen', 'width'],
  zigzag: ['width', 'spacing'],
  estitch: ['width', 'spacing'],
  satinline: ['width', 'spacing', 'pullComp', 'maxStitch', 'underlay', 'underlaySpacing', 'underlayLen', 'underlayInset', 'shortening', 'feather', 'randomness'],
  motifrun: ['motif', 'motifSize', 'spacing'],
  applique: ['stitchLen', 'width', 'spacing', 'pullComp'],
  tatami: ['spacing', 'stitchLen', 'angle', 'pattern', 'offsetFrac', 'pullComp', 'underlay', 'underlaySpacing', 'underlayLen', 'underlayInset', 'feather', 'featherSide', 'gradient', 'gradientProfile', 'randomness', 'inset'],
  trapunto: ['spacing', 'stitchLen', 'angle', 'pattern', 'offsetFrac', 'feather', 'featherSide', 'gradient', 'gradientProfile', 'randomness', 'inset'],
  satin: ['spacing', 'angle', 'pullComp', 'maxStitch', 'underlay', 'underlaySpacing', 'underlayLen', 'underlayInset', 'feather', 'featherSide', 'gradient', 'gradientProfile', 'randomness', 'inset'],
  zigzagfill: ['spacing', 'angle', 'pullComp', 'maxStitch', 'underlay', 'underlayLen', 'underlayInset', 'feather', 'featherSide', 'gradient', 'gradientProfile', 'inset'],
  contour: ['spacing', 'stitchLen', 'inset'],
  spiral: ['spacing', 'stitchLen', 'inset'],
  radial: ['spacing', 'angle', 'maxStitch', 'pullComp', 'feather', 'underlay', 'underlayLen', 'underlayInset', 'inset'],
  stipple: ['spacing', 'stitchLen', 'inset'],
  cross: ['motifSize', 'angle', 'repeats', 'inset'],
  motiffill: ['motif', 'motifSize', 'spacing', 'angle', 'inset'],
  column: ['spacing', 'pullComp', 'maxStitch', 'underlay', 'underlaySpacing', 'underlayLen', 'underlayInset', 'shortening', 'feather', 'randomness'],
};

const typeOptions = (o: EmbObject) => {
  const item = (t: StitchType): [StitchType, string] => [t, STITCH_LABELS[t]];
  if (o.kind === 'column') return [item('column'), item('none')];
  if (o.kind === 'manual') return [item('manual')];
  return [
    { group: 'Fills', items: FILL_TYPES.map(item) },
    { group: 'Outlines', items: [item('run'), item('triple'), item('satinline')] },
    { group: 'Other', items: [item('none')] },
  ];
};

function layerPreview(d: Design, o: EmbObject) {
  const colors = palette(d);
  if (o.kind !== 'shape') return h('i', { style: { background: colors[o.ci] } });
  const box = objectBBox(o);
  if (!bboxValid(box)) return null;
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  const path = document.createElementNS(ns, 'path');
  const size = Math.max(box.x1 - box.x0, box.y1 - box.y0, 0.1) * 1.28;
  svg.setAttribute('viewBox', `${(box.x0 + box.x1 - size) / 2} ${(box.y0 + box.y1 - size) / 2} ${size} ${size}`);
  const stroke = o.stroke ?? (isLine(o) ? o : null);
  path.setAttribute('d', o.paths.map(pathData).join(''));
  path.setAttribute('fill', hasFill(o) ? colors[o.ci] : 'none');
  path.setAttribute('fill-rule', fillRule(o));
  if (stroke) {
    path.setAttribute('stroke', colors[stroke.ci]);
    path.setAttribute('stroke-width', String(Math.max(size / 18, Math.min(size / 6, strokeWidth(stroke.sp)))));
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
  }
  svg.append(path);
  return svg;
}

export class Panels {
  private tab = 'props';
  private body: HTMLElement;
  private tabs: HTMLElement;
  private dragId: number | null = null;
  focusText = false;

  constructor(public app: App, root: HTMLElement) {
    this.tabs = h('div', { class: 'tabs' });
    this.body = h('div', { class: 'dock-body' });
    root.append(this.tabs, this.body);
    app.on((what) => {
      if (what.has('layers')) this.show('seq');
      else if (what.has('design') || what.has('sel') || what.has('plan') || what.has('props') || what.has('panel')) this.render();
    });
    this.render();
  }

  show(tab: string) {
    this.tab = tab;
    this.body.scrollTop = 0;
    this.render();
    if (tab === 'seq') this.body.querySelector('.seq-row.sel')?.scrollIntoView({ block: 'nearest' });
  }

  render() {
    // do not rebuild while the user is typing in a field of this panel (plan refreshes would steal focus)
    const active = document.activeElement as HTMLElement | null;
    const keep = active && this.body.contains(active) && (active.tagName === 'TEXTAREA' || (active.tagName === 'INPUT' && (active as HTMLInputElement).type === 'text'));
    clear(this.tabs);
    for (const [id, label] of [['props', 'Properties'], ['seq', 'Layers'], ['colors', 'Threads'], ['info', 'Design info']] as const) {
      this.tabs.appendChild(h('button', { class: 'tab' + (this.tab === id ? ' active' : ''), onclick: () => this.show(id) }, label));
    }
    if (keep) return;
    const scroll = this.body.scrollTop;
    clear(this.body);
    if (this.tab === 'props') this.renderProps();
    else if (this.tab === 'seq') this.renderSequence();
    else if (this.tab === 'colors') this.renderColors();
    else this.renderInfo();
    this.body.scrollTop = scroll;
  }

  // ---------------------------------------------------------------- props
  private renderProps() {
    const app = this.app, d = app.design;
    const sel = app.selected();
    const body = this.body;
    if (!sel.length) {
      body.append(
        section(
          'New objects',
          selectField('Fill', app.curFill, (['none', ...FILL_TYPES] as StitchType[]).map((t) => [t, t === 'none' ? 'No fill' : STITCH_LABELS[t]] as [StitchType, string]), (v) => {
            app.curFill = v;
            app.emit('panel');
          }),
          selectField('Stroke', app.curStroke, (['none', 'auto', ...OUTLINE_TYPES] as StrokeChoice[]).map((t) => [t, t === 'none' ? 'No stroke' : t === 'auto' ? 'Auto (satin by width)' : STITCH_LABELS[t as StitchType]] as [StrokeChoice, string]), (v) => {
            app.curStroke = v;
            app.emit('panel');
          }),
          numField('Stroke width', app.curStrokeWidth, (v) => { app.curStrokeWidth = v; app.emit('panel'); }, { min: 0.2, max: 12, step: 0.1, unit: 'mm' }),
          h('p', { class: 'hint' }, 'Nothing is selected. Fill and stroke are used by the drawing tools; with Auto, strokes of 1 mm or wider become satin and thinner ones a running stitch. Select an object to edit its properties.'),
        ),
      );
      return;
    }
    const o = sel[0];
    const sp = o.sp;
    const setAll = (patch: Partial<StitchParams>) => app.edit(() => sel.forEach((x) => Object.assign(x.sp, patch)));
    const shape = o.kind === 'shape';
    const line = isLine(o);
    const mixed = sel.some((x) => x.kind !== o.kind || isLine(x) !== line);
    const name = h('input', { type: 'text', value: o.name });
    name.addEventListener('change', () => app.edit(() => (o.name = name.value)));
    name.addEventListener('keydown', (e) => e.stopPropagation());
    body.append(section(
      sel.length > 1 ? `${sel.length} layers` : shape ? line ? 'Line' : 'Shape' : 'Object',
      sel.length === 1 ? h('label', { class: 'field' }, h('span', null, 'Name'), h('div', { class: 'input' }, name)) : null,
      h('div', { class: 'toolbar-row' },
        button('Layers', () => this.show('seq'), 'sm'),
        button('↑ Earlier', () => app.edit(() => moveInSequence(d, sel, 'up')), 'sm'),
        button('↓ Later', () => app.edit(() => moveInSequence(d, sel, 'down')), 'sm'),
        shape && sel.length === 1 ? button('Reshape', () => app.setTool('reshape'), 'sm', 'Edit nodes and handles') : null),
    ));
    const chips = (stroke: boolean) => h('div', { class: 'chips' }, palette(d).map((c, i) =>
      h('button', {
        class: 'chip' + (sel.every((x) => (stroke ? x.stroke?.ci : x.ci) === i) ? ' active' : ''),
        style: { background: c },
        title: `${stroke ? 'Stroke' : line ? 'Line' : 'Fill'} colour ${i + 1} · ${nearestThread(c).name}`,
        onclick: () => {
          if (stroke) app.curStrokeColor = i;
          else app.curColor = i;
          app.edit(() => sel.forEach((x) => {
            if (!stroke) x.ci = i;
            else if (x.stroke) x.stroke.ci = i;
          }));
        },
      }),
    ));
    const fields = (params: StitchParams, set: (patch: Partial<StitchParams>) => void) =>
      TYPE_FIELDS[params.type].map((f) => F[f](params, set)).filter(Boolean) as HTMLElement[];
    if (mixed) {
      body.append(section('Mixed selection',
        h('p', { class: 'hint' }, 'Select matching layers to edit their stitches together.'),
        h('div', { class: 'toolbar-row' }, ...sel.filter((x, i) => sel.findIndex((y) => y.kind === x.kind && isLine(y) === isLine(x)) === i)
          .map((x) => button(isLine(x) ? 'Lines' : x.kind === 'shape' ? 'Shapes' : x.kind, () =>
            app.select(sel.filter((y) => y.kind === x.kind && isLine(y) === isLine(x)).map((y) => y.id)), 'sm')))));
    } else {
      const changeMain = (v: StitchType) => app.edit(() => sel.forEach((x) => {
        if (x.kind === 'manual' || x.sp.type === v) return;
        const keep = x.sp;
        if (line) {
          const width = keep.type === 'none' ? keep.width : strokeWidth(keep);
          x.line = true;
          x.sp = isOutlineType(v) ? strokeParams(d, v, width)! : { ...defaultParams('none'), width };
          return;
        }
        x.sp = defaultParams(v);
        applyFabric(d, x.sp);
        x.sp.angle = keep.angle;
        if (isFillType(v) && isFillType(keep.type)) {
          if (['tatami', 'satin'].includes(v) && ['tatami', 'satin'].includes(keep.type)) x.sp.spacing = keep.spacing;
          if (x.sp.pullComp > 0) x.sp.pullComp = keep.pullComp || x.sp.pullComp;
        }
        if (x.kind === 'text' && (v === 'satin' || v === 'tatami')) x.sp.underlay = 'edge';
      }));
      const opts = (list: StitchType[], off: string) => [['none', off], ...list.map((t) => [t, STITCH_LABELS[t]])] as [StitchType, string][];
      const main = shape
        ? selectField(line ? 'Line stitch' : 'Fill stitch', sp.type, line ? opts(OUTLINE_TYPES, 'Artwork only') : opts(FILL_TYPES, 'No fill'), changeMain)
        : selectField('Stitch type', sp.type, typeOptions(o) as any, changeMain);
      const settings = fields(sp, setAll);
      body.append(section(shape ? line ? 'Line settings' : 'Fill' : 'Stitch settings', main, chips(false),
        ...(shape && !line ? [] : settings)));
      if (shape && !line) {
        const st = o.stroke;
        const setStroke = (patch: Partial<StitchParams>) => app.edit(() => sel.forEach((x) => x.stroke && Object.assign(x.stroke.sp, patch)));
        const choice = (st?.sp.type ?? 'none') as StrokeChoice;
        const choices = (['none', 'auto', ...OUTLINE_TYPES] as StrokeChoice[]).map((t) => [t,
          t === 'none' ? 'No stroke' : t === 'auto' ? 'Auto by width' : STITCH_LABELS[t]] as [StrokeChoice, string]);
        body.append(section('Stroke',
          selectField('Stroke stitch', choice, choices, (v) => app.edit(() => sel.forEach((x) => {
            const width = x.stroke ? strokeWidth(x.stroke.sp) : isRun(v as StitchType) ? 0.4 : app.curStrokeWidth;
            const next = strokeParams(d, v, width);
            if (!next) delete x.stroke;
            else x.stroke = { sp: next, ci: x.stroke?.ci ?? app.curStrokeColor };
          }))),
          st ? chips(true) : null,
          ...(st ? fields(st.sp, setStroke) : []),
        ));
        if (settings.length) body.append(section('Fill settings', ...settings));
      }
      if (o.kind === 'text' && o.text && sel.length === 1) body.append(this.textSection(o));
    }
    if (!mixed && (sp.type !== 'none' || o.stroke)) {
      body.append(
        section(
          'Connectors & functions',
          o.kind !== 'manual' ? checkField('Tie-in at start', sp.tieIn, (v) => setAll({ tieIn: v })) : null,
          o.kind !== 'manual' ? checkField('Tie-off at end', sp.tieOff, (v) => setAll({ tieOff: v })) : null,
          o.kind !== 'manual' ? checkField('Closest join (auto entry point)', sp.closestJoin, (v) => setAll({ closestJoin: v }), 'Start the object at the point nearest to where the previous object ended.') : null,
          selectField('Trim after object', o.trimAfter ?? 'auto', [['auto', 'Automatic (by distance)'], ['always', 'Always trim'], ['never', 'Never trim']], (v) => app.edit(() => sel.forEach((x) => (x.trimAfter = v)))),
          checkField('Stop machine after object', !!o.stopAfter, (v) => app.edit(() => sel.forEach((x) => (x.stopAfter = v))), 'Inserts a STOP so you can place appliqué fabric, puff foam, etc.'),
        ),
      );
    }

    // transform
    const b = selectionBBox(sel);
    if (bboxValid(b)) {
      const w = b.x1 - b.x0, hh = b.y1 - b.y0, cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
      let lock = true;
      const apply = (m: ReturnType<typeof matTranslate>) => app.edit(() => transformObjects(sel, m));
      body.append(
        section(
          'Position & size',
          h(
            'div',
            { class: 'grid2' },
            numField('X', cx, (v) => apply(matTranslate(v - cx, 0)), { step: 0.5, unit: 'mm' }),
            numField('Y', cy, (v) => apply(matTranslate(0, v - cy)), { step: 0.5, unit: 'mm' }),
            numField('Width', w, (v) => w > 0.01 && apply(matAround(matScale(v / w, lock ? v / w : 1), cx, cy)), { min: 0.5, step: 0.5, unit: 'mm' }),
            numField('Height', hh, (v) => hh > 0.01 && apply(matAround(matScale(lock ? v / hh : 1, v / hh), cx, cy)), { min: 0.5, step: 0.5, unit: 'mm' }),
          ),
          checkField('Keep proportions', true, (v) => (lock = v)),
          h(
            'div',
            { class: 'grid2' },
            numField('Rotate by', 0, (v) => apply(matAround(matRotate((v * Math.PI) / 180), cx, cy)), { step: 5, unit: '°' }),
            numField('Scale by', 100, (v) => v > 1 && apply(matAround(matScale(v / 100, v / 100), cx, cy)), { step: 5, unit: '%' }),
          ),
          h('p', { class: 'hint' }, 'Stitches are regenerated after every transform, so density is preserved at any size.'),
        ),
      );
    }
  }

  private textSection(o: EmbObject): HTMLElement {
    const app = this.app;
    const tp = o.text!;
    const set = (patch: Partial<typeof tp>) =>
      app.edit(() => {
        Object.assign(tp, patch);
        regenerateText(o);
      });
    const area = h('textarea', { rows: 2, value: tp.text, spellcheck: false });
    area.addEventListener('input', () => {
      // live update without flooding the undo stack
      tp.text = area.value;
      regenerateText(o);
      app.dirty = true;
      app.emit('design');
    });
    area.addEventListener('focus', () => app.pushUndo());
    area.addEventListener('keydown', (e) => e.stopPropagation());
    if (this.focusText) {
      this.focusText = false;
      setTimeout(() => {
        area.focus();
        area.select();
      }, 30);
    }
    const font = FONTS.find((f) => f.id === tp.font);
    const fontSel = selectField('Font', tp.font, FONTS.map((f) => [f.id, f.name] as [string, string]), async (v) => {
      await loadFont(v);
      set({ font: v });
    });
    return section(
      'Lettering',
      area,
      fontSel,
      button('Load TTF / OTF font…', async () => {
        const [file] = await pickFile('.ttf,.otf,.woff');
        if (!file) return;
        try {
          const e = addFontFromBuffer(file.name, await file.arrayBuffer());
          set({ font: e.id });
        } catch (err) {
          alert('Could not read this font file: ' + (err as Error).message);
        }
      }),
      numField('Letter height', tp.size, (v) => set({ size: v }), { min: 3, max: 200, step: 1, unit: 'mm', title: 'Height of capital letters.' }),
      font && (tp.size < font.min || tp.size > font.max) ? h('p', { class: 'warn' }, `Recommended height for this font: ${font.min}–${font.max} mm.`) : null,
      numField('Letter spacing', tp.spacing, (v) => set({ spacing: v }), { min: -30, max: 200, step: 1, unit: '%' }),
      numField('Width', tp.widthPct, (v) => set({ widthPct: v }), { min: 40, max: 250, step: 5, unit: '%' }),
      numField('Slant', tp.slant, (v) => set({ slant: v }), { min: -40, max: 40, step: 1, unit: '°' }),
      numField('Line spacing', tp.lineSpacing, (v) => set({ lineSpacing: v }), { min: 0.8, max: 4, step: 0.1, unit: '×' }),
      selectField('Baseline', tp.baseline, [['line', 'Straight line'], ['arc-up', 'Arc / circle (clockwise)'], ['arc-down', 'Arc / circle (counter-clockwise)'], ['vertical', 'Vertical']], (v) => set({ baseline: v })),
      tp.baseline.startsWith('arc') ? numField('Baseline radius', tp.radius, (v) => set({ radius: v }), { min: 5, max: 500, step: 1, unit: 'mm' }) : null,
      tp.baseline === 'line' ? selectField('Justification', tp.align, [['left', 'Left'], ['center', 'Centre'], ['right', 'Right']], (v) => set({ align: v })) : null,
      selectField('Lettering art', tp.envelope, [['none', 'None'], ['bridge', 'Bridge'], ['bulge', 'Bulge'], ['perspective', 'Pinch'], ['pennant', 'Pennant'], ['wave', 'Wave']], (v) => set({ envelope: v })),
      tp.envelope !== 'none' ? numField('Art amount', Math.round(tp.envelopeAmount * 100), (v) => set({ envelopeAmount: v / 100 }), { min: -90, max: 90, step: 5, unit: '%' }) : null,
      h('p', { class: 'hint' }, 'Letters under about 6 mm stitch best as satin without underlay. Use Arrange ▸ Break apart to edit individual letters.'),
    );
  }

  // ------------------------------------------------------------- sequence
  private renderSequence() {
    const app = this.app, d = app.design;
    const counts = new Map<number, number>();
    for (let i = 0; i < app.plan.c.length; i++) if (app.plan.c[i] === ST) counts.set(app.plan.o[i], (counts.get(app.plan.o[i]) ?? 0) + 1);
    const move = (w: 'up' | 'down' | 'first' | 'last') => app.edit((dd) => moveInSequence(dd, app.selected(), w));
    this.body.append(
      h(
        'div',
        { class: 'toolbar-row seq-tools' },
        button('⤒', () => move('first'), 'sm', 'Stitch first'),
        button('↑', () => move('up'), 'sm', 'Stitch earlier'),
        button('↓', () => move('down'), 'sm', 'Stitch later'),
        button('⤓', () => move('last'), 'sm', 'Stitch last'),
        button('By colour', () => app.edit((dd) => sequenceByColor(dd)), 'sm', 'Group objects of the same colour to minimise colour changes'),
        button('Optimise', () => app.edit((dd) => optimizeSequence(dd, app.selected())), 'sm', 'Branching: reorder same-colour neighbours to shorten connectors and apply closest join'),
      ),
    );
    const edit = (o: EmbObject) => {
      app.select([o.id]);
      this.show('props');
    };
    this.body.append(h('p', { class: 'hint' }, 'Stitch order · Drag layers to reorder. Edit opens stitch and shape controls.'));
    const list = h('div', { class: 'seq' });
    let block = 0, lastCi = -1;
    d.objects.forEach((o, idx) => {
      const primary = o.sp.type === 'none' && o.stroke ? o.stroke : o;
      const color = palette(d)[primary.ci] ?? '#000000';
      if (primary.ci !== lastCi && primary.sp.type !== 'none' && o.visible) {
        block++;
        lastCi = primary.ci;
        list.appendChild(h('div', { class: 'seq-block' }, h('i', { style: { background: color } }), `Colour block ${block} · ${nearestThread(color).name}`));
      }
      if (o.visible && o.stroke && o.stroke.ci !== lastCi) {
        block++;
        lastCi = o.stroke.ci;
      }
      const label = (type: StitchType) => type === 'none' ? 'Artwork' : STITCH_LABELS[type].replace(' fill', '');
      const kind = isLine(o) ? 'Line' : o.kind === 'shape' ? 'Shape' : o.kind;
      const detail = `${kind} · ${label(primary.sp.type)}` + (o.stroke && primary === o ? ` + ${label(o.stroke.sp.type)}` : '');
      const after = (e: DragEvent): boolean => e.clientY > row.getBoundingClientRect().top + row.offsetHeight / 2;
      const row = h(
        'div',
        {
          class: 'seq-row' + (app.sel.has(o.id) ? ' sel' : '') + (o.visible ? '' : ' off'),
          draggable: true,
          ondblclick: () => edit(o),
          ondragend: () => { this.dragId = null; },
          onclick: (e: MouseEvent) => {
            if (e.shiftKey && app.sel.size) {
              const ids = d.objects.map((x) => x.id);
              const last = ids.indexOf([...app.sel].pop()!);
              const [a, b] = [Math.min(last, idx), Math.max(last, idx)];
              app.select(ids.slice(a, b + 1), true);
            } else app.select([o.id], e.ctrlKey || e.metaKey);
          },
          ondragstart: (e: DragEvent) => {
            this.dragId = o.id;
            e.dataTransfer?.setData('text/plain', String(o.id));
          },
          ondragover: (e: DragEvent) => {
            e.preventDefault();
            row.classList.toggle('drop', !after(e));
            row.classList.toggle('drop-after', after(e));
          },
          ondragleave: () => row.classList.remove('drop', 'drop-after'),
          ondrop: (e: DragEvent) => {
            e.preventDefault();
            row.classList.remove('drop', 'drop-after');
            const id = this.dragId;
            this.dragId = null;
            if (id === null || id === o.id) return;
            app.edit((dd) => {
              const moving = app.sel.has(id) ? dd.objects.filter((x) => app.sel.has(x.id)) : dd.objects.filter((x) => x.id === id);
              if (moving.includes(o)) return;
              const rest = dd.objects.filter((x) => !moving.includes(x));
              rest.splice(rest.indexOf(o) + Number(after(e)), 0, ...moving);
              app.sel = new Set(moving.map((x) => x.id));
              dd.objects = rest;
            });
          },
        },
        h('span', { class: 'seq-n' }, idx + 1),
        layerPreview(d, o),
        h('span', { class: 'seq-name', title: o.name + ' · ' + detail }, o.name, o.group ? ` · group ${o.group}` : '', h('small', null, detail)),
        h('span', { class: 'seq-count' }, (counts.get(o.id) ?? 0).toLocaleString('en-US')),
        h('button', { class: 'btn sm', onclick: (e: Event) => { e.stopPropagation(); edit(o); } }, 'Edit'),
        h('button', { class: 'ico', title: o.visible ? 'Hide' : 'Show', onclick: (e: Event) => { e.stopPropagation(); app.edit(() => (o.visible = !o.visible)); } }, o.visible ? '👁' : '–'),
        h('button', { class: 'ico', title: o.locked ? 'Unlock' : 'Lock', onclick: (e: Event) => { e.stopPropagation(); app.edit(() => (o.locked = !o.locked)); } }, o.locked ? '🔒' : '·'),
      );
      list.appendChild(row);
    });
    if (!d.objects.length) list.appendChild(h('p', { class: 'hint' }, 'The design is empty. Objects appear here in stitching order; drag rows to resequence.'));
    this.body.append(list);
  }

  // --------------------------------------------------------------- colours
  private renderColors() {
    const app = this.app, d = app.design;
    const pal = palette(d);
    const used = new Set(d.objects.flatMap((o) => o.stroke ? [o.ci, o.stroke.ci] : [o.ci]));
    const rows = pal.map((c, i) => {
      const t = nearestThread(c);
      const picker = h('input', { type: 'color', value: c.toLowerCase(), title: 'Change this colour' });
      picker.addEventListener('click', (e) => e.stopPropagation());
      picker.addEventListener('change', () => app.edit((dd) => (palette(dd)[i] = picker.value.toUpperCase())));
      return h(
        'div',
        { class: 'thread-row' + (app.curColor === i ? ' sel' : ''), onclick: () => { app.curColor = i; if (app.sel.size) app.edit(() => app.selected().forEach((o) => (o.ci = i))); else app.emit('panel'); } },
        picker,
        h('span', { class: 'thread-name' }, h('b', null, `${i + 1}. ${t.name}`), h('small', null, `Janome ${t.code} · ${c}${used.has(i) ? '' : ' · unused'}`)),
        h('i', { class: 'swatch', style: { background: t.rgb }, title: `JEF thread: ${t.name}` }),
        h('button', { class: 'ico', title: 'Match this colour to the nearest Janome thread', onclick: (e: Event) => { e.stopPropagation(); app.edit((dd) => (palette(dd)[i] = t.rgb)); } }, '≈'),
      );
    });
    const chart = h(
      'div',
      { class: 'chart' },
      JANOME_THREADS.map((t) =>
        h('button', {
          class: 'chip',
          style: { background: t.rgb, color: luminance(t.rgb) > 0.6 ? '#000' : '#fff' },
          title: `${t.name} (${t.code}) — click to use`,
          onclick: () =>
            app.edit((dd) => {
              const ci = ensureColor(dd, t.rgb);
              app.curColor = ci;
              app.selected().forEach((o) => (o.ci = ci));
            }),
        }),
      ),
    );
    this.body.append(
      section(
        'Design colours',
        ...rows,
        h(
          'div',
          { class: 'toolbar-row' },
          button('+ Add colour', () => app.edit((dd) => { for (const cw of dd.colorways) cw.colors.push('#888888'); app.curColor = palette(dd).length - 1; }), 'sm'),
          button('Match all to Janome', () => app.edit((dd) => { const p = palette(dd); p.forEach((c, i) => (p[i] = nearestThread(c).rgb)); }), 'sm', 'Replace every colour with its nearest Janome thread'),
          button('Remove unused', () => app.edit((dd) => { cleanPalette(dd); app.curColor = 0; }), 'sm'),
        ),
        h('p', { class: 'hint' }, 'Click a colour to apply it to the selection. JEF files store Janome thread numbers, so each colour is exported as the thread shown on the right.'),
      ),
      section('Janome / Elna thread chart', chart),
      section(
        'Colourways',
        selectField('Active colourway', String(d.colorway), d.colorways.map((c, i) => [String(i), c.name] as [string, string]), (v) => app.edit((dd) => (dd.colorway = +v))),
        colorField('Fabric colour', d.colorways[d.colorway].fabric, (v) => app.edit((dd) => (dd.colorways[dd.colorway].fabric = v))),
        h(
          'div',
          { class: 'toolbar-row' },
          button('Duplicate', () => app.edit((dd) => { const c = dd.colorways[dd.colorway]; dd.colorways.push({ name: `Colourway ${dd.colorways.length + 1}`, colors: c.colors.slice(), fabric: c.fabric }); dd.colorway = dd.colorways.length - 1; }), 'sm'),
          button('Rename', () => {
            const input = h('input', { type: 'text', value: d.colorways[d.colorway].name });
            openDialog('Rename colourway', input, [
              { label: 'Cancel' },
              { label: 'Rename', primary: true, action: () => {
                if (!input.value.trim()) return false;
                app.edit((dd) => (dd.colorways[dd.colorway].name = input.value.trim()));
              } },
            ], 'narrow');
            input.select();
          }, 'sm'),
          button('Delete', () => d.colorways.length > 1 && app.edit((dd) => { dd.colorways.splice(dd.colorway, 1); dd.colorway = 0; }), 'sm'),
        ),
        h('p', { class: 'hint' }, 'A colourway is an alternative set of thread colours (and fabric) for the same design.'),
      ),
    );
  }

  // ------------------------------------------------------------------ info
  private renderInfo() {
    const app = this.app, d = app.design, s = app.plan.stats;
    const hoop = hoopSize(d);
    const fits = s.stitches === 0 || (s.x0 >= -hoop.w / 2 && s.x1 <= hoop.w / 2 && s.y0 >= -hoop.h / 2 && s.y1 <= hoop.h / 2);
    const row = (k: string, v: string | number) => h('tr', null, h('th', null, k), h('td', null, String(v)));
    const name = h('input', { type: 'text', value: d.name });
    name.addEventListener('change', () => app.edit((dd) => (dd.name = name.value || 'Untitled')));
    name.addEventListener('keydown', (e) => e.stopPropagation());
    const notes = h('textarea', { rows: 3, value: d.notes, placeholder: 'Notes (fabric, stabilizer, customer…)' });
    notes.addEventListener('change', () => app.edit((dd) => (dd.notes = notes.value)));
    notes.addEventListener('keydown', (e) => e.stopPropagation());
    this.body.append(
      section('Design', h('label', { class: 'field' }, h('span', null, 'Name'), h('div', { class: 'input' }, name)), notes),
      section(
        'Stitching details',
        h(
          'table',
          { class: 'info' },
          row('Stitches', s.stitches.toLocaleString('en-US')),
          row('Size', `${s.width.toFixed(1)} × ${s.height.toFixed(1)} mm`),
          row('Colour changes', s.colorChanges),
          row('Colours', app.plan.colors.length),
          row('Trims', s.trims),
          row('Stops', s.stops),
          row('Jumps', s.jumps),
          row('Top thread', `${(s.threadLen / 1000).toFixed(2)} m`),
          row('Bobbin thread', `${(s.bobbinLen / 1000).toFixed(2)} m`),
          row('Longest stitch', `${s.maxStitch.toFixed(1)} mm`),
          row('Shortest stitch', `${s.minStitch.toFixed(2)} mm`),
          row('Estimated time', s.stitches ? `${fmtTime(s.time)} @ ${d.settings.spm} spm` : '–'),
          row('Hoop', `${hoop.w} × ${hoop.h} mm`),
        ),
        fits ? h('p', { class: 'ok' }, 'The design fits inside the hoop.') : h('p', { class: 'warn' }, 'The design extends beyond the hoop! Move or resize it, or choose a larger hoop.'),
        s.stitches > 200000 ? h('p', { class: 'warn' }, 'More than 200,000 stitches: some machines cannot load designs this large.') : null,
      ),
      section(
        'Thread usage',
        h(
          'table',
          { class: 'info' },
          s.perColor.map((pc, i) => {
            const t = nearestThread(pc.color);
            return h('tr', null, h('th', null, h('i', { class: 'swatch', style: { background: pc.color } }), ` ${i + 1}. ${t.name} (${t.code})`), h('td', null, `${pc.stitches.toLocaleString('en-US')} st · ${(pc.length / 1000).toFixed(2)} m`));
          }),
        ),
      ),
    );
  }
}
