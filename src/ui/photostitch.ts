// Photo stitch dialog: crop, tune and preview a photograph as stitches.

import { Path, ensureColor, hoopSize, makeObject } from '../core/model';
import { PHOTO_DEFAULTS, PhotoImage, PhotoParams, PhotoResult, PhotoStyle, photoStitch } from '../core/photostitch';
import { luminance, shade } from '../core/threads';
import { App } from './app';
import { openDialog } from './dialogs';
import { button, checkField, clear, colorField, fmtTime, h, numField, rangeField, section, selectField } from './dom';
import { View } from './view';

const STYLES: [PhotoStyle, string][] = [
  ['paint', 'Thread painting (full colour)'],
  ['lines', 'Tone lines (one thread)'],
  ['spiral', 'Tone spiral (one thread, one path)'],
  ['cmyk', 'Four-colour screens (CMYK)'],
  ['single', 'Single continuous line'],
];

const PRESETS: Record<string, { label: string; p: Partial<PhotoParams> }> = {
  portrait: { label: 'Portrait', p: { style: 'paint', colors: 10, dither: 80, clarity: 30, sharpen: 35, grain: 1, rowSpacing: 0.42, saturation: 5 } },
  landscape: { label: 'Landscape / pet', p: { style: 'paint', colors: 9, dither: 75, clarity: 35, saturation: 20 } },
  poster: { label: 'Poster (few colours, few trims)', p: { style: 'paint', colors: 5, dither: 45, despeckle: 6, bridge: 4.5, travelTolerance: 30, smooth: 1 } },
  sepia: { label: 'Monochrome painting', p: { style: 'paint', colors: 5, saturation: -100, dither: 85, clarity: 30 } },
  sketch: { label: 'Engraving lines', p: { style: 'lines', lineSpacing: 1.5, lineAngle: 35, contrast: 20, clarity: 40 } },
  spiral: { label: 'Spiral portrait', p: { style: 'spiral', lineSpacing: 1.5, shape: 'ellipse', contrast: 20, clarity: 40 } },
  cmyk: { label: 'CMYK halftone', p: { style: 'cmyk', lineSpacing: 1.8, saturation: 25 } },
  single: { label: 'One-line drawing', p: { style: 'single', points: 3000, contrast: 25, clarity: 40, gamma: 0.9 } },
};

export function photoStitchDialog(app: App, view: View, img: HTMLImageElement, name: string) {
  const fabric = app.design.colorways[app.design.colorway].fabric;
  const dark = luminance(fabric) < 0.4;
  const base: PhotoParams = { ...PHOTO_DEFAULTS, threadColor: dark ? '#FFFFFF' : '#000000', invert: dark };
  const p: PhotoParams = { ...base };
  const hoop = hoopSize(app.design);
  const crop = { x0: 0, y0: 0, x1: 1, y1: 1 };
  const aspect = () => ((crop.y1 - crop.y0) * img.naturalHeight) / ((crop.x1 - crop.x0) * img.naturalWidth);
  const fitWidth = () => Math.max(20, Math.floor(Math.min(hoop.w * 0.9, (hoop.h * 0.9) / aspect())));
  p.widthMm = fitWidth();
  let preset = 'portrait';
  Object.assign(p, PRESETS[preset].p);
  let result: PhotoResult | null = null;
  let mode: 'stitches' | 'adjusted' | 'original' = 'stitches';
  const omitted = new Set<string>();
  let timer = 0;
  let zoom = 1, panX = 0, panY = 0;

  const canvas = h('canvas', { class: 'trace-canvas', style: { cursor: 'grab', touchAction: 'none' } });
  const stats = h('div', { class: 'trace-stats' });
  const warn = h('div', { class: 'photo-warn' });
  const layerBox = h('div', { class: 'chips wrap' });
  const controls = h('div', { class: 'trace-controls' });
  const hint = h('small', null, '');

  const raw = (): PhotoImage => {
    const sw = (crop.x1 - crop.x0) * img.naturalWidth, sh = (crop.y1 - crop.y0) * img.naturalHeight;
    const w = Math.max(24, Math.min(760, Math.round(p.widthMm * 4), Math.round(sw)));
    const hh = Math.max(24, Math.round((w * sh) / sw));
    const c = document.createElement('canvas');
    c.width = w;
    c.height = hh;
    const cx = c.getContext('2d', { willReadFrequently: true })!;
    cx.imageSmoothingQuality = 'high';
    cx.drawImage(img, crop.x0 * img.naturalWidth, crop.y0 * img.naturalHeight, sw, sh, 0, 0, w, hh);
    return cx.getImageData(0, 0, w, hh);
  };

  // geometry of the last paint, for pointer mapping
  let geo = { x0: 0, y0: 0, iw: 1, ih: 1 };

  const paint = () => {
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

    if (mode === 'original') {
      const k = Math.min((cw - 24) / img.naturalWidth, (ch - 24) / img.naturalHeight);
      const iw = img.naturalWidth * k, ih = img.naturalHeight * k;
      const x0 = (cw - iw) / 2, y0 = (ch - ih) / 2;
      geo = { x0, y0, iw, ih };
      ctx.drawImage(img, x0, y0, iw, ih);
      // dim everything outside the crop
      ctx.fillStyle = '#000a';
      ctx.beginPath();
      ctx.rect(x0, y0, iw, ih);
      ctx.rect(x0 + crop.x0 * iw, y0 + crop.y0 * ih, (crop.x1 - crop.x0) * iw, (crop.y1 - crop.y0) * ih);
      ctx.fill('evenodd');
      ctx.strokeStyle = '#fff';
      ctx.setLineDash([5, 4]);
      ctx.strokeRect(x0 + crop.x0 * iw + 0.5, y0 + crop.y0 * ih + 0.5, (crop.x1 - crop.x0) * iw, (crop.y1 - crop.y0) * ih);
      ctx.setLineDash([]);
      return;
    }
    const r = result;
    if (!r) return;
    const s = Math.min((cw - 24) / r.widthMm, (ch - 24) / r.heightMm) * zoom;
    const iw = r.widthMm * s, ih = r.heightMm * s;
    const x0 = (cw - iw) / 2 + panX, y0 = (ch - ih) / 2 + panY;
    geo = { x0, y0, iw, ih };
    ctx.fillStyle = fabric;
    ctx.fillRect(x0 - 6, y0 - 6, iw + 12, ih + 12);
    if (mode === 'adjusted') {
      const t = document.createElement('canvas');
      t.width = r.processed.width;
      t.height = r.processed.height;
      t.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(r.processed.data), t.width, t.height), 0, 0);
      ctx.imageSmoothingEnabled = zoom < 3;
      ctx.drawImage(t, x0, y0, iw, ih);
      ctx.imageSmoothingEnabled = true;
      return;
    }
    // stitches: a dark pass under a narrower bright pass gives every thread an edge
    ctx.save();
    ctx.translate(x0 + iw / 2, y0 + ih / 2);
    ctx.scale(s, s);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const tw = Math.max(0.42, 0.9 / s);
    for (const l of r.layers) {
      if (omitted.has(l.color)) continue;
      ctx.beginPath();
      for (const path of l.paths) {
        ctx.moveTo(path[0].x, path[0].y);
        for (let i = 1; i < path.length; i++) ctx.lineTo(path[i].x, path[i].y);
      }
      if (s > 2.2) {
        ctx.strokeStyle = shade(l.color, -0.3);
        ctx.lineWidth = tw;
        ctx.stroke();
        ctx.strokeStyle = shade(l.color, 0.06);
        ctx.lineWidth = tw * 0.62;
        ctx.stroke();
      } else {
        ctx.strokeStyle = l.color;
        ctx.lineWidth = tw;
        ctx.stroke();
      }
    }
    ctx.restore();
  };

  const run = (delay = 160) => {
    clearTimeout(timer);
    result = null;
    dialog.enablePrimary(false);
    stats.textContent = 'Stitching…';
    timer = window.setTimeout(() => {
      if (!canvas.isConnected) return;
      const t0 = performance.now();
      try {
        result = photoStitch(raw(), p, fabric, app.design.settings.trimDist);
      } catch (err) {
        console.error(err);
        stats.textContent = 'Photo stitch failed: ' + (err as Error).message;
        return;
      }
      const r = result;
      const s = app.design.settings;
      const used = r.layers.filter((l) => !omitted.has(l.color));
      dialog.enablePrimary(used.length > 0);
      const st = used.reduce((a, l) => a + l.stitches, 0);
      const secs = (st / s.spm) * 60 + Math.max(0, used.length - 1) * s.colorChangeSec + r.trims * s.trimSec;
      stats.textContent = `${st.toLocaleString('en-US')} stitches · ${used.length} thread${used.length === 1 ? '' : 's'} · ${r.trims} trim${r.trims === 1 ? '' : 's'} · ${r.widthMm.toFixed(0)} × ${r.heightMm.toFixed(0)} mm · about ${fmtTime(secs)} · computed in ${(performance.now() - t0).toFixed(0)} ms`;
      const w: string[] = [];
      if (r.widthMm > hoop.w || r.heightMm > hoop.h) w.push(`Larger than the hoop (${hoop.w} × ${hoop.h} mm).`);
      if (st > 100000) w.push('More than 100,000 stitches: Janome / Elna machines may refuse the JEF file. Reduce the size or widen the row spacing.');
      if (p.style === 'paint' && r.trims > 250) w.push('Many trims. Raise "Join gaps", "Absorb specks" or "Travel across similar colours", or use fewer colours.');
      if (p.style === 'cmyk' && luminance(fabric) < 0.75) w.push('Four-colour screens mix correctly only on white or very light fabric.');
      warn.textContent = w.join(' ');
      clear(layerBox);
      for (const l of r.layers) {
        const chip = h('button', {
          class: 'chip big' + (omitted.has(l.color) ? ' off' : ''),
          style: { background: l.color },
          title: `${l.name} · ${l.stitches.toLocaleString('en-US')} stitches. Click to leave this thread out.`,
          onclick: () => {
            if (omitted.has(l.color)) omitted.delete(l.color);
            else omitted.add(l.color);
            run(0);
          },
        });
        layerBox.appendChild(chip);
      }
      paint();
    }, delay);
  };

  const build = () => {
    clear(controls);
    const set = <K extends keyof PhotoParams>(k: K) => (v: PhotoParams[K]) => {
      p[k] = v;
      run();
    };
    const setR = <K extends keyof PhotoParams>(k: K) => (v: PhotoParams[K]) => {
      p[k] = v;
      build();
      run();
    };
    const mono = p.style === 'lines' || p.style === 'spiral' || p.style === 'single';
    const screen = p.style === 'lines' || p.style === 'spiral' || p.style === 'cmyk';
    const sects: (HTMLElement | null)[] = [
      section(
        'Style',
        selectField('Start from', preset, Object.entries(PRESETS).map(([k, v]) => [k, v.label] as [string, string]), (k) => {
          preset = k;
          Object.assign(p, base, { widthMm: p.widthMm }, PRESETS[k].p);
          omitted.clear();
          build();
          run();
        }),
        selectField('Rendering', p.style, STYLES, (v) => {
          omitted.clear();
          setR('style')(v);
        }),
        numField('Width', p.widthMm, set('widthMm'), { min: 15, max: 400, step: 1, unit: 'mm', title: 'Finished width. The height follows the crop.' }),
        h('div', { class: 'photo-row' }, button('Fit hoop', () => setR('widthMm')(fitWidth())), button('Shuffle', () => set('seed')(p.seed + 1), '', 'New random arrangement of needle points')),
      ),
      section(
        'Photo',
        checkField('Auto levels', p.autoLevels, set('autoLevels'), 'Stretches the tones so the picture uses the whole range from dark to light.'),
        rangeField('Brightness', p.brightness, set('brightness'), { min: -100, max: 100, step: 1 }),
        rangeField('Contrast', p.contrast, set('contrast'), { min: -100, max: 100, step: 1 }),
        rangeField('Gamma (midtones)', p.gamma, set('gamma'), { min: 0.3, max: 3, step: 0.05 }),
        p.style === 'paint' || p.style === 'cmyk' ? rangeField('Saturation', p.saturation, set('saturation'), { min: -100, max: 100, step: 1 }) : null,
        rangeField('Clarity (local contrast)', p.clarity, set('clarity'), { min: 0, max: 100, step: 1, title: 'Lifts shapes out of flat areas. Thread shows far less tonal range than a screen, so photos usually need this.' }),
        rangeField('Sharpen', p.sharpen, set('sharpen'), { min: 0, max: 100, step: 1 }),
        rangeField('Smooth (noise)', p.smooth, set('smooth'), { min: 0, max: 6, step: 1, unit: ' px' }),
      ),
      section(
        'Edge and background',
        selectField('Background', p.background, [['none', 'Keep'], ['auto', 'Remove (colour at the border)']], setR('background')),
        p.background === 'auto' ? rangeField('Tolerance', p.bgTolerance, set('bgTolerance'), { min: 0, max: 100, step: 1 }) : null,
        selectField('Shape', p.shape, [['rect', 'Rectangle'], ['rounded', 'Rounded rectangle'], ['ellipse', 'Oval']], set('shape')),
        rangeField('Feathered edge', p.feather, set('feather'), { min: 0, max: 20, step: 0.5, unit: ' mm', title: 'Lets the picture fade out raggedly instead of ending on a hard line.' }),
      ),
      p.style === 'paint'
        ? section(
            'Thread painting',
            rangeField('Thread colours', p.colors, set('colors'), { min: 2, max: 16, step: 1, live: false }),
            selectField('Threads', p.threads, [['janome', 'Janome / Elna chart'], ['free', 'Free colours']], set('threads'), 'Chart threads keep the colours the machine shows identical to the design.'),
            rangeField('Dithering (blended tones)', p.dither, set('dither'), { min: 0, max: 100, step: 5, title: 'Mixes neighbouring threads to imitate the tones in between. 0 gives flat, poster-like areas.' }),
            rangeField('Row spacing', p.rowSpacing, set('rowSpacing'), { min: 0.3, max: 1, step: 0.01, unit: ' mm', title: 'Density. 0.40-0.45 covers the fabric; wider is lighter and softer.' }),
            rangeField('Grain (shortest colour patch)', p.grain, set('grain'), { min: 0.7, max: 3, step: 0.1, unit: ' mm', title: 'Detail along the rows. Smaller shows more detail and needs more, shorter stitches.' }),
            rangeField('Stitch length', p.stitchLen, set('stitchLen'), { min: 1.5, max: 5, step: 0.1, unit: ' mm' }),
            rangeField('Row angle', p.angle, set('angle'), { min: -90, max: 90, step: 5, unit: '°' }),
            rangeField('Random needle points', p.random, set('random'), { min: 0, max: 100, step: 5, title: 'Breaks up the regular rows so the surface looks hand-shaded.' }),
            rangeField('Blend patch ends', p.blend, set('blend'), { min: 0, max: 100, step: 5, title: 'Colours overshoot into each other a little, like long-and-short stitch.' }),
            selectField('Stitch order', p.order, [['light', 'Light to dark (crisp dark detail)'], ['dark', 'Dark to light (soft highlights)'], ['trims', 'Most scattered colour first']], set('order')),
            checkField('Underlay lattice', p.underlay, set('underlay'), 'An open grid sewn first across the rows. It ties the fabric to the stabiliser so the picture does not pucker.'),
            checkField('Leave fabric-coloured areas unstitched', p.skipFabric, set('skipFabric'), 'Uses the fabric itself as one of the colours.'),
          )
        : null,
      p.style === 'paint'
        ? section(
            'Trims and travel',
            rangeField('Join gaps up to', p.bridge, set('bridge'), { min: 1, max: 8, step: 0.5, unit: ' mm', title: 'Shorter gaps are crossed with one stitch instead of a trim.' }),
            rangeField('Absorb specks up to', p.despeckle, set('despeckle'), { min: 0, max: 12, step: 1, unit: ' cells', title: 'Tiny islands of a colour are given to their surroundings.' }),
            rangeField('Travel across similar colours', p.travelTolerance, set('travelTolerance'), { min: 0, max: 100, step: 2, title: 'Travel runs always hide under colours sewn later. This also lets them cross colours that are this close to the thread. 100 = never trim.' }),
            rangeField('Longest travel run', p.maxTravel, set('maxTravel'), { min: 5, max: 150, step: 5, unit: ' mm' }),
          )
        : null,
      screen
        ? section(
            p.style === 'cmyk' ? 'Screens' : 'Tone lines',
            rangeField(p.style === 'spiral' ? 'Turn spacing' : 'Line spacing', p.lineSpacing, set('lineSpacing'), { min: 0.8, max: 4, step: 0.1, unit: ' mm' }),
            rangeField('Widest satin', p.maxWidth, set('maxWidth'), { min: 30, max: 120, step: 1, unit: ' %', title: 'Satin width in the darkest areas, as a share of the line spacing.' }),
            rangeField('Satin density', p.zigSpacing, set('zigSpacing'), { min: 0.3, max: 1.2, step: 0.05, unit: ' mm' }),
            rangeField('Running stitch below', p.minWidth, set('minWidth'), { min: 0.2, max: 1.5, step: 0.05, unit: ' mm', title: 'Where the line would be narrower than this it becomes a plain running stitch.' }),
            rangeField('Running stitch length', p.runLen, set('runLen'), { min: 1, max: 4, step: 0.1, unit: ' mm' }),
            p.style !== 'spiral' ? rangeField('Angle', p.lineAngle, set('lineAngle'), { min: -90, max: 90, step: 5, unit: '°' }) : null,
            p.style === 'spiral' ? rangeField('Centre X', p.centerX, set('centerX'), { min: 0, max: 100, step: 1, unit: ' %' }) : null,
            p.style === 'spiral' ? rangeField('Centre Y', p.centerY, set('centerY'), { min: 0, max: 100, step: 1, unit: ' %' }) : null,
          )
        : null,
      p.style === 'single'
        ? section(
            'Single line',
            rangeField('Points', p.points, set('points'), { min: 300, max: 8000, step: 100, live: false, title: 'More points show more detail. Above 5,000 the calculation takes a few seconds.' }),
            rangeField('Even spacing', p.relax, set('relax'), { min: 0, max: 15, step: 1, live: false }),
            rangeField('Stitch length', p.runLen, set('runLen'), { min: 1, max: 4, step: 0.1, unit: ' mm' }),
            checkField('Triple (bean) stitch', p.bean, set('bean'), 'Sews every stitch three times for a bold line.'),
            checkField('Rounded curves', p.smoothPath, set('smoothPath')),
          )
        : null,
      mono || p.style === 'cmyk'
        ? section(
            'Thread',
            mono ? colorField('Thread colour', p.threadColor, set('threadColor')) : null,
            mono ? checkField('Light thread on dark fabric', p.invert, set('invert'), 'Stitches the highlights instead of the shadows.') : null,
            selectField('Threads', p.threads, [['janome', 'Janome / Elna chart'], ['free', 'Exact colours']], set('threads')),
          )
        : null,
    ];
    controls.append(...(sects.filter(Boolean) as HTMLElement[]));
  };

  const setHint = () => (hint.textContent = mode === 'original' ? 'Drag to crop the photo. Double-click to use the whole photo.' : 'Scroll to zoom, drag to pan, double-click to fit. Click a thread to leave it out.');
  const modeBar = h(
    'div',
    { class: 'seg' },
    (['stitches', 'adjusted', 'original'] as const).map((m) => {
      const b = h('button', { class: m === mode ? 'active' : '', onclick: () => { mode = m; modeBar.querySelectorAll('button').forEach((x) => x.classList.remove('active')); b.classList.add('active'); canvas.style.cursor = m === 'original' ? 'crosshair' : 'grab'; setHint(); paint(); } }, { stitches: 'Stitches', adjusted: 'Adjusted photo', original: 'Original / crop' }[m]);
      return b;
    }),
  );

  // pointer: crop in "original", pan elsewhere
  let drag: { x: number; y: number; px: number; py: number } | null = null;
  const local = (e: PointerEvent | WheelEvent | MouseEvent) => {
    const b = canvas.getBoundingClientRect();
    return { x: e.clientX - b.left, y: e.clientY - b.top };
  };
  const norm = (q: { x: number; y: number }) => ({ x: Math.max(0, Math.min(1, (q.x - geo.x0) / geo.iw)), y: Math.max(0, Math.min(1, (q.y - geo.y0) / geo.ih)) });
  canvas.addEventListener('pointerdown', (e) => {
    const q = local(e);
    drag = { x: q.x, y: q.y, px: panX, py: panY };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const q = local(e);
    if (mode === 'original') {
      const a = norm(drag), b = norm(q);
      if (Math.abs(a.x - b.x) * geo.iw > 12 && Math.abs(a.y - b.y) * geo.ih > 12) {
        crop.x0 = Math.min(a.x, b.x);
        crop.x1 = Math.max(a.x, b.x);
        crop.y0 = Math.min(a.y, b.y);
        crop.y1 = Math.max(a.y, b.y);
      }
    } else {
      panX = drag.px + q.x - drag.x;
      panY = drag.py + q.y - drag.y;
    }
    paint();
  });
  canvas.addEventListener('pointerup', () => {
    if (drag && mode === 'original') {
      p.widthMm = Math.min(p.widthMm, fitWidth());
      build();
      run();
    }
    drag = null;
  });
  canvas.addEventListener('dblclick', () => {
    if (mode === 'original') {
      Object.assign(crop, { x0: 0, y0: 0, x1: 1, y1: 1 });
      p.widthMm = fitWidth();
      build();
      run();
    } else {
      zoom = 1;
      panX = panY = 0;
    }
    paint();
  });
  canvas.addEventListener(
    'wheel',
    (e) => {
      if (mode === 'original') return;
      e.preventDefault();
      const q = local(e);
      const b = canvas.getBoundingClientRect();
      const f = Math.exp(-e.deltaY * 0.0015);
      const nz = Math.max(1, Math.min(24, zoom * f));
      // keep the point under the cursor fixed
      const cx = q.x - b.width / 2 - panX, cy = q.y - b.height / 2 - panY;
      panX -= cx * (nz / zoom - 1);
      panY -= cy * (nz / zoom - 1);
      zoom = nz;
      if (zoom === 1) panX = panY = 0;
      paint();
    },
    { passive: false },
  );

  const body = h('div', { class: 'trace' }, controls, h('div', { class: 'trace-right' }, modeBar, h('div', { class: 'trace-view' }, canvas), h('div', { class: 'trace-foot' }, stats, warn, layerBox, hint)));
  build();
  setHint();
  const dialog = openDialog(
    'Photo stitch',
    body,
    [
      { label: 'Cancel' },
      {
        label: 'Create stitches',
        primary: true,
        action: () => {
          const r = result;
          if (!r) return false;
          const layers = r.layers.filter((l) => !omitted.has(l.color));
          if (!layers.length) return false;
          app.edit((d) => {
            const group = layers.length > 1 ? d.nextGroup++ : 0;
            const ids: number[] = [];
            for (const l of layers) {
              const paths: Path[] = l.paths.map((q) => ({ closed: false, nodes: q.map((t) => ({ x: t.x, y: t.y })) }));
              const o = makeObject(d, 'manual', paths, 'manual', ensureColor(d, l.color), `${name} · ${l.name}`);
              o.sp.tieIn = o.sp.tieOff = false;
              o.sp.closestJoin = false;
              o.group = group;
              d.objects.push(o);
              ids.push(o.id);
            }
            app.sel = new Set(ids);
          });
          view.fitDesign();
          app.setStatus(`Photo stitch: ${layers.length} thread${layers.length === 1 ? '' : 's'}, ${layers.reduce((a, l) => a + l.stitches, 0).toLocaleString('en-US')} stitches. Use tear-away or cut-away stabiliser; photo stitch is dense.`);
        },
      },
    ],
    'wide',
  );
  run(60);
}
