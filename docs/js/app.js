// Blokus AR Coach — lean orchestrator wiring camera/media, CV pipelines, WASM worker client, AR renderer, and dialogs
import { getCoverRect, renderArFrame } from './ar_renderer.js';
import { CoachClient } from './coach_client.js';
import {
  installDialogInvokerFallback,
  loadSaved2P,
  loadSavedCalibration,
  renderPiecesDialogGrid,
  renderSuggestionCard,
  save2P,
  saveCalibration,
} from './dialogs.js';
import {
  DICT,
  detectInitialLang,
  renderCoded,
  saveLang,
  translateAnomaly,
} from './i18n.js';
import { GameTracker } from './game_tracker.js';
import { CloudAuthClient } from './cloud_auth.js';
import {
  MotionGate,
  QuadTracker,
  TemporalGridStabilizer,
  computeHomography,
  detectBoardQuad,
  invert3x3,
  projectPoint,
  rgbToLab,
  sampleCellRgb,
  scanBoardDetailed,
  scanSpreadPiecesFromImageData,
} from './vision.js';

installDialogInvokerFallback();

// Grouped DOM references
const dom = {
  video: document.getElementById('camera-video'),
  canvas: document.getElementById('ar-canvas'),
  ctx: document.getElementById('ar-canvas').getContext('2d'),
  previewCanvas: document.getElementById('piece-preview-canvas'),
  previewCtx: document.getElementById('piece-preview-canvas').getContext('2d'),

  statusBadge: document.getElementById('status-badge'),
  stageToast: document.getElementById('stage-toast'),
  editToolbar: document.getElementById('edit-toolbar'),
  calibBanner: document.getElementById('calib-banner'),
  calibSwatch: document.getElementById('calib-swatch'),
  calibPrompt: document.getElementById('calib-prompt'),
  trackPill: document.getElementById('track-pill'),
  trackPillLabel: document.getElementById('track-pill-label'),

  suggestionCard: document.getElementById('suggestion-card'),
  moveTitleEl: document.getElementById('move-title'),
  moveEngineTagEl: document.getElementById('move-engine-tag'),
  moveReasonsEl: document.getElementById('move-reasons'),
  moveStatsEl: document.getElementById('move-stats'),

  colorPickerEl: document.getElementById('color-picker'),
  btnCloud: document.getElementById('btn-cloud'),
  btnLang: document.getElementById('btn-lang'),
  btnSettings: document.getElementById('btn-settings'),
  btnCamera: document.getElementById('btn-camera'),
  btnCameraLabel: document.getElementById('btn-camera-label'),
  btnScan: document.getElementById('btn-scan'),
  btnScanLabel: document.getElementById('btn-scan-label'),
  btnEdit: document.getElementById('btn-edit'),
  btnPiecesLabel: document.getElementById('btn-pieces-label'),
  btnApplyMove: document.getElementById('btn-apply-move'),
  photoInput: document.getElementById('photo-input'),
  spreadPiecesInput: document.getElementById('spread-pieces-input'),

  piecesDialog: document.getElementById('pieces-dialog'),
  settingsDialog: document.getElementById('settings-dialog'),
  cloudDialog: document.getElementById('cloud-dialog'),
  cloudUserStatus: document.getElementById('cloud-user-status'),
  btnCloudSignIn: document.getElementById('btn-cloud-signin'),
  btnCloudSignOut: document.getElementById('btn-cloud-signout'),
  cloudOpenBrowser: document.getElementById('cloud-open-browser'),
  saveGameTitle: document.getElementById('save-game-title'),
  btnSaveGame: document.getElementById('btn-save-game'),
  btnShareBoard: document.getElementById('btn-share-board'),
  savedGamesList: document.getElementById('saved-games-list'),
  btnUploadFixture: document.getElementById('btn-upload-fixture'),
  btnDeepVision: document.getElementById('btn-deep-vision'),
  piecesGridEl: document.getElementById('pieces-grid'),
  piecesSubtitleEl: document.getElementById('pieces-subtitle'),

  mode2pHintEl: document.getElementById('mode-2p-hint'),
  calibStatusEl: document.getElementById('calib-status'),
  aiModeSelect: document.getElementById('ai-mode-select'),
  chkCloudAi: document.getElementById('chk-cloud-ai'),
  cloudAiStatus: document.getElementById('cloud-ai-status'),
  satSlider: document.getElementById('sat-slider'),
  satValueEl: document.getElementById('sat-value'),
  chkAutoTrack: document.getElementById('chk-auto-track'),
  chkLiveScan: document.getElementById('chk-live-scan'),
  chkShowDots: document.getElementById('chk-show-dots'),
  chkAutoAdvance: document.getElementById('chk-auto-advance'),
  btnUndoMove: document.getElementById('btn-undo-move'),
};

// Offscreen canvas for sampling video/photo pixels
const sampleCanvas = document.createElement('canvas');
const sampleCtx = sampleCanvas.getContext('2d', { willReadFrequently: true });

const state = {
  lang: detectInitialLang(),
  statusKey: 'statusLoading',
  statusVariant: '',

  sourceMode: 'demo',     // 'demo' | 'camera' | 'photo'
  cameraStream: null,
  isFrozen: false,
  frozenCanvas: null,
  photoImage: null,

  editMode: false,
  brushColor: 1,          // 0=Erase, 1=Blue, 2=Yellow, 3=Red, 4=Green
  isPainting: false,
  paintDirty: false,

  calibrating: false,
  calibStep: 0,           // 0=Empty, 1=Blue, 2=Yellow, 3=Red, 4=Green
  calibDraft: [null, null, null, null, null],
  calibration: loadSavedCalibration(),

  twoPlayerMode: loadSaved2P(),
  activePlayer: 0,        // 0=Blue, 1=Yellow, 2=Red, 3=Green
  mctsSims: 96,
  cloudAiEnabled: (() => {
    try { return localStorage.getItem('blokus_ar_cloud_ai') !== '0'; } catch { return true; }
  })(),
  cloudAvailable: false,
  satThreshold: 0.28,
  autoTrackQuad: true,
  trackManualOverride: false,
  trackStatus: 'searching', // 'searching' | 'locked' | 'holding' | 'manual'
  motionHolding: false,
  liveScanEnabled: true,
  showCellDots: true,

  // Tracked stage dimensions so resizeCanvas always rescales quad accurately
  stageW: 0,
  stageH: 0,
  quad: null,
  quadTracker: new QuadTracker(),
  motionGate: new MotionGate(),
  draggingCorner: -1,

  grid: new Uint8Array(400),
  cellProbs: null,        // Uint8Array(2000) for WASM probabilistic repair; null on Demo/Edit
  cellConfidence: null,   // Float32Array(400) for low-confidence AR highlight
  repairedMap: new Map(), // sq -> repaired class value
  stabilizer: new TemporalGridStabilizer(5),
  overrideMask: [-1, -1, -1, -1],

  // Temporal game tracking (move detection, auto-advance, undo)
  tracker: new GameTracker({ liveStableScans: 2 }),
  autoAdvance: true,

  analysis: null,
  selectedRank: 0,
  lastScanTime: 0,
  lastTrackTime: 0,
  toastTimer: null,
};

function t() {
  return DICT[state.lang] || DICT.en;
}

function colorName(id) {
  return t().colors[id] || DICT.en.colors[id];
}

// Centralized transient state reset so camera/photo/demo/clear transitions stay consistent
function resetTransientState({
  resetTracker = false,
  clearProbs = false,
  clearOverrides = false,
  keepManualOverride = false,
} = {}) {
  state.motionHolding = false;
  state.motionGate.reset();
  state.stabilizer.reset();
  if (resetTracker) {
    state.quadTracker.reset();
    if (!keepManualOverride) state.trackManualOverride = false;
    state.trackStatus = state.trackManualOverride ? 'manual' : 'searching';
  }
  if (clearProbs) {
    state.cellProbs = null;
    state.cellConfidence = null;
    state.repairedMap.clear();
  }
  if (clearOverrides) {
    state.overrideMask = [-1, -1, -1, -1];
  }
}

function showToast(msg, isWarn = false, ms = 3200) {
  dom.stageToast.textContent = msg;
  dom.stageToast.classList.toggle('is-warn', isWarn);
  dom.stageToast.hidden = false;
  clearTimeout(state.toastTimer);
  if (ms > 0) {
    state.toastTimer = setTimeout(() => { dom.stageToast.hidden = true; }, ms);
  }
}

function setStatus(statusKey, variant = '') {
  state.statusKey = statusKey;
  state.statusVariant = variant;
  dom.statusBadge.textContent = t()[statusKey] || statusKey;
  dom.statusBadge.classList.remove('is-live', 'is-frozen');
  if (variant) dom.statusBadge.classList.add(variant);
}

function syncTrackPill() {
  const show = (
    state.sourceMode === 'camera' &&
    !state.isFrozen &&
    !state.editMode &&
    !state.calibrating
  );
  dom.trackPill.hidden = !show;
  if (!show) return;

  const tr = t();
  const isManual = !state.autoTrackQuad || state.trackManualOverride;
  const isMotion = !isManual && state.motionHolding;
  const isLocked = !isManual && !isMotion && (state.trackStatus === 'locked' || state.trackStatus === 'holding');

  dom.trackPill.classList.toggle('is-locked', isLocked);
  dom.trackPill.classList.toggle('is-manual', isManual);
  dom.trackPill.classList.toggle('is-motion', isMotion);
  if (isManual) dom.trackPillLabel.textContent = tr.trackManual;
  else if (isMotion) dom.trackPillLabel.textContent = tr.trackMotion;
  else if (isLocked) dom.trackPillLabel.textContent = tr.trackLocked;
  else dom.trackPillLabel.textContent = tr.trackSearching;
}

function syncDynamicLabels() {
  const tr = t();
  dom.statusBadge.textContent = tr[state.statusKey] || state.statusKey;

  if (state.sourceMode === 'camera') {
    dom.btnCameraLabel.textContent = tr.dockDemo;
    dom.btnScanLabel.textContent = state.isFrozen ? tr.dockResumeLive : tr.dockFreezeDeep;
  } else if (state.sourceMode === 'photo') {
    dom.btnCameraLabel.textContent = tr.dockCamera;
    dom.btnScanLabel.textContent = tr.dockRescan;
  } else {
    dom.btnCameraLabel.textContent = tr.dockCamera;
    dom.btnScanLabel.textContent = tr.dockSuggest;
  }

  dom.calibStatusEl.textContent = state.calibration ? tr.calibStatusActive : tr.calibStatusDefault;
  if (dom.chkCloudAi) dom.chkCloudAi.checked = state.cloudAiEnabled;
  if (dom.cloudAiStatus) {
    dom.cloudAiStatus.textContent = state.cloudAvailable ? tr.cloudStatusReady : tr.cloudStatusOffline;
  }

  document.querySelectorAll('.mode-opt').forEach((btn) => {
    const sel = (btn.dataset.setMode === '2p') === state.twoPlayerMode;
    btn.classList.toggle('is-selected', sel);
    btn.setAttribute('aria-checked', sel ? 'true' : 'false');
  });
  if (state.twoPlayerMode) {
    const partner = state.activePlayer ^ 2;
    dom.mode2pHintEl.textContent = tr.mode2pHint(colorName(state.activePlayer), colorName(partner));
    dom.mode2pHintEl.hidden = false;
  } else {
    dom.mode2pHintEl.hidden = true;
  }

  const brushNames = [tr.brushErase, ...tr.colors];
  document.querySelectorAll('.brush-btn').forEach((btn) => {
    btn.setAttribute('aria-label', brushNames[Number(btn.dataset.brush)]);
  });
  dom.editToolbar.setAttribute('aria-label', tr.editBrushAria);

  if (state.calibrating) updateCalibBanner();
  syncTrackPill();
}

function updatePiecesBadge() {
  if (!state.analysis) {
    dom.btnPiecesLabel.textContent = t().dockPieces;
    return;
  }
  const mask = state.analysis.remMasks[state.activePlayer];
  let cnt = 0;
  for (let i = 0; i < 21; i++) if (mask & (1 << i)) cnt++;
  dom.btnPiecesLabel.textContent = `${cnt}/21`;
}

function updateSuggestionUI() {
  renderSuggestionCard({ state, tr: t(), colorName, dom });
}

function renderPiecesModal() {
  renderPiecesDialogGrid({
    state,
    pieceCatalog: coach.pieceCatalog,
    tr: t(),
    colorName,
    dom,
    onTogglePiece: (pieceId) => {
      const base = state.overrideMask[state.activePlayer] >= 0
        ? state.overrideMask[state.activePlayer]
        : state.analysis.remMasks[state.activePlayer];
      state.overrideMask[state.activePlayer] = base ^ (1 << pieceId);
      requestAnalysis(true);
      renderPiecesModal();
    },
  });
}

function applyLanguage(lang, persist = true) {
  state.lang = (lang === 'ja') ? 'ja' : 'en';
  if (persist) saveLang(state.lang);

  const tr = t();
  document.documentElement.lang = state.lang;
  document.title = tr.pageTitle;

  dom.btnLang.textContent = tr.langToggleLabel;
  dom.btnLang.setAttribute('aria-label', tr.langToggleAria);
  dom.btnSettings.setAttribute('aria-label', tr.settingsAria);
  if (dom.btnCloud) dom.btnCloud.setAttribute('aria-label', tr.cloudAria);
  if (dom.saveGameTitle) dom.saveGameTitle.placeholder = tr.cloudSavePlaceholder;
  dom.colorPickerEl.setAttribute('aria-label', tr.colorPickerAria);
  dom.btnUndoMove.setAttribute('aria-label', tr.undoAria);
  const playbookLink = document.getElementById('link-playbook');
  if (playbookLink) {
    playbookLink.href = state.lang === 'ja'
      ? 'https://github.com/n0531m/blokus-playbook/blob/main/PLAYBOOK.ja.md'
      : 'https://github.com/n0531m/blokus-playbook/blob/main/PLAYBOOK.md';
  }

  document.querySelectorAll('.color-chip').forEach((btn) => {
    const id = Number(btn.dataset.color);
    const cname = tr.colors[id];
    btn.setAttribute('aria-label', tr.playAs(cname));
    const lbl = btn.querySelector('[data-color-label]');
    if (lbl) lbl.textContent = cname;
  });

  document.querySelectorAll('[data-i18n]').forEach((el) => {
    const key = el.dataset.i18n;
    if (typeof tr[key] === 'string') el.textContent = tr[key];
  });

  document.querySelectorAll('.lang-opt').forEach((btn) => {
    const sel = btn.dataset.setLang === state.lang;
    btn.classList.toggle('is-selected', sel);
    btn.setAttribute('aria-checked', sel ? 'true' : 'false');
  });

  syncDynamicLabels();
  updatePiecesBadge();
  if (state.analysis) updateSuggestionUI();
  if (dom.piecesDialog.open) renderPiecesModal();
}

function makeDefaultQuad(w, h) {
  const topPad = 56;
  const botReserve = 188;
  const availH = Math.max(180, h - topPad - botReserve);
  const side = Math.min(w * 0.84, availH * 0.90);
  const cx = w * 0.5;
  const cy = topPad + availH * 0.5;
  const half = side * 0.5;
  return [
    { x: cx - half, y: cy - half },
    { x: cx + half, y: cy - half },
    { x: cx + half, y: cy + half },
    { x: cx - half, y: cy + half },
  ];
}

// Track previous stage size explicitly so quad rescales reliably on URL-bar hide/show & rotation
function resizeCanvas() {
  const rect = dom.canvas.parentElement.getBoundingClientRect();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const oldW = state.stageW;
  const oldH = state.stageH;

  dom.canvas.width = Math.max(1, Math.round(rect.width * dpr));
  dom.canvas.height = Math.max(1, Math.round(rect.height * dpr));
  dom.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  if (!state.quad) {
    state.quad = makeDefaultQuad(rect.width, rect.height);
  } else if (oldW > 0 && oldH > 0 && (Math.abs(oldW - rect.width) > 0.5 || Math.abs(oldH - rect.height) > 0.5)) {
    const sx = rect.width / oldW;
    const sy = rect.height / oldH;
    state.quad = state.quad.map((pt) => ({
      x: Math.max(8, Math.min(rect.width - 8, pt.x * sx)),
      y: Math.max(8, Math.min(rect.height - 8, pt.y * sy)),
    }));
  }

  state.stageW = rect.width;
  state.stageH = rect.height;
}

function getActiveMediaInfo() {
  let srcEl = null;
  let srcW = 0, srcH = 0;
  if (state.sourceMode === 'camera') {
    if (state.isFrozen && state.frozenCanvas) {
      srcEl = state.frozenCanvas;
      srcW = srcEl.width;
      srcH = srcEl.height;
    } else if (dom.video.readyState >= 2 && dom.video.videoWidth > 0) {
      srcEl = dom.video;
      srcW = dom.video.videoWidth;
      srcH = dom.video.videoHeight;
    }
  } else if (state.sourceMode === 'photo' && state.photoImage) {
    srcEl = state.photoImage;
    srcW = srcEl.naturalWidth || srcEl.width;
    srcH = srcEl.naturalHeight || srcEl.height;
  }
  if (!srcEl || !srcW || !srcH) return null;
  return { srcEl, srcW, srcH };
}

function drawMediaToSampleCanvas(maxDim = 640) {
  const info = getActiveMediaInfo();
  if (!info) return null;
  const scale = Math.min(1, maxDim / Math.max(info.srcW, info.srcH));
  const sw = Math.max(1, Math.round(info.srcW * scale));
  const sh = Math.max(1, Math.round(info.srcH * scale));
  if (sampleCanvas.width !== sw || sampleCanvas.height !== sh) {
    sampleCanvas.width = sw;
    sampleCanvas.height = sh;
  }
  sampleCtx.drawImage(info.srcEl, 0, 0, sw, sh);
  const imgData = sampleCtx.getImageData(0, 0, sw, sh);
  const cover = getCoverRect(info.srcW, info.srcH, state.stageW || dom.canvas.clientWidth, state.stageH || dom.canvas.clientHeight);
  return { imgData, sw, sh, cover };
}

function imageQuadToStage(imgQuad, sw, sh, cover) {
  const stageW = state.stageW || dom.canvas.clientWidth;
  const stageH = state.stageH || dom.canvas.clientHeight;
  return imgQuad.map((pt) => ({
    x: Math.max(8, Math.min(stageW - 8, cover.ox + (pt.x / sw) * cover.drawW)),
    y: Math.max(8, Math.min(stageH - 8, cover.oy + (pt.y / sh) * cover.drawH)),
  }));
}

function scanActiveMediaFrame(stabilize = false) {
  if (!state.quad) return false;
  const sampled = drawMediaToSampleCanvas(640);
  if (!sampled) return false;
  const { imgData, sw, sh, cover } = sampled;

  const imgQuad = state.quad.map((pt) => ({
    x: ((pt.x - cover.ox) / cover.drawW) * sw,
    y: ((pt.y - cover.oy) / cover.drawH) * sh,
  }));
  const H = computeHomography(imgQuad);
  if (!H) return false;

  if (stabilize) {
    const motion = state.motionGate.check(imgData, H);
    if (!motion.stable) {
      if (!state.motionHolding) {
        state.motionHolding = true;
        syncTrackPill();
      }
      return false;
    }
    if (state.motionHolding) {
      state.motionHolding = false;
      syncTrackPill();
    }
  } else {
    state.motionHolding = false;
    state.motionGate.reset();
  }

  const detailed = scanBoardDetailed(imgData, H, state.satThreshold, state.calibration);
  state.grid = stabilize ? state.stabilizer.push(detailed.grid) : detailed.grid;
  state.cellProbs = detailed.probs;
  state.cellConfidence = detailed.confidence;
  return true;
}

// Continuous ~9Hz handheld board-corner tracker for live camera view
function updateLiveAutoTrack() {
  const sampled = drawMediaToSampleCanvas(320);
  if (!sampled) return;
  const { imgData, sw, sh, cover } = sampled;
  const stageW = state.stageW || dom.canvas.clientWidth;

  const detected = detectBoardQuad(imgData);
  const stageDetected = detected ? imageQuadToStage(detected, sw, sh, cover) : null;
  const res = state.quadTracker.update(stageDetected, state.quad, stageW);

  if (res.quad) state.quad = res.quad;
  if (res.movedPx > 14) {
    state.stabilizer.reset();
    state.motionGate.reset();
  }
  if (state.trackStatus !== res.status) {
    state.trackStatus = res.status;
    syncTrackPill();
  }
}

function autoSnapBoardQuad(silentIfFail = false) {
  if (state.sourceMode === 'demo') {
    if (!silentIfFail) showToast(t().toastAutoSnapDemo, false, 3000);
    return false;
  }
  const sampled = drawMediaToSampleCanvas(480);
  if (!sampled) return false;
  const { imgData, sw, sh, cover } = sampled;

  const detected = detectBoardQuad(imgData);
  if (!detected) {
    if (!silentIfFail) showToast(t().toastAutoSnapFailed, true, 3500);
    return false;
  }

  state.quad = imageQuadToStage(detected, sw, sh, cover);
  resetTransientState({ resetTracker: true });
  state.quadTracker.locked = true;
  state.quadTracker.consecutiveLocks = 2;
  state.trackStatus = 'locked';
  syncTrackPill();
  if (scanActiveMediaFrame(false)) requestAnalysis(true);
  showToast(t().toastAutoSnapped, false, 2800);
  return true;
}

const cloudAuth = new CloudAuthClient({
  onUserChange: (user) => {
    syncCloudUserUI(user);
    if (user && dom.cloudDialog?.open) refreshSavedGames();
  },
});

const coach = new CoachClient({
  onReady: async () => {
    const shareId = new URLSearchParams(window.location.search).get('share');
    if (shareId && /^[a-zA-Z0-9_-]{8,32}$/.test(shareId)) {
      try {
        const res = await fetch(`/api/shares/${encodeURIComponent(shareId)}`);
        if (res.ok) {
          const shared = await res.json();
          if (applyBoardSnapshot(shared)) {
            showToast(t().toastShareLoaded(shared.title || ''), false, 3800);
            return;
          }
        }
      } catch {
        // Fallback silently to demo mode offline
      }
    }
    switchToDemoMode();
    showToast(t().toastInit, false, 4500);
  },
  onDemo: (grid) => {
    state.grid = grid;
    state.tracker.reset(grid);
    syncUndoButton();
    requestAnalysis(true);
  },
  onResult: (_reqId, data, ctx, meta = { update: false, final: true }) => {
    if (meta.update) {
      // Anytime-search refinement of the same board: keep tracker state, toasts and the chosen tab
      state.analysis = data;
      updateSuggestionUI();
      return;
    }
    const moveShown = reconcileTracker(data, ctx);
    state.analysis = data;
    state.selectedRank = 0;

    state.repairedMap.clear();
    if (data.repairs && data.repairs.length > 0) {
      for (const rp of data.repairs) {
        state.repairedMap.set(rp.r * 20 + rp.c, rp.to);
      }
      if ((data.mctsSims > 0 || data.targetSims > 0) && !state.editMode && !state.calibrating) {
        showToast(t().toastRepaired(data.repairs.length), false, 3000);
      }
    }

    updateSuggestionUI();
    updatePiecesBadge();

    if (!moveShown && data.anomalies && data.anomalies.length > 0 && !state.editMode && !state.calibrating) {
      const msg = translateAnomaly(data.anomalies[0].reason, state.lang);
      showToast(t().toastAnomaly(msg), true, 3800);
    }
  },
  onError: (message) => {
    setStatus('statusError');
    showToast(t().toastWasmError(message), true, 0);
  },
  onCloudStatus: ({ available, features }) => {
    state.cloudAvailable = Boolean(available);
    if (dom.btnCloud) dom.btnCloud.hidden = !features?.auth;
    if (dom.btnUploadFixture) dom.btnUploadFixture.hidden = !features?.storage;
    if (dom.btnDeepVision) dom.btnDeepVision.hidden = !features?.vision;
    syncDynamicLabels();
  },
});

function requestAnalysis(useDeepSearch = true) {
  if (!coach.ready) return;
  const sims = useDeepSearch ? state.mctsSims : 0;
  if (useDeepSearch && sims > 0) {
    dom.moveEngineTagEl.textContent = t().thinkingTag;
  }
  // Move detection is paused while painting/calibrating; edits are diffed once on leaving Edit mode
  const trackerEnabled = !state.editMode && !state.calibrating;
  const live = state.sourceMode === 'camera' && !state.isFrozen;
  const prevGrid = trackerEnabled ? state.tracker.prevFor(state.grid, { live }) : null;
  coach.analyze({
    grid: state.grid,
    probs: state.cellProbs,
    prevGrid,
    activePlayer: state.activePlayer,
    autoAdvance: state.autoAdvance,
    mctsSims: sims,
    overrideMasks: state.overrideMask,
    startCorner: -1,
    twoPlayerMode: state.twoPlayerMode,
    localOnly: !useDeepSearch,
    context: { grid: new Uint8Array(state.grid), activePlayer: state.activePlayer, trackerEnabled },
  });
}

function syncUndoButton() {
  dom.btnUndoMove.disabled = !state.tracker.canUndo;
}

function setActivePlayer(colId, { analyze = true } = {}) {
  state.activePlayer = colId;
  document.querySelectorAll('.color-chip').forEach((b) => {
    const sel = Number(b.dataset.color) === colId;
    b.classList.toggle('is-selected', sel);
    b.setAttribute('aria-checked', sel ? 'true' : 'false');
  });
  if (state.editMode) setBrushColor(colId + 1);
  syncDynamicLabels();
  if (analyze) requestAnalysis(true);
}

// Apply a coach result to the temporal tracker; returns true if a move toast was shown
function reconcileTracker(data, ctx) {
  if (!ctx || !ctx.trackerEnabled) return false;
  const ev = state.tracker.commit(ctx.grid, data.transition, ctx.activePlayer);
  syncUndoButton();
  if (ev.type !== 'move') return false;

  const mv = ev.move;
  const tr = t();
  if (state.overrideMask[mv.player] >= 0 && mv.pieceId >= 0) {
    state.overrideMask[mv.player] &= ~(1 << mv.pieceId);
  }
  if (!mv.legal) {
    const why = mv.violations.map((v) => renderCoded(v, state.lang, 'viol')).join(', ');
    showToast(tr.toastIllegalMove(colorName(mv.player), mv.pieceName, why), true, 5200);
    return true;
  }
  // Only follow the auto-advance if the user didn't pick another colour while the request was in flight
  if (data.activePlayer !== state.activePlayer && state.activePlayer === ctx.activePlayer) {
    setActivePlayer(data.activePlayer, { analyze: false });
  }
  if (mv.nextPlayer >= 0) {
    showToast(tr.toastMoveDetected(colorName(mv.player), mv.pieceName, colorName(mv.nextPlayer)), false, 3200);
  } else {
    showToast(tr.toastMoveDetectedEnd(colorName(mv.player), mv.pieceName), false, 4200);
  }
  return true;
}

function undoLastMove() {
  const entry = state.tracker.undo();
  if (!entry) {
    showToast(t().toastNothingToUndo, false, 2000);
    return;
  }
  if (state.sourceMode === 'camera' && !state.isFrozen) {
    // The physical board still shows the piece: keep the scan, only roll back whose turn it is
    state.tracker.rebase(state.grid);
  } else {
    state.grid = entry.grid;
    state.repairedMap.clear();
    state.cellProbs = null;
    state.cellConfidence = null;
  }
  if (entry.move && state.overrideMask[entry.move.player] >= 0 && entry.move.pieceId >= 0) {
    state.overrideMask[entry.move.player] |= (1 << entry.move.pieceId);
  }
  syncUndoButton();
  setActivePlayer(entry.activePlayer);
  showToast(t().toastUndone(colorName(entry.activePlayer)), false, 2400);
}

// 5-Color Brush selection helpers
function setBrushColor(brushVal) {
  state.brushColor = brushVal;
  document.querySelectorAll('.brush-btn').forEach((btn) => {
    const sel = Number(btn.dataset.brush) === brushVal;
    btn.classList.toggle('is-selected', sel);
    btn.setAttribute('aria-pressed', sel ? 'true' : 'false');
  });
}

function setEditMode(enabled) {
  if (enabled && state.calibrating) stopCalibration(false);
  state.editMode = enabled;
  dom.editToolbar.hidden = !enabled;
  dom.btnEdit.classList.toggle('is-active', enabled);
  dom.btnEdit.setAttribute('aria-pressed', enabled ? 'true' : 'false');
  if (enabled) {
    coach.cancel(); // the board is about to change: drop any in-flight deep search
    setBrushColor(state.activePlayer + 1);
    if (state.sourceMode === 'camera' && !state.isFrozen) freezeCameraFrame();
    showToast(t().toastEditOn, false, 3000);
  } else {
    showToast(t().toastEditOff, false, 1600);
    requestAnalysis(true); // diff the edited board against the last committed one
  }
  syncTrackPill();
}

// 5-Tap Lab Color Calibration helpers
function updateCalibBanner() {
  const tr = t();
  const names = [tr.emptyName, ...tr.colors];
  const swatchClasses = ['swatch-erase', 'swatch-blue', 'swatch-yellow', 'swatch-red', 'swatch-green'];
  dom.calibSwatch.className = `swatch ${swatchClasses[state.calibStep]}`;
  dom.calibPrompt.textContent = tr.calibStepPrompt(state.calibStep + 1, 5, names[state.calibStep]);
}

function startCalibration() {
  if (state.sourceMode === 'demo') {
    showToast(t().toastCalibNeedMedia, true, 3500);
    return;
  }
  if (state.editMode) setEditMode(false);
  if (state.sourceMode === 'camera' && !state.isFrozen) freezeCameraFrame();
  state.calibrating = true;
  state.calibStep = 0;
  state.calibDraft = [null, null, null, null, null];
  dom.calibBanner.hidden = false;
  updateCalibBanner();
  syncTrackPill();
}

function stopCalibration(saveResult) {
  state.calibrating = false;
  dom.calibBanner.hidden = true;
  if (saveResult) {
    if (state.calibDraft.every((x) => Array.isArray(x))) {
      state.calibration = state.calibDraft;
      saveCalibration(state.calibration);
      if (scanActiveMediaFrame(false)) requestAnalysis(true);
      showToast(t().toastCalibSaved, false, 3000);
    } else if (state.calibDraft[0] && state.calibDraft.filter(Boolean).length >= 3) {
      const defaults = [
        [92, 0, 0],
        [45, 10, -52],
        [80, -4, 72],
        [48, 62, 34],
        [56, -48, 32],
      ];
      state.calibration = state.calibDraft.map((p, i) => p || defaults[i]);
      saveCalibration(state.calibration);
      if (scanActiveMediaFrame(false)) requestAnalysis(true);
      showToast(t().toastCalibSaved, false, 3000);
    }
  }
  syncDynamicLabels();
}

function stopCamera() {
  if (state.cameraStream) {
    for (const track of state.cameraStream.getTracks()) track.stop();
    state.cameraStream = null;
  }
  dom.video.srcObject = null;
}

async function startCamera() {
  stopCamera();
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    showToast(t().toastCameraUnavailable, true, 4500);
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: 1280 },
        height: { ideal: 960 },
      },
      audio: false,
    });
    state.cameraStream = stream;
    dom.video.srcObject = stream;
    await dom.video.play();
    state.sourceMode = 'camera';
    state.isFrozen = false;
    state.frozenCanvas = null;
    resetTransientState({ resetTracker: true, clearProbs: true });
    state.tracker.reset(null); // first stable live scan becomes the baseline
    syncUndoButton();
    setStatus('statusLive', 'is-live');
    syncDynamicLabels();
    showToast(t().toastCameraHint, false, 4500);
  } catch {
    showToast(t().toastCameraDenied, true, 4500);
  }
}

function freezeCameraFrame() {
  if (state.sourceMode !== 'camera' || dom.video.readyState < 2) return;
  const fc = document.createElement('canvas');
  fc.width = dom.video.videoWidth;
  fc.height = dom.video.videoHeight;
  fc.getContext('2d').drawImage(dom.video, 0, 0);
  state.frozenCanvas = fc;
  state.isFrozen = true;
  state.motionHolding = false;
  setStatus('statusFrozen', 'is-frozen');
  syncDynamicLabels();
  scanActiveMediaFrame(false);
  requestAnalysis(true);
  showToast(t().toastFrozen, false, 3200);
}

function resumeLiveCamera() {
  state.isFrozen = false;
  state.frozenCanvas = null;
  resetTransientState({ resetTracker: true, keepManualOverride: true });
  setStatus('statusLive', 'is-live');
  syncDynamicLabels();
}

function switchToDemoMode() {
  stopCamera();
  if (state.calibrating) stopCalibration(false);
  state.sourceMode = 'demo';
  state.isFrozen = false;
  state.frozenCanvas = null;
  resetTransientState({ resetTracker: true, clearProbs: true, clearOverrides: true });
  setStatus('statusDemo');
  syncDynamicLabels();
  coach.loadDemo();
}

// 60fps main animation + throttled live auto-track & scan loop
function renderLoop(ts) {
  requestAnimationFrame(renderLoop);
  if (document.hidden) return;

  const w = state.stageW || dom.canvas.clientWidth;
  const h = state.stageH || dom.canvas.clientHeight;
  if (w === 0 || h === 0 || !state.quad) return;

  if (state.sourceMode === 'camera') {
    const liveActive = !state.isFrozen && !state.editMode && !state.calibrating && state.draggingCorner === -1;

    // Continuous ~9Hz auto-adjustment of all 4 corners as the user moves/tilts the phone
    if (liveActive && state.autoTrackQuad && !state.trackManualOverride && ts - state.lastTrackTime > 110) {
      state.lastTrackTime = ts;
      updateLiveAutoTrack();
    }

    // Coalesce live scans: never queue a new analyze while worker is busy
    if (liveActive && state.liveScanEnabled && !coach.busy && coach.ready && ts - state.lastScanTime > 260) {
      state.lastScanTime = ts;
      if (scanActiveMediaFrame(true)) {
        requestAnalysis(false);
      }
    }
  }

  renderArFrame(dom.ctx, w, h, ts, state, dom.video);
}

// Pointer gestures: corner dragging, 5-color tap/drag brush painting, and 5-tap Lab calibration
function getPointerPos(e) {
  const rect = dom.canvas.getBoundingClientRect();
  return { x: e.clientX - rect.left, y: e.clientY - rect.top };
}

function screenPosToCell(pos) {
  const H = computeHomography(state.quad);
  const Hinv = H ? invert3x3(H) : null;
  if (!Hinv) return null;
  const uv = projectPoint(Hinv, pos.x, pos.y);
  const c = Math.floor(uv.x * 20);
  const r = Math.floor(uv.y * 20);
  if (r < 0 || r >= 20 || c < 0 || c >= 20) return null;
  return { r, c, sq: r * 20 + c };
}

function paintAtPointer(pos) {
  const cell = screenPosToCell(pos);
  if (!cell) return;
  if (state.grid[cell.sq] !== state.brushColor) {
    state.grid[cell.sq] = state.brushColor;
    state.repairedMap.delete(cell.sq);
    if (state.cellProbs) {
      const off = cell.sq * 5;
      for (let k = 0; k < 5; k++) state.cellProbs[off + k] = (k === state.brushColor ? 255 : 0);
    }
    if (state.cellConfidence) state.cellConfidence[cell.sq] = 1.0;
    state.paintDirty = true;
  }
}

dom.canvas.addEventListener('pointerdown', (e) => {
  const pos = getPointerPos(e);

  if (state.calibrating) {
    const cell = screenPosToCell(pos);
    if (!cell) return;
    const sampled = drawMediaToSampleCanvas();
    if (!sampled) return;
    const imgQuad = state.quad.map((pt) => ({
      x: ((pt.x - sampled.cover.ox) / sampled.cover.drawW) * sampled.sw,
      y: ((pt.y - sampled.cover.oy) / sampled.cover.drawH) * sampled.sh,
    }));
    const H = computeHomography(imgQuad);
    if (!H) return;
    const rgb = sampleCellRgb(sampled.imgData, H, cell.r, cell.c);
    state.calibDraft[state.calibStep] = rgbToLab(rgb.r, rgb.g, rgb.b);
    if (state.calibStep < 4) {
      state.calibStep++;
      updateCalibBanner();
    } else {
      stopCalibration(true);
    }
    return;
  }

  if (state.editMode) {
    state.isPainting = true;
    state.paintDirty = false;
    paintAtPointer(pos);
    dom.canvas.setPointerCapture(e.pointerId);
    return;
  }

  let hit = -1;
  let bestDist = 36;
  for (let i = 0; i < 4; i++) {
    const d = Math.hypot(pos.x - state.quad[i].x, pos.y - state.quad[i].y);
    if (d < bestDist) { bestDist = d; hit = i; }
  }
  if (hit !== -1) {
    state.draggingCorner = hit;
    dom.canvas.setPointerCapture(e.pointerId);
  }
});

dom.canvas.addEventListener('pointermove', (e) => {
  const pos = getPointerPos(e);
  if (state.isPainting && state.editMode) {
    paintAtPointer(pos);
    return;
  }
  if (state.draggingCorner === -1) return;
  const w = state.stageW || dom.canvas.clientWidth;
  const h = state.stageH || dom.canvas.clientHeight;
  state.quad[state.draggingCorner] = {
    x: Math.max(8, Math.min(w - 8, pos.x)),
    y: Math.max(8, Math.min(h - 8, pos.y)),
  };
});

function endPointerAction() {
  if (state.isPainting) {
    state.isPainting = false;
    if (state.paintDirty) {
      state.paintDirty = false;
      requestAnalysis(true);
    }
  }
  if (state.draggingCorner !== -1) {
    state.draggingCorner = -1;
    state.stabilizer.reset();
    if (state.sourceMode === 'photo' || state.isFrozen) {
      if (scanActiveMediaFrame(false)) requestAnalysis(true);
    }
  }
}
dom.canvas.addEventListener('pointerup', endPointerAction);
dom.canvas.addEventListener('pointercancel', endPointerAction);

// UI event bindings
dom.btnLang.addEventListener('click', () => applyLanguage(state.lang === 'en' ? 'ja' : 'en', true));
document.querySelectorAll('.lang-opt').forEach((btn) => {
  btn.addEventListener('click', () => applyLanguage(btn.dataset.setLang, true));
});

document.querySelectorAll('.mode-opt').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.twoPlayerMode = (btn.dataset.setMode === '2p');
    save2P(state.twoPlayerMode);
    syncDynamicLabels();
    requestAnalysis(true);
  });
});

document.querySelectorAll('.brush-btn').forEach((btn) => {
  btn.addEventListener('click', () => setBrushColor(Number(btn.dataset.brush)));
});
document.getElementById('btn-edit-done').addEventListener('click', () => setEditMode(false));

document.getElementById('btn-calib-skip').addEventListener('click', () => {
  if (state.calibStep < 4) {
    state.calibStep++;
    updateCalibBanner();
  } else {
    stopCalibration(true);
  }
});
document.getElementById('btn-calib-cancel').addEventListener('click', () => stopCalibration(false));

document.querySelectorAll('.color-chip').forEach((btn) => {
  btn.addEventListener('click', () => {
    setActivePlayer(Number(btn.dataset.color));
  });
});

document.querySelectorAll('.rank-tabs .rank-tab').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.selectedRank = Number(btn.dataset.rank);
    updateSuggestionUI();
  });
});

dom.btnCamera.addEventListener('click', () => {
  if (state.sourceMode === 'camera') switchToDemoMode();
  else startCamera();
});

dom.btnScan.addEventListener('click', () => {
  if (state.sourceMode === 'camera') {
    if (state.isFrozen) resumeLiveCamera();
    else freezeCameraFrame();
  } else if (state.sourceMode === 'photo') {
    scanActiveMediaFrame(false);
    requestAnalysis(true);
  } else {
    requestAnalysis(true);
  }
});

dom.btnEdit.addEventListener('click', () => setEditMode(!state.editMode));

dom.btnApplyMove.addEventListener('click', () => {
  if (!state.analysis?.moves?.length) return;
  const mv = state.analysis.moves[Math.min(state.selectedRank, state.analysis.moves.length - 1)];
  const colVal = state.activePlayer + 1;
  for (const [r, c] of mv.cells) {
    const sq = r * 20 + c;
    state.grid[sq] = colVal;
    state.repairedMap.delete(sq);
    if (state.cellProbs) {
      const off = sq * 5;
      for (let k = 0; k < 5; k++) state.cellProbs[off + k] = (k === colVal ? 255 : 0);
    }
    if (state.cellConfidence) state.cellConfidence[sq] = 1.0;
  }
  if (state.overrideMask[state.activePlayer] >= 0) {
    state.overrideMask[state.activePlayer] &= ~(1 << mv.pieceId);
  }
  requestAnalysis(true);
  showToast(t().toastApplied(mv.pieceName, colorName(state.activePlayer)), false, 2200);
});

document.getElementById('btn-pieces').addEventListener('click', () => renderPiecesModal());
document.getElementById('btn-scan-spread').addEventListener('click', () => dom.spreadPiecesInput.click());

dom.spreadPiecesInput.addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  if (!file || coach.pieceCatalog.length === 0) return;
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => {
    const scale = Math.min(1, 640 / Math.max(img.naturalWidth, img.naturalHeight));
    const sw = Math.max(1, Math.round(img.naturalWidth * scale));
    const sh = Math.max(1, Math.round(img.naturalHeight * scale));
    sampleCanvas.width = sw;
    sampleCanvas.height = sh;
    sampleCtx.drawImage(img, 0, 0, sw, sh);
    const imgData = sampleCtx.getImageData(0, 0, sw, sh);
    URL.revokeObjectURL(url);

    const res = scanSpreadPiecesFromImageData(
      imgData,
      state.activePlayer,
      coach.pieceCatalog,
      state.satThreshold,
      state.calibration,
    );
    const cname = colorName(state.activePlayer);
    if (res.pieces.length === 0) {
      showToast(t().toastSpreadNone(cname), true, 4200);
      return;
    }

    state.overrideMask[state.activePlayer] = res.detectedMask;
    renderPiecesModal();
    requestAnalysis(true);
    const previewNames = res.pieces.slice(0, 6).map((p) => p.name).join(', ')
      + (res.pieces.length > 6 ? '…' : '');
    showToast(t().toastSpreadDetected(res.pieces.length, cname, previewNames), false, 4500);
  };
  img.src = url;
  dom.spreadPiecesInput.value = '';
});

document.getElementById('btn-reset-overrides').addEventListener('click', () => {
  state.overrideMask[state.activePlayer] = -1;
  requestAnalysis(true);
  renderPiecesModal();
});

document.getElementById('src-camera').addEventListener('click', () => { dom.settingsDialog.close(); startCamera(); });
document.getElementById('src-photo').addEventListener('click', () => { dom.settingsDialog.close(); dom.photoInput.click(); });
document.getElementById('src-demo').addEventListener('click', () => { dom.settingsDialog.close(); switchToDemoMode(); });

dom.photoInput.addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => {
    stopCamera();
    state.sourceMode = 'photo';
    state.photoImage = img;
    state.isFrozen = false;
    resetTransientState({ resetTracker: true, clearProbs: true });
    state.tracker.reset(null);
    syncUndoButton();
    setStatus('statusPhoto', 'is-frozen');
    syncDynamicLabels();
    const snapped = autoSnapBoardQuad(true);
    if (!snapped) {
      if (scanActiveMediaFrame(false)) requestAnalysis(true);
      showToast(t().toastPhotoHint, false, 4000);
    }
    URL.revokeObjectURL(url);
  };
  img.src = url;
  dom.photoInput.value = '';
});

dom.aiModeSelect.addEventListener('change', () => {
  state.mctsSims = Number(dom.aiModeSelect.value);
  requestAnalysis(true);
});

if (dom.chkCloudAi) {
  dom.chkCloudAi.addEventListener('change', () => {
    state.cloudAiEnabled = dom.chkCloudAi.checked;
    try { localStorage.setItem('blokus_ar_cloud_ai', state.cloudAiEnabled ? '1' : '0'); } catch { /* ignore */ }
    coach.setCloudEnabled(state.cloudAiEnabled);
    requestAnalysis(true);
  });
}

dom.satSlider.addEventListener('input', () => {
  state.satThreshold = Number(dom.satSlider.value);
  dom.satValueEl.textContent = state.satThreshold.toFixed(2);
  if (state.sourceMode === 'photo' || state.isFrozen) {
    if (scanActiveMediaFrame(false)) requestAnalysis(true);
  }
});

document.getElementById('btn-start-calib').addEventListener('click', () => {
  dom.settingsDialog.close();
  startCalibration();
});
document.getElementById('btn-reset-calib').addEventListener('click', () => {
  state.calibration = null;
  saveCalibration(null);
  syncDynamicLabels();
  if (state.sourceMode === 'photo' || state.isFrozen) {
    if (scanActiveMediaFrame(false)) requestAnalysis(true);
  }
  showToast(t().toastCalibReset, false, 2600);
});

dom.trackPill.addEventListener('click', () => {
  const isManual = !state.autoTrackQuad || state.trackManualOverride;
  if (isManual) {
    state.autoTrackQuad = true;
    dom.chkAutoTrack.checked = true;
    resetTransientState({ resetTracker: true });
    syncTrackPill();
    showToast(t().toastTrackAutoOn, false, 2800);
  } else {
    state.trackManualOverride = true;
    state.motionHolding = false;
    state.trackStatus = 'manual';
    syncTrackPill();
    showToast(t().toastTrackManual, false, 2800);
  }
});

dom.chkAutoTrack.addEventListener('change', () => {
  state.autoTrackQuad = dom.chkAutoTrack.checked;
  if (state.autoTrackQuad) resetTransientState({ resetTracker: true });
  syncTrackPill();
});
dom.chkLiveScan.addEventListener('change', () => { state.liveScanEnabled = dom.chkLiveScan.checked; });
dom.chkShowDots.addEventListener('change', () => { state.showCellDots = dom.chkShowDots.checked; });
dom.chkAutoAdvance.addEventListener('change', () => { state.autoAdvance = dom.chkAutoAdvance.checked; });
dom.btnUndoMove.addEventListener('click', undoLastMove);

document.getElementById('btn-auto-snap').addEventListener('click', () => {
  dom.settingsDialog.close();
  autoSnapBoardQuad(false);
});
document.getElementById('btn-reset-quad').addEventListener('click', () => {
  state.quad = makeDefaultQuad(state.stageW || dom.canvas.clientWidth, state.stageH || dom.canvas.clientHeight);
  resetTransientState({ resetTracker: true });
  syncTrackPill();
  if (state.sourceMode === 'photo' || state.isFrozen) {
    if (scanActiveMediaFrame(false)) requestAnalysis(true);
  }
  dom.settingsDialog.close();
});
document.getElementById('btn-clear-board').addEventListener('click', () => {
  state.grid.fill(0);
  resetTransientState({ clearProbs: true, clearOverrides: true });
  state.tracker.reset(state.grid); // empty board baseline: next placement is detected as a first move
  syncUndoButton();
  requestAnalysis(true);
  dom.settingsDialog.close();
  showToast(t().toastCleared, false, 2000);
});

// Export the current frame + board corners + (user-corrected) grid as a vision benchmark fixture
const FIXTURE_CHARS = '.BYRG';
function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
document.getElementById('btn-export-fixture').addEventListener('click', () => {
  const sampled = state.sourceMode !== 'demo' && state.quad ? drawMediaToSampleCanvas(1280) : null;
  if (!sampled) {
    showToast(t().toastFixtureNoMedia, true, 3200);
    return;
  }
  const { sw, sh, cover } = sampled;
  const corners = state.quad.map((pt) => ({
    x: Math.round((((pt.x - cover.ox) / cover.drawW) * sw) * 10) / 10,
    y: Math.round((((pt.y - cover.oy) / cover.drawH) * sh) * 10) / 10,
  }));
  const rows = [];
  for (let r = 0; r < 20; r++) {
    let line = '';
    for (let c = 0; c < 20; c++) line += FIXTURE_CHARS[state.grid[r * 20 + c]] ?? '.';
    rows.push(line);
  }
  const name = `blokus-fixture-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}`;
  const meta = {
    image: `${name}.png`,
    corners,
    grid: rows,
    satThreshold: state.satThreshold,
    source: state.sourceMode,
    note: '',
  };
  sampleCanvas.toBlob((blob) => {
    if (!blob) return;
    downloadBlob(blob, `${name}.png`);
    downloadBlob(new Blob([`${JSON.stringify(meta, null, 2)}\n`], { type: 'application/json' }), `${name}.json`);
    showToast(t().toastFixtureSaved(name), false, 4200);
  }, 'image/png');
});

// ---- Cloud Saves, Sharing & Fixture Upload (optional; active only on Cloud Run) ----
function gridToStr(grid) {
  let out = '';
  for (let i = 0; i < 400; i++) out += FIXTURE_CHARS[grid[i]] ?? '.';
  return out;
}

function strToGrid(str) {
  if (typeof str !== 'string' || str.length !== 400) return null;
  const g = new Uint8Array(400);
  for (let i = 0; i < 400; i++) {
    const idx = FIXTURE_CHARS.indexOf(str[i]);
    if (idx < 0) return null;
    g[i] = idx;
  }
  return g;
}

function applyBoardSnapshot(snap) {
  const g = strToGrid(snap?.grid);
  if (!g) return false;
  state.sourceMode = 'demo';
  state.isFrozen = false;
  state.grid = g;
  state.twoPlayerMode = Boolean(snap.twoPlayerMode);
  save2P(state.twoPlayerMode);
  state.activePlayer = Number.isInteger(snap.activePlayer) ? snap.activePlayer : 0;
  resetTransientState({ clearProbs: true, clearOverrides: true });
  state.tracker.reset(state.grid);
  syncUndoButton();
  setStatus('statusDemo');
  setActivePlayer(state.activePlayer, { analyze: false });
  requestAnalysis(true);
  return true;
}

function syncCloudUserUI(user) {
  const tr = t();
  if (!dom.cloudUserStatus) return;
  if (user) {
    dom.cloudUserStatus.textContent = tr.cloudSignedInAs(user.displayName || user.email || user.uid);
    dom.btnCloudSignIn.hidden = true;
    dom.btnCloudSignOut.hidden = false;
    dom.cloudOpenBrowser.hidden = true;
  } else {
    dom.cloudUserStatus.textContent = tr.cloudSignedOut;
    dom.btnCloudSignIn.hidden = false;
    dom.btnCloudSignOut.hidden = true;
    dom.cloudOpenBrowser.hidden = !cloudAuth.needsStandaloneLink;
    dom.cloudOpenBrowser.href = window.location.href;
  }
}

async function refreshSavedGames() {
  if (!dom.savedGamesList) return;
  const tr = t();
  if (!cloudAuth.user) {
    dom.savedGamesList.innerHTML = '';
    const p = document.createElement('p');
    p.className = 'setting-hint';
    p.textContent = tr.cloudNoGames;
    dom.savedGamesList.appendChild(p);
    return;
  }
  try {
    const { games } = await cloudAuth.apiFetch('/api/games');
    dom.savedGamesList.innerHTML = '';
    if (!games || games.length === 0) {
      const p = document.createElement('p');
      p.className = 'setting-hint';
      p.textContent = tr.cloudNoGames;
      dom.savedGamesList.appendChild(p);
      return;
    }
    for (const g of games) {
      const row = document.createElement('div');
      row.className = 'saved-game-item';
      const meta = document.createElement('div');
      meta.className = 'saved-game-meta';
      const titleEl = document.createElement('div');
      titleEl.className = 'saved-game-title';
      titleEl.textContent = g.title;
      const subEl = document.createElement('div');
      subEl.className = 'saved-game-sub';
      subEl.textContent = `${colorName(g.activePlayer)}${g.twoPlayerMode ? ' · 2P' : ' · 4P'}`;
      meta.append(titleEl, subEl);

      const actions = document.createElement('div');
      actions.className = 'saved-game-actions';
      const loadBtn = document.createElement('button');
      loadBtn.type = 'button';
      loadBtn.className = 'secondary-btn';
      loadBtn.textContent = tr.btnLoadGame;
      loadBtn.addEventListener('click', () => {
        if (applyBoardSnapshot(g)) {
          dom.cloudDialog.close();
          showToast(t().toastGameLoaded(g.title), false, 2800);
        }
      });
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'secondary-btn danger-btn';
      delBtn.textContent = tr.btnDeleteGame;
      delBtn.addEventListener('click', async () => {
        try {
          await cloudAuth.apiFetch(`/api/games/${encodeURIComponent(g.id)}`, { method: 'DELETE' });
          showToast(t().toastGameDeleted, false, 2400);
          refreshSavedGames();
        } catch (err) {
          showToast(t().toastShareFailed(err?.message || String(err)), true, 3600);
        }
      });
      actions.append(loadBtn, delBtn);
      row.append(meta, actions);
      dom.savedGamesList.appendChild(row);
    }
  } catch (err) {
    showToast(t().toastShareFailed(err?.message || String(err)), true, 3600);
  }
}

dom.btnCloud?.addEventListener('click', () => {
  cloudAuth.ensureInitialized().then(() => {
    syncCloudUserUI(cloudAuth.user);
    if (cloudAuth.user) refreshSavedGames();
  }).catch(() => {});
});

dom.btnCloudSignIn?.addEventListener('click', async () => {
  try {
    await cloudAuth.signIn();
    syncCloudUserUI(cloudAuth.user);
    if (cloudAuth.user) refreshSavedGames();
  } catch (err) {
    syncCloudUserUI(cloudAuth.user);
    showToast(t().toastShareFailed(err?.message || String(err)), true, 4000);
  }
});

dom.btnCloudSignOut?.addEventListener('click', async () => {
  await cloudAuth.signOut();
  syncCloudUserUI(null);
  refreshSavedGames();
});

dom.btnSaveGame?.addEventListener('click', async () => {
  const title = (dom.saveGameTitle?.value || '').trim() || `Blokus ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`;
  const moveHistory = state.tracker.history
    .filter((h) => h.move)
    .slice(-120)
    .map((h) => ({ player: h.move.player, pieceName: h.move.pieceName || '?', legal: Boolean(h.move.legal) }));
  try {
    await cloudAuth.apiFetch('/api/games', {
      method: 'POST',
      body: {
        title: title.slice(0, 120),
        grid: gridToStr(state.grid),
        activePlayer: state.activePlayer,
        twoPlayerMode: state.twoPlayerMode,
        moveHistory,
      },
    });
    if (dom.saveGameTitle) dom.saveGameTitle.value = '';
    showToast(t().toastGameSaved(title), false, 3000);
    refreshSavedGames();
  } catch (err) {
    syncCloudUserUI(cloudAuth.user);
    showToast(t().toastShareFailed(err?.message || String(err)), true, 4000);
  }
});

dom.btnShareBoard?.addEventListener('click', async () => {
  const title = (dom.saveGameTitle?.value || '').trim() || 'Shared Blokus Board';
  try {
    const res = await cloudAuth.apiFetch('/api/shares', {
      method: 'POST',
      body: {
        title: title.slice(0, 120),
        grid: gridToStr(state.grid),
        activePlayer: state.activePlayer,
        twoPlayerMode: state.twoPlayerMode,
      },
    });
    const url = `${window.location.origin}/?share=${encodeURIComponent(res.shareId)}`;
    await navigator.clipboard?.writeText(url).catch(() => {});
    showToast(t().toastShareCopied, false, 3200);
  } catch (err) {
    syncCloudUserUI(cloudAuth.user);
    showToast(t().toastShareFailed(err?.message || String(err)), true, 4000);
  }
});

dom.btnUploadFixture?.addEventListener('click', () => {
  const sampled = state.sourceMode !== 'demo' && state.quad ? drawMediaToSampleCanvas(1280) : null;
  if (!sampled) {
    showToast(t().toastFixtureNoMedia, true, 3200);
    return;
  }
  const { sw, sh, cover } = sampled;
  const corners = state.quad.map((pt) => ({
    x: Math.round((((pt.x - cover.ox) / cover.drawW) * sw) * 10) / 10,
    y: Math.round((((pt.y - cover.oy) / cover.drawH) * sh) * 10) / 10,
  }));
  const rows = [];
  for (let r = 0; r < 20; r++) {
    let line = '';
    for (let c = 0; c < 20; c++) line += FIXTURE_CHARS[state.grid[r * 20 + c]] ?? '.';
    rows.push(line);
  }
  const imageBase64 = sampleCanvas.toDataURL('image/png');
  cloudAuth.apiFetch('/api/fixtures', {
    method: 'POST',
    body: {
      imageBase64,
      corners,
      grid: rows,
      satThreshold: state.satThreshold,
      source: state.sourceMode,
      note: '',
    },
  }).then((res) => {
    showToast(t().toastFixtureUploaded(res.id), false, 4000);
  }).catch((err) => {
    syncCloudUserUI(cloudAuth.user);
    showToast(t().toastFixtureUploadFailed(err?.message || String(err)), true, 4500);
  });
});

function isConvexQuad(pts) {
  if (!Array.isArray(pts) || pts.length !== 4) return false;
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = pts[i], b = pts[(i + 1) % 4], c = pts[(i + 2) % 4];
    const cr = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (Math.abs(cr) < 1e-3) return false;
    const s = Math.sign(cr);
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
  }
  return true;
}

dom.btnDeepVision?.addEventListener('click', async () => {
  dom.settingsDialog?.close();
  if (state.sourceMode === 'demo') {
    showToast(t().toastDeepVisionDemo, false, 3200);
    return;
  }
  const sampled = drawMediaToSampleCanvas(1024);
  if (!sampled) {
    showToast(t().toastFixtureNoMedia, true, 3200);
    return;
  }
  showToast(t().toastDeepVisionWorking, false, 15000);
  try {
    const imageBase64 = sampleCanvas.toDataURL('image/jpeg', 0.85);
    const body = {
      imageBase64,
      hintGrid: Array.from(state.grid),
      hintProbs: state.cellProbs ? Array.from(state.cellProbs) : null,
      activePlayer: state.activePlayer,
      twoPlayerMode: state.twoPlayerMode,
    };
    const res = await fetch('/api/vision/scan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);

    if (Array.isArray(data.corners) && data.corners.length === 4) {
      const { sw, sh, cover } = sampled;
      const stagePts = data.corners.map((p) => ({
        x: cover.ox + (p.x / 1000) * cover.drawW,
        y: cover.oy + (p.y / 1000) * cover.drawH,
      }));
      if (sw > 0 && sh > 0 && isConvexQuad(stagePts)) {
        state.quad = stagePts;
      }
    }
    if (Array.isArray(data.grid) && data.grid.length === 400) {
      state.grid = Uint8Array.from(data.grid);
      state.cellProbs = null;
      state.repairedMap.clear();
      for (const rp of data.repairs || []) {
        state.repairedMap.set(rp.r * 20 + rp.c, rp.to);
      }
      state.tracker.rebase(state.grid);
      syncUndoButton();
      requestAnalysis(true);
    }
    showToast(t().toastDeepVisionDone((data.repairs || []).length), false, 4000);
  } catch (err) {
    showToast(t().toastDeepVisionFailed(err?.message || String(err)), true, 4500);
  }
});

window.addEventListener('resize', resizeCanvas);

function init() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js', { scope: './' }).catch(() => {});
  }
  applyLanguage(state.lang, false);
  resizeCanvas();
  requestAnimationFrame(renderLoop);
  coach.setCloudEnabled(state.cloudAiEnabled);
  coach.init();
}

init();
