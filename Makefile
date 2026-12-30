CXX      := g++
CXXFLAGS := -O3 -std=c++20 -Wall -Wextra
BUILD    := build

.PHONY: all build sim telemetry clean

all: build

build: $(BUILD)/blokus_sim $(BUILD)/piece_telemetry

$(BUILD)/blokus_sim: src/blokus_sim.cpp
	@mkdir -p $(BUILD)
	$(CXX) $(CXXFLAGS) $< -o $@

$(BUILD)/piece_telemetry: src/piece_telemetry.cpp src/blokus_sim.cpp
	@mkdir -p $(BUILD)
	$(CXX) $(CXXFLAGS) src/piece_telemetry.cpp -o $@

sim: $(BUILD)/blokus_sim
	./$(BUILD)/blokus_sim

telemetry: $(BUILD)/piece_telemetry
	./$(BUILD)/piece_telemetry

clean:
	rm -rf $(BUILD)
