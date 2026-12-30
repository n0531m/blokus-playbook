import createBlokusCoach from '../wasm/blokus_coach.mjs';
import {
  computeHomography,
  invert3x3,
  projectPoint,
  scanBoardFromImageData,
  TemporalGridStabilizer,
  renderSyntheticTabletop,
} from './vision.js';
import {
  DICT,
  detectInitialLang,
  saveLang,
  translateReason,
  translateAnomaly,
} from './i18n.js';

// Conditionally polyfill Invoker Commands (commandfor/command) only when missing
if (!('commandForElement' in HTMLButtonElement.prototype)) {
  import('https://esm.run/invokers-polyfill').catch(() => {});
}

const COLORS = [
  { id: 0, hex: '#2563eb', light: '#93c5fd', fill: 'rgba(37, 99, 235, 0.52)' },
  { id: 1, hex: '#eab308', light: '#fef08a', fill: 'rgba(234, 179, 8, 0.56)' },
  { id: 2, hex: '#dc2626', light: '#fca5a5', fill: 'rgba(220, 38, 38, 0.52)' },
  { id: 3, hex: '#16a34a', light: '#86efac', fill: 'rgba(22, 163, 74, 0.52)' },
];

// DOM elements
const video = document.getElementById('camera-video');
const canvas = document.getElementById('ar-canvas');
const ctx = canvas.getContext('2d');
const previewCanvas = document.getElementById('piece-preview-canvas');
const previewCtx = previewCanvas.getContext('2d');

const statusBadge = document.getElementById('status-badge');
const stageToast = document.getElementById('stage-toast');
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

const piecesDialog = document.getElementById('pieces-dialog');
const settingsDialog = document.getElementById('settings-dialog');
const piecesGridEl = document.getElementById('pieces-grid');
const piecesSubtitleEl = document.getElementById('pieces-subtitle');

const aiModeSelect = document.getElementById('ai-mode-select');
const satSlider = document.getElementById('sat-slider');
const satValueEl = document.getElementById('sat-value');
const chkLiveScan = document.getElementById('chk-live-scan');
const chkShowDots = document.getElementById('chk-show-dots');

// Offscreen canvas for sampling video/photo pixels
const sampleCanvas = document.createElement('canvas');
const sampleCtx = sampleCanvas.getContext('2d', { willReadFrequently: true });

// Application state
let wasm = null;
let gridPtr = 0;
let pieceCatalog = [];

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

  activePlayer: 0,        // 0=Blue, 1=Yellow, 2=Red, 3=Green
  mctsSims: 96,
  satThreshold: 0.28,
  liveScanEnabled: true,
  showCellDots: true,

  // Quad corners in CSS stage pixels [TL, TR, BR, BL]
  quad: null,
  draggingCorner: -1,

  // Current 20x20 grid (0=Empty, 1=Blue, 2=Yellow, 3=Red, 4=Green)
  grid: new Uint8Array(400),
  stabilizer: new TemporalGridStabilizer(5),

  // Manual piece override bitmask per player (-1 = auto-detect from board)
  overrideMask: [-1, -1, -1, -1],

  // Latest WASM coach response
  analysis: null,
  selectedRank: 0,
  lastScanTime: 0,
  toastTimer: null,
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
  // Status badge
  statusBadge.textContent = tr[state.statusKey] || state.statusKey;

  // Dock button labels depend on current camera/freeze mode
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
}

function applyLanguage(lang, persist = true) {
  state.lang = (lang === 'ja') ? 'ja' : 'en';
  if (persist) saveLang(state.lang);

  const tr = t();
  document.documentElement.lang = state.lang;
  document.title = tr.pageTitle;

  // Top bar language toggle & settings aria
  btnLang.textContent = tr.langToggleLabel;
  btnLang.setAttribute('aria-label', tr.langToggleAria);
  btnSettings.setAttribute('aria-label', tr.settingsAria);
  colorPickerEl.setAttribute('aria-label', tr.colorPickerAria);

  // Color chip names & aria-labels
  document.querySelectorAll('.color-chip').forEach((btn) => {
    const id = Number(btn.dataset.color);
    const cname = tr.colors[id];
    btn.setAttribute('aria-label', tr.playAs(cname));
    const lbl = btn.querySelector('[data-color-label]');
    if (lbl) lbl.textContent = cname;
  });

  // All declarative data-i18n elements
  document.querySelectorAll('[data-i18n]').forEach((el) => {
    const key = el.dataset.i18n;
    if (typeof tr[key] === 'string') {
      el.textContent = tr[key];
    }
  });

  // Settings segmented language buttons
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

// Compute default centered square quad inside current stage size
function makeDefaultQuad(w, h) {
  const topPad = 18;
  const botReserve = suggestionCard.hidden ? 24 : 138;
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

function resizeCanvas() {
  const rect = canvas.parentElement.getBoundingClientRect();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const oldW = canvas.clientWidth || rect.width;
  const oldH = canvas.clientHeight || rect.height;

  canvas.width = Math.max(1, Math.round(rect.width * dpr));
  canvas.height = Math.max(1, Math.round(rect.height * dpr));
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  if (!state.quad) {
    state.quad = makeDefaultQuad(rect.width, rect.height);
  } else if (oldW > 0 && oldH > 0 && (oldW !== rect.width || oldH !== rect.height)) {
    const sx = rect.width / oldW;
    const sy = rect.height / oldH;
    state.quad = state.quad.map((pt) => ({ x: pt.x * sx, y: pt.y * sy }));
  }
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

// Call the compiled WebAssembly RL+MCTS engine
function runWasmAnalysis(useDeepSearch = true) {
  if (!wasm) return;
  wasm.HEAPU8.set(state.grid, gridPtr);

  const sims = useDeepSearch ? state.mctsSims : 0;
  const ovMask = state.overrideMask[state.activePlayer];
  const t0 = performance.now();
  wasm._analyze_board(state.activePlayer, sims, ovMask, -1);
  const elapsed = Math.round(performance.now() - t0);

  const ptr = wasm._get_result_ptr();
  const jsonStr = wasm.UTF8ToString(ptr);
  const data = JSON.parse(jsonStr);
  data.elapsedMs = elapsed;
  state.analysis = data;
  state.selectedRank = 0;

  updateSuggestionUI();
  updatePiecesBadge();

  if (data.anomalies && data.anomalies.length > 0 && !state.editMode) {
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

// Scan current camera/photo frame into state.grid using the 3x3 homography
function scanActiveMediaFrame(stabilize = false) {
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

  if (!srcEl || !srcW || !srcH || !state.quad) return false;

  const stageW = canvas.clientWidth;
  const stageH = canvas.clientHeight;
  const cover = getCoverRect(srcW, srcH, stageW, stageH);

  const scale = Math.min(1, 640 / Math.max(srcW, srcH));
  const sw = Math.max(1, Math.round(srcW * scale));
  const sh = Math.max(1, Math.round(srcH * scale));
  if (sampleCanvas.width !== sw || sampleCanvas.height !== sh) {
    sampleCanvas.width = sw;
    sampleCanvas.height = sh;
  }
  sampleCtx.drawImage(srcEl, 0, 0, sw, sh);

  const imgQuad = state.quad.map((pt) => ({
    x: ((pt.x - cover.ox) / cover.drawW) * sw,
    y: ((pt.y - cover.oy) / cover.drawH) * sh,
  }));

  const H = computeHomography(imgQuad);
  if (!H) return false;

  const imgData = sampleCtx.getImageData(0, 0, sw, sh);
  const scanned = scanBoardFromImageData(imgData, H, state.satThreshold);
  state.grid = stabilize ? state.stabilizer.push(scanned) : scanned;
  return true;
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
    state.stabilizer.reset();
    setStatus('statusLive', 'is-live');
    syncDynamicLabels();
    showToast(t().toastCameraHint, false, 4000);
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
  setStatus('statusFrozen', 'is-frozen');
  syncDynamicLabels();
  scanActiveMediaFrame(false);
  runWasmAnalysis(true);
  showToast(t().toastFrozen, false, 3500);
}

function resumeLiveCamera() {
  state.isFrozen = false;
  state.frozenCanvas = null;
  state.stabilizer.reset();
  setStatus('statusLive', 'is-live');
  syncDynamicLabels();
}

function switchToDemoMode() {
  stopCamera();
  state.sourceMode = 'demo';
  state.isFrozen = false;
  state.frozenCanvas = null;
  state.overrideMask = [-1, -1, -1, -1];
  setStatus('statusDemo');
  syncDynamicLabels();

  if (wasm) {
    wasm._load_demo_board();
    state.grid = new Uint8Array(wasm.HEAPU8.subarray(gridPtr, gridPtr + 400));
    runWasmAnalysis(true);
  }
}

// Render the full AR frame
function renderLoop(ts) {
  requestAnimationFrame(renderLoop);
  if (document.hidden) return;

  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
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
    if (!state.isFrozen && !state.editMode && state.draggingCorner === -1 && state.liveScanEnabled) {
      if (ts - state.lastScanTime > 260) {
        state.lastScanTime = ts;
        if (scanActiveMediaFrame(true)) {
          runWasmAnalysis(false);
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
  ctx.save();
  ctx.strokeStyle = state.editMode ? '#fde047' : 'rgba(255, 255, 255, 0.72)';
  ctx.lineWidth = state.editMode ? 2.2 : 1.5;
  ctx.beginPath();
  ctx.moveTo(state.quad[0].x, state.quad[0].y);
  for (let i = 1; i < 4; i++) ctx.lineTo(state.quad[i].x, state.quad[i].y);
  ctx.closePath();
  ctx.stroke();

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

  // Detected cell dots
  if (state.showCellDots && (state.sourceMode !== 'demo' || state.editMode)) {
    for (let r = 0; r < 20; r++) {
      for (let c = 0; c < 20; c++) {
        const v = state.grid[r * 20 + c];
        if (v === 0) continue;
        const center = projectPoint(H, (c + 0.5) / 20, (r + 0.5) / 20);
        ctx.beginPath();
        ctx.arc(center.x, center.y, state.editMode ? 4.2 : 3.0, 0, Math.PI * 2);
        ctx.fillStyle = COLORS[v - 1].hex;
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.85)';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }
  }

  // Shape anomalies flagged by WASM
  if (state.analysis && state.analysis.anomalies && state.analysis.anomalies.length > 0) {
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
  if (state.analysis && state.analysis.moves && state.analysis.moves.length > 0) {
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

  // Draggable Corner Handles
  if (!state.editMode) {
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

function getPointerPos(e) {
  const rect = canvas.getBoundingClientRect();
  return { x: e.clientX - rect.left, y: e.clientY - rect.top };
}

canvas.addEventListener('pointerdown', (e) => {
  const pos = getPointerPos(e);

  if (state.editMode) {
    const H = computeHomography(state.quad);
    const Hinv = H ? invert3x3(H) : null;
    if (!Hinv) return;
    const uv = projectPoint(Hinv, pos.x, pos.y);
    const c = Math.floor(uv.x * 20);
    const r = Math.floor(uv.y * 20);
    if (r >= 0 && r < 20 && c >= 0 && c < 20) {
      const sq = r * 20 + c;
      state.grid[sq] = (state.grid[sq] + 1) % 5;
      runWasmAnalysis(true);
    }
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
  if (state.draggingCorner === -1) return;
  const pos = getPointerPos(e);
  const w = canvas.clientWidth, h = canvas.clientHeight;
  state.quad[state.draggingCorner] = {
    x: Math.max(8, Math.min(w - 8, pos.x)),
    y: Math.max(8, Math.min(h - 8, pos.y)),
  };
});

function endCornerDrag() {
  if (state.draggingCorner === -1) return;
  state.draggingCorner = -1;
  state.stabilizer.reset();
  if (state.sourceMode === 'photo' || state.isFrozen) {
    if (scanActiveMediaFrame(false)) runWasmAnalysis(true);
  }
}
canvas.addEventListener('pointerup', endCornerDrag);
canvas.addEventListener('pointercancel', endCornerDrag);

// Render Pieces Inventory modal grid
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
      runWasmAnalysis(true);
      renderPiecesModal();
    });
    piecesGridEl.appendChild(btn);
  }
}

// Language switchers (top bar + Settings modal)
btnLang.addEventListener('click', () => {
  applyLanguage(state.lang === 'en' ? 'ja' : 'en', true);
});

document.querySelectorAll('.lang-opt').forEach((btn) => {
  btn.addEventListener('click', () => {
    applyLanguage(btn.dataset.setLang, true);
  });
});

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
    runWasmAnalysis(true);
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
    runWasmAnalysis(true);
  } else {
    runWasmAnalysis(true);
  }
});

btnEdit.addEventListener('click', () => {
  state.editMode = !state.editMode;
  btnEdit.classList.toggle('is-active', state.editMode);
  btnEdit.setAttribute('aria-pressed', state.editMode ? 'true' : 'false');
  if (state.editMode) {
    if (state.sourceMode === 'camera' && !state.isFrozen) freezeCameraFrame();
    showToast(t().toastEditOn, false, 3500);
  } else {
    showToast(t().toastEditOff, false, 1800);
  }
});

btnApplyMove.addEventListener('click', () => {
  if (!state.analysis || !state.analysis.moves || state.analysis.moves.length === 0) return;
  const mv = state.analysis.moves[Math.min(state.selectedRank, state.analysis.moves.length - 1)];
  const colVal = state.activePlayer + 1;
  for (const [r, c] of mv.cells) {
    state.grid[r * 20 + c] = colVal;
  }
  if (state.overrideMask[state.activePlayer] >= 0) {
    state.overrideMask[state.activePlayer] &= ~(1 << mv.pieceId);
  }
  runWasmAnalysis(true);
  showToast(t().toastApplied(mv.pieceName, colorName(state.activePlayer)), false, 2200);
});

document.getElementById('btn-pieces').addEventListener('click', () => {
  renderPiecesModal();
});

document.getElementById('btn-reset-overrides').addEventListener('click', () => {
  state.overrideMask[state.activePlayer] = -1;
  runWasmAnalysis(true);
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
    state.stabilizer.reset();
    setStatus('statusPhoto', 'is-frozen');
    syncDynamicLabels();
    if (scanActiveMediaFrame(false)) runWasmAnalysis(true);
    showToast(t().toastPhotoHint, false, 4000);
    URL.revokeObjectURL(url);
  };
  img.src = url;
  photoInput.value = '';
});

aiModeSelect.addEventListener('change', () => {
  state.mctsSims = Number(aiModeSelect.value);
  runWasmAnalysis(true);
});

satSlider.addEventListener('input', () => {
  state.satThreshold = Number(satSlider.value);
  satValueEl.textContent = state.satThreshold.toFixed(2);
  if (state.sourceMode === 'photo' || state.isFrozen) {
    if (scanActiveMediaFrame(false)) runWasmAnalysis(true);
  }
});

chkLiveScan.addEventListener('change', () => {
  state.liveScanEnabled = chkLiveScan.checked;
});

chkShowDots.addEventListener('change', () => {
  state.showCellDots = chkShowDots.checked;
});

document.getElementById('btn-reset-quad').addEventListener('click', () => {
  state.quad = makeDefaultQuad(canvas.clientWidth, canvas.clientHeight);
  if (state.sourceMode === 'photo' || state.isFrozen) {
    if (scanActiveMediaFrame(false)) runWasmAnalysis(true);
  }
  settingsDialog.close();
});

document.getElementById('btn-clear-board').addEventListener('click', () => {
  state.grid.fill(0);
  state.overrideMask = [-1, -1, -1, -1];
  runWasmAnalysis(true);
  settingsDialog.close();
  showToast(t().toastCleared, false, 2000);
});

window.addEventListener('resize', resizeCanvas);

// Bootstrap WebAssembly RL+MCTS engine and start AR renderer
async function init() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js', { scope: './' }).catch(() => {});
  }
  applyLanguage(state.lang, false);
  resizeCanvas();
  requestAnimationFrame(renderLoop);

  try {
    wasm = await createBlokusCoach();
    wasm._init_engine();
    gridPtr = wasm._get_grid_ptr();

    wasm._get_piece_catalog();
    pieceCatalog = JSON.parse(wasm.UTF8ToString(wasm._get_result_ptr()));

    switchToDemoMode();
    showToast(t().toastInit, false, 4500);
  } catch (err) {
    setStatus('statusError');
    showToast(t().toastWasmError(err.message), true, 0);
  }
}

init();
