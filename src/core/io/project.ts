import { Design, STITCH_LABELS, StitchParams, defaultParams, newDesign, palette } from '../model';
import { Pt } from '../geom';

const positive = (v: number) => Number.isFinite(v) && v > 0;
const point = (p: Pt) => Number.isFinite(p?.x) && Number.isFinite(p?.y);
const color = (s: string) => typeof s === 'string' && /^#[\da-f]{6}$/i.test(s);

// Use the model defaults as the list of required scalar fields.
function matchesFields<T extends object>(value: T, defaults: T) {
  return value && (Object.keys(defaults) as (keyof T)[]).every((key) =>
    typeof defaults[key] === 'number' ? Number.isFinite(value[key]) : typeof value[key] === typeof defaults[key]);
}

const params = defaultParams('none');
function validParams(sp: StitchParams) {
  return matchesFields(sp, params) && Object.hasOwn(STITCH_LABELS, sp.type) &&
    positive(sp.stitchLen) && positive(sp.spacing) && positive(sp.underlayLen) && positive(sp.underlaySpacing);
}

/** Check the document before replacing the current design or building a plan. */
export function readProject(raw: string): Design {
  const d = JSON.parse(raw) as Design;
  if (d?.app !== 'mbro') throw new Error('This is not an MBro project file.');
  if (d.version !== 1) throw new Error('Unsupported MBro project version.');
  if (!Array.isArray(d.objects) || typeof d.name !== 'string' ||
      !positive(d.hoop?.w) || !positive(d.hoop?.h) || !matchesFields(d.settings, newDesign().settings) ||
      d.settings.maxStitch < 0.1 || !Number.isInteger(d.colorway) ||
      !Array.isArray(d.colorways) || !d.colorways[d.colorway]?.colors?.length ||
      !d.colorways.every((cw) => Array.isArray(cw?.colors) && cw.colors.length === palette(d).length &&
        cw.colors.every(color) && color(cw.fabric))) {
    throw new Error('Invalid project settings or thread palette.');
  }
  if (d.bg && (typeof d.bg.src !== 'string' || !d.bg.src.startsWith('data:') ||
      !point(d.bg) || !positive(d.bg.w) || !positive(d.bg.h) || !Number.isFinite(d.bg.opacity))) {
    throw new Error('Invalid project backdrop.');
  }

  const ids = new Set<number>();
  if (!Number.isSafeInteger(d.nextId) || d.nextId < 1) d.nextId = 1;
  if (!Number.isSafeInteger(d.nextGroup) || d.nextGroup < 1) d.nextGroup = 1;
  for (const o of d.objects) {
    if (!Number.isSafeInteger(o?.id) || ids.has(o.id) || !Number.isSafeInteger(o.group) ||
        (o.line !== undefined && typeof o.line !== 'boolean') ||
        (o.fillRule !== undefined && o.fillRule !== 'nonzero' && o.fillRule !== 'evenodd') ||
        !validParams(o.sp) || !['shape', 'column', 'text', 'manual'].includes(o.kind) ||
        (o.kind === 'text' && (typeof o.text?.text !== 'string' || !Array.isArray(o.text.m) ||
          o.text.m.length !== 6 || !o.text.m.every(Number.isFinite))) ||
        (o.stroke && !validParams(o.stroke.sp)) || !Array.isArray(o.paths) ||
        !o.paths.every((p) => Array.isArray(p?.nodes) && p.nodes.every((n) =>
          point(n) && (!n.hi || point(n.hi)) && (!n.ho || point(n.ho))))) {
      throw new Error('Invalid object or stitch data in project.');
    }
    ids.add(o.id);
    d.nextId = Math.max(d.nextId, o.id + 1);
    d.nextGroup = Math.max(d.nextGroup, o.group + 1);
  }
  return d;
}
