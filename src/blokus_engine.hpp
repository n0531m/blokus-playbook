#pragma once

#include <algorithm>
#include <array>
#include <cassert>
#include <cmath>
#include <cstdint>
#include <iomanip>
#include <iostream>
#include <numeric>
#include <random>
#include <set>
#include <string>
#include <tuple>
#include <vector>

namespace blokus {

// 20x20 Blokus board = 400 cells, represented in 7 x 64-bit words (448 bits)
struct Bitboard {
    uint64_t w[7] = {0, 0, 0, 0, 0, 0, 0};

    inline void set(int idx) { w[idx >> 6] |= (1ULL << (idx & 63)); }
    inline bool get(int idx) const { return (w[idx >> 6] >> (idx & 63)) & 1ULL; }

    inline bool any() const {
        return (w[0] | w[1] | w[2] | w[3] | w[4] | w[5] | w[6]) != 0;
    }

    inline int popcount() const {
        return __builtin_popcountll(w[0]) + __builtin_popcountll(w[1]) +
               __builtin_popcountll(w[2]) + __builtin_popcountll(w[3]) +
               __builtin_popcountll(w[4]) + __builtin_popcountll(w[5]) +
               __builtin_popcountll(w[6]);
    }

    inline bool intersects(const Bitboard& o) const {
        return ((w[0] & o.w[0]) | (w[1] & o.w[1]) | (w[2] & o.w[2]) |
                (w[3] & o.w[3]) | (w[4] & o.w[4]) | (w[5] & o.w[5]) |
                (w[6] & o.w[6])) != 0;
    }

    inline int intersect_count(const Bitboard& o) const {
        return __builtin_popcountll(w[0] & o.w[0]) +
               __builtin_popcountll(w[1] & o.w[1]) +
               __builtin_popcountll(w[2] & o.w[2]) +
               __builtin_popcountll(w[3] & o.w[3]) +
               __builtin_popcountll(w[4] & o.w[4]) +
               __builtin_popcountll(w[5] & o.w[5]) +
               __builtin_popcountll(w[6] & o.w[6]);
    }

    inline Bitboard operator|(const Bitboard& o) const {
        Bitboard r;
        for (int i = 0; i < 7; ++i) r.w[i] = w[i] | o.w[i];
        return r;
    }
    inline Bitboard operator&(const Bitboard& o) const {
        Bitboard r;
        for (int i = 0; i < 7; ++i) r.w[i] = w[i] & o.w[i];
        return r;
    }
    inline Bitboard and_not(const Bitboard& o) const {
        Bitboard r;
        for (int i = 0; i < 7; ++i) r.w[i] = w[i] & ~o.w[i];
        return r;
    }
    inline void operator|=(const Bitboard& o) {
        for (int i = 0; i < 7; ++i) w[i] |= o.w[i];
    }
    inline bool operator==(const Bitboard& o) const {
        for (int i = 0; i < 7; ++i) if (w[i] != o.w[i]) return false;
        return true;
    }

    // Shift left by k bits (1 <= k <= 63), masking bits >= 400
    inline Bitboard shift_left(int k) const {
        Bitboard r;
        int rk = 64 - k;
        for (int i = 0; i < 7; ++i) {
            r.w[i] = (w[i] << k) | (i > 0 ? (w[i - 1] >> rk) : 0ULL);
        }
        r.w[6] &= ((1ULL << 16) - 1ULL);
        return r;
    }

    // Shift right by k bits (1 <= k <= 63)
    inline Bitboard shift_right(int k) const {
        Bitboard r;
        int lk = 64 - k;
        for (int i = 0; i < 7; ++i) {
            r.w[i] = (w[i] >> k) | (i < 6 ? (w[i + 1] << lk) : 0ULL);
        }
        return r;
    }

    template <typename Fn>
    inline void for_each_bit(Fn&& fn) const {
        for (int i = 0; i < 7; ++i) {
            uint64_t x = w[i];
            while (x) {
                int b = __builtin_ctzll(x);
                fn((i << 6) + b);
                x &= x - 1;
            }
        }
    }
};

constexpr int N = 20;
constexpr int NUM_CELLS = N * N;
constexpr int NUM_PIECES = 21;

// Piece indices for quick reference
constexpr int PC_I1 = 0;
constexpr int PC_I2 = 1;
constexpr int PC_I3 = 2;
constexpr int PC_V3 = 3;
constexpr int PC_I4 = 4;
constexpr int PC_O4 = 5;
constexpr int PC_T4 = 6;
constexpr int PC_L4 = 7;
constexpr int PC_Z4 = 8;
constexpr int PC_I5 = 9;
constexpr int PC_L5 = 10;
constexpr int PC_Y5 = 11;
constexpr int PC_N5 = 12;
constexpr int PC_P5 = 13;
constexpr int PC_U5 = 14;
constexpr int PC_V5 = 15;
constexpr int PC_W5 = 16;
constexpr int PC_X5 = 17;
constexpr int PC_Z5 = 18;
constexpr int PC_T5 = 19;
constexpr int PC_F5 = 20;

struct Placement {
    int id;
    uint8_t piece_id;
    uint8_t size;
    uint8_t edge_cells;
    uint8_t corner_intrinsic;
    double center_score;
    double edge_score;
    double reach_from_corner[4];
    double awkwardness;
    Bitboard cells;
    Bitboard ortho;
    Bitboard diag;
};

struct PieceDef {
    std::string name;
    std::vector<std::pair<int, int>> cells;
    double awkwardness;
};

inline const std::vector<PieceDef> PIECE_DEFS = {
    {"I1", {{0,0}}, 0.00},
    {"I2", {{0,0},{0,1}}, 0.05},
    {"I3", {{0,0},{0,1},{0,2}}, 0.15},
    {"V3", {{0,0},{1,0},{0,1}}, 0.20},
    {"I4", {{0,0},{0,1},{0,2},{0,3}}, 0.30},
    {"O4", {{0,0},{0,1},{1,0},{1,1}}, 0.75},
    {"T4", {{0,0},{0,1},{0,2},{1,1}}, 0.45},
    {"L4", {{0,0},{1,0},{2,0},{2,1}}, 0.35},
    {"Z4", {{0,0},{0,1},{1,1},{1,2}}, 0.50},
    {"I5", {{0,0},{0,1},{0,2},{0,3},{0,4}}, 0.65},
    {"L5", {{0,0},{1,0},{2,0},{3,0},{3,1}}, 0.55},
    {"Y5", {{0,0},{1,0},{2,0},{3,0},{1,1}}, 0.60},
    {"N5", {{0,0},{1,0},{1,1},{2,1},{3,1}}, 0.55},
    {"P5", {{0,0},{0,1},{1,0},{1,1},{2,0}}, 0.80},
    {"U5", {{0,0},{0,2},{1,0},{1,1},{1,2}}, 0.85},
    {"V5", {{0,0},{1,0},{2,0},{2,1},{2,2}}, 0.75},
    {"W5", {{0,0},{1,0},{1,1},{2,1},{2,2}}, 0.70},
    {"X5", {{0,1},{1,0},{1,1},{1,2},{2,1}}, 1.00},
    {"Z5", {{0,0},{0,1},{1,1},{2,1},{2,2}}, 0.70},
    {"T5", {{0,0},{0,1},{0,2},{1,1},{2,1}}, 0.90},
    {"F5", {{0,1},{0,2},{1,0},{1,1},{2,1}}, 0.95},
};

constexpr int START_CORNER[4] = {
    0 * N + 0,
    0 * N + (N - 1),
    (N - 1) * N + (N - 1),
    (N - 1) * N + 0
};
constexpr int START_R[4] = {0, 0, N - 1, N - 1};
constexpr int START_C[4] = {0, N - 1, N - 1, 0};

struct EngineData {
    std::vector<Placement> placements;
    std::vector<int> placements_at[NUM_CELLS][NUM_PIECES];
    int total_orientations = 0;
    int total_squares = 0;
    Bitboard ortho_neighbors[NUM_CELLS];
    Bitboard board_mask;
    Bitboard mask_not_col0;
    Bitboard mask_not_col19;
    double cell_center_score[NUM_CELLS];

    inline Bitboard dilate_ortho(const Bitboard& b) const {
        return ((b & mask_not_col19).shift_left(1)) |
               ((b & mask_not_col0).shift_right(1)) |
               (b.shift_left(N) & board_mask) |
               b.shift_right(N);
    }

    // Returns true if there exists an empty 2x2 square in legal_empty touching at least one corner in corners
    inline bool has_2x2_pocket(const Bitboard& legal_empty, const Bitboard& corners) const {
        Bitboard e1 = (legal_empty & mask_not_col0).shift_right(1);
        Bitboard h2 = legal_empty & e1;
        Bitboard sq_tl = h2 & h2.shift_right(N);
        if (!sq_tl.any()) return false;
        Bitboard sq_cov = sq_tl | sq_tl.shift_left(1) | sq_tl.shift_left(N) | sq_tl.shift_left(N + 1);
        return sq_cov.intersects(corners);
    }

    // Returns true if there exists an empty 1x4 (horiz or vert) lane in legal_empty touching corners
    inline bool has_1x4_lane(const Bitboard& legal_empty, const Bitboard& corners) const {
        Bitboard h2 = legal_empty & ((legal_empty & mask_not_col0).shift_right(1));
        Bitboard h3 = h2 & ((h2 & mask_not_col0).shift_right(1));
        Bitboard h4 = h3 & ((h3 & mask_not_col0).shift_right(1));
        Bitboard h4_cov;
        if (h4.any()) {
            h4_cov = h4 | h4.shift_left(1) | h4.shift_left(2) | h4.shift_left(3);
        }
        Bitboard v2 = legal_empty & legal_empty.shift_right(N);
        Bitboard v4 = v2 & v2.shift_right(2 * N);
        Bitboard v4_cov;
        if (v4.any()) {
            v4_cov = v4 | v4.shift_left(N) | v4.shift_left(2 * N) | v4.shift_left(3 * N);
        }
        return (h4_cov | v4_cov).intersects(corners);
    }

    void init() {
        board_mask = Bitboard{};
        mask_not_col0 = Bitboard{};
        mask_not_col19 = Bitboard{};
        for (int r = 0; r < N; ++r) {
            for (int c = 0; c < N; ++c) {
                int sq = r * N + c;
                board_mask.set(sq);
                if (c != 0) mask_not_col0.set(sq);
                if (c != N - 1) mask_not_col19.set(sq);
                int xr = 2 * r - 19;
                int xc = 2 * c - 19;
                cell_center_score[sq] = 13.5 - 0.5 * std::sqrt((double)(xr * xr + xc * xc));

                ortho_neighbors[sq] = Bitboard{};
                const int dr[4] = {-1, 1, 0, 0};
                const int dc[4] = {0, 0, -1, 1};
                for (int d = 0; d < 4; ++d) {
                    int nr = r + dr[d], nc = c + dc[d];
                    if (nr >= 0 && nr < N && nc >= 0 && nc < N) {
                        ortho_neighbors[sq].set(nr * N + nc);
                    }
                }
            }
        }

        placements.clear();
        for (int sq = 0; sq < NUM_CELLS; ++sq)
            for (int p = 0; p < NUM_PIECES; ++p)
                placements_at[sq][p].clear();
        total_orientations = 0;
        total_squares = 0;

        for (int p = 0; p < NUM_PIECES; ++p) {
            const auto& base = PIECE_DEFS[p].cells;
            total_squares += (int)base.size();

            std::set<std::vector<std::pair<int, int>>> unique_shapes;
            for (int flip = 0; flip < 2; ++flip) {
                for (int rot = 0; rot < 4; ++rot) {
                    std::vector<std::pair<int, int>> shape;
                    for (auto [r, c] : base) {
                        if (flip) c = -c;
                        for (int k = 0; k < rot; ++k) {
                            int nr = c, nc = -r;
                            r = nr;
                            c = nc;
                        }
                        shape.push_back({r, c});
                    }
                    int min_r = 1e9, min_c = 1e9;
                    for (auto [r, c] : shape) {
                        min_r = std::min(min_r, r);
                        min_c = std::min(min_c, c);
                    }
                    for (auto& [r, c] : shape) {
                        r -= min_r;
                        c -= min_c;
                    }
                    std::sort(shape.begin(), shape.end());
                    unique_shapes.insert(shape);
                }
            }

            total_orientations += (int)unique_shapes.size();

            for (const auto& shape : unique_shapes) {
                int max_r = 0, max_c = 0;
                for (auto [r, c] : shape) {
                    max_r = std::max(max_r, r);
                    max_c = std::max(max_c, c);
                }
                for (int r0 = 0; r0 + max_r < N; ++r0) {
                    for (int c0 = 0; c0 + max_c < N; ++c0) {
                        Placement pl;
                        pl.id = (int)placements.size();
                        pl.piece_id = (uint8_t)p;
                        pl.size = (uint8_t)shape.size();
                        pl.awkwardness = PIECE_DEFS[p].awkwardness;
                        pl.edge_cells = 0;

                        double dist_center_sum = 0.0;
                        double dist_edge_sum = 0.0;
                        for (int k = 0; k < 4; ++k) pl.reach_from_corner[k] = 0.0;

                        for (auto [dr, dc] : shape) {
                            int r = r0 + dr, c = c0 + dc;
                            int sq = r * N + c;
                            pl.cells.set(sq);
                            if (r == 0 || r == N - 1 || c == 0 || c == N - 1) pl.edge_cells++;

                            int xr = 2 * r - 19;
                            int xc = 2 * c - 19;
                            dist_center_sum += 0.5 * std::sqrt((double)(xr * xr + xc * xc));

                            int min_border = std::min({r, N - 1 - r, c, N - 1 - c});
                            dist_edge_sum += (double)min_border;

                            for (int k = 0; k < 4; ++k) {
                                double md = (double)(std::abs(r - START_R[k]) + std::abs(c - START_C[k]));
                                pl.reach_from_corner[k] = std::max(pl.reach_from_corner[k], md);
                            }
                        }

                        const int odr[4] = {-1, 1, 0, 0};
                        const int odc[4] = {0, 0, -1, 1};
                        const int ddr[4] = {-1, -1, 1, 1};
                        const int ddc[4] = {-1, 1, -1, 1};

                        for (auto [dr, dc] : shape) {
                            int r = r0 + dr, c = c0 + dc;
                            for (int d = 0; d < 4; ++d) {
                                int nr = r + odr[d], nc = c + odc[d];
                                if (nr >= 0 && nr < N && nc >= 0 && nc < N)
                                    pl.ortho.set(nr * N + nc);
                            }
                            for (int d = 0; d < 4; ++d) {
                                int nr = r + ddr[d], nc = c + ddc[d];
                                if (nr >= 0 && nr < N && nc >= 0 && nc < N)
                                    pl.diag.set(nr * N + nc);
                            }
                        }
                        pl.ortho = pl.ortho.and_not(pl.cells);
                        pl.diag = pl.diag.and_not(pl.cells).and_not(pl.ortho);
                        pl.corner_intrinsic = (uint8_t)pl.diag.popcount();

                        pl.center_score = 13.5 - (dist_center_sum / (double)pl.size);
                        pl.edge_score = 9.5 - (dist_edge_sum / (double)pl.size);

                        placements.push_back(pl);
                        for (auto [dr, dc] : shape) {
                            int sq = (r0 + dr) * N + (c0 + dc);
                            placements_at[sq][p].push_back(pl.id);
                        }
                    }
                }
            }
        }
    }
};

inline EngineData ENGINE;

struct GameState {
    Bitboard occupied;
    Bitboard own_cells[4];
    Bitboard own_ortho[4];
    Bitboard own_diag[4];
    uint32_t remaining_mask[4];
    int remaining_squares[4];
    int turns_played[4];
    int last_piece[4];
    int start_corner_idx[4] = {0, 1, 2, 3};
    int next_player[4] = {1, 2, 3, 0};
    bool passed[4];
    int occupied_count = 0;
    int current_player = 0;
    int active_players = 4;
    bool two_player_mode = false;

    inline int next_turn(int p) const { return next_player[p]; }

    void reset(bool is_2p = false) {
        occupied = Bitboard{};
        occupied_count = 0;
        current_player = 0;
        active_players = 4;
        two_player_mode = is_2p;
        for (int p = 0; p < 4; ++p) {
            own_cells[p] = Bitboard{};
            own_ortho[p] = Bitboard{};
            own_diag[p] = Bitboard{};
            remaining_mask[p] = (1U << NUM_PIECES) - 1U;
            remaining_squares[p] = 89;
            turns_played[p] = 0;
            last_piece[p] = -1;
            start_corner_idx[p] = p;
            next_player[p] = (p + 1) & 3;
            passed[p] = false;
        }
    }

    inline Bitboard open_corners(int p) const {
        return own_diag[p].and_not(occupied).and_not(own_ortho[p]);
    }

    inline void apply_move(int p, int pl_id) {
        const Placement& pl = ENGINE.placements[pl_id];
        occupied |= pl.cells;
        occupied_count += pl.size;
        own_cells[p] |= pl.cells;
        own_ortho[p] |= pl.ortho;
        own_diag[p] |= pl.diag;
        remaining_mask[p] &= ~(1U << pl.piece_id);
        remaining_squares[p] -= pl.size;
        turns_played[p]++;
        last_piece[p] = pl.piece_id;
        if (remaining_mask[p] == 0 && !passed[p]) {
            passed[p] = true;
            active_players--;
        }
    }

    inline void mark_pass(int p) {
        if (!passed[p]) {
            passed[p] = true;
            active_players--;
        }
    }

    inline int score(int p) const {
        if (remaining_mask[p] == 0) {
            return (last_piece[p] == 0) ? 20 : 15;
        }
        return -remaining_squares[p];
    }

    inline std::array<double, 4> win_shares() const {
        int best = -1000;
        int sc[4];
        for (int p = 0; p < 4; ++p) {
            sc[p] = score(p);
            best = std::max(best, sc[p]);
        }
        int cnt = 0;
        for (int p = 0; p < 4; ++p) if (sc[p] == best) cnt++;
        std::array<double, 4> ws{};
        for (int p = 0; p < 4; ++p) ws[p] = (sc[p] == best) ? (1.0 / cnt) : 0.0;
        return ws;
    }

    // Normalized RL utility in roughly [-1, +1] (4P FFA or 2P 2-color teams)
    inline std::array<double, 4> terminal_utilities() const {
        if (two_player_mode) {
            int t0 = score(0) + score(2);
            int t1 = score(1) + score(3);
            double ws0 = (t0 > t1) ? 1.0 : (t0 < t1 ? 0.0 : 0.5);
            double u0 = 0.60 * (2.0 * ws0 - 1.0) + 0.40 * std::tanh((double)(t0 - t1) / 24.0);
            return {u0, -u0, u0, -u0};
        }
        auto ws = win_shares();
        double avg_sc = 0.0;
        int sc[4];
        for (int p = 0; p < 4; ++p) {
            sc[p] = score(p);
            avg_sc += sc[p];
        }
        avg_sc *= 0.25;
        std::array<double, 4> u{};
        for (int p = 0; p < 4; ++p) {
            double win_term = (ws[p] - 0.25) * 1.3333; // [-0.333, +1.0]
            double margin_term = std::tanh((sc[p] - avg_sc) / 16.0);
            u[p] = 0.60 * win_term + 0.40 * margin_term;
        }
        return u;
    }
};

struct MoveGen {
    std::vector<int> seen_stamp;
    int cur_stamp = 1;

    MoveGen() : seen_stamp(ENGINE.placements.size(), 0) {}

    void generate(const GameState& st, int p, std::vector<int>& out) {
        out.clear();
        if (st.passed[p] || st.remaining_mask[p] == 0) return;
        cur_stamp++;
        if (cur_stamp == 0) {
            std::fill(seen_stamp.begin(), seen_stamp.end(), 0);
            cur_stamp = 1;
        }

        uint32_t mask = st.remaining_mask[p];
        if (st.turns_played[p] == 0) {
            int sq = START_CORNER[st.start_corner_idx[p]];
            for (int piece = 0; piece < NUM_PIECES; ++piece) {
                if (!(mask & (1U << piece))) continue;
                for (int pl_id : ENGINE.placements_at[sq][piece]) {
                    if (!ENGINE.placements[pl_id].cells.intersects(st.occupied)) {
                        out.push_back(pl_id);
                    }
                }
            }
            return;
        }

        Bitboard corners = st.open_corners(p);
        if (!corners.any()) return;
        Bitboard forbidden = st.occupied | st.own_ortho[p];

        corners.for_each_bit([&](int sq) {
            for (int piece = 0; piece < NUM_PIECES; ++piece) {
                if (!(mask & (1U << piece))) continue;
                for (int pl_id : ENGINE.placements_at[sq][piece]) {
                    if (seen_stamp[pl_id] == cur_stamp) continue;
                    seen_stamp[pl_id] = cur_stamp;
                    if (!ENGINE.placements[pl_id].cells.intersects(forbidden)) {
                        out.push_back(pl_id);
                    }
                }
            }
        });
    }
};

// Heuristic opponent bots for benchmarking
enum class HeuristicType {
    RANDOM = 0,
    BIG_FIRST = 1,
    CENTER_RUSH = 2,
    CORNER_BUILDER = 3,
    AGGRESSIVE_BLOCKER = 4,
    PHASE_TACTICIAN = 5
};

inline std::string heuristic_name(HeuristicType h) {
    switch (h) {
        case HeuristicType::RANDOM: return "Random";
        case HeuristicType::BIG_FIRST: return "Big-First";
        case HeuristicType::CENTER_RUSH: return "Center Rush";
        case HeuristicType::CORNER_BUILDER: return "Corner Builder";
        case HeuristicType::AGGRESSIVE_BLOCKER: return "Aggressive Blocker";
        case HeuristicType::PHASE_TACTICIAN: return "Phase Tactician";
    }
    return "Unknown";
}

inline int choose_heuristic_move(const GameState& st, int p, HeuristicType h,
                                 const std::vector<int>& legal_moves, std::mt19937_64& rng,
                                 double opening_noise = 0.0) {
    if (legal_moves.empty()) return -1;
    if (legal_moves.size() == 1) return legal_moves[0];
    if (h == HeuristicType::RANDOM) {
        std::uniform_int_distribution<size_t> d(0, legal_moves.size() - 1);
        return legal_moves[d(rng)];
    }

    Bitboard opp_corners[4];
    for (int k = 0; k < 4; ++k) opp_corners[k] = st.open_corners(k);
    int cur_own_c = opp_corners[p].popcount();
    int turn = st.turns_played[p];
    int pieces_left = __builtin_popcount(st.remaining_mask[p]);

    int best_mv = legal_moves[0];
    double best_val = -1e18;
    int ties = 0;
    std::uniform_real_distribution<double> nd(-opening_noise, opening_noise);

    for (int pl_id : legal_moves) {
        const Placement& pl = ENGINE.placements[pl_id];
        double noise = (opening_noise > 0.0 && turn < 4) ? nd(rng) : 0.0;
        double v = 0.0;

        switch (h) {
            case HeuristicType::BIG_FIRST:
                v = (double)pl.size * 10.0;
                break;
            case HeuristicType::CENTER_RUSH:
                v = (double)pl.size * 10.0 + pl.center_score * 1.5 + noise;
                break;
            case HeuristicType::CORNER_BUILDER: {
                Bitboard new_occ = st.occupied | pl.cells;
                Bitboard new_ortho = st.own_ortho[p] | pl.ortho;
                Bitboard new_diag = st.own_diag[p] | pl.diag;
                int new_c = new_diag.and_not(new_occ).and_not(new_ortho).popcount();
                v = (double)pl.size * 10.0 + (double)(new_c - cur_own_c) * 3.0 + noise;
                break;
            }
            case HeuristicType::AGGRESSIVE_BLOCKER: {
                double dk = 0.0, ch = 0.0;
                for (int o = 0; o < 4; ++o) {
                    if (o == p || st.passed[o]) continue;
                    dk += pl.cells.intersect_count(opp_corners[o]);
                    ch += pl.ortho.intersect_count(opp_corners[o]);
                }
                v = (double)pl.size * 10.0 + dk * 6.0 + ch * 1.5 + noise;
                break;
            }
            case HeuristicType::PHASE_TACTICIAN: {
                double size_w = (turn < 8) ? 4.5 : 6.2;
                v += (double)pl.size * size_w;
                if (turn >= 4 && turn < 12) v += pl.awkwardness * 1.0;
                if (pl.piece_id == PC_I1 && pieces_left > 1) v -= 8.0;

                Bitboard new_occ = st.occupied | pl.cells;
                Bitboard new_ortho = st.own_ortho[p] | pl.ortho;
                Bitboard new_diag = st.own_diag[p] | pl.diag;
                Bitboard new_forb = new_occ | new_ortho;
                Bitboard new_corners = new_diag.and_not(new_forb);
                int new_c = new_corners.popcount();

                double q = 0.0;
                new_corners.for_each_bit([&](int sq) {
                    int free_adj = ENGINE.ortho_neighbors[sq].and_not(new_forb).popcount();
                    q += 0.4 + 0.35 * (double)free_adj;
                });
                double mob_w = (turn < 6) ? 2.4 : (turn < 13 ? 2.0 : 1.0);
                v += q * (mob_w * 0.85);
                if (pieces_left > 4 && new_c <= 1) v -= 4.5;

                if (turn < 5) {
                    v += pl.center_score * 1.15 + pl.reach_from_corner[p] * 0.55;
                    v -= (double)pl.edge_cells * 0.55;
                } else if (turn < 11) {
                    v += pl.center_score * 0.30;
                }

                double dk = 0.0, ch = 0.0;
                for (int o = 0; o < 4; ++o) {
                    if (o == p || st.passed[o]) continue;
                    double lead = (double)(st.remaining_squares[p] - st.remaining_squares[o]);
                    double w = 1.0 + std::max(-0.25, std::min(0.6, lead * 0.03));
                    dk += w * (double)pl.cells.intersect_count(opp_corners[o]);
                    ch += w * (double)pl.ortho.intersect_count(opp_corners[o]);
                }
                double dk_w = (turn < 4 ? 0.8 : 1.9) * 0.75;
                double ch_w = (turn < 4 ? 0.2 : 0.5) * 0.75;
                v += dk * dk_w + ch * ch_w + noise;
                break;
            }
            default:
                break;
        }

        if (v > best_val + 1e-9) {
            best_val = v;
            best_mv = pl_id;
            ties = 1;
        } else if (std::fabs(v - best_val) <= 1e-9) {
            ties++;
            std::uniform_int_distribution<int> pick(0, ties - 1);
            if (pick(rng) == 0) best_mv = pl_id;
        }
    }
    return best_mv;
}

} // namespace blokus
