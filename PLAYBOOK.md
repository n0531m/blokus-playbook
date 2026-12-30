# The Blokus Strategy Playbook

🌐 **Language:** **English** | [日本語](PLAYBOOK.ja.md)

*A practical, evidence-backed guide to winning 4-player and 2-player Blokus—distilled from 12,500+ simulated games across 7 playing strategies and piece-by-piece telemetry.*

> [!IMPORTANT]
> **The One-Sentence Winning Philosophy:**
> Sprint diagonally into the center during Turns 1–4, maximize **spacious open corners** through the mid-game, offload bulky low-flexibility shapes (`O4`, `U5`, `V5`, `I5`, `I4`) before corridors shrink, and—in 4-player games—never burn your own expansion just to block a single opponent.

---

## 1. The Five Golden Rules (Backed by Data)

| Priority | Principle | What the Simulations Showed |
|---:|---|---|
| **1** | **Protect & Multiply Spacious Corners** | Removing own-corner mobility caused the largest collapse in win rate (**25% → 12.2%**, 0% full clears). Weighting corners by **open breathing room** beat raw corner-counting by **+4.6% win rate**. |
| **2** | **Sprint Outward Early—Never Hug Walls** | Pure `Edge Hugger` performed **worse than playing big pieces at random** (7.9% vs. 9.1%). Driving toward the center immediately jumped win rate from 9.1% to **29.7%** (`Center Rush`). |
| **3** | **Avoid the 4-Player "Crab-Bucket" Trap** | Over-blocking in 4P Blokus drags down *your* score and your target's while handing the game to the other two players (`Aggressive Blocker` won just **9.4%** vs. 3× `Corner Builder`). |
| **4** | **Respect the Hidden Trap Pieces (`O4`, `I4`, `U5`, `V5`)** | Waiting until Turn 14+ to touch 4-square pieces leaves the **2×2 square (`O4`) stranded in 68–83% of games**. Dump chunky 2-wide blocks before open pockets vanish. |
| **5** | **Hold the `1×1` Monomino—Unless It Breaks a Wall** | Holding `I1` multiplies `+20` full-clear bonus rates **6×**, *except* when spending it mid-game lets you sneak through an enemy blockade into wide-open space. |

---

## 2. Turn-by-Turn Decision Flowchart

Use this quick checklist on every turn before committing a piece:

```mermaid
flowchart TD
    A["Start of Turn"] --> B{"Which Game Phase?"}

    B -->|"Turns 1–4: Opening"| C["Sprint diagonally toward center"]
    C --> C1["Play high-reach pentominoes: W5, F5, N5, Z5, X5"]
    C1 --> C2["Avoid wall cells; open 3+ inward corners"]

    B -->|"Turns 5–12: Mid-Game"| D{"Are you threatened with being walled off?"}
    D -->|"Yes"| D1["Prioritize Escape: pierce into open quadrant even with a smaller piece"]
    D -->|"No"| D2["Score candidate moves by: Size + Spacious Own Corners"]
    D2 --> D3["Look for 2x2 / wide pockets to dump O4, U5, V5, I5, I4"]
    D3 --> D4{"2-Player or 4-Player?"}
    D4 -->|"4-Player"| D5["Block opponent corners ONLY when it also grows your frontier or slows the clear leader"]
    D4 -->|"2-Player"| D6["Actively steal enemy corners while protecting your second color's corners"]

    B -->|"Turns 13+: Endgame"| E["Switch to Hand-Emptying Mode"]
    E --> E1["Play largest remaining piece that fits"]
    E1 --> E2["Preserve remaining open corners until all pieces >1 sq are placed"]
    E2 --> E3["Save 1x1 (I1) for very last move (+5 bonus)"]
```

---

## 3. Phase-by-Phase Game Plan

### Phase 1: The Opening (Turns 1–4) — Claim the Diagonal Highway
Your single goal on Turns 1–4 is **escape velocity**: break out of your corner quadrant and reach the central 8×8 zone before neighboring players can seal you in.

- **Best Turn 1 Move — `W5` (95.2% simulator pick rate):**
  - Covers your corner `(0,0)`, touches only two border squares, reaches depth `(2,2)` immediately, and creates **4 open corners** (3 pointing into the open board).
- **Best Turn 2 Move — `F5` (95.2% simulator pick rate):**
  - Hooks onto `W5`'s tip, jumps straight to `(5,5)`, and spikes your frontier from 4 corners to **9 open corners**.
- **Best Turn 3 Move — `X5` (42.9%), `N5` (41.9%), or `Z5` (15.1%):**
  - Play **`X5`** (the plus sign) if the center approach is open: you get rid of the bulkiest 3×3 pentomino early *and* branch corners in all four directions simultaneously.
  - Play **`N5` or `Z5`** if an opponent is racing straight at you and you need maximum reach to beat them to the center seam.

```text
Standard Opening Diagonal Spearhead (from Top-Left Corner):

  0 1 2 3 4 5 6 7 8
0 W . . . . . . . .    W = Turn 1 (W5): 4 corners opened
1 W W . . . . . . .    F = Turn 2 (F5): 9 corners total
2 . W W . . . . . .    X = Turn 3 (X5): 13 corners total,
3 . . . . F F . . .        already at the edge of center!
4 . . . F F . . . .
5 . . . . F . X . .    * = Key inward frontier corners
6 . . . . . X X X .        branching left, right, and center
7 . . . . . . X . *
```

> [!WARNING]
> **Avoid Playing `I5`, `O4`, or Small Pieces on Turn 1.**
> Opening with a flat bar along the edge or a 2×2 square leaves you with only 1–2 weak corners, making it trivial for Seat 2 or Seat 4 to build a wall across your quadrant by Turn 4.

---

### Phase 2: The Mid-Game (Turns 5–12) — Frontier Quality & Pocket Dumping
Once players collide in the center (around Turn 4–6), the board fractures into territories. This is where `Phase Tactician` builds its massive edge (**71.8% win rate** vs. **35.9%** for `Corner Builder` and **29.7%** for `Center Rush`).

1. **Judge Corner *Quality*, Not Just Corner Count**
   - A corner surrounded by enemy tiles or edges (0–1 free orthogonal neighbors) can only fit a `1×1` or `2×1`.
   - A **spacious corner** (2–3 free orthogonal neighbors) can fit any pentomino. Always prefer moves that create 2 wide-open corners over 4 cramped dead-end corners.
2. **Fork Around Blockades (Never Have Just One Escape Route)**
   - Keep active corners on **at least two opposite sides** of your territory (e.g., expanding both clockwise and counter-clockwise around the center).
   - If you ever drop to ≤ 1 live corner while holding > 4 pieces, your game is in critical danger—immediately prioritize branching out over maximizing piece size.
3. **Shed Bulky Shapes While 2-Wide Pockets Exist**
   - Mid-game is your last window to cleanly place wide/rigid shapes (`O4`, `U5`, `V5`, `T5`, `P5`, `I5`, `I4`).
   - Don't save `O4` (2×2) for the endgame just because it only has 4 squares! Look for a clean 2×2 pocket around **Turns 8–12**.
4. **Use the "Shadow Wall" Tactic Against Neighbors**
   - You don't have to sit directly *on* an opponent's open corner to neutralize it. Placing a piece **orthogonally adjacent** to their corner ("choking" it) often makes it impossible for them to fit a 4- or 5-square piece through that gap while costing you zero tempo.

```text
Spacious Corner vs. Dead Corner:

  . . . . .         # # . # .    (# = enemy/edge, B = your piece)
  . B . . .         . B . # .    Left:  corner (*) has 4 empty neighbors -> fits ANY piece
  . . * . .         . . * # .    Right: corner (*) has 1 empty neighbor  -> fits only I1/I2
  . . . . .         . . # # .
```

---

### Phase 3: The Endgame (Turns 13+) — Clean-Up & Bonus Maximization
By Turn 13, the main territories are locked and the game turns into a spatial packing puzzle:

1. **Map Your Remaining Pockets First:** Before placing a piece, check if a remaining 4- or 5-square piece has **only one legal home left** on the board. Play forced pieces *first* before another player (or your own move) accidentally steals a square from that pocket.
2. **Don't Self-Block Your Own Pockets:** A classic endgame blunder is dropping a 3-square piece in a way that orthogonally touches and kills the only corner leading into an empty 4-square recess.
3. **Protect the `+20` Monomino Finish:** If you are on track to clear all 21 pieces, keep `I1` in hand until your very last turn to turn `+15` into **`+20`** (a 5-point swing—often the entire margin of victory).

> [!TIP]
> **The One Exception to Saving `I1`:**
> In high-level games where opponents wall off the center tightly, **never let `I1` sit in your hand while 15+ squares die behind a blockade**. Spending `I1` on Turn 9 to slip through a 1-square diagonal gap into an empty quadrant easily nets +10 to +15 squares—far outweighing the +5 endgame bonus.

---

## 4. Piece Priority & "Danger Piece" Guide

From 1,600 tracked player-games of `Phase Tactician` vs. `Corner Builder`, here is **how often each piece gets stranded unplaced** and when strong players typically play it:

| Risk Tier | Piece | Size | Ideal Window | Stranded Rate (Tactician) | Stranded Rate (Corner Builder) | Tactical Role |
|---|---|---:|---:|---:|---:|---|
| **Extreme Trap** | **`O4`** *(2×2 square)* | 4 | Turns 8–12 | **68.0%** | **83.1%** | Hardest piece to fit late! Requires an intact 2×2 void. Dump mid-game the moment a clean pocket appears. |
| **High Trap** | **`I4`** *(1×4 bar)* | 4 | Turns 9–13 | **37.6%** | **62.9%** | Needs a straight 4-cell runway. Slide it along board edges or enemy straight walls before corridors break. |
| **High Trap** | **`I3`** *(1×3 bar)* | 3 | Turns 12–16 | **39.7%** | **47.0%** | Straight bars are less flexible than bent `V3`; watch for 3-cell straight slots early in endgame. |
| **Mid-Game Priority** | **`U5`, `V5`, `I5`** | 5 | Turns 6–11 | **5.0%–9.1%** | **16.8%–20.1%** | The 3 most commonly stranded pentominoes. `U5` and `V5` need wide cavities; `I5` needs a 5-cell lane. |
| **Opening Spearheads** | **`W5`, `F5`, `X5`, `N5`, `Z5`** | 5 | Turns 1–5 | **0.0%–0.9%** | **0.0%–2.6%** | Elite early expanders (`W5`→`F5`→`X5/N5`). High reach, maximal outward corners, and early offloading of bulky `X5`/`F5`. |
| **Mid-Game Workhorses** | **`Y5`, `T5`, `L5`, `P5`** | 5 | Turns 5–10 | **0.1%–0.9%** | **0.0%–2.6%** | Reliable bridge and hook pieces for mid-game territory grabs and corner-choking. |
| **Late-Game Fitters** | **`L4`, `Z4`, `T4`, `V3`** | 3–4 | Turns 12–17 | **22.4%–27.8%** | **33.9%–39.0%** | Bent shapes wrap neatly around jagged enemy borders where straight bars and `O4` fail. |
| **Emergency / Bonus** | **`I2`, `I1`** | 1–2 | Turns 17–21 | **0.1%–4.8%** | **0.0%–4.5%** | Save `I2` for late gaps and `I1` for the very last move (+5 bonus) or a critical mid-game wall-break. |

---

## 5. Adapting by Format: 4-Player vs. 2-Player Blokus

The optimal balance between **building your own corners** and **blocking opponents** shifts dramatically depending on player count:

### 4-Player Classic Blokus (Free-for-All)
- **Rule of Thumb:** **~80% Self-Expansion / ~20% Opportunistic Blocking.**
- **Why:** Blocking is a public good in a 4-player game. Every move you spend solely to kill Blue's corner costs *you* mobility and gives Yellow and Green a free turn to expand.
- **When to block anyway:**
  1. **Dual-purpose moves:** Your piece both steals an enemy corner *and* creates 2+ spacious corners for you.
  2. **Stopping a runaway leader:** If one player has wide-open space and 15+ corners, team up implicitly with the table to seal their main corridor.
  3. **Self-defense:** Sealing a neighbor's spearhead that is actively aimed into your home quadrant.

### 2-Player Classic Blokus (2 Colors Each: Blue+Red vs. Yellow+Green)
- **Rule of Thumb:** **~55% Self-Expansion / ~45% Aggressive Blocking & Team Synergy.**
- **Why:** The game is strictly zero-sum—every corner you deny an opponent directly increases your net margin. In our simulations, `Aggressive Blocker` jumped from a weak 27.1% in 4P to beating `Center Rush` **65.8%** of the time in 2P.
- **Two Crucial 2-Player Tactics:**
  1. **Never kill your teammate color's corners:** Treat your second color's open corners as sacred—leave space for your two colors to interweave cleanly.
  2. **Pincer the Center:** Because your two colors start in *opposite* corners (top-left + bottom-right), drive both diagonally toward the center to cut the board in half, isolating the opponent's two colors from each other.

---

## 6. Turn-Order Strategy (Seat 1 vs. Seat 4)

Our mirror-match simulations (600 games per strategy) proved that Blokus has a substantial **first-mover advantage**—and it grows *larger* as players get stronger:

| Seat | Phase Tactician Win % | Avg Score | Strategic Adjustment |
|---|---:|---:|---|
| **Seat 1 (Blue)** | **35.4%** | −12.0 | **Dictate the Center:** Sprint straight to `(9,9)` with `W5 → F5 → X5/N5`. Force everyone else to react to your central anchor. |
| **Seat 2 (Yellow)** | **26.0%** | −13.8 | **Contest & Flank Blue:** Meet Blue at the top-center seam; take the upper-middle high ground while branching down toward Seat 3's side. |
| **Seat 3 (Red)** | **24.7%** | −14.2 | **Claim the Opposite Diagonal:** You start farthest from Seat 1; claim the lower-center before Yellow pivots down, and avoid getting pinched between Yellow and Green. |
| **Seat 4 (Green)** | **13.9%** | −15.9 | **Slip Around, Don't Collide:** Arriving last to the exact center gets you boxed in. Aim slightly **off-center** toward the open flanks between Seat 1 and Seat 3, prioritize wide escape routes, and let Seats 1–3 burn tempo fighting each other in the middle. |

---

## 7. Quick Pre-Game Cheat Sheet (Memorize These 6 Bullets)

1. **Open `W5` → `F5` → `X5`/`N5`** diagonally out of your corner; stay off the walls.
2. **Always count *spacious* own corners** (2+ open neighbors), not just total corners.
3. **Never drop below 2 active frontiers** while holding big pieces—keep an escape route on both sides.
4. **Hunt for an early home for `O4` (2×2)** around Turns 8–12, followed by `U5`, `V5`, `I5`, and `I4`.
5. **In 4P, expand first and block opportunistically**; **in 2P, block aggressively and protect your partner color's corners**.
6. **Keep `I1` for last (+5 bonus)**—unless spending it mid-game pierces a blockade into open territory.

---

## 8. What Self-Play Reinforcement Learning Independently Discovered

To verify whether these human principles emerge without hand-coding, we trained a 4-player neural agent ([src/rl_agent.hpp](src/rl_agent.hpp), [src/train_rl.cpp](src/train_rl.cpp), `BLOKUS_RL_V2`) **from random weights via pure self-play + historical-league PPO**—never showing it `Phase Tactician` during training.

### Independent Strategic Discoveries (Top Learned Policy Sensitivities)
Starting from 0.0% win rate (−35.2 avg score), the v2 self-play MLP independently converged on the core principles of this playbook—and elevated **bitboard Voronoi territory control** into its top 3 priorities:
- **Dump large pieces & pentominoes early:** `piece_size` (`+9.65`) and `rem_pentominoes` (`−7.82`) are the #1 and #2 strongest signals.
- **Voronoi territory margin dominates mid-game control:** `voronoi_margin` (`+7.80`, #3 overall) and `voronoi_own_ratio` (`+6.20`, #8 overall) — claiming empty board pockets that *you* can reach in 1–3 steps faster than opponents beats raw corner counting.
- **Prune dead corners, build spacious volume:** `dead_corners_eq0` (`−7.72`), `expand_volume_2step` (`+5.90`), `delta_own_corners` (`+5.11`), and `spacious_corners_ge2` (`+4.41`).
- **Scoreboard pressure & opportunistic kills:** `lead_vs_best_opp` (`+7.69`), `lead_vs_table_avg` (`+7.51`), `opp_direct_kills` (`+6.41`), and `opp_avg_corners` (`−3.98`).

### Dethroning the Hand-Crafted Baseline & Scaling with PUCT MCTS
With Voronoi territory and 2×2/1×4 pocket reachability added (`BLOKUS_RL_V2`), **even the 0-simulation 1-ply `RL-MLP`** jumped from 16.2% → **29.4%** against 3× `Phase Tactician` (and **57.8%** vs. `Phase Tactician`'s 44.3% in the 720-game balanced 6-way tournament, clearing all 21 pieces **17.9%** of the time). Pairing it with 4-player Max$^n$ PUCT MCTS pushes performance even further:

| Agent | vs. 3× Phase Tactician Win % | Agent Avg Score | 3× Opponents Avg Score | Full Clear % |
|---|---:|---:|---:|---:|
| **RL-MLP v2 (0 sims, 1-ply)** | **29.4%** | −13.2 | −15.4 | 2.0% |
| **RL-MCTS v2 (64 sims)** | **41.2%** | **−11.3** | −14.7 | **3.8%** |
| **RL-MCTS v2 (128 sims)** | **46.9%** | −11.9 | −15.8 | 1.2% |

> [!TIP]
> **Human Lesson from RL + MCTS:** Adding **Voronoi territory awareness** ("which empty quadrants can *I* reach in 1–3 turns before my neighbors?") accounts for a massive leap even without deep lookahead—and reading 2–3 turns ahead around contested center seams adds another **+12 to +17 percentage points** in win rate against expert opponents.

---

### Simulation Reference
All numbers in this playbook come from [src/blokus_sim.cpp](src/blokus_sim.cpp), [src/piece_telemetry.cpp](src/piece_telemetry.cpp), and [src/train_rl.cpp](src/train_rl.cpp):
- **Experiment 1 (4P Balanced Tournament):** 1,680 games (all 35 pods × 24 seat permutations × 2 reps)
- **Experiment 2 (1-vs-3 Invasions):** 2,640 games (11 matchups × 240 balanced-seat games)
- **Experiment 3 (2P Classic Blokus):** 2,400 games (8 pairs × 300 swapped-seat games)
- **Experiment 4 (Ablation Study):** 2,800 games (7 variants × 400 games vs. 3× Phase Tactician)
- **Experiment 5 (Seat-Order Mirrors):** 3,000 games (5 strategies × 600 mirror games)
- **Piece Telemetry Pass:** 800 mixed high-level games (1,600 Phase Tactician + 800 Corner Builder player-games)
- **Self-Play RL + MCTS Suite (`BLOKUS_RL_V2`):** 5,120+ self-play PPO training games + MCTS Expert Iteration + 1,960 held-out evaluation games ([models/rl_4p_weights.txt](models/rl_4p_weights.txt))
