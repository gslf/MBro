# Auto-digitizing (bitmap vectorizer)

**File ▸ Auto-digitize image** converts a PNG, JPEG, WebP, GIF or BMP picture
into embroidery objects. The dialog shows a live preview; the tabs above it
switch between the traced vectors, the colour-reduced image, the original and
a node view. Click a colour chip to leave that colour out.

The pipeline runs in this order: resize → adjust → blur → reduce colours →
remove background → clean up regions → trace outlines → simplify and fit
curves → build objects.

## Presets

| Preset | Intended for |
| --- | --- |
| Logo / clipart | Flat artwork with a few clean colours (default) |
| Detailed illustration | More colours, small details kept, thin parts as satin |
| Photo (posterize) | Heavy smoothing, stacked layers, alternating angles |
| Line art / silhouette | Black-and-white threshold |
| Greyscale shading | A few grey levels stacked light to dark |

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
| Ignore anti-aliased edges | Excludes blended edge pixels when choosing the palette so halo colours do not use up entries. Untick it if thin, small coloured details lose their colour |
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
| Outlines | Optional run, triple run or satin outline around each region, in the region colour or a chosen one |
| Match colours to Janome threads | Snaps each colour to the nearest thread in the chart |
| One object per colour | Combines all regions of a colour into a single object |
| Keep the image as a dimmed backdrop | Leaves the picture under the design for comparison |

## Getting good results

- Start from the largest, cleanest version of the artwork. Crop away margins.
- Reduce the colour count until every remaining colour is one you would
  actually thread.
- If outlines look lumpy, raise *Simplification* and *Smoothing passes*; if
  corners get rounded, lower them and lower *Blur*.
- Tiny text rarely survives tracing. Leave it out and re-create it with the
  Text tool.
- After creating the objects, check the Sequence docker, run the Player and
  adjust angles, underlay and overlaps like any hand-digitized design.
