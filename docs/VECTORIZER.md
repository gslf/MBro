# Auto-digitizing (bitmap vectorizer)

**File ▸ Auto-digitize image** converts a PNG, JPEG, WebP, GIF or BMP picture
into embroidery objects. The dialog shows a live preview; the tabs above it
switch between the traced vectors, the colour-reduced image, the original and
a node view. Click a colour chip to leave that colour out.

The pipeline runs in this order: resize → adjust → blur → mask background →
reduce colours → clean up regions → detect centrelines → trace outlines →
simplify and fit curves → match borders → build editable layers.

## Presets

| Preset | Intended for |
| --- | --- |
| Logo / clipart | Flat artwork with a few clean colours (default) |
| Detailed illustration | More colours, small details kept, thin parts as satin |
| Photo (posterize) | Heavy smoothing, stacked layers, alternating angles |
| Line art / silhouette | Black-and-white threshold |
| Greyscale shading | A few grey levels stacked light to dark |

## Shapes and lines

With **Cut-out**, narrow marks become lines up to **Trace lines up to**
(default 2.5 mm). The threshold refers to the final size of the embroidery.
Change **Width** before judging which marks should become lines. Set the
threshold to zero for shapes only. **Stacked** always builds filled regions.

- **Line stitch** sets the initial pattern. Auto uses one run below 1 mm
  and a satin line for wider marks. A closed centreline stays unfilled.
- **Link matching borders to shapes** attaches a closed line to a matching
  solid region so the same nodes control both. The preview counts linked
  borders. Turn this off to keep lines independent. Omitting a colour
  before creation also removes it from matching.
- Use **Outlines + nodes** to inspect junctions. Branches become separate
  paths. A connected area with broad and thin parts can remain a shape.
  The original drawing order, hidden parts and variable pen pressure
  cannot be inferred reliably from pixels.
- **Layers** opens on creation. Click **Edit** to change the pattern, thread
  colour, width or geometry. See [Editing an import](USER_GUIDE.md#editing-an-import).

## Image

| Parameter | Effect |
| --- | --- |
| Working resolution | Longest side of the image used for tracing. Higher keeps detail but is slower |
| Brightness, Contrast, Gamma, Saturation | Tone adjustments before colour reduction. Raising contrast and saturation helps separate similar colours |
| Blur (noise reduction) | Removes JPEG noise and texture. Too much rounds off corners |

## Colour reduction

| Parameter | Effect |
| --- | --- |
| Mode | *Colours*, *Grey levels*, or *Black & white (threshold)* |
| Number of colours / Grey levels | Size of the reduced palette (2–32). Each colour is a thread change, so use as few as the artwork allows |
| Threshold, Invert | Black-and-white mode: the cut-off level and which side is traced |
| Quantizer | *K-means* is more accurate; *Median cut* is faster and deterministic |
| K-means iterations | More iterations refine the palette |
| Ignore anti-aliased edges | Excludes blended edge pixels when choosing the palette so halo colours do not use up entries. Strong local colour extrema are retained to protect thin details |
| Merge similar colours | Palette colours closer than this distance become one |

## Background

| Parameter | Effect |
| --- | --- |
| Remove background | *Automatic* uses the dominant border colour; *White*; *Chosen colour*; or *Keep everything* |
| Tolerance | How far a pixel may differ from the background colour and still be removed |
| Only remove background connected to the border | On: enclosed areas of the same colour are kept (for example the white of an eye). Off: removed everywhere |
| Transparency threshold | Pixels more transparent than this count as background |

## Clean-up

| Parameter | Effect |
| --- | --- |
| Region smoothing passes | Majority filter that tidies ragged borders between colours |
| Despeckle | Colour islands smaller than this many pixels are absorbed by their neighbour |
| Minimum shape area | Shapes smaller than this (mm²) are dropped |
| Minimum hole area | Holes smaller than this (mm²) are filled in |

## Curve fitting

| Parameter | Effect |
| --- | --- |
| Simplification | Maximum deviation allowed when removing nodes. Higher = fewer nodes, smoother but less faithful |
| Smoothing passes | Corner-cutting passes that remove pixel stair-steps |
| Fit curves | Marks smooth nodes as curve nodes so outlines are rounded |
| Corner threshold | Direction changes sharper than this stay as corners |

## Layout

| Parameter | Effect |
| --- | --- |
| Width | Final design width in mm; height follows the image |
| Layering | *Cut-out*: regions sit side by side. *Stacked*: larger regions run underneath smaller ones, which avoids gaps but adds stitches |
| Overlap | Cut-out mode: how far each region is grown so neighbours overlap slightly and no fabric shows between them |
| Stitching order | Largest colour first, light to dark, or palette order |

## Embroidery objects

| Parameter | Effect |
| --- | --- |
| Create artwork only | Produces vector shapes without stitches, to assign stitch types by hand |
| Fill stitch | Stitch type for regions |
| Satin for details narrower than | Regions thinner than this become satin instead of the fill stitch (0 disables) |
| Stitch angles | Automatic (follows each shape's direction), alternating, or one fixed angle |
| Shape outline | Adds a stroke using the selected stitch, width and colour. This overrides linked borders. Choose *No added outline* to keep detected borders |
| Match colours to Janome threads | Snaps each colour to the nearest thread in the chart |
| Keep the image as a dimmed backdrop | Leaves the picture under the design for comparison |

## Getting good results

- For photographs or highly textured images start with **Photo (posterize)**.
  The logo preset preserves small details and can produce many layers.
- For thin strokes start with **Line art / silhouette** or **Detailed illustration**.
  Lower **Despeckle** for short marks. The minimum area applied to a line
  component is capped at 0.5 mm².

- Start from the largest, cleanest version of the artwork. Crop away margins.
- Reduce the colour count until every remaining colour is one you would
  actually thread.
- If outlines look lumpy, raise *Simplification* and *Smoothing passes*; if
  corners get rounded, lower them and lower *Blur*.
- Tiny text rarely survives tracing. Leave it out and re-create it with the
  Text tool.
- After creating the objects, check the Layers docker, run the Player and
  adjust angles, underlay and overlaps like any hand-digitized design.


## Implementation notes and reading

MBro processes RGBA buffers locally. The following references informed the
design and cover alternative approaches.

- [Potrace, Selinger](https://potrace.sourceforge.net/potrace.pdf) describes
  boundary traversal, corner detection and curve fitting. [VTracer](https://www.visioncortex.org/vtracer-docs/)
  discusses colour regions and path simplification. [ImageTracerJS](https://github.com/jankovicsandras/imagetracerjs/blob/master/options.md)
  exposes quantisation and noise controls. MBro filters blended colours,
  uses colour histograms and traces boundaries on the pixel grid. It fits
  rectangles and near-ellipses and simplifies other contours.
- [AutoTrace](https://github.com/autotrace/autotrace) and
  [Inkscape](https://inkscape-manuals.readthedocs.io/en/latest/tracing-an-image.html)
  distinguish outlines and centrelines. MBro screens connected components
  by area and perimeter, then uses [Zhang–Suen thinning](https://doi.org/10.1145/357994.358023)
  and traverses each undirected skeleton edge once. Compare
  [scikit-image](https://scikit-image.org/docs/stable/api/skimage.morphology.html#skimage.morphology.skeletonize)
  and [Skeleton Tracing](https://github.com/LingDong-/skeleton-tracing).
- [Topology-driven vectorization](https://cgl.ethz.ch/publications/papers/paperNor13.php)
  studies the ambiguity of crossings. MBro splits at junctions and
  estimates one width per component from area and length. It tests a
  closed line against a solid fill using their bounds, perimeter and
  sampled edge distances. [Ink/Stitch](https://inkstitch.org/docs/stroke-tools/)
  illustrates the embroidery-specific uses of stroke geometry.
- [DiffVG](https://people.csail.mit.edu/tzumao/diffvg/diffvg.pdf) and
  [LIVE](https://github.com/Picsart-AI-Research/LIVE-Layerwise-Image-Vectorization)
  explore optimising visual reconstruction with Bézier paths. MBro uses
  deterministic geometry so the preview works locally without model weights.
- The SVG importer uses [svgpath](https://github.com/fontello/svgpath)
  and follows the [SVG painting rules](https://www.w3.org/TR/SVG/latest/painting.html)
  for winding and implicit closing of open fills.

## Regression examples

The fixtures in [layers.test.ts](../tests/layers.test.ts) use 160 × 100
pixels, an 80 mm output width, zero overlap and otherwise the respective
defaults. The baseline uses the tracer at `87d7e57`. Counts refer to vector
geometry before stitch generation.

| Input | Baseline | Updated |
| --- | --- | --- |
| Two 30 px squares and a 100 × 3 px bar | 3 regions, 22 nodes | 2 shapes and 1 line, 10 nodes |
| Red patch touching transparent margins and a 1 px green line | No regions | 1 red shape and 1 green line |
| Red disk on white, radius 30 px, pixel area 702.25 mm² | 777.64 mm², 16 nodes | 704.49 mm², 4 cubic nodes |
| Green disk with a red 3 px rim | 1 colour | 2 colours, separate or linked |

These examples exercise geometric fidelity and editability. They do not
measure physical stitch quality on fabric or rank tracing engines.
