# Blokus Playbook, Simulator & Self-Play RL + MCTS Agent

[![Live AR Coach PWA](https://img.shields.io/badge/Live%20AR%20Coach-GitHub%20Pages-2563eb?logo=githubpages&logoColor=white)](https://n0531m.github.io/blokus-playbook/)
[![CI](https://github.com/n0531m/blokus-playbook/actions/workflows/ci.yml/badge.svg)](https://github.com/n0531m/blokus-playbook/actions/workflows/ci.yml)
[![License: Apache 2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)

A simulation-backed **Blokus Strategy Playbook**, a fast C++20 bitboard engine, and a **4-player Self-Play Reinforcement Learning (PPO + 4-Player State-Value Critic) + PUCT MCTS** agent trained from scratch on CPU.

## Contents

- **[docs/](docs/)** — **[Live AR Coach PWA](https://n0531m.github.io/blokus-playbook/)** (installable offline Mobile Browser AR Blokus Coach published via GitHub Pages, bilingual **English / Japanese**):
  - Rear-camera live viewfinder (`getUserMedia`) with **continuous ~9 Hz perspective- & rotation-invariant 4-corner Auto-Tracking** (`QuadTracker` + Otsu/convex-hull corner detection + one-tap Manual/Auto toggle), plus Photo Upload (with Auto-Snap) and Demo Board fallback.
  - Projective homography (`3×3` DLT), **CIE L\*a\*b\* 5-tap lighting calibration** (persisted in `localStorage`) + white-balanced HSV/Lab fallback, temporal frame stabilization, and a **5-color tap/drag paint brush** for instant cell correction.
  - Color selector (**Blue / Yellow / Red / Green**), **4-Player FFA & 2-Player Classic (2 colors)** mode, automatic rotated-board starting-corner canonicalization, and connected-component piece tracking.
  - **Compiled WebAssembly in a Web Worker (`docs/wasm/blokus_coach.wasm`, 244 KB + `docs/js/coach_worker.js`):** All Blokus rules, shape recognition, embedded `BLOKUS_RL_V2` `PolicyNet`/`ValueNet` weights, and Max$^n$ / 2P PUCT MCTS run off the main UI thread inside binary WASM for silky 60fps AR — zero model weights or AI logic exposed in HTML/JS.
- **[PLAYBOOK.md](PLAYBOOK.md)** / **[PLAYBOOK.ja.md (日本語)](PLAYBOOK.ja.md)** — Complete human-readable Blokus strategy guide (English & Japanese) backed by 12,500+ heuristic simulations and self-play RL feature discovery:
  - Five Golden Rules & turn-by-turn decision flowchart
  - Opening blueprints (`W5 → F5 → X5/N5`), mid-game frontier tactics, and endgame packing rules
  - Piece-by-piece danger rankings (why `O4` is stranded in 68–83% of games)
  - 4-player vs. 2-player strategic shifts, turn-order adjustments, and RL-discovered insights (including bitboard Voronoi territory control)
- **[src/wasm_coach.cpp](src/wasm_coach.cpp)** & **[scripts/embed_weights.py](scripts/embed_weights.py)** — Emscripten C++20 → WebAssembly build pipeline (`make wasm`, pinned Emscripten `3.1.74`, `-sENVIRONMENT=web,worker,node`). CI rebuilds `docs/wasm` reproducibly and fails if the committed binary, `docs/wasm/BUILD_INFO.json`, or the Node smoke test (`make test-wasm`) drift from source.
- **[src/blokus_engine.hpp](src/blokus_engine.hpp)** — Single shared 400-cell bitboard Blokus engine (exact 21 polyominoes, 91 unique orientations, 30,433 static placements, fast bitboard dilation/pocket/lane ops, 4P & 2P team utilities) used by all simulator, telemetry, RL training, and WASM targets.
- **[src/rl_agent.hpp](src/rl_agent.hpp)** — Self-play RL + search architecture (`BLOKUS_RL_V2`):
  - **PolicyNet (`42 → 48 tanh + residual linear skip → 1`, 2,154 params):** Evaluates legal afterstates across phase, piece-specific hand indicators, spacious corner quality, 2-step expansion volume, **3-layer bitboard Voronoi territory ratio/margin**, **2×2 pocket & 1×4 lane reachability**, frontier spread, and opponent corner pressure (teammate-aware in 2P mode).
  - **ValueNet (`28 → 48 tanh → 1`, 1,441 params):** 4-player / zero-sum 2P state-value critic trained on all 4 seats at every turn.
  - **Max$^n$ / 2P PUCT MCTS (`MCTSAgent`):** Progressive widening (`top_k = 14`) guided by `PolicyNet` priors and instant `ValueNet` leaf evaluation.
- **[src/train_rl.cpp](src/train_rl.cpp)** — 4-thread parallel pure self-play + historical-league PPO-clip (`GAE-λ`) + Stage-2 MCTS Expert Iteration trainer and held-out benchmark suite (never trains against `Phase Tactician`).
- **[models/rl_4p_weights.txt](models/rl_4p_weights.txt)** — Pretrained `BLOKUS_RL_V2` checkpoint (`50 KB`).
- **[src/blokus_sim.cpp](src/blokus_sim.cpp)** & **[src/piece_telemetry.cpp](src/piece_telemetry.cpp)** — Heuristic tournament suite (5 experiments + `--verify-only` engine unit assertions) and piece-level telemetry runner.

## Quick Start

Requires `g++` (C++20, pthreads) and `make` (plus `em++` / Emscripten for `make wasm`).

```bash
# Compile all native binaries (blokus_sim, piece_telemetry, train_rl)
make build

# Run full automated regression suite (bitboard engine, WASM coach repair/MCTS, vision CV, i18n, PWA)
make test

# Evaluate the pretrained v2 RL-MLP and RL-MCTS agents (~45 seconds)
make eval-rl

# Train a new RL agent from random weights via 4-thread self-play PPO + MCTS Expert Iteration
make train-rl

# Rebuild the browser WebAssembly coach (docs/wasm/blokus_coach.{mjs,wasm})
make wasm

# Run the heuristic 5-experiment benchmark suite (~1.5 minutes)
make sim

# Run the 800-game piece telemetry pass (~10 seconds)
make telemetry
```

## Headline Results (`BLOKUS_RL_V2`)

### 1. PUCT MCTS Hybrid vs. 3× Held-Out `Phase Tactician` (80 balanced-seat games each)
*(Equal-strength 4-player baseline = **25.0%**; `Phase Tactician` was never seen during RL training.)*

| Matchup | RL Win % | RL Avg Score | 3× Opponents Avg Score | RL Full Clear % |
|---|---:|---:|---:|---:|
| **RL-MCTS (128 sims)** vs. 3× Phase Tactician | **46.9%** | **−11.9** | −15.8 | 1.2% |
| **RL-MCTS (64 sims)** vs. 3× Phase Tactician | **41.2%** | **−11.3** | −14.7 | **3.8%** |
| **RL-MCTS (96 sims)** vs. 3× RL-MLP | **40.6%** | **−10.1** | −13.6 | **3.8%** |

### 2. Pure 1-Ply `RL-MLP` (0 search sims) — 1-vs-3 Invasions (200 balanced-seat games each)

| Matchup | RL-MLP Win % | RL-MLP Score | 3× Opponents Score | Full Clear % |
|---|---:|---:|---:|---:|
| **RL-MLP** vs. 3× Big-First | **92.0%** | **+3.5** | −22.4 | **38.5%** |
| **RL-MLP** vs. 3× Aggressive Blocker | **74.5%** | **−4.7** | −21.9 | **22.5%** |
| **RL-MLP** vs. 3× Center Rush | **72.5%** | **−2.3** | −17.3 | **21.0%** |
| **RL-MLP** vs. 3× Corner Builder | **58.9%** | **−3.8** | −13.7 | **17.5%** |
| **RL-MLP** vs. 3× Phase Tactician | **29.4%** | **−13.2** | −15.4 | 2.0% |

### 3. Balanced 4-Player Tournament (720 games, 480 per strategy)

| Strategy | Win % | Avg Score | Avg Rem. Squares | Full Clear % | +20 (1×1 Last) % |
|---|---:|---:|---:|---:|---:|
| **RL-MLP (Self-Play v2, 0 search)** | **57.8%** | **−5.1** | **8.4** | **17.9%** | **12.5%** |
| **Phase Tactician** | 44.3% | −9.2 | 10.7 | 7.9% | 5.8% |
| **Corner Builder** | 20.1% | −14.2 | 14.6 | 2.1% | 1.2% |
| **Center Rush** | 14.0% | −17.5 | 17.7 | 1.0% | 0.8% |
| **Aggressive Blocker** | 10.2% | −20.6 | 20.6 | 0.2% | 0.2% |
| **Big-First** | 3.6% | −25.1 | 25.1 | 0.2% | 0.2% |

## License & Attribution

- **License:** This project is licensed under the [Apache License 2.0](LICENSE). See [NOTICE](NOTICE) for attribution details.
- **Game Attribution:** **Blokus®** was originally invented by **Bernard Tavitian** and first published in 2000 by **Sekkoïa**, and is a registered trademark of **Mattel, Inc.** (which acquired the game in 2009). This repository is an independent, unofficial open-source project and is not affiliated with, endorsed by, or sponsored by Mattel, Inc., Sekkoïa, or Bernard Tavitian.

