## What's new in MBro 0.2.0

- SVG and bitmap imports open in **Layers**. Drag thumbnails to change sewing order, then choose **Edit** to adjust one layer at a time.
- Shapes have independent fill and stroke patterns and colours. **Reshape** edits both together. Lines have their own stitch pattern and width.
- Bitmap tracing detects thin lines and can link a matching border to its fill. Adjust **Trace lines up to** in millimetres or set it to zero to keep filled regions.
- SVG import preserves Bézier handles, holes and local symbol instances. Disjoint islands appear as separate layers.

Save your design as a `.mbro` project to keep the layers editable.

## Install MBro

- **Windows x64** — run the `.exe` installer.
- **macOS** — open the universal `.dmg` and drag MBro into Applications.
- **Linux x64** — install the `.deb` on Debian or Ubuntu, or make the `.AppImage` executable and open it.

The editor works offline. MBro checks GitHub for stable updates at startup
and every six hours. **Help → Check for updates** starts a manual check.
Windows and Linux install downloaded updates at normal exit. Debian may
ask for authorization. On ad hoc Mac builds, choose **Show in Finder**,
extract the ZIP, quit MBro and replace the app in Applications.

These builds have no verified publisher signature. Windows may show a
warning and macOS may block launch. The YAML files, ZIP and block maps
support the updater. SHA256SUMS.txt lists checksums for manual verification.

[Guida in italiano](https://github.com/gslf/MBro/blob/main/docs/INSTALLAZIONE.md)
