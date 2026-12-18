# <img src="docs/logo.svg" alt="" width="30" height="30" align="top"> MBro – embroidery studio

MBro is a browser-based embroidery digitizing application. You draw or trace
shapes, assign stitch types, and export a **JEF** file for Janome / Elna
embroidery machines (DST and EXP are also supported).

It is an original, independent implementation. It covers the same kinds of
tasks as commercial digitizing suites, but it is not affiliated with, derived
from, or compatible with the project files of any of them.

> **Status:** the JEF writer follows the publicly documented format and its
> output has been read back successfully with an independent reader
> (pyembroidery). It has **not** been stitched on a real machine yet. Run a
> test stitch-out on scrap fabric before trusting a design.

![The MBro workspace with a badge design shown as realistic stitches](docs/screenshots/workspace.jpg)

| Photo stitch: thread painting | Photo stitch: tone spiral |
| --- | --- |
| ![Photo stitch dialog rendering a sunset in nine thread colours](docs/screenshots/photo-stitch.jpg) | ![Photo stitch dialog rendering the same picture as one black spiral](docs/screenshots/photo-stitch-spiral.jpg) |

![Auto-digitize dialog tracing an image into colour regions](docs/screenshots/auto-digitize.jpg)

## Quick start

```bash
npm install
```

```bash
npm run dev
```

Open <http://localhost:5183>. Everything runs locally in the browser; no
design data leaves your computer.

Other scripts: `npm run build` (static bundle in `dist/`, can be opened from
any static web server), `npm test`, `npm run typecheck`.

With the development server running, open
<http://localhost:5183/tests/svg.html> to check SVG import and re-import
using your browser's geometry engine. A successful run displays **PASS**.

## What it does

| Area | Features |
| --- | --- |
| Photo stitch | Five renderings of a photograph: thread painting in 2-16 colours picked from the Janome / Elna chart (dithered, travel runs hidden under later colours), tone lines, tone spiral, CMYK screens, single continuous line; crop, levels, clarity, background removal, oval / feathered edge, live stitch preview. See [PHOTOSTITCH.md](docs/PHOTOSTITCH.md) |
| Vector drawing | Pen tool with Bézier curves, line tool, handle editing (smooth / cusp / symmetric nodes), add / delete / break / close, independent fill and stroke per object, stroke width turned into satin automatically, live stitch preview while drawing |
| Digitizing | Closed / open point digitizing (corner and curve nodes), satin columns ("blocks"), freehand, rectangle, ellipse, polygon, star, heart, holes, reshape with stitch-angle handle |
| Outline stitches | Single run, triple run, backstitch, stem, sculpture, zigzag, E-stitch (blanket), satin line, motif run, appliqué (placement / tack-down / cover with machine stops) |
| Fill stitches | Tatami (several needle patterns), satin, contour, spiral, radial, stipple, cross stitch, motif fill, zigzag fill, trapunto |
| Stitch quality | Edge-run / centre-run / zigzag / tatami underlay, pull compensation, automatic satin splitting, stitch shortening, jagged (feathered) edges, accordion spacing (gradient), hand-stitch randomness, tie-in / tie-off, automatic trims |
| Lettering | 8 bundled fonts, straight / arc / vertical baselines, envelopes, letter and line spacing, team names (one design per name) |
| Auto-digitizing | Bitmap vectorizer with 30+ parameters and live preview, converts colour regions into fill, satin or outline objects |
| Editing | Transform, align, distribute, group, lock, weld / intersect / exclude / trim / divide, remove overlaps, fill holes, outlines and offsets, knife, break apart, colour blending, manual stitch editing |
| Layout | Mirror-copy, array, circle / wreath |
| Production | Design check with one-click fixes, overlap-safe colour sort, basting box, knockdown stitch, multi-hooping with registration crosses, Janome / Elna export checks (hoop rotation, file name, stitch and colour limits) |
| Sequence | Resequence list, sequence by colour, travel optimisation, stitch player |
| Views | Realistic thread preview, needle points, connectors, function symbols, density map, backdrop image |
| Threads | Janome 78-colour chart matching, colourways |
| Files | Project `.mbro`, import SVG / images / JEF / SEW / JPX / PES / PEC / DST / EXP / XXX, export the whole design or selection to JEF / DST / EXP, SVG and PNG previews, printable production worksheet |

See [docs/USER_GUIDE.md](docs/USER_GUIDE.md) for the full manual,
[docs/VECTORIZER.md](docs/VECTORIZER.md) for every auto-digitizing parameter
[docs/PHOTOSTITCH.md](docs/PHOTOSTITCH.md) for photo stitch and
[docs/JEF.md](docs/JEF.md) for machine-file details.

## Not implemented

Being honest about the gaps compared with professional suites:

- Cutting a single object across two hoopings (multi-hooping moves whole objects only)
- Recalculating the stitches of imported stitch files when they are resized
- Photo stitch with rows that follow the shapes in the picture (rows are straight and parallel), and per-region stitch angles
- Turning stitch angles inside a single fill (use satin columns instead)
- Program split / carved stamp patterns, Florentine and liquid curved fills
- Smart corners (mitre / cap) on satin lines; corners are simply turned
- Automatic spacing by column width
- Embroidered keyboard fonts (`.ESA` and similar); lettering is generated from outline fonts
- Proprietary project formats (EMB, JAN, …), JEF+ and export to machine formats other than JEF / DST / EXP
- Direct machine connection; files are transferred by USB stick
- Industrial extras: sequins, chenille, beads, schiffli, cording

## Project layout

```
src/core        geometry, stitch engine, file formats, vectorizer (no DOM)
src/ui          canvas view, tools, panels, dialogs
tests           vitest suites for the engine, file round-trips and vectorizer
docs            user documentation
```

## License

[MIT](LICENSE). The bundled lettering fonts come from the `@fontsource`
packages and keep their own open licences (SIL OFL / Apache 2.0).
