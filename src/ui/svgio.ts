// SVG import (via the browser's own SVG geometry engine) and export.

import { Path, flattenPath, segmentBezier } from '../core/geom';
import { Design, EmbObject, colorOf, ensureColor, hoopSize, hasFill, fillRule, isLine, makeStyledObject, palette, strokeWidth } from '../core/model';
import { splitIslands, svgPaths } from '../core/vectorize/svg';
import { COLOR, Plan, ST } from '../core/stitch/plan';
import { rgbToHex } from '../core/threads';

function cssToHex(c: string): string | null {
  const m = /rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:[,\s/]+([\d.]+))?/.exec(c);
  if (!m) return null;
  if (m[4] !== undefined && parseFloat(m[4]) === 0) return null;
  return rgbToHex(+m[1], +m[2], +m[3]);
}

const ns = 'http://www.w3.org/2000/svg';

// Expand local references before mounting the isolated tree. Bound recursive
// expansion and never fetch remote documents.
function expandUses(svg: Element) {
  const sources = new Map(Array.from(svg.querySelectorAll('[id]'), (el) => [el.id, el]));
  let budget = 30000;
  const expand = (root: Element, ancestors: string[]) => {
    for (const use of root.querySelectorAll('use')) {
      const ref = use.getAttribute('href') ?? use.getAttributeNS('http://www.w3.org/1999/xlink', 'href') ?? '';
      const source = ref.startsWith('#') && sources.get(ref.slice(1));
      if (!source || ancestors.includes(ref) || ancestors.length > 24) {
        use.remove();
        continue;
      }
      budget -= source.querySelectorAll('*').length + 1;
      if (budget < 0) throw new Error('Too many nested SVG references.');
      const make = (name: string) => svg.ownerDocument.createElementNS(ns, name);
      const group = make('g');
      for (const a of use.attributes) {
        if (!['href', 'x', 'y', 'width', 'height'].includes(a.localName)) group.setAttributeNS(a.namespaceURI, a.name, a.value);
      }
      const offset = make('g');
      offset.setAttribute('transform', `translate(${parseFloat(use.getAttribute('x')!) || 0} ${parseFloat(use.getAttribute('y')!) || 0})`);
      const clone = source.cloneNode(true) as Element;
      if (source.localName === 'symbol') {
        const viewport = make('svg');
        for (const a of clone.attributes) viewport.setAttributeNS(a.namespaceURI, a.name, a.value);
        for (const dim of ['width', 'height']) if (use.hasAttribute(dim)) viewport.setAttribute(dim, use.getAttribute(dim)!);
        viewport.append(...clone.childNodes);
        offset.append(viewport);
      } else offset.append(clone);
      group.append(offset);
      expand(group, [...ancestors, ref]);
      use.replaceWith(group);
    }
  };
  expand(svg, []);
}

function geometry(el: SVGGeometryElement) {
  const tag = el.localName;
  if (tag === 'path') return el.getAttribute('d') ?? '';
  if (tag === 'polygon' || tag === 'polyline') {
    const points = (el as SVGPolylineElement).points;
    return 'M' + Array.from(points, (p) => `${p.x} ${p.y}`).join(' ') + (tag === 'polygon' ? 'Z' : '');
  }
  if (tag === 'line') {
    const a = el.getPointAtLength(0), b = el.getPointAtLength(el.getTotalLength());
    return `M${a.x} ${a.y}L${b.x} ${b.y}`;
  }
  const { x, y, width: w, height: h } = el.getBBox();
  const r = el as SVGRectElement;
  const a = tag === 'rect' ? r.rx.baseVal.value : w / 2;
  const b = tag === 'rect' ? r.ry.baseVal.value : h / 2;
  const rx = Math.min(w / 2, a || b), ry = Math.min(h / 2, b || a);
  if (!rx || !ry) return `M${x} ${y}h${w}v${h}h${-w}Z`;
  const arc = `a${rx} ${ry} 0 0 1 `;
  const dx = w - 2 * rx, dy = h - 2 * ry;
  return `M${x + rx} ${y}${dx ? 'h' + dx : ''}${arc}${rx} ${ry}${dy ? 'v' + dy : ''}${arc}${-rx} ${ry}` +
    `${dx ? 'h' + -dx : ''}${arc}${-rx} ${-ry}${dy ? 'v' + -dy : ''}${arc}${rx} ${-ry}Z`;
}

/** Imports the geometry of an SVG document as design objects (fills and outlines). */
export function importSvg(d: Design, text: string, asArtwork: boolean): EmbObject[] {
  const parser = new DOMParser();
  let root = parser.parseFromString(text, 'image/svg+xml').documentElement;
  if (root.localName === 'svg' && !root.namespaceURI) {
    // SVG snippets copied from HTML often omit the XML namespace.
    root.setAttribute('xmlns', ns);
    root = parser.parseFromString(new XMLSerializer().serializeToString(root), 'image/svg+xml').documentElement;
  }
  if (root.localName !== 'svg' || root.namespaceURI !== ns) throw new Error('Not an SVG file');
  // Measure in an isolated document. visibility:hidden would be inherited by
  // every shape. Keep SVG styles, scripts and external resources out of the app.
  const host = document.createElement('iframe');
  host.setAttribute('sandbox', 'allow-same-origin');
  host.style.cssText = 'position:fixed;left:-99999px;top:0;width:1000px;height:1000px;pointer-events:none';
  document.body.appendChild(host);
  const items: { paths: Path[]; name: string; rule: 'evenodd' | 'nonzero'; fill: string | null; stroke: string | null; strokeW: number }[] = [];
  try {
    const frame = host.contentDocument!;
    const policy = frame.createElement('meta');
    policy.httpEquiv = 'Content-Security-Policy';
    policy.content = "default-src 'none'; style-src 'unsafe-inline'";
    frame.head.appendChild(policy);
    for (const wrapper of [frame.documentElement, frame.body]) {
      wrapper.style.cssText = 'all:initial!important;display:block!important;width:100%!important;height:100%!important';
    }
    const svg = frame.importNode(root, true);
    svg.querySelectorAll('script,foreignObject,image,animate,animateTransform,set,[data-mbro-preview]').forEach((el) => el.remove());
    expandUses(svg);
    frame.body.appendChild(svg);
    const style = (node: Element) => frame.defaultView!.getComputedStyle(node);
    const paint = (value: string) => {
      // Gradients cannot be sewn with one continuous thread. Retain the
      // element using its first visible solid stop as the editable colour.
      const id = /url\(["']?#([^"')]+)["']?\)/.exec(value)?.[1];
      if (id) {
        const stops = frame.getElementById(id)?.querySelectorAll('stop');
        for (const stop of stops ?? []) {
          const s = style(stop);
          const hex = cssToHex(s.stopColor);
          if (+s.stopOpacity && hex) return hex;
        }
      }
      return cssToHex(value);
    };
    const els = svg.querySelectorAll<SVGGeometryElement>('path,rect,circle,ellipse,line,polyline,polygon');
    els.forEach((el) => {
      if (el.closest('defs,clipPath,mask,symbol,pattern,marker')) return;
      if (typeof el.getTotalLength !== 'function') return;
      const cs = style(el);
      if (cs.visibility !== 'visible') return;
      for (let node: Element | null = el; node; node = node.parentElement) {
        const s = style(node);
        if (s.display === 'none' || +s.opacity === 0) return;
      }
      const fill = +cs.fillOpacity > 0 ? paint(cs.fill) : null;
      const stroke = +cs.strokeOpacity > 0 && parseFloat(cs.strokeWidth) > 0 ? paint(cs.stroke) : null;
      if (!fill && !stroke) return;
      const m = el.getScreenCTM();
      if (!m || !el.getTotalLength()) return;
      const scale = cs.vectorEffect === 'non-scaling-stroke' ? 1 : Math.sqrt(Math.abs(m.a * m.d - m.b * m.c));
      const paths = svgPaths(geometry(el), [m.a, m.b, m.c, m.d, m.e, m.f]);
      const name = el.getAttribute('inkscape:label') || el.getAttribute('aria-label') || el.querySelector('title')?.textContent ||
        el.id || el.closest('g[id]')?.id || '';
      const rule = cs.fillRule === 'evenodd' ? 'evenodd' : 'nonzero';
      const strokeW = parseFloat(cs.strokeWidth) * scale;
      const filled = paths.filter((p) => {
        if (!fill || p.nodes.length < 3) return false;
        // Signed area can vanish for two lobes of a self-crossing path.
        const points = flattenPath(p, 1), a = points[0];
        const b = points.find((q) => q.x !== a.x || q.y !== a.y);
        return b && points.some((q) => Math.abs((b.x - a.x) * (q.y - a.y) - (b.y - a.y) * (q.x - a.x)) > 1e-8);
      });
      // SVG closes open fills implicitly. Never sew that extra edge.
      const shared = filled.every((p) => p.closed);
      if (filled.length) items.push({
        paths: shared ? filled : filled.map((p) => ({ closed: true, nodes: structuredClone(p.nodes) })),
        name, rule, fill, stroke: shared ? stroke : null, strokeW,
      });
      if (stroke) for (const path of paths) {
        if (shared && filled.includes(path)) continue;
        items.push({ paths: [path], name, rule, fill: null, stroke, strokeW });
      }
    });
  } finally {
    host.remove();
  }
  if (!items.length) return [];
  // px (96 dpi) -> mm, then centre and fit into the hoop if needed
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const it of items) for (const p of it.paths) for (const q of flattenPath(p, 1)) {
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
  const out: EmbObject[] = [];
  for (const it of items) {
    for (const path of it.paths) for (const n of path.nodes) {
      n.x = (n.x - cx) * k;
      n.y = (n.y - cy) * k;
      for (const h of [n.hi, n.ho]) if (h) { h.x *= k; h.y *= k; }
    }
    const parts = it.fill ? splitIslands(it.paths, it.rule) : [it.paths];
    for (const [part, paths] of parts.entries()) {
      const closed = paths[0].closed;
      const ci = ensureColor(d, (it.fill ?? it.stroke)!);
      const name = it.name ? it.name + (parts.length > 1 ? ` · ${part + 1}` : '') :
        `${closed ? 'Shape' : 'Line'} ${out.length + 1}`;
      const o = makeStyledObject(d, paths, closed, it.fill && !asArtwork ? 'tatami' : 'none', ci,
        it.stroke && !asArtwork ? 'auto' : 'none', Math.min(12, it.strokeW * k),
        it.stroke ? ensureColor(d, it.stroke) : ci, name);
      if (it.fill) o.fillRule = it.rule;
      if (asArtwork && !it.fill) {
        o.line = true;
        o.sp.width = Math.min(12, it.strokeW * k);
      }
      out.push(o);
    }
  }
  d.objects.push(...out);
  return out;
}

export function pathData(p: Path): string {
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
    const filled = hasFill(o);
    const stroke = o.stroke ?? (filled ? null : o);
    const width = stroke ? isLine(o) && o.sp.type === 'none' ? o.sp.width : strokeWidth(stroke.sp) : 0.4;
    const outline = stroke ? ` stroke="${palette(d)[stroke.ci] ?? '#000000'}" stroke-width="${width}" stroke-linejoin="round" stroke-linecap="round"` : '';
    out.push(`<path d="${dd}" fill="${filled ? c : 'none'}" fill-rule="${fillRule(o)}"${outline}/>`);
  }
  out.push(`</g>`);
  if (withStitches) {
    out.push(`<g id="stitches" fill="none" stroke-width="0.2" stroke-linecap="round">`);
    const manual = new Set(d.objects.filter((o) => o.kind === 'manual').map((o) => o.id));
    let ci = 0, cur: string[] = [], preview = false;
    const flush = () => {
      if (cur.length > 1) out.push(`<polyline${preview ? ' data-mbro-preview="true"' : ''} stroke="${plan.colors[ci] ?? '#000'}" points="${cur.join(' ')}"/>`);
      cur = [];
    };
    for (let i = 0; i < plan.x.length; i++) {
      if (plan.c[i] === ST) {
        const nextPreview = !manual.has(plan.o[i]);
        if (nextPreview !== preview) flush();
        preview = nextPreview;
        cur.push(`${plan.x[i].toFixed(2)},${plan.y[i].toFixed(2)}`);
      } else {
        flush();
        if (plan.c[i] === COLOR) ci++;
      }
    }
    flush();
    out.push(`</g>`);
  }
  out.push(`</svg>`);
  return out.join('\n');
}
