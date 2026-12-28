# <img src="docs/logo.svg" alt="" width="30" height="30" align="top"> MBro – embroidery studio

MBro is an embroidery digitizing application for Windows, macOS, Linux and
the web. You draw or trace shapes, assign stitch types, and export a **JEF**
file for Janome / Elna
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

## Install MBro

Look for the installer for your computer under **Assets** in
[GitHub Releases](https://github.com/gslf/MBro/releases). Desktop builds
include the editor, runtime and fonts. They work offline without Node.js.

| Platform | File | Installation |
| --- | --- | --- |
| Windows x64 | `.exe` | Run the installer and open MBro from Start. |
| Mac, Apple silicon or Intel | Universal `.dmg` | Open the disk image and drag MBro to Applications. |
| Ubuntu / Debian x64 | `.deb` | Open the package with the software installer and choose Install. |
| Other Linux x64 | `.AppImage` | Allow execution in the file properties, then double-click the file. |

Development builds lack a verified publisher signature. Windows may show a
warning and macOS may block the app. Check the release notes before installing.
See [Installazione in italiano](docs/INSTALLAZIONE.md).

To move an existing design from the browser, use **File ▸ Save project**
and open the resulting `.mbro` in the desktop app. Autosaves are separate.

Desktop builds check [GitHub Releases](https://github.com/gslf/MBro/releases)
at startup and every six hours. **Help → Check for updates** checks immediately.
Stable updates download automatically and install at normal exit on Windows
and Linux. Debian may prompt for authorization. Ad hoc macOS builds offer
the downloaded ZIP in Finder for manual replacement. Editing works offline.

## Development

Use Node.js 24 and npm. To start the web editor, run

```bash
npm ci
npm run dev
```

Open <http://localhost:5183>. Everything runs locally in the browser; no
design data leaves your computer.

Other scripts: `npm run build` (static bundle in `dist/`, can be opened from
any static web server), `npm test`, `npm run typecheck`.

With the development server running, open
<http://localhost:5183/tests/svg.html> to check SVG import and re-import
and <http://localhost:5183/tests/layers.html> to exercise bitmap import,
editing, undo and layer ordering. A successful run displays **PASS**.

### Desktop builds

- `npm run desktop` builds the web editor and launches Electron.
- `npm run test:desktop` exercises the editor in an isolated profile with
  simulated save dialogs. On headless Linux, append `-- --ozone-platform=headless --disable-gpu`.
- `npm run package` builds installers for the host OS in `release/`.
  Build the universal DMG on macOS. The first build downloads the runtime and
  packaging tools. Local builds never publish.
- `node tests/desktop.cjs --packaged` runs the desktop checks against the
  packaged app archive after the build completes.

### Releasing a stable version

1. Use `npm version patch --no-git-tag-version` for fixes, or `minor` or
   `major` for larger changes. Commit both package files. Update the
   [release notes](docs/RELEASE.md) as needed.
2. Merge the reviewed changes into main and check the
   [desktop CI workflow](.github/workflows/desktop.yml) on all three platforms.
3. Tag that commit with the exact version, e.g. `v0.1.0`, and push the tag.
   The workflow rebuilds, tests the packaged editor and verifies every update
   manifest and SHA-512 digest. It uploads assets to a draft before publishing
   the complete release with SHA-256 checksums. Never replace a published tag.

Manual workflow runs produce test artifacts only. The default Mac build
uses ad hoc signing. For native Mac installation, configure Developer ID
signing, hardened runtime and notarization, then set
`extraMetadata.macDeveloperId` to true in the signed build. Windows builds
currently have no publisher certificate.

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
| Auto-digitizing | Editable shapes and centrelines, detected borders, colour controls and live preview |
| Editing | Transform, align, distribute, group, lock, weld / intersect / exclude / trim / divide, remove overlaps, fill holes, outlines and offsets, knife, break apart, colour blending, manual stitch editing |
| Layout | Mirror-copy, array, circle / wreath |
| Production | Design check with one-click fixes, overlap-safe colour sort, basting box, knockdown stitch, multi-hooping with registration crosses, Janome / Elna export checks (hoop rotation, file name, stitch and colour limits) |
| Layers | Independent SVG and bitmap layers with thumbnails, drag to reorder, sequence by colour, travel optimisation, stitch player |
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
desktop         Electron window, local resources and native save dialog
tests           vitest suites for the engine, file round-trips and vectorizer
docs            user documentation
```

## License

[MIT](LICENSE). The bundled lettering fonts come from the `@fontsource`
packages and keep their own open licences (SIL OFL / Apache 2.0).
