// SVG import (via the browser's own SVG geometry engine) and export.

import { PNode, Path, Pt, segmentBezier, simplify } from '../core/geom';
import { Design, EmbObject, colorOf, ensureColor, hoopSize, isFillType, makeObject } from '../core/model';
import { Plan, ST } from '../core/stitch/plan';
import { rgbToHex } from '../core/threads';

function cssToHex(c: string): string | null {
  const m = /rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:[,\s/]+([\d.]+))?/.exec(c);
  if (!m) return null;
  if (m[4] !== undefined && parseFloat(m[4]) === 0) return null;
  return rgbToHex(+m[1], +m[2], +m[3]);
}

function toNodes(pts: Pt[], closed: boolean): PNode[] {
  const s = simplify(pts, 0.06, closed);
  const n = s.length;
  const cos = Math.cos((40 * Math.PI) / 180);
  return s.map((q, i) => {
    if (!closed && (i === 0 || i === n - 1)) return { x: q.x, y: q.y };
    const a = s[(i - 1 + n) % n], b = s[(i + 1) % n];
    const ux = q.x - a.x, uy = q.y - a.y, vx = b.x - q.x, vy = b.y - q.y;
    const lu = Math.hypot(ux, uy) || 1, lv = Math.hypot(vx, vy) || 1;
    return (ux * vx + uy * vy) / (lu * lv) < cos ? { x: q.x, y: q.y } : { x: q.x, y: q.y, c: true };
  });
}

/** Imports the geometry of an SVG document as design objects (fills and outlines). */
export function importSvg(d: Design, text: string, asArtwork: boolean): EmbObject[] {
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  const root = doc.documentElement as unknown as SVGSVGElement;
  if (!root || root.nodeName.toLowerCase() !== 'svg') throw new Error('Not an SVG file');
  const host = document.createElement('div');
  host.style.cssText = 'position:absolute;left:-99999px;top:0;width:1000px;height:1000px;visibility:hidden;overflow:hidden';
  const svg = document.importNode(root, true) as unknown as SVGSVGElement;
  host.appendChild(svg);
  document.body.appendChild(host);
  const items: { paths: { pts: Pt[]; closed: boolean }[]; fill: string | null; stroke: string | null; strokeW: number }[] = [];
  try {
    const els = svg.querySelectorAll<SVGGeometryElement>('path,rect,circle,ellipse,line,polyline,polygon');
    els.forEach((el) => {
      if (el.closest('defs,clipPath,mask,symbol,pattern,marker')) return;
      if (typeof el.getTotalLength !== 'function') return;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') return;
      const m = el.getCTM();
      if (!m) return;
      const map = (p: DOMPoint | SVGPoint): Pt => ({ x: m.a * p.x + m.c * p.y + m.e, y: m.b * p.x + m.d * p.y + m.f });
      const scale = Math.sqrt(Math.abs(m.a * m.d - m.b * m.c)) || 1;
      // sub-paths: sample the stretch of the full path that each prefix adds
      let ranges: { from: number; to: number; closed: boolean }[] = [];
      const total = el.getTotalLength();
      const tag = el.tagName.toLowerCase();
      if (tag === 'path') {
        const dAttr = el.getAttribute('d') ?? '';
        const parts = dAttr.split(/(?=[Mm])/).filter((s) => s.trim());
        const probe = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        let prefix = '', from = 0;
        for (const part of parts) {
          prefix += part;
          probe.setAttribute('d', prefix);
          const to = probe.getTotalLength();
          if (to - from > 1e-6) ranges.push({ from, to, closed: /[zZ]\s*$/.test(part.trim()) });
          from = to;
        }
      } else {
        ranges = [{ from: 0, to: total, closed: tag !== 'line' && tag !== 'polyline' }];
      }
      const paths: { pts: Pt[]; closed: boolean }[] = [];
      for (const r of ranges) {
        const len = r.to - r.from;
        const n = Math.max(2, Math.min(4000, Math.ceil((len * scale) / 0.6)));
        const pts: Pt[] = [];
        for (let i = 0; i <= n; i++) {
          // stay just inside the range so we never sample the next sub-path
          const s = r.from + Math.min(len - 1e-4, Math.max(1e-4, (len * i) / n));
          pts.push(map(el.getPointAtLength(s)));
        }
        if (r.closed) pts.pop();
        if (pts.length >= 2) paths.push({ pts, closed: r.closed });
      }
      if (!paths.length) return;
      const fill = cs.fill && cs.fill !== 'none' ? cssToHex(cs.fill) : null;
      const stroke = cs.stroke && cs.stroke !== 'none' ? cssToHex(cs.stroke) : null;
      items.push({ paths, fill, stroke, strokeW: (parseFloat(cs.strokeWidth) || 1) * scale });
    });
  } finally {
    host.remove();
  }
  if (!items.length) return [];
  // px (96 dpi) -> mm, then centre and fit into the hoop if needed
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const it of items) for (const p of it.paths) for (const q of p.pts) {
    x0 = Math.min(x0, q.x);
    y0 = Math.min(y0, q.y);
    x1 = Math.max(x1, q.x);
    y1 = Math.max(y1, q.y);
  }
  let k = 25.4 / 96;
  const hoop = hoopSize(d);
  const w = (x1 - x0) * k, hh = (y1 - y0) * k;
  if (w > hoop.w * 0.95 || hh > hoop.h * 0.95) k *= Math.min((hoop.w * 0.9) / w, (hoop.h * 0.9) / hh);
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const conv = (p: { pts: Pt[]; closed: boolean }): Path => ({ closed: p.closed, nodes: toNodes(p.pts.map((q) => ({ x: (q.x - cx) * k, y: (q.y - cy) * k })), p.closed) });
  const out: EmbObject[] = [];
  const group = d.nextGroup++;
  for (const it of items) {
    const paths = it.paths.map(conv).filter((p) => p.nodes.length >= 2);
    if (!paths.length) continue;
    const closed = paths.filter((p) => p.closed && p.nodes.length >= 3);
    if (it.fill && closed.length) {
      const o = makeObject(d, 'shape', closed, asArtwork ? 'none' : 'tatami', ensureColor(d, it.fill), 'SVG fill');
      o.group = group;
      out.push(o);
    }
    if (it.stroke || !it.fill || !closed.length) {
      const wide = it.strokeW * k >= 1.5;
      const o = makeObject(d, 'shape', paths, asArtwork ? 'none' : wide ? 'satinline' : 'run', ensureColor(d, it.stroke ?? it.fill ?? '#000000'), 'SVG outline');
      if (wide) o.sp.width = Math.min(8, Math.max(1.5, it.strokeW * k));
      o.group = group;
      out.push(o);
    }
  }
  d.objects.push(...out);
  return out;
}

function pathData(p: Path): string {
  const n = p.nodes.length;
  if (!n) return '';
  const f = (v: number) => v.toFixed(3);
  let s = `M${f(p.nodes[0].x)} ${f(p.nodes[0].y)}`;
  const segs = p.closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const b = segmentBezier(p, i);
    const q = p.nodes[(i + 1) % n];
    s += b ? `C${f(b[1].x)} ${f(b[1].y)} ${f(b[2].x)} ${f(b[2].y)} ${f(b[3].x)} ${f(b[3].y)}` : `L${f(q.x)} ${f(q.y)}`;
  }
  return s + (p.closed ? 'Z' : '');
}

/** Exports object shapes (and optionally the stitches) as an SVG document in millimetres. */
export function exportSvg(d: Design, plan: Plan, withStitches: boolean): string {
  const hoop = hoopSize(d);
  const out: string[] = [];
  out.push(`<?xml version="1.0" encoding="UTF-8"?>`);
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${hoop.w}mm" height="${hoop.h}mm" viewBox="${-hoop.w / 2} ${-hoop.h / 2} ${hoop.w} ${hoop.h}">`);
  out.push(`<title>${d.name.replace(/[<&>]/g, '')}</title>`);
  out.push(`<g id="shapes">`);
  for (const o of d.objects) {
    if (!o.visible || o.kind === 'manual') continue;
    const c = colorOf(d, o);
    const dd = o.paths.map(pathData).join('');
    const filled = isFillType(o.sp.type) || (o.sp.type === 'none' && o.paths.some((p) => p.closed)) || o.kind === 'text';
    out.push(filled ? `<path d="${dd}" fill="${c}" fill-rule="${o.kind === 'text' ? 'nonzero' : 'evenodd'}"/>` : `<path d="${dd}" fill="none" stroke="${c}" stroke-width="${['satinline', 'zigzag', 'applique'].includes(o.sp.type) ? o.sp.width : 0.4}" stroke-linejoin="round" stroke-linecap="round"/>`);
  }
  out.push(`</g>`);
  if (withStitches) {
    out.push(`<g id="stitches" fill="none" stroke-width="0.2" stroke-linecap="round">`);
    let ci = 0, cur: string[] = [];
    const flush = () => {
      if (cur.length > 1) out.push(`<polyline stroke="${plan.colors[ci] ?? '#000'}" points="${cur.join(' ')}"/>`);
      cur = [];
    };
    for (let i = 0; i < plan.x.length; i++) {
      if (plan.c[i] === ST) cur.push(`${plan.x[i].toFixed(2)},${plan.y[i].toFixed(2)}`);
      else {
        flush();
        if (plan.c[i] === 3) ci++;
      }
    }
    flush();
    out.push(`</g>`);
  }
  out.push(`</svg>`);
  return out.join('\n');
}
