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

using namespace std;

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

struct Placement {
    int id;
    uint8_t piece_id;
    uint8_t size;
    uint8_t edge_cells;
    uint8_t corner_intrinsic;
    double center_score;          // Higher = closer to center (9.5, 9.5)
    double edge_score;            // Higher = closer to board border
    double reach_from_corner[4];  // Max Manhattan distance from each player's start corner
    double awkwardness;           // Higher for bulky/hard-to-fit shapes (X, F, U, T, O4, P5)
    Bitboard cells;
    Bitboard ortho;
    Bitboard diag;
};

struct PieceDef {
    string name;
    vector<pair<int, int>> cells;
    double awkwardness;
};

// All 21 official Blokus polyominoes
const vector<PieceDef> PIECE_DEFS = {
    // Size 1 (index 0 = monomino)
    {"I1", {{0,0}}, 0.00},
    // Size 2
    {"I2", {{0,0},{0,1}}, 0.05},
    // Size 3
    {"I3", {{0,0},{0,1},{0,2}}, 0.15},
    {"V3", {{0,0},{1,0},{0,1}}, 0.20},
    // Size 4
    {"I4", {{0,0},{0,1},{0,2},{0,3}}, 0.30},
    {"O4", {{0,0},{0,1},{1,0},{1,1}}, 0.75}, // 2x2 block is notably bulky late-game
    {"T4", {{0,0},{0,1},{0,2},{1,1}}, 0.45},
    {"L4", {{0,0},{1,0},{2,0},{2,1}}, 0.35},
    {"Z4", {{0,0},{0,1},{1,1},{1,2}}, 0.50},
    // Size 5 (12 pentominoes)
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
    0 * N + 0,                // P0 (Blue): top-left
    0 * N + (N - 1),          // P1 (Yellow): top-right
    (N - 1) * N + (N - 1),    // P2 (Red): bottom-right
    (N - 1) * N + 0           // P3 (Green): bottom-left
};
constexpr int START_R[4] = {0, 0, N - 1, N - 1};
constexpr int START_C[4] = {0, N - 1, N - 1, 0};

struct EngineData {
    vector<Placement> placements;
    vector<int> placements_at[NUM_CELLS][NUM_PIECES];
    int total_orientations = 0;
    int total_squares = 0;
    Bitboard ortho_neighbors[NUM_CELLS];

    void init() {
        for (int r = 0; r < N; ++r) {
            for (int c = 0; c < N; ++c) {
                int sq = r * N + c;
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
        total_orientations = 0;
        total_squares = 0;

        for (int p = 0; p < NUM_PIECES; ++p) {
            const auto& base = PIECE_DEFS[p].cells;
            total_squares += (int)base.size();

            set<vector<pair<int, int>>> unique_shapes;
            for (int flip = 0; flip < 2; ++flip) {
                for (int rot = 0; rot < 4; ++rot) {
                    vector<pair<int, int>> shape;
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
                        min_r = min(min_r, r);
                        min_c = min(min_c, c);
                    }
                    for (auto& [r, c] : shape) {
                        r -= min_r;
                        c -= min_c;
                    }
                    sort(shape.begin(), shape.end());
                    unique_shapes.insert(shape);
                }
            }

            total_orientations += (int)unique_shapes.size();

            for (const auto& shape : unique_shapes) {
                int max_r = 0, max_c = 0;
                for (auto [r, c] : shape) {
                    max_r = max(max_r, r);
                    max_c = max(max_c, c);
                }
                for (int r0 = 0; r0 + max_r < N; ++r0) {
                    for (int c0 = 0; c0 + max_c < N; ++c0) {
                        Placement pl;
                        pl.id = (int)placements.size();
                        pl.piece_id = (uint8_t)p;
                        pl.size = (uint8_t)shape.size();
                        pl.awkwardness = PIECE_DEFS[p].awkwardness;
                        pl.edge_cells = 0;

                        // Compute exact integer-squared distances for 100% rotation-invariant symmetry
                        double dist_center_sum = 0.0;
                        double dist_edge_sum = 0.0;
                        for (int k = 0; k < 4; ++k) pl.reach_from_corner[k] = 0.0;

                        for (auto [dr, dc] : shape) {
                            int r = r0 + dr, c = c0 + dc;
                            int sq = r * N + c;
                            pl.cells.set(sq);
                            if (r == 0 || r == N - 1 || c == 0 || c == N - 1) pl.edge_cells++;

                            // Use exact integer coordinates (2*r - 19, 2*c - 19) to avoid FP drift across rotations
                            int xr = 2 * r - 19;
                            int xc = 2 * c - 19;
                            dist_center_sum += 0.5 * sqrt((double)(xr * xr + xc * xc));

                            int min_border = min({r, N - 1 - r, c, N - 1 - c});
                            dist_edge_sum += (double)min_border;

                            for (int k = 0; k < 4; ++k) {
                                double md = (double)(abs(r - START_R[k]) + abs(c - START_C[k]));
                                pl.reach_from_corner[k] = max(pl.reach_from_corner[k], md);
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
                                if (nr >= 0 && nr < N && nc >= 0 && nc < N) {
                                    pl.ortho.set(nr * N + nc);
                                }
                            }
                            for (int d = 0; d < 4; ++d) {
                                int nr = r + ddr[d], nc = c + ddc[d];
                                if (nr >= 0 && nr < N && nc >= 0 && nc < N) {
                                    pl.diag.set(nr * N + nc);
                                }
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

EngineData ENGINE;

enum class Strategy {
    RANDOM = 0,
    BIG_FIRST = 1,
    CENTER_RUSH = 2,
    CORNER_BUILDER = 3,
    AGGRESSIVE_BLOCKER = 4,
    EDGE_HUGGER = 5,
    PHASE_TACTICIAN = 6,
    // Ablations / specialized variants
    TACTICIAN_NO_MOBILITY = 7,
    TACTICIAN_NO_BLOCK = 8,
    TACTICIAN_NO_CENTER = 9,
    TACTICIAN_NO_SAVE1 = 10,
    TACTICIAN_NO_QUALITY = 11,
    TACTICIAN_HEAVY_BLOCK = 12,
    PURE_BLOCKER_NOSIZE = 13,
    DUO_SPECIALIST = 14
};

string strategy_name(Strategy s) {
    switch (s) {
        case Strategy::RANDOM: return "Random";
        case Strategy::BIG_FIRST: return "Big-First";
        case Strategy::CENTER_RUSH: return "Center Rush";
        case Strategy::CORNER_BUILDER: return "Corner Builder";
        case Strategy::AGGRESSIVE_BLOCKER: return "Aggressive Blocker";
        case Strategy::EDGE_HUGGER: return "Edge Hugger";
        case Strategy::PHASE_TACTICIAN: return "Phase Tactician";
        case Strategy::TACTICIAN_NO_MOBILITY: return "Tactician (No Mobility)";
        case Strategy::TACTICIAN_NO_BLOCK: return "Tactician (No Blocking)";
        case Strategy::TACTICIAN_NO_CENTER: return "Tactician (No Center)";
        case Strategy::TACTICIAN_NO_SAVE1: return "Tactician (No Save-1x1)";
        case Strategy::TACTICIAN_NO_QUALITY: return "Tactician (No Open-Space)";
        case Strategy::TACTICIAN_HEAVY_BLOCK: return "Tactician (Heavy Block)";
        case Strategy::PURE_BLOCKER_NOSIZE: return "Pure Blocker (No Size)";
        case Strategy::DUO_SPECIALIST: return "2P Zero-Sum Specialist";
    }
    return "Unknown";
}

struct GameState {
    Bitboard occupied;
    Bitboard own_cells[4];
    Bitboard own_ortho[4];
    Bitboard own_diag[4];
    uint32_t remaining_mask[4];
    int remaining_squares[4];
    int turns_played[4];
    int last_piece[4];
    bool passed[4];
    bool two_player_mode = false;

    void reset(bool is_2p = false) {
        occupied = Bitboard{};
        two_player_mode = is_2p;
        for (int p = 0; p < 4; ++p) {
            own_cells[p] = Bitboard{};
            own_ortho[p] = Bitboard{};
            own_diag[p] = Bitboard{};
            remaining_mask[p] = (1U << NUM_PIECES) - 1U;
            remaining_squares[p] = 89;
            turns_played[p] = 0;
            last_piece[p] = -1;
            passed[p] = false;
        }
    }

    inline Bitboard open_corners(int p) const {
        return own_diag[p].and_not(occupied).and_not(own_ortho[p]);
    }

    inline void apply_move(int p, int pl_id) {
        const Placement& pl = ENGINE.placements[pl_id];
        occupied |= pl.cells;
        own_cells[p] |= pl.cells;
        own_ortho[p] |= pl.ortho;
        own_diag[p] |= pl.diag;
        remaining_mask[p] &= ~(1U << pl.piece_id);
        remaining_squares[p] -= pl.size;
        turns_played[p]++;
        last_piece[p] = pl.piece_id;
    }

    int score(int p) const {
        if (remaining_mask[p] == 0) {
            return (last_piece[p] == 0) ? 20 : 15;
        }
        return -remaining_squares[p];
    }
};

struct Simulator {
    vector<int> seen_stamp;
    int cur_stamp = 1;
    vector<int> legal_moves;
    mt19937_64 rng;

    Simulator(uint64_t seed) : seen_stamp(ENGINE.placements.size(), 0), rng(seed) {
        legal_moves.reserve(2048);
    }

    void generate_legal_moves(const GameState& st, int p) {
        legal_moves.clear();
        cur_stamp++;
        if (cur_stamp == 0) {
            fill(seen_stamp.begin(), seen_stamp.end(), 0);
            cur_stamp = 1;
        }

        uint32_t mask = st.remaining_mask[p];
        if (mask == 0) return;

        if (st.turns_played[p] == 0) {
            int sq = START_CORNER[p];
            for (int piece = 0; piece < NUM_PIECES; ++piece) {
                if (!(mask & (1U << piece))) continue;
                for (int pl_id : ENGINE.placements_at[sq][piece]) {
                    const Placement& pl = ENGINE.placements[pl_id];
                    if (!pl.cells.intersects(st.occupied)) {
                        legal_moves.push_back(pl_id);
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
                    const Placement& pl = ENGINE.placements[pl_id];
                    if (!pl.cells.intersects(forbidden)) {
                        legal_moves.push_back(pl_id);
                    }
                }
            }
        });
    }

    // Count how many "quality" (spacious) open corners exist: each corner gets bonus weight
    // based on how many of its 4 orthogonal neighbors are legally playable (not occupied and not own-ortho)
    inline double corner_quality_score(const Bitboard& new_corners, const Bitboard& forbidden) const {
        double q = 0.0;
        new_corners.for_each_bit([&](int sq) {
            int free_adj = ENGINE.ortho_neighbors[sq].and_not(forbidden).popcount();
            // A corner with 0 free neighbors can ONLY fit a 1x1; 2+ free neighbors can fit pentominoes
            q += 0.4 + 0.35 * (double)free_adj;
        });
        return q;
    }

    inline double eval_move(const GameState& st, int p, int pl_id, Strategy strat,
                            const Bitboard opp_corners[4], int cur_own_corner_cnt,
                            double opening_noise_scale) {
        const Placement& pl = ENGINE.placements[pl_id];
        int turn = st.turns_played[p];
        int pieces_left = __builtin_popcount(st.remaining_mask[p]);

        auto compute_opp_block = [&](double& direct_kills, double& choke_hits, bool leader_weight) {
            direct_kills = 0.0;
            choke_hits = 0.0;
            for (int o = 0; o < 4; ++o) {
                if (o == p) continue;
                if (st.two_player_mode && ((o & 1) == (p & 1))) continue;
                if (st.passed[o]) continue;
                int dk = pl.cells.intersect_count(opp_corners[o]);
                int ch = pl.ortho.intersect_count(opp_corners[o]);
                double w = 1.0;
                if (leader_weight) {
                    double lead = (double)(st.remaining_squares[p] - st.remaining_squares[o]);
                    w = 1.0 + max(-0.25, min(0.6, lead * 0.03));
                }
                direct_kills += w * (double)dk;
                choke_hits += w * (double)ch;
            }
        };

        // Optional small opening exploration noise for mirror-match seat testing
        double noise = 0.0;
        if (opening_noise_scale > 0.0 && turn < 4) {
            uniform_real_distribution<double> nd(-opening_noise_scale, opening_noise_scale);
            noise = nd(rng);
        }

        switch (strat) {
            case Strategy::RANDOM:
                return 0.0;

            case Strategy::BIG_FIRST:
                return (double)pl.size * 10.0;

            case Strategy::CENTER_RUSH:
                return (double)pl.size * 10.0 + pl.center_score * 1.5 + noise;

            case Strategy::CORNER_BUILDER: {
                Bitboard new_occ = st.occupied | pl.cells;
                Bitboard new_ortho = st.own_ortho[p] | pl.ortho;
                Bitboard new_diag = st.own_diag[p] | pl.diag;
                int new_c = new_diag.and_not(new_occ).and_not(new_ortho).popcount();
                return (double)pl.size * 10.0 + (double)(new_c - cur_own_corner_cnt) * 3.0 + noise;
            }

            case Strategy::AGGRESSIVE_BLOCKER: {
                double dk = 0.0, ch = 0.0;
                compute_opp_block(dk, ch, false);
                return (double)pl.size * 10.0 + dk * 6.0 + ch * 1.5 + noise;
            }

            case Strategy::PURE_BLOCKER_NOSIZE: {
                double dk = 0.0, ch = 0.0;
                compute_opp_block(dk, ch, false);
                return dk * 10.0 + ch * 2.5 + (double)pl.size * 1.0 + noise;
            }

            case Strategy::EDGE_HUGGER:
                return (double)pl.size * 10.0 + pl.edge_score * 1.5 + (double)pl.edge_cells * 0.8 + noise;

            case Strategy::PHASE_TACTICIAN:
            case Strategy::TACTICIAN_NO_MOBILITY:
            case Strategy::TACTICIAN_NO_BLOCK:
            case Strategy::TACTICIAN_NO_CENTER:
            case Strategy::TACTICIAN_NO_SAVE1:
            case Strategy::TACTICIAN_NO_QUALITY:
            case Strategy::TACTICIAN_HEAVY_BLOCK:
            case Strategy::DUO_SPECIALIST: {
                bool use_mob = (strat != Strategy::TACTICIAN_NO_MOBILITY);
                bool use_block = (strat != Strategy::TACTICIAN_NO_BLOCK);
                bool use_center = (strat != Strategy::TACTICIAN_NO_CENTER);
                bool use_save1 = (strat != Strategy::TACTICIAN_NO_SAVE1);
                bool use_qual = (strat != Strategy::TACTICIAN_NO_QUALITY);
                bool heavy_block = (strat == Strategy::TACTICIAN_HEAVY_BLOCK);
                bool is_duo = (strat == Strategy::DUO_SPECIALIST);

                double val = 0.0;

                // 1. Piece size priority (higher weight in mid/late game to empty hand)
                double size_w = (turn < 8) ? 4.5 : 6.2;
                val += (double)pl.size * size_w;

                // 2. Phase-aware shape selection:
                // Early (turns 0..3): DO NOT force compact X5/F5; let reach/center drive long pieces out!
                // Mid (turns 4..11): Mild bonus to offload bulky/awkward pieces while pockets remain
                if (turn >= 4 && turn < 12) {
                    val += pl.awkwardness * 1.0;
                }

                // 3. Save the 1x1 monomino for last (+5 bonus + emergency bridge)
                if (use_save1 && pl.piece_id == 0 && pieces_left > 1) {
                    val -= 8.0;
                }

                // 4. Own mobility & open-space corner quality
                if (use_mob) {
                    Bitboard new_occ = st.occupied | pl.cells;
                    Bitboard new_ortho = st.own_ortho[p] | pl.ortho;
                    Bitboard new_diag = st.own_diag[p] | pl.diag;
                    Bitboard new_forbidden = new_occ | new_ortho;
                    Bitboard new_corners = new_diag.and_not(new_forbidden);
                    int new_c = new_corners.popcount();

                    double mob_w = (turn < 6) ? 2.4 : (turn < 13 ? 2.0 : 1.0);
                    if (use_qual) {
                        double q = corner_quality_score(new_corners, new_forbidden);
                        val += q * (mob_w * 0.85);
                    } else {
                        val += (double)(new_c - cur_own_corner_cnt) * mob_w;
                    }
                    if (pieces_left > 4 && new_c <= 1) {
                        val -= 4.5;
                    }
                }

                // 5. Early diagonal sprint toward center & away from edges
                if (use_center) {
                    if (turn < 5) {
                        val += pl.center_score * 1.15 + pl.reach_from_corner[p] * 0.55;
                        val -= (double)pl.edge_cells * 0.55;
                    } else if (turn < 11) {
                        val += pl.center_score * 0.30;
                    }
                }

                // 6. Opportunistic opponent blocking (gentle in 4P to avoid crab-bucket, strong in 2P)
                if (use_block) {
                    double dk = 0.0, ch = 0.0;
                    compute_opp_block(dk, ch, true);
                    double scale = heavy_block ? 2.5 : (is_duo ? 1.8 : 0.75);
                    double dk_w = (turn < 4 ? 0.8 : 1.9) * scale;
                    double ch_w = (turn < 4 ? 0.2 : 0.5) * scale;
                    val += dk * dk_w + ch * ch_w;

                    if (st.two_player_mode) {
                        int mate = p ^ 2;
                        int mate_kill = pl.cells.intersect_count(opp_corners[mate]);
                        int mate_choke = pl.ortho.intersect_count(opp_corners[mate]);
                        double mate_pen = is_duo ? 4.5 : 2.5;
                        val -= (double)mate_kill * mate_pen + (double)mate_choke * 0.8;
                    }
                }

                return val + noise;
            }
        }
        return 0.0;
    }

    int choose_move(const GameState& st, int p, Strategy strat, double opening_noise_scale = 0.0) {
        generate_legal_moves(st, p);
        if (legal_moves.empty()) return -1;
        if (legal_moves.size() == 1) return legal_moves[0];

        if (strat == Strategy::RANDOM) {
            uniform_int_distribution<size_t> dist(0, legal_moves.size() - 1);
            return legal_moves[dist(rng)];
        }

        Bitboard opp_corners[4];
        for (int k = 0; k < 4; ++k) opp_corners[k] = st.open_corners(k);
        int cur_own_c = opp_corners[p].popcount();

        // Exact reservoir tie-breaking within 1e-9: 100% immune to board-iteration-order bias!
        int best_move = legal_moves[0];
        double best_val = -1e18;
        int tie_count = 0;

        for (int pl_id : legal_moves) {
            double v = eval_move(st, p, pl_id, strat, opp_corners, cur_own_c, opening_noise_scale);
            if (v > best_val + 1e-9) {
                best_val = v;
                best_move = pl_id;
                tie_count = 1;
            } else if (fabs(v - best_val) <= 1e-9) {
                tie_count++;
                uniform_int_distribution<int> pick(0, tie_count - 1);
                if (pick(rng) == 0) {
                    best_move = pl_id;
                }
            }
        }
        return best_move;
    }

    struct GameResult {
        int scores[4];
        int rem_squares[4];
        int pieces_placed[4];
        bool full_clear[4];
        bool mono_bonus[4];
        double win_share[4];
        double team_win_share[2];
        int team_scores[2];
    };

    GameResult play_game(const array<Strategy, 4>& strats, bool is_2p = false,
                         double opening_noise = 0.0) {
        GameState st;
        st.reset(is_2p);

        int active = 4;
        int cur = 0;
        while (active > 0) {
            if (!st.passed[cur]) {
                int mv = choose_move(st, cur, strats[cur], opening_noise);
                if (mv == -1) {
                    st.passed[cur] = true;
                    active--;
                } else {
                    st.apply_move(cur, mv);
                    if (st.remaining_mask[cur] == 0) {
                        st.passed[cur] = true;
                        active--;
                    }
                }
            }
            cur = (cur + 1) & 3;
        }

        GameResult res{};
        int best_score = -1000;
        for (int p = 0; p < 4; ++p) {
            res.scores[p] = st.score(p);
            res.rem_squares[p] = st.remaining_squares[p];
            res.pieces_placed[p] = NUM_PIECES - __builtin_popcount(st.remaining_mask[p]);
            res.full_clear[p] = (st.remaining_mask[p] == 0);
            res.mono_bonus[p] = (st.remaining_mask[p] == 0 && st.last_piece[p] == 0);
            best_score = max(best_score, res.scores[p]);
        }
        int winners = 0;
        for (int p = 0; p < 4; ++p) if (res.scores[p] == best_score) winners++;
        for (int p = 0; p < 4; ++p) {
            res.win_share[p] = (res.scores[p] == best_score) ? (1.0 / winners) : 0.0;
        }

        res.team_scores[0] = res.scores[0] + res.scores[2];
        res.team_scores[1] = res.scores[1] + res.scores[3];
        if (res.team_scores[0] > res.team_scores[1]) {
            res.team_win_share[0] = 1.0; res.team_win_share[1] = 0.0;
        } else if (res.team_scores[1] > res.team_scores[0]) {
            res.team_win_share[0] = 0.0; res.team_win_share[1] = 1.0;
        } else {
            res.team_win_share[0] = 0.5; res.team_win_share[1] = 0.5;
        }
        return res;
    }
};

struct Stats {
    int games = 0;
    double wins = 0.0;
    double score_sum = 0.0;
    double rem_sq_sum = 0.0;
    double pieces_sum = 0.0;
    int full_clears = 0;
    int mono_bonuses = 0;

    void add(int sc, int rem, int pcs, bool fc, bool mb, double w) {
        games++;
        wins += w;
        score_sum += sc;
        rem_sq_sum += rem;
        pieces_sum += pcs;
        if (fc) full_clears++;
        if (mb) mono_bonuses++;
    }

    double win_rate() const { return games ? (100.0 * wins / games) : 0.0; }
    double avg_score() const { return games ? (score_sum / games) : 0.0; }
    double avg_rem() const { return games ? (rem_sq_sum / games) : 0.0; }
    double avg_pcs() const { return games ? (pieces_sum / games) : 0.0; }
    double clear_rate() const { return games ? (100.0 * full_clears / games) : 0.0; }
    double mono_rate() const { return games ? (100.0 * mono_bonuses / games) : 0.0; }
};

void run_verification() {
    assert(ENGINE.total_squares == 89);
    assert(ENGINE.total_orientations == 91);
    cout << "[VERIFY] 21 polyominoes = " << ENGINE.total_squares << " squares, "
         << ENGINE.total_orientations << " unique orientations, "
         << ENGINE.placements.size() << " board placements.\n";

    // Verify full game invariants
    Simulator sim(42);
    GameState st;
    st.reset(false);
    int cur = 0, active = 4, moves = 0;
    while (active > 0) {
        if (!st.passed[cur]) {
            int mv = sim.choose_move(st, cur, Strategy::PHASE_TACTICIAN);
            if (mv == -1) { st.passed[cur] = true; active--; }
            else {
                const Placement& pl = ENGINE.placements[mv];
                assert(st.remaining_mask[cur] & (1U << pl.piece_id));
                assert(!pl.cells.intersects(st.occupied));
                if (st.turns_played[cur] == 0) assert(pl.cells.get(START_CORNER[cur]));
                else {
                    assert(!pl.cells.intersects(st.own_ortho[cur]));
                    assert(pl.cells.intersects(st.own_diag[cur]));
                }
                st.apply_move(cur, mv);
                moves++;
                if (st.remaining_mask[cur] == 0) { st.passed[cur] = true; active--; }
            }
        }
        cur = (cur + 1) & 3;
    }
    cout << "[VERIFY] Full game rule invariants passed (" << moves << " moves).\n\n";
}

int main() {
    ENGINE.init();
    run_verification();

    Simulator sim(20261230ULL);

    // =========================================================================
    // EXPERIMENT 1: Balanced 4-Player Tournament (7 Core Strategies)
    // All C(7,4) = 35 subsets x 24 seat permutations x 2 reps = 1,680 games
    // Each strategy plays 960 games (240 per seat)
    // =========================================================================
    vector<Strategy> core = {
        Strategy::RANDOM,
        Strategy::BIG_FIRST,
        Strategy::CENTER_RUSH,
        Strategy::CORNER_BUILDER,
        Strategy::AGGRESSIVE_BLOCKER,
        Strategy::EDGE_HUGGER,
        Strategy::PHASE_TACTICIAN
    };

    array<Stats, 7> exp1_stats;
    int exp1_games = 0;
    const int REPS = 2;

    for (int a = 0; a < 7; ++a)
    for (int b = a + 1; b < 7; ++b)
    for (int c = b + 1; c < 7; ++c)
    for (int d = c + 1; d < 7; ++d) {
        array<int, 4> perm = {a, b, c, d};
        do {
            array<Strategy, 4> pod = {core[perm[0]], core[perm[1]], core[perm[2]], core[perm[3]]};
            for (int r = 0; r < REPS; ++r) {
                auto res = sim.play_game(pod, false, 0.0);
                exp1_games++;
                for (int s = 0; s < 4; ++s) {
                    exp1_stats[perm[s]].add(res.scores[s], res.rem_squares[s], res.pieces_placed[s],
                                            res.full_clear[s], res.mono_bonus[s], res.win_share[s]);
                }
            }
        } while (next_permutation(perm.begin(), perm.end()));
    }

    cout << "=== EXPERIMENT 1: BALANCED 4-PLAYER TOURNAMENT (" << exp1_games << " games, 960/strategy) ===\n";
    cout << left << setw(22) << "Strategy"
         << right << setw(9) << "Win%"
         << setw(11) << "AvgScore"
         << setw(10) << "RemSq"
         << setw(10) << "PcsPlcd"
         << setw(10) << "Clear%"
         << setw(10) << "1x1Bon%" << "\n";
    cout << string(82, '-') << "\n";

    vector<int> order = {0, 1, 2, 3, 4, 5, 6};
    sort(order.begin(), order.end(), [&](int i, int j) {
        return exp1_stats[i].win_rate() > exp1_stats[j].win_rate();
    });
    for (int idx : order) {
        const auto& st = exp1_stats[idx];
        cout << left << setw(22) << strategy_name(core[idx])
             << right << fixed << setprecision(1)
             << setw(8) << st.win_rate() << "%"
             << setw(11) << st.avg_score()
             << setw(10) << st.avg_rem()
             << setw(10) << st.avg_pcs()
             << setw(9) << st.clear_rate() << "%"
             << setw(9) << st.mono_rate() << "%\n";
    }
    cout << "\n";

    // =========================================================================
    // EXPERIMENT 2: 1-vs-3 Invasion Tests (240 games each, 60 per seat)
    // =========================================================================
    cout << "=== EXPERIMENT 2: 1-vs-3 INVASION TESTS (240 games each, balanced seats) ===\n";
    vector<pair<Strategy, Strategy>> invasions = {
        {Strategy::PHASE_TACTICIAN, Strategy::BIG_FIRST},
        {Strategy::PHASE_TACTICIAN, Strategy::CENTER_RUSH},
        {Strategy::PHASE_TACTICIAN, Strategy::CORNER_BUILDER},
        {Strategy::PHASE_TACTICIAN, Strategy::AGGRESSIVE_BLOCKER},
        {Strategy::CORNER_BUILDER, Strategy::CENTER_RUSH},
        {Strategy::CORNER_BUILDER, Strategy::AGGRESSIVE_BLOCKER},
        {Strategy::AGGRESSIVE_BLOCKER, Strategy::CORNER_BUILDER},
        {Strategy::AGGRESSIVE_BLOCKER, Strategy::CENTER_RUSH},
        {Strategy::CENTER_RUSH, Strategy::BIG_FIRST},
        {Strategy::EDGE_HUGGER, Strategy::BIG_FIRST},
        {Strategy::PURE_BLOCKER_NOSIZE, Strategy::BIG_FIRST},
    };
    cout << left << setw(46) << "Matchup (1 Invader vs 3 Defenders)"
         << right << setw(10) << "InvWin%"
         << setw(11) << "InvScore"
         << setw(11) << "DefScore" << "\n";
    cout << string(78, '-') << "\n";

    for (auto [inv, def] : invasions) {
        Stats inv_st, def_st;
        for (int seat = 0; seat < 4; ++seat) {
            array<Strategy, 4> pod = {def, def, def, def};
            pod[seat] = inv;
            for (int g = 0; g < 60; ++g) {
                auto res = sim.play_game(pod, false, 0.25);
                inv_st.add(res.scores[seat], res.rem_squares[seat], res.pieces_placed[seat],
                           res.full_clear[seat], res.mono_bonus[seat], res.win_share[seat]);
                for (int o = 0; o < 4; ++o) {
                    if (o == seat) continue;
                    def_st.add(res.scores[o], res.rem_squares[o], res.pieces_placed[o],
                               res.full_clear[o], res.mono_bonus[o], res.win_share[o]);
                }
            }
        }
        string label = strategy_name(inv) + " vs 3x " + strategy_name(def);
        cout << left << setw(46) << label
             << right << fixed << setprecision(1)
             << setw(9) << inv_st.win_rate() << "%"
             << setw(11) << inv_st.avg_score()
             << setw(11) << def_st.avg_score() << "\n";
    }
    cout << "\n";

    // =========================================================================
    // EXPERIMENT 3: 2-Player Classic Blokus (2 colors each, 300 games/pair)
    // =========================================================================
    cout << "=== EXPERIMENT 3: 2-PLAYER CLASSIC BLOKUS (2 colors each, 300 games/pair, swapped seats) ===\n";
    vector<pair<Strategy, Strategy>> head2head = {
        {Strategy::PHASE_TACTICIAN, Strategy::CORNER_BUILDER},
        {Strategy::PHASE_TACTICIAN, Strategy::AGGRESSIVE_BLOCKER},
        {Strategy::PHASE_TACTICIAN, Strategy::CENTER_RUSH},
        {Strategy::DUO_SPECIALIST, Strategy::PHASE_TACTICIAN},
        {Strategy::AGGRESSIVE_BLOCKER, Strategy::CORNER_BUILDER},
        {Strategy::AGGRESSIVE_BLOCKER, Strategy::CENTER_RUSH},
        {Strategy::CORNER_BUILDER, Strategy::CENTER_RUSH},
        {Strategy::CENTER_RUSH, Strategy::EDGE_HUGGER},
    };
    cout << left << setw(46) << "2P Matchup (Team A vs Team B)"
         << right << setw(10) << "A Win%"
         << setw(11) << "A Score"
         << setw(11) << "B Score" << "\n";
    cout << string(78, '-') << "\n";

    for (auto [sA, sB] : head2head) {
        double a_wins = 0.0, a_sc = 0.0, b_sc = 0.0;
        int games = 300;
        for (int g = 0; g < games; ++g) {
            bool swap_seats = (g % 2 == 1);
            array<Strategy, 4> pod = swap_seats
                ? array<Strategy, 4>{sB, sA, sB, sA}
                : array<Strategy, 4>{sA, sB, sA, sB};
            auto res = sim.play_game(pod, true, 0.25);
            int idxA = swap_seats ? 1 : 0;
            int idxB = 1 - idxA;
            a_wins += res.team_win_share[idxA];
            a_sc += res.team_scores[idxA];
            b_sc += res.team_scores[idxB];
        }
        string label = strategy_name(sA) + " vs " + strategy_name(sB);
        cout << left << setw(46) << label
             << right << fixed << setprecision(1)
             << setw(9) << (100.0 * a_wins / games) << "%"
             << setw(11) << (a_sc / games)
             << setw(11) << (b_sc / games) << "\n";
    }
    cout << "\n";

    // =========================================================================
    // EXPERIMENT 4: Ablation Study (1 Variant vs 3x Full Phase Tactician, 400 games each)
    // Uses mild opening variety (0.4) so we test across 400 diverse board geometries!
    // =========================================================================
    cout << "=== EXPERIMENT 4: ABLATION STUDY (1 Variant vs 3x Full Phase Tactician, 400 games each) ===\n";
    cout << "(Control baseline = 25.0%)\n";
    vector<Strategy> ablations = {
        Strategy::PHASE_TACTICIAN,
        Strategy::TACTICIAN_NO_MOBILITY,
        Strategy::TACTICIAN_NO_QUALITY,
        Strategy::TACTICIAN_NO_CENTER,
        Strategy::TACTICIAN_NO_BLOCK,
        Strategy::TACTICIAN_HEAVY_BLOCK,
        Strategy::TACTICIAN_NO_SAVE1
    };
    cout << left << setw(30) << "Tested Variant"
         << right << setw(10) << "Win%"
         << setw(11) << "VarScore"
         << setw(11) << "FullScore"
         << setw(10) << "Clear%"
         << setw(10) << "1x1Bon%" << "\n";
    cout << string(82, '-') << "\n";

    for (Strategy v : ablations) {
        Stats var_st, full_st;
        for (int seat = 0; seat < 4; ++seat) {
            array<Strategy, 4> pod = {
                Strategy::PHASE_TACTICIAN, Strategy::PHASE_TACTICIAN,
                Strategy::PHASE_TACTICIAN, Strategy::PHASE_TACTICIAN
            };
            pod[seat] = v;
            for (int g = 0; g < 100; ++g) {
                auto res = sim.play_game(pod, false, 0.45);
                var_st.add(res.scores[seat], res.rem_squares[seat], res.pieces_placed[seat],
                           res.full_clear[seat], res.mono_bonus[seat], res.win_share[seat]);
                for (int o = 0; o < 4; ++o) {
                    if (o == seat) continue;
                    full_st.add(res.scores[o], res.rem_squares[o], res.pieces_placed[o],
                                res.full_clear[o], res.mono_bonus[o], res.win_share[o]);
                }
            }
        }
        cout << left << setw(30) << strategy_name(v)
             << right << fixed << setprecision(1)
             << setw(9) << var_st.win_rate() << "%"
             << setw(11) << var_st.avg_score()
             << setw(11) << full_st.avg_score()
             << setw(9) << var_st.clear_rate() << "%"
             << setw(9) << var_st.mono_rate() << "%\n";
    }
    cout << "\n";

    // =========================================================================
    // EXPERIMENT 5: True Seat-Order Advantage (600 games per mirror with diverse openings)
    // =========================================================================
    cout << "=== EXPERIMENT 5: SEAT-ORDER ADVANTAGE (600 mirror games per strategy) ===\n";
    vector<pair<Strategy, double>> mirrors = {
        {Strategy::RANDOM, 0.0},
        {Strategy::BIG_FIRST, 0.0},
        {Strategy::CENTER_RUSH, 0.45},
        {Strategy::CORNER_BUILDER, 0.45},
        {Strategy::PHASE_TACTICIAN, 0.65}
    };
    cout << left << setw(20) << "Strategy"
         << right << setw(13) << "Seat 1 (Blue)"
         << setw(15) << "Seat 2 (Yel)"
         << setw(14) << "Seat 3 (Red)"
         << setw(15) << "Seat 4 (Grn)" << "\n";
    cout << string(77, '-') << "\n";

    for (auto [s, noise] : mirrors) {
        array<Stats, 4> sst;
        array<Strategy, 4> pod = {s, s, s, s};
        for (int g = 0; g < 600; ++g) {
            auto res = sim.play_game(pod, false, noise);
            for (int seat = 0; seat < 4; ++seat) {
                sst[seat].add(res.scores[seat], res.rem_squares[seat], res.pieces_placed[seat],
                              res.full_clear[seat], res.mono_bonus[seat], res.win_share[seat]);
            }
        }
        cout << left << setw(20) << strategy_name(s);
        for (int seat = 0; seat < 4; ++seat) {
            cout << right << fixed << setprecision(1)
                 << setw(7) << sst[seat].win_rate() << "%(" << setw(5) << sst[seat].avg_score() << ")";
        }
        cout << "\n";
    }

    return 0;
}
