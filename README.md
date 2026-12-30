# Blokus Playbook & Strategy Simulator

A simulation-backed **Blokus Strategy Playbook** paired with a fast C++20 bitboard engine that benchmarks 7 playing strategies across 12,500+ complete 4-player and 2-player games.

## Contents

- **[PLAYBOOK.md](PLAYBOOK.md)** — Complete human-readable Blokus strategy guide:
  - Five Golden Rules backed by simulation data
  - Turn-by-turn decision flowchart
  - Opening blueprints (`W5 → F5 → X5/N5`), mid-game frontier tactics, and endgame packing rules
  - Piece-by-piece danger rankings (including why the 2×2 `O4` square is stranded in 68–83% of games)
  - 4-player vs. 2-player strategic shifts & seat-order adjustments
- **[src/blokus_sim.cpp](src/blokus_sim.cpp)** — 400-cell bitboard Blokus engine (exact 21 polyominoes, 91 unique orientations, 30,433 static placements) running 5 experiments:
  1. Balanced 4-player tournament (1,680 games across all 35 pods × 24 seat permutations)
  2. 1-vs-3 invasion matchups (2,640 games)
  3. 2-player classic Blokus matchups (2,400 games, 2 colors per player)
  4. Strategy ablation study (2,800 games)
  5. Mirror-match turn-order advantage test (3,000 games)
- **[src/piece_telemetry.cpp](src/piece_telemetry.cpp)** — Piece-level opening pick and leftover-rate telemetry across 800 high-level games.

## Quick Start

Requires `g++` (C++20) and `make`.

```bash
# Compile both binaries
make build

# Run the full 5-experiment benchmark suite (~1.5 minutes)
make sim

# Run the 800-game piece telemetry pass (~10 seconds)
make telemetry

# Remove build artifacts
make clean
```

## Headline Simulation Results (4-Player Balanced Tournament)

| Strategy | Win % | Avg Score | Avg Rem. Squares | Full Clear % | +20 (1×1 Last) % |
|---|---:|---:|---:|---:|---:|
| **Phase Tactician** | **71.8%** | **−2.3** | **6.7** | **23.1%** | **19.3%** |
| **Corner Builder** | 35.9% | −11.3 | 12.1 | 4.4% | 2.6% |
| **Center Rush** | 29.7% | −13.1 | 14.0 | 4.9% | 3.8% |
| **Aggressive Blocker** | 20.5% | −16.9 | 17.3 | 2.1% | 1.8% |
| **Big-First** | 9.1% | −20.9 | 21.1 | 0.9% | 0.6% |
| **Edge Hugger** | 7.9% | −22.2 | 22.3 | 0.5% | 0.5% |
| **Random** | 0.1% | −35.7 | 35.7 | 0.0% | 0.0% |
