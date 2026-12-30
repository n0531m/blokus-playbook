// CIE L*a*b* & white-balanced HSV color classification, glare-resistant 5x5 sampling, and temporal grid smoothing
import { projectPoint } from './geometry.js';

// Convert sRGB [0..255] to CIE L*a*b* (D65 white point)
export function rgbToLab(r, g, b) {
  const lin = (c) => {
    const v = c / 255;
    return v > 0.04045 ? Math.pow((v + 0.055) / 1.055, 2.4) : v / 12.92;
  };
  const rl = lin(r), gl = lin(g), bl = lin(b);
  const x = (rl * 0.4124564 + gl * 0.3575761 + bl * 0.1804375) / 0.95047;
  const y = (rl * 0.2126729 + gl * 0.7151522 + bl * 0.0721750) / 1.00000;
  const z = (rl * 0.0193339 + gl * 0.1191920 + bl * 0.9503041) / 1.08883;
  const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(x), fy = f(y), fz = f(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

// Perceptual CIE76 distance (lightly downweights L* delta so glare/shadows don't break hue matching)
export function deltaE(lab1, lab2) {
  const dL = (lab1[0] - lab2[0]) * 0.55;
  const da = lab1[1] - lab2[1];
  const db = lab1[2] - lab2[2];
  return Math.hypot(dL, da, db);
}

export function rgbToHsv(r, g, b) {
  const rn = r / 255, gn = g / 255, bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  const v = max;
  const s = max === 0 ? 0 : d / max;
  let h = 0;
  if (d > 1e-6) {
    if (max === rn) h = 60 * (((gn - bn) / d) % 6);
    else if (max === gn) h = 60 * ((bn - rn) / d + 2);
    else h = 60 * ((rn - gn) / d + 4);
    if (h < 0) h += 360;
  }
  return { h, s, v, chroma: d };
}

const CANONICAL_LAB = [
  [90, 0, 0],     // 0: Empty white/gray tray
  [42, 12, -46],  // 1: Blue (cobalt/navy Mattel plastic)
  [74, -2, 68],   // 2: Yellow
  [46, 62, 34],   // 3: Red
  [36, -34, 4],   // 4: Green (emerald/teal Mattel plastic)
];

function applyWhiteBalance(r, g, b, bgRgb) {
  const gainR = bgRgb.r > 55 ? Math.min(1.55, Math.max(0.68, 224 / bgRgb.r)) : 1.0;
  const gainG = bgRgb.g > 55 ? Math.min(1.55, Math.max(0.68, 224 / bgRgb.g)) : 1.0;
  const gainB = bgRgb.b > 55 ? Math.min(1.55, Math.max(0.68, 224 / bgRgb.b)) : 1.0;
  return [
    Math.min(255, r * gainR),
    Math.min(255, g * gainG),
    Math.min(255, b * gainB),
  ];
}

// Compute 5-class probabilities [Empty, Blue, Yellow, Red, Green] and top class for one cell
export function classifyCellProbs(r, g, b, satThreshold, bgRgb, calibration = null) {
  const dists = [0, 0, 0, 0, 0];

  if (Array.isArray(calibration) && calibration.length === 5 && calibration.every((p) => Array.isArray(p))) {
    const lab = rgbToLab(r, g, b);
    const emptyBias = (satThreshold - 0.28) * 32.0;
    dists[0] = deltaE(lab, calibration[0]) - emptyBias;
    for (let c = 1; c < 5; c++) dists[c] = deltaE(lab, calibration[c]);

    const temp = 11.0;
    let minD = dists[0];
    for (let c = 1; c < 5; c++) if (dists[c] < minD) minD = dists[c];
    const probs = [0, 0, 0, 0, 0];
    let sum = 0;
    let bestCls = 0;
    for (let c = 0; c < 5; c++) {
      if (dists[c] < dists[bestCls]) bestCls = c;
      probs[c] = Math.exp(-(dists[c] - minD) / temp);
      sum += probs[c];
    }
    for (let c = 0; c < 5; c++) probs[c] /= sum;
    return { cls: bestCls, probs, confidence: probs[bestCls] };
  }

  const [br, bg, bb] = applyWhiteBalance(r, g, b, bgRgb);
  const { h, s, v, chroma } = rgbToHsv(br, bg, bb);
  const lab = rgbToLab(br, bg, bb);
  const labChroma = Math.hypot(lab[1], lab[2]);

  // Translucent yellow tiles over white grids often read desaturated; give yellow extra margin
  const isYellowish = (h >= 22 && h < 74 && lab[2] > 14);
  const effSat = isYellowish ? satThreshold * 0.72 : satThreshold;
  const minLabChroma = isYellowish ? (satThreshold * 46) : (satThreshold * 54);

  let cls = 0;
  const isEmptyBySat = (s < effSat && labChroma < minLabChroma) || chroma < effSat * 0.45;
  const isEmptyByVal = v < 0.10 || (v < 0.15 && labChroma < 18);
  if (!isEmptyBySat && !isEmptyByVal) {
    if (h >= 332 || h < 20) cls = 3;      // Red
    else if (h >= 20 && h < 74) cls = 2;  // Yellow
    else if (h >= 74 && h < 202) cls = 4; // Green (includes Mattel teal/emerald 175°–195°)
    else if (h >= 202 && h < 292) cls = 1;// Blue (Mattel cobalt/navy ~218°–245°)
    else cls = 3;
  }

  // Softmax probabilities from canonical Lab distances anchored to our rule decision
  const emptyBias = (satThreshold - 0.28) * 34.0;
  dists[0] = deltaE(lab, CANONICAL_LAB[0]) - emptyBias;
  for (let c = 1; c < 5; c++) dists[c] = deltaE(lab, CANONICAL_LAB[c]);

  // Ensure rule-chosen class is at least the minimum distance so argmax matches cls
  let otherMin = Infinity;
  for (let c = 0; c < 5; c++) if (c !== cls && dists[c] < otherMin) otherMin = dists[c];
  if (dists[cls] > otherMin) {
    dists[cls] = Math.max(0, otherMin - 2.5);
  }

  const temp = 14.0;
  let minD = dists[0];
  for (let c = 1; c < 5; c++) if (dists[c] < minD) minD = dists[c];
  const probs = [0, 0, 0, 0, 0];
  let sum = 0;
  for (let c = 0; c < 5; c++) {
    probs[c] = Math.exp(-(dists[c] - minD) / temp);
    sum += probs[c];
  }
  for (let c = 0; c < 5; c++) probs[c] /= sum;

  // Reduce confidence slightly when cell sits right near the saturation decision boundary
  let conf = probs[cls];
  const satMargin = Math.abs(s - effSat);
  if (satMargin < 0.055 && labChroma < minLabChroma + 10) {
    conf = Math.min(conf, 0.58 + satMargin * 4.0);
  }
  return { cls, probs, confidence: conf };
}

// Glare-resistant 5x5 trimmed-median RGB sampler for cell (r, c):
// Drops top ~28% brightest pixels (specular glare on translucent plastic) and bottom ~20% (groove shadows)
export function sampleCellRgb(imageData, H, r, c) {
  const { data, width, height } = imageData;
  const offsets = [-0.28, -0.14, 0.0, 0.14, 0.28];
  const samples = [];
  for (const dy of offsets) {
    for (const dx of offsets) {
      const pt = projectPoint(H, (c + 0.5 + dx) / 20, (r + 0.5 + dy) / 20);
      const px = Math.round(pt.x);
      const py = Math.round(pt.y);
      if (px >= 0 && px < width && py >= 0 && py < height) {
        const idx = (py * width + px) * 4;
        const rr = data[idx], gg = data[idx + 1], bb = data[idx + 2];
        const l = 0.299 * rr + 0.587 * gg + 0.114 * bb;
        samples.push({ r: rr, g: gg, b: bb, l });
      }
    }
  }
  const n = samples.length;
  if (n === 0) return { r: 220, g: 220, b: 220 };
  if (n <= 4) {
    let sr = 0, sg = 0, sb = 0;
    for (const s of samples) { sr += s.r; sg += s.g; sb += s.b; }
    return { r: sr / n, g: sg / n, b: sb / n };
  }
  samples.sort((a, b) => a.l - b.l);
  const lo = Math.floor(n * 0.20);
  const hi = Math.max(lo + 1, Math.ceil(n * 0.72));
  let sr = 0, sg = 0, sb = 0;
  for (let i = lo; i < hi; i++) {
    sr += samples[i].r;
    sg += samples[i].g;
    sb += samples[i].b;
  }
  const cnt = hi - lo;
  return { r: sr / cnt, g: sg / cnt, b: sb / cnt };
}

// Fit a smooth 2D per-quadrant background illumination field to compensate for uneven lighting & shadows
function estimateQuadrantBackgrounds(rawRgb) {
  const globalList = [];
  const quadLists = [[], [], [], []]; // TL, TR, BL, BR

  for (let r = 0; r < 20; r++) {
    for (let c = 0; c < 20; c++) {
      const rgb = rawRgb[r * 20 + c];
      const hsv = rgbToHsv(rgb.r, rgb.g, rgb.b);
      const item = { s: hsv.s, r: rgb.r, g: rgb.g, b: rgb.b };
      globalList.push(item);
      const qi = (r >= 10 ? 2 : 0) + (c >= 10 ? 1 : 0);
      quadLists[qi].push(item);
    }
  }

  const avgLowest = (list, frac, minCnt) => {
    list.sort((a, b) => a.s - b.s);
    const k = Math.max(minCnt, Math.floor(list.length * frac));
    const medSat = list[Math.min(list.length - 1, Math.floor(k * 0.5))].s;
    let sr = 0, sg = 0, sb = 0;
    for (let i = 0; i < k; i++) { sr += list[i].r; sg += list[i].g; sb += list[i].b; }
    return { r: sr / k, g: sg / k, b: sb / k, medSat };
  };

  const globalBg = avgLowest(globalList, 0.25, 10);
  const quadBg = quadLists.map((ql) => {
    const q = avgLowest(ql, 0.28, 6);
    // If a quadrant is heavily covered by colored tiles, blend safely back to global neutral white
    if (q.medSat > 0.26) return { r: globalBg.r, g: globalBg.g, b: globalBg.b };
    return { r: q.r, g: q.g, b: q.b };
  });

  return (r, c) => {
    const tx = Math.max(0, Math.min(1, (c / 19 - 0.25) / 0.5));
    const ty = Math.max(0, Math.min(1, (r / 19 - 0.25) / 0.5));
    const topR = quadBg[0].r + (quadBg[1].r - quadBg[0].r) * tx;
    const topG = quadBg[0].g + (quadBg[1].g - quadBg[0].g) * tx;
    const topB = quadBg[0].b + (quadBg[1].b - quadBg[0].b) * tx;
    const botR = quadBg[2].r + (quadBg[3].r - quadBg[2].r) * tx;
    const botG = quadBg[2].g + (quadBg[3].g - quadBg[2].g) * tx;
    const botB = quadBg[2].b + (quadBg[3].b - quadBg[2].b) * tx;
    return {
      r: topR + (botR - topR) * ty,
      g: topG + (botG - topG) * ty,
      b: topB + (botB - topB) * ty,
    };
  };
}

// Detailed 20x20 board scan returning hard grid, quantized 5-class probabilities (0..255), and per-cell confidence
export function scanBoardDetailed(imageData, H, satThreshold = 0.28, calibration = null) {
  const rawRgb = new Array(400);
  for (let r = 0; r < 20; r++) {
    for (let c = 0; c < 20; c++) {
      rawRgb[r * 20 + c] = sampleCellRgb(imageData, H, r, c);
    }
  }

  const getLocalBg = estimateQuadrantBackgrounds(rawRgb);
  const grid = new Uint8Array(400);
  const probs = new Uint8Array(2000);
  const confidence = new Float32Array(400);

  for (let r = 0; r < 20; r++) {
    for (let c = 0; c < 20; c++) {
      const sq = r * 20 + c;
      const { r: rr, g: gg, b: bb } = rawRgb[sq];
      const localBg = getLocalBg(r, c);
      const res = classifyCellProbs(rr, gg, bb, satThreshold, localBg, calibration);
      grid[sq] = res.cls;
      confidence[sq] = res.confidence;
      const off = sq * 5;
      for (let k = 0; k < 5; k++) {
        probs[off + k] = Math.max(0, Math.min(255, Math.round(res.probs[k] * 255)));
      }
    }
  }
  return { grid, probs, confidence };
}

// Backward-compatible wrapper returning only the 400-cell Uint8Array grid
export function scanBoardFromImageData(imageData, H, satThreshold = 0.28, calibration = null) {
  return scanBoardDetailed(imageData, H, satThreshold, calibration).grid;
}

export class TemporalGridStabilizer {
  constructor(windowSize = 5) {
    this.windowSize = windowSize;
    this.history = [];
  }

  reset() {
    this.history = [];
  }

  push(grid) {
    this.history.push(new Uint8Array(grid));
    if (this.history.length > this.windowSize) this.history.shift();
    if (this.history.length === 1) return new Uint8Array(grid);

    const out = new Uint8Array(400);
    const counts = new Uint8Array(5);
    for (let sq = 0; sq < 400; sq++) {
      counts.fill(0);
      let bestVal = 0, bestCnt = 0;
      for (let f = 0; f < this.history.length; f++) {
        const v = this.history[f][sq];
        const c = ++counts[v];
        if (c > bestCnt) { bestCnt = c; bestVal = v; }
      }
      out[sq] = bestVal;
    }
    return out;
  }
}
