#!/usr/bin/env python3
"""Convert models/rl_4p_weights.txt into a C++ header compiled directly into WASM."""
from pathlib import Path

src = Path("models/rl_4p_weights.txt")
dst = Path("src/embedded_weights.hpp")

with src.open() as f:
    header = f.readline().strip().split()
    pol = [float(x) for x in f.readline().strip().split()]
    val = [float(x) for x in f.readline().strip().split()]

assert header[0] in ("BLOKUS_RL_V1", "BLOKUS_RL_V2"), f"Unexpected header: {header[0]}"
pin, phid, vin, vhid = map(int, header[1:5])
assert len(pol) == phid * pin + phid + phid + pin
assert len(val) == vhid * vin + vhid + vhid + 1

def fmt_array(name: str, arr: list[float]) -> str:
    lines = [f"inline constexpr double {name}[{len(arr)}] = {{"]
    for i in range(0, len(arr), 8):
        chunk = ", ".join(f"{x:.8g}" for x in arr[i:i+8])
        lines.append(f"    {chunk},")
    lines.append("};")
    return "\n".join(lines)

content = "\n".join([
    "#pragma once",
    "// Auto-generated from models/rl_4p_weights.txt — compiled into binary WASM.",
    "namespace blokus {",
    fmt_array("EMBEDDED_POLICY_PARAMS", pol),
    "",
    fmt_array("EMBEDDED_VALUE_PARAMS", val),
    "} // namespace blokus",
    "",
])
dst.write_text(content)
print(f"Wrote {dst}: policy={len(pol)}, value={len(val)}")
