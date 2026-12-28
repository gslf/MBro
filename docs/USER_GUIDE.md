# MBro user guide

All measurements are in millimetres. The origin is the centre of the hoop.

## 1. The workspace

- **Menu bar** – File, Edit, View, Arrange, Object, Layout, Help.
- **Context bar** – undo / redo, fill and stroke for new objects (stitch
  type, stroke width, colours), live preview switch, node buttons, hoop, view toggles, the stitch **Player** and **Export JEF**.
- **Tool rail** (left) – selection, digitizing, lettering, image, knife,
  measure, pan and zoom tools.
- **Canvas** – the hoop with its sewing field, a 10 mm grid and your design.
- **Dockers** (right) – *Properties*, *Layers*, *Threads*, *Design info*.
- **Status bar** – hints, pointer position, stitch count, colours, size, zoom.

Navigation: mouse wheel zooms at the pointer, middle button or `Space`+drag
pans, `0` fits the design, `/` fits the hoop, `1` shows actual size.

MBro saves your design locally and restores it the next time you open the
editor. Desktop and browser autosaves are separate. If local storage fills up,
MBro retries without the backdrop.
The status bar warns you when the backdrop was omitted or the save failed.
Use **File ▸ Save project** to keep a complete `.mbro` file.
On the desktop you choose the destination in a system dialog. In the web
version the file goes to your browser's downloads.

## 2. A first design

1. **File ▸ Design settings** – pick your hoop and fabric. The fabric preset
   sets sensible density, underlay and pull compensation for new objects.
2. Choose the **Ellipse** tool and drag on the canvas. A tatami-filled shape
   appears with its stitches.
3. In **Properties**, change the stitch type, colour, spacing or angle.
4. Press **Player** to watch the stitch-out order.
5. Press **Export JEF**, check the thread list and save the file.

## 3. Digitizing tools

| Tool | Key | Use |
| --- | --- | --- |
| Select | `V` | Click or drag a marquee. Drag to move, handles to scale, round handle to rotate. `Shift` adds to the selection |
| Reshape | `H` | Edit nodes and Bézier handles, see *Editing curves* below. The green handle sets the stitch angle |
| Pen | `W` | Bézier curves. Click = corner node; click and drag = smooth node with handles (`Alt` while dragging = sharp handle). Click the first node to close the shape, `Enter` or double-click to finish it open, `Backspace` removes the last node |
| Line | `\` | Drag a straight line. `Ctrl` snaps to 15° |
| Closed | `F` | Left click = corner node, right click = curve node, `Enter` or double-click finishes, `Backspace` removes the last node |
| Open | `N` | Same, for lines and outlines |
| Blocks | `B` | Satin column: click point pairs on alternating sides of the column; stitches turn to follow each pair |
| Free fill / Free line | | Draw with the mouse held down; the stroke is smoothed |
| Rect / Ellipse / Polygon / Star / Heart | `R`, `E` | Drag from corner to corner. `Shift` keeps proportions |
| Hole | | Digitize a hole inside the selected fill |
| Text | `A` | Click to place lettering, then edit it in Properties |
| Image | | Open a bitmap for auto-digitizing |
| Knife | `K` | Drag a line across the selected objects to cut them |
| Measure | `M` | Drag to read distance and angle in the status bar |
| Pan / Zoom | `P`, `Z` | Drag to pan; click or drag a box to zoom |

### Fill and stroke

Every drawing tool uses the **Fill** and **Stroke** settings of the context
bar, like a vector drawing program:

- **Fill** – the stitch type and colour used inside closed shapes, or
  *No fill*.
- **Stroke** – the stitch type, width (mm) and colour sewn along the path, or
  *No stroke*. Open paths and lines only have a stroke.
- **Auto (satin by width)** turns the stroke into embroidery for you: a stroke
  of 1 mm or wider becomes a satin line of exactly that width, with underlay
  chosen by width; a thinner stroke becomes a running stitch.

A closed shape with both gets one object that sews the fill first and the
stroke on top, each in its own colour. Both can be changed afterwards in
**Properties** (the *Stroke* section has its own stitch type, width, density,
underlay and colour).

### Editing an import

**Layers** opens automatically. Every visible vector element or traced
region has its own row, even when several share a thread. Holes stay with
their parent. The first imported layer is selected.

1. Click **Edit** beside a thumbnail. Rename the layer in **Name**.
2. On a shape, choose **Fill stitch** and **Stroke stitch** independently.
   Use the swatches in each section to change just that part. **No fill**
   leaves any stroke in place. Turning both off leaves editable artwork.
3. On a line, choose **Line stitch**. Running stitches wider than a single
   thread use parallel tracks at roughly 0.4 mm spacing when you set the
   width explicitly. Motif runs use the motif size. Use **Object ▸ Close
   shape** on a line with at least three nodes to make it fillable.
4. Choose **Reshape** or press **H**. Moving a node changes the shape and
   its attached border together. Use **Earlier** and **Later** or return to
   **Layers** and drag to the upper or lower half of a row.
5. Check the **Player** and save a `.mbro` project to retain editable
   settings. A machine file contains the resulting needle movements.

### Live stitch preview

With **Live** switched on (context bar) the stitches of the shape you are
drawing are shown while you draw it, in the chosen colours, so you see satin
width, fill direction and density before the shape is finished. Reshaping
nodes and handles also regenerates the stitches while you drag.

### Editing curves

With the **Reshape** tool:

| Action | Result |
| --- | --- |
| Drag a node | Moves it (its handles follow). `Shift`+click or a marquee selects several |
| Drag a handle | Bends the curve. The opposite handle stays in line (smooth node) |
| `Alt` + drag a handle | Moves that handle alone, making a sharp (cusp) node |
| `Shift` + drag a handle | Keeps both handles the same length (symmetric node) |
| `Alt` + drag a node | Pulls a new pair of handles out of a corner node |
| Click the outline | Adds a node; on a Bézier segment the curve keeps its exact shape |
| `Space` | Toggles the selected nodes between corner and automatic smooth |
| `Q` | Gives the selected nodes editable Bézier handles |
| `Del` | Deletes the selected nodes |
| Arrow keys | Nudge by 0.2 mm (`Shift` = 2 mm) |

The same operations are available as buttons in the context bar while Reshape
is active: **Corner**, **Smooth**, **Bézier**, **Delete**, **Break** (split
the path at the node) and **Open/close**.

Nodes come in three kinds: corners (square), automatic smooth nodes whose
curve is computed from their neighbours (round), and Bézier nodes with
explicit handles (round, with handle lines).

## 4. Stitch types

### Outlines

| Type | Notes |
| --- | --- |
| Single run | One pass, stitch length adjustable |
| Triple run | Each stitch sewn three times (bean stitch) |
| Backstitch, Stem, Sculpture | Heavier hand-look outlines |
| Zigzag, E-stitch | Open decorative / appliqué edges |
| Satin line | Constant-width satin border |
| Motif run | A repeated motif along the line |
| Appliqué | Placement line → stop → tack-down → stop → cover stitch |

### Fills

| Type | Notes |
| --- | --- |
| Tatami | Rows of run stitches with offset needle penetrations; several patterns |
| Satin | Stitches span the shape; long stitches are split automatically |
| Contour / Spiral | Rows follow the shape outline inward |
| Radial | Stitches radiate from the shape centre |
| Stipple | Meandering single line, for quilting-style backgrounds |
| Cross stitch | Crosses on a fixed grid |
| Motif fill | A motif repeated over the area |
| Zigzag fill | Open, light fill |
| Trapunto | Open rows with travel kept at the edges |

### Properties that matter most

- **Spacing (density)** – distance between rows. Smaller = denser. 0.4 mm is a
  normal tatami / satin density for 40 wt thread.
- **Stitch length** – needle-to-needle distance in runs and tatami.
- **Stitch angle** – direction of fill rows.
- **Pull compensation** – widens shapes across the stitch direction to
  counteract fabric pull. Use more on knits.
- **Underlay** – stabilising stitches sewn first. Edge run for narrow shapes,
  zigzag or tatami underlay for wide ones.
- **Jagged edge** – randomises row ends for fur and soft shading.
- **Accordion spacing** – gradually opens the density across the shape.
- **Hand-stitch effect** – small random displacement of needle points.
- **Tie-in / tie-off, trim after** – lock stitches and trims per object.

## 5. Lettering

Select the **Text** tool, click on the canvas and type in Properties. You can
set font, height, letter and line spacing, alignment, baseline (straight, arc,
vertical), envelope distortion and the stitch type (satin for most text,
tatami for large letters, run for very small ones). As a guide, satin
lettering below about 5 mm high rarely sews well.

**Layout ▸ Team names** takes one name per line and produces either a set of
designs or a stacked list from the selected text object.

## 6. Auto-digitizing

**File ▸ Auto-digitize image** (`Ctrl+I`, drag-and-drop or paste also work).
Choose a starting preset, adjust the parameters while watching the preview,
click colour chips to leave colours out, then **Create objects**. Every
parameter is described in [VECTORIZER.md](VECTORIZER.md).

Clean logos and clip-art with few flat colours give the best results.
For photographs use **File ▸ Photo stitch** (`Ctrl+Shift+I`) instead: it
shades the picture with thread rather than tracing flat regions. See
[PHOTOSTITCH.md](PHOTOSTITCH.md).

**File ▸ Insert image as backdrop** places the picture underneath as a
tracing guide for manual digitizing (`D` toggles it).

## 7. Editing and arranging

- **Arrange** – group, lock, align, distribute, mirror, rotate.
- **Object ▸ Convert** – change the stitch type of the selection in one step.
- **Object ▸ shaping** – Weld, Intersect, Exclude, Trim front / back, Divide.
- **Remove overlaps** – cuts lower objects under upper ones, keeping a chosen
  overlap, to avoid bulletproof layers.
- **Fill holes**, **Outlines and offsets** – build new objects from existing
  shapes (borders, echo outlines, knock-downs).
- **Colour blending** – duplicates a fill with opposing accordion spacing in a
  second colour to form a gradient.
- **Break apart** – splits text into letters and compound shapes into parts.
- **Convert to manual stitches** – freezes the generated stitches so that each
  needle point can be moved with the Reshape tool. Thread changes and appliqué
  pauses split the object into grouped runs. Use **Arrange ▸ Ungroup** to
  select the runs individually.
- **Process stitches** – scales density and stitch length of the selection.

## 8. Layout

**Mirror-copy**, **Copy array** and **Circle layout / wreath** duplicate the
selection in regular patterns.

## 9. Sequence and connectors

The **Layers** docker lists objects in sewing order. Drag to reorder, or use
**Layout ▸ Sequence by colour** (fewest thread changes) and **Optimise
sequence** (shortest travel between objects of the same colour).

Short connections between objects of the same colour are sewn as travel
stitches. Above *Trim connectors longer than* (Design settings, default
3 mm), MBro trims the thread and jumps to the next object. **Never trim**
keeps the connection sewn and splits it at the maximum stitch length.
Imported manual runs retain explicit jumps and trims between paths.

Inside an object MBro avoids trims on its own. The underlay is sewn as one
continuous run, and the fill is planned section by section so that the needle
walks from one part of the shape to the next around the holes, under stitches
that are still to come. A trim inside an object only remains when its parts
are not connected, or when the walk would be longer than about 150 mm. With
*Closest join* an object starts where the previous one ended and finishes next
to the following object of the same colour.

**Optimise sequence** measures the distance between the real outlines of the
objects and checks the result against the stitch plan: the sequence is only
changed when that saves trims or jump length.

## 9b. Production tools

The **Production** menu collects the checks and helpers used just before
stitching.

### Check design (`F7`)

Analyses the finished stitches and lists problems, warnings and notes. Most
entries have a **Show** button (selects the objects and zooms to the spot)
and a one-click fix.

| Check | Fix offered |
| --- | --- |
| Design larger than the hoop, off-centre, or too close to the edge | Centre in hoop, Multi-hooping |
| Larger than the biggest hoop a JEF file can declare (200 × 200 mm) | Multi-hooping |
| More than 100,000 stitches or 254 thread changes | Remove overlaps, Smart colour sort |
| Areas with more than about 2½ layers of stitching | Remove overlaps |
| Stitches longer than 7.5 mm, many stitches shorter than 0.5 mm | – |
| Satin lines narrower than 1 mm, very wide satin without auto split | – |
| Filled lettering smaller than 5 mm | – |
| Fills without underlay (a warning on knits, fleece and towels) | Apply fabric settings |
| Towel or fleece without a knockdown layer | Add knockdown |
| Thread changes that can be saved, many trims | Smart colour sort, Optimise sequence |
| Landscape design in a portrait hoop | handled by the export dialog |

### Smart colour sort

Reorders the objects so that each thread is used as few times as possible,
but never moves an object across another one that it overlaps, so the design
looks the same. (The simpler *Layout ▸ Sequence by colour* ignores overlaps.)

### Basting box

Sews a loose rectangle around the design before anything else, to hold
floated fabric, topping or stabiliser and to show where the design will land.

### Knockdown stitch

Adds a light open fill, optionally cross-hatched, under the selection or the
whole design. It is stitched first, in the fabric colour, and flattens the
pile of towels, fleece and velvet so the design does not sink in.

### Multi-hooping

For designs larger than your hoop. MBro lays out the smallest grid of
overlapping hoop positions that covers the design, assigns every object to
the hooping it fits best and exports one JEF file per hooping.

- Objects are never cut in half. One that is too large for a single hooping
  is shown in red and left out: cut it with the Knife or Break apart first.
- With **registration crosses**, each file ends by sewing two small crosses in
  the overlap; the next file starts by sewing the same crosses and then stops,
  so you can re-hoop until the needle drops into the crosses already sewn.
- The dialog lists each hoop centre relative to the design centre, for
  marking the fabric.

Alignment between hoopings depends on how accurately the fabric is re-hooped;
keep at least 20 mm overlap and test on scrap first.

## 10. Views

| Key | View |
| --- | --- |
| `T` | Realistic thread rendering |
| `S` | Stitches |
| `L` | Object shapes |
| `.` | Needle points |
| `J` | Connectors (jumps) |
| `U` | Underlay |
| `G` | Grid |
| `Shift+H` | Hoop |
| `D` | Backdrop image |
| `Shift+R` | Stitch player (`Space` play / pause, arrows step, `Home` / `End`) |

**View ▸ Density map** colours the design by local stitch density to reveal
areas that are too heavy.

## 11. Threads and colourways

The **Threads** docker holds the design palette. Colours are matched to the
Janome thread chart on export; the worksheet lists the matched thread for each
colour stop. Colourways store alternative palettes and fabric colours for the
same design.

## 12. Files

| Action | Formats |
| --- | --- |
| Open / import | `.mbro`, `.svg` (shapes), images, and stitch files as manual stitches: `.jef`, `.sew`, `.jpx` (Janome / Elna), `.pes`, `.pec` (Brother), `.dst`, `.exp`, `.xxx` |
| Export | `.jef`, `.dst`, `.exp`, `.svg`, `.png` |
| Print | **File ▸ Production worksheet** – preview, size, stitch count, colour sequence, estimated time |

To export part of a design, select its objects and open **Export JEF**,
**Export DST** or **Export EXP**. Enable **Export selected objects only**.
The stitch count, dimensions, thread sequence and hoop checks update for the
visible selection. The optional project download still includes all objects.

SVG import reads basic shapes, compound paths and local symbol instances.
It keeps Bézier handles, transforms and names where available. Disjoint
islands are separate. A filled open path has an implicit closing edge, so
its open stroke gets its own line. A visible gradient stop supplies a single
editable thread colour. Convert live text to paths and flatten masks, clips,
patterns and filters before import. Embedded images and external references
are skipped. When reopening an SVG exported by MBro, the importer
skips the stitch preview for shapes that already have editable outlines.
Keep the `.mbro` file for exact stitch settings.

See [JEF.md](JEF.md) for transferring designs to the machine.

## 13. Keyboard shortcuts

`F1` shows the full list inside the app.

| Keys | Action |
| --- | --- |
| `Ctrl+Z` / `Ctrl+Y` | Undo / redo |
| `Ctrl+C` `Ctrl+X` `Ctrl+V` `Ctrl+D` | Copy, cut, paste, duplicate |
| `Ctrl+A` / `Esc` | Select all / deselect |
| `Ctrl+G` / `Ctrl+U` | Group / ungroup |
| `Ctrl+K` | Break apart |
| `Ctrl+1` / `Alt+1` | Mirror horizontally / vertically |
| `Shift+M` / `Shift+I` | Convert to tatami / satin fill |
| `Ctrl+Shift+E` / `Ctrl+Shift+O` | Remove overlaps / outlines and offsets |
| `I` | Optimise sequence |
| `Ctrl+O` `Ctrl+S` `Ctrl+I` `Ctrl+E` `Ctrl+P` | Open, save, auto-digitize, export JEF, worksheet |
| `+` / `-` | Zoom in / out |

## 14. Practical tips

- Always stitch a test on the same fabric and stabiliser as the final piece.
- Dense fills on stretchy fabric need more underlay and pull compensation.
- Keep satin stitches between roughly 1.5 mm and 7 mm wide; wider ones are
  split automatically, narrower ones should become runs.
- Sew background fills first and details last; use Remove overlaps when more
  than two layers stack up.
