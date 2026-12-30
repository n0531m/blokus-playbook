#include "rl_agent.hpp"
#include <atomic>
#include <chrono>
#include <cstring>
#include <filesystem>
#include <iomanip>
#include <iostream>
#include <mutex>
#include <thread>

using namespace blokus;

struct StepRecord {
    GameState state;
    int player;
    int chosen_move;
    double old_logp;
    double advantage;
    double target_return;
};

struct StateValueSample {
    double feat[STATE_FEAT_DIM];
    double target;
};

struct GameTrajectory {
    std::vector<StepRecord> steps;
    std::vector<StateValueSample> val_samples;
    double mean_entropy = 0.0;
    double mean_score = 0.0;
};

// Collect one self-play (or league) game
GameTrajectory collect_game(const RLModel& current,
                            const std::vector<RLModel>& league,
                            bool use_league,
                            double sample_temp,
                            MoveGen& mg,
                            std::mt19937_64& rng) {
    GameTrajectory traj;
    GameState st;
    st.reset(false);

    // Assign models to seats: either 4x current, or 2x current + 2x league snapshots
    const RLModel* seat_model[4] = {&current, &current, &current, &current};
    bool learn_seat[4] = {true, true, true, true};

    if (use_league && !league.empty()) {
        std::array<int, 4> perm = {0, 1, 2, 3};
        std::shuffle(perm.begin(), perm.end(), rng);
        std::uniform_int_distribution<size_t> pick_opp(0, league.size() - 1);
        for (int k = 2; k < 4; ++k) {
            seat_model[perm[k]] = &league[pick_opp(rng)];
            learn_seat[perm[k]] = false;
        }
    }

    struct RawTurn {
        GameState pre_state;
        int player;
        int move_id;
        double old_logp;
        double pre_v;
    };
    std::vector<RawTurn> per_player[4];
    std::vector<int> legal;
    legal.reserve(1024);

    double ent_sum = 0.0;
    int ent_cnt = 0;

    // Also record state snapshots for all-player ValueNet training
    struct ValSnap {
        double feat[4][STATE_FEAT_DIM];
    };
    std::vector<ValSnap> snaps;
    snaps.reserve(80);

    int cur = 0;
    while (st.active_players > 0) {
        if (!st.passed[cur]) {
            mg.generate(st, cur, legal);
            if (legal.empty()) {
                st.mark_pass(cur);
            } else {
                // Capture state features for all 4 players before the move
                Bitboard all_c[4];
                int all_cnt[4];
                for (int k = 0; k < 4; ++k) {
                    all_c[k] = st.open_corners(k);
                    all_cnt[k] = all_c[k].popcount();
                }

                ValSnap snap;
                for (int k = 0; k < 4; ++k) {
                    extract_state_features(st, k, all_c, all_cnt, snap.feat[k]);
                }
                snaps.push_back(snap);

                double logp = 0.0, ent = 0.0;
                double temp = learn_seat[cur] ? sample_temp : 0.85;
                int mv = seat_model[cur]->select_move(st, cur, legal, rng, true, temp, &logp, &ent);

                if (learn_seat[cur]) {
                    double pre_v = current.value.forward_fast(snap.feat[cur]);
                    per_player[cur].push_back({st, cur, mv, logp, pre_v});
                    ent_sum += ent;
                    ent_cnt++;
                }

                st.apply_move(cur, mv);
            }
        }
        cur = (cur + 1) & 3;
    }

    auto util = st.terminal_utilities();
    double sc_sum = 0.0;
    for (int p = 0; p < 4; ++p) sc_sum += st.score(p);
    traj.mean_score = sc_sum * 0.25;
    traj.mean_entropy = ent_cnt ? (ent_sum / ent_cnt) : 0.0;

    // Build all-player value critic training samples
    traj.val_samples.reserve(snaps.size() * 4);
    for (const auto& s : snaps) {
        for (int p = 0; p < 4; ++p) {
            StateValueSample sv;
            std::memcpy(sv.feat, s.feat[p], sizeof(sv.feat));
            sv.target = util[p];
            traj.val_samples.push_back(sv);
        }
    }

    // Compute GAE(lambda=0.95, gamma=0.99) advantages per learning player
    constexpr double GAMMA = 0.99;
    constexpr double LAM = 0.95;
    for (int p = 0; p < 4; ++p) {
        const auto& tr = per_player[p];
        int L = (int)tr.size();
        if (L == 0) continue;

        double gae = 0.0;
        std::vector<StepRecord> psteps(L);
        for (int t = L - 1; t >= 0; --t) {
            double next_v = (t == L - 1) ? util[p] : tr[t + 1].pre_v;
            double delta = GAMMA * next_v - tr[t].pre_v;
            gae = delta + GAMMA * LAM * gae;
            psteps[t] = {tr[t].pre_state, p, tr[t].move_id, tr[t].old_logp, gae, util[p]};
        }
        for (auto& rec : psteps) traj.steps.push_back(std::move(rec));
    }
    return traj;
}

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
};

// Evaluate 1 RL agent (MLP or MCTS) vs 3x Heuristic opponent (or 3x RL-MLP) across balanced seats
EvalStats eval_1v3(const RLModel& model, bool use_mcts, int mcts_sims,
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

// Balanced 4-Player Tournament with RL-MLP + 5 core heuristics (all C(6,4)=15 pods x 24 perms = 360 games x 2 = 720 games)
void run_mixed_tournament(const RLModel& model, int num_threads, uint64_t seed) {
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
              << std::right << std::setw(9) << "Win%"
              << std::setw(11) << "AvgScore"
              << std::setw(10) << "RemSq"
              << std::setw(10) << "Clear%"
              << std::setw(10) << "1x1Bon%" << "\n";
    std::cout << std::string(72, '-') << "\n";

    std::vector<int> ord(NUM_BOTS);
    std::iota(ord.begin(), ord.end(), 0);
    std::sort(ord.begin(), ord.end(), [&](int a, int b) {
        return stats[a].win_rate() > stats[b].win_rate();
    });
    for (int b : ord) {
        std::cout << std::left << std::setw(22) << names[b]
                  << std::right << std::fixed << std::setprecision(1)
                  << std::setw(8) << stats[b].win_rate() << "%"
                  << std::setw(11) << stats[b].avg_score()
                  << std::setw(10) << stats[b].avg_rem()
                  << std::setw(9) << stats[b].clear_rate() << "%"
                  << std::setw(9) << stats[b].mono_rate() << "%\n";
    }
}

void print_learned_feature_importance(const RLModel& model) {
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

void run_full_benchmarks(const RLModel& model, int num_threads) {
    run_mixed_tournament(model, num_threads, 99001ULL);

    std::cout << "\n=== BENCHMARK B: 1-vs-3 INVASIONS (RL-MLP vs Held-Out Heuristics, 200 games each) ===\n";
    std::cout << "(Equal-strength baseline = 25.0%)\n";
    std::cout << std::left << std::setw(40) << "Matchup"
              << std::right << std::setw(9) << "Win%"
              << std::setw(10) << "RLScore"
              << std::setw(10) << "OppScore"
              << std::setw(10) << "Clear%" << "\n";
    std::cout << std::string(79, '-') << "\n";

    std::vector<HeuristicType> opps = {
        HeuristicType::BIG_FIRST,
        HeuristicType::AGGRESSIVE_BLOCKER,
        HeuristicType::CENTER_RUSH,
        HeuristicType::CORNER_BUILDER,
        HeuristicType::PHASE_TACTICIAN
    };
    for (auto opp : opps) {
        auto st = eval_1v3(model, false, 0, opp, false, 50, num_threads, 100000ULL + (int)opp * 997);
        std::string label = "RL-MLP vs 3x " + heuristic_name(opp);
        std::cout << std::left << std::setw(40) << label
                  << std::right << std::fixed << std::setprecision(1)
                  << std::setw(8) << st.win_rate() << "%"
                  << std::setw(10) << st.avg_score()
                  << std::setw(10) << st.avg_opp_score()
                  << std::setw(9) << st.clear_rate() << "%\n";
    }

    std::cout << "\n=== BENCHMARK C: PUCT MCTS HYBRID SCALING (80 balanced-seat games each) ===\n";
    std::cout << std::left << std::setw(40) << "Matchup"
              << std::right << std::setw(9) << "Win%"
              << std::setw(10) << "RLScore"
              << std::setw(10) << "OppScore"
              << std::setw(10) << "Clear%" << "\n";
    std::cout << std::string(79, '-') << "\n";

    auto m64_tac = eval_1v3(model, true, 64, HeuristicType::PHASE_TACTICIAN, false, 20, num_threads, 200001ULL);
    std::cout << std::left << std::setw(40) << "RL-MCTS (64 sims) vs 3x Phase Tactician"
              << std::right << std::fixed << std::setprecision(1)
              << std::setw(8) << m64_tac.win_rate() << "%"
              << std::setw(10) << m64_tac.avg_score()
              << std::setw(10) << m64_tac.avg_opp_score()
              << std::setw(9) << m64_tac.clear_rate() << "%\n";

    auto m128_tac = eval_1v3(model, true, 128, HeuristicType::PHASE_TACTICIAN, false, 20, num_threads, 200101ULL);
    std::cout << std::left << std::setw(40) << "RL-MCTS (128 sims) vs 3x Phase Tactician"
              << std::right << std::fixed << std::setprecision(1)
              << std::setw(8) << m128_tac.win_rate() << "%"
              << std::setw(10) << m128_tac.avg_score()
              << std::setw(10) << m128_tac.avg_opp_score()
              << std::setw(9) << m128_tac.clear_rate() << "%\n";

    auto m96_mlp = eval_1v3(model, true, 96, HeuristicType::RANDOM, true, 20, num_threads, 200201ULL);
    std::cout << std::left << std::setw(40) << "RL-MCTS (96 sims) vs 3x RL-MLP"
              << std::right << std::fixed << std::setprecision(1)
              << std::setw(8) << m96_mlp.win_rate() << "%"
              << std::setw(10) << m96_mlp.avg_score()
              << std::setw(10) << m96_mlp.avg_opp_score()
              << std::setw(9) << m96_mlp.clear_rate() << "%\n";

    print_learned_feature_importance(model);
}

struct EIStep {
    GameState state;
    int player;
    std::vector<int> cand_moves;
    std::vector<double> target_pi;
};

struct EIGameData {
    std::vector<EIStep> steps;
    std::vector<StateValueSample> val_samples;
    double mean_score = 0.0;
};

EIGameData collect_ei_game(const RLModel& model, int ei_sims, MoveGen& mg, std::mt19937_64& rng) {
    EIGameData data;
    GameState st;
    st.reset(false);
    MCTSAgent mcts(model, ei_sims, 14, 1.35);

    struct ValSnap { double feat[4][STATE_FEAT_DIM]; };
    std::vector<ValSnap> snaps;
    snaps.reserve(80);
    std::vector<int> legal;
    legal.reserve(1024);

    int cur = 0;
    while (st.active_players > 0) {
        if (!st.passed[cur]) {
            mg.generate(st, cur, legal);
            if (legal.empty()) {
                st.mark_pass(cur);
            } else {
                Bitboard all_c[4];
                int all_cnt[4];
                for (int k = 0; k < 4; ++k) {
                    all_c[k] = st.open_corners(k);
                    all_cnt[k] = all_c[k].popcount();
                }
                ValSnap snap;
                for (int k = 0; k < 4; ++k) {
                    extract_state_features(st, k, all_c, all_cnt, snap.feat[k]);
                }
                snaps.push_back(snap);

                bool explore = (st.turns_played[cur] < 4);
                auto ranked = mcts.search_root(st, cur, mg, rng, explore);
                if (ranked.empty()) {
                    st.mark_pass(cur);
                } else {
                    int chosen = ranked[0].first;
                    if (ranked.size() > 1) {
                        double vsum = 0.0;
                        for (const auto& [mv, vis] : ranked) vsum += (double)vis;
                        if (vsum > 0.0) {
                            EIStep step;
                            step.state = st;
                            step.player = cur;
                            step.cand_moves.reserve(ranked.size());
                            step.target_pi.reserve(ranked.size());
                            for (const auto& [mv, vis] : ranked) {
                                step.cand_moves.push_back(mv);
                                step.target_pi.push_back((double)vis / vsum);
                            }
                            if (explore) {
                                std::uniform_real_distribution<double> u01(0.0, 1.0);
                                double r = u01(rng), acc = 0.0;
                                chosen = step.cand_moves.back();
                                for (size_t i = 0; i < step.cand_moves.size(); ++i) {
                                    acc += step.target_pi[i];
                                    if (r <= acc) { chosen = step.cand_moves[i]; break; }
                                }
                            }
                            data.steps.push_back(std::move(step));
                        }
                    }
                    st.apply_move(cur, chosen);
                }
            }
        }
        cur = (cur + 1) & 3;
    }

    auto util = st.terminal_utilities();
    double sc_sum = 0.0;
    for (int p = 0; p < 4; ++p) sc_sum += st.score(p);
    data.mean_score = sc_sum * 0.25;
    data.val_samples.reserve(snaps.size() * 4);
    for (const auto& s : snaps) {
        for (int p = 0; p < 4; ++p) {
            StateValueSample sv;
            std::memcpy(sv.feat, s.feat[p], sizeof(sv.feat));
            sv.target = util[p];
            data.val_samples.push_back(sv);
        }
    }
    return data;
}

int main(int argc, char** argv) {
    ENGINE.init();

    int total_iters = 120;
    int batch_games = 64;
    int ei_games = 240;
    int ei_sims = 48;
    int num_threads = std::max(1, (int)std::thread::hardware_concurrency());
    std::string out_path = "models/rl_4p_weights.txt";
    std::string init_path = "";
    std::string eval_only_path = "";
    bool skip_bench = false;

    for (int i = 1; i < argc; ++i) {
        std::string arg = argv[i];
        if (arg == "--iters" && i + 1 < argc) total_iters = std::stoi(argv[++i]);
        else if (arg == "--batch" && i + 1 < argc) batch_games = std::stoi(argv[++i]);
        else if (arg == "--ei-games" && i + 1 < argc) ei_games = std::stoi(argv[++i]);
        else if (arg == "--ei-sims" && i + 1 < argc) ei_sims = std::stoi(argv[++i]);
        else if (arg == "--threads" && i + 1 < argc) num_threads = std::stoi(argv[++i]);
        else if (arg == "--out" && i + 1 < argc) out_path = argv[++i];
        else if (arg == "--init" && i + 1 < argc) init_path = argv[++i];
        else if (arg == "--eval-only" && i + 1 < argc) eval_only_path = argv[++i];
        else if (arg == "--skip-bench") skip_bench = true;
    }

    if (!eval_only_path.empty()) {
        RLModel model;
        if (!model.load(eval_only_path)) {
            std::cerr << "Failed to load model from " << eval_only_path << "\n";
            return 1;
        }
        std::cout << "Loaded model from " << eval_only_path << " (threads=" << num_threads << ")\n";
        run_full_benchmarks(model, num_threads);
        return 0;
    }

    std::filesystem::path p_out(out_path);
    if (p_out.has_parent_path()) std::filesystem::create_directories(p_out.parent_path());

    std::mt19937_64 master_rng(20261230ULL);
    RLModel model;
    if (!init_path.empty()) {
        if (!model.load(init_path)) {
            std::cerr << "Failed to load --init model from " << init_path << "\n";
            return 1;
        }
        std::cout << "Warm-started model from " << init_path << "\n";
    } else {
        model.init_random(master_rng);
    }
    RLModel best_model = model;
    double best_eval_win = -1.0;

    AdamOptimizer pol_opt(PolicyNet::NUM_PARAMS);
    AdamOptimizer val_opt(ValueNet::NUM_PARAMS);
    std::vector<RLModel> league;

    auto t_start = std::chrono::steady_clock::now();

    if (total_iters > 0) {
        std::cout << "=== TRAINING 4-PLAYER BLOKUS RL AGENT (PURE SELF-PLAY PPO + CRITIC) ===\n";
        std::cout << "Threads: " << num_threads << " | Iterations: " << total_iters
                  << " | Batch: " << batch_games << " games (" << (total_iters * batch_games)
                  << " total self-play games)\n";
        std::cout << "Policy params: " << PolicyNet::NUM_PARAMS
                  << " | Value Critic params: " << ValueNet::NUM_PARAMS << "\n\n";

        std::cout << std::left << std::setw(6) << "Iter"
                  << std::right << std::setw(8) << "Games"
                  << std::setw(9) << "Ent"
                  << std::setw(10) << "ValMSE"
                  << std::setw(10) << "SPScore"
                  << std::setw(15) << "vs3xTacWin%"
                  << std::setw(11) << "vs3xTacSc"
                  << std::setw(9) << "Time(s)" << "\n";
        std::cout << std::string(78, '-') << "\n";

        // Baseline check at Iter 0 (untrained random weights or warm-start checkpoint)
        auto ev = eval_1v3(model, false, 0, HeuristicType::PHASE_TACTICIAN, false, 20, num_threads, 50000ULL);
        std::cout << std::left << std::setw(6) << 0
                  << std::right << std::setw(8) << 0
                  << std::fixed << std::setprecision(2)
                  << std::setw(9) << 0.0
                  << std::setprecision(4) << std::setw(10) << 0.0
                  << std::setprecision(1) << std::setw(10) << 0.0
                  << std::setw(14) << ev.win_rate() << "%"
                  << std::setw(11) << ev.avg_score()
                  << std::setw(9) << 0.0 << "\n";
    }

    for (int iter = 1; iter <= total_iters; ++iter) {
        double prog = (double)(iter - 1) / std::max(1, total_iters - 1);
        double lr_pol = 0.004 * (0.2 + 0.8 * 0.5 * (1.0 + std::cos(M_PI * prog)));
        double lr_val = 0.003 * (0.25 + 0.75 * 0.5 * (1.0 + std::cos(M_PI * prog)));
        double ent_beta = 0.025 * (1.0 - 0.82 * prog);
        double sample_temp = 1.15 - 0.25 * prog;

        // 1. Collect batch_games in parallel
        std::vector<GameTrajectory> trajs(batch_games);
        std::atomic<int> next_g{0};

        auto collect_worker = [&](int tid) {
            MoveGen mg;
            std::mt19937_64 rng(master_rng() ^ (0x9e3779b97f4a7c15ULL * (iter * 17 + tid + 1)));
            while (true) {
                int g = next_g.fetch_add(1);
                if (g >= batch_games) break;
                bool use_league = (!league.empty() && (g % 3 == 0));
                trajs[g] = collect_game(model, league, use_league, sample_temp, mg, rng);
            }
        };

        std::vector<std::thread> ths;
        for (int t = 0; t < num_threads; ++t) ths.emplace_back(collect_worker, t);
        for (auto& th : ths) th.join();

        // Flatten steps and normalize advantages
        std::vector<StepRecord> all_steps;
        std::vector<StateValueSample> all_vals;
        double ent_sum = 0.0, sp_score_sum = 0.0;
        for (auto& tr : trajs) {
            ent_sum += tr.mean_entropy;
            sp_score_sum += tr.mean_score;
            for (auto& s : tr.steps) all_steps.push_back(std::move(s));
            for (auto& v : tr.val_samples) all_vals.push_back(std::move(v));
        }

        double adv_mean = 0.0, adv_sq = 0.0;
        for (const auto& s : all_steps) adv_mean += s.advantage;
        adv_mean /= std::max<size_t>(1, all_steps.size());
        for (const auto& s : all_steps) {
            double d = s.advantage - adv_mean;
            adv_sq += d * d;
        }
        double adv_std = std::sqrt(adv_sq / std::max<size_t>(1, all_steps.size()) + 1e-8);
        for (auto& s : all_steps) s.advantage = (s.advantage - adv_mean) / adv_std;

        // 2. PPO-Clip Policy Update (2 epochs, parallel gradient accumulation)
        constexpr int PPO_EPOCHS = 2;
        constexpr double CLIP_EPS = 0.2;

        for (int ep = 0; ep < PPO_EPOCHS; ++ep) {
            std::vector<std::vector<double>> t_grads(num_threads, std::vector<double>(PolicyNet::NUM_PARAMS, 0.0));
            std::atomic<size_t> next_idx{0};

            auto ppo_worker = [&](int tid) {
                MoveGen mg;
                std::vector<int> legal;
                legal.reserve(1024);
                auto& gvec = t_grads[tid];

                std::vector<double> logits;
                std::vector<double> probs;
                std::vector<std::array<double, ACTION_FEAT_DIM>> feats;
                std::vector<std::array<double, POLICY_HIDDEN>> hids;

                while (true) {
                    size_t idx = next_idx.fetch_add(1);
                    if (idx >= all_steps.size()) break;
                    const StepRecord& rec = all_steps[idx];

                    mg.generate(rec.state, rec.player, legal);
                    size_t K = legal.size();
                    if (K <= 1) continue;

                    TurnContext ctx = build_turn_context(rec.state, rec.player);
                    logits.resize(K);
                    probs.resize(K);
                    feats.resize(K);
                    hids.resize(K);

                    int chosen_i = -1;
                    double max_z = -1e18;
                    for (size_t i = 0; i < K; ++i) {
                        if (legal[i] == rec.chosen_move) chosen_i = (int)i;
                        extract_action_features(rec.state, rec.player, legal[i], ctx, feats[i].data());
                        double z = model.policy.forward(feats[i].data(), hids[i].data()) / sample_temp;
                        logits[i] = z;
                        if (z > max_z) max_z = z;
                    }
                    if (chosen_i < 0) continue;

                    double sum_exp = 0.0;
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

                    double new_logp = std::log(std::max(1e-15, probs[chosen_i]));
                    double ratio = std::exp(std::max(-10.0, std::min(10.0, new_logp - rec.old_logp)));
                    double A = rec.advantage;

                    bool clipped = (A > 0.0 && ratio > 1.0 + CLIP_EPS) ||
                                   (A < 0.0 && ratio < 1.0 - CLIP_EPS);
                    double pg_w = clipped ? 0.0 : (ratio * A);

                    // Objective to MAXIMIZE: J = pg_w * log p_chosen + ent_beta * H
                    // Adam performs DESCENT, so accumulate -dJ/dz_raw = -(1/sample_temp) * dJ/dz
                    double inv_temp = 1.0 / sample_temp;
                    for (size_t i = 0; i < K; ++i) {
                        double dJ_dz = pg_w * (((int)i == chosen_i ? 1.0 : 0.0) - probs[i]);
                        if (probs[i] > 1e-15) {
                            dJ_dz += ent_beta * (-probs[i] * (std::log(probs[i]) + ent));
                        }
                        double dLoss_dzraw = -dJ_dz * inv_temp;
                        model.policy.backward_add(feats[i].data(), hids[i].data(), dLoss_dzraw, gvec);
                    }
                }
            };

            std::vector<std::thread> pths;
            for (int t = 0; t < num_threads; ++t) pths.emplace_back(ppo_worker, t);
            for (auto& th : pths) th.join();

            std::vector<double> grad_sum(PolicyNet::NUM_PARAMS, 0.0);
            double inv_n = 1.0 / std::max<size_t>(1, all_steps.size());
            for (int t = 0; t < num_threads; ++t) {
                for (size_t k = 0; k < grad_sum.size(); ++k) grad_sum[k] += t_grads[t][k] * inv_n;
            }
            pol_opt.step(model.policy.params, grad_sum, lr_pol, 1e-4, 2.0);
        }

        // 3. State-Value Critic Update (3 epochs, mini-batched)
        double last_val_mse = 0.0;
        constexpr int VAL_EPOCHS = 3;
        constexpr size_t MB = 512;
        std::vector<size_t> v_order(all_vals.size());
        std::iota(v_order.begin(), v_order.end(), 0);

        for (int ep = 0; ep < VAL_EPOCHS; ++ep) {
            std::shuffle(v_order.begin(), v_order.end(), master_rng);
            double loss_sum = 0.0;
            for (size_t start = 0; start < v_order.size(); start += MB) {
                size_t end = std::min(v_order.size(), start + MB);
                std::vector<double> vgrad(ValueNet::NUM_PARAMS, 0.0);
                for (size_t k = start; k < end; ++k) {
                    const auto& sv = all_vals[v_order[k]];
                    loss_sum += model.value.backward_mse_add(sv.feat, sv.target, vgrad);
                }
                double inv_mb = 1.0 / (double)(end - start);
                for (double& g : vgrad) g *= inv_mb;
                val_opt.step(model.value.params, vgrad, lr_val, 1e-4, 2.0);
            }
            last_val_mse = 2.0 * loss_sum / std::max<size_t>(1, v_order.size());
        }

        // Add snapshot to league periodically
        if (iter % 15 == 0) {
            league.push_back(model);
            if (league.size() > 16) league.erase(league.begin());
        }

        // Periodic held-out evaluation against 3x Phase Tactician (120 balanced-seat games)
        if (iter % 20 == 0 || iter == total_iters) {
            auto ev = eval_1v3(model, false, 0, HeuristicType::PHASE_TACTICIAN, false, 30, num_threads,
                               50000ULL + iter * 131);
            double elapsed = std::chrono::duration<double>(std::chrono::steady_clock::now() - t_start).count();
            std::cout << std::left << std::setw(6) << iter
                      << std::right << std::setw(8) << (iter * batch_games)
                      << std::fixed << std::setprecision(2)
                      << std::setw(9) << (ent_sum / batch_games)
                      << std::setprecision(4) << std::setw(10) << last_val_mse
                      << std::setprecision(1) << std::setw(10) << (sp_score_sum / batch_games)
                      << std::setw(14) << ev.win_rate() << "%"
                      << std::setw(11) << ev.avg_score()
                      << std::setw(9) << elapsed << "\n" << std::flush;

            if (ev.win_rate() > best_eval_win) {
                best_eval_win = ev.win_rate();
                best_model = model;
                best_model.save(out_path);
            }
        }
    }

    // Score Stage-1 best model on both 1-ply (120 games) and MCTS-64 (80 games) vs 3x Phase Tactician
    auto s1_mlp = eval_1v3(best_model, false, 0, HeuristicType::PHASE_TACTICIAN, false, 30, num_threads, 710001ULL);
    auto s1_mcts = eval_1v3(best_model, true, 64, HeuristicType::PHASE_TACTICIAN, false, 20, num_threads, 720001ULL);
    double best_combined = s1_mcts.win_rate() + 0.5 * s1_mlp.win_rate();
    std::cout << "\n[STAGE 1 BEST] MLP-1ply: " << std::fixed << std::setprecision(1)
              << s1_mlp.win_rate() << "% (" << s1_mlp.avg_score() << ") | MCTS-64: "
              << s1_mcts.win_rate() << "% (" << s1_mcts.avg_score() << ") | combined="
              << best_combined << "\n" << std::flush;

    // Stage 2: MCTS Expert Iteration (Policy Distillation + Value Refinement)
    if (ei_games > 0) {
        constexpr int EI_ROUNDS = 2;
        int games_per_round = std::max(4, ei_games / EI_ROUNDS);
        model = best_model;
        AdamOptimizer ei_pol_opt(PolicyNet::NUM_PARAMS);
        AdamOptimizer ei_val_opt(ValueNet::NUM_PARAMS);

        std::cout << "\n=== STAGE 2: MCTS EXPERT ITERATION (" << EI_ROUNDS
                  << " rounds x " << games_per_round << " games, " << ei_sims << " sims/move) ===\n";

        for (int rnd = 1; rnd <= EI_ROUNDS; ++rnd) {
            auto rt0 = std::chrono::steady_clock::now();
            std::vector<EIGameData> gdata(games_per_round);
            std::atomic<int> next_g{0};

            auto ei_collect = [&](int tid) {
                MoveGen mg;
                std::mt19937_64 rng(master_rng() ^ (0x517cc1b727220a95ULL * (rnd * 31 + tid + 1)));
                while (true) {
                    int g = next_g.fetch_add(1);
                    if (g >= games_per_round) break;
                    gdata[g] = collect_ei_game(model, ei_sims, mg, rng);
                }
            };
            std::vector<std::thread> ths;
            for (int t = 0; t < num_threads; ++t) ths.emplace_back(ei_collect, t);
            for (auto& th : ths) th.join();

            std::vector<EIStep> ei_steps;
            std::vector<StateValueSample> ei_vals;
            double sc_sum = 0.0;
            for (auto& gd : gdata) {
                sc_sum += gd.mean_score;
                for (auto& s : gd.steps) ei_steps.push_back(std::move(s));
                for (auto& v : gd.val_samples) ei_vals.push_back(std::move(v));
            }

            // Distill PolicyNet via 4 epochs of cross-entropy against MCTS visit distributions pi
            constexpr int EI_POL_EPOCHS = 4;
            constexpr size_t POL_MB = 256;
            std::vector<size_t> p_order(ei_steps.size());
            std::iota(p_order.begin(), p_order.end(), 0);
            double last_ce = 0.0;

            for (int ep = 0; ep < EI_POL_EPOCHS; ++ep) {
                std::shuffle(p_order.begin(), p_order.end(), master_rng);
                double ce_sum = 0.0;
                for (size_t start = 0; start < p_order.size(); start += POL_MB) {
                    size_t end = std::min(p_order.size(), start + POL_MB);
                    std::vector<std::vector<double>> t_grads(num_threads, std::vector<double>(PolicyNet::NUM_PARAMS, 0.0));
                    std::vector<double> t_ce(num_threads, 0.0);
                    std::atomic<size_t> next_k{start};

                    auto dist_worker = [&](int tid) {
                        auto& gvec = t_grads[tid];
                        std::vector<double> logits, probs;
                        std::vector<std::array<double, ACTION_FEAT_DIM>> feats;
                        std::vector<std::array<double, POLICY_HIDDEN>> hids;
                        while (true) {
                            size_t k = next_k.fetch_add(1);
                            if (k >= end) break;
                            const EIStep& stp = ei_steps[p_order[k]];
                            size_t K = stp.cand_moves.size();
                            if (K <= 1) continue;
                            TurnContext ctx = build_turn_context(stp.state, stp.player);
                            logits.resize(K); probs.resize(K); feats.resize(K); hids.resize(K);
                            double max_z = -1e18;
                            for (size_t i = 0; i < K; ++i) {
                                extract_action_features(stp.state, stp.player, stp.cand_moves[i], ctx, feats[i].data());
                                double z = model.policy.forward(feats[i].data(), hids[i].data());
                                logits[i] = z;
                                if (z > max_z) max_z = z;
                            }
                            double sum_exp = 0.0;
                            for (size_t i = 0; i < K; ++i) {
                                probs[i] = std::exp(logits[i] - max_z);
                                sum_exp += probs[i];
                            }
                            double inv = 1.0 / sum_exp;
                            for (size_t i = 0; i < K; ++i) {
                                probs[i] *= inv;
                                if (stp.target_pi[i] > 1e-12) {
                                    t_ce[tid] -= stp.target_pi[i] * std::log(std::max(1e-15, probs[i]));
                                }
                                double dL_dz = probs[i] - stp.target_pi[i];
                                model.policy.backward_add(feats[i].data(), hids[i].data(), dL_dz, gvec);
                            }
                        }
                    };
                    std::vector<std::thread> pths;
                    for (int t = 0; t < num_threads; ++t) pths.emplace_back(dist_worker, t);
                    for (auto& th : pths) th.join();

                    std::vector<double> gsum(PolicyNet::NUM_PARAMS, 0.0);
                    double inv_mb = 1.0 / std::max<size_t>(1, end - start);
                    for (int t = 0; t < num_threads; ++t) {
                        ce_sum += t_ce[t];
                        for (size_t j = 0; j < gsum.size(); ++j) gsum[j] += t_grads[t][j] * inv_mb;
                    }
                    ei_pol_opt.step(model.policy.params, gsum, 0.0025, 1e-4, 2.0);
                }
                last_ce = ce_sum / std::max<size_t>(1, ei_steps.size());
            }

            // Refine ValueNet via 4 epochs of MSE
            constexpr int EI_VAL_EPOCHS = 4;
            constexpr size_t VMB = 512;
            std::vector<size_t> v_order(ei_vals.size());
            std::iota(v_order.begin(), v_order.end(), 0);
            double last_vmse = 0.0;
            for (int ep = 0; ep < EI_VAL_EPOCHS; ++ep) {
                std::shuffle(v_order.begin(), v_order.end(), master_rng);
                double lsum = 0.0;
                for (size_t start = 0; start < v_order.size(); start += VMB) {
                    size_t end = std::min(v_order.size(), start + VMB);
                    std::vector<double> vg(ValueNet::NUM_PARAMS, 0.0);
                    for (size_t k = start; k < end; ++k) {
                        lsum += model.value.backward_mse_add(ei_vals[v_order[k]].feat, ei_vals[v_order[k]].target, vg);
                    }
                    double inv_mb = 1.0 / (double)(end - start);
                    for (double& g : vg) g *= inv_mb;
                    ei_val_opt.step(model.value.params, vg, 0.002, 1e-4, 2.0);
                }
                last_vmse = 2.0 * lsum / std::max<size_t>(1, v_order.size());
            }

            auto ev_mlp = eval_1v3(model, false, 0, HeuristicType::PHASE_TACTICIAN, false, 30, num_threads, 710001ULL);
            auto ev_mcts = eval_1v3(model, true, 64, HeuristicType::PHASE_TACTICIAN, false, 20, num_threads, 720001ULL);
            double combined = ev_mcts.win_rate() + 0.5 * ev_mlp.win_rate();
            double rdt = std::chrono::duration<double>(std::chrono::steady_clock::now() - rt0).count();

            std::cout << "EI Round " << rnd << " | Steps: " << ei_steps.size()
                      << " | SPSc: " << std::fixed << std::setprecision(1) << (sc_sum / games_per_round)
                      << " | CE: " << std::setprecision(3) << last_ce
                      << " | ValMSE: " << std::setprecision(4) << last_vmse
                      << " | MLP-1ply: " << std::setprecision(1) << ev_mlp.win_rate() << "% (" << ev_mlp.avg_score() << ")"
                      << " | MCTS-64: " << ev_mcts.win_rate() << "% (" << ev_mcts.avg_score() << ")"
                      << " | comb=" << combined
                      << " | " << rdt << "s\n" << std::flush;

            if (combined > best_combined) {
                best_combined = combined;
                best_eval_win = ev_mlp.win_rate();
                best_model = model;
                best_model.save(out_path);
                std::cout << "  -> New best model saved to " << out_path << "!\n" << std::flush;
            }
        }
    }

    std::cout << "\nSaved best checkpoint (combined="
              << std::fixed << std::setprecision(1) << best_combined
              << ") to " << out_path << "\n";

    if (!skip_bench) {
        run_full_benchmarks(best_model, num_threads);
    }
    return 0;
}
