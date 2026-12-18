# Photo stitch

**File ▸ Photo stitch** (`Ctrl+Shift+I`) turns a photograph into stitches.
Pick an image, choose a rendering, tune it while watching the stitches, then
**Create stitches**. The result is one manual-stitch object per thread,
grouped, centred in the hoop.

Everything runs in the browser; the photo is never uploaded. The same photo
and settings always give the same stitches. **Shuffle** changes the random
seed for a different arrangement of needle points.

## The preview

| Tab | Shows |
| --- | --- |
| Stitches | Every stitch as thread on the fabric colour. Scroll to zoom, drag to pan, double-click to fit. |
| Adjusted photo | The picture after the *Photo* and *Edge and background* settings, which is what the stitches are made from. |
| Original / crop | Drag a rectangle to crop. Double-click to use the whole photo again. |

The line under the preview gives stitches, threads, trims, size and sewing
time. Click a thread chip to leave that thread out (for example a background
colour you would rather leave as bare fabric).

## Renderings

| Rendering | Threads | What it does | Best for |
| --- | --- | --- | --- |
| Thread painting | 2-16 | Covers the fabric with rows of stitches, each patch in the nearest thread, tones in between mixed by dithering. | Portraits, pets, landscapes |
| Tone lines | 1 | Parallel lines; each becomes a wider satin where the picture is darker and a running stitch where it is light. | Graphic portraits, light fabrics, few stitches |
| Tone spiral | 1 | The same along one spiral from a centre you choose. | Faces, round patches |
| Four-colour screens | up to 4 | Yellow, magenta, cyan and black line screens at different angles, like print. Needs white or very light fabric. | Colourful, poster-like pictures |
| Single continuous line | 1 | One line that is denser where the picture is darker and is untangled so it rarely crosses itself. No trims at all. | Line-art look, redwork |

## Photo

Thread shows far less tonal range than a screen, so most photos need more
contrast than looks right on a monitor.

| Setting | Effect |
| --- | --- |
| Auto levels | Stretches the tones to use the whole range from dark to light. |
| Brightness, Contrast, Gamma | Global tone. Gamma above 1 lightens the midtones. |
| Saturation | Colour strength (colour renderings only). -100 gives a monochrome painting. |
| Clarity | Local contrast: lifts shapes out of flat areas. The most useful control for faces. |
| Sharpen | Fine edges. |
| Smooth | Removes noise and skin texture before stitching; fewer specks and trims. |

## Edge and background

| Setting | Effect |
| --- | --- |
| Background ▸ Remove | Removes the colour found along the border, working inwards. Raise *Tolerance* until the background is gone but the subject is intact. Transparent areas of a PNG are always left out. |
| Shape | Rectangle, rounded rectangle or oval. |
| Feathered edge | The picture fades out raggedly over this width instead of ending on a hard line. |

## Thread painting

| Setting | Effect |
| --- | --- |
| Thread colours | How many threads. More colours give smoother tones and more thread changes. |
| Threads | *Janome / Elna chart* picks distinct threads from the 78-colour chart the JEF format uses, so the machine shows exactly these colours. *Free colours* uses the ideal colours for the photo; match them to your own threads. |
| Dithering | Mixes neighbouring threads to imitate the tones in between. 0 gives flat areas. |
| Row spacing | Density. 0.40-0.45 mm covers the fabric. |
| Grain | Shortest patch of one colour along a row, which is also the shortest stitch. Smaller shows more detail. |
| Stitch length | Length of the stitches inside longer patches. |
| Row angle | Direction of the rows. |
| Random needle points | Breaks up the regular rows so the surface looks hand-shaded. |
| Blend patch ends | Colours overshoot into each other a little, like long-and-short stitch. |
| Stitch order | Light to dark gives crisp dark detail on top; dark to light gives soft highlights. |
| Underlay lattice | An open grid sewn first across the rows, in the first colour, to tie the fabric to the stabiliser. |
| Leave fabric-coloured areas unstitched | Uses the fabric as one of the colours. |

### Trims and travel

Between two patches of the same colour the thread either travels or is
trimmed. Travel runs are routed where they will not show: under colours that
are sewn later, or under rows of the same colour that are still to come.

| Setting | Effect |
| --- | --- |
| Join gaps up to | Shorter gaps are crossed with a single stitch. |
| Absorb specks up to | Islands of this many grid cells or fewer are given to the surrounding colour. |
| Travel across similar colours | Also lets travel runs cross an already sewn colour that is this close to the thread. 0 = never visible, 100 = never trim. |
| Longest travel run | Beyond this distance the thread is trimmed. |

Every place where the thread starts or is cut gets a small lock stitch.

## Tone lines, spiral and screens

| Setting | Effect |
| --- | --- |
| Line / turn spacing | Distance between lines. Smaller shows more detail and uses more stitches. |
| Widest satin | Satin width in the darkest areas, as a share of the spacing. Above 100 % neighbouring lines overlap. |
| Satin density | Distance between needle points along a line. |
| Running stitch below | Where the line would be narrower than this it becomes a running stitch. |
| Angle | Direction of the lines (screens are offset from it). |
| Centre X / Y | Where the spiral starts; put it on an eye for a portrait. |
| Light thread on dark fabric | Stitches the highlights instead of the shadows. |

A spiral is one unbroken path only inside the largest circle that fits the
picture; turns that leave the picture are cut. Crop square and use the oval
shape for the fewest trims.

## Single line

| Setting | Effect |
| --- | --- |
| Points | How many points the line visits. More points show more detail; above 5,000 the calculation takes a few seconds. |
| Even spacing | Rounds of relaxation that spread the points evenly. |
| Triple (bean) stitch | Sews every stitch three times for a bold line. |
| Rounded curves | Curves through the points instead of straight segments. |

Strong contrast matters most here: raise *Contrast* and *Clarity* until the
adjusted photo is nearly black and white.

## Sewing it

- Photo stitch is dense. Use a cut-away or a firm tear-away stabiliser and
  hoop the fabric tightly; on knits add a water-soluble topping.
- Do not resize the result by more than about 10 %: the stitches are fixed.
  Change **Width** in the dialog and create it again instead.
- Janome / Elna machines may refuse JEF files above 100,000 stitches. The
  dialog warns when a design gets there.
- The colours on screen are the chart colours, not your spools. Sew a small
  crop first if skin tones matter.

## Limits

- Rows are straight and parallel; they do not follow the shapes in the picture.
- The Janome chart has few skin tones and greys. Portraits often look better
  with *Free colours* matched by hand, or as a monochrome painting.
- The preview is drawn from the real stitches, but thread sheen and fabric
  pull are not simulated.
