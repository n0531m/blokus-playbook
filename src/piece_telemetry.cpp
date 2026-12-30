#include <iostream>
#include <array>
#include <vector>
#include <iomanip>
#include <algorithm>
#define main original_main
#include "blokus_sim.cpp"
#undef main

int main() {
    ENGINE.init();
    Simulator sim(777777ULL);

    // 1. Track leftover piece frequencies & turn-1/2/3 opening picks across 1,000 4-player Phase Tactician games
    // and 1,000 mixed-pod games
    int leftover_tac[NUM_PIECES] = {};
    int leftover_cb[NUM_PIECES] = {};
    int turn_picks[3][NUM_PIECES] = {};
    double turn1_wins[NUM_PIECES] = {};
    int turn1_games[NUM_PIECES] = {};
    double avg_turn_played[NUM_PIECES] = {};
    int played_cnt[NUM_PIECES] = {};

    const int GAMES = 800;
    for (int g = 0; g < GAMES; ++g) {
        GameState st;
        st.reset(false);
        array<Strategy, 4> pod = {
            Strategy::PHASE_TACTICIAN, Strategy::PHASE_TACTICIAN,
            Strategy::CORNER_BUILDER, Strategy::CENTER_RUSH
        };
        // Rotate seats fairly
        rotate(pod.begin(), pod.begin() + (g % 4), pod.end());

        int first_piece[4] = {-1, -1, -1, -1};
        int active = 4, cur = 0;
        while (active > 0) {
            if (!st.passed[cur]) {
                // Use slight opening diversity (0.65) so we see natural piece variation on turns 0..3
                int mv = sim.choose_move(st, cur, pod[cur], 0.65);
                if (mv == -1) { st.passed[cur] = true; active--; }
                else {
                    int pc = ENGINE.placements[mv].piece_id;
                    int t = st.turns_played[cur];
                    if (pod[cur] == Strategy::PHASE_TACTICIAN) {
                        if (t < 3) turn_picks[t][pc]++;
                        if (t == 0) first_piece[cur] = pc;
                        avg_turn_played[pc] += (t + 1);
                        played_cnt[pc]++;
                    }
                    st.apply_move(cur, mv);
                    if (st.remaining_mask[cur] == 0) { st.passed[cur] = true; active--; }
                }
            }
            cur = (cur + 1) & 3;
        }

        int best_sc = -1000;
        for (int p = 0; p < 4; ++p) best_sc = max(best_sc, st.score(p));
        int winners = 0;
        for (int p = 0; p < 4; ++p) if (st.score(p) == best_sc) winners++;

        for (int p = 0; p < 4; ++p) {
            double ws = (st.score(p) == best_sc) ? (1.0 / winners) : 0.0;
            if (pod[p] == Strategy::PHASE_TACTICIAN) {
                if (first_piece[p] >= 0) {
                    turn1_games[first_piece[p]]++;
                    turn1_wins[first_piece[p]] += ws;
                }
                for (int pc = 0; pc < NUM_PIECES; ++pc) {
                    if (st.remaining_mask[p] & (1U << pc)) leftover_tac[pc]++;
                }
            } else if (pod[p] == Strategy::CORNER_BUILDER) {
                for (int pc = 0; pc < NUM_PIECES; ++pc) {
                    if (st.remaining_mask[p] & (1U << pc)) leftover_cb[pc]++;
                }
            }
        }
    }

    int tac_instances = GAMES * 2;
    int cb_instances = GAMES;

    cout << "=== PIECE TELEMETRY (Phase Tactician across " << tac_instances << " player-games) ===\n";
    cout << left << setw(6) << "Piece" << right << setw(5) << "Size"
         << setw(10) << "AvgTurn"
         << setw(10) << "LeftTac%"
         << setw(10) << "LeftCB%"
         << setw(9) << "T1Pick%"
         << setw(9) << "T2Pick%"
         << setw(9) << "T3Pick%" << "\n";
    cout << string(68, '-') << "\n";

    vector<int> idx(NUM_PIECES);
    iota(idx.begin(), idx.end(), 0);
    sort(idx.begin(), idx.end(), [&](int a, int b) {
        return leftover_cb[a] > leftover_cb[b];
    });

    for (int pc : idx) {
        double at = played_cnt[pc] ? (avg_turn_played[pc] / played_cnt[pc]) : 0.0;
        cout << left << setw(6) << PIECE_DEFS[pc].name
             << right << setw(5) << PIECE_DEFS[pc].cells.size()
             << fixed << setprecision(1)
             << setw(10) << at
             << setw(9) << (100.0 * leftover_tac[pc] / tac_instances) << "%"
             << setw(9) << (100.0 * leftover_cb[pc] / cb_instances) << "%"
             << setw(8) << (100.0 * turn_picks[0][pc] / tac_instances) << "%"
             << setw(8) << (100.0 * turn_picks[1][pc] / tac_instances) << "%"
             << setw(8) << (100.0 * turn_picks[2][pc] / tac_instances) << "%\n";
    }
    return 0;
}
