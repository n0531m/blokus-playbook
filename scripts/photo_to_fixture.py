#!/usr/bin/env python3
"""Convert a phone photo (JPEG/HEIC/...) into a vision-benchmark fixture skeleton.

    python3 scripts/photo_to_fixture.py IMG_1234.jpg tests/fixtures/photos/kitchen-lamp-glare

Writes <out>.png (EXIF-rotated, longest side <= --max-side) and, if missing, a template
<out>.json whose corners/grid you then fill in (or load the PNG in the app and use
Settings -> Save Test Fixture). If <out>.json already exists with corners labelled on the
original photo, pass --rescale-corners to scale them to the resized PNG.
Requires Pillow (pip install pillow).
"""
import argparse
import json
import os
import sys

try:
    from PIL import Image, ImageOps
except ImportError:  # pragma: no cover
    sys.exit("Pillow is required: pip install pillow")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("photo")
    ap.add_argument("out", help="output path without extension")
    ap.add_argument("--max-side", type=int, default=1280)
    ap.add_argument("--rescale-corners", action="store_true")
    args = ap.parse_args()

    img = ImageOps.exif_transpose(Image.open(args.photo)).convert("RGB")
    scale = min(1.0, args.max_side / max(img.size))
    if scale < 1.0:
        img = img.resize((round(img.width * scale), round(img.height * scale)), Image.LANCZOS)
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    png_path = args.out + ".png"
    img.save(png_path, optimize=True)

    json_path = args.out + ".json"
    name = os.path.basename(args.out)
    if os.path.exists(json_path):
        meta = json.load(open(json_path))
        if args.rescale_corners and scale < 1.0:
            meta["corners"] = [{"x": round(p["x"] * scale, 1), "y": round(p["y"] * scale, 1)} for p in meta["corners"]]
        meta["image"] = name + ".png"
    else:
        w, h = img.size
        meta = {
            "image": name + ".png",
            "corners": [{"x": 0.2 * w, "y": 0.2 * h}, {"x": 0.8 * w, "y": 0.2 * h},
                        {"x": 0.8 * w, "y": 0.8 * h}, {"x": 0.2 * w, "y": 0.8 * h}],
            "grid": ["." * 20 for _ in range(20)],
            "satThreshold": 0.28,
            "note": "TODO: label corners (inner 20x20 grid, TL,TR,BR,BL) and grid (. B Y R G)",
        }
    with open(json_path, "w") as f:
        json.dump(meta, f, indent=2)
        f.write("\n")
    print(f"Wrote {png_path} ({img.width}x{img.height}) and {json_path}")


if __name__ == "__main__":
    main()
