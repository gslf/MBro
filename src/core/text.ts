// Lettering: converts text + font + baseline settings into outline paths.

import opentype from 'opentype.js';
import { Mat, Path, Poly, Pt, matApply, matIdentity, simplify } from './geom';
import { TextParams } from './model';

export interface FontEntry {
  id: string;
  name: string;
  url?: string;
  font?: any;
  /** Recommended letter height range in mm. */
  min: number;
  max: number;
}

export const FONTS: FontEntry[] = [];

export function registerFont(entry: FontEntry) {
  const i = FONTS.findIndex((f) => f.id === entry.id);
  if (i >= 0) FONTS[i] = entry;
  else FONTS.push(entry);
}

export async function loadFont(id: string): Promise<FontEntry | undefined> {
  const f = FONTS.find((x) => x.id === id);
  if (!f) return undefined;
  if (!f.font && f.url) {
    const buf = await (await fetch(f.url)).arrayBuffer();
    f.font = opentype.parse(buf);
  }
  return f;
}

export function addFontFromBuffer(name: string, buf: ArrayBuffer): FontEntry {
  const font = opentype.parse(buf);
  const id = 'user:' + name;
  const entry: FontEntry = { id, name: name.replace(/\.(ttf|otf|woff)$/i, ''), font, min: 8, max: 80 };
  registerFont(entry);
  return entry;
}

export function defaultText(): TextParams {
  return {
    text: 'MBro',
    font: FONTS[0]?.id ?? '',
    size: 15,
    spacing: 0,
    lineSpacing: 1.5,
    baseline: 'line',
    radius: 40,
    align: 'center',
    widthPct: 100,
    slant: 0,
    envelope: 'none',
    envelopeAmount: 0.3,
    m: matIdentity(),
  };
}

function glyphContours(glyph: any, fontSize: number, step: number): Poly[] {
  const path = glyph.getPath(0, 0, fontSize);
  const out: Poly[] = [];
  let cur: Poly = [];
  let last: Pt = { x: 0, y: 0 };
  const close = () => {
    if (cur.length >= 3) out.push(cur);
    cur = [];
  };
  for (const c of path.commands) {
    if (c.type === 'M') {
      close();
      last = { x: c.x, y: c.y };
      cur.push(last);
    } else if (c.type === 'L') {
      last = { x: c.x, y: c.y };
      cur.push(last);
    } else if (c.type === 'Q') {
      const p0 = last;
      const len = Math.hypot(c.x1 - p0.x, c.y1 - p0.y) + Math.hypot(c.x - c.x1, c.y - c.y1);
      const n = Math.max(2, Math.min(40, Math.ceil(len / step)));
      for (let i = 1; i <= n; i++) {
        const t = i / n, u = 1 - t;
        cur.push({ x: u * u * p0.x + 2 * u * t * c.x1 + t * t * c.x, y: u * u * p0.y + 2 * u * t * c.y1 + t * t * c.y });
      }
      last = { x: c.x, y: c.y };
    } else if (c.type === 'C') {
      const p0 = last;
      const len = Math.hypot(c.x1 - p0.x, c.y1 - p0.y) + Math.hypot(c.x2 - c.x1, c.y2 - c.y1) + Math.hypot(c.x - c.x2, c.y - c.y2);
      const n = Math.max(2, Math.min(60, Math.ceil(len / step)));
      for (let i = 1; i <= n; i++) {
        const t = i / n, u = 1 - t;
        cur.push({
          x: u * u * u * p0.x + 3 * u * u * t * c.x1 + 3 * u * t * t * c.x2 + t * t * t * c.x,
          y: u * u * u * p0.y + 3 * u * u * t * c.y1 + 3 * u * t * t * c.y2 + t * t * t * c.y,
        });
      }
      last = { x: c.x, y: c.y };
    } else if (c.type === 'Z') {
      close();
    }
  }
  close();
  return out;
}

/** Generates the outline polygons of a text block (before the placement matrix). */
export function textPolys(tp: TextParams): Poly[] {
  const entry = FONTS.find((f) => f.id === tp.font) ?? FONTS.find((f) => f.font);
  const font = entry?.font;
  if (!font) return [];
  const capH = (font.tables.os2 && font.tables.os2.sCapHeight) || font.unitsPerEm * 0.7;
  const fontSize = (tp.size * font.unitsPerEm) / capH;
  const k = fontSize / font.unitsPerEm;
  const wScale = tp.widthPct / 100;
  const extra = (tp.spacing / 100) * tp.size;
  const slant = Math.tan((tp.slant * Math.PI) / 180);
  const lines = tp.text.split('\n');
  const polys: Poly[] = [];
  const vertical = tp.baseline === 'vertical';
  lines.forEach((line, li) => {
    const glyphs: any[] = font.stringToGlyphs(line);
    // advance positions
    const xs: number[] = [];
    let x = 0;
    glyphs.forEach((g, i) => {
      xs.push(x);
      let adv = (g.advanceWidth ?? font.unitsPerEm * 0.5) * k * wScale;
      if (i + 1 < glyphs.length) adv += font.getKerningValue(g, glyphs[i + 1]) * k * wScale;
      x += adv + extra;
    });
    const W = Math.max(0, x - extra);
    const shift = tp.align === 'left' ? 0 : tp.align === 'right' ? -W : -W / 2;
    const lineY = li * tp.size * tp.lineSpacing;
    glyphs.forEach((g, i) => {
      const adv = (g.advanceWidth ?? 0) * k * wScale;
      const contours = glyphContours(g, fontSize, 0.25);
      const cx = xs[i] + adv / 2; // glyph centre along the baseline
      for (const c of contours) {
        const poly: Poly = [];
        for (const p of c) {
          // local coordinates relative to the glyph centre on the baseline
          const lx = p.x * wScale - adv / 2 - p.y * slant;
          const ly = p.y;
          let q: Pt;
          if (vertical) {
            q = { x: lx + li * tp.size * tp.lineSpacing * 1.2, y: ly + i * (tp.size * 1.35 + extra) };
          } else if (tp.baseline === 'line') {
            q = { x: cx + shift + lx, y: lineY + ly };
          } else {
            const up = tp.baseline === 'arc-up' || tp.baseline === 'circle-cw';
            const R = Math.max(tp.size * 0.6, tp.radius) + (up ? -lineY : lineY);
            const a = (cx + shift) / R;
            if (up) {
              const ox = R * Math.sin(a), oy = R - R * Math.cos(a);
              q = { x: ox + lx * Math.cos(a) - ly * Math.sin(a), y: oy + lx * Math.sin(a) + ly * Math.cos(a) - (R - Math.max(tp.size * 0.6, tp.radius)) };
            } else {
              const ox = R * Math.sin(a), oy = -R + R * Math.cos(a);
              q = { x: ox + lx * Math.cos(-a) - ly * Math.sin(-a), y: oy + lx * Math.sin(-a) + ly * Math.cos(-a) + (R - Math.max(tp.size * 0.6, tp.radius)) };
            }
          }
          poly.push(q);
        }
        polys.push(poly);
      }
    });
  });
  return applyEnvelope(polys, tp);
}

function applyEnvelope(polys: Poly[], tp: TextParams): Poly[] {
  if (tp.envelope === 'none' || !polys.length) return polys;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of polys) for (const q of p) {
    x0 = Math.min(x0, q.x);
    y0 = Math.min(y0, q.y);
    x1 = Math.max(x1, q.x);
    y1 = Math.max(y1, q.y);
  }
  const W = x1 - x0 || 1, H = y1 - y0 || 1, cy = (y0 + y1) / 2, amt = tp.envelopeAmount;
  return polys.map((p) =>
    p.map((q) => {
      const u = (q.x - x0) / W, v = (q.y - y0) / H;
      let y = q.y;
      switch (tp.envelope) {
        case 'bridge':
          y = q.y - (1 - v) * amt * H * Math.sin(Math.PI * u);
          break;
        case 'pennant':
          y = cy + (q.y - cy) * (1 - amt * u);
          break;
        case 'perspective':
          y = cy + (q.y - cy) * (1 - amt * Math.abs(2 * u - 1));
          break;
        case 'bulge':
          y = cy + (q.y - cy) * (1 + amt * Math.sin(Math.PI * u));
          break;
        case 'wave':
          y = q.y + amt * H * 0.5 * Math.sin(2 * Math.PI * u);
          break;
      }
      return { x: q.x, y };
    }),
  );
}

/** Outline paths of a text object, placed with its matrix. */
export function textPaths(tp: TextParams): Path[] {
  const m: Mat = tp.m;
  return textPolys(tp)
    .map((p) => simplify(p, 0.03, true))
    .filter((p) => p.length >= 3)
    .map((p) => ({ closed: true, nodes: p.map((q) => matApply(m, { x: q.x, y: q.y })) }));
}
