# Blokus Playbook, Simulator & Self-Play RL + MCTS Agent

[![Live AR Coach PWA](https://img.shields.io/badge/Live%20AR%20Coach-GitHub%20Pages-2563eb?logo=githubpages&logoColor=white)](https://n0531m.github.io/blokus-playbook/)
[![CI](https://github.com/n0531m/blokus-playbook/actions/workflows/ci.yml/badge.svg)](https://github.com/n0531m/blokus-playbook/actions/workflows/ci.yml)
[![License: Apache 2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)

A simulation-backed **Blokus Strategy Playbook**, a fast C++20 bitboard engine, and a **4-player Self-Play Reinforcement Learning (PPO + 4-Player State-Value Critic) + PUCT MCTS** agent trained from scratch on CPU.

## Contents

- **[docs/](docs/)** — **[Live AR Coach PWA](https://n0531m.github.io/blokus-playbook/)** (installable offline Mobile Browser AR Blokus Coach published via GitHub Pages, bilingual **English / Japanese**):
  - Rear-camera live viewfinder (`getUserMedia`) with **continuous ~9 Hz perspective- & rotation-invariant 4-corner Auto-Tracking** (`QuadTracker` + Otsu/convex-hull corner detection with glare/paper distractor suppression + one-tap Manual/Auto toggle), plus Photo Upload (with Auto-Snap) and Demo Board fallback.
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
  - **Anytime, cancellable search (`search_start` / `search_step` / `search_stop`):** the coach returns the instant `PolicyNet` ranking first, then refines it in ~40 ms MCTS slices (`RL-MCTS n/96…`) that a newer camera frame or Edit mode pre-empts. Sliced search is deterministic and bit-identical to a one-shot 96-sim search.
  - **Precision:** weights stay `double`. Rounding them to `float32` (measured over 5,517 self-play positions) changes logits by ≤ 8.5e-8 and agrees on 99.5% of 1-ply / 99.9% of MCTS(96) top moves (the misses are exact near-ties), but it saves only 14 KB and gives no scalar WASM speedup. Revisit together with SIMD and a larger network (#28).
- **[src/train_rl.cpp](src/train_rl.cpp)** — 4-thread parallel pure self-play + historical-league PPO-clip (`GAE-λ`) + Stage-2 MCTS Expert Iteration trainer and benchmark suite with 95% CIs; checkpoints are selected only against `Corner Builder` + `Center Rush`, while `Phase Tactician`, `Aggressive Blocker` and `Big-First` are held out.
- **[models/rl_4p_weights.txt](models/rl_4p_weights.txt)** — Pretrained `BLOKUS_RL_V2` checkpoint (`50 KB`).
- **[src/blokus_sim.cpp](src/blokus_sim.cpp)** & **[src/piece_telemetry.cpp](src/piece_telemetry.cpp)** — Heuristic tournament suite (5 experiments + `--verify-only` engine unit assertions) and piece-level telemetry runner.
- **[server/](server/)** & **[src/coach_server_worker.cpp](src/coach_server_worker.cpp)** — Hybrid **Cloud Run** backend (`asia-northeast1`, [`https://blokus-playbook-es645ldyvq-an.a.run.app`](https://blokus-playbook-es645ldyvq-an.a.run.app)):
  - Serves `docs/` and native C++20 deep search via `POST /api/analyze` (JSON & SSE streaming up to 1,024 MCTS sims, instant local WASM first with offline fallback).
  - Optional Google Sign-In (`GET /api/config`), Firestore Enterprise saved games (`/api/games`), shareable boards (`POST /api/shares`, `GET /api/shares/:shareId` stripping `ownerId`), and private GCS benchmark fixture uploads (`POST /api/fixtures`, pulled via [scripts/pull_fixtures.py](scripts/pull_fixtures.py)).
  - Server-side **Deep Photo Scan** (`POST /api/vision/scan`): Vertex AI Gemini multimodal transcription fused with native C++ rule-constrained beam-search legality repair.

## Quick Start

Requires `g++` (C++20, pthreads) and `make` (plus `em++` / Emscripten for `make wasm`).

```bash
# Compile all native binaries (blokus_sim, piece_telemetry, train_rl)
make build

# Run full automated regression suite (bitboard engine, WASM coach repair/MCTS, vision CV, i18n, PWA)
make test

# Evaluate the pretrained v2 RL-MLP and RL-MCTS agents (~2 minutes)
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

All win rates are shown with a **95% Wilson confidence interval**. The equal-strength baseline for a 4-player game is **25.0%**.

> **Evaluation methodology.** RL training never plays *against* any heuristic bot: it uses pure self-play plus a league of its own past snapshots. Checkpoint **selection** (which snapshot gets saved) is scored only against the **selection pool**: `Corner Builder` + `Center Rush`, marked `[sel]` below. `Phase Tactician`, `Aggressive Blocker` and `Big-First` are **held out** and never influence which weights ship.
>
> *Caveat:* the shipped `models/rl_4p_weights.txt` was selected under an older protocol that scored checkpoints against `Phase Tactician`. Its `Phase Tactician` numbers are therefore slightly optimistic. A clean retrain under the current protocol (`make train-rl`) scored **27.1% [21.4, 33.6]** vs. 3× Phase Tactician (MLP) and **40.7–41.9%** with MCTS. That is statistically indistinguishable from the shipped checkpoint, so the checkpoint was kept.
>
> The evaluator schedules seeded games dynamically across 4 threads, so repeated runs vary by about ±2 pp. That is well inside the CIs. Numbers below are from `make eval-rl` (~2 minutes on 4 cores).

### 1. PUCT MCTS Hybrid vs. Held-Out Opponents (160 balanced-seat games each)

| Matchup | RL Win % [95% CI] | RL Avg Score | 3× Opponents Avg Score | RL Full Clear % |
|---|---:|---:|---:|---:|
| **RL-MCTS (128 sims)** vs. 3× Phase Tactician | **46.5%** [38.9, 54.2] | **−10.4** | −15.3 | 4.4% |
| **RL-MCTS (64 sims)** vs. 3× Phase Tactician | **40.7%** [33.4, 48.5] | **−10.9** | −15.0 | 5.0% |
| **RL-MCTS (96 sims)** vs. 3× RL-MLP | **45.9%** [38.4, 53.7] | **−8.2** | −14.1 | **8.1%** |

### 2. Pure 1-Ply `RL-MLP` (0 search sims) — 1-vs-3 Invasions (200 balanced-seat games each)

| Matchup | RL-MLP Win % [95% CI] | RL-MLP Score | 3× Opponents Score | Full Clear % |
|---|---:|---:|---:|---:|
| **RL-MLP** vs. 3× Big-First | **93.8%** [89.5, 96.3] | **+3.9** | −22.4 | **40.5%** |
| **RL-MLP** vs. 3× Aggressive Blocker | **72.2%** [65.7, 78.0] | **−5.7** | −22.0 | **18.5%** |
| **RL-MLP** vs. 3× Center Rush `[sel]` | **73.2%** [66.6, 78.8] | **−2.5** | −17.3 | **21.0%** |
| **RL-MLP** vs. 3× Corner Builder `[sel]` | **55.8%** [48.9, 62.5] | **−3.7** | −13.6 | **19.5%** |
| **RL-MLP** vs. 3× Phase Tactician | **32.8%** [26.7, 39.6] | **−13.5** | −15.1 | 1.5% |

### 3. Balanced 4-Player Tournament (720 games, 480 per strategy)

| Strategy | Win % [95% CI] | Avg Score | Avg Rem. Squares | Full Clear % | +20 (1×1 Last) % |
|---|---:|---:|---:|---:|---:|
| **RL-MLP (Self-Play v2, 0 search)** | **60.1%** [55.7, 64.4] | **−5.4** | **8.5** | **16.9%** | **12.5%** |
| **Phase Tactician** | 48.9% [44.4, 53.3] | −8.6 | 10.1 | 8.1% | 5.4% |
| **Corner Builder** | 14.8% [11.9, 18.2] | −15.5 | 15.5 | 0.2% | 0.2% |
| **Center Rush** | 11.7% [9.1, 14.8] | −17.7 | 18.0 | 1.5% | 0.8% |
| **Aggressive Blocker** | 10.8% [8.4, 13.9] | −20.1 | 20.2 | 0.8% | 0.8% |
| **Big-First** | 3.8% [2.4, 5.8] | −24.5 | 24.5 | 0.0% | 0.0% |

## License & Attribution

- **License:** This project is licensed under the [Apache License 2.0](LICENSE). See [NOTICE](NOTICE) for attribution details.
- **Game Attribution:** **Blokus®** was originally invented by **Bernard Tavitian** and first published in 2000 by **Sekkoïa**, and is a registered trademark of **Mattel, Inc.** (which acquired the game in 2009). This repository is an independent, unofficial open-source project and is not affiliated with, endorsed by, or sponsored by Mattel, Inc., Sekkoïa, or Bernard Tavitian.

