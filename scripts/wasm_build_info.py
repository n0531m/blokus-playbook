#!/usr/bin/env python3
"""Record / verify which C++ sources the committed docs/wasm coach was built from.

  python3 scripts/wasm_build_info.py          # write docs/wasm/BUILD_INFO.json (called by `make wasm`)
  python3 scripts/wasm_build_info.py --check  # exit 1 if sources or binaries drifted since last `make wasm`
"""
import hashlib
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SOURCES = [
    "src/wasm_coach.cpp",
    "src/rl_agent.hpp",
    "src/blokus_engine.hpp",
    "src/embedded_weights.hpp",
    "Makefile",
]
ARTIFACTS = ["docs/wasm/blokus_coach.mjs", "docs/wasm/blokus_coach.wasm"]
INFO = ROOT / "docs/wasm/BUILD_INFO.json"


def sha256(rel: str) -> str:
    data = (ROOT / rel).read_bytes()
    if rel == "Makefile":
        # Only the wasm recipe matters; ignore unrelated Makefile edits
        text = data.decode()
        start = text.index("wasm:")
        end = text.index("\n\n", start)
        data = text[start:end].encode()
    return hashlib.sha256(data).hexdigest()


def emcc_version() -> str:
    try:
        out = subprocess.run(["emcc", "--version"], capture_output=True, text=True, check=True).stdout
        return out.splitlines()[0].split(")")[1].strip().split(" ")[0] if ")" in out else out.splitlines()[0]
    except Exception:
        return "unknown"


def current() -> dict:
    return {
        "sources": {s: sha256(s) for s in SOURCES},
        "artifacts": {a: sha256(a) for a in ARTIFACTS},
    }


def main() -> int:
    if "--check" in sys.argv:
        if not INFO.exists():
            print(f"ERROR: {INFO.relative_to(ROOT)} missing — run `make wasm`.")
            return 1
        recorded = json.loads(INFO.read_text())
        now = current()
        bad = [k for k, v in now["sources"].items() if recorded["sources"].get(k) != v]
        bad += [k for k, v in now["artifacts"].items() if recorded["artifacts"].get(k) != v]
        if bad:
            print("ERROR: docs/wasm is stale relative to:\n  " + "\n  ".join(bad))
            print("Run `make wasm` (Emscripten " + recorded.get("emscripten", "?") + ") and commit docs/wasm/.")
            return 1
        print("docs/wasm BUILD_INFO matches sources and artifacts.")
        return 0

    info = {"emscripten": emcc_version(), **current()}
    INFO.write_text(json.dumps(info, indent=2) + "\n")
    print(f"Wrote {INFO.relative_to(ROOT)} (emscripten {info['emscripten']})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
