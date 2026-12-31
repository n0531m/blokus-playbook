// Persisted preferences, offline dialog Invoker Commands polyfill, suggestion card, and Pieces modal renderer
import { COLORS, drawPieceMini } from './ar_renderer.js';
import { translateReason } from './i18n.js';

const CALIB_STORAGE_KEY = 'blokus_ar_calib_v1';
const MODE_STORAGE_KEY = 'blokus_ar_2p';

export function installDialogInvokerFallback() {
  if (!('commandForElement' in HTMLButtonElement.prototype)) {
    document.addEventListener('click', (e) => {
      const btn = e.target.closest('button[commandfor][command]');
      if (!btn) return;
      const target = document.getElementById(btn.getAttribute('commandfor'));
      if (!target) return;
      const cmd = btn.getAttribute('command');
      if (cmd === 'show-modal' && typeof target.showModal === 'function') {
        if (!target.open) target.showModal();
      } else if (cmd === 'close' && typeof target.close === 'function') {
        target.close();
      }
    });
  }

  // Fallback for browsers without <dialog closedby="any"> light-dismiss support (e.g. Safari)
  if (!('closedBy' in HTMLDialogElement.prototype)) {
    document.querySelectorAll('dialog[closedby="any"]').forEach((dialog) => {
      dialog.addEventListener('click', (event) => {
        if (event.target !== dialog) return;
        const rect = dialog.getBoundingClientRect();
        const inside = (
          rect.top <= event.clientY &&
          event.clientY <= rect.top + rect.height &&
          rect.left <= event.clientX &&
          event.clientX <= rect.left + rect.width
        );
        if (!inside) dialog.close();
      });
    });
  }
}

export function loadSavedCalibration() {
  try {
    const raw = localStorage.getItem(CALIB_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length === 5 && parsed.every((p) => Array.isArray(p) && p.length === 3)) {
      return parsed;
    }
  } catch {
    // Ignore storage errors
  }
  return null;
}

export function saveCalibration(calib) {
  try {
    if (calib) localStorage.setItem(CALIB_STORAGE_KEY, JSON.stringify(calib));
    else localStorage.removeItem(CALIB_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

export function loadSaved2P() {
  try {
    return localStorage.getItem(MODE_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function save2P(flag) {
  try {
    localStorage.setItem(MODE_STORAGE_KEY, flag ? '1' : '0');
  } catch {
    // Ignore storage errors
  }
}

export function renderSuggestionCard({ state, tr, colorName, dom }) {
  const data = state.analysis;
  const color = COLORS[state.activePlayer];
  const cname = colorName(state.activePlayer);

  if (!data || !data.moves || data.moves.length === 0) {
    dom.suggestionCard.hidden = false;
    dom.moveTitleEl.textContent = tr.noLegalTitle(cname);
    dom.moveEngineTagEl.textContent = 'WASM';
    dom.moveReasonsEl.textContent = tr.noLegalHint;
    dom.moveStatsEl.textContent = tr.noLegalStats;
    dom.btnApplyMove.hidden = true;
    dom.previewCtx.clearRect(0, 0, dom.previewCanvas.width, dom.previewCanvas.height);
    document.querySelectorAll('.rank-tabs .rank-tab').forEach((btn, i) => {
      btn.disabled = true;
      btn.textContent = tr.rankTab(i + 1, '');
    });
    return;
  }

  dom.suggestionCard.hidden = false;
  dom.btnApplyMove.hidden = false;
  const idx = Math.min(state.selectedRank, data.moves.length - 1);
  const mv = data.moves[idx];

  dom.moveTitleEl.textContent = tr.moveTitle(mv.pieceName, mv.size);
  const isCloud = data.engine === 'cloud';
  if (data.searching) {
    dom.moveEngineTagEl.textContent = isCloud
      ? tr.engineCloudMctsProgress(data.mctsSims, data.targetSims)
      : tr.engineMctsProgress(data.mctsSims, data.targetSims);
  } else if (data.mctsSims > 0) {
    dom.moveEngineTagEl.textContent = isCloud
      ? tr.engineCloudMcts(data.mctsSims, data.elapsedMs)
      : tr.engineMcts(data.mctsSims, data.elapsedMs);
  } else {
    dom.moveEngineTagEl.textContent = tr.engineMlp(data.elapsedMs);
  }
  dom.moveEngineTagEl.classList.toggle('is-searching', !!data.searching);

  const translatedReasons = mv.reasons.map((r) => translateReason(r, state.lang));
  dom.moveReasonsEl.textContent = translatedReasons.join(' · ');
  dom.moveStatsEl.textContent = tr.moveStats(data.legalCount, data.remSquares[state.activePlayer]);

  drawPieceMini(dom.previewCtx, dom.previewCanvas.width, dom.previewCanvas.height, mv.cells, color.hex);

  document.querySelectorAll('.rank-tabs .rank-tab').forEach((btn, i) => {
    const avail = i < data.moves.length;
    btn.disabled = !avail;
    btn.classList.toggle('is-active', i === idx);
    btn.setAttribute('aria-selected', i === idx ? 'true' : 'false');
    btn.textContent = tr.rankTab(i + 1, avail ? data.moves[i].pieceName : '');
  });
}

export function renderPiecesDialogGrid({ state, pieceCatalog, tr, colorName, dom, onTogglePiece }) {
  if (!state.analysis || pieceCatalog.length === 0) return;
  const color = COLORS[state.activePlayer];
  const activeMask = state.overrideMask[state.activePlayer] >= 0
    ? state.overrideMask[state.activePlayer]
    : state.analysis.remMasks[state.activePlayer];

  dom.piecesSubtitleEl.textContent = tr.piecesSub(colorName(state.activePlayer));
  dom.piecesGridEl.innerHTML = '';

  for (const pc of pieceCatalog) {
    const isRemaining = Boolean(activeMask & (1 << pc.id));
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `piece-tile${isRemaining ? '' : ' is-used'}`;
    btn.setAttribute('aria-pressed', isRemaining ? 'true' : 'false');

    const cnv = document.createElement('canvas');
    cnv.width = 56;
    cnv.height = 44;
    drawPieceMini(cnv.getContext('2d'), 56, 44, pc.cells, color.hex);

    const lbl = document.createElement('span');
    lbl.className = 'piece-tile-label';
    lbl.textContent = `${pc.name} (${pc.size})`;

    btn.appendChild(cnv);
    btn.appendChild(lbl);
    btn.addEventListener('click', () => onTogglePiece(pc.id));
    dom.piecesGridEl.appendChild(btn);
  }
}
