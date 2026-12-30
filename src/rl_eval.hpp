#pragma once

#include "rl_agent.hpp"
#include <algorithm>
#include <array>
#include <atomic>
#include <cmath>
#include <cstdio>
#include <iomanip>
#include <iostream>
#include <mutex>
#include <numeric>
#include <string>
#include <thread>
#include <vector>

namespace blokus {

struct EvalStats {
    int games = 0;
    double wins = 0.0;
    double score_sum = 0.0;
    double opp_score_sum = 0.0;
    double rem_sq_sum = 0.0;
    int full_clears = 0;
    int mono_bonuses = 0;

    double win_rate() const { return games ? 100.0 * wins / games : 0.0; }
    double avg_score() const { return games ? score_sum / games : 0.0; }
    double avg_opp_score() const { return games ? opp_score_sum / games : 0.0; }
    double avg_rem() const { return games ? rem_sq_sum / games : 0.0; }
    double clear_rate() const { return games ? 100.0 * full_clears / games : 0.0; }
    double mono_rate() const { return games ? 100.0 * mono_bonuses / games : 0.0; }

    // Wilson score 95% interval for the win rate (tie shares counted fractionally), in percent
    std::pair<double, double> win_ci95() const {
        if (games == 0) return {0.0, 0.0};
        const double z = 1.959963984540054;
        double n = games, p = wins / n;
        double denom = 1.0 + z * z / n;
        double center = (p + z * z / (2.0 * n)) / denom;
        double half = z * std::sqrt(p * (1.0 - p) / n + z * z / (4.0 * n * n)) / denom;
        return {100.0 * std::max(0.0, center - half), 100.0 * std::min(1.0, center + half)};
    }
};

// "46.9% [36.4, 57.6]" style formatting for tables
inline std::string fmt_win_ci(const EvalStats& s) {
    auto [lo, hi] = s.win_ci95();
    char buf[64];
    std::snprintf(buf, sizeof(buf), "%5.1f%% [%4.1f,%5.1f]", s.win_rate(), lo, hi);
    return buf;
}

inline EvalStats merge_stats(const EvalStats& a, const EvalStats& b) {
    EvalStats m;
    m.games = a.games + b.games;
    m.wins = a.wins + b.wins;
    m.score_sum = a.score_sum + b.score_sum;
    m.opp_score_sum = a.opp_score_sum + b.opp_score_sum;
    m.rem_sq_sum = a.rem_sq_sum + b.rem_sq_sum;
    m.full_clears = a.full_clears + b.full_clears;
    m.mono_bonuses = a.mono_bonuses + b.mono_bonuses;
    return m;
}

// Evaluate 1 RL agent (MLP or MCTS) vs 3x Heuristic opponent (or 3x RL-MLP) across balanced seats
inline EvalStats eval_1v3(const RLModel& model, bool use_mcts, int mcts_sims,
                          HeuristicType opp_type, bool opp_is_rl_mlp,
                          int games_per_seat, int num_threads, uint64_t seed) {
    int total_games = games_per_seat * 4;
    std::atomic<int> next_game{0};
    std::mutex mtx;
    EvalStats total;

    auto worker = [&](int tid) {
        MoveGen mg;
        std::vector<int> legal;
        legal.reserve(1024);
        std::mt19937_64 rng(seed + 10007ULL * tid);
        MCTSAgent mcts(model, mcts_sims, 14, 1.35);

        EvalStats local;
        while (true) {
            int g = next_game.fetch_add(1);
            if (g >= total_games) break;
            int rl_seat = g & 3;

            GameState st;
            st.reset(false);
            int cur = 0;
            while (st.active_players > 0) {
                if (!st.passed[cur]) {
                    mg.generate(st, cur, legal);
                    if (legal.empty()) {
                        st.mark_pass(cur);
                    } else {
                        int mv = -1;
                        if (cur == rl_seat) {
                            if (use_mcts) mv = mcts.select_move(st, cur, mg, rng);
                            else mv = model.select_move(st, cur, legal, rng, false, 1.0);
                        } else {
                            if (opp_is_rl_mlp) mv = model.select_move(st, cur, legal, rng, false, 1.0);
                            else mv = choose_heuristic_move(st, cur, opp_type, legal, rng, 0.25);
                        }
                        if (mv == -1) st.mark_pass(cur);
                        else st.apply_move(cur, mv);
                    }
                }
                cur = (cur + 1) & 3;
            }

            auto ws = st.win_shares();
            local.games++;
            local.wins += ws[rl_seat];
            local.score_sum += st.score(rl_seat);
            local.rem_sq_sum += st.remaining_squares[rl_seat];
            if (st.remaining_mask[rl_seat] == 0) {
                local.full_clears++;
                if (st.last_piece[rl_seat] == PC_I1) local.mono_bonuses++;
            }
            double opp_s = 0.0;
            for (int o = 0; o < 4; ++o) if (o != rl_seat) opp_s += st.score(o);
            local.opp_score_sum += opp_s / 3.0;
        }

        std::lock_guard<std::mutex> lk(mtx);
        total.games += local.games;
        total.wins += local.wins;
        total.score_sum += local.score_sum;
        total.opp_score_sum += local.opp_score_sum;
        total.rem_sq_sum += local.rem_sq_sum;
        total.full_clears += local.full_clears;
        total.mono_bonuses += local.mono_bonuses;
    };

    std::vector<std::thread> threads;
    for (int t = 0; t < num_threads; ++t) threads.emplace_back(worker, t);
    for (auto& th : threads) th.join();
    return total;
}

// Checkpoint-selection opponent pool. Deliberately EXCLUDES the reported held-out opponents
// (Phase Tactician, Aggressive Blocker, Big-First) so headline benchmarks stay unbiased.
inline const std::array<HeuristicType, 2>& selection_pool() {
    static const std::array<HeuristicType, 2> pool = {HeuristicType::CORNER_BUILDER, HeuristicType::CENTER_RUSH};
    return pool;
}

inline bool is_selection_opponent(HeuristicType h) {
    for (auto s : selection_pool()) if (s == h) return true;
    return false;
}

// Pooled 1-vs-3 evaluation across the selection pool (games_per_seat per opponent type)
inline EvalStats eval_selection_pool(const RLModel& model, bool use_mcts, int mcts_sims,
                                     int games_per_seat, int num_threads, uint64_t seed) {
    EvalStats pooled;
    int k = 0;
    for (auto opp : selection_pool()) {
        pooled = merge_stats(pooled, eval_1v3(model, use_mcts, mcts_sims, opp, false, games_per_seat,
                                              num_threads, seed + 7919ULL * (++k)));
    }
    return pooled;
}

// Balanced 4-Player Tournament with RL-MLP + 5 core heuristics (all C(6,4)=15 pods x 24 perms = 360 games x 2 = 720 games)
inline void run_mixed_tournament(const RLModel& model, int num_threads, uint64_t seed) {
    constexpr int NUM_BOTS = 6;
    const std::string names[NUM_BOTS] = {
        "RL-MLP (Self-Play)", "Phase Tactician", "Corner Builder",
        "Center Rush", "Aggressive Blocker", "Big-First"
    };
    const HeuristicType hmap[NUM_BOTS] = {
        HeuristicType::RANDOM, // placeholder for index 0 = RL-MLP
        HeuristicType::PHASE_TACTICIAN,
        HeuristicType::CORNER_BUILDER,
        HeuristicType::CENTER_RUSH,
        HeuristicType::AGGRESSIVE_BLOCKER,
        HeuristicType::BIG_FIRST
    };

    struct PodJob { std::array<int, 4> seats; };
    std::vector<PodJob> jobs;
    for (int a = 0; a < NUM_BOTS; ++a)
    for (int b = a + 1; b < NUM_BOTS; ++b)
    for (int c = b + 1; c < NUM_BOTS; ++c)
    for (int d = c + 1; d < NUM_BOTS; ++d) {
        std::array<int, 4> p = {a, b, c, d};
        do {
            jobs.push_back({p});
            jobs.push_back({p}); // 2 reps = 720 games total (480 per strategy)
        } while (std::next_permutation(p.begin(), p.end()));
    }

    std::atomic<size_t> next_job{0};
    std::mutex mtx;
    std::array<EvalStats, NUM_BOTS> stats{};

    auto worker = [&](int tid) {
        MoveGen mg;
        std::vector<int> legal;
        legal.reserve(1024);
        std::mt19937_64 rng(seed + 31337ULL * tid);
        std::array<EvalStats, NUM_BOTS> local{};

        while (true) {
            size_t j = next_job.fetch_add(1);
            if (j >= jobs.size()) break;
            const auto& seats = jobs[j].seats;

            GameState st;
            st.reset(false);
            int cur = 0;
            while (st.active_players > 0) {
                if (!st.passed[cur]) {
                    mg.generate(st, cur, legal);
                    if (legal.empty()) st.mark_pass(cur);
                    else {
                        int bot = seats[cur];
                        int mv = (bot == 0)
                            ? model.select_move(st, cur, legal, rng, false, 1.0)
                            : choose_heuristic_move(st, cur, hmap[bot], legal, rng, 0.25);
                        if (mv == -1) st.mark_pass(cur);
                        else st.apply_move(cur, mv);
                    }
                }
                cur = (cur + 1) & 3;
            }

            auto ws = st.win_shares();
            for (int s = 0; s < 4; ++s) {
                int bot = seats[s];
                local[bot].games++;
                local[bot].wins += ws[s];
                local[bot].score_sum += st.score(s);
                local[bot].rem_sq_sum += st.remaining_squares[s];
                if (st.remaining_mask[s] == 0) {
                    local[bot].full_clears++;
                    if (st.last_piece[s] == PC_I1) local[bot].mono_bonuses++;
                }
            }
        }

        std::lock_guard<std::mutex> lk(mtx);
        for (int b = 0; b < NUM_BOTS; ++b) {
            stats[b].games += local[b].games;
            stats[b].wins += local[b].wins;
            stats[b].score_sum += local[b].score_sum;
            stats[b].rem_sq_sum += local[b].rem_sq_sum;
            stats[b].full_clears += local[b].full_clears;
            stats[b].mono_bonuses += local[b].mono_bonuses;
        }
    };

    std::vector<std::thread> ths;
    for (int t = 0; t < num_threads; ++t) ths.emplace_back(worker, t);
    for (auto& th : ths) th.join();

    std::cout << "\n=== BENCHMARK A: BALANCED 4-PLAYER TOURNAMENT (" << jobs.size()
              << " games, 480/strategy) ===\n";
    std::cout << std::left << std::setw(22) << "Strategy"
              << std::right << std::setw(22) << "Win% [95% CI]"
              << std::setw(11) << "AvgScore"
              << std::setw(10) << "RemSq"
              << std::setw(10) << "Clear%"
              << std::setw(10) << "1x1Bon%" << "\n";
    std::cout << std::string(85, '-') << "\n";

    std::vector<int> ord(NUM_BOTS);
    std::iota(ord.begin(), ord.end(), 0);
    std::sort(ord.begin(), ord.end(), [&](int a, int b) {
        return stats[a].win_rate() > stats[b].win_rate();
    });
    for (int b : ord) {
        std::cout << std::left << std::setw(22) << names[b]
                  << std::right << std::fixed << std::setprecision(1)
                  << std::setw(22) << fmt_win_ci(stats[b])
                  << std::setw(11) << stats[b].avg_score()
                  << std::setw(10) << stats[b].avg_rem()
                  << std::setw(9) << stats[b].clear_rate() << "%"
                  << std::setw(9) << stats[b].mono_rate() << "%\n";
    }
}

inline void print_learned_feature_importance(const RLModel& model) {
    static const char* feat_names[ACTION_FEAT_DIM] = {
        "turn_progress", "board_density", "pieces_left", "rem_squares",
        "piece_size", "piece_center_score", "reach_from_corner", "edge_cells_touched",
        "played_I1", "played_O4", "played_straight_bar",
        "rem_has_O4", "rem_has_I4", "rem_has_I5", "rem_has_U5_V5", "rem_has_X5_F5",
        "rem_has_I1", "rem_pentominoes",
        "own_corners_total", "delta_own_corners", "spacious_corners_ge2", "spacious_corners_ge3",
        "dead_corners_eq0", "low_mobility_danger", "frontier_spread",
        "corner_center_avg", "expand_volume_2step", "exclusive_corners", "contested_corners",
        "opp_direct_kills", "opp_choke_hits", "leader_direct_kills", "leader_choke_hits",
        "active_opps", "opp_avg_corners", "lead_vs_best_opp", "lead_vs_table_avg", "full_clear_bonus",
        "has_2x2_pocket", "has_1x4_lane", "voronoi_own_ratio", "voronoi_margin"
    };

    const double* W1 = model.policy.params.data();
    const double* w2 = W1 + PolicyNet::HID * PolicyNet::IN + PolicyNet::HID;
    const double* wlin = w2 + PolicyNet::HID;

    // Effective first-order sensitivity at origin: w_lin[i] + sum_j w2[j] * W1[j, i]
    std::vector<std::pair<double, int>> eff;
    for (int i = 0; i < ACTION_FEAT_DIM; ++i) {
        double s = wlin[i];
        for (int j = 0; j < PolicyNet::HID; ++j) {
            s += w2[j] * W1[j * PolicyNet::IN + i];
        }
        eff.push_back({s, i});
    }
    std::sort(eff.begin(), eff.end(), [](const auto& a, const auto& b) {
        return std::fabs(a.first) > std::fabs(b.first);
    });

    std::cout << "\n=== WHAT RL DISCOVERED: TOP 14 LEARNED FEATURE SENSITIVITIES ===\n";
    for (int k = 0; k < 14; ++k) {
        auto [val, idx] = eff[k];
        std::cout << "  " << std::left << std::setw(24) << feat_names[idx]
                  << std::right << std::showpos << std::fixed << std::setprecision(3)
                  << std::setw(8) << val << std::noshowpos << "\n";
    }
}

inline void print_matchup_header() {
    std::cout << std::left << std::setw(44) << "Matchup"
              << std::right << std::setw(22) << "Win% [95% CI]"
              << std::setw(10) << "RLScore"
              << std::setw(10) << "OppScore"
              << std::setw(10) << "Clear%" << "\n";
    std::cout << std::string(96, '-') << "\n";
}

inline void print_matchup_row(const std::string& label, const EvalStats& st) {
    std::cout << std::left << std::setw(44) << label
              << std::right << std::fixed << std::setprecision(1)
              << std::setw(22) << fmt_win_ci(st)
              << std::setw(10) << st.avg_score()
              << std::setw(10) << st.avg_opp_score()
              << std::setw(9) << st.clear_rate() << "%\n";
}

inline void run_full_benchmarks(const RLModel& model, int num_threads) {
    run_mixed_tournament(model, num_threads, 99001ULL);

    std::cout << "\n=== BENCHMARK B: 1-vs-3 INVASIONS (RL-MLP, 200 balanced-seat games each) ===\n";
    std::cout << "(Equal-strength baseline = 25.0%; [sel] = used for checkpoint selection, others held out)\n";
    print_matchup_header();

    std::vector<HeuristicType> opps = {
        HeuristicType::BIG_FIRST,
        HeuristicType::AGGRESSIVE_BLOCKER,
        HeuristicType::CENTER_RUSH,
        HeuristicType::CORNER_BUILDER,
        HeuristicType::PHASE_TACTICIAN
    };
    for (auto opp : opps) {
        auto st = eval_1v3(model, false, 0, opp, false, 50, num_threads, 100000ULL + (int)opp * 997);
        std::string label = "RL-MLP vs 3x " + heuristic_name(opp) + (is_selection_opponent(opp) ? " [sel]" : "");
        print_matchup_row(label, st);
    }

    std::cout << "\n=== BENCHMARK C: PUCT MCTS HYBRID SCALING (160 balanced-seat games each, held-out) ===\n";
    print_matchup_header();
    print_matchup_row("RL-MCTS (64 sims) vs 3x Phase Tactician",
                      eval_1v3(model, true, 64, HeuristicType::PHASE_TACTICIAN, false, 40, num_threads, 200001ULL));
    print_matchup_row("RL-MCTS (128 sims) vs 3x Phase Tactician",
                      eval_1v3(model, true, 128, HeuristicType::PHASE_TACTICIAN, false, 40, num_threads, 200101ULL));
    print_matchup_row("RL-MCTS (96 sims) vs 3x RL-MLP",
                      eval_1v3(model, true, 96, HeuristicType::RANDOM, true, 40, num_threads, 200201ULL));

    print_learned_feature_importance(model);
}

} // namespace blokus
