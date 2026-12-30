#include "blokus_engine.hpp"
#include "rl_agent.hpp"
#include "embedded_weights.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <map>
#include <sstream>
#include <string>
#include <vector>

#ifdef __EMSCRIPTEN__
#include <emscripten/emscripten.h>
#define WASM_EXPORT extern "C" EMSCRIPTEN_KEEPALIVE
#else
#define WASM_EXPORT extern "C"
#endif

using namespace blokus;

namespace {

bool g_initialized = false;
RLModel g_model;
MoveGen* g_mg = nullptr;

// Shared 20x20 grid buffer (0=empty, 1=Blue, 2=Yellow, 3=Red, 4=Green)
uint8_t g_grid[NUM_CELLS];

// Previous committed grid for temporal move detection (analyze_transition)
uint8_t g_prev[NUM_CELLS];

// Optional per-cell 5-class probabilities (0..255, layout sq*5 + cls); all-zero = hard-locked cells
uint8_t g_probs[NUM_CELLS * 5];

// Shared UTF-8 JSON output buffer
std::string g_result_json;

// Canonical shape string -> piece_id map for connected-component piece detection
std::map<std::string, int> g_shape_to_piece;

std::string canonical_key(std::vector<std::pair<int, int>> cells) {
    int min_r = 1e9, min_c = 1e9;
    for (auto [r, c] : cells) {
        min_r = std::min(min_r, r);
        min_c = std::min(min_c, c);
    }
    for (auto& [r, c] : cells) {
        r -= min_r;
        c -= min_c;
    }
    std::sort(cells.begin(), cells.end());
    std::string s;
    for (size_t i = 0; i < cells.size(); ++i) {
        if (i) s.push_back(';');
        s += std::to_string(cells[i].first) + "," + std::to_string(cells[i].second);
    }
    return s;
}

void build_shape_lookup() {
    g_shape_to_piece.clear();
    for (int p = 0; p < NUM_PIECES; ++p) {
        const auto& base = PIECE_DEFS[p].cells;
        for (int flip = 0; flip < 2; ++flip) {
            for (int rot = 0; rot < 4; ++rot) {
                std::vector<std::pair<int, int>> sh;
                for (auto [r, c] : base) {
                    if (flip) c = -c;
                    for (int k = 0; k < rot; ++k) {
                        int nr = c, nc = -r;
                        r = nr; c = nc;
                    }
                    sh.push_back({r, c});
                }
                g_shape_to_piece[canonical_key(sh)] = p;
            }
        }
    }
}

// Locale-neutral coaching / scan message: a stable code plus JSON-ready params.
// Rendered to EN/JA strings in docs/js/i18n.js (DICT.*.rsn_<code> / anom_<code>).
struct CodedMsg {
    std::string code;
    std::vector<std::pair<std::string, std::string>> params; // key -> raw JSON value
};

CodedMsg reason_code(const char* code) { return {code, {}}; }
CodedMsg anomaly_code(const char* code) { return {code, {}}; }
CodedMsg violation_code(const char* code) { return {code, {}}; }
CodedMsg& with_int(CodedMsg& m, const char* k, int v) { m.params.push_back({k, std::to_string(v)}); return m; }
CodedMsg& with_str(CodedMsg& m, const char* k, const std::string& v) { m.params.push_back({k, "\"" + v + "\""}); return m; }

void write_coded(std::ostringstream& ss, const CodedMsg& m) {
    ss << "{\"code\":\"" << m.code << "\"";
    for (const auto& [k, v] : m.params) ss << ",\"" << k << "\":" << v;
    ss << "}";
}

struct Anomaly {
    int color_id;
    std::vector<std::pair<int, int>> cells;
    CodedMsg reason;
};

struct CellRepair {
    int r;
    int c;
    int from_cls;
    int to_cls;
};

struct InferredBoard {
    GameState state;
    uint32_t used_mask[4] = {0, 0, 0, 0};
    std::vector<Anomaly> anomalies;
    std::vector<CellRepair> repairs;
};

struct BoardComponent {
    int player = 0;   // 0..3
    int piece_id = -1; // -1 if unrecognized shape
    std::vector<std::pair<int, int>> cells;
};

// Shared 4-connected polyomino extractor used by both rule-constrained repair and board state parsing
std::vector<BoardComponent> extract_board_components(const uint8_t grid[NUM_CELLS]) {
    std::vector<BoardComponent> components;
    uint8_t visited[NUM_CELLS] = {};
    const int odr[4] = {-1, 1, 0, 0};
    const int odc[4] = {0, 0, -1, 1};

    for (int sq = 0; sq < NUM_CELLS; ++sq) {
        uint8_t v = grid[sq];
        if (v < 1 || v > 4 || visited[sq]) continue;

        BoardComponent bc;
        bc.player = v - 1;
        std::vector<int> stack = {sq};
        visited[sq] = 1;
        while (!stack.empty()) {
            int cur = stack.back();
            stack.pop_back();
            int r = cur / N, c = cur % N;
            bc.cells.push_back({r, c});
            for (int d = 0; d < 4; ++d) {
                int nr = r + odr[d], nc = c + odc[d];
                if (nr >= 0 && nr < N && nc >= 0 && nc < N) {
                    int nsq = nr * N + nc;
                    if (!visited[nsq] && grid[nsq] == v) {
                        visited[nsq] = 1;
                        stack.push_back(nsq);
                    }
                }
            }
        }
        auto it = g_shape_to_piece.find(canonical_key(bc.cells));
        bc.piece_id = (it != g_shape_to_piece.end()) ? it->second : -1;
        components.push_back(std::move(bc));
    }
    return components;
}

struct GridErrorSummary {
    int num_anomalies = 0;
    int anom_cells = 0;
    int hand_mismatches = 0;
    uint8_t anom_cell_flag[NUM_CELLS] = {};
};

GridErrorSummary evaluate_grid_errors(const uint8_t grid[NUM_CELLS], int active_player, int override_rem_mask) {
    GridErrorSummary res;
    uint32_t used[4] = {0, 0, 0, 0};
    auto components = extract_board_components(grid);

    for (const auto& bc : components) {
        bool is_bad = false;
        if (bc.piece_id < 0) {
            is_bad = true;
        } else if (used[bc.player] & (1U << bc.piece_id)) {
            is_bad = true;
        } else {
            used[bc.player] |= (1U << bc.piece_id);
            // Cross-check against scanned remaining hand if provided for active_player
            if (override_rem_mask >= 0 && bc.player == active_player && ((override_rem_mask & (1 << bc.piece_id)) != 0)) {
                res.hand_mismatches++;
                is_bad = true;
            }
        }
        if (is_bad) {
            res.num_anomalies++;
            res.anom_cells += (int)bc.cells.size();
            for (auto [r, c] : bc.cells) res.anom_cell_flag[r * N + c] = 1;
        }
    }
    return res;
}

// Greedy single-cell probabilistic rule-constrained board repair (up to 4 fixes):
// Fixes glared centers (e.g. X5 split into four I1s), stray bleed pixels, or clipped corners
std::vector<CellRepair> repair_grid_with_rules(uint8_t work_grid[NUM_CELLS],
                                               const uint8_t probs[NUM_CELLS * 5],
                                               int active_player,
                                               int override_rem_mask) {
    std::vector<CellRepair> repairs;
    bool has_probs = false;
    for (int i = 0; i < NUM_CELLS * 5; ++i) {
        if (probs[i] != 0) { has_probs = true; break; }
    }
    if (!has_probs) return repairs;

    const int odr[4] = {-1, 1, 0, 0};
    const int odc[4] = {0, 0, -1, 1};

    for (int step = 0; step < 4; ++step) {
        GridErrorSummary base = evaluate_grid_errors(work_grid, active_player, override_rem_mask);
        if (base.num_anomalies == 0) break;

        uint8_t cand_mask[NUM_CELLS] = {};
        for (int sq = 0; sq < NUM_CELLS; ++sq) {
            if (!base.anom_cell_flag[sq]) continue;
            cand_mask[sq] = 1;
            int r = sq / N, c = sq % N;
            for (int d = 0; d < 4; ++d) {
                int nr = r + odr[d], nc = c + odc[d];
                if (nr >= 0 && nr < N && nc >= 0 && nc < N) {
                    cand_mask[nr * N + nc] = 1;
                }
            }
        }

        int best_sq = -1;
        int best_cls = -1;
        int best_score = -1000000;

        for (int sq = 0; sq < NUM_CELLS; ++sq) {
            if (!cand_mask[sq]) continue;
            const uint8_t* pvec = probs + sq * 5;
            int psum = pvec[0] + pvec[1] + pvec[2] + pvec[3] + pvec[4];
            if (psum == 0) continue;

            uint8_t old_cls = work_grid[sq];
            if (old_cls <= 4 && pvec[old_cls] >= 245) continue;

            for (int c = 0; c < 5; ++c) {
                if (c == (int)old_cls) continue;
                if (pvec[c] < 12) continue;

                work_grid[sq] = (uint8_t)c;
                GridErrorSummary ev = evaluate_grid_errors(work_grid, active_player, override_rem_mask);
                work_grid[sq] = old_cls;

                int d_anom = base.num_anomalies - ev.num_anomalies;
                int d_cells = base.anom_cells - ev.anom_cells;
                if (d_anom < 0) continue;
                if (d_anom == 0 && d_cells <= 0) continue;

                int score = d_anom * 1000 + d_cells * 60 + (int)pvec[c] * 2 - (old_cls <= 4 ? (int)pvec[old_cls] : 0);
                if (score > best_score) {
                    best_score = score;
                    best_sq = sq;
                    best_cls = c;
                }
            }
        }

        if (best_sq < 0) break;
        int old_cls = (int)work_grid[best_sq];
        work_grid[best_sq] = (uint8_t)best_cls;
        repairs.push_back({best_sq / N, best_sq % N, old_cls, best_cls});
    }
    return repairs;
}

InferredBoard parse_grid_to_state(const uint8_t grid[NUM_CELLS], bool two_player_mode = false) {
    InferredBoard out;
    out.state.reset(two_player_mode);

    // Populate occupancy & own bitboards directly from scanned cells
    const int odr[4] = {-1, 1, 0, 0};
    const int odc[4] = {0, 0, -1, 1};
    const int ddr[4] = {-1, -1, 1, 1};
    const int ddc[4] = {-1, 1, -1, 1};

    for (int r = 0; r < N; ++r) {
        for (int c = 0; c < N; ++c) {
            int sq = r * N + c;
            uint8_t v = grid[sq];
            if (v < 1 || v > 4) continue;
            int p = v - 1;
            out.state.occupied.set(sq);
            out.state.occupied_count++;
            out.state.own_cells[p].set(sq);

            for (int d = 0; d < 4; ++d) {
                int nr = r + odr[d], nc = c + odc[d];
                if (nr >= 0 && nr < N && nc >= 0 && nc < N) out.state.own_ortho[p].set(nr * N + nc);
            }
            for (int d = 0; d < 4; ++d) {
                int nr = r + ddr[d], nc = c + ddc[d];
                if (nr >= 0 && nr < N && nc >= 0 && nc < N) out.state.own_diag[p].set(nr * N + nc);
            }
        }
    }
    for (int p = 0; p < 4; ++p) {
        out.state.own_ortho[p] = out.state.own_ortho[p].and_not(out.state.own_cells[p]);
        out.state.own_diag[p] = out.state.own_diag[p].and_not(out.state.own_cells[p]).and_not(out.state.own_ortho[p]);
    }

    // Infer each player's physical starting corner so rotated tabletop boards score reach accurately
    bool corner_claimed[4] = {false, false, false, false};
    bool player_assigned[4] = {false, false, false, false};
    for (int k = 0; k < 4; ++k) {
        uint8_t v = grid[START_CORNER[k]];
        if (v >= 1 && v <= 4 && !player_assigned[v - 1]) {
            out.state.start_corner_idx[v - 1] = k;
            player_assigned[v - 1] = true;
            corner_claimed[k] = true;
        }
    }
    for (int p = 0; p < 4; ++p) {
        if (player_assigned[p]) continue;
        if (out.state.own_cells[p].any()) {
            int best_k = -1, best_d = 1000000;
            for (int k = 0; k < 4; ++k) {
                if (corner_claimed[k]) continue;
                int min_d = 1000000;
                out.state.own_cells[p].for_each_bit([&](int sq) {
                    int d = std::abs(sq / N - START_R[k]) + std::abs(sq % N - START_C[k]);
                    if (d < min_d) min_d = d;
                });
                if (min_d < best_d) { best_d = min_d; best_k = k; }
            }
            if (best_k >= 0) {
                out.state.start_corner_idx[p] = best_k;
                corner_claimed[best_k] = true;
                player_assigned[p] = true;
            }
        }
    }
    for (int p = 0; p < 4; ++p) {
        if (player_assigned[p]) continue;
        if (!corner_claimed[p]) {
            out.state.start_corner_idx[p] = p;
            corner_claimed[p] = true;
        } else {
            for (int k = 0; k < 4; ++k) {
                if (!corner_claimed[k]) {
                    out.state.start_corner_idx[p] = k;
                    corner_claimed[k] = true;
                    break;
                }
            }
        }
    }

    // Derive exact physical clockwise seat turn order from corner assignment (0=TL -> 1=TR -> 2=BR -> 3=BL)
    int corner_owner[4] = {0, 1, 2, 3};
    for (int p = 0; p < 4; ++p) {
        corner_owner[out.state.start_corner_idx[p]] = p;
    }
    for (int k = 0; k < 4; ++k) {
        out.state.next_player[corner_owner[k]] = corner_owner[(k + 1) & 3];
    }

    // Identify placed polyominoes per color using the shared connected-component extractor
    auto components = extract_board_components(grid);
    for (auto& bc : components) {
        if (bc.piece_id >= 0) {
            if (!(out.used_mask[bc.player] & (1U << bc.piece_id))) {
                out.used_mask[bc.player] |= (1U << bc.piece_id);
                out.state.turns_played[bc.player]++;
            } else {
                CodedMsg m = anomaly_code("duplicate_piece");
                with_str(m, "piece", PIECE_DEFS[bc.piece_id].name);
                out.anomalies.push_back({bc.player, std::move(bc.cells), m});
            }
        } else {
            CodedMsg m = anomaly_code("unrecognized_shape");
            with_int(m, "size", (int)bc.cells.size());
            out.anomalies.push_back({bc.player, std::move(bc.cells), m});
        }
    }

    uint32_t full_mask = (1U << NUM_PIECES) - 1U;
    out.state.active_players = 4;
    for (int p = 0; p < 4; ++p) {
        out.state.remaining_mask[p] = full_mask & ~out.used_mask[p];
        int sq_sum = 0;
        for (int pc = 0; pc < NUM_PIECES; ++pc) {
            if (out.state.remaining_mask[p] & (1U << pc)) {
                sq_sum += (int)PIECE_DEFS[pc].cells.size();
            }
        }
        out.state.remaining_squares[p] = sq_sum;
        if (out.state.own_cells[p].any() && out.state.turns_played[p] == 0) {
            out.state.turns_played[p] = 1;
        }
        if (out.state.remaining_mask[p] == 0) {
            out.state.passed[p] = true;
            out.state.active_players--;
        }
    }
    return out;
}

std::vector<CodedMsg> explain_move(const GameState& st, int p, int pl_id, const TurnContext& ctx) {
    const Placement& pl = ENGINE.placements[pl_id];
    uint32_t new_mask = st.remaining_mask[p] & ~(1U << pl.piece_id);
    int pieces_left = __builtin_popcount(new_mask);

    Bitboard new_occ = st.occupied | pl.cells;
    Bitboard new_ortho = st.own_ortho[p] | pl.ortho;
    Bitboard new_diag = st.own_diag[p] | pl.diag;
    Bitboard new_forb = new_occ | new_ortho;
    Bitboard new_corners = new_diag.and_not(new_forb);
    int new_c = new_corners.popcount();
    int delta_c = new_c - ctx.corner_cnt[p];

    int spacious = 0;
    new_corners.for_each_bit([&](int sq) {
        if (ENGINE.ortho_neighbors[sq].and_not(new_forb).popcount() >= 2) spacious++;
    });

    int opp_kills = 0, opp_chokes = 0;
    for (int o = 0; o < 4; ++o) {
        if (o == p || is_teammate(st, p, o) || st.passed[o]) continue;
        opp_kills += pl.cells.intersect_count(ctx.corners[o]);
        opp_chokes += pl.ortho.intersect_count(ctx.corners[o]);
    }

    std::vector<CodedMsg> reasons;
    if (pieces_left == 0) {
        reasons.push_back(pl.piece_id == PC_I1 ? reason_code("full_clear_mono") : reason_code("full_clear"));
    }
    if (st.turns_played[p] < 4 && pl.center_score > 6.5) {
        reasons.push_back(reason_code("center_sprint"));
    }
    if (pl.piece_id == PC_O4) {
        reasons.push_back(reason_code("dump_o4"));
    } else if (pl.piece_id == PC_U5 || pl.piece_id == PC_V5 || pl.piece_id == PC_I5) {
        CodedMsg m = reason_code("offload_bulky");
        reasons.push_back(with_str(m, "piece", PIECE_DEFS[pl.piece_id].name));
    }
    if (delta_c >= 2) {
        CodedMsg m = reason_code("open_corners");
        reasons.push_back(with_int(m, "n", delta_c));
    } else if (spacious >= 5) {
        CodedMsg m = reason_code("spacious_corners");
        reasons.push_back(with_int(m, "n", spacious));
    }
    if (opp_kills > 0) {
        CodedMsg m = reason_code("steal_corners");
        reasons.push_back(with_int(m, "n", opp_kills));
    } else if (opp_chokes >= 2) {
        reasons.push_back(reason_code("choke_frontier"));
    }
    if (reasons.empty()) {
        CodedMsg m = reason_code("places_piece");
        with_int(m, "size", (int)pl.size);
        reasons.push_back(with_str(m, "piece", PIECE_DEFS[pl.piece_id].name));
    }
    if (reasons.size() > 3) reasons.resize(3);
    return reasons;
}

} // namespace

WASM_EXPORT void init_engine() {
    if (g_initialized) return;
    ENGINE.init();
    build_shape_lookup();
    g_model.policy.params.assign(EMBEDDED_POLICY_PARAMS, EMBEDDED_POLICY_PARAMS + PolicyNet::NUM_PARAMS);
    g_model.value.params.assign(EMBEDDED_VALUE_PARAMS, EMBEDDED_VALUE_PARAMS + ValueNet::NUM_PARAMS);
    g_mg = new MoveGen();
    std::memset(g_grid, 0, sizeof(g_grid));
    std::memset(g_probs, 0, sizeof(g_probs));
    g_initialized = true;
}

WASM_EXPORT uint8_t* get_grid_ptr() {
    return g_grid;
}

WASM_EXPORT uint8_t* get_probs_ptr() {
    return g_probs;
}

WASM_EXPORT const char* get_result_ptr() {
    return g_result_json.c_str();
}

// Fill g_grid with a realistic mid-game 4-player Blokus position for camera-free testing
WASM_EXPORT void load_demo_board() {
    init_engine();
    std::memset(g_grid, 0, sizeof(g_grid));
    std::memset(g_probs, 0, sizeof(g_probs));
    auto place = [](uint8_t col, std::initializer_list<std::pair<int, int>> cells) {
        for (auto [r, c] : cells) g_grid[r * N + c] = col;
    };
    // Blue (1)
    place(1, {{0,0},{1,0},{1,1},{2,1},{2,2}});
    place(1, {{3,3},{3,4},{4,2},{4,3},{5,3}});
    place(1, {{6,4},{7,3},{7,4},{7,5},{8,4}});
    // Yellow (2)
    place(2, {{0,19},{1,19},{1,18},{2,18},{2,17}});
    place(2, {{3,16},{4,16},{4,15},{5,15},{6,15}});
    place(2, {{7,14},{7,13},{7,12},{8,13},{9,13}});
    // Red (3)
    place(3, {{19,19},{18,19},{18,18},{17,18},{17,17}});
    place(3, {{16,16},{16,15},{15,15},{14,15},{14,14}});
    place(3, {{13,13},{13,12},{13,11},{13,10},{12,10}});
    // Green (4)
    place(4, {{19,0},{18,0},{18,1},{17,1},{17,2}});
    place(4, {{16,3},{15,3},{14,3},{13,3},{15,4}});
    place(4, {{12,4},{12,5},{12,6},{11,6},{10,6}});
}

// Return piece catalog JSON (names + relative cell coords) so JS UI never hardcodes piece definitions
WASM_EXPORT int get_piece_catalog() {
    init_engine();
    std::ostringstream ss;
    ss << "[";
    for (int p = 0; p < NUM_PIECES; ++p) {
        if (p) ss << ",";
        ss << "{\"id\":" << p << ",\"name\":\"" << PIECE_DEFS[p].name << "\",\"size\":"
           << PIECE_DEFS[p].cells.size() << ",\"cells\":[";
        for (size_t i = 0; i < PIECE_DEFS[p].cells.size(); ++i) {
            if (i) ss << ",";
            ss << "[" << PIECE_DEFS[p].cells[i].first << "," << PIECE_DEFS[p].cells[i].second << "]";
        }
        ss << "]}";
    }
    ss << "]";
    g_result_json = ss.str();
    return (int)g_result_json.size();
}

// Main coach API:
// active_player: 0=Blue, 1=Yellow, 2=Red, 3=Green
// mcts_sims: 0 = instant RL-MLP, >0 = Max^n / 2P PUCT MCTS simulations
// override_rem_mask: -1 to use auto-detected remaining mask, else 21-bit bitmask for active_player
// start_corner_override: -1 for auto corner, or 0..3 for specific board corner on turn 0
// two_player_mode: 0 = 4-player FFA, 1 = 2-player Classic (Blue+Red vs Yellow+Green)
WASM_EXPORT int analyze_board(int active_player, int mcts_sims, int override_rem_mask,
                              int start_corner_override, int two_player_mode) {
    init_engine();
    if (active_player < 0 || active_player > 3) active_player = 0;

    bool is_2p = (two_player_mode != 0);
    uint8_t work_grid[NUM_CELLS];
    std::memcpy(work_grid, g_grid, NUM_CELLS);
    auto repairs = repair_grid_with_rules(work_grid, g_probs, active_player, override_rem_mask);

    InferredBoard inf = parse_grid_to_state(work_grid, is_2p);
    inf.repairs = std::move(repairs);
    GameState st = inf.state;

    if (override_rem_mask >= 0) {
        st.remaining_mask[active_player] = (uint32_t)override_rem_mask & ((1U << NUM_PIECES) - 1U);
        int sq_sum = 0;
        for (int pc = 0; pc < NUM_PIECES; ++pc) {
            if (st.remaining_mask[active_player] & (1U << pc)) {
                sq_sum += (int)PIECE_DEFS[pc].cells.size();
            }
        }
        st.remaining_squares[active_player] = sq_sum;
        st.passed[active_player] = (st.remaining_mask[active_player] == 0);
    }

    // Generate legal moves for active_player (handling rotated physical board on Turn 0!)
    std::vector<int> legal;
    if (st.turns_played[active_player] == 0 && !st.own_cells[active_player].any()) {
        std::vector<int> corners_to_try;
        int inferred_k = st.start_corner_idx[active_player];
        if (start_corner_override >= 0 && start_corner_override < 4 && !st.occupied.get(START_CORNER[start_corner_override])) {
            corners_to_try.push_back(START_CORNER[start_corner_override]);
            st.start_corner_idx[active_player] = start_corner_override;
        } else if (!st.occupied.get(START_CORNER[inferred_k])) {
            corners_to_try.push_back(START_CORNER[inferred_k]);
        } else {
            for (int k = 0; k < 4; ++k) {
                if (!st.occupied.get(START_CORNER[k])) {
                    corners_to_try.push_back(START_CORNER[k]);
                }
            }
        }
        uint32_t mask = st.remaining_mask[active_player];
        for (int sq : corners_to_try) {
            for (int pc = 0; pc < NUM_PIECES; ++pc) {
                if (!(mask & (1U << pc))) continue;
                for (int pl_id : ENGINE.placements_at[sq][pc]) {
                    if (!ENGINE.placements[pl_id].cells.intersects(st.occupied)) {
                        legal.push_back(pl_id);
                    }
                }
            }
        }
    } else {
        g_mg->generate(st, active_player, legal);
    }

    struct RankedMove {
        int pl_id;
        double score;
        int visits;
        double confidence;
    };
    std::vector<RankedMove> top_moves;
    TurnContext ctx = build_turn_context(st, active_player);

    if (!legal.empty()) {
        MCTSAgent mcts(g_model, std::max(0, mcts_sims), 14, 1.35);
        auto cands = mcts.score_candidates(st, active_player, legal, ctx);

        if (mcts_sims > 0 && cands.size() > 1) {
            auto results = mcts.search_from_candidates(st, active_player, *g_mg, cands, nullptr, false);
            size_t out_n = std::min<size_t>(3, results.size());
            for (size_t i = 0; i < out_n; ++i) {
                const auto& r = results[i];
                double conf = std::min(1.0, (double)r.visits / std::max(1, mcts_sims));
                top_moves.push_back({r.move_id, r.q_value, r.visits, conf});
            }
        } else {
            size_t out_n = std::min<size_t>(3, cands.size());
            for (size_t i = 0; i < out_n; ++i) {
                top_moves.push_back({cands[i].move_id, cands[i].logit, 0, cands[i].prior});
            }
        }
    }

    // Serialize compact JSON response
    std::ostringstream ss;
    ss << "{";
    ss << "\"legalCount\":" << legal.size() << ",";
    ss << "\"mctsSims\":" << mcts_sims << ",";
    ss << "\"twoPlayerMode\":" << (is_2p ? "true" : "false") << ",";
    ss << "\"startCorners\":[" << st.start_corner_idx[0] << "," << st.start_corner_idx[1] << ","
       << st.start_corner_idx[2] << "," << st.start_corner_idx[3] << "],";
    ss << "\"turnOrder\":[" << st.next_player[0] << "," << st.next_player[1] << ","
       << st.next_player[2] << "," << st.next_player[3] << "],";
    ss << "\"remMasks\":[" << st.remaining_mask[0] << "," << st.remaining_mask[1] << ","
       << st.remaining_mask[2] << "," << st.remaining_mask[3] << "],";
    ss << "\"remSquares\":[" << st.remaining_squares[0] << "," << st.remaining_squares[1] << ","
       << st.remaining_squares[2] << "," << st.remaining_squares[3] << "],";
    ss << "\"ownCorners\":" << ctx.corner_cnt[active_player] << ",";

    ss << "\"repairs\":[";
    for (size_t i = 0; i < inf.repairs.size(); ++i) {
        if (i) ss << ",";
        const auto& rp = inf.repairs[i];
        ss << "{\"r\":" << rp.r << ",\"c\":" << rp.c
           << ",\"from\":" << rp.from_cls << ",\"to\":" << rp.to_cls << "}";
    }
    ss << "],";

    ss << "\"anomalies\":[";
    for (size_t i = 0; i < inf.anomalies.size(); ++i) {
        if (i) ss << ",";
        const auto& a = inf.anomalies[i];
        ss << "{\"colorId\":" << a.color_id << ",\"reason\":";
        write_coded(ss, a.reason);
        ss << ",\"cells\":[";
        for (size_t j = 0; j < a.cells.size(); ++j) {
            if (j) ss << ",";
            ss << "[" << a.cells[j].first << "," << a.cells[j].second << "]";
        }
        ss << "]}";
    }
    ss << "],";

    ss << "\"moves\":[";
    for (size_t i = 0; i < top_moves.size(); ++i) {
        if (i) ss << ",";
        const auto& rm = top_moves[i];
        const Placement& pl = ENGINE.placements[rm.pl_id];
        auto reasons = explain_move(st, active_player, rm.pl_id, ctx);

        ss << "{\"rank\":" << (i + 1)
           << ",\"pieceId\":" << (int)pl.piece_id
           << ",\"pieceName\":\"" << PIECE_DEFS[pl.piece_id].name << "\""
           << ",\"size\":" << (int)pl.size
           << ",\"confidence\":" << (int)std::round(rm.confidence * 100.0)
           << ",\"visits\":" << rm.visits
           << ",\"cells\":[";
        bool first_c = true;
        pl.cells.for_each_bit([&](int sq) {
            if (!first_c) ss << ",";
            first_c = false;
            ss << "[" << (sq / N) << "," << (sq % N) << "]";
        });
        ss << "],\"reasons\":[";
        for (size_t r = 0; r < reasons.size(); ++r) {
            if (r) ss << ",";
            write_coded(ss, reasons[r]);
        }
        ss << "]}";
    }
    ss << "]}";

    g_result_json = ss.str();
    return (int)g_result_json.size();
}

WASM_EXPORT uint8_t* get_prev_ptr() {
    return g_prev;
}

// Temporal move detection between the previously committed grid (g_prev) and the new scan (g_grid).
// Emits JSON:
//   {"status":"none"|"move"|"changed"|"multi_color", "player":X, "pieceId":id, "pieceName":"W5",
//    "cells":[[r,c],...], "legal":bool, "violations":[{code,...}], "nextPlayer":n, "colors":[...]}
// - "changed": previously occupied cells were removed/recoloured (scan correction, undo) -> caller resyncs
// - "multi_color": several colours appeared at once (missed scans) -> caller resyncs without auto-advance
// - "move": exactly one colour added cells; Blokus legality of that placement is validated against g_prev
// nextPlayer follows physical clockwise seat order and skips colours that have no legal move (-1 = game over).
WASM_EXPORT int analyze_transition(int two_player_mode) {
    init_engine();
    bool is_2p = (two_player_mode != 0);

    std::vector<int> added;
    int changed = 0;
    int color_seen[5] = {0, 0, 0, 0, 0};
    for (int sq = 0; sq < NUM_CELLS; ++sq) {
        uint8_t a = g_prev[sq] <= 4 ? g_prev[sq] : 0;
        uint8_t b = g_grid[sq] <= 4 ? g_grid[sq] : 0;
        if (a == b) continue;
        if (a != 0) { changed++; continue; }
        added.push_back(sq);
        color_seen[b]++;
    }

    std::ostringstream ss;
    if (changed > 0) {
        ss << "{\"status\":\"changed\",\"changedCells\":" << changed << "}";
        g_result_json = ss.str();
        return (int)g_result_json.size();
    }
    if (added.empty()) {
        g_result_json = "{\"status\":\"none\"}";
        return (int)g_result_json.size();
    }
    int ncolors = 0, color = 0;
    for (int c = 1; c <= 4; ++c) if (color_seen[c]) { ncolors++; color = c; }
    if (ncolors > 1) {
        ss << "{\"status\":\"multi_color\",\"colors\":[";
        bool first = true;
        for (int c = 1; c <= 4; ++c) if (color_seen[c]) { if (!first) ss << ","; first = false; ss << (c - 1); }
        ss << "]}";
        g_result_json = ss.str();
        return (int)g_result_json.size();
    }

    const int X = color - 1;
    InferredBoard before = parse_grid_to_state(g_prev, is_2p);
    InferredBoard after = parse_grid_to_state(g_grid, is_2p);
    std::vector<CodedMsg> violations;

    // Added cells must form exactly one 4-connected polyomino
    uint8_t in_added[NUM_CELLS] = {};
    for (int sq : added) in_added[sq] = 1;
    std::vector<std::pair<int, int>> cells;
    {
        uint8_t vis[NUM_CELLS] = {};
        std::vector<int> stack = {added[0]};
        vis[added[0]] = 1;
        while (!stack.empty()) {
            int cur = stack.back(); stack.pop_back();
            int r = cur / N, c = cur % N;
            cells.push_back({r, c});
            ENGINE.ortho_neighbors[cur].for_each_bit([&](int nsq) {
                if (in_added[nsq] && !vis[nsq]) { vis[nsq] = 1; stack.push_back(nsq); }
            });
        }
    }
    int piece_id = -1;
    if (cells.size() != added.size()) {
        CodedMsg m = violation_code("multiple_pieces");
        violations.push_back(with_int(m, "n", (int)added.size()));
    } else {
        auto it = g_shape_to_piece.find(canonical_key(cells));
        if (it == g_shape_to_piece.end()) {
            CodedMsg m = violation_code("unknown_shape");
            violations.push_back(with_int(m, "size", (int)cells.size()));
        } else {
            piece_id = it->second;
            if (before.used_mask[X] & (1U << piece_id)) {
                CodedMsg m = violation_code("piece_already_used");
                violations.push_back(with_str(m, "piece", PIECE_DEFS[piece_id].name));
            }
        }
    }

    // Placement rules relative to the colour's existing pieces
    const Bitboard& own = before.state.own_cells[X];
    bool edge_contact = false, corner_contact = false, on_start = false;
    for (int sq : added) {
        if (ENGINE.ortho_neighbors[sq].intersects(own)) edge_contact = true;
        if (before.state.own_diag[X].get(sq)) corner_contact = true;
        for (int k = 0; k < 4; ++k) if (sq == START_CORNER[k]) on_start = true;
    }
    if (edge_contact) violations.push_back(violation_code("edge_contact"));
    if (own.any()) {
        if (!corner_contact) violations.push_back(violation_code("no_corner_contact"));
    } else if (!on_start) {
        violations.push_back(violation_code("not_on_start_corner"));
    }

    // Next seat clockwise that still has a legal move
    int next = -1;
    {
        GameState st = after.state;
        int cand = st.next_player[X];
        for (int step = 0; step < 4; ++step) {
            bool has_move = false;
            if (st.remaining_mask[cand] != 0) {
                if (!st.own_cells[cand].any()) {
                    for (int k = 0; k < 4 && !has_move; ++k) has_move = !st.occupied.get(START_CORNER[k]);
                } else {
                    std::vector<int> legal;
                    g_mg->generate(st, cand, legal);
                    has_move = !legal.empty();
                }
            }
            if (has_move) { next = cand; break; }
            cand = st.next_player[cand];
        }
    }

    ss << "{\"status\":\"move\",\"player\":" << X
       << ",\"pieceId\":" << piece_id
       << ",\"pieceName\":\"" << (piece_id >= 0 ? PIECE_DEFS[piece_id].name : std::string("?")) << "\""
       << ",\"cells\":[";
    for (size_t i = 0; i < cells.size(); ++i) {
        if (i) ss << ",";
        ss << "[" << cells[i].first << "," << cells[i].second << "]";
    }
    ss << "],\"legal\":" << (violations.empty() ? "true" : "false") << ",\"violations\":[";
    for (size_t i = 0; i < violations.size(); ++i) {
        if (i) ss << ",";
        write_coded(ss, violations[i]);
    }
    ss << "],\"nextPlayer\":" << next << "}";
    g_result_json = ss.str();
    return (int)g_result_json.size();
}
