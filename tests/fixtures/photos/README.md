# Real-photo vision fixtures

`make bench-vision` measures how well the browser vision pipeline reads **real** board photos:

| Metric | Meaning |
|---|---|
| **Detect / MaxCorner** | Did `detectBoardQuad` find the board? The worst corner error is shown as a % of the grid diagonal. |
| **RawAcc** | Per-cell accuracy of `scanBoardDetailed` using the *labelled* corners. This isolates colour classification. |
| **Repaired** | The same, after the WASM rule-constrained repair (`analyze_board`). |
| **EndToEnd** | Detected corners → scan → repair, compared with the labelled grid. |

With no fixtures here, the benchmark prints `[SKIP]` and passes. CI always runs the synthetic `--self-test` as well: seven rendered scenes ([tests/bench/synthetic.mjs](../../bench/synthetic.mjs)) covering board glare, glare streaks crossing the table, lamp hotspots, white paper next to the board and a soft rim flare, each checked at the auto-snap (480 px) and live-tracking (320 px) resolutions.

## Adding a fixture (easiest: from the app)

1. Open the app, then start the camera or load a photo of a real game.
2. Make sure the four corner handles sit on the **inner 20×20 grid** corners.
3. Fix any misread cells in **Edit** mode, so the grid on screen is the ground truth.
4. Go to **Settings → Vision Benchmark → Save Test Fixture**. This downloads `blokus-fixture-<time>.png` and `.json`.
5. Copy both files into this folder, rename them descriptively (e.g. `kitchen-lamp-glare.png/.json`) and update the `image` field.
6. Optionally add an `expect` block to lock in a regression threshold.

## Format

`<name>.png` (8-bit PNG, any colour type, non-interlaced) or `<name>.ppm` (binary P6), plus `<name>.json`:

```json
{
  "image": "kitchen-lamp-glare.png",
  "corners": [{ "x": 212.5, "y": 88 }, { "x": 1010, "y": 102 }, { "x": 1064, "y": 905 }, { "x": 160, "y": 880 }],
  "grid": [
    "B..................Y",
    "...20 rows of 20 chars: . = empty, B Y R G = Blue Yellow Red Green..."
  ],
  "satThreshold": 0.28,
  "note": "evening, warm ceiling lamp, phone held at ~40°",
  "expect": { "maxCornerErrPct": 2.0, "minCellAcc": 0.97, "minCellAccRepaired": 0.99, "minCellAccDetected": 0.97 }
}
```

- `corners` are the TL, TR, BR, BL corners of the **playing grid**, not the outer tray, in the image's pixel coordinates.
- Every `expect` key is optional. A fixture without `expect` is reported but never fails the build.

To convert a JPEG/HEIC phone photo (fixes EXIF rotation and resizes to ≤1280 px; needs Pillow):

```bash
python3 scripts/photo_to_fixture.py IMG_1234.jpg tests/fixtures/photos/kitchen-lamp-glare
```

This writes the `.png` and a template `.json`. Fill in `corners` and `grid` by hand, or load the PNG in the app and use *Save Test Fixture*.

## Privacy

Fixtures are committed to a public repository. Only add photos you are happy to publish. Crop out faces and personal items.
