import createBlokusCoach from '../wasm/blokus_coach.mjs';
import {
  computeHomography,
  invert3x3,
  projectPoint,
  rgbToLab,
  sampleCellRgb,
  scanBoardDetailed,
  detectBoardQuad,
  QuadTracker,
  MotionGate,
  TemporalGridStabilizer,
  renderSyntheticTabletop,
  scanSpreadPiecesFromImageData,
} from './vision.js';
import {
  DICT,
  detectInitialLang,
  saveLang,
  translateReason,
  translateAnomaly,
} from './i18n.js';

// Offline-safe local fallback for declarative dialog Invoker Commands (no CDN required)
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

const CALIB_STORAGE_KEY = 'blokus_ar_calib_v1';
const MODE_STORAGE_KEY = 'blokus_ar_2p';

const COLORS = [
  { id: 0, hex: '#2563eb', light: '#93c5fd', fill: 'rgba(37, 99, 235, 0.54)', arFill: 'rgba(37, 99, 235, 0.34)', arStroke: 'rgba(147, 197, 253, 0.88)' },
  { id: 1, hex: '#eab308', light: '#fef08a', fill: 'rgba(234, 179, 8, 0.58)', arFill: 'rgba(234, 179, 8, 0.36)', arStroke: 'rgba(254, 240, 138, 0.92)' },
  { id: 2, hex: '#dc2626', light: '#fca5a5', fill: 'rgba(220, 38, 38, 0.54)', arFill: 'rgba(220, 38, 38, 0.34)', arStroke: 'rgba(252, 165, 165, 0.88)' },
  { id: 3, hex: '#16a34a', light: '#86efac', fill: 'rgba(22, 163, 74, 0.54)', arFill: 'rgba(22, 163, 74, 0.34)', arStroke: 'rgba(134, 239, 172, 0.88)' },
];

// DOM elements
const video = document.getElementById('camera-video');
const canvas = document.getElementById('ar-canvas');
const ctx = canvas.getContext('2d');
const previewCanvas = document.getElementById('piece-preview-canvas');
const previewCtx = previewCanvas.getContext('2d');

const statusBadge = document.getElementById('status-badge');
const stageToast = document.getElementById('stage-toast');
const editToolbar = document.getElementById('edit-toolbar');
const calibBanner = document.getElementById('calib-banner');
const calibSwatch = document.getElementById('calib-swatch');
const calibPrompt = document.getElementById('calib-prompt');
const trackPill = document.getElementById('track-pill');
const trackPillLabel = document.getElementById('track-pill-label');

const suggestionCard = document.getElementById('suggestion-card');
const moveTitleEl = document.getElementById('move-title');
const moveEngineTagEl = document.getElementById('move-engine-tag');
const moveReasonsEl = document.getElementById('move-reasons');
const moveStatsEl = document.getElementById('move-stats');

const colorPickerEl = document.getElementById('color-picker');
const btnLang = document.getElementById('btn-lang');
const btnSettings = document.getElementById('btn-settings');
const btnCamera = document.getElementById('btn-camera');
const btnCameraLabel = document.getElementById('btn-camera-label');
const btnScan = document.getElementById('btn-scan');
const btnScanLabel = document.getElementById('btn-scan-label');
const btnEdit = document.getElementById('btn-edit');
const btnPiecesLabel = document.getElementById('btn-pieces-label');
const btnApplyMove = document.getElementById('btn-apply-move');
const photoInput = document.getElementById('photo-input');
const spreadPiecesInput = document.getElementById('spread-pieces-input');

const piecesDialog = document.getElementById('pieces-dialog');
const settingsDialog = document.getElementById('settings-dialog');
const piecesGridEl = document.getElementById('pieces-grid');
const piecesSubtitleEl = document.getElementById('pieces-subtitle');

const mode2pHintEl = document.getElementById('mode-2p-hint');
const calibStatusEl = document.getElementById('calib-status');
const aiModeSelect = document.getElementById('ai-mode-select');
const satSlider = document.getElementById('sat-slider');
const satValueEl = document.getElementById('sat-value');
const chkAutoTrack = document.getElementById('chk-auto-track');
const chkLiveScan = document.getElementById('chk-live-scan');
const chkShowDots = document.getElementById('chk-show-dots');

// Offscreen canvas for sampling video/photo pixels
const sampleCanvas = document.createElement('canvas');
const sampleCtx = sampleCanvas.getContext('2d', { willReadFrequently: true });

// Engine backend (Web Worker preferred; main-thread fallback)
let worker = null;
let mainWasm = null;
let mainGridPtr = 0;
let mainProbsPtr = 0;
let pieceCatalog = [];

function loadSavedCalibration() {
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

function saveCalibration(calib) {
  try {
    if (calib) localStorage.setItem(CALIB_STORAGE_KEY, JSON.stringify(calib));
    else localStorage.removeItem(CALIB_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

function loadSaved2P() {
  try {
    return localStorage.getItem(MODE_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function save2P(flag) {
  try {
    localStorage.setItem(MODE_STORAGE_KEY, flag ? '1' : '0');
  } catch {
    // Ignore storage errors
  }
}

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

  analysis: null,
  selectedRank: 0,
  lastScanTime: 0,
  lastTrackTime: 0,
  toastTimer: null,

  // Async worker request tracking
  latestRequestId: 0,
  isAnalyzing: false,
  engineReady: false,
};

function t() {
  return DICT[state.lang] || DICT.en;
}

function colorName(id) {
  return t().colors[id] || DICT.en.colors[id];
}

function showToast(msg, isWarn = false, ms = 3200) {
  stageToast.textContent = msg;
  stageToast.classList.toggle('is-warn', isWarn);
  stageToast.hidden = false;
  clearTimeout(state.toastTimer);
  if (ms > 0) {
    state.toastTimer = setTimeout(() => { stageToast.hidden = true; }, ms);
  }
}

function setStatus(statusKey, variant = '') {
  state.statusKey = statusKey;
  state.statusVariant = variant;
  statusBadge.textContent = t()[statusKey] || statusKey;
  statusBadge.classList.remove('is-live', 'is-frozen');
  if (variant) statusBadge.classList.add(variant);
}

function syncDynamicLabels() {
  const tr = t();
  statusBadge.textContent = tr[state.statusKey] || state.statusKey;

  if (state.sourceMode === 'camera') {
    btnCameraLabel.textContent = tr.dockDemo;
    btnScanLabel.textContent = state.isFrozen ? tr.dockResumeLive : tr.dockFreezeDeep;
  } else if (state.sourceMode === 'photo') {
    btnCameraLabel.textContent = tr.dockCamera;
    btnScanLabel.textContent = tr.dockRescan;
  } else {
    btnCameraLabel.textContent = tr.dockCamera;
    btnScanLabel.textContent = tr.dockSuggest;
  }

  // Calibration status text
  calibStatusEl.textContent = state.calibration ? tr.calibStatusActive : tr.calibStatusDefault;

  // 2P mode buttons & partner hint
  document.querySelectorAll('.mode-opt').forEach((btn) => {
    const sel = (btn.dataset.setMode === '2p') === state.twoPlayerMode;
    btn.classList.toggle('is-selected', sel);
    btn.setAttribute('aria-checked', sel ? 'true' : 'false');
  });
  if (state.twoPlayerMode) {
    const partner = state.activePlayer ^ 2;
    mode2pHintEl.textContent = tr.mode2pHint(colorName(state.activePlayer), colorName(partner));
    mode2pHintEl.hidden = false;
  } else {
    mode2pHintEl.hidden = true;
  }

  // Brush aria-labels
  const brushNames = [tr.brushErase, ...tr.colors];
  document.querySelectorAll('.brush-btn').forEach((btn) => {
    const b = Number(btn.dataset.brush);
    btn.setAttribute('aria-label', brushNames[b]);
  });
  editToolbar.setAttribute('aria-label', tr.editBrushAria);

  if (state.calibrating) updateCalibBanner();
  syncTrackPill();
}

function syncTrackPill() {
  const show = (
    state.sourceMode === 'camera' &&
    !state.isFrozen &&
    !state.editMode &&
    !state.calibrating
  );
  trackPill.hidden = !show;
  if (!show) return;

  const tr = t();
  const isManual = !state.autoTrackQuad || state.trackManualOverride;
  const isMotion = !isManual && state.motionHolding;
  const isLocked = !isManual && !isMotion && (state.trackStatus === 'locked' || state.trackStatus === 'holding');

  trackPill.classList.toggle('is-locked', isLocked);
  trackPill.classList.toggle('is-manual', isManual);
  trackPill.classList.toggle('is-motion', isMotion);
  if (isManual) {
    trackPillLabel.textContent = tr.trackManual;
  } else if (isMotion) {
    trackPillLabel.textContent = tr.trackMotion;
  } else if (isLocked) {
    trackPillLabel.textContent = tr.trackLocked;
  } else {
    trackPillLabel.textContent = tr.trackSearching;
  }
}

function applyLanguage(lang, persist = true) {
  state.lang = (lang === 'ja') ? 'ja' : 'en';
  if (persist) saveLang(state.lang);

  const tr = t();
  document.documentElement.lang = state.lang;
  document.title = tr.pageTitle;

  btnLang.textContent = tr.langToggleLabel;
  btnLang.setAttribute('aria-label', tr.langToggleAria);
  btnSettings.setAttribute('aria-label', tr.settingsAria);
  colorPickerEl.setAttribute('aria-label', tr.colorPickerAria);

  document.querySelectorAll('.color-chip').forEach((btn) => {
    const id = Number(btn.dataset.color);
    const cname = tr.colors[id];
    btn.setAttribute('aria-label', tr.playAs(cname));
    const lbl = btn.querySelector('[data-color-label]');
    if (lbl) lbl.textContent = cname;
  });

  document.querySelectorAll('[data-i18n]').forEach((el) => {
    const key = el.dataset.i18n;
    if (typeof tr[key] === 'string') {
      el.textContent = tr[key];
    }
  });

  document.querySelectorAll('.lang-opt').forEach((btn) => {
    const sel = btn.dataset.setLang === state.lang;
    btn.classList.toggle('is-selected', sel);
    btn.setAttribute('aria-checked', sel ? 'true' : 'false');
  });

  syncDynamicLabels();
  updatePiecesBadge();
  if (state.analysis) updateSuggestionUI();
  if (piecesDialog.open) renderPiecesModal();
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
  const rect = canvas.parentElement.getBoundingClientRect();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const oldW = state.stageW;
  const oldH = state.stageH;

  canvas.width = Math.max(1, Math.round(rect.width * dpr));
  canvas.height = Math.max(1, Math.round(rect.height * dpr));
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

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

function getCoverRect(srcW, srcH, dstW, dstH) {
  const srcRatio = srcW / srcH;
  const dstRatio = dstW / dstH;
  let drawW, drawH, ox, oy;
  if (srcRatio > dstRatio) {
    drawH = dstH;
    drawW = dstH * srcRatio;
    ox = (dstW - drawW) * 0.5;
    oy = 0;
  } else {
    drawW = dstW;
    drawH = dstW / srcRatio;
    ox = 0;
    oy = (dstH - drawH) * 0.5;
  }
  return { ox, oy, drawW, drawH };
}

function getActiveMediaInfo() {
  let srcEl = null;
  let srcW = 0, srcH = 0;
  if (state.sourceMode === 'camera') {
    if (state.isFrozen && state.frozenCanvas) {
      srcEl = state.frozenCanvas;
      srcW = srcEl.width;
      srcH = srcEl.height;
    } else if (video.readyState >= 2 && video.videoWidth > 0) {
      srcEl = video;
      srcW = video.videoWidth;
      srcH = video.videoHeight;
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
  const cover = getCoverRect(info.srcW, info.srcH, state.stageW || canvas.clientWidth, state.stageH || canvas.clientHeight);
  return { imgData, sw, sh, cover };
}

function imageQuadToStage(imgQuad, sw, sh, cover) {
  const stageW = state.stageW || canvas.clientWidth;
  const stageH = state.stageH || canvas.clientHeight;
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

  // During live continuous camera scanning, pause board color updates while a hand crosses the board
  // (the AR overlay itself keeps smoothly following the camera quad at 60fps!)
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
  const stageW = state.stageW || canvas.clientWidth;

  const detected = detectBoardQuad(imgData);
  const stageDetected = detected ? imageQuadToStage(detected, sw, sh, cover) : null;
  const res = state.quadTracker.update(stageDetected, state.quad, stageW);

  if (res.quad) {
    state.quad = res.quad;
  }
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
  state.trackManualOverride = false;
  state.quadTracker.reset();
  state.quadTracker.locked = true;
  state.quadTracker.consecutiveLocks = 2;
  state.trackStatus = 'locked';
  state.motionGate.reset();
  syncTrackPill();
  state.stabilizer.reset();
  if (scanActiveMediaFrame(false)) requestAnalysis(true);
  showToast(t().toastAutoSnapped, false, 2800);
  return true;
}

// Dispatch analysis to Web Worker (non-blocking) or main-thread fallback
function requestAnalysis(useDeepSearch = true) {
  if (!state.engineReady) return;
  const sims = useDeepSearch ? state.mctsSims : 0;
  const ovMask = state.overrideMask[state.activePlayer];
  const reqId = ++state.latestRequestId;

  if (useDeepSearch && sims > 0) {
    moveEngineTagEl.textContent = t().thinkingTag;
  }

  if (worker) {
    state.isAnalyzing = true;
    const gridCopy = new Uint8Array(state.grid);
    const probsCopy = state.cellProbs ? new Uint8Array(state.cellProbs) : null;
    const transfers = probsCopy ? [gridCopy.buffer, probsCopy.buffer] : [gridCopy.buffer];
    worker.postMessage(
      {
        type: 'analyze',
        requestId: reqId,
        grid: gridCopy,
        probs: probsCopy,
        activePlayer: state.activePlayer,
        mctsSims: sims,
        overrideMask: ovMask,
        startCorner: -1,
        twoPlayerMode: state.twoPlayerMode,
      },
      transfers,
    );
    return;
  }

  // Main-thread fallback
  if (!mainWasm) return;
  mainWasm.HEAPU8.set(state.grid, mainGridPtr);
  if (state.cellProbs && state.cellProbs.length === 2000) {
    mainWasm.HEAPU8.set(state.cellProbs, mainProbsPtr);
  } else {
    mainWasm.HEAPU8.fill(0, mainProbsPtr, mainProbsPtr + 2000);
  }
  const t0 = performance.now();
  mainWasm._analyze_board(state.activePlayer, sims, ovMask, -1, state.twoPlayerMode ? 1 : 0);
  const elapsed = Math.round(performance.now() - t0);
  const data = JSON.parse(mainWasm.UTF8ToString(mainWasm._get_result_ptr()));
  data.elapsedMs = elapsed;
  handleAnalysisResult(reqId, data);
}

function handleAnalysisResult(reqId, data) {
  if (reqId !== state.latestRequestId) return;
  state.isAnalyzing = false;
  state.analysis = data;
  state.selectedRank = 0;

  state.repairedMap.clear();
  if (data.repairs && data.repairs.length > 0) {
    for (const rp of data.repairs) {
      state.repairedMap.set(rp.r * 20 + rp.c, rp.to);
    }
    if (data.mctsSims > 0 && !state.editMode && !state.calibrating) {
      showToast(t().toastRepaired(data.repairs.length), false, 3000);
    }
  }

  updateSuggestionUI();
  updatePiecesBadge();

  if (data.anomalies && data.anomalies.length > 0 && !state.editMode && !state.calibrating) {
    const first = data.anomalies[0];
    const msg = translateAnomaly(first.reason, state.lang);
    showToast(t().toastAnomaly(msg), true, 3800);
  }
}

function updatePiecesBadge() {
  if (!state.analysis) {
    btnPiecesLabel.textContent = t().dockPieces;
    return;
  }
  const mask = state.analysis.remMasks[state.activePlayer];
  let cnt = 0;
  for (let i = 0; i < 21; i++) if (mask & (1 << i)) cnt++;
  btnPiecesLabel.textContent = `${cnt}/21`;
}

function drawPieceMini(targetCtx, w, h, cells, colorHex) {
  targetCtx.clearRect(0, 0, w, h);
  if (!cells || cells.length === 0) return;
  let minR = 99, maxR = -1, minC = 99, maxC = -1;
  for (const [r, c] of cells) {
    if (r < minR) minR = r;
    if (r > maxR) maxR = r;
    if (c < minC) minC = c;
    if (c > maxC) maxC = c;
  }
  const rows = maxR - minR + 1;
  const cols = maxC - minC + 1;
  const pad = 6;
  const cellSize = Math.min((w - pad * 2) / Math.max(rows, cols), 12);
  const ox = (w - cols * cellSize) * 0.5;
  const oy = (h - rows * cellSize) * 0.5;

  targetCtx.fillStyle = colorHex;
  targetCtx.strokeStyle = 'rgba(255,255,255,0.45)';
  targetCtx.lineWidth = 1;
  for (const [r, c] of cells) {
    const x = ox + (c - minC) * cellSize;
    const y = oy + (r - minR) * cellSize;
    targetCtx.fillRect(x + 0.5, y + 0.5, cellSize - 1, cellSize - 1);
    targetCtx.strokeRect(x + 0.5, y + 0.5, cellSize - 1, cellSize - 1);
  }
}

function updateSuggestionUI() {
  const tr = t();
  const data = state.analysis;
  const color = COLORS[state.activePlayer];
  const cname = colorName(state.activePlayer);

  if (!data || !data.moves || data.moves.length === 0) {
    suggestionCard.hidden = false;
    moveTitleEl.textContent = tr.noLegalTitle(cname);
    moveEngineTagEl.textContent = 'WASM';
    moveReasonsEl.textContent = tr.noLegalHint;
    moveStatsEl.textContent = tr.noLegalStats;
    btnApplyMove.hidden = true;
    previewCtx.clearRect(0, 0, previewCanvas.width, previewCanvas.height);
    document.querySelectorAll('.rank-tab').forEach((btn, i) => {
      btn.disabled = true;
      btn.textContent = tr.rankTab(i + 1, '');
    });
    return;
  }

  suggestionCard.hidden = false;
  btnApplyMove.hidden = false;
  const idx = Math.min(state.selectedRank, data.moves.length - 1);
  const mv = data.moves[idx];

  moveTitleEl.textContent = tr.moveTitle(mv.pieceName, mv.size);
  moveEngineTagEl.textContent = data.mctsSims > 0
    ? tr.engineMcts(data.mctsSims, data.elapsedMs)
    : tr.engineMlp(data.elapsedMs);

  const translatedReasons = mv.reasons.map((r) => translateReason(r, state.lang));
  moveReasonsEl.textContent = translatedReasons.join(' · ');
  moveStatsEl.textContent = tr.moveStats(data.legalCount, data.remSquares[state.activePlayer]);

  drawPieceMini(previewCtx, previewCanvas.width, previewCanvas.height, mv.cells, color.hex);

  document.querySelectorAll('.rank-tab').forEach((btn, i) => {
    const avail = i < data.moves.length;
    btn.disabled = !avail;
    btn.classList.toggle('is-active', i === idx);
    btn.setAttribute('aria-selected', i === idx ? 'true' : 'false');
    btn.textContent = tr.rankTab(i + 1, avail ? data.moves[i].pieceName : '');
  });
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
  editToolbar.hidden = !enabled;
  btnEdit.classList.toggle('is-active', enabled);
  btnEdit.setAttribute('aria-pressed', enabled ? 'true' : 'false');
  if (enabled) {
    setBrushColor(state.activePlayer + 1);
    if (state.sourceMode === 'camera' && !state.isFrozen) freezeCameraFrame();
    showToast(t().toastEditOn, false, 3000);
  } else {
    showToast(t().toastEditOff, false, 1600);
  }
  syncTrackPill();
}

// 5-Tap Lab Color Calibration helpers
function updateCalibBanner() {
  const tr = t();
  const names = [tr.emptyName, ...tr.colors];
  const swatchClasses = ['swatch-erase', 'swatch-blue', 'swatch-yellow', 'swatch-red', 'swatch-green'];
  calibSwatch.className = `swatch ${swatchClasses[state.calibStep]}`;
  calibPrompt.textContent = tr.calibStepPrompt(state.calibStep + 1, 5, names[state.calibStep]);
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
  calibBanner.hidden = false;
  updateCalibBanner();
  syncTrackPill();
}

function stopCalibration(saveResult) {
  state.calibrating = false;
  calibBanner.hidden = true;
  if (saveResult) {
    // Only persist if all 5 prototypes captured; otherwise fall back to existing or default
    if (state.calibDraft.every((x) => Array.isArray(x))) {
      state.calibration = state.calibDraft;
      saveCalibration(state.calibration);
      if (scanActiveMediaFrame(false)) requestAnalysis(true);
      showToast(t().toastCalibSaved, false, 3000);
    } else if (state.calibDraft[0] && state.calibDraft.filter(Boolean).length >= 3) {
      // Fill skipped steps with canonical Blokus Lab defaults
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
    video.srcObject = stream;
    await video.play();
    state.sourceMode = 'camera';
    state.isFrozen = false;
    state.frozenCanvas = null;
    state.trackManualOverride = false;
    state.trackStatus = 'searching';
    state.motionHolding = false;
    state.quadTracker.reset();
    state.motionGate.reset();
    state.stabilizer.reset();
    state.repairedMap.clear();
    setStatus('statusLive', 'is-live');
    syncDynamicLabels();
    showToast(t().toastCameraHint, false, 4500);
  } catch {
    showToast(t().toastCameraDenied, true, 4500);
  }
}

function stopCamera() {
  if (state.cameraStream) {
    for (const track of state.cameraStream.getTracks()) track.stop();
    state.cameraStream = null;
  }
  video.srcObject = null;
}

function freezeCameraFrame() {
  if (state.sourceMode !== 'camera' || video.readyState < 2) return;
  const fc = document.createElement('canvas');
  fc.width = video.videoWidth;
  fc.height = video.videoHeight;
  fc.getContext('2d').drawImage(video, 0, 0);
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
  state.motionHolding = false;
  state.quadTracker.reset();
  state.motionGate.reset();
  state.trackStatus = state.trackManualOverride ? 'manual' : 'searching';
  state.stabilizer.reset();
  setStatus('statusLive', 'is-live');
  syncDynamicLabels();
}

function switchToDemoMode() {
  stopCamera();
  if (state.calibrating) stopCalibration(false);
  state.sourceMode = 'demo';
  state.isFrozen = false;
  state.frozenCanvas = null;
  state.motionHolding = false;
  state.cellProbs = null;
  state.cellConfidence = null;
  state.repairedMap.clear();
  state.overrideMask = [-1, -1, -1, -1];
  setStatus('statusDemo');
  syncDynamicLabels();

  if (worker) {
    worker.postMessage({ type: 'load_demo', requestId: state.latestRequestId });
  } else if (mainWasm) {
    mainWasm._load_demo_board();
    state.grid = new Uint8Array(mainWasm.HEAPU8.subarray(mainGridPtr, mainGridPtr + 400));
    requestAnalysis(true);
  }
}

// Render the full AR frame (60fps non-blocking)
function renderLoop(ts) {
  requestAnimationFrame(renderLoop);
  if (document.hidden) return;

  const w = state.stageW || canvas.clientWidth;
  const h = state.stageH || canvas.clientHeight;
  if (w === 0 || h === 0 || !state.quad) return;

  ctx.clearRect(0, 0, w, h);

  if (state.sourceMode === 'camera') {
    const srcEl = (state.isFrozen && state.frozenCanvas) ? state.frozenCanvas : video;
    const sw = (state.isFrozen && state.frozenCanvas) ? srcEl.width : video.videoWidth;
    const sh = (state.isFrozen && state.frozenCanvas) ? srcEl.height : video.videoHeight;
    if (sw > 0 && sh > 0) {
      const cover = getCoverRect(sw, sh, w, h);
      ctx.drawImage(srcEl, cover.ox, cover.oy, cover.drawW, cover.drawH);
    }
    const liveActive = !state.isFrozen && !state.editMode && !state.calibrating && state.draggingCorner === -1;

    // Continuous ~9Hz auto-adjustment of all 4 corners as the user moves/tilts the phone
    if (liveActive && state.autoTrackQuad && !state.trackManualOverride && ts - state.lastTrackTime > 110) {
      state.lastTrackTime = ts;
      updateLiveAutoTrack();
    }

    // Coalesce live scans: never queue a new analyze while worker is busy
    if (liveActive && state.liveScanEnabled && !state.isAnalyzing && state.engineReady) {
      if (ts - state.lastScanTime > 260) {
        state.lastScanTime = ts;
        if (scanActiveMediaFrame(true)) {
          requestAnalysis(false);
        }
      }
    }
  } else if (state.sourceMode === 'photo' && state.photoImage) {
    const img = state.photoImage;
    const cover = getCoverRect(img.naturalWidth, img.naturalHeight, w, h);
    ctx.drawImage(img, cover.ox, cover.oy, cover.drawW, cover.drawH);
  } else {
    renderSyntheticTabletop(ctx, w, h, state.grid, state.quad);
  }

  const H = computeHomography(state.quad);
  if (!H) return;

  // Dim outside the board quad slightly
  ctx.save();
  ctx.fillStyle = 'rgba(8, 10, 14, 0.36)';
  ctx.beginPath();
  ctx.rect(0, 0, w, h);
  ctx.moveTo(state.quad[0].x, state.quad[0].y);
  ctx.lineTo(state.quad[3].x, state.quad[3].y);
  ctx.lineTo(state.quad[2].x, state.quad[2].y);
  ctx.lineTo(state.quad[1].x, state.quad[1].y);
  ctx.closePath();
  ctx.fill('evenodd');
  ctx.restore();

  // Outer AR quad frame + 20x20 grid
  const isLiveAuto = (
    state.sourceMode === 'camera' && !state.isFrozen && !state.editMode &&
    !state.calibrating && state.autoTrackQuad && !state.trackManualOverride
  );
  const isAutoLocked = isLiveAuto && (state.trackStatus === 'locked' || state.trackStatus === 'holding');

  ctx.save();
  if (state.editMode) {
    ctx.strokeStyle = '#fde047';
    ctx.lineWidth = 2.2;
  } else if (state.calibrating) {
    ctx.strokeStyle = '#60a5fa';
    ctx.lineWidth = 2.2;
  } else if (isAutoLocked) {
    ctx.strokeStyle = 'rgba(74, 222, 128, 0.88)';
    ctx.lineWidth = 2.2;
  } else if (isLiveAuto) {
    ctx.strokeStyle = 'rgba(96, 165, 250, 0.82)';
    ctx.lineWidth = 1.8;
    ctx.setLineDash([7, 5]);
  } else {
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
    ctx.lineWidth = 1.5;
  }
  ctx.beginPath();
  ctx.moveTo(state.quad[0].x, state.quad[0].y);
  for (let i = 1; i < 4; i++) ctx.lineTo(state.quad[i].x, state.quad[i].y);
  ctx.closePath();
  ctx.stroke();
  ctx.setLineDash([]);

  for (let i = 1; i < 20; i++) {
    const p = i / 20;
    const major = (i % 5 === 0);
    ctx.strokeStyle = major ? 'rgba(255,255,255,0.28)' : 'rgba(255,255,255,0.12)';
    ctx.lineWidth = major ? 1 : 0.6;

    const a = projectPoint(H, p, 0), b = projectPoint(H, p, 1);
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();

    const c = projectPoint(H, 0, p), d = projectPoint(H, 1, p);
    ctx.beginPath(); ctx.moveTo(c.x, c.y); ctx.lineTo(d.x, d.y); ctx.stroke();
  }
  ctx.restore();

  // Perspective-tracked AR overlay of detected pieces following live camera homography H
  if (state.showCellDots && (state.sourceMode !== 'demo' || state.editMode)) {
    const isCameraOrPhoto = state.sourceMode !== 'demo';
    const pad = 0.08;
    ctx.save();
    for (let r = 0; r < 20; r++) {
      for (let c = 0; c < 20; c++) {
        const sq = r * 20 + c;
        const wasRepaired = isCameraOrPhoto && state.repairedMap.has(sq);
        const v = wasRepaired ? state.repairedMap.get(sq) : state.grid[sq];
        if (v < 1 || v > 4) continue;
        const col = COLORS[v - 1];

        if (isCameraOrPhoto) {
          const p0 = projectPoint(H, (c + pad) / 20, (r + pad) / 20);
          const p1 = projectPoint(H, (c + 1 - pad) / 20, (r + pad) / 20);
          const p2 = projectPoint(H, (c + 1 - pad) / 20, (r + 1 - pad) / 20);
          const p3 = projectPoint(H, (c + pad) / 20, (r + 1 - pad) / 20);
          ctx.beginPath();
          ctx.moveTo(p0.x, p0.y);
          ctx.lineTo(p1.x, p1.y);
          ctx.lineTo(p2.x, p2.y);
          ctx.lineTo(p3.x, p3.y);
          ctx.closePath();
          ctx.fillStyle = col.arFill;
          ctx.fill();
          ctx.strokeStyle = wasRepaired ? '#38bdf8' : col.arStroke;
          ctx.lineWidth = wasRepaired ? 1.8 : 1.25;
          ctx.stroke();

          if (state.editMode || wasRepaired) {
            const center = projectPoint(H, (c + 0.5) / 20, (r + 0.5) / 20);
            ctx.beginPath();
            ctx.arc(center.x, center.y, state.editMode ? 3.6 : 2.6, 0, Math.PI * 2);
            ctx.fillStyle = wasRepaired ? '#38bdf8' : col.hex;
            ctx.fill();
          }
        } else {
          const center = projectPoint(H, (c + 0.5) / 20, (r + 0.5) / 20);
          ctx.beginPath();
          ctx.arc(center.x, center.y, 4.2, 0, Math.PI * 2);
          ctx.fillStyle = col.hex;
          ctx.fill();
          ctx.strokeStyle = 'rgba(255,255,255,0.85)';
          ctx.lineWidth = 1;
          ctx.stroke();
        }
      }
    }
    ctx.restore();
  }

  // Subtle amber highlight on low-confidence/glared camera cells so user sees ambiguous squares immediately
  if (state.sourceMode !== 'demo' && state.cellConfidence && !state.calibrating) {
    const ambPulse = 0.45 + 0.35 * Math.sin(ts * 0.005);
    ctx.save();
    ctx.strokeStyle = `rgba(251, 191, 36, ${ambPulse.toFixed(2)})`;
    ctx.lineWidth = 1.6;
    ctx.setLineDash([3, 3]);
    for (let sq = 0; sq < 400; sq++) {
      if (state.cellConfidence[sq] >= 0.62 || state.repairedMap.has(sq)) continue;
      const r = (sq / 20) | 0;
      const c = sq % 20;
      const p0 = projectPoint(H, (c + 0.1) / 20, (r + 0.1) / 20);
      const p1 = projectPoint(H, (c + 0.9) / 20, (r + 0.1) / 20);
      const p2 = projectPoint(H, (c + 0.9) / 20, (r + 0.9) / 20);
      const p3 = projectPoint(H, (c + 0.1) / 20, (r + 0.9) / 20);
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y); ctx.lineTo(p1.x, p1.y); ctx.lineTo(p2.x, p2.y); ctx.lineTo(p3.x, p3.y);
      ctx.closePath();
      ctx.stroke();
    }
    ctx.restore();
  }

  // Shape anomalies flagged by WASM
  if (state.analysis && state.analysis.anomalies && state.analysis.anomalies.length > 0 && !state.calibrating) {
    ctx.save();
    ctx.strokeStyle = '#facc15';
    ctx.lineWidth = 2;
    ctx.setLineDash([4, 3]);
    for (const anom of state.analysis.anomalies) {
      for (const [r, c] of anom.cells) {
        const p0 = projectPoint(H, c / 20, r / 20);
        const p1 = projectPoint(H, (c + 1) / 20, r / 20);
        const p2 = projectPoint(H, (c + 1) / 20, (r + 1) / 20);
        const p3 = projectPoint(H, c / 20, (r + 1) / 20);
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y); ctx.lineTo(p1.x, p1.y); ctx.lineTo(p2.x, p2.y); ctx.lineTo(p3.x, p3.y);
        ctx.closePath();
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  // Projected recommended move
  if (!state.calibrating && state.analysis && state.analysis.moves && state.analysis.moves.length > 0) {
    const mv = state.analysis.moves[Math.min(state.selectedRank, state.analysis.moves.length - 1)];
    const col = COLORS[state.activePlayer];
    const pulse = 0.5 + 0.5 * Math.sin(ts * 0.006);

    let sumX = 0, sumY = 0;
    ctx.save();
    for (const [r, c] of mv.cells) {
      const p0 = projectPoint(H, c / 20, r / 20);
      const p1 = projectPoint(H, (c + 1) / 20, r / 20);
      const p2 = projectPoint(H, (c + 1) / 20, (r + 1) / 20);
      const p3 = projectPoint(H, c / 20, (r + 1) / 20);
      sumX += (p0.x + p2.x) * 0.5;
      sumY += (p0.y + p2.y) * 0.5;

      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y); ctx.lineTo(p1.x, p1.y); ctx.lineTo(p2.x, p2.y); ctx.lineTo(p3.x, p3.y);
      ctx.closePath();

      ctx.fillStyle = col.fill;
      ctx.fill();
      ctx.strokeStyle = `rgba(255, 255, 255, ${0.72 + 0.28 * pulse})`;
      ctx.lineWidth = 2.4;
      ctx.stroke();
    }

    const cx = sumX / mv.cells.length;
    const cy = sumY / mv.cells.length;
    const tag = `#${mv.rank} ${mv.pieceName}`;
    ctx.font = '600 12px "JetBrains Mono", monospace';
    const tw = ctx.measureText(tag).width + 14;
    const th = 22;
    const bx = Math.max(8, Math.min(w - tw - 8, cx - tw * 0.5));
    const by = Math.max(8, cy - th - 12);

    ctx.fillStyle = 'rgba(12, 14, 17, 0.9)';
    ctx.beginPath();
    ctx.roundRect(bx, by, tw, th, 6);
    ctx.fill();
    ctx.strokeStyle = col.light;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(tag, bx + tw * 0.5, by + th * 0.5 + 0.5);
    ctx.restore();
  }

  // Draggable Corner Handles (sleek AR viewfinder brackets when auto-locked; round handles otherwise)
  if (!state.editMode && !state.calibrating) {
    if (isAutoLocked && state.draggingCorner === -1) {
      const arm = 0.085;
      const cornerSpecs = [
        { u0: 0, v0: 0, du: arm, dv: arm },
        { u0: 1, v0: 0, du: -arm, dv: arm },
        { u0: 1, v0: 1, du: -arm, dv: -arm },
        { u0: 0, v0: 1, du: arm, dv: -arm },
      ];
      ctx.save();
      ctx.strokeStyle = '#4ade80';
      ctx.lineWidth = 3.2;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (const cs of cornerSpecs) {
        const a = projectPoint(H, cs.u0 + cs.du, cs.v0);
        const c = projectPoint(H, cs.u0, cs.v0);
        const b = projectPoint(H, cs.u0, cs.v0 + cs.dv);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(c.x, c.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
      ctx.restore();
    } else {
      const labels = state.lang === 'ja' ? ['左上', '右上', '右下', '左下'] : ['TL', 'TR', 'BR', 'BL'];
      for (let i = 0; i < 4; i++) {
        const pt = state.quad[i];
        const active = (state.draggingCorner === i);
        ctx.save();
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, active ? 18 : 13, 0, Math.PI * 2);
        ctx.fillStyle = active ? 'rgba(255, 255, 255, 0.95)' : 'rgba(18, 21, 27, 0.85)';
        ctx.fill();
        ctx.strokeStyle = active ? COLORS[state.activePlayer].hex : '#ffffff';
        ctx.lineWidth = active ? 3 : 2;
        ctx.stroke();

        ctx.fillStyle = active ? '#0c0e11' : '#ffffff';
        ctx.font = state.lang === 'ja' ? '700 8px sans-serif' : '600 9px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(labels[i], pt.x, pt.y + 0.5);
        ctx.restore();
      }
    }
  }
}

function getPointerPos(e) {
  const rect = canvas.getBoundingClientRect();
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

canvas.addEventListener('pointerdown', (e) => {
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
    canvas.setPointerCapture(e.pointerId);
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
    canvas.setPointerCapture(e.pointerId);
  }
});

canvas.addEventListener('pointermove', (e) => {
  const pos = getPointerPos(e);
  if (state.isPainting && state.editMode) {
    paintAtPointer(pos);
    return;
  }
  if (state.draggingCorner === -1) return;
  const w = state.stageW || canvas.clientWidth;
  const h = state.stageH || canvas.clientHeight;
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
canvas.addEventListener('pointerup', endPointerAction);
canvas.addEventListener('pointercancel', endPointerAction);

function renderPiecesModal() {
  if (!state.analysis || pieceCatalog.length === 0) return;
  const color = COLORS[state.activePlayer];
  const activeMask = state.overrideMask[state.activePlayer] >= 0
    ? state.overrideMask[state.activePlayer]
    : state.analysis.remMasks[state.activePlayer];

  piecesSubtitleEl.textContent = t().piecesSub(colorName(state.activePlayer));
  piecesGridEl.innerHTML = '';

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
    btn.addEventListener('click', () => {
      const base = state.overrideMask[state.activePlayer] >= 0
        ? state.overrideMask[state.activePlayer]
        : state.analysis.remMasks[state.activePlayer];
      state.overrideMask[state.activePlayer] = base ^ (1 << pc.id);
      requestAnalysis(true);
      renderPiecesModal();
    });
    piecesGridEl.appendChild(btn);
  }
}

// Language switchers
btnLang.addEventListener('click', () => {
  applyLanguage(state.lang === 'en' ? 'ja' : 'en', true);
});
document.querySelectorAll('.lang-opt').forEach((btn) => {
  btn.addEventListener('click', () => applyLanguage(btn.dataset.setLang, true));
});

// 4P / 2P mode switchers
document.querySelectorAll('.mode-opt').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.twoPlayerMode = (btn.dataset.setMode === '2p');
    save2P(state.twoPlayerMode);
    syncDynamicLabels();
    requestAnalysis(true);
  });
});

// Brush swatch buttons
document.querySelectorAll('.brush-btn').forEach((btn) => {
  btn.addEventListener('click', () => setBrushColor(Number(btn.dataset.brush)));
});
document.getElementById('btn-edit-done').addEventListener('click', () => setEditMode(false));

// Calibration banner actions
document.getElementById('btn-calib-skip').addEventListener('click', () => {
  if (state.calibStep < 4) {
    state.calibStep++;
    updateCalibBanner();
  } else {
    stopCalibration(true);
  }
});
document.getElementById('btn-calib-cancel').addEventListener('click', () => stopCalibration(false));

// Color picker
document.querySelectorAll('.color-chip').forEach((btn) => {
  btn.addEventListener('click', () => {
    const colId = Number(btn.dataset.color);
    state.activePlayer = colId;
    document.querySelectorAll('.color-chip').forEach((b) => {
      const sel = Number(b.dataset.color) === colId;
      b.classList.toggle('is-selected', sel);
      b.setAttribute('aria-checked', sel ? 'true' : 'false');
    });
    if (state.editMode) setBrushColor(colId + 1);
    syncDynamicLabels();
    requestAnalysis(true);
  });
});

document.querySelectorAll('.rank-tab').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.selectedRank = Number(btn.dataset.rank);
    updateSuggestionUI();
  });
});

btnCamera.addEventListener('click', () => {
  if (state.sourceMode === 'camera') switchToDemoMode();
  else startCamera();
});

btnScan.addEventListener('click', () => {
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

btnEdit.addEventListener('click', () => setEditMode(!state.editMode));

btnApplyMove.addEventListener('click', () => {
  if (!state.analysis || !state.analysis.moves || state.analysis.moves.length === 0) return;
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
document.getElementById('btn-scan-spread').addEventListener('click', () => {
  spreadPiecesInput.click();
});

spreadPiecesInput.addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  if (!file || pieceCatalog.length === 0) return;
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => {
    const maxDim = 640;
    const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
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
      pieceCatalog,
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
  spreadPiecesInput.value = '';
});

document.getElementById('btn-reset-overrides').addEventListener('click', () => {
  state.overrideMask[state.activePlayer] = -1;
  requestAnalysis(true);
  renderPiecesModal();
});

// Settings dialog actions
document.getElementById('src-camera').addEventListener('click', () => {
  settingsDialog.close();
  startCamera();
});
document.getElementById('src-photo').addEventListener('click', () => {
  settingsDialog.close();
  photoInput.click();
});
document.getElementById('src-demo').addEventListener('click', () => {
  settingsDialog.close();
  switchToDemoMode();
});

photoInput.addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => {
    stopCamera();
    state.sourceMode = 'photo';
    state.photoImage = img;
    state.isFrozen = false;
    state.motionHolding = false;
    state.stabilizer.reset();
    state.motionGate.reset();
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
  photoInput.value = '';
});

aiModeSelect.addEventListener('change', () => {
  state.mctsSims = Number(aiModeSelect.value);
  requestAnalysis(true);
});

satSlider.addEventListener('input', () => {
  state.satThreshold = Number(satSlider.value);
  satValueEl.textContent = state.satThreshold.toFixed(2);
  if (state.sourceMode === 'photo' || state.isFrozen) {
    if (scanActiveMediaFrame(false)) requestAnalysis(true);
  }
});

document.getElementById('btn-start-calib').addEventListener('click', () => {
  settingsDialog.close();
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

trackPill.addEventListener('click', () => {
  const isManual = !state.autoTrackQuad || state.trackManualOverride;
  if (isManual) {
    state.autoTrackQuad = true;
    state.trackManualOverride = false;
    chkAutoTrack.checked = true;
    state.quadTracker.reset();
    state.motionGate.reset();
    state.motionHolding = false;
    state.trackStatus = 'searching';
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

chkAutoTrack.addEventListener('change', () => {
  state.autoTrackQuad = chkAutoTrack.checked;
  if (state.autoTrackQuad) {
    state.trackManualOverride = false;
    state.quadTracker.reset();
    state.motionGate.reset();
    state.motionHolding = false;
    state.trackStatus = 'searching';
  }
  syncTrackPill();
});
chkLiveScan.addEventListener('change', () => { state.liveScanEnabled = chkLiveScan.checked; });
chkShowDots.addEventListener('change', () => { state.showCellDots = chkShowDots.checked; });

document.getElementById('btn-auto-snap').addEventListener('click', () => {
  settingsDialog.close();
  autoSnapBoardQuad(false);
});
document.getElementById('btn-reset-quad').addEventListener('click', () => {
  state.quad = makeDefaultQuad(state.stageW || canvas.clientWidth, state.stageH || canvas.clientHeight);
  state.quadTracker.reset();
  state.motionGate.reset();
  state.trackManualOverride = false;
  state.motionHolding = false;
  state.trackStatus = 'searching';
  syncTrackPill();
  if (state.sourceMode === 'photo' || state.isFrozen) {
    if (scanActiveMediaFrame(false)) requestAnalysis(true);
  }
  settingsDialog.close();
});
document.getElementById('btn-clear-board').addEventListener('click', () => {
  state.grid.fill(0);
  state.cellProbs = null;
  state.cellConfidence = null;
  state.repairedMap.clear();
  state.overrideMask = [-1, -1, -1, -1];
  requestAnalysis(true);
  settingsDialog.close();
  showToast(t().toastCleared, false, 2000);
});

window.addEventListener('resize', resizeCanvas);

async function initMainThreadFallback() {
  mainWasm = await createBlokusCoach();
  mainWasm._init_engine();
  mainGridPtr = mainWasm._get_grid_ptr();
  mainProbsPtr = mainWasm._get_probs_ptr();
  mainWasm._get_piece_catalog();
  pieceCatalog = JSON.parse(mainWasm.UTF8ToString(mainWasm._get_result_ptr()));
  state.engineReady = true;
  switchToDemoMode();
  showToast(t().toastInit, false, 4500);
}

async function init() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js', { scope: './' }).catch(() => {});
  }
  applyLanguage(state.lang, false);
  resizeCanvas();
  requestAnimationFrame(renderLoop);

  try {
    worker = new Worker(new URL('./coach_worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = (event) => {
      const msg = event.data;
      if (msg.type === 'ready') {
        pieceCatalog = msg.catalog;
        state.engineReady = true;
        switchToDemoMode();
        showToast(t().toastInit, false, 4500);
      } else if (msg.type === 'demo') {
        state.grid = new Uint8Array(msg.grid);
        requestAnalysis(true);
      } else if (msg.type === 'result') {
        handleAnalysisResult(msg.requestId, msg.data);
      } else if (msg.type === 'error') {
        if (msg.requestId === state.latestRequestId) state.isAnalyzing = false;
        setStatus('statusError');
        showToast(t().toastWasmError(msg.message), true, 0);
      }
    };
    worker.onerror = async () => {
      // Fallback cleanly to main thread if module workers are unsupported
      worker?.terminate();
      worker = null;
      if (!state.engineReady) {
        try {
          await initMainThreadFallback();
        } catch (err) {
          setStatus('statusError');
          showToast(t().toastWasmError(err.message), true, 0);
        }
      }
    };
    worker.postMessage({ type: 'init' });
  } catch {
    worker = null;
    try {
      await initMainThreadFallback();
    } catch (err) {
      setStatus('statusError');
      showToast(t().toastWasmError(err.message), true, 0);
    }
  }
}

init();
