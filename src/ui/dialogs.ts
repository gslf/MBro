// Modal dialogs: auto-digitize / vectorize, export, layout tools, settings, worksheet.

import { Path, segmentBezier } from '../core/geom';
import { FABRICS, FILL_TYPES, HOOPS, OUTLINE_TYPES, STITCH_LABELS, StitchType, StrokeChoice, isRun, clone, ensureColor, hoopSize, palette } from '../core/model';
import {
  TRACE_OBJECT_DEFAULTS,
  TraceToObjectsOptions,
  applyFabricToAll,
  arrayCopy,
  circleCopy,
  colorBlend,
  createOffsets,
  fillHoles,
  mirrorCopy,
  processDensity,
  regenerateText,
  removeOverlaps,
  selectionBBox,
  traceToObjects,
  transformObjects,
} from '../core/ops';
import { JEF_HOOPS, jefPalette, rotatePlan, writeDst, writeExp, writeJef } from '../core/io/stitchfile';
import { StitchCache, buildPlan } from '../core/stitch/plan';
import { loadFont } from '../core/text';
import { nearestThread, threadByIndex } from '../core/threads';
import { linkBorders } from '../core/vectorize/borders';
import { RawImage, TraceResult, VECTORIZE_DEFAULTS, VectorizeParams, vectorize } from '../core/vectorize/trace';
import { matTranslate } from '../core/geom';
import { App } from './app';
import { button, checkField, clear, colorField, download, fmtTime, h, numField, rangeField, section, selectField } from './dom';
import { View } from './view';

interface DialogButton {
  label: string;
  primary?: boolean;
  /** Return false to keep the dialog open. */
  action?: () => boolean | void | Promise<boolean | void>;
}

export function openDialog(title: string, body: HTMLElement, buttons: DialogButton[], cls = '') {
  const back = h('div', { class: 'modal-back' });
  const close = () => {
    back.remove();
    document.removeEventListener('keydown', onKey, true);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      close();
    }
  };
  document.addEventListener('keydown', onKey, true);
  const el = h(
    'div',
    { class: 'modal ' + cls, role: 'dialog' },
    h('header', null, h('h3', null, title), h('button', { class: 'ico', onclick: close, title: 'Close' }, '✕')),
    h('div', { class: 'modal-body' }, body),
    h(
      'footer',
      null,
      buttons.map((b) =>
        button(
          b.label,
          async () => {
            const r = b.action ? await b.action() : undefined;
            if (r !== false) close();
          },
          b.primary ? 'primary' : '',
        ),
      ),
    ),
  );
  back.appendChild(el);
  back.addEventListener('mousedown', (e) => e.target === back && close());
  document.body.appendChild(back);
  const primary = el.querySelector<HTMLButtonElement>('footer .primary');
  return { close, el, enablePrimary(enabled: boolean) { if (primary) primary.disabled = !enabled; } };
}

export function message(title: string, text: string) {
  openDialog(title, h('p', { class: 'msg' }, text), [{ label: 'OK', primary: true }], 'narrow');
}

// ---------------------------------------------------------------------------
// Auto-digitize / vectorize
// ---------------------------------------------------------------------------
const PRESETS: Record<string, { label: string; p: Partial<VectorizeParams>; o: Partial<TraceToObjectsOptions> }> = {
  logo: { label: 'Logo / clipart', p: {}, o: {} },
  detail: { label: 'Detailed illustration', p: { mode: 'color', colors: 12, blur: 0, modeFilter: 0, despeckle: 10, simplify: 0.6, smoothIter: 1, minArea: 0.6, mergeDist: 14, maxSize: 900 }, o: { satinBelow: 4 } },
  photo: { label: 'Photo (posterize)', p: { mode: 'color', colors: 8, blur: 3, modeFilter: 3, despeckle: 120, simplify: 1.6, smoothIter: 2, minArea: 6, background: 'none', layering: 'stacked', overlap: 0 }, o: { satinBelow: 0, angleMode: 'alternate' } },
  line: { label: 'Line art / silhouette', p: { mode: 'bw', threshold: 128, lineMaxMm: 5, blur: 0, modeFilter: 0, despeckle: 5, simplify: 0.8, smoothIter: 1, background: 'none' }, o: { satinBelow: 5 } },
  gray: { label: 'Greyscale shading', p: { mode: 'gray', colors: 4, blur: 2, modeFilter: 2, despeckle: 60, simplify: 1.2, background: 'none', layering: 'stacked', overlap: 0 }, o: { satinBelow: 0, angleMode: 'fixed' } },
};

function drawPath(ctx: CanvasRenderingContext2D, p: Path) {
  const n = p.nodes.length;
  ctx.moveTo(p.nodes[0].x, p.nodes[0].y);
  for (let i = 0; i < (p.closed ? n : n - 1); i++) {
    const b = segmentBezier(p, i);
    const q = p.nodes[(i + 1) % n];
    if (b) ctx.bezierCurveTo(b[1].x, b[1].y, b[2].x, b[2].y, b[3].x, b[3].y);
    else ctx.lineTo(q.x, q.y);
  }
  if (p.closed) ctx.closePath();
}

export function vectorizeDialog(app: App, view: View, img: HTMLImageElement, dataUrl: string) {
  const p: VectorizeParams = { ...VECTORIZE_DEFAULTS };
  const o: TraceToObjectsOptions & { artwork: boolean; backdrop: boolean } = { ...TRACE_OBJECT_DEFAULTS, artwork: false, backdrop: true };
  const hoop = hoopSize(app.design);
  const aspect = img.naturalHeight / img.naturalWidth;
  p.widthMm = Math.round(Math.min(hoop.w * 0.85, (hoop.h * 0.85) / aspect));
  let result: TraceResult | null = null;
  let attach = true;
  let elapsed = 0;
  const thread = (color: string) => o.matchThreads && !o.artwork ? nearestThread(color).rgb : color;
  let preset = 'logo';
  let mode: 'vectors' | 'reduced' | 'original' | 'nodes' = 'vectors';
  const omitted = new Set<string>();
  let timer = 0;

  const canvas = h('canvas', { class: 'trace-canvas' });
  const stats = h('div', { class: 'trace-stats' });
  const layerBox = h('div', { class: 'chips wrap' });
  const controls = h('div', { class: 'trace-controls' });

  const raw = (): RawImage => {
    const s = Math.min(1, p.maxSize / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(8, Math.round(img.naturalWidth * s)), hh = Math.max(8, Math.round(img.naturalHeight * s));
    const c = document.createElement('canvas');
    c.width = w;
    c.height = hh;
    const cx = c.getContext('2d', { willReadFrequently: true })!;
    cx.imageSmoothingQuality = 'high';
    cx.drawImage(img, 0, 0, w, hh);
    return cx.getImageData(0, 0, w, hh);
  };

  const visibleLayers = (r: TraceResult) => {
    const layers = r.layers.filter((l) => !omitted.has(l.color));
    return attach && !o.artwork ? linkBorders(layers, r.scale, p.overlap) : layers;
  };
  const paint = () => {
    const r = result;
    const layers = r ? visibleLayers(r) : [];
    if (r) {
      const shapes = layers.flatMap((l) => l.shapes);
      const lines = shapes.filter((s) => s.lineWidth !== undefined).length;
      const borders = shapes.filter((s) => s.border).length;
      const nodes = shapes.reduce((total, shape) => total + shape.paths.reduce((n, path) => n + path.nodes.length, 0), 0);
      const colours = r.layers.filter((l) => !omitted.has(l.color)).length;
      const count = (n: number, label: string) => `${n} ${label}${n === 1 ? '' : 's'}`;
      stats.textContent = [count(colours, 'colour'), count(shapes.length - lines, 'shape'), count(lines, 'line'),
        ...(borders ? [count(borders, 'linked border')] : []), count(nodes, 'node'), `${p.widthMm} × ${(p.widthMm * aspect).toFixed(0)} mm`, `${elapsed} ms`].join(' · ');
    }
    const box = canvas.parentElement!.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const cw = Math.max(200, box.width - 2), ch = Math.max(200, box.height - 2);
    canvas.width = cw * dpr;
    canvas.height = ch * dpr;
    canvas.style.width = cw + 'px';
    canvas.style.height = ch + 'px';
    const ctx = canvas.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cw, ch);
    const k = Math.min((cw - 16) / img.naturalWidth, (ch - 16) / img.naturalHeight);
    const iw = img.naturalWidth * k, ih = img.naturalHeight * k;
    const x0 = (cw - iw) / 2, y0 = (ch - ih) / 2;
    // checkerboard
    ctx.fillStyle = '#fff';
    ctx.fillRect(x0, y0, iw, ih);
    ctx.fillStyle = '#e6e6e6';
    for (let y = 0; y < ih; y += 10) for (let x = (y / 10) % 2 ? 10 : 0; x < iw; x += 20) ctx.fillRect(x0 + x, y0 + y, Math.min(10, iw - x), Math.min(10, ih - y));
    if (mode === 'original' || !r) {
      ctx.drawImage(img, x0, y0, iw, ih);
      return;
    }
    if (mode === 'reduced') {
      const t = document.createElement('canvas');
      t.width = r.preview.width;
      t.height = r.preview.height;
      t.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(r.preview.data), r.preview.width, r.preview.height), 0, 0);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(t, x0, y0, iw, ih);
      ctx.imageSmoothingEnabled = true;
      return;
    }
    // vectors in mm, centred on the origin
    const s = iw / p.widthMm;
    ctx.save();
    ctx.translate(x0 + iw / 2, y0 + ih / 2);
    ctx.scale(s, s);
    for (const layer of layers) {
      ctx.fillStyle = thread(layer.color);
      for (const sh of layer.shapes) {
        ctx.beginPath();
        for (const pa of sh.paths) drawPath(ctx, pa);
        if (sh.lineWidth === undefined) ctx.fill('evenodd');
        const border = o.outline === 'none' ? sh.border : undefined;
        if (sh.lineWidth !== undefined || border || (!o.artwork && o.outline !== 'none')) {
          ctx.lineWidth = sh.lineWidth ?? border?.width ?? o.outlineWidth;
          ctx.lineCap = ctx.lineJoin = 'round';
          ctx.strokeStyle = border ? thread(border.color) : sh.lineWidth !== undefined || o.outlineColor === 'same' ? ctx.fillStyle : o.outlineColor;
          ctx.stroke();
        }
        if (mode === 'nodes') {
          ctx.lineWidth = 0.8 / s;
          ctx.strokeStyle = '#000';
          ctx.stroke();
        }
      }
    }
    if (mode === 'nodes') {
      for (const layer of layers) {
        for (const sh of layer.shapes) for (const pa of sh.paths) for (const n of pa.nodes) {
          ctx.fillStyle = n.c ? '#0ea5e9' : '#f59e0b';
          ctx.fillRect(n.x - 1.5 / s, n.y - 1.5 / s, 3 / s, 3 / s);
        }
      }
    }
    ctx.restore();
  };

  const run = () => {
    clearTimeout(timer);
    result = null;
    dialog.enablePrimary(false);
    stats.textContent = 'Tracing…';
    timer = window.setTimeout(() => {
      if (!canvas.isConnected) return;
      const t0 = performance.now();
      try {
        result = vectorize(raw(), p);
      } catch (err) {
        stats.textContent = 'Tracing failed: ' + (err as Error).message;
        return;
      }
      const r = result;
      const updateAction = () => dialog.enablePrimary(result === r && r.layers.some((l) => !omitted.has(l.color)));
      updateAction();
      elapsed = Math.round(performance.now() - t0);
      clear(layerBox);
      for (const l of r.layers) {
        const t = nearestThread(l.color);
        const chip = h('button', {
          class: 'chip big' + (omitted.has(l.color) ? ' off' : ''),
          style: { background: l.color },
          title: `${l.color} → ${t.name} (${t.code}), ${l.shapes.length} layers. Click to omit / include this colour.`,
          onclick: () => {
            if (omitted.has(l.color)) omitted.delete(l.color);
            else omitted.add(l.color);
            chip.classList.toggle('off');
            updateAction();
            paint();
          },
        });
        layerBox.appendChild(chip);
      }
      paint();
    }, 180);
  };

  const build = () => {
    clear(controls);
    const set = <K extends keyof VectorizeParams>(k: K) => (v: VectorizeParams[K]) => {
      p[k] = v;
      run();
    };
    const setR = <K extends keyof VectorizeParams>(k: K) => (v: VectorizeParams[K]) => {
      p[k] = v;
      build();
      run();
    };
    controls.append(
      section(
        'Preset',
        selectField('Start from', preset, Object.entries(PRESETS).map(([k, v]) => [k, v.label] as [string, string]), (k) => {
          preset = k;
          Object.assign(p, VECTORIZE_DEFAULTS, { widthMm: p.widthMm }, PRESETS[k].p);
          Object.assign(o, TRACE_OBJECT_DEFAULTS, PRESETS[k].o);
          build();
          run();
        }),
      ),
      section(
        'Shapes & lines',
        p.layering === 'cutout' ? rangeField('Trace lines up to', p.lineMaxMm, setR('lineMaxMm'), { min: 0, max: 12, step: 0.1, unit: ' mm', live: false }) : null,
        p.layering === 'cutout' && p.lineMaxMm > 0 && !o.artwork ?
          selectField('Line stitch', o.lineStitch, (['auto', ...OUTLINE_TYPES] as StrokeChoice[]).map((t) => [t, t === 'auto' ? 'Auto by width' : STITCH_LABELS[t as StitchType]] as [StrokeChoice, string]), (v) => { o.lineStitch = v; }) : null,
        p.layering === 'cutout' && p.lineMaxMm > 0 && !o.artwork ?
          checkField('Link matching borders to shapes', attach, (v) => { attach = v; paint(); }, 'A closed line matching a solid fill becomes its editable stroke. Turn off to keep separate lines.') : null,
        h('p', { class: 'hint' }, p.layering === 'cutout' ? 'Thin strokes become editable centrelines. Set to 0 for shapes only. Each region and line gets its own layer.' : 'Stacked artwork uses fills only. Choose Cut-out under Layout to detect lines.'),
      ),
      section(
        'Image preparation',
        rangeField('Working resolution', p.maxSize, set('maxSize'), { min: 150, max: 1600, step: 50, unit: ' px', live: false, title: 'The image is resampled so its longest side has this many pixels. Higher = more detail, slower.' }),
        rangeField('Brightness', p.brightness, set('brightness'), { min: -100, max: 100, step: 1 }),
        rangeField('Contrast', p.contrast, set('contrast'), { min: -100, max: 100, step: 1 }),
        rangeField('Gamma', p.gamma, set('gamma'), { min: 0.2, max: 3, step: 0.05 }),
        rangeField('Saturation', p.saturation, set('saturation'), { min: -100, max: 100, step: 1 }),
        rangeField('Blur (noise reduction)', p.blur, set('blur'), { min: 0, max: 8, step: 1, unit: ' px' }),
      ),
      section(
        'Colour reduction',
        selectField('Mode', p.mode, [['color', 'Colours'], ['gray', 'Grey levels'], ['bw', 'Black & white (threshold)']], setR('mode')),
        p.mode !== 'bw' ? rangeField(p.mode === 'gray' ? 'Grey levels' : 'Number of colours', p.colors, set('colors'), { min: 2, max: 32, step: 1 }) : null,
        p.mode === 'bw' ? rangeField('Threshold', p.threshold, set('threshold'), { min: 1, max: 254, step: 1 }) : null,
        p.mode === 'bw' ? checkField('Invert (trace the light areas)', p.invert, set('invert')) : null,
        p.mode !== 'bw' ? selectField('Quantizer', p.quantizer, [['kmeans', 'K-means (accurate)'], ['median', 'Median cut (fast)']], set('quantizer')) : null,
        p.mode !== 'bw' && p.quantizer === 'kmeans' ? rangeField('K-means iterations', p.kmeansIter, set('kmeansIter'), { min: 1, max: 30, step: 1 }) : null,
        p.mode !== 'bw' ? checkField('Ignore anti-aliased edges when picking colours', p.edgeAware, set('edgeAware'), 'Prevents pale halo colours around shapes from taking up palette entries.') : null,
        p.mode !== 'bw' ? rangeField('Merge similar colours', p.mergeDist, set('mergeDist'), { min: 0, max: 120, step: 1, title: 'Colours closer than this distance are merged into one.' }) : null,
      ),
      section(
        'Background',
        selectField('Remove background', p.background, [['auto', 'Automatic (border colour)'], ['white', 'White'], ['color', 'Chosen colour'], ['none', 'Keep everything']], setR('background')),
        p.background === 'color' ? colorField('Background colour', p.bgColor, set('bgColor')) : null,
        p.background !== 'none' ? rangeField('Tolerance', p.bgTolerance, set('bgTolerance'), { min: 0, max: 128, step: 1 }) : null,
        p.background !== 'none' ? checkField('Only remove background connected to the border', p.bgFlood, set('bgFlood'), 'When off, every pixel of the background colour is removed, including enclosed areas.') : null,
        rangeField('Transparency threshold', p.alphaThreshold, set('alphaThreshold'), { min: 1, max: 255, step: 1, title: 'Pixels more transparent than this are treated as background.' }),
      ),
      section(
        'Clean-up',
        rangeField('Region smoothing passes', p.modeFilter, set('modeFilter'), { min: 0, max: 6, step: 1, title: 'Majority filter that removes pixel noise between colour regions.' }),
        rangeField('Despeckle', p.despeckle, set('despeckle'), { min: 0, max: 600, step: 5, unit: ' px', title: 'Colour islands smaller than this are absorbed by their neighbours.' }),
        rangeField('Minimum shape area', p.minArea, set('minArea'), { min: 0, max: 40, step: 0.1, unit: ' mm²' }),
        rangeField('Minimum hole area', p.minHole, set('minHole'), { min: 0, max: 40, step: 0.1, unit: ' mm²' }),
      ),
      section(
        'Curve fitting',
        rangeField('Simplification', p.simplify, set('simplify'), { min: 0.2, max: 6, step: 0.1, unit: ' px', title: 'Maximum deviation allowed when reducing nodes. Higher = fewer nodes, less detail.' }),
        rangeField('Smoothing passes', p.smoothIter, set('smoothIter'), { min: 0, max: 3, step: 1, title: 'Corner-cutting passes that round off pixel stair steps.' }),
        checkField('Fit curves (smooth nodes)', p.curves, setR('curves')),
        p.curves ? rangeField('Corner threshold', p.cornerAngle, set('cornerAngle'), { min: 10, max: 150, step: 1, unit: '°', title: 'Direction changes sharper than this stay as corner nodes.' }) : null,
      ),
      section(
        'Layout',
        numField('Width', p.widthMm, (v) => {
          p.widthMm = v;
          run();
        }, { min: 5, max: 400, step: 1, unit: 'mm', title: `Height follows the image proportions. Hoop: ${hoop.w} × ${hoop.h} mm.` }),
        selectField('Layering', p.layering, [['cutout', 'Cut-out (regions side by side)'], ['stacked', 'Stacked (larger regions run underneath)']], setR('layering'), 'Stacked avoids gaps but adds stitches under the top layers.'),
        rangeField('Overlap between regions', p.overlap, set('overlap'), { min: -0.5, max: 1.5, step: 0.05, unit: ' mm', title: 'Grows every shape slightly so neighbouring regions overlap instead of leaving gaps.' }),
        selectField('Stitching order', p.order, [['area', 'Largest colour first'], ['luminance', 'Light to dark'], ['palette', 'As quantized']], set('order')),
      ),
      section(
        'Result',
        checkField('Create artwork only (vectors, no stitches)', o.artwork, (v) => {
          o.artwork = v;
          build();
          paint();
        }),
        !o.artwork ? selectField('Fill stitch', o.fill, FILL_TYPES.map((t) => [t, STITCH_LABELS[t]] as [StitchType, string]), (v) => (o.fill = v)) : null,
        !o.artwork ? numField('Satin for details narrower than', o.satinBelow, (v) => (o.satinBelow = v), { min: 0, max: 12, step: 0.5, unit: 'mm', title: 'Thin regions are stitched as satin. 0 = always use the fill stitch.' }) : null,
        !o.artwork ? selectField('Stitch angles', o.angleMode, [['auto', 'Automatic (by shape direction)'], ['alternate', 'Alternate ±90°'], ['fixed', 'Same angle everywhere']], (v) => { o.angleMode = v; build(); }) : null,
        !o.artwork && o.angleMode !== 'auto' ? numField('Angle', o.angle, (v) => (o.angle = v), { min: 0, max: 180, step: 5, unit: '°' }) : null,
        !o.artwork ? selectField('Shape outline', o.outline, (['none', ...OUTLINE_TYPES] as const).map((t) => [t, t === 'none' ? 'No added outline' : STITCH_LABELS[t]] as [typeof o.outline, string]), (v) => {
          o.outline = v;
          o.outlineWidth = isRun(v) ? 0.4 : 1.5;
          build();
          paint();
        }) : null,
        !o.artwork && o.outline !== 'none' ? numField('Outline width', o.outlineWidth, (v) => { o.outlineWidth = v; paint(); }, { min: 0.4, max: 12, step: 0.1, unit: 'mm' }) : null,
        !o.artwork && o.outline !== 'none' ? selectField('Outline colour', o.outlineColor === 'same' ? 'same' : 'custom', [['same', 'Same as the region'], ['custom', 'Custom']], (v) => { o.outlineColor = v === 'same' ? 'same' : '#000000'; build(); paint(); }) : null,
        !o.artwork && o.outline !== 'none' && o.outlineColor !== 'same' ? colorField('Outline thread', o.outlineColor, (v) => { o.outlineColor = v; paint(); }) : null,
        !o.artwork ? checkField('Match colours to Janome threads', o.matchThreads, (v) => { o.matchThreads = v; paint(); }) : null,
        checkField('Keep the image as a dimmed backdrop', o.backdrop, (v) => (o.backdrop = v)),
      ),
    );
  };

  const modeBar = h(
    'div',
    { class: 'seg' },
    (['vectors', 'nodes', 'reduced', 'original'] as const).map((m) => {
      const b = h('button', { class: m === mode ? 'active' : '', onclick: () => { mode = m; modeBar.querySelectorAll('button').forEach((x) => x.classList.remove('active')); b.classList.add('active'); paint(); } }, { vectors: 'Vectors', nodes: 'Outlines + nodes', reduced: 'Reduced colours', original: 'Original' }[m]);
      return b;
    }),
  );
  const body = h('div', { class: 'trace' }, controls, h('div', { class: 'trace-right' }, modeBar, h('div', { class: 'trace-view' }, canvas), h('div', { class: 'trace-foot' }, stats, layerBox, h('small', null, 'Click a colour to leave it out.'))));
  build();
  const dialog = openDialog(
    'Auto-digitize / vectorize image',
    body,
    [
      { label: 'Cancel' },
      {
        label: 'Create objects',
        primary: true,
        action: () => {
          if (!result) return false;
          const r: TraceResult = { ...result, layers: visibleLayers(result) };
          app.edit((d) => {
            const objs = traceToObjects(d, r, o.artwork ? { ...o, fill: 'none', outline: 'none', lineStitch: 'none', matchThreads: false, satinBelow: 0 } : o);
            if (o.backdrop) d.bg = { src: dataUrl, x: -p.widthMm / 2, y: (-p.widthMm * aspect) / 2, w: p.widthMm, h: p.widthMm * aspect, opacity: 0.35, visible: true, locked: true };
            app.selectImported(objs);
          });
          view.fitDesign();
        },
      },
    ],
    'wide',
  );
  run();
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------
export function exportDialog(app: App, view: View, initial: 'jef' | 'dst' | 'exp' = 'jef') {
  const d = app.design, full = app.currentPlan();
  if (!full.stats.stitches) {
    message('Nothing to export', 'The design has no stitches yet. Digitize some objects first.');
    return;
  }
  let format = initial;
  let name = (d.name || 'DESIGN').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 8).toUpperCase().replace(/[^A-Z0-9]/g, '') || 'DESIGN';
  let trims = true, trimCount = 3, center = true, alsoProject = false;
  const selected = new Set(app.sel);
  let plan = full;
  let subset: typeof full | undefined;
  const hoop = d.hoop; // the machine always sees the hoop in its native orientation
  const fitsAs = (w: number, hh: number) => w <= hoop.w && hh <= hoop.h;
  // Janome / Elna machines do not rotate designs to suit the hoop: do it in the file
  const autoRotate = (s: typeof full.stats) => d.hoopRotated || (!fitsAs(s.width, s.height) && fitsAs(s.height, s.width));
  let rotate = autoRotate(plan.stats);
  const body = h('div');
  const render = () => {
    clear(body);
    const warn: string[] = [];
    const s = plan.stats;
    dialog.enablePrimary(s.stitches > 0);
    const cx = center ? 0 : (s.x0 + s.x1) / 2, cy = center ? 0 : (s.y0 + s.y1) / 2;
    const dw = rotate ? s.height : s.width, dh = rotate ? s.width : s.height;
    const requiredW = dw + 2 * Math.abs(rotate ? cy : cx), requiredH = dh + 2 * Math.abs(rotate ? cx : cy);
    if (!s.stitches) warn.push('The selected objects have no visible stitches. Choose the whole design to export.');
    if (!fitsAs(dw, dh)) warn.push(`The design (${dw.toFixed(1)} × ${dh.toFixed(1)} mm as exported) is larger than the hoop (${hoop.w} × ${hoop.h} mm). Use Production ▸ Multi-hooping to split it.`);
    else if (!fitsAs(requiredW, requiredH)) warn.push('The design is off-centre and crosses the hoop edge.');
    if (format === 'jef' && !JEF_HOOPS.some((x) => requiredW <= x.w && requiredH <= x.h)) warn.push('The exported stitches cross the largest JEF hoop (200 × 200 mm). Centre the design or use Multi-hooping.');
    if (format === 'jef' && s.stitches > 100000) warn.push(`${s.stitches.toLocaleString('en-US')} stitches: other JEF software caps files at 100,000 stitches and some machines refuse bigger ones.`);
    if (format === 'jef' && s.colorChanges + s.stops > 254) warn.push('More than 254 thread changes / stops: too many for a JEF file.');
    const nameWarning = h('p', { class: 'warn' }, 'Use up to 8 capital letters or digits for Janome / Elna machines.');
    const checkName = () => { nameWarning.hidden = format !== 'jef' || /^[A-Z0-9]{1,8}$/.test(name); };
    checkName();
    const threads = jefPalette(plan.colors).map((i) => threadByIndex(i)!);
    const input = h('input', { type: 'text', value: name, maxLength: 24 });
    input.addEventListener('input', () => { name = input.value; checkName(); });
    input.addEventListener('keydown', (e) => e.stopPropagation());
    const items: (HTMLElement | null)[] = [
      selectField('Format', format, [['jef', 'Janome / Elna (.jef)'], ['dst', 'Tajima (.dst)'], ['exp', 'Melco / Bernina (.exp)']], (v) => {
        format = v;
        render();
      }),
      h('label', { class: 'field' }, h('span', null, 'File name'), h('div', { class: 'input' }, input, h('em', null, '.' + format))),
      nameWarning,
      selected.size ? checkField('Export selected objects only', plan !== full, (v) => {
        plan = v ? (subset ??= buildPlan(d, new StitchCache(), selected)) : full;
        rotate = autoRotate(plan.stats);
        render();
      }, 'Recalculate the stitch sequence and thread list for the visible selection.') : null,
      checkField('Rotate 90° for the hoop', rotate, (v) => { rotate = v; render(); }, 'Janome / Elna machines never rotate a design: a landscape design for a portrait hoop must be turned in the file. Switched on automatically when the hoop is rotated in Design settings or the design only fits turned.'),
      checkField('Centre design in hoop', center, (v) => { center = v; render(); }, 'Recommended: the machine places the design centre at the hoop centre.'),
      format === 'jef' ? checkField('Write trim commands', trims, (v) => { trims = v; render(); }, 'Trims are written as zero-length jumps, which Janome/Elna machines with a thread cutter interpret as a cut.') : null,
      format === 'jef' && trims ? numField('Jumps per trim', trimCount, (v) => (trimCount = Math.round(v)), { min: 1, max: 5, step: 1 }) : null,
      h(
        'table',
        { class: 'info' },
        h('tr', null, h('th', null, 'Stitches'), h('td', null, s.stitches.toLocaleString('en-US'))),
        h('tr', null, h('th', null, 'Export size'), h('td', null, `${dw.toFixed(1)} × ${dh.toFixed(1)} mm`)),
        h('tr', null, h('th', null, 'Colour changes'), h('td', null, String(s.colorChanges))),
        h('tr', null, h('th', null, 'Stops'), h('td', null, String(s.stops))),
        h('tr', null, h('th', null, 'Estimated time'), h('td', null, fmtTime(s.time))),
      ),
      format === 'jef'
        ? h('div', { class: 'thread-list' }, h('b', null, 'Thread sequence written to the file'), threads.map((t, i) => h('div', null, h('i', { class: 'swatch', style: { background: t.rgb } }), ` ${i + 1}. ${t.name} — Janome ${t.code}`)))
        : h('p', { class: 'hint' }, 'DST and EXP files do not store thread colours; use the worksheet for the colour sequence.'),
      checkField('Also save the full project (.mbro)', alsoProject, (v) => (alsoProject = v), 'A stitch file cannot be edited like the project. Keep the .mbro as your master copy.'),
      ...warn.map((w) => h('p', { class: 'warn' }, w)),
      format === 'jef' ? h('p', { class: 'hint' }, 'Copy the file to a FAT32 USB stick, into the EMB/Embf folder that the machine creates when it formats or first reads the stick. Short, plain file names (letters and digits) are the safest.') : null,
    ];
    body.append(...(items.filter(Boolean) as HTMLElement[]));
  };
  const dialog = openDialog(
    'Export machine file',
    body,
    [
      { label: 'Cancel' },
      {
        label: 'Export',
        primary: true,
        action: async () => {
          if (!plan.stats.stitches) return false;
          const file = (name.trim() || 'DESIGN') + '.' + format;
          const pl = rotate ? rotatePlan(plan) : plan;
          const bytes = format === 'jef' ? writeJef(pl, { trims, trimCount, center, hoop }) : format === 'dst' ? writeDst(pl, name, center) : writeExp(pl, center);
          if (!await download(file, bytes as BlobPart)) return false;
          app.setStatus(`Exported ${file} (${bytes.length.toLocaleString('en-US')} bytes).`);
          if (alsoProject) await download(`${d.name || 'design'}.mbro`, JSON.stringify(d), 'application/json');
        },
      },
    ],
    'narrow',
  );
  render();
  void view;
}

// ---------------------------------------------------------------------------
// Design settings (hoop, fabric, stitch quality)
// ---------------------------------------------------------------------------
export function settingsDialog(app: App, view: View) {
  const d = clone({ hoop: app.design.hoop, rot: app.design.hoopRotated, s: app.design.settings });
  let applyFabric = false;
  const body = h('div');
  const render = () => {
    clear(body);
    const fab = FABRICS.find((f) => f.id === d.s.fabric);
    body.append(
      section(
        'Hoop',
        selectField('Hoop', d.hoop.id, HOOPS.map((x) => [x.id, x.name] as [string, string]), (v) => {
          const hp = HOOPS.find((x) => x.id === v)!;
          d.hoop = v === 'custom' ? { ...hp, w: d.hoop.w, h: d.hoop.h } : { ...hp };
          render();
        }),
        d.hoop.id === 'custom' ? h('div', { class: 'grid2' }, numField('Width', d.hoop.w, (v) => (d.hoop.w = v), { min: 20, max: 500, step: 1, unit: 'mm' }), numField('Height', d.hoop.h, (v) => (d.hoop.h = v), { min: 20, max: 500, step: 1, unit: 'mm' })) : null,
        checkField('Rotate hoop 90°', d.rot, (v) => (d.rot = v)),
        h('p', { class: 'hint' }, 'JEF files identify these hoops: 50×50, 110×110, 126×110, 140×200 and 200×200 mm. Larger hoops are written with the closest standard code.'),
      ),
      section(
        'Fabric (auto fabric)',
        selectField('Fabric', d.s.fabric, FABRICS.map((f) => [f.id, f.name] as [string, string]), (v) => { d.s.fabric = v; render(); }),
        fab ? h('p', { class: 'hint' }, `Pull compensation ${fab.pullComp} mm · density ×${fab.spacingScale} · ${fab.note}`) : null,
        checkField('Re-apply fabric settings to existing objects', applyFabric, (v) => (applyFabric = v)),
      ),
      section(
        'Stitch quality',
        numField('Trim connectors longer than', d.s.trimDist, (v) => (d.s.trimDist = v), { min: 0.5, max: 30, step: 0.5, unit: 'mm', title: 'Shorter connectors are sewn as ordinary travel stitches.' }),
        numField('Small stitch filter', d.s.minStitch, (v) => (d.s.minStitch = v), { min: 0, max: 1.5, step: 0.05, unit: 'mm', title: 'Stitches shorter than this are removed.' }),
        numField('Maximum stitch length', d.s.maxStitch, (v) => (d.s.maxStitch = v), { min: 3, max: 12.7, step: 0.1, unit: 'mm', title: 'Longer stitches are split. JEF allows at most 12.7 mm.' }),
        numField('Tie stitch length', d.s.tieLen, (v) => (d.s.tieLen = v), { min: 0.3, max: 1.5, step: 0.1, unit: 'mm' }),
      ),
      section(
        'Time estimate',
        numField('Machine speed', d.s.spm, (v) => (d.s.spm = v), { min: 100, max: 1200, step: 50, unit: 'spm' }),
        numField('Per colour change', d.s.colorChangeSec, (v) => (d.s.colorChangeSec = v), { min: 0, max: 300, step: 5, unit: 's' }),
        numField('Per trim', d.s.trimSec, (v) => (d.s.trimSec = v), { min: 0, max: 30, step: 1, unit: 's' }),
      ),
    );
  };
  render();
  openDialog('Design settings', body, [
    { label: 'Cancel' },
    {
      label: 'Apply',
      primary: true,
      action: () => {
        app.edit((dd) => {
          dd.hoop = d.hoop;
          dd.hoopRotated = d.rot;
          dd.settings = d.s;
          if (applyFabric) applyFabricToAll(dd);
        });
        view.fitHoop();
      },
    },
  ], 'narrow');
}

// ---------------------------------------------------------------------------
// Small form dialogs for layout / shaping tools
// ---------------------------------------------------------------------------
function needSelection(app: App, min = 1): boolean {
  if (app.sel.size >= min) return true;
  message('Selection needed', min > 1 ? `Select at least ${min} objects first.` : 'Select one or more objects first.');
  return false;
}

export function arrayDialog(app: App) {
  if (!needSelection(app)) return;
  const v = { cols: 3, rows: 1, gx: 5, gy: 5 };
  openDialog('Copy array', h('div', null, h('div', { class: 'grid2' }, numField('Columns', v.cols, (x) => (v.cols = Math.round(x)), { min: 1, max: 30, step: 1 }), numField('Rows', v.rows, (x) => (v.rows = Math.round(x)), { min: 1, max: 30, step: 1 }), numField('Column gap', v.gx, (x) => (v.gx = x), { step: 1, unit: 'mm' }), numField('Row gap', v.gy, (x) => (v.gy = x), { step: 1, unit: 'mm' })), h('p', { class: 'hint' }, 'Copies are added to the end of the stitching sequence.')), [{ label: 'Cancel' }, { label: 'Create', primary: true, action: () => app.edit((d) => { const c = arrayCopy(d, app.selected(), v.cols, v.rows, v.gx, v.gy); for (const o of c) app.sel.add(o.id); }) }], 'narrow');
}

export function circleDialog(app: App) {
  if (!needSelection(app)) return;
  const v = { n: 6, cx: 0, cy: 0, mirror: false };
  openDialog('Circle layout (wreath)', h('div', null, numField('Number of copies (total)', v.n, (x) => (v.n = Math.round(x)), { min: 2, max: 100, step: 1 }), h('div', { class: 'grid2' }, numField('Centre X', v.cx, (x) => (v.cx = x), { step: 1, unit: 'mm' }), numField('Centre Y', v.cy, (x) => (v.cy = x), { step: 1, unit: 'mm' })), checkField('Mirror every other copy (kaleidoscope)', v.mirror, (x) => (v.mirror = x)), h('p', { class: 'hint' }, 'The selection is repeated around the centre point. (0, 0) is the hoop centre.')), [{ label: 'Cancel' }, { label: 'Create', primary: true, action: () => app.edit((d) => { const c = circleCopy(d, app.selected(), v.n, v.cx, v.cy, v.mirror); for (const o of c) app.sel.add(o.id); }) }], 'narrow');
}

export function mirrorCopyDialog(app: App) {
  if (!needSelection(app)) return;
  const b = selectionBBox(app.selected());
  const v = { mode: 'h' as 'h' | 'v' | 'both', axis: 'edge' as 'edge' | 'hoop' };
  openDialog('Mirror-copy', h('div', null, selectField('Direction', v.mode, [['h', 'Horizontal (side by side)'], ['v', 'Vertical (above / below)'], ['both', 'Both (four-way)']], (x) => (v.mode = x)), selectField('Mirror line', v.axis, [['edge', 'Right / bottom edge of the selection'], ['hoop', 'Hoop centre']], (x) => (v.axis = x))), [{ label: 'Cancel' }, { label: 'Create', primary: true, action: () => app.edit((d) => { const c = mirrorCopy(d, app.selected(), v.mode, v.axis === 'hoop' ? 0 : b.x1, v.axis === 'hoop' ? 0 : b.y1); for (const o of c) app.sel.add(o.id); }) }], 'narrow');
}

export function offsetDialog(app: App) {
  if (!needSelection(app)) return;
  const v = { offset: 2, count: 1, type: 'run' as StitchType, common: true, holes: false, join: 'round' as 'round' | 'miter' };
  const types = [...OUTLINE_TYPES.filter((t) => t !== 'applique'), ...FILL_TYPES].map((t) => [t, STITCH_LABELS[t]] as [StitchType, string]);
  openDialog('Outlines and offsets', h('div', null, numField('Offset', v.offset, (x) => (v.offset = x), { min: -20, max: 50, step: 0.5, unit: 'mm', title: '0 = outline exactly on the edge, negative = inside.' }), numField('Number of offsets', v.count, (x) => (v.count = Math.round(x)), { min: 1, max: 30, step: 1 }), selectField('Stitch type', v.type, types, (x) => (v.type = x)), selectField('Corners', v.join, [['round', 'Rounded'], ['miter', 'Sharp']], (x) => (v.join = x)), checkField('One common outline around all selected objects', v.common, (x) => (v.common = x)), checkField('Include holes', v.holes, (x) => (v.holes = x)), h('p', { class: 'hint' }, 'Uses the current colour. Fill stitch types create an offset shape (e.g. a laydown / knock-down stitch or echo quilting).')), [{ label: 'Cancel' }, { label: 'Create', primary: true, action: () => app.edit((d) => { const c = createOffsets(d, app.selected(), { ...v, ci: app.curColor }); app.sel = new Set(c.map((o) => o.id)); }) }], 'narrow');
}

export function overlapDialog(app: App) {
  const v = { overlap: 0.8 };
  openDialog('Remove overlaps', h('div', null, numField('Overlap to keep', v.overlap, (x) => (v.overlap = x), { min: 0, max: 5, step: 0.1, unit: 'mm' }), h('p', { class: 'hint' }, 'Cuts away the hidden parts of fill objects lying under objects stitched later, leaving a small overlap so no gaps appear. Applies to the selection, or to the whole design when nothing is selected. Lettering is converted to shapes.')), [{ label: 'Cancel' }, { label: 'Remove overlaps', primary: true, action: () => app.edit((d) => { const n = removeOverlaps(d, app.sel.size ? app.selected() : d.objects.slice(), v.overlap); app.setStatus(`${n} object(s) trimmed.`); }) }], 'narrow');
}

export function fillHolesDialog(app: App) {
  if (!needSelection(app)) return;
  const v = { overlap: 0.4 };
  openDialog('Fill holes', h('div', null, numField('Overlap', v.overlap, (x) => (v.overlap = x), { min: -2, max: 3, step: 0.1, unit: 'mm', title: 'Positive = the new objects extend under the original, negative = leave a gap.' }), h('p', { class: 'hint' }, 'Creates new fill objects from the holes of the selected objects, in the current colour.')), [{ label: 'Cancel' }, { label: 'Fill', primary: true, action: () => app.edit((d) => { const c = fillHoles(d, app.selected(), v.overlap, app.curColor); if (c.length) app.sel = new Set(c.map((o) => o.id)); else app.setStatus('The selected objects have no holes.'); }) }], 'narrow');
}

export function densityDialog(app: App) {
  const v = { spacing: 100, length: 100 };
  openDialog('Process stitches (density)', h('div', null, numField('Stitch spacing', v.spacing, (x) => (v.spacing = x), { min: 30, max: 400, step: 5, unit: '%', title: '200% doubles the row spacing (half the density).' }), numField('Stitch length', v.length, (x) => (v.length = x), { min: 30, max: 300, step: 5, unit: '%' }), h('p', { class: 'hint' }, `Applies to ${app.sel.size ? 'the selected objects' : 'every object in the design'}. Current stitch count: ${app.plan.stats.stitches.toLocaleString('en-US')}.`)), [{ label: 'Cancel' }, { label: 'Apply', primary: true, action: () => app.edit((d) => processDensity((app.sel.size ? app.selected() : d.objects).filter((o) => o.kind !== 'manual'), v.spacing, v.length)) }], 'narrow');
}

export function blendDialog(app: App) {
  const sel = app.selected();
  if (sel.length !== 1) return message('Colour blending', 'Select exactly one fill object.');
  const d = app.design;
  let ci = (sel[0].ci + 1) % palette(d).length;
  const body = h('div');
  const render = () => {
    clear(body);
    body.append(h('p', { class: 'hint' }, 'Creates two layered accordion-spacing fills: the object keeps its colour (dense → open) and a second layer in the colour below runs open → dense.'), h('div', { class: 'chips' }, palette(d).map((c, i) => h('button', { class: 'chip' + (i === ci ? ' active' : ''), style: { background: c }, onclick: () => { ci = i; render(); } }))));
  };
  render();
  openDialog('Colour blending', body, [{ label: 'Cancel' }, { label: 'Blend', primary: true, action: () => app.edit((dd) => { const r = colorBlend(dd, app.selected()[0], ci); app.sel = new Set(r.map((o) => o.id)); }) }], 'narrow');
}

// ---------------------------------------------------------------------------
// Team names
// ---------------------------------------------------------------------------
export function teamNamesDialog(app: App) {
  const sel = app.selected();
  const text = sel.find((o) => o.kind === 'text' && o.text);
  if (!text) return message('Team names', 'Select a lettering object (optionally together with the rest of the design). Its text is replaced by each name in the list.');
  const v = { names: 'Anna\nMarco\nGiulia', mode: 'files' as 'files' | 'matrix', cols: 2, gap: 8 };
  const area = h('textarea', { rows: 8, value: v.names, spellcheck: false });
  area.addEventListener('input', () => (v.names = area.value));
  area.addEventListener('keydown', (e) => e.stopPropagation());
  const body = h('div', null, h('p', { class: 'hint' }, `One name per line. Each name replaces the text "${text.text!.text}".`), area, selectField('Output', v.mode, [['files', 'One JEF file per name'], ['matrix', 'Matrix: place all names in this design']], (x) => (v.mode = x)), h('div', { class: 'grid2' }, numField('Matrix columns', v.cols, (x) => (v.cols = Math.round(x)), { min: 1, max: 10, step: 1 }), numField('Matrix gap', v.gap, (x) => (v.gap = x), { min: 0, max: 100, step: 1, unit: 'mm' })));
  openDialog('Team names', body, [
    { label: 'Cancel' },
    {
      label: 'Create',
      primary: true,
      action: async () => {
        const names = v.names.split('\n').map((s) => s.trim()).filter(Boolean);
        if (!names.length) return false;
        await loadFont(text.text!.font);
        if (v.mode === 'matrix') {
          app.edit((d) => {
            const base = app.selected();
            const b = selectionBBox(base);
            const w = b.x1 - b.x0 + v.gap, hh = b.y1 - b.y0 + v.gap;
            const made: number[] = [];
            names.forEach((name, i) => {
              const copy = clone(base);
              const g = d.nextGroup++;
              for (const o of copy) {
                o.id = d.nextId++;
                o.group = g;
                if (o.text && o.name === text.name && o.text.text === text.text!.text) {
                  o.text.text = name;
                  regenerateText(o);
                }
              }
              transformObjects(copy, matTranslate((i % v.cols) * w, Math.floor(i / v.cols) * hh));
              d.objects.push(...copy);
              made.push(...copy.map((o) => o.id));
            });
            d.objects = d.objects.filter((o) => !base.includes(o));
            app.sel = new Set(made);
          });
        } else {
          for (let i = 0; i < names.length; i++) {
            const d = clone(app.design);
            d.bg = null;
            const t = d.objects.find((o) => o.id === text.id)!;
            t.text!.text = names[i];
            regenerateText(t);
            const plan = buildPlan(d, new StitchCache());
            const file = names[i].replace(/[^A-Za-z0-9_-]/g, '').slice(0, 8).toUpperCase() || `NAME${i + 1}`;
            if (!await download(`${file}.jef`, writeJef(plan, { hoop: hoopSize(d) }) as BlobPart)) return false;
          }
          app.setStatus(`Exported ${names.length} JEF files.`);
        }
      },
    },
  ], 'narrow');
}

// ---------------------------------------------------------------------------
// Production worksheet
// ---------------------------------------------------------------------------
export function worksheet(app: App, view: View) {
  const d = app.design, s = app.currentPlan().stats;
  const img = view.renderImage(8).toDataURL('image/png');
  const threads = jefPalette(app.plan.colors).map((i) => threadByIndex(i)!);
  const hoop = hoopSize(d);
  const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
  const rows = s.perColor.map((pc, i) => `<tr><td>${i + 1}</td><td><span class="sw" style="background:${pc.color}"></span></td><td>${esc(threads[i]?.name ?? '')}</td><td>Janome ${threads[i]?.code ?? ''}</td><td>${pc.stitches.toLocaleString('en-US')}</td><td>${(pc.length / 1000).toFixed(2)} m</td></tr>`).join('');
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(d.name)} – worksheet</title><style>
body{font:13px/1.45 system-ui,sans-serif;margin:24px;color:#111}h1{font-size:20px;margin:0 0 4px}small{color:#666}
.top{display:flex;gap:24px;align-items:flex-start}.top img{max-width:55%;max-height:420px;border:1px solid #ccc}
table{border-collapse:collapse;margin-top:8px}td,th{border:1px solid #ccc;padding:3px 8px;text-align:left}.sw{display:inline-block;width:26px;height:14px;border:1px solid #888}
@media print{button{display:none}}</style></head><body>
<h1>${esc(d.name)}</h1><small>Production worksheet · ${new Date().toLocaleDateString('en-GB')}</small>
<div class="top"><img src="${img}" alt="design preview"><table>
<tr><th>Stitches</th><td>${s.stitches.toLocaleString('en-US')}</td></tr><tr><th>Size</th><td>${s.width.toFixed(1)} × ${s.height.toFixed(1)} mm</td></tr>
<tr><th>Hoop</th><td>${hoop.w} × ${hoop.h} mm</td></tr><tr><th>Colour changes</th><td>${s.colorChanges}</td></tr><tr><th>Trims / stops</th><td>${s.trims} / ${s.stops}</td></tr>
<tr><th>Top thread</th><td>${(s.threadLen / 1000).toFixed(2)} m</td></tr><tr><th>Bobbin thread</th><td>${(s.bobbinLen / 1000).toFixed(2)} m</td></tr>
<tr><th>Estimated time</th><td>${fmtTime(s.time)} @ ${d.settings.spm} spm</td></tr><tr><th>Fabric</th><td>${esc(FABRICS.find((f) => f.id === d.settings.fabric)?.name ?? '')}</td></tr>
<tr><th>Stabilizer</th><td>${esc(FABRICS.find((f) => f.id === d.settings.fabric)?.note ?? '')}</td></tr></table></div>
<h3>Colour sequence</h3><table><tr><th>#</th><th></th><th>Thread</th><th>Code</th><th>Stitches</th><th>Length</th></tr>${rows}</table>
${d.notes ? `<h3>Notes</h3><p>${esc(d.notes).replace(/\n/g, '<br>')}</p>` : ''}
<p><button>Print</button></p></body></html>`;
  const w = window.open('', '_blank');
  if (!w) return message('Worksheet', 'The browser blocked the worksheet window. Allow pop-ups for this page and try again.');
  w.document.write(html);
  w.document.close();
  w.document.querySelector('button')!.addEventListener('click', () => w.print());
}

export function helpDialog() {
  const rows: [string, string][] = [
    ['Left click / Right click', 'Corner point / curve point while digitizing'],
    ['Enter · Backspace · Esc', 'Finish shape · remove last point · cancel'],
    ['Ctrl (while digitizing)', 'Constrain to 15° steps'],
    ['V · H', 'Select tool · Reshape tool'],
    ['N · F · B', 'Open shape · closed shape · satin column (blocks)'],
    ['R · E · A', 'Rectangle · ellipse · lettering'],
    ['K · M', 'Knife · measure'],
    ['Space + drag / middle button', 'Pan'],
    ['Mouse wheel', 'Zoom'],
    ['0 · 1 · Shift+0', 'Fit design · zoom 1:1 · fit selection'],
    ['T · S · L', 'Realistic view · show stitches · show shapes'],
    ['. · J · G', 'Needle points · connectors · grid'],
    ['Ctrl+Z · Ctrl+Y', 'Undo · redo'],
    ['Ctrl+C / X / V · Ctrl+D', 'Copy / cut / paste · duplicate'],
    ['Ctrl+G · Ctrl+U', 'Group · ungroup'],
    ['Ctrl+A · Delete', 'Select all · delete'],
    ['Arrow keys', 'Nudge 0.5 mm (Shift 5 mm, Alt 0.1 mm)'],
    ['Shift+R', 'Stitch player on / off'],
    ['← → (player)', 'Travel ±1 stitch (Shift ±10, Ctrl ±100)'],
    ['PgUp · PgDn (player)', 'Previous / next colour'],
    ['Ctrl+S · Ctrl+O · Ctrl+E', 'Save project · open · export machine file'],
  ];
  openDialog('Keyboard shortcuts', h('table', { class: 'info keys' }, rows.map(([k, v]) => h('tr', null, h('th', null, k), h('td', null, v)))), [{ label: 'Close', primary: true }]);
}

export { ensureColor };
