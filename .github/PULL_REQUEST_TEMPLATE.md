## Summary

<!-- Briefly describe what this pull request changes and why. -->

Closes #

## Verification Checklist

- [ ] `make build` and `make test` pass locally.
- [ ] Core Blokus rules, move generation, shape recognition, and RL/MCTS weights remain compiled inside `docs/wasm/blokus_coach.wasm` (no raw model weights or core AI logic in HTML/JS).
- [ ] If `docs/` changed: EN/JA keys in `docs/js/i18n.js` match, and `CACHE_NAME` / `PRECACHE_ASSETS` in `docs/sw.js` are updated.
- [ ] If `models/rl_4p_weights.txt` or WASM C++ changed: `make wasm` was rebuilt and outputs committed.
- [ ] If live camera AR changed: continuous corner tracking, manual drag override, and real-time perspective projection remain intact.
