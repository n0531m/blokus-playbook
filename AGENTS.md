---
description: Standing workflow and architecture rules for the Blokus Playbook & AR Coach repository.
---

# Blokus Playbook — Workspace Rules

## 1. Issue-First Development Workflow
- **Always file a GitHub issue first** before implementing any new feature, enhancement, or bug fix (unless an open issue already tracks it).
- Include clear scope and acceptance criteria in the issue with an appropriate label (`bug` or `enhancement`).
- Reference `Closes #<N>` in the commit message when resolving an issue, and confirm the issue is closed after pushing.

## 2. WebAssembly Logic & Model Privacy
- Keep Blokus rules, move generation, shape recognition, and trained RL/MCTS weights compiled inside `docs/wasm/blokus_coach.wasm` (built via `make wasm`).
- Never embed raw model weights or core game/AI logic in `docs/index.html` or readable client-side JavaScript (`docs/js/*`).

## 3. Bilingual (EN/JA) & Offline PWA Parity
- Every user-facing string in `docs/` must have matching English (`en`) and Japanese (`ja`) entries in `docs/js/i18n.js`.
- Whenever static assets, workers, or WASM files in `docs/` change, bump `CACHE_NAME` in `docs/sw.js` and ensure all required files are listed in `PRECACHE_ASSETS`.

## 4. Live Camera AR Expectations
- In live camera view, board corners must auto-adjust continuously to track the physical board (with effortless manual override on drag) rather than requiring a static, perfectly aligned shot.
- Keep detected pieces and recommended moves projected in real-time perspective following the camera view at 60fps.
