# Contributing to Blokus Playbook & AR Coach

Thank you for your interest in contributing! Please follow these guidelines to keep the repository clean, fast, and maintainable.

## 1. Issue-First Workflow

- **Open an issue first** before implementing any new feature, enhancement, or bug fix (unless an open issue already tracks it).
- Use the provided [Bug Report](.github/ISSUE_TEMPLATE/bug_report.yml) or [Feature Request](.github/ISSUE_TEMPLATE/feature_request.yml) templates with clear scope, acceptance criteria, and an appropriate label (`bug` or `enhancement`).
- Reference `Closes #<N>` in your commit message and pull request description so the issue closes automatically when merged.

## 2. Prerequisites

- `g++` with C++20 and `pthread` support
- `make`
- Node.js 22+ (for vision, i18n, and PWA tests)
- Python 3 (for `scripts/embed_weights.py`)
- Emscripten **3.1.74** (`em++`, see `EMSDK_VERSION` in the Makefile) if rebuilding the WebAssembly coach (`make wasm`). Any change to `src/wasm_coach.cpp`, `src/rl_agent.hpp`, `src/blokus_engine.hpp`, or the weights requires re-running `make wasm` and committing `docs/wasm/` (CI verifies this).

## 3. Build & Test

```bash
# Compile native binaries (blokus_sim, piece_telemetry, train_rl)
make build

# Run full automated regression suite (bitboard engine, WASM coach repair/MCTS, vision CV, i18n, PWA)
make test

# Verify embedded RL weights stay synced with models/rl_4p_weights.txt
python3 scripts/embed_weights.py && git diff --exit-code src/embedded_weights.hpp

# Rebuild browser WebAssembly coach (docs/wasm/blokus_coach.{mjs,wasm})
make wasm

# Real-photo vision benchmark (corner error, per-cell accuracy raw / after repair / end-to-end)
make bench-vision
```

### Contributing real board photos (vision benchmark)

The synthetic vision tests can't capture real lighting, glare or camera optics, so labelled real photos are the most valuable vision contribution. In the app, go to **Settings → Vision Benchmark → Save Test Fixture**. First correct the grid in Edit mode, then drop the exported `.png` + `.json` into `tests/fixtures/photos/`. See [tests/fixtures/photos/README.md](tests/fixtures/photos/README.md) for the format and optional `expect` regression thresholds. If a vision change lowers fixture accuracy, call it out in the PR.

## 4. Architecture & Project Conventions

- **WebAssembly Logic & Model Privacy:** Keep Blokus rules, move generation, shape recognition, and trained RL/MCTS weights compiled inside `docs/wasm/blokus_coach.wasm` (built via `make wasm`). Never embed raw model weights or core game/AI logic in `docs/index.html` or readable JavaScript (`docs/js/*`).
- **Bilingual (EN/JA) Parity:** Every user-facing string in `docs/` must have matching English (`en`) and Japanese (`ja`) entries in `docs/js/i18n.js`.
- **Offline PWA Cache Hygiene:** Whenever static assets, workers, or WASM files in `docs/` change, bump `CACHE_NAME` in `docs/sw.js` and ensure all required files are listed in `PRECACHE_ASSETS`.
- **Live Camera AR Expectations:** In live camera view, board corners must auto-adjust continuously to track the physical board (with effortless manual override on drag), keeping detected pieces and recommended moves projected in real-time perspective at 60fps.

## 5. License

By contributing to this repository, you agree that your contributions will be licensed under the [Apache License 2.0](LICENSE). Please preserve existing attribution notices in [NOTICE](NOTICE).
