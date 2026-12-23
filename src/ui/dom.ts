// Tiny DOM helpers.

type Child = Node | string | number | null | undefined | false | Child[];

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props?: Record<string, any> | null, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k in el && k !== 'list') (el as any)[k] = v;
      else el.setAttribute(k, String(v));
    }
  }
  append(el, children);
  return el;
}

function append(el: Node, children: Child[]) {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    if (Array.isArray(c)) append(el, c);
    else el.appendChild(typeof c === 'object' ? c : document.createTextNode(String(c)));
  }
}

export function clear(el: Element) {
  while (el.firstChild) el.removeChild(el.firstChild);
}

declare global {
  interface Window {
    mbroDesktop?: {
      save(name: string, bytes: Uint8Array): Promise<boolean>;
      checkUpdates(): Promise<void>;
    };
  }
}

export async function download(name: string, data: BlobPart, mime = 'application/octet-stream') {
  const blob = new Blob([data], { type: mime });
  if (window.mbroDesktop) {
    try {
      return await window.mbroDesktop.save(name, new Uint8Array(await blob.arrayBuffer()));
    } catch (error) {
      alert(`Could not save ${name}. ${(error as Error).message}`);
      return false;
    }
  }
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  // Space out machine files in batch exports before issuing the next download.
  if (mime === 'application/octet-stream') await new Promise((resolve) => setTimeout(resolve, 350));
  return true;
}

export function pickFile(accept: string, multiple = false): Promise<File[]> {
  return new Promise((resolve) => {
    const input = h('input', { type: 'file', accept, multiple });
    input.addEventListener('change', () => resolve(Array.from(input.files ?? [])));
    input.click();
  });
}

export interface NumOpts {
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  title?: string;
}

export function numField(label: string, value: number, onChange: (v: number) => void, o: NumOpts = {}): HTMLElement {
  const input = h('input', { type: 'number', value: String(+value.toFixed(3)), min: o.min, max: o.max, step: o.step ?? 0.1 });
  input.addEventListener('change', () => {
    let v = parseFloat(input.value);
    if (!Number.isFinite(v)) return;
    if (o.min !== undefined) v = Math.max(o.min, v);
    if (o.max !== undefined) v = Math.min(o.max, v);
    input.value = String(v);
    onChange(v);
  });
  input.addEventListener('keydown', (e) => e.stopPropagation());
  return h('label', { class: 'field', title: o.title }, h('span', null, label), h('div', { class: 'input' }, input, o.unit ? h('em', null, o.unit) : null));
}

export function rangeField(label: string, value: number, onChange: (v: number) => void, o: NumOpts & { live?: boolean } = {}): HTMLElement {
  const out = h('em', null, `${+value.toFixed(2)}${o.unit ?? ''}`);
  const input = h('input', { type: 'range', value: String(value), min: o.min ?? 0, max: o.max ?? 100, step: o.step ?? 1 });
  const fire = () => {
    const v = parseFloat(input.value);
    out.textContent = `${+v.toFixed(2)}${o.unit ?? ''}`;
    onChange(v);
  };
  input.addEventListener(o.live === false ? 'change' : 'input', fire);
  if (o.live === false) input.addEventListener('input', () => (out.textContent = `${+parseFloat(input.value).toFixed(2)}${o.unit ?? ''}`));
  return h('label', { class: 'field range', title: o.title }, h('span', null, label), h('div', { class: 'input' }, input, out));
}

export function selectField<T extends string>(label: string, value: T, options: [T, string][] | { group: string; items: [T, string][] }[], onChange: (v: T) => void, title?: string): HTMLElement {
  const sel = h('select');
  const addOpt = (parent: HTMLElement, [v, l]: [T, string]) => parent.appendChild(h('option', { value: v, selected: v === value }, l));
  for (const o of options as any[]) {
    if (Array.isArray(o)) addOpt(sel, o as [T, string]);
    else {
      const g = h('optgroup', { label: o.group });
      for (const it of o.items) addOpt(g, it);
      sel.appendChild(g);
    }
  }
  sel.value = value;
  sel.addEventListener('change', () => onChange(sel.value as T));
  return h('label', { class: 'field', title }, h('span', null, label), h('div', { class: 'input' }, sel));
}

export function checkField(label: string, value: boolean, onChange: (v: boolean) => void, title?: string): HTMLElement {
  const input = h('input', { type: 'checkbox', checked: value });
  input.addEventListener('change', () => onChange(input.checked));
  return h('label', { class: 'field check', title }, input, h('span', null, label));
}

export function colorField(label: string, value: string, onChange: (v: string) => void): HTMLElement {
  const input = h('input', { type: 'color', value: value.toLowerCase() });
  input.addEventListener('change', () => onChange(input.value.toUpperCase()));
  return h('label', { class: 'field' }, h('span', null, label), h('div', { class: 'input' }, input));
}

export function section(title: string, ...children: (Node | null | false | undefined)[]): HTMLElement {
  return h('section', { class: 'sect' }, h('h4', null, title), ...(children.filter(Boolean) as Node[]));
}

export function button(label: string, onClick: () => void, cls = '', title?: string): HTMLButtonElement {
  return h('button', { class: 'btn ' + cls, onclick: onClick, title, type: 'button' }, label);
}

export function fmtTime(sec: number): string {
  const m = Math.round(sec / 60);
  return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${Math.max(1, m)} min`;
}
