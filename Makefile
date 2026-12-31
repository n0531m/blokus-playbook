CXX      := g++
CXXFLAGS := -O3 -std=c++20 -pthread -Wall -Wextra
BUILD    := build

.PHONY: all build test test-wasm check-wasm bench-vision sim telemetry train-rl eval-rl wasm clean

# Pinned Emscripten version used for the committed docs/wasm artifact (CI uses the same)
EMSDK_VERSION := 3.1.74

all: build

build: $(BUILD)/blokus_sim $(BUILD)/piece_telemetry $(BUILD)/train_rl $(BUILD)/coach_server_worker

wasm:
	python3 scripts/embed_weights.py
	@mkdir -p docs/wasm
	em++ -O3 -std=c++20 src/wasm_coach.cpp -o docs/wasm/blokus_coach.mjs \
		-sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createBlokusCoach \
		-sENVIRONMENT=web,worker,node -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=33554432 \
		-sEXPORTED_FUNCTIONS='["_init_engine","_get_grid_ptr","_get_probs_ptr","_get_result_ptr","_load_demo_board","_get_piece_catalog","_analyze_board","_get_prev_ptr","_analyze_transition","_search_start","_search_step","_search_stop"]' \
		-sEXPORTED_RUNTIME_METHODS='["UTF8ToString","HEAPU8"]'
	python3 scripts/wasm_build_info.py

$(BUILD)/blokus_sim: src/blokus_sim.cpp src/blokus_engine.hpp
	@mkdir -p $(BUILD)
	$(CXX) $(CXXFLAGS) src/blokus_sim.cpp -o $@

$(BUILD)/piece_telemetry: src/piece_telemetry.cpp src/blokus_sim.cpp src/blokus_engine.hpp
	@mkdir -p $(BUILD)
	$(CXX) $(CXXFLAGS) src/piece_telemetry.cpp -o $@

$(BUILD)/train_rl: src/train_rl.cpp src/rl_eval.hpp src/rl_agent.hpp src/blokus_engine.hpp
	@mkdir -p $(BUILD)
	$(CXX) $(CXXFLAGS) src/train_rl.cpp -o $@

$(BUILD)/coach_server_worker: src/coach_server_worker.cpp src/wasm_coach.cpp src/rl_agent.hpp src/blokus_engine.hpp src/embedded_weights.hpp
	@mkdir -p $(BUILD)
	$(CXX) $(CXXFLAGS) src/coach_server_worker.cpp src/wasm_coach.cpp -o $@

$(BUILD)/test_wasm_coach: tests/test_wasm_coach.cpp src/wasm_coach.cpp src/rl_agent.hpp src/blokus_engine.hpp src/embedded_weights.hpp
	@mkdir -p $(BUILD)
	$(CXX) $(CXXFLAGS) tests/test_wasm_coach.cpp src/wasm_coach.cpp -o $@

test: $(BUILD)/blokus_sim $(BUILD)/test_wasm_coach $(BUILD)/coach_server_worker
	./$(BUILD)/blokus_sim --verify-only
	./$(BUILD)/test_wasm_coach
	node tests/test_vision.mjs
	node tests/test_wasm_smoke.mjs
	node tests/test_game_tracker.mjs
	node tests/bench_vision.mjs --self-test
	node tests/test_server.mjs
	python3 scripts/wasm_build_info.py --check

# Smoke-test only the shipped WASM artifact
test-wasm:
	node tests/test_wasm_smoke.mjs

check-wasm:
	python3 scripts/wasm_build_info.py --check

# Real-photo vision benchmark (tests/fixtures/photos/*.png + .json); synthetic self-test first
bench-vision:
	node tests/bench_vision.mjs --self-test
	node tests/bench_vision.mjs -v

sim: $(BUILD)/blokus_sim
	./$(BUILD)/blokus_sim

telemetry: $(BUILD)/piece_telemetry
	./$(BUILD)/piece_telemetry

train-rl: $(BUILD)/train_rl
	./$(BUILD)/train_rl --iters 180 --batch 64 --out models/rl_4p_weights.txt

eval-rl: $(BUILD)/train_rl
	./$(BUILD)/train_rl --eval-only models/rl_4p_weights.txt

clean:
	rm -rf $(BUILD)
