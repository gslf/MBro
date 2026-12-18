# JEF export and machine transfer

JEF is the stitch format read by Janome and Elna embroidery machines.

> The files MBro writes follow the publicly documented layout and are read
> back correctly by an independent library, but they have not been verified
> on a physical machine. Test on scrap fabric first.

## Exporting

**File ▸ Export JEF** (`Ctrl+E`, or the button in the context bar).

| Option | Meaning |
| --- | --- |
| File name | Keep it short and plain (letters and digits); some machines truncate or hide other names |
| Export selected objects only | Available when objects are selected. Exports the visible selection in sewing order and updates the thread list and hoop checks |
| Rotate 90° for the hoop | Janome / Elna machines never turn a design to suit the hoop. This turns the stitches in the file; it is switched on automatically when the hoop is rotated in Design settings or when the design only fits turned |
| Centre design in hoop | Recommended. The machine places the design centre at the hoop centre |
| Write trim commands | Trims are written as short runs of zero-length jumps, which machines with an automatic thread cutter interpret as "cut" |
| Jumps per trim | How many zero-length jumps form one trim (default 3) |
| Also save the full project | Downloads the complete `.mbro` alongside the stitch file, including objects outside the selection |

The dialog lists the thread sequence exactly as written to the file, matched
to the Janome thread chart. The machine shows these colours; you can of
course thread any brand in the same order.

## Hoops

A JEF file stores one of five hoop codes. MBro uses the code of the design's
hoop when it is one of them and the stitches fit. Otherwise MBro chooses
the smallest standard hoop that covers the exported positions, including
any offset from the centre.

| Code | Sewing field |
| --- | --- |
| 1 | 50 × 50 mm |
| 0 | 110 × 110 mm |
| 3 | 126 × 110 mm |
| 2 | 140 × 200 mm |
| 4 | 200 × 200 mm |

Larger hoops in the list (for example 170 × 200, 240 × 200, 230 × 300,
200 × 360) can be chosen as a working area. If the stitches extend beyond
all five fields, MBro warns you and uses code 4. Whether your machine accepts a design larger than
200 × 200 mm from a plain JEF file depends on the model; check its manual.

## Limits applied on export

- Coordinates are stored in 0.1 mm steps; one stitch moves at most 12.7 mm.
  Longer movements are split (Design settings ▸ *Maximum stitch length*).
- Stitches shorter than the *Small stitch filter* are removed.
- A colour change between two blocks that map to the same Janome thread is
  written as a stop, so the machine still pauses.
- Appliqué stops are written as pauses.

## If the design does not appear on the machine

The usual causes, in order of likelihood:

1. **Wrong folder.** The file must be directly inside `EMB/Embf`, not in a
   sub-folder of it.
2. **File name.** Use at most 8 letters or digits, no spaces or symbols. The
   export dialog warns about other names.
3. **Too large for the hoops the machine knows.** A design over 200 × 200 mm,
   or one that only fits a hoop the machine does not have, may be hidden or
   refused. Use Multi-hooping.
4. **Orientation.** A landscape design for a portrait hoop must be rotated in
   the file (see *Rotate 90° for the hoop*).
5. **Size of the file.** Stay under 100,000 stitches and 254 thread changes.
6. **USB stick.** Format it as FAT32 on the machine itself.

Run **Production ▸ Check design** before exporting: it tests points 3 to 5.

## Importing designs made elsewhere

Purchased designs in JEF, SEW, JPX, PES, PEC, DST, EXP or XXX format can be
opened and re-exported as JEF. They arrive as manual stitches: you can move,
rotate, mirror, recolour, combine and re-sequence them, but scaling them by
more than about 10 % changes the density, because the stitches are not
recalculated. The PES, PEC and XXX readers were checked against an independent
library; SEW and JPX follow the published layout but were not tested with real
files.

## Copying to the machine

1. Use a USB stick formatted as FAT32 (small sticks, 16 GB or less, are the
   most reliable).
2. Insert it into the machine once so that it creates its folders: `EMB`
   with an `Embf` sub-folder.
3. Copy the `.jef` file into `EMB/Embf`.
4. On the machine, open the USB source and select the design.

## Other formats

- **DST** (Tajima) – no colours are stored, only colour-change stops.
- **EXP** (Melco / Bernina) – same, no colour information.

Both can be imported again as manual stitches.
