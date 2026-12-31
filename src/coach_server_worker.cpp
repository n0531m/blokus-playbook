// Persistent native C++20 worker process for the Cloud Run backend.
// Links directly against src/wasm_coach.cpp so rules, repair, move generation,
// and embedded RL weights stay 100% identical to the shipped WebAssembly coach.
//
// Line protocol (stdin -> stdout, binary buffers hex-encoded):
//   ANALYZE <reqId> <activePlayer> <targetSims> <overrideMask> <startCorner>
//           <twoPlayerMode> <autoAdvance> <hasPrev> <hasProbs> <sliceSims>
//     <gridHex (800 chars)>
//     [<prevHex (800 chars)>]
//     [<probsHex (4000 chars)>]
//   -> CHUNK <reqId> <simsDone> <final:0|1> <effectivePlayer> <transitionJson|null> <resultJson>
//   -> CANCELLED <reqId>   (if "CANCEL" arrives on stdin between slices)
//
//   REPAIR <reqId> <activePlayer> <overrideMask> <twoPlayerMode> <hasProbs>
//     <gridHex (800 chars)>
//     [<probsHex (4000 chars)>]
//   -> REPAIRED <reqId> <resultJson>
//
//   QUIT
#include <poll.h>
#include <unistd.h>

#include <algorithm>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <iostream>
#include <sstream>
#include <string>

extern "C" {
void init_engine();
uint8_t* get_grid_ptr();
uint8_t* get_probs_ptr();
uint8_t* get_prev_ptr();
const char* get_result_ptr();
void load_demo_board();
int get_piece_catalog();
int analyze_board(int active_player, int mcts_sims, int override_rem_mask,
                  int start_corner_override, int two_player_mode);
int search_start(int active_player, int override_rem_mask,
                 int start_corner_override, int two_player_mode);
int search_step(int n_sims);
void search_stop();
int analyze_transition(int two_player_mode);
}

namespace {

int hex_val(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return 10 + (c - 'a');
    if (c >= 'A' && c <= 'F') return 10 + (c - 'A');
    return -1;
}

bool decode_hex(const std::string& hex, uint8_t* out, size_t expected_len) {
    if (hex.size() != expected_len * 2) return false;
    for (size_t i = 0; i < expected_len; ++i) {
        int hi = hex_val(hex[2 * i]);
        int lo = hex_val(hex[2 * i + 1]);
        if (hi < 0 || lo < 0) return false;
        out[i] = static_cast<uint8_t>((hi << 4) | lo);
    }
    return true;
}

bool read_line(std::string& line) {
    return static_cast<bool>(std::getline(std::cin, line));
}

bool has_stdin_data() {
    struct pollfd pfd{};
    pfd.fd = STDIN_FILENO;
    pfd.events = POLLIN;
    int rc = ::poll(&pfd, 1, 0);
    return rc > 0 && (pfd.revents & (POLLIN | POLLHUP | POLLERR));
}

bool json_has_searching_true(const std::string& json) {
    return json.find("\"searching\":true") != std::string::npos;
}

int parse_next_player_if_legal_move(const std::string& tr) {
    if (tr.find("\"status\":\"move\"") == std::string::npos) return -1;
    if (tr.find("\"legal\":true") == std::string::npos) return -1;
    const std::string key = "\"nextPlayer\":";
    size_t pos = tr.find(key);
    if (pos == std::string::npos) return -1;
    pos += key.size();
    char* end = nullptr;
    long val = std::strtol(tr.c_str() + pos, &end, 10);
    if (end == tr.c_str() + pos || val < 0 || val > 3) return -1;
    return static_cast<int>(val);
}

void emit_line(const std::string& line) {
    std::cout << line << '\n';
    std::cout.flush();
}

void handle_analyze(std::istringstream& iss, std::string& pending_cmd) {
    std::string req_id;
    int active_player = 0, target_sims = 0, override_mask = -1, start_corner = -1;
    int two_p = 0, auto_advance = 1, has_prev = 0, has_probs = 0, slice_sims = 32;
    if (!(iss >> req_id >> active_player >> target_sims >> override_mask >> start_corner
              >> two_p >> auto_advance >> has_prev >> has_probs >> slice_sims)) {
        emit_line("ERROR " + (req_id.empty() ? std::string("0") : req_id) + " bad_args");
        return;
    }

    std::string grid_hex, prev_hex, probs_hex;
    if (!read_line(grid_hex) || !decode_hex(grid_hex, get_grid_ptr(), 400)) {
        emit_line("ERROR " + req_id + " bad_grid");
        return;
    }
    if (has_prev) {
        if (!read_line(prev_hex) || !decode_hex(prev_hex, get_prev_ptr(), 400)) {
            emit_line("ERROR " + req_id + " bad_prev");
            return;
        }
    }
    if (has_probs) {
        if (!read_line(probs_hex) || !decode_hex(probs_hex, get_probs_ptr(), 2000)) {
            emit_line("ERROR " + req_id + " bad_probs");
            return;
        }
    } else {
        std::memset(get_probs_ptr(), 0, 2000);
    }

    std::string transition_json = "null";
    int player = std::clamp(active_player, 0, 3);
    if (has_prev) {
        analyze_transition(two_p ? 1 : 0);
        transition_json = get_result_ptr();
        if (auto_advance) {
            int next_p = parse_next_player_if_legal_move(transition_json);
            if (next_p >= 0) player = next_p;
        }
    }

    target_sims = std::clamp(target_sims, 0, 1024);
    slice_sims = std::clamp(slice_sims, 4, 256);

    search_start(player, override_mask, start_corner, two_p ? 1 : 0);
    std::string first_json = get_result_ptr();
    bool can_search = json_has_searching_true(first_json);
    bool first_final = (target_sims <= 0 || !can_search);

    if (first_final) {
        search_stop();
    }
    emit_line("CHUNK " + req_id + " 0 " + (first_final ? "1" : "0") + " " +
              std::to_string(player) + " " + transition_json + " " + first_json);
    if (first_final) return;

    int done = 0;
    while (done < target_sims) {
        if (has_stdin_data()) {
            std::string ctrl;
            if (!read_line(ctrl)) {
                search_stop();
                return;
            }
            if (ctrl.rfind("CANCEL", 0) == 0) {
                search_stop();
                emit_line("CANCELLED " + req_id);
                return;
            }
            if (ctrl == "QUIT") {
                search_stop();
                pending_cmd = "QUIT";
                return;
            }
            // Any unexpected command gets handled after this search finishes
            if (!ctrl.empty()) {
                pending_cmd = ctrl;
            }
        }
        int n = std::min(slice_sims, target_sims - done);
        int total = search_step(n);
        if (total < 0) {
            search_stop();
            break;
        }
        done = total;
        bool is_final = (done >= target_sims);
        std::string step_json = get_result_ptr();
        if (is_final) {
            search_stop();
        }
        emit_line("CHUNK " + req_id + " " + std::to_string(done) + " " +
                  (is_final ? "1" : "0") + " " + std::to_string(player) + " null " + step_json);
    }
}

void handle_repair(std::istringstream& iss) {
    std::string req_id;
    int active_player = 0, override_mask = -1, two_p = 0, has_probs = 0;
    if (!(iss >> req_id >> active_player >> override_mask >> two_p >> has_probs)) {
        emit_line("ERROR " + (req_id.empty() ? std::string("0") : req_id) + " bad_args");
        return;
    }
    std::string grid_hex, probs_hex;
    if (!read_line(grid_hex) || !decode_hex(grid_hex, get_grid_ptr(), 400)) {
        emit_line("ERROR " + req_id + " bad_grid");
        return;
    }
    if (has_probs) {
        if (!read_line(probs_hex) || !decode_hex(probs_hex, get_probs_ptr(), 2000)) {
            emit_line("ERROR " + req_id + " bad_probs");
            return;
        }
    } else {
        std::memset(get_probs_ptr(), 0, 2000);
    }
    int player = std::clamp(active_player, 0, 3);
    analyze_board(player, 0, override_mask, -1, two_p ? 1 : 0);
    emit_line("REPAIRED " + req_id + " " + get_result_ptr());
}

} // namespace

int main() {
    std::ios::sync_with_stdio(false);
    std::cin.tie(nullptr);

    init_engine();
    emit_line("READY");

    std::string pending_cmd;
    std::string line;
    while (true) {
        if (!pending_cmd.empty()) {
            line = std::move(pending_cmd);
            pending_cmd.clear();
        } else if (!read_line(line)) {
            break;
        }
        if (line.empty()) continue;
        std::istringstream iss(line);
        std::string cmd;
        iss >> cmd;
        if (cmd == "QUIT") {
            break;
        } else if (cmd == "CANCEL") {
            search_stop();
        } else if (cmd == "ANALYZE") {
            handle_analyze(iss, pending_cmd);
        } else if (cmd == "REPAIR") {
            handle_repair(iss);
        } else if (cmd == "PING") {
            emit_line("PONG");
        } else {
            emit_line("ERROR 0 unknown_cmd");
        }
    }
    return 0;
}
