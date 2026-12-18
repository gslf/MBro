// Janome / Elna thread chart used by the JEF format. The file only stores the
// index of each colour, so every design colour is matched to the nearest entry.

export interface Thread {
  index: number;
  rgb: string; // #RRGGBB
  name: string;
  code: string;
}

const RAW = `1 #000000 Black 002
2 #FFFFFF White 001
3 #FFFF17 Yellow 204
4 #FF6600 Orange 203
5 #2F5933 Olive Green 219
6 #237336 Green 226
7 #65C2C8 Sky 217
8 #AB5A96 Purple 208
9 #F669A0 Pink 201
10 #FF0000 Red 225
11 #B1704E Brown 214
12 #0B2F84 Blue 207
13 #E4C35D Gold 003
14 #481A05 Dark Brown 205
15 #AC9CC7 Pale Violet 209
16 #FCF294 Pale Yellow 210
17 #F999B7 Pale Pink 211
18 #FAB381 Peach 212
19 #C9A480 Beige 213
20 #970533 Wine Red 215
21 #A0B8CC Pale Sky 216
22 #7FC21C Yellow Green 218
23 #E5E5E5 Silver Gray 220
24 #889B9B Gray 221
25 #98D6BD Pale Aqua 227
26 #B2E1E3 Baby Blue 228
27 #368BA0 Powder Blue 229
28 #4F83AB Bright Blue 230
29 #386A91 Slate Blue 231
30 #071650 Navy Blue 232
31 #F999A2 Salmon Pink 233
32 #F9676B Coral 234
33 #E3311F Burnt Orange 235
34 #E2A188 Cinnamon 236
35 #B59474 Umber 237
36 #E4CF99 Blond 238
37 #FFCB00 Sunflower 239
38 #E1ADD4 Orchid Pink 240
39 #C3007E Peony Purple 241
40 #80004B Burgundy 242
41 #540571 Royal Purple 243
42 #B10525 Cardinal Red 244
43 #CAE0C0 Opal Green 245
44 #899856 Moss Green 246
45 #5C941A Meadow Green 247
46 #003114 Dark Green 248
47 #5DAE94 Aquamarine 249
48 #4CBF8F Emerald Green 250
49 #007772 Peacock Green 251
50 #595B61 Dark Gray 252
51 #FFFFF2 Ivory White 253
52 #B15818 Hazel 254
53 #CB8A07 Toast 255
54 #986C80 Salmon 256
55 #98692D Cocoa Brown 257
56 #4D3419 Sienna 258
57 #4C330B Sepia 259
58 #33200A Dark Sepia 260
59 #523A97 Violet Blue 261
60 #0D217E Blue Ink 262
61 #1E77AC Sola Blue 263
62 #B2DD53 Green Dust 264
63 #F33689 Crimson 265
64 #DE649E Floral Pink 266
65 #984161 Wine 267
66 #4C5612 Olive Drab 268
67 #4C881F Meadow 269
68 #E4DE79 Mustard 270
69 #CB8A1A Yellow Ocher 271
70 #CBA21C Old Gold 272
71 #FF9805 Honey Dew 273
72 #FCB257 Tangerine 274
73 #FFE505 Canary Yellow 275
74 #F0331F Vermilion 202
75 #1A842D Bright Green 206
76 #386CAE Ocean Blue 222
77 #E3C4B4 Beige Gray 223
78 #E3AC81 Bamboo 224`;

export const JANOME_THREADS: Thread[] = RAW.split('\n').map((l) => {
  const m = /^(\d+) (#[0-9A-F]{6}) (.+) (\d{3})$/.exec(l.trim())!;
  return { index: +m[1], rgb: m[2], name: m[3], code: m[4] };
});

export function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  const v = parseInt(h.length === 3 ? h.replace(/./g, '$&$&') : h, 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

export function rgbToHex(r: number, g: number, b: number): string {
  const c = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return ('#' + c(r) + c(g) + c(b)).toUpperCase();
}

/** "Red mean" perceptual colour distance (same metric as pyembroidery). */
export function colorDistance(r1: number, g1: number, b1: number, r2: number, g2: number, b2: number): number {
  const rm = Math.round((r1 + r2) / 2);
  const r = r1 - r2, g = g1 - g2, b = b1 - b2;
  return (((512 + rm) * r * r) >> 8) + 4 * g * g + (((767 - rm) * b * b) >> 8);
}

/** Nearest Janome thread for a colour, optionally excluding one index. */
export function nearestThread(hex: string, exclude = -1): Thread {
  const [r, g, b] = hexToRgb(hex);
  let best = JANOME_THREADS[0], bd = Infinity;
  for (const t of JANOME_THREADS) {
    if (t.index === exclude) continue;
    const [tr, tg, tb] = hexToRgb(t.rgb);
    const d = colorDistance(r, g, b, tr, tg, tb);
    if (d < bd) {
      bd = d;
      best = t;
    }
  }
  return best;
}

export function threadByIndex(i: number): Thread | undefined {
  return JANOME_THREADS[i - 1];
}

export function shade(hex: string, f: number): string {
  const [r, g, b] = hexToRgb(hex);
  if (f >= 0) return rgbToHex(r + (255 - r) * f, g + (255 - g) * f, b + (255 - b) * f);
  return rgbToHex(r * (1 + f), g * (1 + f), b * (1 + f));
}

export function luminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex);
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
}
