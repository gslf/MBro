// Built-in motifs. Each motif is a polyline in a unit cell: it starts at (0,0),
// ends at (1,0) and stays roughly within v ∈ [-0.5, 0.5] (negative v = "up").

export interface Motif {
  id: string;
  name: string;
  pts: [number, number][];
}

function arc(cx: number, cy: number, r: number, a0: number, a1: number, n: number): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i <= n; i++) {
    const a = ((a0 + ((a1 - a0) * i) / n) * Math.PI) / 180;
    out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return out;
}

function star(): [number, number][] {
  const out: [number, number][] = [[0, 0], [0.5, 0]];
  // five pointed star drawn with crossing strokes around (0.5, 0)
  const order = [0, 2, 4, 1, 3, 0];
  for (const k of order) {
    const a = ((-90 + k * 72) * Math.PI) / 180;
    out.push([0.5 + 0.42 * Math.cos(a), 0.42 * Math.sin(a)]);
  }
  out.push([0.5, 0], [1, 0]);
  return out;
}

function heart(): [number, number][] {
  const out: [number, number][] = [[0, 0], [0.5, 0.4]];
  for (let i = 0; i <= 24; i++) {
    const t = (i / 24) * 2 * Math.PI + Math.PI;
    const x = 16 * Math.sin(t) ** 3;
    const y = 13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t);
    out.push([0.5 + (x / 16) * 0.42, -(y / 17) * 0.42 - 0.02]);
  }
  out.push([0.5, 0.4], [1, 0]);
  return out;
}

function flower(): [number, number][] {
  const out: [number, number][] = [[0, 0], [0.5, 0]];
  for (let k = 0; k < 6; k++) {
    const a = (k * 60 * Math.PI) / 180;
    const b = a + (20 * Math.PI) / 180, c = a - (20 * Math.PI) / 180;
    out.push([0.5 + 0.3 * Math.cos(c), 0.3 * Math.sin(c)], [0.5 + 0.44 * Math.cos(a), 0.44 * Math.sin(a)], [0.5 + 0.3 * Math.cos(b), 0.3 * Math.sin(b)], [0.5, 0]);
  }
  out.push([1, 0]);
  return out;
}

export const MOTIFS: Motif[] = [
  { id: 'star', name: 'Star', pts: star() },
  { id: 'heart', name: 'Heart', pts: heart() },
  { id: 'flower', name: 'Flower', pts: flower() },
  { id: 'diamond', name: 'Diamond', pts: [[0, 0], [0.5, -0.4], [1, 0], [0.5, 0.4], [0, 0], [1, 0]] },
  { id: 'triangle', name: 'Triangle', pts: [[0, 0], [0.5, -0.45], [1, 0]] },
  { id: 'square', name: 'Square wave', pts: [[0, 0], [0, -0.4], [0.5, -0.4], [0.5, 0.4], [1, 0.4], [1, 0]] },
  { id: 'wave', name: 'Wave', pts: Array.from({ length: 13 }, (_, i) => [i / 12, -0.4 * Math.sin((i / 12) * 2 * Math.PI)] as [number, number]) },
  { id: 'scallop', name: 'Scallop', pts: [[0, 0], ...arc(0.5, 0, 0.5, 180, 360, 10).map(([x, y]) => [x, y * 0.8] as [number, number])] },
  { id: 'loop', name: 'Loop', pts: [[0, 0], [0.62, 0], ...arc(0.5, -0.24, 0.24, 60, -240, 14), [0.38, 0], [1, 0]] },
  { id: 'cross', name: 'Cross', pts: [[0, 0], [0.5, 0], [0.5, -0.4], [0.5, 0.4], [0.5, 0], [0.15, 0], [0.85, 0], [1, 0]] },
  { id: 'leaf', name: 'Leaf', pts: [[0, 0], [0.25, -0.3], [0.6, -0.42], [0.95, -0.38], [0.8, -0.1], [0.5, 0.02], [0, 0], [0.95, -0.38], [0.5, 0.02], [1, 0]] },
  { id: 'picot', name: 'Picot', pts: [[0, 0], [0.4, 0], [0.5, -0.45], [0.6, 0], [1, 0]] },
  { id: 'greek', name: 'Greek key', pts: [[0, 0], [0, -0.45], [0.75, -0.45], [0.75, -0.1], [0.35, -0.1], [0.35, -0.25], [0.55, -0.25], [0.55, 0.1], [1, 0.1], [1, 0]] },
  { id: 'chain', name: 'Chain', pts: [[0, 0], [0.3, -0.25], [0.7, -0.25], [1, 0], [0.7, 0.25], [0.3, 0.25], [0, 0], [1, 0]] },
];

export function motifById(id: string): Motif {
  return MOTIFS.find((m) => m.id === id) ?? MOTIFS[0];
}
