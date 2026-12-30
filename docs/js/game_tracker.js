// Temporal game-state tracker: decides when to ask the WASM coach for move detection between the
// last committed board and a new scan, and keeps a move history for undo.
// Pure logic (no DOM) so it is unit-testable in Node. Blokus legality itself lives in WASM.

function gridsEqual(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export class GameTracker {
  /**
   * @param {object} opts
   * @param {number} opts.liveStableScans  identical consecutive live scans required before a diff is
   *                                       submitted (filters hands, flicker and partial placements)
   * @param {number} opts.maxHistory       undo depth
   */
  constructor({ liveStableScans = 2, maxHistory = 120 } = {}) {
    this.liveStableScans = liveStableScans;
    this.maxHistory = maxHistory;
    this.reset(null);
  }

  /** Forget history; optionally adopt `grid` as the committed baseline. */
  reset(grid = null) {
    this.baseline = grid ? new Uint8Array(grid) : null;
    this.history = [];
    this.pending = null;
    this.pendingCount = 0;
  }

  get moveCount() {
    return this.history.filter((h) => h.move).length;
  }

  get canUndo() {
    return this.history.length > 0;
  }

  /**
   * Returns the baseline grid to diff against, or null when no transition should be evaluated yet.
   * @param {Uint8Array} grid   candidate grid about to be analyzed
   * @param {object} opts
   * @param {boolean} opts.live  true for continuous camera scans (requires stability)
   */
  prevFor(grid, { live = false } = {}) {
    if (!this.baseline || gridsEqual(grid, this.baseline)) {
      this.pending = null;
      this.pendingCount = 0;
      return null;
    }
    if (live) {
      if (this.pending && gridsEqual(this.pending, grid)) {
        this.pendingCount++;
      } else {
        this.pending = new Uint8Array(grid);
        this.pendingCount = 1;
      }
      if (this.pendingCount < this.liveStableScans) return null;
    }
    return new Uint8Array(this.baseline);
  }

  /**
   * Reconcile with a coach result.
   * @param {Uint8Array} grid           the exact grid that was analyzed
   * @param {object|null} transition    data.transition from the coach (null if none was requested)
   * @param {number} activePlayerBefore active player before the request
   * @returns {{type:'none'|'baseline'|'move'|'resync', move?:object}}
   */
  commit(grid, transition, activePlayerBefore) {
    if (!this.baseline) {
      this.baseline = new Uint8Array(grid);
      return { type: 'baseline' };
    }
    if (!transition || transition.status === 'none') return { type: 'none' };

    this.history.push({
      grid: this.baseline,
      activePlayer: activePlayerBefore,
      move: transition.status === 'move' ? transition : null,
    });
    if (this.history.length > this.maxHistory) this.history.shift();
    this.baseline = new Uint8Array(grid);
    this.pending = null;
    this.pendingCount = 0;

    if (transition.status === 'move') return { type: 'move', move: transition };
    return { type: 'resync', status: transition.status };
  }

  /** Adopt `grid` as the committed baseline without touching history (e.g. after a live-camera undo). */
  rebase(grid) {
    this.baseline = new Uint8Array(grid);
    this.pending = null;
    this.pendingCount = 0;
  }

  /** Revert to the board/active player before the last committed change. */
  undo() {
    const entry = this.history.pop();
    if (!entry) return null;
    this.baseline = new Uint8Array(entry.grid);
    this.pending = null;
    this.pendingCount = 0;
    return { grid: new Uint8Array(entry.grid), activePlayer: entry.activePlayer, move: entry.move };
  }
}
