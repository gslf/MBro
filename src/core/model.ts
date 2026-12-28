// Design document model. Everything is plain JSON so that undo snapshots,
// project files and structured cloning stay trivial.

import { Mat, Path, Pt } from './geom';

export type OutlineType =
  | 'run'
  | 'triple'
  | 'backstitch'
  | 'stem'
  | 'sculpture'
  | 'zigzag'
  | 'estitch'
  | 'satinline'
  | 'motifrun'
  | 'applique';

export type FillType =
  | 'tatami'
  | 'satin'
  | 'contour'
  | 'spiral'
  | 'radial'
  | 'stipple'
  | 'cross'
  | 'motiffill'
  | 'zigzagfill'
  | 'trapunto';

/** `none` = artwork only (no stitches), `column` = two-rail satin, `manual` = raw needle points. */
export type StitchType = 'none' | OutlineType | FillType | 'column' | 'manual';

export const OUTLINE_TYPES: OutlineType[] = ['run', 'triple', 'backstitch', 'stem', 'sculpture', 'zigzag', 'estitch', 'satinline', 'motifrun', 'applique'];
export const FILL_TYPES: FillType[] = ['tatami', 'satin', 'contour', 'spiral', 'radial', 'stipple', 'cross', 'motiffill', 'zigzagfill', 'trapunto'];

export const STITCH_LABELS: Record<StitchType, string> = {
  none: 'None (artwork only)',
  run: 'Single run',
  triple: 'Triple run (bean)',
  backstitch: 'Backstitch',
  stem: 'Stem stitch',
  sculpture: 'Sculpture run',
  zigzag: 'Zigzag line',
  estitch: 'Blanket / E-stitch',
  satinline: 'Satin line',
  motifrun: 'Motif run',
  applique: 'Appliqué',
  tatami: 'Tatami fill',
  satin: 'Satin fill',
  contour: 'Contour fill',
  spiral: 'Spiral fill',
  radial: 'Radial fill',
  stipple: 'Stipple fill',
  cross: 'Cross-stitch fill',
  motiffill: 'Motif fill',
  zigzagfill: 'Zigzag fill',
  trapunto: 'Trapunto (open fill)',
  column: 'Satin column',
  manual: 'Manual stitches',
};

export const isFillType = (t: StitchType): t is FillType => (FILL_TYPES as string[]).includes(t);
export const isOutlineType = (t: StitchType): t is OutlineType => (OUTLINE_TYPES as string[]).includes(t);

export type UnderlayType = 'none' | 'center' | 'edge' | 'zigzag' | 'tatami' | 'center+zigzag' | 'edge+zigzag' | 'edge+tatami' | 'double-zigzag';

export type SplitPattern = 'standard' | 'brick' | 'diagonal' | 'chevron' | 'wave' | 'diamond' | 'random' | 'ripple';

export interface StitchParams {
  type: StitchType;
  /** Run / tatami stitch length (mm). */
  stitchLen: number;
  /** Row spacing = density (mm). */
  spacing: number;
  /** Stitch angle of fills (degrees, 0 = horizontal). */
  angle: number;
  /** Width of satin lines, zigzags, blanket and stem stitches (mm). */
  width: number;
  /** Explicit run band. Legacy single runs stored an unused width of 3 mm. */
  parallel?: boolean;
  /** Number of passes for runs, repetitions for bean stitches. */
  repeats: number;
  /** Tatami needle penetration pattern. */
  pattern: SplitPattern;
  /** Tatami row offset fraction (0..1). */
  offsetFrac: number;
  /** Pull compensation: fill rows / satin stitches are lengthened by this much (mm). */
  pullComp: number;
  underlay: UnderlayType;
  underlaySpacing: number;
  underlayLen: number;
  underlayInset: number;
  /** Satin stitches longer than this are split (mm). 0 disables auto split. */
  maxStitch: number;
  /** Jagged / feathered edge amplitude (mm). */
  feather: number;
  featherSide: 'both' | 'start' | 'end';
  /** Accordion spacing: 0 = even, 1 = spacing grows up to 5x across the shape. */
  gradient: number;
  gradientProfile: 'linear' | 'reverse' | 'center-dense' | 'center-open';
  /** Shorten every other stitch on the inside of tight satin curves. */
  shortening: boolean;
  /** Hand-stitch effect: random displacement of needle points (mm). */
  randomness: number;
  motif: string;
  motifSize: number;
  /** Ties (lock stitches) at the start / end of every stitched segment. */
  tieIn: boolean;
  tieOff: boolean;
  /** Start the object at the point closest to where the previous object ended. */
  closestJoin: boolean;
  /** Offset applied to the shape before stitching (mm, + grows / - shrinks). */
  inset: number;
}

export interface TextParams {
  text: string;
  font: string;
  /** Letter height (mm, capital height approximated by the font em size * 0.7). */
  size: number;
  /** Extra letter spacing as a percentage of the letter height. */
  spacing: number;
  lineSpacing: number;
  baseline: 'line' | 'arc-up' | 'arc-down' | 'circle-cw' | 'circle-ccw' | 'vertical';
  radius: number;
  align: 'left' | 'center' | 'right';
  /** Horizontal stretch (%) and slant (degrees) applied to every glyph. */
  widthPct: number;
  slant: number;
  /** Envelope effect applied to the whole text block. */
  envelope: 'none' | 'bridge' | 'pennant' | 'perspective' | 'wave' | 'bulge';
  envelopeAmount: number;
  /** Placement matrix (accumulates every transform applied to the object). */
  m: Mat;
}

export interface EmbObject {
  id: number;
  name: string;
  /** shape: any outline/fill. column: paths[0]/paths[1] are the two rails. */
  kind: 'shape' | 'column' | 'text' | 'manual';
  /** Retain the identity of closed centrelines even in artwork mode. */
  line?: boolean;
  fillRule?: 'nonzero' | 'evenodd';
  /** Manual paths can retain the machine's explicit travel between runs. */
  paths: (Path & { travelBefore?: 'jump' | 'trim' })[];
  /** Index into the active colourway palette. */
  ci: number;
  sp: StitchParams;
  /** Optional stroke: an outline stitched along the paths after the main stitches. */
  stroke?: { sp: StitchParams; ci: number };
  visible: boolean;
  locked: boolean;
  group: number;
  text?: TextParams;
  /** Insert a machine STOP after the object (thread is trimmed first). */
  stopAfter?: boolean;
  /** Connector to the next object. */
  trimAfter?: 'auto' | 'always' | 'never';
}

export const isLine = (o: EmbObject) => o.kind === 'shape' &&
  (o.line || isOutlineType(o.sp.type) || !o.paths.some((p) => p.closed));
export const hasFill = (o: EmbObject) => isFillType(o.sp.type) ||
  (o.sp.type === 'none' && !o.stroke && !isLine(o) && o.paths.some((p) => p.closed));
export const fillRule = (o: EmbObject) => o.kind === 'text' ? 'nonzero' : o.fillRule ?? 'evenodd';
export const isRun = (type: StitchType) => ['run', 'triple', 'backstitch', 'sculpture'].includes(type);
export const strokeWidth = (sp: StitchParams) => isRun(sp.type) && sp.parallel === undefined ? 0.4 :
  sp.type === 'motifrun' ? sp.motifSize : sp.width;

export interface Hoop {
  id: string;
  name: string;
  w: number;
  h: number;
}

export const HOOPS: Hoop[] = [
  { id: 'b50', name: '50 × 50 mm (free arm)', w: 50, h: 50 },
  { id: 'a110', name: '110 × 110 mm', w: 110, h: 110 },
  { id: 'a126', name: '126 × 110 mm (A)', w: 126, h: 110 },
  { id: 'sq140', name: '140 × 140 mm (SQ14)', w: 140, h: 140 },
  { id: 'b140', name: '140 × 200 mm (B / RE20)', w: 140, h: 200 },
  { id: 'fa100', name: '100 × 40 mm (FA10)', w: 100, h: 40 },
  { id: 're17', name: '170 × 200 mm (RE18/Elna 850)', w: 170, h: 200 },
  { id: 'sq200', name: '200 × 200 mm (SQ20)', w: 200, h: 200 },
  { id: 're28', name: '200 × 280 mm (RE28)', w: 200, h: 280 },
  { id: 're24', name: '240 × 200 mm (Elna 940)', w: 240, h: 200 },
  { id: 're36', name: '200 × 360 mm (RE36)', w: 200, h: 360 },
  { id: 'sq23', name: '230 × 230 mm (SQ23)', w: 230, h: 230 },
  { id: 'ge', name: '230 × 300 mm (GR)', w: 230, h: 300 },
  { id: 'custom', name: 'Custom…', w: 126, h: 110 },
];

export interface FabricPreset {
  id: string;
  name: string;
  /** Multipliers / values applied to newly created objects (and optionally the whole design). */
  pullComp: number;
  spacingScale: number;
  fillUnderlay: UnderlayType;
  satinUnderlay: UnderlayType;
  color: string;
  note: string;
}

export const FABRICS: FabricPreset[] = [
  { id: 'woven', name: 'Woven cotton (medium)', pullComp: 0.2, spacingScale: 1, fillUnderlay: 'edge+tatami', satinUnderlay: 'center+zigzag', color: '#F4F1EA', note: 'Tear-away stabilizer.' },
  { id: 'light', name: 'Lightweight woven / silk', pullComp: 0.15, spacingScale: 1.12, fillUnderlay: 'tatami', satinUnderlay: 'center', color: '#F7F4F2', note: 'Lighter density, light cut-away or wash-away.' },
  { id: 'denim', name: 'Denim / canvas', pullComp: 0.15, spacingScale: 0.95, fillUnderlay: 'edge+tatami', satinUnderlay: 'edge+zigzag', color: '#3B5B8A', note: 'Stable fabric, tear-away is enough.' },
  { id: 'jersey', name: 'Knit / T-shirt jersey', pullComp: 0.35, spacingScale: 1.05, fillUnderlay: 'edge+tatami', satinUnderlay: 'edge+zigzag', color: '#E9E9EC', note: 'Cut-away stabilizer, more pull compensation.' },
  { id: 'pique', name: 'Piqué / polo', pullComp: 0.4, spacingScale: 1, fillUnderlay: 'edge+tatami', satinUnderlay: 'double-zigzag', color: '#1F3F66', note: 'Cut-away plus heavier underlay to bridge the texture.' },
  { id: 'fleece', name: 'Fleece / sweatshirt', pullComp: 0.4, spacingScale: 0.95, fillUnderlay: 'edge+tatami', satinUnderlay: 'double-zigzag', color: '#8C8F96', note: 'Cut-away plus water-soluble topping.' },
  { id: 'towel', name: 'Terry towel', pullComp: 0.45, spacingScale: 0.9, fillUnderlay: 'edge+tatami', satinUnderlay: 'double-zigzag', color: '#F1E9DA', note: 'Water-soluble topping is essential.' },
  { id: 'leather', name: 'Leather / vinyl', pullComp: 0.1, spacingScale: 1.3, fillUnderlay: 'edge', satinUnderlay: 'center', color: '#5A3A22', note: 'Open density to avoid perforating the material.' },
  { id: 'cap', name: 'Cap / twill', pullComp: 0.3, spacingScale: 1, fillUnderlay: 'edge+tatami', satinUnderlay: 'center+zigzag', color: '#22252B', note: 'Digitize from the centre outwards.' },
];

export interface BackgroundImage {
  src: string; // data URL
  x: number;
  y: number;
  w: number;
  h: number;
  opacity: number;
  visible: boolean;
  locked: boolean;
}

export interface Colorway {
  name: string;
  colors: string[];
  fabric: string;
}

export interface DesignSettings {
  /** Connectors longer than this are trimmed (mm). */
  trimDist: number;
  /** Stitches shorter than this are removed (mm). */
  minStitch: number;
  /** Stitches longer than this are split (mm); JEF allows at most 12.7. */
  maxStitch: number;
  tieLen: number;
  fabric: string;
  /** Machine speed used for the run time estimate (stitches per minute). */
  spm: number;
  /** Seconds added to the estimate per colour change / trim. */
  colorChangeSec: number;
  trimSec: number;
}

export interface Design {
  app: 'mbro';
  version: 1;
  name: string;
  objects: EmbObject[];
  hoop: Hoop;
  hoopRotated: boolean;
  colorways: Colorway[];
  colorway: number;
  bg: BackgroundImage | null;
  settings: DesignSettings;
  nextId: number;
  nextGroup: number;
  notes: string;
}

export const DEFAULT_PALETTE = ['#0B2F84', '#FF0000', '#237336', '#FFCB00', '#000000', '#FFFFFF', '#F669A0', '#65C2C8', '#B1704E', '#AB5A96', '#FF6600', '#889B9B'];

export function defaultParams(type: StitchType): StitchParams {
  const p: StitchParams = {
    type,
    stitchLen: 2.5,
    spacing: 0.4,
    angle: 45,
    width: 3,
    repeats: 1,
    pattern: 'standard',
    offsetFrac: 0.25,
    pullComp: 0.2,
    underlay: 'none',
    underlaySpacing: 2.5,
    underlayLen: 2.5,
    underlayInset: 0.5,
    maxStitch: 7,
    feather: 0,
    featherSide: 'both',
    gradient: 0,
    gradientProfile: 'linear',
    shortening: true,
    randomness: 0,
    motif: 'star',
    motifSize: 5,
    tieIn: true,
    tieOff: true,
    closestJoin: true,
    inset: 0,
  };
  switch (type) {
    case 'tatami':
      p.stitchLen = 4;
      p.underlay = 'edge+tatami';
      break;
    case 'satin':
      p.underlay = 'edge+zigzag';
      break;
    case 'zigzagfill':
      p.spacing = 1.2;
      p.underlay = 'edge';
      break;
    case 'trapunto':
      p.stitchLen = 4;
      p.spacing = 2;
      p.pullComp = 0;
      break;
    case 'contour':
    case 'spiral':
      p.spacing = 0.8;
      p.stitchLen = 3;
      p.pullComp = 0;
      break;
    case 'radial':
      p.spacing = 0.7;
      p.pullComp = 0;
      break;
    case 'stipple':
      p.spacing = 3;
      p.stitchLen = 2;
      p.pullComp = 0;
      break;
    case 'cross':
      p.motifSize = 2;
      p.angle = 0;
      p.pullComp = 0;
      break;
    case 'motiffill':
      p.angle = 0;
      p.pullComp = 0;
      break;
    case 'satinline':
      p.underlay = 'center';
      break;
    case 'column':
      p.underlay = 'center+zigzag';
      break;
    case 'zigzag':
      p.spacing = 1.5;
      break;
    case 'estitch':
      p.spacing = 2.5;
      break;
    case 'stem':
      p.width = 1;
      p.stitchLen = 2;
      break;
    case 'sculpture':
      p.stitchLen = 3;
      p.repeats = 3;
      break;
    case 'triple':
      p.repeats = 3;
      break;
    case 'applique':
      p.width = 3.5;
      p.underlay = 'none';
      break;
  }
  return p;
}

export function newDesign(): Design {
  return {
    app: 'mbro',
    version: 1,
    name: 'Untitled',
    objects: [],
    hoop: { ...HOOPS[2] },
    hoopRotated: false,
    colorways: [{ name: 'Colorway 1', colors: DEFAULT_PALETTE.slice(), fabric: '#F4F1EA' }],
    colorway: 0,
    bg: null,
    settings: { trimDist: 3, minStitch: 0.4, maxStitch: 12, tieLen: 0.6, fabric: 'woven', spm: 600, colorChangeSec: 45, trimSec: 4 },
    nextId: 1,
    nextGroup: 1,
    notes: '',
  };
}

export const palette = (d: Design): string[] => d.colorways[d.colorway].colors;
export const colorOf = (d: Design, o: EmbObject): string => palette(d)[o.ci] ?? '#000000';
export const hoopSize = (d: Design): { w: number; h: number } => (d.hoopRotated ? { w: d.hoop.h, h: d.hoop.w } : { w: d.hoop.w, h: d.hoop.h });

/** Returns the palette index for a colour, adding it to every colourway when missing. */
export function ensureColor(d: Design, hex: string): number {
  hex = hex.toUpperCase();
  const pal = palette(d);
  const i = pal.indexOf(hex);
  if (i >= 0) return i;
  for (const cw of d.colorways) cw.colors.push(hex);
  return pal.length - 1;
}

export function makeObject(d: Design, kind: EmbObject['kind'], paths: Path[], type: StitchType, ci: number, name?: string): EmbObject {
  const sp = defaultParams(type);
  applyFabric(d, sp);
  return { id: d.nextId++, name: name ?? STITCH_LABELS[type], kind, paths, ci, sp, visible: true, locked: false, group: 0 };
}

/** Stroke widths below this are sewn as a running stitch, wider ones as satin (mm). */
export const AUTO_SATIN_MIN = 1;
export type StrokeChoice = 'none' | 'auto' | OutlineType;

/** Stitch parameters for a stroke of the given width; `auto` picks run or satin by width. */
export function strokeParams(d: Design, choice: StrokeChoice, width: number): StitchParams | null {
  if (choice === 'none') return null;
  const type: OutlineType = choice === 'auto' ? (width < AUTO_SATIN_MIN ? 'run' : 'satinline') : choice;
  const sp = defaultParams(type);
  applyFabric(d, sp);
  sp.width = Math.max(0.1, Math.min(12, width));
  if (isRun(type)) sp.parallel = choice !== 'auto';
  if (type === 'motifrun') sp.motifSize = Math.max(1, width);
  if (type === 'satinline') sp.underlay = width >= 4 ? 'center+zigzag' : width >= 1.8 ? 'center' : 'none';
  return sp;
}

/** Builds a new shape object from a fill choice and a stroke choice (vector-drawing style). */
export function makeStyledObject(d: Design, paths: Path[], closed: boolean, fill: StitchType, fillCi: number, stroke: StrokeChoice, strokeWidth: number, strokeCi: number, name?: string): EmbObject {
  const ssp = strokeParams(d, stroke, strokeWidth);
  if (closed) {
    const o = makeObject(d, 'shape', paths, fill, fillCi, name);
    if (ssp) o.stroke = { sp: ssp, ci: strokeCi };
    return o;
  }
  const o = makeObject(d, 'shape', paths, ssp ? ssp.type : 'none', strokeCi, name);
  o.line = true;
  if (ssp) o.sp = ssp;
  else o.sp.width = strokeWidth;
  return o;
}

/** Applies the current fabric preset to freshly created stitch parameters. */
export function applyFabric(d: Design, sp: StitchParams) {
  const f = FABRICS.find((x) => x.id === d.settings.fabric);
  if (!f) return;
  if (sp.pullComp > 0) sp.pullComp = f.pullComp;
  if (sp.type === 'tatami') {
    sp.underlay = f.fillUnderlay;
    sp.spacing = +(0.4 * f.spacingScale).toFixed(2);
  } else if (sp.type === 'satin') {
    sp.spacing = +(0.4 * f.spacingScale).toFixed(2);
  } else if (sp.type === 'column' || sp.type === 'satinline') {
    sp.underlay = sp.type === 'satinline' && f.satinUnderlay !== 'center' ? 'center' : f.satinUnderlay;
    sp.spacing = +(0.4 * f.spacingScale).toFixed(2);
  }
}

export const clone = <T>(v: T): T => (typeof structuredClone === 'function' ? structuredClone(v) : JSON.parse(JSON.stringify(v)));

export type { Pt, Path, Mat };
