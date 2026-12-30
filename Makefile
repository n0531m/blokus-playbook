CXX      := g++
CXXFLAGS := -O3 -std=c++20 -pthread -Wall -Wextra
BUILD    := build

.PHONY: all build sim telemetry train-rl eval-rl clean

all: build

build: $(BUILD)/blokus_sim $(BUILD)/piece_telemetry $(BUILD)/train_rl

$(BUILD)/blokus_sim: src/blokus_sim.cpp
	@mkdir -p $(BUILD)
	$(CXX) $(CXXFLAGS) $< -o $@

$(BUILD)/piece_telemetry: src/piece_telemetry.cpp src/blokus_sim.cpp
	@mkdir -p $(BUILD)
	$(CXX) $(CXXFLAGS) src/piece_telemetry.cpp -o $@

$(BUILD)/train_rl: src/train_rl.cpp src/rl_agent.hpp src/blokus_engine.hpp
	@mkdir -p $(BUILD)
	$(CXX) $(CXXFLAGS) src/train_rl.cpp -o $@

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
