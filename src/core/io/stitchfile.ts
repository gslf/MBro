// Machine file formats: Janome/Elna JEF (primary), Tajima DST and Melco EXP.
// The JEF writer follows the layout documented by the pyembroidery project.

import { Plan, ST, JUMP, TRIM, COLOR, STOP, END } from '../stitch/plan';
import { JANOME_THREADS, colorDistance, hexToRgb, threadByIndex } from '../threads';

/** A decoded stitch file: absolute positions in mm (Y down) plus commands. */
export interface StitchFile {
  x: number[];
  y: number[];
  c: number[];
  colors: string[];
}

class ByteWriter {
  private buf: number[] = [];
  u8(v: number) {
    this.buf.push(v & 0xff);
  }
  i32(v: number) {
    this.buf.push(v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >> 24) & 0xff);
  }
  bytes(...v: number[]) {
    for (const b of v) this.buf.push(b & 0xff);
  }
  ascii(s: string) {
    for (let i = 0; i < s.length; i++) this.buf.push(s.charCodeAt(i) & 0x7f);
  }
  get length() {
    return this.buf.length;
  }
  out(): Uint8Array {
    return Uint8Array.from(this.buf);
  }
}

/** Integer records in 0.1 mm units, centred if requested. */
interface IntRecs {
  x: number[];
  y: number[];
  c: number[];
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

function toUnits(plan: Plan, center: boolean): IntRecs {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < plan.x.length; i++) {
    if (plan.c[i] !== ST) continue;
    minX = Math.min(minX, plan.x[i]);
    maxX = Math.max(maxX, plan.x[i]);
    minY = Math.min(minY, plan.y[i]);
    maxY = Math.max(maxY, plan.y[i]);
  }
  if (minX === Infinity) minX = maxX = minY = maxY = 0;
  const ox = center ? (minX + maxX) / 2 : 0, oy = center ? (minY + maxY) / 2 : 0;
  const r: IntRecs = { x: [], y: [], c: plan.c.slice(), minX: 0, maxX: 0, minY: 0, maxY: 0 };
  let a = Infinity, b = -Infinity, c = Infinity, d = -Infinity;
  for (let i = 0; i < plan.x.length; i++) {
    const x = Math.round((plan.x[i] - ox) * 10), y = Math.round((plan.y[i] - oy) * 10);
    r.x.push(x);
    r.y.push(y);
    if (plan.c[i] === ST) {
      a = Math.min(a, x);
      b = Math.max(b, x);
      c = Math.min(c, y);
      d = Math.max(d, y);
    }
  }
  if (a === Infinity) a = b = c = d = 0;
  r.minX = a;
  r.maxX = b;
  r.minY = c;
  r.maxY = d;
  return r;
}

// ---------------------------------------------------------------------------
// JEF
// ---------------------------------------------------------------------------
export interface JefOptions {
  /** Write explicit trim commands (zero-length jumps). */
  trims: boolean;
  /** Number of zero-length jumps that make up one trim command. */
  trimCount: number;
  /** Move the design so that its centre is the hoop centre. */
  center: boolean;
  date?: Date;
  /** Hoop size in mm, used to pick the hoop code. */
  hoop?: { w: number; h: number };
}

export const JEF_DEFAULTS: JefOptions = { trims: true, trimCount: 3, center: true };

export const JEF_HOOPS = [
  { code: 0, w: 110, h: 110 },
  { code: 1, w: 50, h: 50 },
  { code: 2, w: 140, h: 200 },
  { code: 3, w: 126, h: 110 },
  { code: 4, w: 200, h: 200 },
];

function jefHoopCode(width: number, height: number, hoop?: { w: number; h: number }): number {
  if (hoop) {
    const m = JEF_HOOPS.find((h) => h.w === hoop.w && h.h === hoop.h);
    if (m && width <= m.w * 10 && height <= m.h * 10) return m.code;
  }
  if (width < 500 && height < 500) return 1;
  if (width < 1260 && height < 1100) return 3;
  if (width < 1400 && height < 2000) return 2;
  if (width < 2000 && height < 2000) return 4;
  return 0;
}

/** Janome thread index for each colour block; consecutive blocks never share an index. */
export function jefPalette(colors: string[]): number[] {
  const out: number[] = [];
  let lastIdx = -1, lastHex = '';
  for (const hex of colors) {
    const [r, g, b] = hexToRgb(hex);
    let best = 1, bd = Infinity, second = 1, sd = Infinity;
    for (const t of JANOME_THREADS) {
      const [tr, tg, tb] = hexToRgb(t.rgb);
      const d = colorDistance(r, g, b, tr, tg, tb);
      if (d < bd) {
        second = best;
        sd = bd;
        best = t.index;
        bd = d;
      } else if (d < sd) {
        second = t.index;
        sd = d;
      }
    }
    let idx = best;
    if (idx === lastIdx && hex.toUpperCase() !== lastHex) idx = second;
    out.push(idx);
    lastIdx = idx;
    lastHex = hex.toUpperCase();
  }
  return out;
}

/** The plan turned 90° clockwise about the hoop centre (for hoops used in landscape on the screen). */
export function rotatePlan(plan: Plan): Plan {
  const st = plan.stats;
  return {
    ...plan,
    x: plan.y.map((v) => -v),
    y: plan.x.slice(),
    stats: { ...st, x0: -st.y1, x1: -st.y0, y0: st.x0, y1: st.x1, width: st.height, height: st.width },
  };
}

export function writeJef(plan: Plan, options: Partial<JefOptions> = {}): Uint8Array {
  const opt = { ...JEF_DEFAULTS, ...options };
  const r = toUnits(plan, opt.center);

  // ---- stitch section ----
  const body = new ByteWriter();
  const threadIdx = jefPalette(plan.colors);
  const palette: number[] = [threadIdx[0] ?? 1];
  let colorBlock = 0, stopToggle = false;
  let xx = 0, yy = 0;
  const moveJump = (tx: number, ty: number) => {
    const sx = xx, sy = yy;
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(tx - sx), Math.abs(ty - sy)) / 127));
    for (let k = 1; k <= steps; k++) {
      const nx = Math.round(sx + ((tx - sx) * k) / steps), ny = Math.round(sy + ((ty - sy) * k) / steps);
      body.bytes(0x80, 0x02, nx - xx, -(ny - yy));
      xx = nx;
      yy = ny;
    }
  };
  for (let i = 0; i < r.c.length; i++) {
    const c = r.c[i], x = r.x[i], y = r.y[i];
    if (c === ST) {
      // a stitch that is too long for one record is reached with jumps first
      while (Math.abs(x - xx) > 127 || Math.abs(y - yy) > 127) {
        const dx = Math.max(-127, Math.min(127, x - xx)), dy = Math.max(-127, Math.min(127, y - yy));
        body.bytes(0x80, 0x02, dx, -dy);
        xx += dx;
        yy += dy;
      }
      body.bytes(x - xx, -(y - yy));
      xx = x;
      yy = y;
    } else if (c === JUMP) {
      if (x !== xx || y !== yy) moveJump(x, y);
    } else if (c === TRIM) {
      if (opt.trims) for (let k = 0; k < Math.max(1, opt.trimCount); k++) body.bytes(0x80, 0x02, 0, 0);
    } else if (c === COLOR) {
      body.bytes(0x80, 0x01, 0, 0);
      colorBlock++;
      palette.push(threadIdx[colorBlock] ?? 1);
      stopToggle = false;
    } else if (c === STOP) {
      body.bytes(0x80, 0x01, 0, 0);
      stopToggle = !stopToggle;
      palette.push(stopToggle ? 0 : threadIdx[colorBlock] ?? 1);
    } else if (c === END) {
      break;
    }
  }
  body.bytes(0x80, 0x10);
  const stitchBytes = body.out();

  // ---- header ----
  const w = new ByteWriter();
  const n = palette.length;
  w.i32(0x74 + n * 8);
  w.i32(0x14);
  const d = opt.date ?? new Date();
  const p2 = (v: number) => String(v).padStart(2, '0');
  w.ascii(`${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`);
  w.u8(0);
  w.u8(0);
  w.i32(n);
  w.i32(stitchBytes.length / 2);
  const width = r.maxX - r.minX, height = r.maxY - r.minY;
  w.i32(jefHoopCode(width, height, opt.hoop));
  // extents from the hoop centre: left, top, right, bottom (file Y points up)
  const left = Math.max(0, -r.minX), right = Math.max(0, r.maxX), top = Math.max(0, -r.minY), bottom = Math.max(0, r.maxY);
  w.i32(left);
  w.i32(top);
  w.i32(right);
  w.i32(bottom);
  const edge = (hw: number, hh: number) => {
    const l = hw - left, t = hh - top, rr = hw - right, b = hh - bottom;
    if (Math.min(l, t, rr, b) >= 0) {
      w.i32(l);
      w.i32(t);
      w.i32(rr);
      w.i32(b);
    } else {
      for (let k = 0; k < 4; k++) w.i32(-1);
    }
  };
  edge(550, 550);
  edge(250, 250);
  edge(700, 1000);
  edge(700, 1000);
  for (const t of palette) w.i32(t);
  for (let k = 0; k < n; k++) w.i32(0x0d);
  const head = w.out();
  const out = new Uint8Array(head.length + stitchBytes.length);
  out.set(head, 0);
  out.set(stitchBytes, head.length);
  return out;
}

const s8 = (v: number) => (v > 127 ? v - 256 : v);

export function readJef(data: Uint8Array): StitchFile {
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const offset = dv.getUint32(0, true);
  const count = dv.getUint32(0x18, true);
  if (offset > data.length || count > 5000) throw new Error('Not a valid JEF file');
  const pal: number[] = [];
  for (let i = 0; i < count; i++) pal.push(dv.getUint32(0x74 + i * 4, true) % 79);
  const f: StitchFile = { x: [], y: [], c: [], colors: [] };
  let slot = 0;
  const color = (i: number) => threadByIndex(i)?.rgb ?? '#000000';
  f.colors.push(color(pal[slot++] ?? 1));
  let x = 0, y = 0, i = offset;
  let pendingJumps = 0;
  while (i + 1 < data.length) {
    const b0 = data[i], b1 = data[i + 1];
    i += 2;
    if (b0 !== 0x80) {
      x += s8(b0);
      y -= s8(b1);
      f.x.push(x / 10);
      f.y.push(y / 10);
      f.c.push(ST);
      pendingJumps = 0;
      continue;
    }
    if (b1 === 0x10) break;
    if (i + 1 >= data.length) break;
    const dx = s8(data[i]), dy = s8(data[i + 1]);
    i += 2;
    if (b1 === 0x01) {
      const idx = pal[slot++];
      const hex = color(idx || 1);
      f.x.push(x / 10);
      f.y.push(y / 10);
      if (idx === 0 || hex === f.colors[f.colors.length - 1]) {
        f.c.push(STOP);
      } else {
        f.c.push(COLOR);
        f.colors.push(hex);
      }
    } else if (b1 === 0x02 || b1 === 0x04 || b1 === 0x06) {
      x += dx;
      y -= dy;
      if (dx === 0 && dy === 0) {
        pendingJumps++;
        if (pendingJumps === 1) {
          f.x.push(x / 10);
          f.y.push(y / 10);
          f.c.push(TRIM);
        }
      } else {
        f.x.push(x / 10);
        f.y.push(y / 10);
        f.c.push(JUMP);
      }
    } else {
      break;
    }
  }
  f.x.push(x / 10);
  f.y.push(y / 10);
  f.c.push(END);
  return f;
}

// ---------------------------------------------------------------------------
// DST (Tajima)
// ---------------------------------------------------------------------------
function dstRecord(x: number, y: number, jump: boolean): [number, number, number] {
  y = -y;
  let b0 = 0, b1 = 0, b2 = 3;
  if (jump) b2 |= 0x80;
  if (x > 40) { b2 |= 4; x -= 81; }
  if (x < -40) { b2 |= 8; x += 81; }
  if (x > 13) { b1 |= 4; x -= 27; }
  if (x < -13) { b1 |= 8; x += 27; }
  if (x > 4) { b0 |= 4; x -= 9; }
  if (x < -4) { b0 |= 8; x += 9; }
  if (x > 1) { b1 |= 1; x -= 3; }
  if (x < -1) { b1 |= 2; x += 3; }
  if (x > 0) { b0 |= 1; x -= 1; }
  if (x < 0) { b0 |= 2; x += 1; }
  if (y > 40) { b2 |= 0x20; y -= 81; }
  if (y < -40) { b2 |= 0x10; y += 81; }
  if (y > 13) { b1 |= 0x20; y -= 27; }
  if (y < -13) { b1 |= 0x10; y += 27; }
  if (y > 4) { b0 |= 0x20; y -= 9; }
  if (y < -4) { b0 |= 0x10; y += 9; }
  if (y > 1) { b1 |= 0x80; y -= 3; }
  if (y < -1) { b1 |= 0x40; y += 3; }
  if (y > 0) { b0 |= 0x80; y -= 1; }
  if (y < 0) { b0 |= 0x40; y += 1; }
  return [b0, b1, b2];
}

export function writeDst(plan: Plan, name = 'design', center = true): Uint8Array {
  const r = toUnits(plan, center);
  const body = new ByteWriter();
  let xx = 0, yy = 0, count = 0, colors = 0;
  const move = (x: number, y: number, jump: boolean) => {
    for (;;) {
      const dx = Math.max(-121, Math.min(121, x - xx)), dy = Math.max(-121, Math.min(121, y - yy));
      const final = dx === x - xx && dy === y - yy;
      body.bytes(...dstRecord(dx, dy, jump || !final));
      count++;
      xx += dx;
      yy += dy;
      if (final) break;
    }
  };
  for (let i = 0; i < r.c.length; i++) {
    const c = r.c[i];
    if (c === ST) move(r.x[i], r.y[i], false);
    else if (c === JUMP) move(r.x[i], r.y[i], true);
    else if (c === TRIM) {
      // conventional DST trim: three small jumps
      for (const [dx, dy] of [[2, 2], [-4, -4], [2, 2]]) {
        body.bytes(...dstRecord(dx, dy, true));
        count++;
      }
    } else if (c === COLOR || c === STOP) {
      body.bytes(0, 0, 0xc3);
      count++;
      colors++;
    } else if (c === END) break;
  }
  body.bytes(0, 0, 0xf3);
  const h = new ByteWriter();
  const pad = (v: number, n: number) => String(Math.abs(Math.round(v))).padStart(n, ' ');
  h.ascii(`LA:${name.replace(/[^\x20-\x7e]/g, '').slice(0, 16).padEnd(16, ' ')}\r`);
  h.ascii(`ST:${pad(count, 7)}\r`);
  h.ascii(`CO:${pad(colors, 3)}\r`);
  h.ascii(`+X:${pad(r.maxX, 5)}\r-X:${pad(r.minX, 5)}\r+Y:${pad(-r.minY, 5)}\r-Y:${pad(r.maxY, 5)}\r`);
  h.ascii(`AX:+${pad(xx, 5)}\rAY:+${pad(-yy, 5)}\rMX:+${pad(0, 5)}\rMY:+${pad(0, 5)}\rPD:******\r`);
  h.u8(0x1a);
  while (h.length < 512) h.u8(0x20);
  const head = h.out(), b = body.out();
  const out = new Uint8Array(head.length + b.length);
  out.set(head);
  out.set(b, head.length);
  return out;
}

const DEFAULT_COLORS = ['#0B2F84', '#FF0000', '#237336', '#FFCB00', '#000000', '#F669A0', '#65C2C8', '#B1704E', '#AB5A96', '#FF6600', '#889B9B', '#7FC21C'];

export function readDst(data: Uint8Array): StitchFile {
  const f: StitchFile = { x: [], y: [], c: [], colors: [DEFAULT_COLORS[0]] };
  let x = 0, y = 0, jumps = 0;
  for (let i = 512; i + 2 < data.length; i += 3) {
    const b0 = data[i], b1 = data[i + 1], b2 = data[i + 2];
    if ((b2 & 0xf3) === 0xf3) break;
    let dx = 0, dy = 0;
    if (b0 & 1) dx += 1;
    if (b0 & 2) dx -= 1;
    if (b0 & 4) dx += 9;
    if (b0 & 8) dx -= 9;
    if (b0 & 0x80) dy += 1;
    if (b0 & 0x40) dy -= 1;
    if (b0 & 0x20) dy += 9;
    if (b0 & 0x10) dy -= 9;
    if (b1 & 1) dx += 3;
    if (b1 & 2) dx -= 3;
    if (b1 & 4) dx += 27;
    if (b1 & 8) dx -= 27;
    if (b1 & 0x80) dy += 3;
    if (b1 & 0x40) dy -= 3;
    if (b1 & 0x20) dy += 27;
    if (b1 & 0x10) dy -= 27;
    if (b2 & 4) dx += 81;
    if (b2 & 8) dx -= 81;
    if (b2 & 0x20) dy += 81;
    if (b2 & 0x10) dy -= 81;
    x += dx;
    y -= dy;
    if ((b2 & 0xc3) === 0xc3) {
      f.x.push(x / 10);
      f.y.push(y / 10);
      f.c.push(COLOR);
      f.colors.push(DEFAULT_COLORS[f.colors.length % DEFAULT_COLORS.length]);
      jumps = 0;
    } else if (b2 & 0x80) {
      jumps++;
      if (jumps === 3) {
        f.x.push(x / 10);
        f.y.push(y / 10);
        f.c.push(TRIM);
      }
      f.x.push(x / 10);
      f.y.push(y / 10);
      f.c.push(JUMP);
    } else {
      jumps = 0;
      f.x.push(x / 10);
      f.y.push(y / 10);
      f.c.push(ST);
    }
  }
  f.x.push(x / 10);
  f.y.push(y / 10);
  f.c.push(END);
  return f;
}

// ---------------------------------------------------------------------------
// EXP (Melco)
// ---------------------------------------------------------------------------
export function writeExp(plan: Plan, center = true): Uint8Array {
  const r = toUnits(plan, center);
  const w = new ByteWriter();
  let xx = 0, yy = 0;
  const move = (x: number, y: number, jump: boolean) => {
    for (;;) {
      const dx = Math.max(-127, Math.min(127, x - xx)), dy = Math.max(-127, Math.min(127, y - yy));
      const final = dx === x - xx && dy === y - yy;
      if (jump || !final) w.bytes(0x80, 0x04);
      w.bytes(dx, -dy);
      xx += dx;
      yy += dy;
      if (final) break;
    }
  };
  for (let i = 0; i < r.c.length; i++) {
    const c = r.c[i];
    if (c === ST) move(r.x[i], r.y[i], false);
    else if (c === JUMP) move(r.x[i], r.y[i], true);
    else if (c === TRIM) w.bytes(0x80, 0x80, 0x07, 0x00);
    else if (c === COLOR || c === STOP) w.bytes(0x80, 0x01, 0x00, 0x00);
    else if (c === END) break;
  }
  return w.out();
}

export function readExp(data: Uint8Array): StitchFile {
  const f: StitchFile = { x: [], y: [], c: [], colors: [DEFAULT_COLORS[0]] };
  let x = 0, y = 0, i = 0;
  const push = (c: number) => {
    f.x.push(x / 10);
    f.y.push(y / 10);
    f.c.push(c);
  };
  while (i + 1 < data.length) {
    const b0 = data[i], b1 = data[i + 1];
    i += 2;
    if (b0 !== 0x80) {
      x += s8(b0);
      y -= s8(b1);
      push(ST);
      continue;
    }
    if (i + 1 >= data.length) break;
    const dx = s8(data[i]), dy = s8(data[i + 1]);
    i += 2;
    if (b1 === 0x80) push(TRIM);
    else if (b1 === 0x01) {
      push(COLOR);
      f.colors.push(DEFAULT_COLORS[f.colors.length % DEFAULT_COLORS.length]);
    } else if (b1 === 0x04 || b1 === 0x02) {
      x += dx;
      y -= dy;
      push(JUMP);
    }
  }
  push(END);
  return f;
}

// ---------------------------------------------------------------------------
// Import-only formats (to convert purchased designs to JEF)
// ---------------------------------------------------------------------------
/** Brother PEC thread palette (colour index -> RGB). */
const PEC_COLORS = ['#000000', '#0E1F7C', '#0A55A3', '#008777', '#4B6BAF', '#ED171F', '#D15C00', '#913697', '#E49ACB', '#915FAC', '#9ED67D', '#E8A900', '#FEBA35', '#FFFF00', '#70BC1F', '#BA9800', '#A8A8A8', '#7D6F00', '#FFFFB3', '#4F5556', '#000000', '#0B3D91', '#770176', '#293133', '#2A1301', '#F64A8A', '#B27624', '#FCBBC5', '#FE370F', '#F0F0F0', '#6A1C8A', '#A8DDC4', '#2584BB', '#FEB343', '#FFF36B', '#D0A660', '#D15400', '#66BA49', '#134A46', '#878787', '#D8CCC6', '#435607', '#FDD9DE', '#F993BC', '#003822', '#B2AFD4', '#686AB0', '#EFE3B9', '#F73866', '#B54B64', '#132B1A', '#C70156', '#FE9E32', '#A8DEEB', '#00673E', '#4E2990', '#2F7E20', '#FFCCCC', '#FFD911', '#095BA6', '#F0F970', '#E3F35B', '#FF9900', '#FFF08D', '#FFC8C8'];
/** Janome SEW thread palette. */
const SEW_COLORS = ['#000000', '#000000', '#FFFFFF', '#FFFF17', '#FAA060', '#5C7649', '#40C030', '#65C2C8', '#AC80BE', '#F5BCCB', '#FF0000', '#C08000', '#0000F0', '#E4C35D', '#A52A2A', '#D5B0D4', '#FCF294', '#F0D0C0', '#FFC000', '#C9A480', '#9B3D4B', '#A0B8CC', '#7FC21C', '#B9B9B9', '#A0A0A0', '#98D6BD', '#B8F0F0', '#368BA0', '#4F83AB', '#386A91', '#00206B', '#E5C5CA', '#F9676B', '#E3311F', '#E2A188', '#B59474', '#E4CF99', '#E1CB00', '#E1ADD4', '#C3007E', '#80004B', '#A060B0', '#C04020', '#CAE0C0', '#899856', '#00AA00', '#218A21', '#5DAE94', '#4CBF8F', '#007772', '#707070', '#F2FFFF', '#B15818', '#CB8A07', '#F7927B', '#98692D', '#A27148', '#7B554A', '#4F3946', '#523A97', '#0000A0', '#0096DE', '#B2DD53', '#FA8FBB', '#DE649E', '#B55066', '#5E5747', '#4C881F', '#E4DC79', '#CB8A1A', '#C6AA42', '#ECB02C', '#F88040', '#FFE505', '#FA7A7A', '#6BE000', '#386CAE', '#D0BAB0', '#E3BE81'];

const s12 = (v: number) => ((v & 0xfff) > 0x7ff ? (v & 0xfff) - 0x1000 : v & 0xfff);
const s7 = (v: number) => (v > 63 ? v - 128 : v);
const s16 = (v: number) => (v > 0x7fff ? v - 0x10000 : v);

class Rec {
  f: StitchFile = { x: [], y: [], c: [], colors: [] };
  x = 0;
  y = 0;
  private n = 0;
  constructor(private palette: string[]) {}
  private push(c: number) {
    this.f.x.push(this.x / 10);
    this.f.y.push(this.y / 10);
    this.f.c.push(c);
  }
  stitch(dx: number, dy: number) {
    this.x += dx;
    this.y += dy;
    this.push(ST);
  }
  move(dx: number, dy: number) {
    this.x += dx;
    this.y += dy;
    this.push(JUMP);
  }
  trim() {
    this.push(TRIM);
  }
  color() {
    this.push(COLOR);
    this.n++;
  }
  done(colors: string[]): StitchFile {
    this.push(END);
    const out: string[] = [];
    for (let i = 0; i <= this.n; i++) out.push(colors[i] ?? this.palette[i % this.palette.length]);
    this.f.colors = out;
    return this.f;
  }
}

/** Brother / Babylock / Bernina PES (any version: only the embedded PEC block is read) and bare PEC. */
export function readPes(data: Uint8Array): StitchFile {
  const tag = String.fromCharCode(...data.slice(0, 8));
  let pec: number;
  if (tag === '#PEC0001') pec = 8;
  else if (tag.startsWith('#PES')) pec = data[8] | (data[9] << 8) | (data[10] << 16) | (data[11] << 24);
  else throw new Error('Not a PES / PEC file');
  if (pec <= 0 || pec + 532 > data.length) throw new Error('PES file has no stitch block');
  const changes = data[pec + 48];
  const count = changes === 0xff ? 0 : changes + 1;
  const colors: string[] = [];
  for (let i = 0; i < count; i++) colors.push(PEC_COLORS[data[pec + 49 + i] % PEC_COLORS.length]);
  let i = pec + 49 + count + (0x1d0 - (count - 1)) + 3 + 0x0b;
  const r = new Rec(PEC_COLORS);
  while (i + 1 < data.length) {
    let v1 = data[i++], v2 = data[i++];
    if (v1 === 0xff && v2 === 0x00) break;
    if (v1 === 0xfe && v2 === 0xb0) {
      i++;
      r.color();
      continue;
    }
    let jump = false, trim = false, x: number, y: number;
    if (v1 & 0x80) {
      if (v1 & 0x20) trim = true;
      if (v1 & 0x10) jump = true;
      x = s12((v1 << 8) | v2);
      if (i >= data.length) break;
      v2 = data[i++];
    } else x = s7(v1);
    if (v2 & 0x80) {
      if (v2 & 0x20) trim = true;
      if (v2 & 0x10) jump = true;
      if (i >= data.length) break;
      y = s12((v2 << 8) | data[i++]);
    } else y = s7(v2);
    if (jump) r.move(x, y);
    else if (trim) {
      r.trim();
      r.move(x, y);
    } else r.stitch(x, y);
  }
  return r.done(colors);
}

/** Janome / Elna / Kenmore SEW (older machines). */
export function readSew(data: Uint8Array): StitchFile {
  const n = data[0] | (data[1] << 8);
  const colors: string[] = [];
  for (let k = 0; k < n && 3 + k * 2 < data.length; k++) colors.push(SEW_COLORS[(data[2 + k * 2] | (data[3 + k * 2] << 8)) % SEW_COLORS.length]);
  const r = new Rec(SEW_COLORS);
  let i = 0x1d78;
  while (i + 1 < data.length) {
    const b0 = data[i], b1 = data[i + 1];
    i += 2;
    if (b0 !== 0x80) {
      r.stitch(s8(b0), -s8(b1));
      continue;
    }
    if (i + 1 >= data.length) break;
    const dx = s8(data[i]), dy = -s8(data[i + 1]);
    i += 2;
    if (b1 & 1) r.color();
    else if (b1 === 0x04 || b1 === 0x02) r.move(dx, dy);
    else if (b1 === 0x10) r.stitch(dx, dy);
    else break;
  }
  return r.done(colors);
}

/** Janome JPX (stitch part only). */
export function readJpx(data: Uint8Array): StitchFile {
  const start = data[0] | (data[1] << 8) | (data[2] << 16) | (data[3] << 24);
  const r = new Rec(DEFAULT_COLORS);
  let i = start;
  while (i + 1 < data.length) {
    const b0 = data[i], b1 = data[i + 1];
    i += 2;
    if (b0 !== 0x80) {
      r.stitch(s8(b0), -s8(b1));
      continue;
    }
    if (i + 1 >= data.length) break;
    const dx = s8(data[i]), dy = -s8(data[i + 1]);
    i += 2;
    if (b1 === 0x02) r.move(dx, dy);
    else if (b1 === 0x01) {
      r.color();
      if (dx !== 0 && dy !== 0) r.move(dx, dy);
    } else break;
  }
  return r.done([]);
}

/** Singer / Compucon XXX. */
export function readXxx(data: Uint8Array): StitchFile {
  const n = data[0x27] | (data[0x28] << 8);
  const r = new Rec(DEFAULT_COLORS);
  let i = 0x100;
  while (i < data.length) {
    const b1 = data[i++];
    if (b1 === 0x7d || b1 === 0x7e) {
      r.move(s16(data[i] | (data[i + 1] << 8)), -s16(data[i + 2] | (data[i + 3] << 8)));
      i += 4;
      continue;
    }
    const b2 = data[i++];
    if (b1 !== 0x7f) {
      r.stitch(s8(b1), -s8(b2));
      continue;
    }
    const b3 = data[i++], b4 = data[i++];
    if (b2 === 0x01) r.move(s8(b3), -s8(b4));
    else if (b2 === 0x03) {
      r.trim();
      if (s8(b3) !== 0 || s8(b4) !== 0) r.move(s8(b3), -s8(b4));
    } else if (b2 === 0x08 || (b2 >= 0x0a && b2 <= 0x17)) r.color();
    else break;
  }
  i += 2;
  const colors: string[] = [];
  for (let k = 0; k < n && i + 3 < data.length; k++, i += 4) colors.push('#' + [data[i + 1], data[i + 2], data[i + 3]].map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase());
  return r.done(colors);
}

export const STITCH_EXTENSIONS = ['jef', 'dst', 'exp', 'pes', 'pec', 'sew', 'jpx', 'xxx'];

export function readStitchFile(name: string, data: Uint8Array): StitchFile {
  const ext = name.toLowerCase().split('.').pop();
  if (ext === 'jef') return readJef(data);
  if (ext === 'dst') return readDst(data);
  if (ext === 'exp') return readExp(data);
  if (ext === 'pes' || ext === 'pec') return readPes(data);
  if (ext === 'sew') return readSew(data);
  if (ext === 'jpx') return readJpx(data);
  if (ext === 'xxx') return readXxx(data);
  throw new Error(`Unsupported stitch file type: .${ext}`);
}
