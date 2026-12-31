#include <cassert>
#include <cstdint>
#include <cstring>
#include <iostream>
#include <string>

extern "C" {
void init_engine();
uint8_t* get_grid_ptr();
uint8_t* get_probs_ptr();
const char* get_result_ptr();
void load_demo_board();
int get_piece_catalog();
int analyze_board(int active_player, int mcts_sims, int override_rem_mask,
                  int start_corner_override, int two_player_mode);
uint8_t* get_prev_ptr();
int analyze_transition(int two_player_mode);
int search_start(int active_player, int override_rem_mask, int start_corner_override, int two_player_mode);
int search_step(int n_sims);
void search_stop();
}

static std::string moves_part(const std::string& json) {
    auto pos = json.find("\"moves\":");
    return pos == std::string::npos ? std::string() : json.substr(pos);
}

// Run analyze_transition(prev -> cur) and return JSON
static std::string transition(const uint8_t* prev, const uint8_t* cur) {
    std::memcpy(get_prev_ptr(), prev, 400);
    std::memcpy(get_grid_ptr(), cur, 400);
    analyze_transition(0);
    return std::string(get_result_ptr());
}

static void expect_contains(const std::string& hay, const std::string& needle, const char* ctx) {
    if (hay.find(needle) == std::string::npos) {
        std::cerr << "[FAIL] " << ctx << ": expected substring '" << needle << "' in:\n" << hay << "\n";
        std::abort();
    }
}

static void set_probs_hard(uint8_t* probs, const uint8_t* grid) {
    std::memset(probs, 0, 400 * 5);
    for (int sq = 0; sq < 400; ++sq) {
        uint8_t c = grid[sq];
        if (c <= 4) probs[sq * 5 + c] = 250;
    }
}

int main() {
    init_engine();
    uint8_t* grid = get_grid_ptr();
    uint8_t* probs = get_probs_ptr();

    // 1. Piece catalog completeness (21 pieces, starts with I1, ends with P5/Z5 etc.)
    int cat_len = get_piece_catalog();
    assert(cat_len > 200);
    std::string cat(get_result_ptr());
    expect_contains(cat, "\"id\":0,\"name\":\"I1\",\"size\":1", "catalog I1");
    expect_contains(cat, "\"id\":20,", "catalog 21st piece");
    std::cout << "[TEST] Piece catalog check passed (" << cat_len << " bytes).\n";

    // 2. Demo board analysis: 1-ply RL-MLP & shared PUCT MCTS root search
    load_demo_board();
    analyze_board(0, 0, -1, -1, 0);
    std::string mlp_json(get_result_ptr());
    expect_contains(mlp_json, "\"anomalies\":[]", "demo MLP no anomalies");
    expect_contains(mlp_json, "\"startCorners\":[0,1,2,3]", "demo startCorners");
    expect_contains(mlp_json, "\"turnOrder\":[1,2,3,0]", "demo turnOrder");
    expect_contains(mlp_json, "\"rank\":1", "demo MLP rank 1");
    expect_contains(mlp_json, "\"rank\":3", "demo MLP rank 3");

    analyze_board(0, 32, -1, -1, 0);
    std::string mcts_json(get_result_ptr());
    expect_contains(mcts_json, "\"mctsSims\":32", "demo MCTS sims");
    expect_contains(mcts_json, "\"anomalies\":[]", "demo MCTS no anomalies");
    expect_contains(mcts_json, "\"rank\":1", "demo MCTS rank 1");
    expect_contains(mcts_json, "\"visits\":", "demo MCTS visits");
    std::cout << "[TEST] Demo board RL-MLP & shared PUCT MCTS check passed.\n";

    // 3. 2-Player Classic mode
    analyze_board(0, 24, -1, -1, 1);
    std::string two_p_json(get_result_ptr());
    expect_contains(two_p_json, "\"twoPlayerMode\":true", "2P mode flag");
    expect_contains(two_p_json, "\"rank\":1", "2P mode rank 1");
    std::cout << "[TEST] 2-Player Classic MCTS mode check passed.\n";

    // 3b. Anytime search: 1-ply result first, then 3 slices of 32 sims == one-shot 96 sims
    load_demo_board();
    analyze_board(0, 96, -1, -1, 0);
    std::string oneshot(get_result_ptr());
    search_start(0, -1, -1, 0);
    std::string first(get_result_ptr());
    expect_contains(first, "\"mctsSims\":0,\"searching\":true", "search_start instant result");
    analyze_board(0, 0, -1, -1, 0); // an interleaved one-shot call must not disturb the live search
    assert(search_step(32) == 32);
    expect_contains(std::string(get_result_ptr()), "\"mctsSims\":32,\"searching\":true", "slice 1");
    assert(search_step(32) == 64);
    assert(search_step(32) == 96);
    std::string sliced(get_result_ptr());
    if (moves_part(sliced) != moves_part(oneshot)) {
        std::cerr << "[FAIL] sliced search differs from one-shot\n" << sliced << "\n" << oneshot << "\n";
        std::abort();
    }
    search_stop();
    assert(search_step(8) == -1);
    std::cout << "[TEST] Anytime sliced MCTS == one-shot MCTS (96 sims) check passed.\n";

    // 4. Rotated physical board corner & clockwise turn-order inference (Blue=BL(3), Yellow=TL(0), Red=TR(1), Green=BR(2))
    std::memset(grid, 0, 400);
    std::memset(probs, 0, 400 * 5);
    grid[19 * 20 + 0] = 1;  // Blue I1 at BL (corner 3)
    grid[0 * 20 + 0] = 2;   // Yellow I1 at TL (corner 0)
    grid[0 * 20 + 19] = 3;  // Red I1 at TR (corner 1)
    grid[19 * 20 + 19] = 4; // Green I1 at BR (corner 2)
    analyze_board(0, 0, -1, -1, 0);
    std::string rot_json(get_result_ptr());
    expect_contains(rot_json, "\"startCorners\":[3,0,1,2]", "rotated startCorners");
    expect_contains(rot_json, "\"turnOrder\":[1,2,3,0]", "rotated clockwise turnOrder");
    expect_contains(rot_json, "\"anomalies\":[]", "rotated no anomalies");
    std::cout << "[TEST] Rotated board corner & turn-order check passed.\n";

    // 5. Rule-constrained probabilistic board repair: glared center of Blue X5 cross
    // Place valid corner I2 at (0,0)-(0,1), then an X5 centered at (2,3) whose center cell (2,3) is washed out to Empty
    std::memset(grid, 0, 400);
    grid[0 * 20 + 0] = 1;
    grid[0 * 20 + 1] = 1;
    // Four arms of X5 around (2,3): (1,3), (3,3), (2,2), (2,4) — leaves 4 duplicate I1 anomalies!
    grid[1 * 20 + 3] = 1;
    grid[3 * 20 + 3] = 1;
    grid[2 * 20 + 2] = 1;
    grid[2 * 20 + 4] = 1;
    set_probs_hard(probs, grid);
    // Glared center (2,3) was classified Empty (150) but has plausible Blue probability (95)
    int center_sq = 2 * 20 + 3;
    probs[center_sq * 5 + 0] = 150;
    probs[center_sq * 5 + 1] = 95;
    analyze_board(0, 0, -1, -1, 0);
    std::string repair_json(get_result_ptr());
    expect_contains(repair_json, "\"repairs\":[{\"r\":2,\"c\":3,\"from\":0,\"to\":1}]", "X5 glare repair");
    expect_contains(repair_json, "\"anomalies\":[]", "post-repair zero anomalies");
    std::cout << "[TEST] Probabilistic rule-constrained glare repair check passed.\n";

    // 5b. Multi-cell washout: Blue I5 along row 0 with (0,1),(0,2) glared to Empty leaves an
    // individually valid I1 + I2. Greedy single flips can't see this; beam search restores I5.
    std::memset(grid, 0, 400);
    for (int c = 0; c < 5; ++c) grid[c] = 1;
    grid[1] = 0;
    grid[2] = 0;
    set_probs_hard(probs, grid);
    for (int c : {1, 2}) { probs[c * 5 + 0] = 140; probs[c * 5 + 1] = 115; }
    analyze_board(0, 0, -1, -1, 0);
    std::string washout_json(get_result_ptr());
    expect_contains(washout_json,
                    "\"repairs\":[{\"r\":0,\"c\":1,\"from\":0,\"to\":1},{\"r\":0,\"c\":2,\"from\":0,\"to\":1}]",
                    "I5 2-cell washout joint repair");
    expect_contains(washout_json, "\"anomalies\":[]", "I5 washout zero anomalies");

    // 5c. Same layout but with weak Blue evidence (Empty 240 / Blue 20): the fragments must be kept
    for (int c : {1, 2}) { probs[c * 5 + 0] = 240; probs[c * 5 + 1] = 20; }
    analyze_board(0, 0, -1, -1, 0);
    expect_contains(std::string(get_result_ptr()), "\"repairs\":[]", "weak evidence -> no repair");

    // 5d. A legitimately disconnected position with no ambiguous cells must never be "repaired"
    std::memset(grid, 0, 400);
    grid[0] = 1;
    grid[5 * 20 + 5] = 1;
    grid[5 * 20 + 6] = 1;
    set_probs_hard(probs, grid);
    analyze_board(0, 0, -1, -1, 0);
    expect_contains(std::string(get_result_ptr()), "\"repairs\":[]", "confident scan untouched");
    std::cout << "[TEST] Beam-search multi-cell repair (washout, weak evidence, confident scan) passed.\n";

    // 6. Hard-locked unrecognized 6-cell blob anomaly detection
    std::memset(grid, 0, 400);
    std::memset(probs, 0, 400 * 5);
    for (int c = 0; c < 6; ++c) grid[0 * 20 + c] = 3; // 6-cell Red bar
    analyze_board(2, 0, -1, -1, 0);
    std::string anom_json(get_result_ptr());
    expect_contains(anom_json, "{\"code\":\"unrecognized_shape\",\"size\":6}", "unrecognized 6-cell anomaly code");
    std::cout << "[TEST] Shared component parser anomaly check passed.\n";

    // 7. Override remaining-piece bitmask (only I1 = bit 0 left)
    load_demo_board();
    analyze_board(0, 0, 1, -1, 0);
    std::string ov_json(get_result_ptr());
    expect_contains(ov_json, "\"pieceName\":\"I1\"", "override mask restricts to I1");
    std::cout << "[TEST] Remaining-piece override mask check passed.\n";

    // 7. Temporal move detection & legality (analyze_transition)
    {
        load_demo_board();
        uint8_t demo[400];
        std::memcpy(demo, grid, 400);
        uint8_t cur[400];

        std::string none = transition(demo, demo);
        expect_contains(none, "\"status\":\"none\"", "transition none");

        std::memcpy(cur, demo, 400); cur[9 * 20 + 5] = 1; // Blue I1 diagonal to X5 tip (8,4)
        std::string ok = transition(demo, cur);
        expect_contains(ok, "\"status\":\"move\",\"player\":0", "legal move status");
        expect_contains(ok, "\"pieceName\":\"I1\"", "legal move piece");
        expect_contains(ok, "\"legal\":true", "legal move flag");
        expect_contains(ok, "\"nextPlayer\":1", "Blue -> Yellow next");

        uint8_t after1[400];
        std::memcpy(after1, cur, 400);
        cur[9 * 20 + 3] = 1; // second I1 for Blue
        std::string dup = transition(after1, cur);
        expect_contains(dup, "{\"code\":\"piece_already_used\",\"piece\":\"I1\"}", "duplicate piece violation");

        std::memcpy(cur, demo, 400); cur[8 * 20 + 5] = 1; // edge-touches Blue X5
        expect_contains(transition(demo, cur), "{\"code\":\"edge_contact\"}", "edge contact violation");

        std::memcpy(cur, demo, 400); cur[12 * 20 + 12] = 1; // isolated Blue cell
        expect_contains(transition(demo, cur), "{\"code\":\"no_corner_contact\"}", "no corner contact violation");

        std::memcpy(cur, demo, 400); cur[0] = 0; // removed cell -> resync
        expect_contains(transition(demo, cur), "\"status\":\"changed\"", "changed status");

        std::memcpy(cur, demo, 400); cur[9 * 20 + 5] = 1; cur[10 * 20 + 14] = 2;
        expect_contains(transition(demo, cur), "\"status\":\"multi_color\"", "multi colour status");

        uint8_t empty[400] = {};
        std::memset(cur, 0, 400); cur[0] = 1;
        std::string first = transition(empty, cur);
        expect_contains(first, "\"legal\":true", "first move on corner legal");
        std::memset(cur, 0, 400); cur[5 * 20 + 5] = 1;
        expect_contains(transition(empty, cur), "{\"code\":\"not_on_start_corner\"}", "first move off corner");

        std::memset(cur, 0, 400); cur[0] = 1; cur[1] = 1; cur[2] = 1; cur[3] = 1; cur[4] = 1; cur[5] = 1;
        expect_contains(transition(empty, cur), "{\"code\":\"unknown_shape\",\"size\":6}", "unknown shape");
        std::cout << "[TEST] Temporal transition detection & legality check passed.\n";
    }

    std::cout << "[PASS] All wasm_coach native regression tests passed!\n";
    return 0;
}
