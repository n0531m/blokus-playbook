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

    std::cout << "[PASS] All wasm_coach native regression tests passed!\n";
    return 0;
}
