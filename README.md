# Blokus Playbook, Simulator & Self-Play RL + MCTS Agent

A simulation-backed **Blokus Strategy Playbook**, a fast C++20 bitboard engine, and a **4-player Self-Play Reinforcement Learning (PPO + 4-Player State-Value Critic) + PUCT MCTS** agent trained from scratch on CPU.

## Contents

- **[docs/](docs/)** — **Mobile Browser AR Blokus Coach** (published via GitHub Pages):
  - Rear-camera live viewfinder (`getUserMedia`) + Photo Upload + Demo Board fallback.
  - 4-corner draggable projective homography quad (`3×3` DLT) with adaptive white-balanced HSV 20×20 color scanning, temporal stabilization, and tap-to-edit cell correction.
  - Color selector (**Blue / Yellow / Red / Green**) and automatic connected-component piece tracking.
  - **Compiled WebAssembly (`docs/wasm/blokus_coach.wasm`, 230 KB):** All Blokus rules, shape recognition, embedded RL `PolicyNet`/`ValueNet` weights, and 4-player Max$^n$ PUCT MCTS run inside binary WASM — zero model weights or AI logic exposed in HTML/JS.
- **[PLAYBOOK.md](PLAYBOOK.md)** — Complete human-readable Blokus strategy guide backed by 12,500+ heuristic simulations and self-play RL feature discovery:
  - Five Golden Rules & turn-by-turn decision flowchart
  - Opening blueprints (`W5 → F5 → X5/N5`), mid-game frontier tactics, and endgame packing rules
  - Piece-by-piece danger rankings (why `O4` is stranded in 68–83% of games)
  - 4-player vs. 2-player strategic shifts, turn-order adjustments, and RL-discovered insights
- **[src/wasm_coach.cpp](src/wasm_coach.cpp)** & **[scripts/embed_weights.py](scripts/embed_weights.py)** — Emscripten C++20 → WebAssembly build pipeline (`make wasm`).
- **[src/blokus_engine.hpp](src/blokus_engine.hpp)** — Shared 400-cell bitboard Blokus engine (exact 21 polyominoes, 91 unique orientations, 30,433 static placements) and heuristic bots.
- **[src/rl_agent.hpp](src/rl_agent.hpp)** — Self-play RL + search architecture:
  - **PolicyNet (`38 → 48 tanh + residual linear skip → 1`, 1,958 params):** Evaluates legal afterstates across phase, piece-specific hand indicators, spacious corner quality, 2-step expansion volume, frontier spread, and opponent corner pressure.
  - **ValueNet (`24 → 48 tanh → 1`, 1,249 params):** 4-player state-value critic trained on all 4 seats at every turn.
  - **4-Player Max$^n$ PUCT MCTS (`MCTSAgent`):** Progressive widening (`top_k = 14`) guided by `PolicyNet` priors and instant 4-player `ValueNet` leaf evaluation.
- **[src/train_rl.cpp](src/train_rl.cpp)** — 4-thread parallel pure self-play + historical-league PPO-clip (`GAE-λ`) trainer and held-out benchmark suite (never trains against `Phase Tactician`).
- **[models/rl_4p_weights.txt](models/rl_4p_weights.txt)** — Pretrained 4-player RL checkpoint (`45 KB`).
- **[src/blokus_sim.cpp](src/blokus_sim.cpp)** & **[src/piece_telemetry.cpp](src/piece_telemetry.cpp)** — Heuristic tournament suite (5 experiments) and piece-level telemetry runner.

## Quick Start

Requires `g++` (C++20, pthreads) and `make`.

```bash
# Compile all binaries (blokus_sim, piece_telemetry, train_rl)
make build

# Evaluate the pretrained RL-MLP and RL-MCTS agents (~45 seconds)
make eval-rl

# Train a new RL agent from random weights via 4-thread self-play (~7 minutes)
make train-rl

# Run the heuristic 5-experiment benchmark suite (~1.5 minutes)
make sim

# Run the 800-game piece telemetry pass (~10 seconds)
make telemetry
```

## Headline Results

### 1. PUCT MCTS Hybrid vs. 3× Held-Out `Phase Tactician` (80 balanced-seat games each)
*(Equal-strength 4-player baseline = **25.0%**; `Phase Tactician` was never seen during RL training.)*

| Matchup | RL Win % | RL Avg Score | 3× Opponents Avg Score | RL Full Clear % |
|---|---:|---:|---:|---:|
| **RL-MCTS (128 sims)** vs. 3× Phase Tactician | **44.4%** | **−9.0** | −15.1 | **7.5%** |
| **RL-MCTS (64 sims)** vs. 3× Phase Tactician | **31.9%** | **−13.6** | −13.8 | 1.2% |
| **RL-MCTS (96 sims)** vs. 3× RL-MLP | **36.9%** | **−10.0** | −13.7 | **8.8%** |

### 2. Pure 1-Ply `RL-MLP` (0 search sims) — 1-vs-3 Invasions (200 balanced-seat games each)

| Matchup | RL-MLP Win % | RL-MLP Score | 3× Opponents Score | Full Clear % |
|---|---:|---:|---:|---:|
| **RL-MLP** vs. 3× Big-First | **82.2%** | −3.4 | −22.2 | 19.0% |
| **RL-MLP** vs. 3× Center Rush | **50.2%** | −8.8 | −16.1 | 4.5% |
| **RL-MLP** vs. 3× Aggressive Blocker | **49.5%** | −11.9 | −20.7 | 5.5% |
| **RL-MLP** vs. 3× Corner Builder | **39.0%** | −9.0 | −13.4 | 5.0% |

### 3. Balanced 4-Player Tournament (720 games, 480 per strategy)

| Strategy | Win % | Avg Score | Avg Rem. Squares | Full Clear % | +20 (1×1 Last) % |
|---|---:|---:|---:|---:|---:|
| **Phase Tactician** | 57.7% | −6.5 | 9.0 | 13.8% | 9.2% |
| **RL-MLP (Self-Play, 0 search)** | **36.1%** | **−10.7** | **11.8** | **5.6%** | **4.4%** |
| **Corner Builder** | 23.0% | −14.2 | 14.6 | 2.3% | 1.0% |
| **Center Rush** | 19.8% | −16.2 | 16.6 | 2.7% | 1.5% |
| **Aggressive Blocker** | 8.7% | −20.4 | 20.4 | 0.0% | 0.0% |
| **Big-First** | 4.7% | −24.3 | 24.3 | 0.0% | 0.0% |
