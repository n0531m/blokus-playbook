#pragma once

#include "blokus_engine.hpp"
#include <cmath>
#include <fstream>
#include <memory>
#include <sstream>

namespace blokus {

constexpr int ACTION_FEAT_DIM = 42;
constexpr int POLICY_HIDDEN = 48;

constexpr int STATE_FEAT_DIM = 28;
constexpr int VALUE_HIDDEN = 48;

struct TurnContext {
    Bitboard corners[4];
    Bitboard opp_union_corners;
    int corner_cnt[4];
    int leader_idx = -1;
    int opp_best_rem_sq = 89;
    double opp_avg_rem_sq = 89.0;
    double opp_avg_corners = 0.0;
    int active_opps = 0;
};

inline bool is_teammate(const GameState& st, int p, int o) {
    return st.two_player_mode && (o == (p ^ 2));
}

inline TurnContext build_turn_context(const GameState& st, int p) {
    TurnContext ctx;
    ctx.opp_union_corners = Bitboard{};
    ctx.leader_idx = -1;
    ctx.opp_best_rem_sq = 1000;
    double rem_sum = 0.0;
    double corn_sum = 0.0;
    int opp_total = 0;
    ctx.active_opps = 0;

    for (int k = 0; k < 4; ++k) {
        ctx.corners[k] = st.open_corners(k);
        ctx.corner_cnt[k] = ctx.corners[k].popcount();
        if (k == p || is_teammate(st, p, k)) continue;
        opp_total++;
        rem_sum += st.remaining_squares[k];
        if (st.remaining_squares[k] < ctx.opp_best_rem_sq) {
            ctx.opp_best_rem_sq = st.remaining_squares[k];
            ctx.leader_idx = k;
        }
        if (!st.passed[k]) {
            ctx.opp_union_corners |= ctx.corners[k];
            corn_sum += ctx.corner_cnt[k];
            ctx.active_opps++;
        }
    }
    ctx.opp_avg_rem_sq = opp_total ? (rem_sum / (double)opp_total) : 89.0;
    ctx.opp_avg_corners = ctx.active_opps ? (corn_sum / (double)ctx.active_opps) : 0.0;
    return ctx;
}

// Fast 3-layer multi-source Blokus-legal Voronoi BFS using bitboard dilation
inline std::pair<double, double> compute_voronoi_stats(
    const GameState& st, int p,
    const Bitboard& occ, const Bitboard& ortho_p, const Bitboard& corners_p,
    const Bitboard all_corners[4], int active_opps,
    const Bitboard* removed_cells = nullptr) {

    Bitboard front[4];
    Bitboard claimed[4];
    Bitboard ortho_mask[4];
    bool active[4] = {false, false, false, false};

    for (int k = 0; k < 4; ++k) {
        if (k == p) {
            front[k] = corners_p;
            claimed[k] = corners_p;
            ortho_mask[k] = ortho_p;
            active[k] = corners_p.any();
        } else if (!st.passed[k] && !is_teammate(st, p, k)) {
            Bitboard c = removed_cells ? all_corners[k].and_not(*removed_cells) : all_corners[k];
            front[k] = c;
            claimed[k] = c;
            ortho_mask[k] = st.own_ortho[k];
            active[k] = c.any();
        }
    }

    Bitboard visited = occ | front[0] | front[1] | front[2] | front[3];

    for (int step = 0; step < 3; ++step) {
        Bitboard nf[4];
        for (int k = 0; k < 4; ++k) {
            if (!active[k]) continue;
            nf[k] = ENGINE.dilate_ortho(front[k]).and_not(visited).and_not(ortho_mask[k]);
        }
        Bitboard step_union = nf[0] | nf[1] | nf[2] | nf[3];
        if (!step_union.any()) break;

        for (int k = 0; k < 4; ++k) {
            if (!active[k]) continue;
            Bitboard others;
            for (int j = 0; j < 4; ++j) {
                if (j != k) others |= nf[j];
            }
            claimed[k] |= nf[k].and_not(others);
            front[k] = nf[k];
        }
        visited |= step_union;
    }

    int own_vor = claimed[p].popcount();
    int opp_vor_sum = 0;
    for (int k = 0; k < 4; ++k) {
        if (k == p || is_teammate(st, p, k)) continue;
        opp_vor_sum += claimed[k].popcount();
    }
    int total_vor = own_vor + opp_vor_sum;
    double ratio = (total_vor > 0) ? ((double)own_vor / (double)total_vor) : 0.25;
    double opp_avg = active_opps > 0 ? ((double)opp_vor_sum / (double)active_opps) : 0.0;
    double margin = ((double)own_vor - opp_avg) / 40.0;
    return {ratio, margin};
}

inline void extract_action_features(const GameState& st, int p, int pl_id,
                                    const TurnContext& ctx, double out[ACTION_FEAT_DIM]) {
    const Placement& pl = ENGINE.placements[pl_id];
    uint32_t new_mask = st.remaining_mask[p] & ~(1U << pl.piece_id);
    int pieces_left = __builtin_popcount(new_mask);
    int new_rem_sq = st.remaining_squares[p] - pl.size;

    // Game phase & progress
    out[0] = (double)st.turns_played[p] / 21.0;
    out[1] = (double)(st.occupied_count + pl.size) / 400.0;
    out[2] = (double)pieces_left / 21.0;
    out[3] = (double)new_rem_sq / 89.0;

    // Move / piece characteristics (using inferred physical start corner!)
    out[4] = (double)pl.size / 5.0;
    out[5] = pl.center_score / 13.5;
    out[6] = pl.reach_from_corner[st.start_corner_idx[p]] / 38.0;
    out[7] = (double)pl.edge_cells / 5.0;
    out[8] = (pl.piece_id == PC_I1) ? 1.0 : 0.0;
    out[9] = (pl.piece_id == PC_O4) ? 1.0 : 0.0;
    out[10] = (pl.piece_id == PC_I3 || pl.piece_id == PC_I4 || pl.piece_id == PC_I5) ? 1.0 : 0.0;

    // Remaining hand shape indicators
    out[11] = (new_mask & (1U << PC_O4)) ? 1.0 : 0.0;
    out[12] = (new_mask & (1U << PC_I4)) ? 1.0 : 0.0;
    out[13] = (new_mask & (1U << PC_I5)) ? 1.0 : 0.0;
    out[14] = (((new_mask & (1U << PC_U5)) ? 1 : 0) + ((new_mask & (1U << PC_V5)) ? 1 : 0)) * 0.5;
    out[15] = (((new_mask & (1U << PC_X5)) ? 1 : 0) + ((new_mask & (1U << PC_F5)) ? 1 : 0)) * 0.5;
    out[16] = (new_mask & (1U << PC_I1)) ? 1.0 : 0.0;
    uint32_t pent_mask = new_mask >> PC_I5;
    out[17] = (double)__builtin_popcount(pent_mask) / 12.0;

    // Own frontier & mobility after move
    Bitboard new_occ = st.occupied | pl.cells;
    Bitboard new_ortho = st.own_ortho[p] | pl.ortho;
    Bitboard new_diag = st.own_diag[p] | pl.diag;
    Bitboard new_forb = new_occ | new_ortho;
    Bitboard new_corners = new_diag.and_not(new_forb);

    int new_c = 0;
    int ge2 = 0, ge3 = 0, eq0 = 0;
    int min_r = 20, max_r = -1, min_c = 20, max_c = -1;
    double center_sum = 0.0;
    Bitboard expand_cells{};

    new_corners.for_each_bit([&](int sq) {
        new_c++;
        int r = sq / N, c = sq % N;
        if (r < min_r) min_r = r;
        if (r > max_r) max_r = r;
        if (c < min_c) min_c = c;
        if (c > max_c) max_c = c;
        center_sum += ENGINE.cell_center_score[sq];
        Bitboard free_n = ENGINE.ortho_neighbors[sq].and_not(new_forb);
        expand_cells |= free_n;
        int deg = free_n.popcount();
        if (deg >= 2) ge2++;
        if (deg >= 3) ge3++;
        if (deg == 0) eq0++;
    });

    out[18] = (double)new_c / 20.0;
    out[19] = (double)(new_c - ctx.corner_cnt[p]) / 6.0;
    out[20] = (double)ge2 / 15.0;
    out[21] = (double)ge3 / 10.0;
    out[22] = (double)eq0 / 10.0;
    out[23] = (new_c <= 1 && pieces_left > 2) ? 1.0 : 0.0;
    out[24] = (new_c >= 2) ? (double)((max_r - min_r) + (max_c - min_c)) / 38.0 : 0.0;

    // Territory / open-space control
    out[25] = (new_c > 0) ? (center_sum / (new_c * 13.5)) : 0.0;
    out[26] = (double)expand_cells.popcount() / 40.0;
    int contested = new_corners.intersect_count(ctx.opp_union_corners);
    out[27] = (double)(new_c - contested) / 15.0;
    out[28] = (double)contested / 10.0;

    // Opponent interaction & blocking (excludes teammate in 2P mode)
    int dk = 0, ch = 0, ldk = 0, lch = 0;
    for (int o = 0; o < 4; ++o) {
        if (o == p || is_teammate(st, p, o) || st.passed[o]) continue;
        int d = pl.cells.intersect_count(ctx.corners[o]);
        int h = pl.ortho.intersect_count(ctx.corners[o]);
        dk += d;
        ch += h;
        if (o == ctx.leader_idx) {
            ldk = d;
            lch = h;
        }
    }
    out[29] = (double)dk / 4.0;
    out[30] = (double)ch / 6.0;
    out[31] = (double)ldk / 3.0;
    out[32] = (double)lch / 4.0;
    out[33] = (double)ctx.active_opps / 3.0;
    out[34] = ctx.opp_avg_corners / 20.0;

    // Relative standings & clear bonus
    out[35] = (double)(ctx.opp_best_rem_sq - new_rem_sq) / 40.0;
    out[36] = (ctx.opp_avg_rem_sq - (double)new_rem_sq) / 40.0;
    out[37] = (pieces_left == 0) ? ((pl.piece_id == PC_I1) ? 1.0 : 0.75) : 0.0;

    // V2 spatial features: pocket survival + 3-step Blokus-legal Voronoi territory
    Bitboard legal_empty = ENGINE.board_mask.and_not(new_forb);
    out[38] = ENGINE.has_2x2_pocket(legal_empty, new_corners) ? 1.0 : 0.0;
    out[39] = ENGINE.has_1x4_lane(legal_empty, new_corners) ? 1.0 : 0.0;
    auto [vor_ratio, vor_margin] = compute_voronoi_stats(
        st, p, new_occ, new_ortho, new_corners, ctx.corners, ctx.active_opps, &pl.cells);
    out[40] = vor_ratio;
    out[41] = vor_margin;
}

inline void extract_state_features(const GameState& st, int p,
                                   const Bitboard all_corners[4], const int all_cnt[4],
                                   double out[STATE_FEAT_DIM]) {
    uint32_t mask = st.remaining_mask[p];
    int pieces_left = __builtin_popcount(mask);

    Bitboard forb = st.occupied | st.own_ortho[p];
    Bitboard opp_union{};
    int best_opp_rem = 1000;
    double opp_rem_sum = 0.0;
    double opp_corn_sum = 0.0;
    int opp_total = 0;
    int active_opps = 0;

    for (int o = 0; o < 4; ++o) {
        if (o == p || is_teammate(st, p, o)) continue;
        opp_total++;
        opp_rem_sum += st.remaining_squares[o];
        if (st.remaining_squares[o] < best_opp_rem) best_opp_rem = st.remaining_squares[o];
        if (!st.passed[o]) {
            opp_union |= all_corners[o];
            opp_corn_sum += all_cnt[o];
            active_opps++;
        }
    }
    double avg_opp_rem = opp_total ? (opp_rem_sum / (double)opp_total) : 89.0;
    double avg_opp_corn = active_opps ? (opp_corn_sum / (double)active_opps) : 0.0;

    int own_c = 0, ge2 = 0, ge3 = 0, eq0 = 0;
    int min_r = 20, max_r = -1, min_c = 20, max_c = -1;
    double center_sum = 0.0;
    Bitboard expand_cells{};

    if (!st.passed[p]) {
        all_corners[p].for_each_bit([&](int sq) {
            own_c++;
            int r = sq / N, c = sq % N;
            if (r < min_r) min_r = r;
            if (r > max_r) max_r = r;
            if (c < min_c) min_c = c;
            if (c > max_c) max_c = c;
            center_sum += ENGINE.cell_center_score[sq];
            Bitboard free_n = ENGINE.ortho_neighbors[sq].and_not(forb);
            expand_cells |= free_n;
            int deg = free_n.popcount();
            if (deg >= 2) ge2++;
            if (deg >= 3) ge3++;
            if (deg == 0) eq0++;
        });
    }

    int contested = st.passed[p] ? 0 : all_corners[p].intersect_count(opp_union);

    out[0] = (double)st.turns_played[p] / 21.0;
    out[1] = (double)st.occupied_count / 400.0;
    out[2] = (double)pieces_left / 21.0;
    out[3] = (double)st.remaining_squares[p] / 89.0;
    out[4] = st.passed[p] ? 1.0 : 0.0;
    out[5] = (double)own_c / 20.0;
    out[6] = (double)ge2 / 15.0;
    out[7] = (double)ge3 / 10.0;
    out[8] = (double)eq0 / 10.0;
    out[9] = (double)(own_c - contested) / 15.0;
    out[10] = (own_c >= 2) ? (double)((max_r - min_r) + (max_c - min_c)) / 38.0 : 0.0;
    out[11] = (own_c > 0) ? (center_sum / (own_c * 13.5)) : 0.0;
    out[12] = (double)expand_cells.popcount() / 40.0;
    out[13] = (mask & (1U << PC_O4)) ? 1.0 : 0.0;
    out[14] = (mask & (1U << PC_I4)) ? 1.0 : 0.0;
    out[15] = (mask & (1U << PC_I5)) ? 1.0 : 0.0;
    out[16] = (((mask & (1U << PC_U5)) ? 1 : 0) + ((mask & (1U << PC_V5)) ? 1 : 0)) * 0.5;
    out[17] = (((mask & (1U << PC_X5)) ? 1 : 0) + ((mask & (1U << PC_F5)) ? 1 : 0)) * 0.5;
    out[18] = (mask & (1U << PC_I1)) ? 1.0 : 0.0;
    out[19] = (double)__builtin_popcount(mask >> PC_I5) / 12.0;
    out[20] = (double)(best_opp_rem - st.remaining_squares[p]) / 40.0;
    out[21] = (avg_opp_rem - (double)st.remaining_squares[p]) / 40.0;
    out[22] = ((double)own_c - avg_opp_corn) / 15.0;
    out[23] = (double)active_opps / 3.0;

    // V2 spatial features
    Bitboard legal_empty = ENGINE.board_mask.and_not(forb);
    Bitboard own_c_bb = st.passed[p] ? Bitboard{} : all_corners[p];
    out[24] = (!st.passed[p] && ENGINE.has_2x2_pocket(legal_empty, own_c_bb)) ? 1.0 : 0.0;
    out[25] = (!st.passed[p] && ENGINE.has_1x4_lane(legal_empty, own_c_bb)) ? 1.0 : 0.0;
    auto [vor_ratio, vor_margin] = compute_voronoi_stats(
        st, p, st.occupied, st.own_ortho[p], own_c_bb, all_corners, active_opps, nullptr);
    out[26] = vor_ratio;
    out[27] = vor_margin;
}

// Residual MLP for Action Policy: z = w_lin^T x + w2^T tanh(W1 x + b1)
struct PolicyNet {
    static constexpr int IN = ACTION_FEAT_DIM;
    static constexpr int HID = POLICY_HIDDEN;
    static constexpr int NUM_PARAMS = HID * IN + HID + HID + IN;

    std::vector<double> params; // Layout: W1[HID*IN], b1[HID], w2[HID], w_lin[IN]

    PolicyNet() : params(NUM_PARAMS, 0.0) {}

    void init_random(std::mt19937_64& rng) {
        double scale1 = std::sqrt(1.0 / IN);
        double scale2 = std::sqrt(1.0 / HID) * 0.25;
        std::normal_distribution<double> n1(0.0, scale1);
        std::normal_distribution<double> n2(0.0, scale2);
        std::normal_distribution<double> nlin(0.0, 0.05);

        int idx = 0;
        for (int j = 0; j < HID * IN; ++j) params[idx++] = n1(rng);
        for (int j = 0; j < HID; ++j) params[idx++] = 0.0;
        for (int j = 0; j < HID; ++j) params[idx++] = n2(rng);
        for (int j = 0; j < IN; ++j) params[idx++] = nlin(rng);
    }

    inline double forward(const double x[IN], double h_out[HID]) const {
        const double* W1 = params.data();
        const double* b1 = W1 + HID * IN;
        const double* w2 = b1 + HID;
        const double* wlin = w2 + HID;

        double z = 0.0;
        for (int i = 0; i < IN; ++i) z += wlin[i] * x[i];
        for (int j = 0; j < HID; ++j) {
            const double* row = W1 + j * IN;
            double s = b1[j];
            for (int i = 0; i < IN; ++i) s += row[i] * x[i];
            double h = std::tanh(s);
            h_out[j] = h;
            z += w2[j] * h;
        }
        return z;
    }

    inline double forward_fast(const double x[IN]) const {
        double h[HID];
        return forward(x, h);
    }

    inline void backward_add(const double x[IN], const double h[HID], double dL_dz,
                             std::vector<double>& grad) const {
        if (std::fabs(dL_dz) < 1e-12) return;
        const double* w2 = params.data() + HID * IN + HID;

        double* gW1 = grad.data();
        double* gb1 = gW1 + HID * IN;
        double* gw2 = gb1 + HID;
        double* gwlin = gw2 + HID;

        for (int i = 0; i < IN; ++i) gwlin[i] += dL_dz * x[i];
        for (int j = 0; j < HID; ++j) {
            gw2[j] += dL_dz * h[j];
            double dh = dL_dz * w2[j] * (1.0 - h[j] * h[j]);
            gb1[j] += dh;
            double* grow = gW1 + j * IN;
            for (int i = 0; i < IN; ++i) grow[i] += dh * x[i];
        }
    }
};

// State-Value Critic MLP: v = tanh(b2 + w2^T tanh(W1 x + b1)) in [-1, +1]
struct ValueNet {
    static constexpr int IN = STATE_FEAT_DIM;
    static constexpr int HID = VALUE_HIDDEN;
    static constexpr int NUM_PARAMS = HID * IN + HID + HID + 1;

    std::vector<double> params; // Layout: W1[HID*IN], b1[HID], w2[HID], b2[1]

    ValueNet() : params(NUM_PARAMS, 0.0) {}

    void init_random(std::mt19937_64& rng) {
        double scale1 = std::sqrt(1.0 / IN);
        double scale2 = std::sqrt(1.0 / HID) * 0.25;
        std::normal_distribution<double> n1(0.0, scale1);
        std::normal_distribution<double> n2(0.0, scale2);

        int idx = 0;
        for (int j = 0; j < HID * IN; ++j) params[idx++] = n1(rng);
        for (int j = 0; j < HID; ++j) params[idx++] = 0.0;
        for (int j = 0; j < HID; ++j) params[idx++] = n2(rng);
        params[idx++] = 0.0;
    }

    inline double forward(const double x[IN], double h_out[HID]) const {
        const double* W1 = params.data();
        const double* b1 = W1 + HID * IN;
        const double* w2 = b1 + HID;
        double b2 = *(w2 + HID);

        double s_out = b2;
        for (int j = 0; j < HID; ++j) {
            const double* row = W1 + j * IN;
            double s = b1[j];
            for (int i = 0; i < IN; ++i) s += row[i] * x[i];
            double h = std::tanh(s);
            h_out[j] = h;
            s_out += w2[j] * h;
        }
        return std::tanh(s_out);
    }

    inline double forward_fast(const double x[IN]) const {
        double h[HID];
        return forward(x, h);
    }

    // Adds gradient of loss = 0.5 * (v - target)^2
    inline double backward_mse_add(const double x[IN], double target, std::vector<double>& grad) const {
        double h[HID];
        double v = forward(x, h);
        double err = v - target;
        double dL_ds = err * (1.0 - v * v);

        const double* w2 = params.data() + HID * IN + HID;
        double* gW1 = grad.data();
        double* gb1 = gW1 + HID * IN;
        double* gw2 = gb1 + HID;
        double* gb2 = gw2 + HID;

        *gb2 += dL_ds;
        for (int j = 0; j < HID; ++j) {
            gw2[j] += dL_ds * h[j];
            double dh = dL_ds * w2[j] * (1.0 - h[j] * h[j]);
            gb1[j] += dh;
            double* grow = gW1 + j * IN;
            for (int i = 0; i < IN; ++i) grow[i] += dh * x[i];
        }
        return 0.5 * err * err;
    }

    inline std::array<double, 4> eval_all_players(const GameState& st) const {
        Bitboard all_c[4];
        int all_cnt[4];
        for (int k = 0; k < 4; ++k) {
            all_c[k] = st.open_corners(k);
            all_cnt[k] = all_c[k].popcount();
        }
        std::array<double, 4> vals{};
        double feat[STATE_FEAT_DIM];
        for (int k = 0; k < 4; ++k) {
            extract_state_features(st, k, all_c, all_cnt, feat);
            vals[k] = forward_fast(feat);
        }
        if (st.two_player_mode) {
            double t0 = 0.5 * (vals[0] + vals[2]);
            double t1 = 0.5 * (vals[1] + vals[3]);
            double u0 = std::tanh(t0 - t1);
            return {u0, -u0, u0, -u0};
        }
        return vals;
    }
};

struct AdamOptimizer {
    std::vector<double> m, v;
    int t = 0;

    explicit AdamOptimizer(size_t n) : m(n, 0.0), v(n, 0.0) {}

    // Performs gradient DESCENT on grad (pass negative grad for ascent)
    void step(std::vector<double>& params, std::vector<double>& grad,
              double lr, double weight_decay = 1e-4, double max_grad_norm = 5.0) {
        t++;
        double norm_sq = 0.0;
        for (double g : grad) norm_sq += g * g;
        double norm = std::sqrt(norm_sq);
        double scale = (norm > max_grad_norm) ? (max_grad_norm / norm) : 1.0;

        constexpr double beta1 = 0.9;
        constexpr double beta2 = 0.999;
        constexpr double eps = 1e-8;
        double bc1 = 1.0 - std::pow(beta1, t);
        double bc2 = 1.0 - std::pow(beta2, t);

        for (size_t i = 0; i < params.size(); ++i) {
            double g = grad[i] * scale + weight_decay * params[i];
            m[i] = beta1 * m[i] + (1.0 - beta1) * g;
            v[i] = beta2 * v[i] + (1.0 - beta2) * g * g;
            double mh = m[i] / bc1;
            double vh = v[i] / bc2;
            params[i] -= lr * mh / (std::sqrt(vh) + eps);
            grad[i] = 0.0;
        }
    }
};

// Teammate-protection logit adjustment for 2-Player Classic mode
inline double two_player_logit_adjustment(const GameState& st, int p, int pl_id, const TurnContext& ctx) {
    if (!st.two_player_mode) return 0.0;
    int mate = p ^ 2;
    if (st.passed[mate]) return 0.0;
    const Placement& pl = ENGINE.placements[pl_id];
    int mate_kills = pl.cells.intersect_count(ctx.corners[mate]);
    int mate_chokes = pl.ortho.intersect_count(ctx.corners[mate]);
    return -(3.5 * (double)mate_kills + 0.8 * (double)mate_chokes);
}

struct RLModel {
    PolicyNet policy;
    ValueNet value;

    void init_random(std::mt19937_64& rng) {
        policy.init_random(rng);
        value.init_random(rng);
    }

    bool save(const std::string& path) const {
        std::ofstream f(path);
        if (!f) return false;
        f << "BLOKUS_RL_V2 " << PolicyNet::IN << " " << PolicyNet::HID << " "
          << ValueNet::IN << " " << ValueNet::HID << "\n";
        f << std::setprecision(10);
        for (size_t i = 0; i < policy.params.size(); ++i) {
            if (i) f << ' ';
            f << policy.params[i];
        }
        f << "\n";
        for (size_t i = 0; i < value.params.size(); ++i) {
            if (i) f << ' ';
            f << value.params[i];
        }
        f << "\n";
        return true;
    }

    bool load(const std::string& path) {
        std::ifstream f(path);
        if (!f) return false;
        std::string tag;
        int pin, phid, vin, vhid;
        if (!(f >> tag >> pin >> phid >> vin >> vhid)) return false;
        if ((tag != "BLOKUS_RL_V2" && tag != "BLOKUS_RL_V1") ||
            pin != PolicyNet::IN || phid != PolicyNet::HID ||
            vin != ValueNet::IN || vhid != ValueNet::HID) return false;
        for (double& x : policy.params) if (!(f >> x)) return false;
        for (double& x : value.params) if (!(f >> x)) return false;
        return true;
    }

    // Greedy or temperature-sampled move selection
    int select_move(const GameState& st, int p, const std::vector<int>& legal_moves,
                    std::mt19937_64& rng, bool sample, double temperature = 1.0,
                    double* out_logp = nullptr, double* out_entropy = nullptr) const {
        if (legal_moves.empty()) return -1;
        if (legal_moves.size() == 1) {
            if (out_logp) *out_logp = 0.0;
            if (out_entropy) *out_entropy = 0.0;
            return legal_moves[0];
        }

        TurnContext ctx = build_turn_context(st, p);
        size_t K = legal_moves.size();
        std::vector<double> logits(K);
        double feat[ACTION_FEAT_DIM];
        double max_z = -1e18;

        for (size_t i = 0; i < K; ++i) {
            extract_action_features(st, p, legal_moves[i], ctx, feat);
            double z = (policy.forward_fast(feat) + two_player_logit_adjustment(st, p, legal_moves[i], ctx)) / temperature;
            logits[i] = z;
            if (z > max_z) max_z = z;
        }

        if (!sample) {
            int best_idx = 0;
            double best_z = logits[0];
            int ties = 1;
            for (size_t i = 1; i < K; ++i) {
                if (logits[i] > best_z + 1e-9) {
                    best_z = logits[i];
                    best_idx = (int)i;
                    ties = 1;
                } else if (std::fabs(logits[i] - best_z) <= 1e-9) {
                    ties++;
                    std::uniform_int_distribution<int> pick(0, ties - 1);
                    if (pick(rng) == 0) best_idx = (int)i;
                }
            }
            return legal_moves[best_idx];
        }

        // Softmax sampling
        double sum_exp = 0.0;
        std::vector<double> probs(K);
        for (size_t i = 0; i < K; ++i) {
            probs[i] = std::exp(logits[i] - max_z);
            sum_exp += probs[i];
        }
        double inv = 1.0 / sum_exp;
        double ent = 0.0;
        for (size_t i = 0; i < K; ++i) {
            probs[i] *= inv;
            if (probs[i] > 1e-15) ent -= probs[i] * std::log(probs[i]);
        }

        std::uniform_real_distribution<double> u01(0.0, 1.0);
        double r = u01(rng);
        double acc = 0.0;
        size_t chosen = K - 1;
        for (size_t i = 0; i < K; ++i) {
            acc += probs[i];
            if (r <= acc) {
                chosen = i;
                break;
            }
        }
        if (out_logp) *out_logp = std::log(std::max(1e-15, probs[chosen]));
        if (out_entropy) *out_entropy = ent;
        return legal_moves[chosen];
    }
};

// =============================================================================
// 4-Player Max^n PUCT MCTS Hybrid powered by RLModel (PolicyNet + ValueNet)
// =============================================================================
struct MCTSNode {
    int move_id = -1;       // Move that led to this node (-1 for root)
    int player_to_move = 0; // Active player at this node
    double prior = 0.0;
    int visits = 0;
    std::array<double, 4> value_sum = {0.0, 0.0, 0.0, 0.0};
    bool expanded = false;
    bool is_terminal = false;
    std::vector<std::unique_ptr<MCTSNode>> children;
};

struct MCTSRootResult {
    int move_id = -1;
    int visits = 0;
    double q_value = 0.0;
    double prior = 0.0;
};

struct ScoredCandidate {
    int move_id = -1;
    double logit = 0.0;
    double prior = 0.0;
};

struct MCTSAgent {
    const RLModel& model;
    int num_sims = 96;
    int top_k = 14;
    double c_puct = 1.35;
    double prior_temp = 1.15;

    MCTSAgent(const RLModel& m, int sims = 96, int k = 14, double cpuct = 1.35)
        : model(m), num_sims(sims), top_k(k), c_puct(cpuct) {}

    // Advance state to next non-passed player who actually has a legal move
    int advance_to_playable(GameState& st, MoveGen& mg, std::vector<int>& legal) const {
        while (st.active_players > 0) {
            int p = st.current_player;
            if (!st.passed[p]) {
                mg.generate(st, p, legal);
                if (!legal.empty()) return p;
                st.mark_pass(p);
            }
            st.current_player = st.next_turn(p);
        }
        return -1;
    }

    // Score legal moves with PolicyNet (+ 2P team adjustment), keep top-K, and compute softmax priors
    std::vector<ScoredCandidate> score_candidates(const GameState& st, int p,
                                                  const std::vector<int>& legal,
                                                  const TurnContext& ctx) const {
        size_t K = legal.size();
        if (K == 0) return {};

        std::vector<std::pair<double, int>> scored;
        scored.reserve(K);
        double feat[ACTION_FEAT_DIM];

        for (size_t i = 0; i < K; ++i) {
            extract_action_features(st, p, legal[i], ctx, feat);
            double z = model.policy.forward_fast(feat) + two_player_logit_adjustment(st, p, legal[i], ctx);
            scored.push_back({z, legal[i]});
        }

        size_t keep = std::min<size_t>(K, (size_t)top_k);
        if (K > keep) {
            std::nth_element(scored.begin(), scored.begin() + keep, scored.end(),
                             [](const auto& a, const auto& b) { return a.first > b.first; });
            scored.resize(keep);
        }
        std::sort(scored.begin(), scored.end(),
                  [](const auto& a, const auto& b) { return a.first > b.first; });

        double max_z = scored[0].first / prior_temp;
        double sum_exp = 0.0;
        std::vector<ScoredCandidate> out(keep);
        for (size_t i = 0; i < keep; ++i) {
            double pr = std::exp((scored[i].first / prior_temp) - max_z);
            out[i] = {scored[i].second, scored[i].first, pr};
            sum_exp += pr;
        }
        double inv = 1.0 / sum_exp;
        for (size_t i = 0; i < keep; ++i) out[i].prior *= inv;
        return out;
    }

    std::array<double, 4> expand_and_eval(MCTSNode* node, GameState& st, MoveGen& mg,
                                          std::vector<int>& legal) const {
        int p = advance_to_playable(st, mg, legal);
        if (p == -1) {
            node->expanded = true;
            node->is_terminal = true;
            return st.terminal_utilities();
        }
        node->player_to_move = p;

        TurnContext ctx = build_turn_context(st, p);
        auto cands = score_candidates(st, p, legal, ctx);

        node->children.reserve(cands.size());
        for (const auto& c : cands) {
            auto ch = std::make_unique<MCTSNode>();
            ch->move_id = c.move_id;
            ch->prior = c.prior;
            node->children.push_back(std::move(ch));
        }
        node->expanded = true;

        return model.value.eval_all_players(st);
    }

    // Builds a search root from pre-scored candidates (optionally with Dirichlet-like root noise)
    std::unique_ptr<MCTSNode> make_root(int p, const std::vector<ScoredCandidate>& root_candidates,
                                        std::mt19937_64* rng = nullptr, bool add_root_noise = false) const {
        auto root = std::make_unique<MCTSNode>();
        root->player_to_move = p;
        root->expanded = true;
        root->children.reserve(root_candidates.size());
        for (const auto& c : root_candidates) {
            auto ch = std::make_unique<MCTSNode>();
            ch->move_id = c.move_id;
            ch->prior = c.prior;
            root->children.push_back(std::move(ch));
        }

        if (add_root_noise && rng != nullptr) {
            std::gamma_distribution<double> gdist(0.35, 1.0);
            std::vector<double> dir(root->children.size());
            double dsum = 0.0;
            for (size_t i = 0; i < dir.size(); ++i) {
                dir[i] = gdist(*rng);
                dsum += dir[i];
            }
            if (dsum > 1e-12) {
                for (size_t i = 0; i < dir.size(); ++i) {
                    root->children[i]->prior = 0.78 * root->children[i]->prior + 0.22 * (dir[i] / dsum);
                }
            }
        }
        return root;
    }

    // Runs `n` further PUCT simulations on an existing tree. Deterministic (no RNG), so running
    // N sims in several slices produces exactly the same tree as running N sims at once.
    void run_sims(MCTSNode* root, const GameState& st0, MoveGen& mg, int n) const {
        std::vector<MCTSNode*> path;
        path.reserve(64);
        std::vector<int> sim_legal;
        sim_legal.reserve(1024);

        for (int sim = 0; sim < n; ++sim) {
            GameState sim_st = st0;
            MCTSNode* cur = root;
            path.clear();
            path.push_back(cur);

            while (cur->expanded && !cur->is_terminal && !cur->children.empty()) {
                int act_p = cur->player_to_move;
                double sqrt_N = std::sqrt((double)std::max(1, cur->visits));
                MCTSNode* best_ch = nullptr;
                double best_ucb = -1e18;

                for (const auto& ch_ptr : cur->children) {
                    MCTSNode* ch = ch_ptr.get();
                    double q = (ch->visits > 0) ? (ch->value_sum[act_p] / ch->visits) : 0.0;
                    double u = c_puct * ch->prior * sqrt_N / (1.0 + ch->visits);
                    double ucb = q + u;
                    if (ucb > best_ucb) {
                        best_ucb = ucb;
                        best_ch = ch;
                    }
                }
                if (!best_ch) break;
                sim_st.apply_move(act_p, best_ch->move_id);
                sim_st.current_player = sim_st.next_turn(act_p);
                cur = best_ch;
                path.push_back(cur);
            }

            std::array<double, 4> leaf_vals;
            if (cur->is_terminal) {
                leaf_vals = sim_st.terminal_utilities();
            } else {
                leaf_vals = expand_and_eval(cur, sim_st, mg, sim_legal);
            }

            for (MCTSNode* nd : path) {
                nd->visits++;
                for (int k = 0; k < 4; ++k) nd->value_sum[k] += leaf_vals[k];
            }
        }
    }

    // Root children sorted by visits (tie-broken by Q for player p); does not mutate the tree
    std::vector<MCTSRootResult> root_results(const MCTSNode* root, int p) const {
        std::vector<const MCTSNode*> kids;
        kids.reserve(root->children.size());
        for (const auto& ch : root->children) kids.push_back(ch.get());
        std::sort(kids.begin(), kids.end(), [&](const MCTSNode* a, const MCTSNode* b) {
            if (a->visits != b->visits) return a->visits > b->visits;
            double qa = a->visits ? (a->value_sum[p] / a->visits) : -1e9;
            double qb = b->visits ? (b->value_sum[p] / b->visits) : -1e9;
            return qa > qb;
        });
        std::vector<MCTSRootResult> out;
        out.reserve(kids.size());
        for (const MCTSNode* ch : kids) {
            double q = ch->visits ? (ch->value_sum[p] / ch->visits) : 0.0;
            out.push_back({ch->move_id, ch->visits, q, ch->prior});
        }
        return out;
    }

    // Runs PUCT MCTS from pre-scored root candidates and returns results sorted by visits (tie-broken by Q).
    // Optionally blends Dirichlet-like Gamma noise into root priors for Expert Iteration exploration.
    std::vector<MCTSRootResult> search_from_candidates(
        const GameState& root_state, int p, MoveGen& mg,
        const std::vector<ScoredCandidate>& root_candidates,
        std::mt19937_64* rng = nullptr, bool add_root_noise = false) const {
        if (root_candidates.empty()) return {};
        if (root_candidates.size() == 1 || num_sims <= 0) {
            std::vector<MCTSRootResult> out;
            out.reserve(root_candidates.size());
            for (const auto& c : root_candidates) {
                out.push_back({c.move_id, root_candidates.size() == 1 ? 1 : 0, c.logit, c.prior});
            }
            return out;
        }

        GameState st0 = root_state;
        st0.current_player = p;
        auto root = make_root(p, root_candidates, rng, add_root_noise);
        run_sims(root.get(), st0, mg, num_sims);
        return root_results(root.get(), p);
    }

    // Runs MCTS from root_state and returns (move_id, visits) sorted by visits descending.
    // Optionally blends Dirichlet-like Gamma noise into root priors for Expert Iteration exploration.
    std::vector<std::pair<int, int>> search_root(const GameState& root_state, int p, MoveGen& mg,
                                                 std::mt19937_64& rng, bool add_root_noise = false) const {
        std::vector<int> legal;
        mg.generate(root_state, p, legal);
        if (legal.empty()) return {};
        if (legal.size() == 1) return {{legal[0], 1}};

        TurnContext ctx = build_turn_context(root_state, p);
        auto cands = score_candidates(root_state, p, legal, ctx);
        auto detailed = search_from_candidates(root_state, p, mg, cands, &rng, add_root_noise);

        std::vector<std::pair<int, int>> out;
        out.reserve(detailed.size());
        for (const auto& r : detailed) {
            out.push_back({r.move_id, r.visits});
        }
        return out;
    }

    int select_move(const GameState& root_state, int p, MoveGen& mg, std::mt19937_64& rng) const {
        auto ranked = search_root(root_state, p, mg, rng, false);
        if (ranked.empty()) return -1;
        return ranked[0].first;
    }
};

} // namespace blokus
