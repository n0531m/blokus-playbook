// Projective 3x3 homography, CIE Lab color calibration/scanning, and auto board-quad detection

function solveLinear8(A, b) {
  const n = 8;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(M[r][col]) > Math.abs(M[pivot][col])) pivot = r;
    }
    if (Math.abs(M[pivot][col]) < 1e-12) return null;
    [M[col], M[pivot]] = [M[pivot], M[col]];
    const div = M[col][col];
    for (let c = col; c <= n; c++) M[col][c] /= div;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = M[r][col];
      for (let c = col; c <= n; c++) M[r][c] -= factor * M[col][c];
    }
  }
  return M.map((row) => row[n]);
}

// Compute 3x3 homography H mapping unit square [0,1]x[0,1] -> quad [TL, TR, BR, BL]
export function computeHomography(quad) {
  const src = [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
  ];
  const A = [];
  const b = [];
  for (let i = 0; i < 4; i++) {
    const [u, v] = src[i];
    const { x, y } = quad[i];
    A.push([u, v, 1, 0, 0, 0, -u * x, -v * x]);
    b.push(x);
    A.push([0, 0, 0, u, v, 1, -u * y, -v * y]);
    b.push(y);
  }
  const h = solveLinear8(A, b);
  if (!h) return null;
  return [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
}

export function invert3x3(H) {
  const [a, b, c, d, e, f, g, h, i] = H;
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const D = -(b * i - c * h);
  const E = a * i - c * g;
  const F = -(a * h - b * g);
  const G = b * f - c * e;
  const Hc = -(a * f - c * d);
  const I = a * e - b * d;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-12) return null;
  const inv = 1 / det;
  return [A * inv, D * inv, G * inv, B * inv, E * inv, Hc * inv, C * inv, F * inv, I * inv];
}

export function projectPoint(H, u, v) {
  const w = H[6] * u + H[7] * v + H[8];
  return {
    x: (H[0] * u + H[1] * v + H[2]) / w,
    y: (H[3] * u + H[4] * v + H[5]) / w,
  };
}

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

function rgbToHsv(r, g, b) {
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
function classifyCellProbs(r, g, b, satThreshold, bgRgb, calibration = null) {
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

// Hand / motion occlusion gate: pauses live board updates while a hand crosses the board or phone shakes
export class MotionGate {
  constructor() {
    this.reset();
  }

  reset() {
    this.prevSig = null;
    this.calmFrames = 2;
    this.occluded = false;
  }

  check(imageData, H) {
    const { data, width, height } = imageData;
    const sig = new Float32Array(100);
    for (let gy = 0; gy < 10; gy++) {
      for (let gx = 0; gx < 10; gx++) {
        const pt = projectPoint(H, (gx + 0.5) / 10, (gy + 0.5) / 10);
        const px = Math.round(pt.x);
        const py = Math.round(pt.y);
        if (px >= 0 && px < width && py >= 0 && py < height) {
          const idx = (py * width + px) * 4;
          sig[gy * 10 + gx] = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
        }
      }
    }

    if (!this.prevSig) {
      this.prevSig = sig;
      this.calmFrames = 2;
      this.occluded = false;
      return { stable: true, motionScore: 0 };
    }

    let diffSum = 0;
    let changed = 0;
    for (let i = 0; i < 100; i++) {
      const d = Math.abs(sig[i] - this.prevSig[i]);
      diffSum += d;
      if (d > 22) changed++;
    }
    this.prevSig = sig;

    const mad = diffSum * 0.01;
    const changedFrac = changed * 0.01;
    if (mad > 14 || changedFrac > 0.18) {
      this.calmFrames = 0;
      this.occluded = true;
      return { stable: false, motionScore: mad };
    }

    this.calmFrames++;
    if (this.calmFrames >= 2) {
      this.occluded = false;
    }
    return { stable: !this.occluded, motionScore: mad };
  }
}

// Compute Otsu's optimal bimodal luminance threshold on a Float32Array [0..255]
function computeOtsuThreshold(lum) {
  const hist = new Uint32Array(256);
  const n = lum.length;
  for (let i = 0; i < n; i++) {
    const v = lum[i] < 0 ? 0 : (lum[i] > 255 ? 255 : (lum[i] | 0));
    hist[v]++;
  }
  let sumAll = 0;
  for (let i = 0; i < 256; i++) sumAll += i * hist[i];
  let sumB = 0;
  let wB = 0;
  let maxVar = -1;
  let bestT = 135;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = n - wB;
    if (wF === 0) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sumAll - sumB) / wF;
    const diff = mB - mF;
    const between = wB * wF * diff * diff;
    if (between > maxVar) {
      maxVar = between;
      bestT = t;
    }
  }
  return bestT;
}

// 2D cross product (O->A) x (O->B)
function cross2d(o, a, b) {
  return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
}

// Andrew's monotone chain convex hull (returns CCW/CW ordered vertices without duplicate end)
function convexHull(points) {
  const n = points.length;
  if (n <= 3) return points.slice();
  const pts = points.slice().sort((a, b) => (a.x !== b.x ? a.x - b.x : a.y - b.y));
  const lower = [];
  for (let i = 0; i < n; i++) {
    const p = pts[i];
    while (lower.length >= 2 && cross2d(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper = [];
  for (let i = n - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross2d(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

// Reduce a convex hull polygon to its 4 dominant corners at any rotation or perspective tilt
function simplifyHullToQuad(hull) {
  if (hull.length < 4) return null;
  const poly = hull.slice();
  while (poly.length > 4) {
    let minHeight = Infinity;
    let minIdx = 0;
    const m = poly.length;
    for (let i = 0; i < m; i++) {
      const prev = poly[(i - 1 + m) % m];
      const cur = poly[i];
      const next = poly[(i + 1) % m];
      const chord = Math.hypot(next.x - prev.x, next.y - prev.y);
      const height = chord > 1e-6 ? Math.abs(cross2d(prev, cur, next)) / chord : 0;
      if (height < minHeight) {
        minHeight = height;
        minIdx = i;
      }
    }
    poly.splice(minIdx, 1);
  }
  return poly;
}

// Ensure clockwise winding in screen coordinates (+Y down) and align corner indices
export function alignQuadToPrev(quad, prevQuad = null) {
  const q = quad.map((p) => ({ x: p.x, y: p.y }));
  let signedArea = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i], b = q[(i + 1) % 4];
    signedArea += (a.x * b.y - b.x * a.y);
  }
  if (signedArea < 0) q.reverse();

  let bestShift = 0;
  if (prevQuad && prevQuad.length === 4) {
    let bestCost = Infinity;
    for (let s = 0; s < 4; s++) {
      let cost = 0;
      for (let i = 0; i < 4; i++) {
        const a = q[(i + s) % 4];
        const b = prevQuad[i];
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        cost += dx * dx + dy * dy;
      }
      if (cost < bestCost) {
        bestCost = cost;
        bestShift = s;
      }
    }
  } else {
    // Pick top-left-most corner (min x + y) as index 0
    let minSum = Infinity;
    for (let i = 0; i < 4; i++) {
      const s = q[i].x + q[i].y;
      if (s < minSum) {
        minSum = s;
        bestShift = i;
      }
    }
  }
  return [
    q[bestShift],
    q[(bestShift + 1) % 4],
    q[(bestShift + 2) % 4],
    q[(bestShift + 3) % 4],
  ];
}

// Fit a robust supporting-tangent line (nx*x + ny*y + d = 0, ||n||=1) to the outermost boundary pixels along side A->B.
// Pairwise RANSAC is invariant to any initial hull-chord tilt caused by dark corner tiles or hand occlusion.
function fitOuterSideLine(boundary, pA, pB, cx, cy) {
  const dx = pB.x - pA.x;
  const dy = pB.y - pA.y;
  const L = Math.hypot(dx, dy);
  if (L < 12) return null;

  const tx = dx / L;
  const ty = dy / L;
  // Normal pointing inward toward board centroid
  let nx = -ty;
  let ny = tx;
  if ((cx - pA.x) * nx + (cy - pA.y) * ny < 0) {
    nx = -nx;
    ny = -ny;
  }

  const fallback = { nx, ny, d: -(nx * pA.x + ny * pA.y) };

  const numBins = 32;
  const binBest = new Array(numBins).fill(null);
  const maxBand = Math.max(16, L * 0.14);

  for (let i = 0; i < boundary.length; i++) {
    const pt = boundary[i];
    const rx = pt.x - pA.x;
    const ry = pt.y - pA.y;
    const along = rx * tx + ry * ty;
    const frac = along / L;
    if (frac < 0.03 || frac > 0.97) continue;
    const inward = rx * nx + ry * ny;
    if (inward < -maxBand || inward > maxBand) continue;
    const bi = Math.min(numBins - 1, Math.floor(((frac - 0.03) / 0.94) * numBins));
    if (!binBest[bi] || inward < binBest[bi].inward) {
      binBest[bi] = { x: pt.x, y: pt.y, inward, bi };
    }
  }

  const valid = binBest.filter(Boolean);
  if (valid.length < 5) return fallback;

  // Pairwise supporting-tangent RANSAC over outer-bin points (<= 32 points => < 0.05 ms)
  const inlierTol = Math.max(2.6, L * 0.011);
  const outTol = Math.max(3.0, L * 0.013);
  let bestScore = -1e9;
  let bestLine = fallback;

  for (let i = 0; i < valid.length; i++) {
    for (let j = i + 1; j < valid.length; j++) {
      if (valid[j].bi - valid[i].bi < 5) continue;
      const ex = valid[j].x - valid[i].x;
      const ey = valid[j].y - valid[i].y;
      const el = Math.hypot(ex, ey);
      if (el < L * 0.16) continue;
      let lnx = -ey / el;
      let lny = ex / el;
      if ((cx - valid[i].x) * lnx + (cy - valid[i].y) * lny < 0) {
        lnx = -lnx;
        lny = -lny;
      }
      // Reject lines tilted > 18° away from expected side orientation
      if (lnx * nx + lny * ny < 0.95) continue;
      const ld = -(lnx * valid[i].x + lny * valid[i].y);

      let inliers = 0;
      let outsideViolations = 0;
      let spanMin = 999, spanMax = -1;
      for (let k = 0; k < valid.length; k++) {
        const sDist = lnx * valid[k].x + lny * valid[k].y + ld; // >0 inside board, <0 outside
        if (Math.abs(sDist) <= inlierTol) {
          inliers++;
          if (valid[k].bi < spanMin) spanMin = valid[k].bi;
          if (valid[k].bi > spanMax) spanMax = valid[k].bi;
        } else if (sDist < -outTol) {
          outsideViolations++;
        }
      }

      // Strongly reward true outer supporting walls (many collinear bins, wide span, zero points sticking outside)
      const spanBonus = inliers >= 2 ? (spanMax - spanMin) * 0.18 : 0;
      const score = inliers + spanBonus - outsideViolations * 3.5;
      if (score > bestScore) {
        bestScore = score;
        bestLine = { nx: lnx, ny: lny, d: ld };
      }
    }
  }

  // Final least-squares PCA polish on the winning RANSAC inliers
  const inlierPts = valid.filter((p) => Math.abs(bestLine.nx * p.x + bestLine.ny * p.y + bestLine.d) <= inlierTol);
  if (inlierPts.length < 4) return bestLine;

  let mx = 0, my = 0;
  for (const p of inlierPts) { mx += p.x; my += p.y; }
  mx /= inlierPts.length;
  my /= inlierPts.length;

  let sxx = 0, sxy = 0, syy = 0;
  for (const p of inlierPts) {
    const ux = p.x - mx, uy = p.y - my;
    sxx += ux * ux; sxy += ux * uy; syy += uy * uy;
  }
  const theta = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  let lnx = -Math.sin(theta);
  let lny = Math.cos(theta);
  if (lnx * nx + lny * ny < 0) { lnx = -lnx; lny = -lny; }
  return { nx: lnx, ny: lny, d: -(lnx * mx + lny * my) };
}

function intersectLines(L1, L2) {
  const det = L1.nx * L2.ny - L1.ny * L2.nx;
  if (Math.abs(det) < 1e-5) return null;
  return {
    x: (L1.ny * L2.d - L2.ny * L1.d) / det,
    y: (L2.nx * L1.d - L1.nx * L2.d) / det,
  };
}

// Per-side 20x20 grid-groove rim-inset refinement:
// Finds individual (insetLeft, insetRight, insetTop, insetBottom) so grid lines snap onto physical molded ridges
function refineGridInsets(imageData, outerQuad) {
  const H = computeHomography(outerQuad);
  if (!H) return null;
  const { data, width, height } = imageData;

  const NB = 240;
  const profU = new Float32Array(NB);
  const profV = new Float32Array(NB);
  const rowR = new Float32Array(NB);
  const rowG = new Float32Array(NB);
  const rowB = new Float32Array(NB);
  const rowL = new Float32Array(NB);

  const sampleProfile = (isHorizontal, outProf) => {
    const scanCount = 20;
    for (let s = 0; s < scanCount; s++) {
      const orth = 0.04 + ((s + 0.5) / scanCount) * 0.92;
      for (let i = 0; i < NB; i++) {
        const t = i / (NB - 1);
        const pt = isHorizontal ? projectPoint(H, t, orth) : projectPoint(H, orth, t);
        const px = Math.round(pt.x);
        const py = Math.round(pt.y);
        if (px >= 0 && px < width && py >= 0 && py < height) {
          const idx = (py * width + px) * 4;
          const r = data[idx], g = data[idx + 1], b = data[idx + 2];
          rowR[i] = r; rowG[i] = g; rowB[i] = b;
          rowL[i] = 0.299 * r + 0.587 * g + 0.114 * b;
        } else {
          rowR[i] = rowG[i] = rowB[i] = rowL[i] = 0;
        }
      }
      for (let i = 1; i < NB - 1; i++) {
        // Color/luma step (tile edges + outer rim edge) + dark groove valley between white squares
        const grad = (
          Math.abs(rowR[i + 1] - rowR[i - 1]) +
          Math.abs(rowG[i + 1] - rowG[i - 1]) +
          Math.abs(rowB[i + 1] - rowB[i - 1])
        ) * 0.33;
        const groove = Math.max(0, 0.5 * (rowL[i - 1] + rowL[i + 1]) - rowL[i]) * 3.2;
        outProf[i] += grad + groove;
      }
    }
    let mean = 0;
    for (let i = 1; i < NB - 1; i++) {
      outProf[i] /= scanCount;
      mean += outProf[i];
    }
    mean /= (NB - 2);
    return mean;
  };

  const meanU = sampleProfile(true, profU);
  const meanV = sampleProfile(false, profV);

  const solveAxis = (prof, meanVal, minA, maxA, minB, maxB, priorA, priorB) => {
    // On flat synthetic images with no internal grid texture, use the clean default rim inset
    if (meanVal < 3.5) return [priorA, priorB];
    const invMean = 1.0 / meanVal;

    const sampleAt = (coord) => {
      const f = coord * (NB - 1);
      const i0 = Math.max(1, Math.min(NB - 2, Math.floor(f)));
      const i1 = Math.min(NB - 2, i0 + 1);
      const frac = f - i0;
      return (prof[i0] * (1 - frac) + prof[i1] * frac) * invMean;
    };

    let bestScore = -1e9;
    let bestA = priorA;
    let bestB = priorB;
    const step = 0.0025;

    for (let a = minA; a <= maxA + 1e-6; a += step) {
      for (let b = minB; b <= maxB + 1e-6; b += step) {
        const span = 1.0 - a - b;
        if (span < 0.86) continue;
        let lineSum = 0;
        let centerSum = 0;
        for (let k = 0; k <= 20; k++) {
          const uLine = a + (k / 20) * span;
          lineSum += sampleAt(uLine);
          if (k < 20) {
            const uMid = a + ((k + 0.5) / 20) * span;
            centerSum += sampleAt(uMid);
          }
        }
        const contrast = (lineSum / 21) - (centerSum / 20);
        const priorPen = 260 * ((a - priorA) * (a - priorA) + (b - priorB) * (b - priorB));
        const score = contrast - priorPen;
        if (score > bestScore) {
          bestScore = score;
          bestA = a;
          bestB = b;
        }
      }
    }
    return [bestA, bestB];
  };

  // Standard Mattel tray: ~2.2-2.6% left/right/top rim; slightly deeper bottom wall under tilt
  const [inL, inR] = solveAxis(profU, meanU, 0.012, 0.044, 0.012, 0.044, 0.024, 0.024);
  const [inT, inB] = solveAxis(profV, meanV, 0.012, 0.044, 0.014, 0.056, 0.024, 0.030);

  return [
    projectPoint(H, inL, inT),
    projectPoint(H, 1 - inR, inT),
    projectPoint(H, 1 - inR, 1 - inB),
    projectPoint(H, inL, 1 - inB),
  ];
}

// Run connected-component + convex-hull + robust 4-edge line intersection + 20x20 grid-line inset refinement
function extractQuadFromMask(mask, gw, gh, stride, width, height, imageData) {
  const total = gw * gh;
  // 1-pass 3x3 dilation to bridge thin shadows and plastic grid grooves across the board rim
  const dilated = new Uint8Array(total);
  for (let y = 0; y < gh; y++) {
    const row = y * gw;
    for (let x = 0; x < gw; x++) {
      if (!mask[row + x]) continue;
      const y0 = y > 0 ? y - 1 : 0;
      const y1 = y + 1 < gh ? y + 1 : gh - 1;
      const x0 = x > 0 ? x - 1 : 0;
      const x1 = x + 1 < gw ? x + 1 : gw - 1;
      for (let yy = y0; yy <= y1; yy++) {
        const rOff = yy * gw;
        for (let xx = x0; xx <= x1; xx++) dilated[rOff + xx] = 1;
      }
    }
  }

  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  let bestPixels = null;
  let bestCount = 0;

  for (let i = 0; i < total; i++) {
    if (!dilated[i] || visited[i]) continue;
    let qh = 0, qt = 0;
    queue[qt++] = i;
    visited[i] = 1;

    while (qh < qt) {
      const cur = queue[qh++];
      const x = cur % gw;
      const y = (cur - x) / gw;
      if (x > 0 && dilated[cur - 1] && !visited[cur - 1]) { visited[cur - 1] = 1; queue[qt++] = cur - 1; }
      if (x + 1 < gw && dilated[cur + 1] && !visited[cur + 1]) { visited[cur + 1] = 1; queue[qt++] = cur + 1; }
      if (y > 0 && dilated[cur - gw] && !visited[cur - gw]) { visited[cur - gw] = 1; queue[qt++] = cur - gw; }
      if (y + 1 < gh && dilated[cur + gw] && !visited[cur + gw]) { visited[cur + gw] = 1; queue[qt++] = cur + gw; }
    }

    if (qt > bestCount) {
      bestCount = qt;
      bestPixels = queue.slice(0, qt);
    }
  }

  const areaFrac = bestCount / total;
  if (!bestPixels || areaFrac < 0.05 || areaFrac > 0.94) return null;

  // Collect outer boundary pixels of the winning component
  const boundary = [];
  for (let k = 0; k < bestPixels.length; k++) {
    const cur = bestPixels[k];
    const x = cur % gw;
    const y = (cur - x) / gw;
    const isEdge =
      x === 0 || x === gw - 1 || y === 0 || y === gh - 1 ||
      !dilated[cur - 1] || !dilated[cur + 1] || !dilated[cur - gw] || !dilated[cur + gw];
    if (isEdge) {
      boundary.push({ x: (x + 0.5) * stride, y: (y + 0.5) * stride });
    }
  }

  if (boundary.length < 8) return null;
  const hull = convexHull(boundary);
  const roughQuad = simplifyHullToQuad(hull);
  if (!roughQuad) return null;

  const hullOrdered = alignQuadToPrev(roughQuad, null);
  const hcx = (hullOrdered[0].x + hullOrdered[1].x + hullOrdered[2].x + hullOrdered[3].x) * 0.25;
  const hcy = (hullOrdered[0].y + hullOrdered[1].y + hullOrdered[2].y + hullOrdered[3].y) * 0.25;

  // Fit 4 robust edge lines along the straight tray walls and intersect them for sharp un-notched corners
  const lines = [0, 1, 2, 3].map((s) =>
    fitOuterSideLine(boundary, hullOrdered[s], hullOrdered[(s + 1) % 4], hcx, hcy),
  );
  let outerQuad = hullOrdered;
  if (lines.every(Boolean)) {
    const fitted = [
      intersectLines(lines[3], lines[0]),
      intersectLines(lines[0], lines[1]),
      intersectLines(lines[1], lines[2]),
      intersectLines(lines[2], lines[3]),
    ];
    const avgSide = (
      Math.hypot(hullOrdered[1].x - hullOrdered[0].x, hullOrdered[1].y - hullOrdered[0].y) +
      Math.hypot(hullOrdered[2].x - hullOrdered[1].x, hullOrdered[2].y - hullOrdered[1].y)
    ) * 0.5;
    const maxShift = Math.max(24, avgSide * 0.18);
    if (fitted.every((pt, i) => pt && Math.hypot(pt.x - hullOrdered[i].x, pt.y - hullOrdered[i].y) <= maxShift)) {
      outerQuad = alignQuadToPrev(fitted, hullOrdered);
    }
  }

  // Compensate ~0.75 * stride outward expansion caused by the 1-pass 3x3 mask dilation
  const ocx = (outerQuad[0].x + outerQuad[1].x + outerQuad[2].x + outerQuad[3].x) * 0.25;
  const ocy = (outerQuad[0].y + outerQuad[1].y + outerQuad[2].y + outerQuad[3].y) * 0.25;
  const shrinkPx = stride * 0.75;
  outerQuad = outerQuad.map((pt) => {
    const vx = pt.x - ocx;
    const vy = pt.y - ocy;
    const d = Math.hypot(vx, vy);
    const scale = d > shrinkPx ? (d - shrinkPx) / d : 1;
    return { x: ocx + vx * scale, y: ocy + vy * scale };
  });

  // Geometric validity: side lengths, perspective taper ratio, interior angles, and solidity
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const sides = [
    dist(outerQuad[0], outerQuad[1]),
    dist(outerQuad[1], outerQuad[2]),
    dist(outerQuad[2], outerQuad[3]),
    dist(outerQuad[3], outerQuad[0]),
  ];
  const minSide = Math.min(...sides);
  if (minSide < Math.min(width, height) * 0.14) return null;

  const avgW = (sides[0] + sides[2]) * 0.5;
  const avgH = (sides[1] + sides[3]) * 0.5;
  const aspect = avgW / Math.max(1, avgH);
  if (aspect < 0.38 || aspect > 2.65) return null;

  const wTaper = Math.max(sides[0], sides[2]) / Math.max(1, Math.min(sides[0], sides[2]));
  const hTaper = Math.max(sides[1], sides[3]) / Math.max(1, Math.min(sides[1], sides[3]));
  if (wTaper > 2.4 || hTaper > 2.4) return null;

  for (let i = 0; i < 4; i++) {
    const pPrev = outerQuad[(i + 3) % 4];
    const pCur = outerQuad[i];
    const pNext = outerQuad[(i + 1) % 4];
    const v1x = pPrev.x - pCur.x, v1y = pPrev.y - pCur.y;
    const v2x = pNext.x - pCur.x, v2y = pNext.y - pCur.y;
    const d1 = Math.hypot(v1x, v1y), d2 = Math.hypot(v2x, v2y);
    if (d1 < 1 || d2 < 1) return null;
    const cosA = (v1x * v2x + v1y * v2y) / (d1 * d2);
    if (cosA > 0.78 || cosA < -0.84) return null;
  }

  let polyArea = 0;
  for (let i = 0; i < 4; i++) {
    const a = outerQuad[i], b = outerQuad[(i + 1) % 4];
    polyArea += (a.x * b.y - b.x * a.y);
  }
  polyArea = Math.abs(polyArea) * 0.5;
  const quadFrac = polyArea / (width * height);
  if (quadFrac < 0.06 || quadFrac > 0.94) return null;

  const compAreaPx = bestCount * stride * stride;
  const solidity = compAreaPx / Math.max(1, polyArea);
  if (solidity < 0.34) return null;

  // Snap inner playing grid to the 20x20 molded plastic grooves via per-side inset optimization
  const refined = refineGridInsets(imageData, outerQuad);
  if (refined) return refined;

  const inset = 0.028;
  return outerQuad.map((pt) => ({
    x: pt.x + (ocx - pt.x) * inset,
    y: pt.y + (ocy - pt.y) * inset,
  }));
}

// Auto-detect Blokus board quad at arbitrary rotation and perspective angle
export function detectBoardQuad(imageData) {
  const { data, width, height } = imageData;
  const stride = Math.max(2, Math.round(Math.max(width, height) / 160));
  const gw = Math.floor(width / stride);
  const gh = Math.floor(height / stride);
  const total = gw * gh;
  if (total < 120) return null;

  const whiteness = new Float32Array(total);
  const lum = new Float32Array(total);
  const satArr = new Float32Array(total);
  let wSum = 0, wSumSq = 0;
  let lSum = 0, lSumSq = 0;

  for (let y = 0; y < gh; y++) {
    const py = y * stride;
    for (let x = 0; x < gw; x++) {
      const px = x * stride;
      const idx = (py * width + px) * 4;
      const r = data[idx], g = data[idx + 1], b = data[idx + 2];
      const maxC = Math.max(r, g, b);
      const minC = Math.min(r, g, b);
      const sat = maxC > 0 ? (maxC - minC) / maxC : 0;
      const l = 0.299 * r + 0.587 * g + 0.114 * b;
      // Whiteness strongly separates cool white plastic from warm oak wood tables & human skin
      const wScore = l * Math.max(0, 1 - 1.35 * sat);
      const gi = y * gw + x;
      whiteness[gi] = wScore;
      lum[gi] = l;
      satArr[gi] = sat;
      wSum += wScore;
      wSumSq += wScore * wScore;
      lSum += l;
      lSumSq += l * l;
    }
  }

  const wMean = wSum / total;
  const wStd = Math.sqrt(Math.max(0, wSumSq / total - wMean * wMean));
  const lMean = lSum / total;
  const lStd = Math.sqrt(Math.max(0, lSumSq / total - lMean * lMean));
  if (wStd < 10 && lStd < 12) return null;

  const mask = new Uint8Array(total);

  // Pass 1 (Primary): Whiteness Otsu — cleanly isolates white Blokus tray from wood, hands, & spare tiles
  if (wStd >= 10) {
    const otsuW = computeOtsuThreshold(whiteness);
    const whiteT = Math.max(82, Math.min(200, Math.max(otsuW, wMean + 0.22 * wStd)));
    for (let i = 0; i < total; i++) {
      if (whiteness[i] >= whiteT && satArr[i] < 0.28) mask[i] = 1;
    }
    const q1 = extractQuadFromMask(mask, gw, gh, stride, width, height, imageData);
    if (q1) return q1;
  }

  // Pass 2 (Fallback for dim lighting / cool-tinted tables): luminance Otsu with low-saturation guard
  const otsuL = computeOtsuThreshold(lum);
  const lumT = Math.max(85, Math.min(215, otsuL));
  mask.fill(0);
  for (let i = 0; i < total; i++) {
    if (lum[i] >= lumT && satArr[i] < 0.36) mask[i] = 1;
  }
  const q2 = extractQuadFromMask(mask, gw, gh, stride, width, height, imageData);
  if (q2) return q2;

  // Pass 3 (Light table fallback): strict top neutral highlights
  const strictT = Math.max(lumT + 14, Math.min(225, lMean + 0.55 * lStd));
  mask.fill(0);
  for (let i = 0; i < total; i++) {
    if (lum[i] >= strictT && satArr[i] < 0.26) mask[i] = 1;
  }
  return extractQuadFromMask(mask, gw, gh, stride, width, height, imageData);
}

// Smooth, jitter-free, occlusion-resistant continuous 4-corner tracker for handheld live camera AR
export class QuadTracker {
  constructor() {
    this.reset();
  }

  reset() {
    this.locked = false;
    this.consecutiveLocks = 0;
    this.missedFrames = 0;
    this.pendingJumpQuad = null;
    this.pendingJumpCount = 0;
  }

  update(detectedQuad, currentQuad, stageW) {
    if (!detectedQuad) {
      this.missedFrames++;
      this.pendingJumpQuad = null;
      this.pendingJumpCount = 0;
      // Hold the locked AR frame for ~1.8s so passing hands never break the overlay lock
      if (this.missedFrames >= 18) {
        this.locked = false;
        this.consecutiveLocks = 0;
      }
      return {
        quad: currentQuad,
        movedPx: 0,
        status: this.locked ? 'holding' : 'searching',
      };
    }

    this.missedFrames = 0;
    const aligned = alignQuadToPrev(detectedQuad, this.locked ? currentQuad : null);

    if (!currentQuad || !this.locked) {
      this.locked = true;
      this.consecutiveLocks = 1;
      this.pendingJumpQuad = null;
      this.pendingJumpCount = 0;
      return { quad: aligned, movedPx: 999, status: 'locked' };
    }

    let totalDisp = 0;
    let maxSideDelta = 0;
    for (let i = 0; i < 4; i++) {
      totalDisp += Math.hypot(aligned[i].x - currentQuad[i].x, aligned[i].y - currentQuad[i].y);
      const sOld = Math.hypot(
        currentQuad[(i + 1) % 4].x - currentQuad[i].x,
        currentQuad[(i + 1) % 4].y - currentQuad[i].y,
      );
      const sNew = Math.hypot(
        aligned[(i + 1) % 4].x - aligned[i].x,
        aligned[(i + 1) % 4].y - aligned[i].y,
      );
      if (sOld > 10) {
        const rel = Math.abs(sNew - sOld) / sOld;
        if (rel > maxSideDelta) maxSideDelta = rel;
      }
    }
    const avgDisp = totalDisp * 0.25;

    // Reject sudden jumps OR sudden single-edge deformations (e.g., hand blocking one border)
    const jumpLimit = Math.max(75, stageW * 0.24);
    const isSuddenAnomaly = this.consecutiveLocks >= 3 && (avgDisp > jumpLimit || maxSideDelta > 0.16);
    if (isSuddenAnomaly) {
      if (this.pendingJumpQuad) {
        let pDisp = 0;
        for (let i = 0; i < 4; i++) {
          pDisp += Math.hypot(aligned[i].x - this.pendingJumpQuad[i].x, aligned[i].y - this.pendingJumpQuad[i].y);
        }
        if (pDisp * 0.25 < 38) {
          this.pendingJumpCount++;
        } else {
          this.pendingJumpQuad = aligned;
          this.pendingJumpCount = 1;
        }
      } else {
        this.pendingJumpQuad = aligned;
        this.pendingJumpCount = 1;
      }

      if (this.pendingJumpCount < 3) {
        return { quad: currentQuad, movedPx: 0, status: 'holding' };
      }
      this.pendingJumpQuad = null;
      this.pendingJumpCount = 0;
    } else {
      this.pendingJumpQuad = null;
      this.pendingJumpCount = 0;
    }

    this.consecutiveLocks++;

    // Sub-pixel jitter deadzone: rock-solid locked overlay when phone is held steady
    if (this.consecutiveLocks >= 3 && avgDisp < 1.8) {
      return { quad: currentQuad, movedPx: 0, status: 'locked' };
    }

    // Adaptive EMA: strong damping on small tremors, fast follow when panning/tilting
    let alpha = 0.28;
    if (avgDisp < 4.0) alpha = 0.16;
    else if (avgDisp < 12) alpha = 0.30;
    else if (avgDisp < 36) alpha = 0.50;
    else alpha = 0.72;

    const smoothed = currentQuad.map((prev, i) => ({
      x: prev.x + (aligned[i].x - prev.x) * alpha,
      y: prev.y + (aligned[i].y - prev.y) * alpha,
    }));

    return { quad: smoothed, movedPx: avgDisp * alpha, status: 'locked' };
  }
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

// Draw a realistic tabletop physical Blokus board onto a canvas (used in Demo Mode)
export function renderSyntheticTabletop(ctx, width, height, grid, quad) {
  const bgGrad = ctx.createRadialGradient(width * 0.5, height * 0.45, width * 0.1, width * 0.5, height * 0.5, width * 0.85);
  bgGrad.addColorStop(0, '#2a2623');
  bgGrad.addColorStop(1, '#141210');
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, width, height);

  const H = computeHomography(quad);
  if (!H) return;

  const rimPad = 0.032;
  const rimPts = [
    projectPoint(H, -rimPad, -rimPad),
    projectPoint(H, 1 + rimPad, -rimPad),
    projectPoint(H, 1 + rimPad, 1 + rimPad),
    projectPoint(H, -rimPad, 1 + rimPad),
  ];
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.65)';
  ctx.shadowBlur = 28;
  ctx.shadowOffsetY = 12;
  ctx.fillStyle = '#e7e5e4';
  ctx.beginPath();
  ctx.moveTo(rimPts[0].x, rimPts[0].y);
  for (let i = 1; i < 4; i++) ctx.lineTo(rimPts[i].x, rimPts[i].y);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  ctx.fillStyle = '#f5f5f4';
  ctx.beginPath();
  ctx.moveTo(quad[0].x, quad[0].y);
  for (let i = 1; i < 4; i++) ctx.lineTo(quad[i].x, quad[i].y);
  ctx.closePath();
  ctx.fill();

  const tileFills = [null, '#2563eb', '#eab308', '#dc2626', '#16a34a'];
  const tileHighlights = [null, '#60a5fa', '#fef08a', '#f87171', '#4ade80'];

  for (let r = 0; r < 20; r++) {
    for (let c = 0; c < 20; c++) {
      const p0 = projectPoint(H, c / 20, r / 20);
      const p1 = projectPoint(H, (c + 1) / 20, r / 20);
      const p2 = projectPoint(H, (c + 1) / 20, (r + 1) / 20);
      const p3 = projectPoint(H, c / 20, (r + 1) / 20);

      const v = grid[r * 20 + c];
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.lineTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.lineTo(p3.x, p3.y);
      ctx.closePath();

      if (v >= 1 && v <= 4) {
        ctx.fillStyle = tileFills[v];
        ctx.fill();
        ctx.strokeStyle = tileHighlights[v];
        ctx.lineWidth = 1;
        ctx.stroke();
      } else {
        ctx.strokeStyle = 'rgba(120, 113, 108, 0.28)';
        ctx.lineWidth = 0.9;
        ctx.stroke();
      }
    }
  }
}

// ============================================================================
// Offline "Scan Spread Pieces" Silhouette Scanner (detects remaining hand)
// ============================================================================

function buildDihedralTemplates(pieceCatalog) {
  const templates = [];
  for (const pc of pieceCatalog) {
    const seen = new Set();
    const orients = [];
    for (let flip = 0; flip < 2; flip++) {
      for (let rot = 0; rot < 4; rot++) {
        let cells = pc.cells.map(([r, c]) => {
          let rr = r, cc = flip ? -c : c;
          for (let k = 0; k < rot; k++) {
            const nr = cc, nc = -rr;
            rr = nr; cc = nc;
          }
          return [rr, cc];
        });
        let minR = Infinity, minC = Infinity, maxR = -Infinity, maxC = -Infinity;
        for (const [r, c] of cells) {
          if (r < minR) minR = r;
          if (c < minC) minC = c;
          if (r > maxR) maxR = r;
          if (c > maxC) maxC = c;
        }
        const h = maxR - minR + 1;
        const w = maxC - minC + 1;
        const mask = new Uint8Array(h * w);
        const norm = [];
        for (const [r, c] of cells) {
          const nr = r - minR, nc = c - minC;
          mask[nr * w + nc] = 1;
          norm.push(`${nr},${nc}`);
        }
        norm.sort();
        const key = `${h}x${w}:${norm.join(';')}`;
        if (!seen.has(key)) {
          seen.add(key);
          orients.push({ h, w, mask });
        }
      }
    }
    templates.push({ id: pc.id, name: pc.name, size: pc.size, orients });
  }
  return templates;
}

function morphPass(mask, w, h, dilate) {
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = y > 0 ? y - 1 : 0;
    const y1 = y + 1 < h ? y + 1 : h - 1;
    for (let x = 0; x < w; x++) {
      const x0 = x > 0 ? x - 1 : 0;
      const x1 = x + 1 < w ? x + 1 : w - 1;
      let val = dilate ? 0 : 1;
      outer:
      for (let yy = y0; yy <= y1; yy++) {
        const ro = yy * w;
        for (let xx = x0; xx <= x1; xx++) {
          const p = mask[ro + xx];
          if (dilate ? p : !p) {
            val = dilate ? 1 : 0;
            break outer;
          }
        }
      }
      out[y * w + x] = val;
    }
  }
  return out;
}

// Match a single pixel blob against all 21 piece templates at a candidate unit-square size u
function matchBlobAtUnitSize(blob, u, templates) {
  const pts = blob.pts;
  const nPts = pts.length;
  const areaUnits = nPts / (u * u);
  if (areaUnits < 0.45 || areaUnits > 6.6) return [];

  const candidates = []; // best score per pieceId
  const bestByPiece = new Float32Array(templates.length);

  // 15 angles across [0, 90) degrees cover all 360° because dihedral templates include 90° rotations
  for (let aIdx = 0; aIdx < 15; aIdx++) {
    const ang = (aIdx * Math.PI) / 30;
    const ca = Math.cos(ang), sa = Math.sin(ang);

    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < nPts; i++) {
      const dx = pts[i].x - blob.cx;
      const dy = pts[i].y - blob.cy;
      const rx = dx * ca + dy * sa;
      const ry = -dx * sa + dy * ca;
      if (rx < minX) minX = rx;
      if (rx > maxX) maxX = rx;
      if (ry < minY) minY = ry;
      if (ry > maxY) maxY = ry;
    }

    const spanX = maxX - minX;
    const spanY = maxY - minY;
    const gw = Math.round(spanX / u);
    const gh = Math.round(spanY / u);
    if (gw < 1 || gw > 5 || gh < 1 || gh > 5) continue;

    // Require tight integer grid span fit (rejects rotated boxes that overshoot by half a square)
    const spanErr = Math.abs(spanX / u - gw) + Math.abs(spanY / u - gh);
    if (spanErr > 0.72) continue;

    const counts = new Float32Array(gw * gh);
    const cellW = spanX / gw;
    const cellH = spanY / gh;
    let maxCnt = 0;

    for (let i = 0; i < nPts; i++) {
      const dx = pts[i].x - blob.cx;
      const dy = pts[i].y - blob.cy;
      const rx = dx * ca + dy * sa;
      const ry = -dx * sa + dy * ca;
      let gx = Math.floor((rx - minX) / cellW);
      let gy = Math.floor((ry - minY) / cellH);
      if (gx < 0) gx = 0; else if (gx >= gw) gx = gw - 1;
      if (gy < 0) gy = 0; else if (gy >= gh) gy = gh - 1;
      const ci = gy * gw + gx;
      counts[ci]++;
      if (counts[ci] > maxCnt) maxCnt = counts[ci];
    }
    if (maxCnt <= 0) continue;

    const fillThresh = Math.max(0.32 * u * u, 0.42 * maxCnt);
    const cellMask = new Uint8Array(gw * gh);
    for (let i = 0; i < gw * gh; i++) {
      if (counts[i] >= fillThresh) cellMask[i] = 1;
    }

    const spanScore = Math.exp(-spanErr * spanErr * 2.2);

    for (let ti = 0; ti < templates.length; ti++) {
      const tmpl = templates[ti];
      const areaDiff = Math.abs(areaUnits - tmpl.size);
      if (areaDiff > 1.15) continue;
      const areaScore = Math.exp(-(areaDiff * areaDiff) / 0.45);

      for (const ori of tmpl.orients) {
        if (ori.w !== gw || ori.h !== gh) continue;
        let inter = 0, uni = 0;
        let softMatch = 0;
        for (let i = 0; i < gw * gh; i++) {
          const a = cellMask[i], b = ori.mask[i];
          if (a && b) inter++;
          if (a || b) uni++;
          const fillFrac = Math.min(1, counts[i] / Math.max(1, maxCnt));
          softMatch += b ? fillFrac : (1 - fillFrac);
        }
        const iou = uni > 0 ? inter / uni : 0;
        const soft = softMatch / (gw * gh);
        const totalScore = (0.58 * iou + 0.22 * soft + 0.20 * spanScore) * (0.55 + 0.45 * areaScore);
        if (totalScore > bestByPiece[ti]) {
          bestByPiece[ti] = totalScore;
        }
      }
    }
  }

  for (let ti = 0; ti < templates.length; ti++) {
    if (bestByPiece[ti] >= 0.56) {
      candidates.push({ pieceIdx: ti, pieceId: templates[ti].id, name: templates[ti].name, score: bestByPiece[ti] });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  return candidates;
}

// Segment and identify remaining Blokus pieces of targetPlayer (0=Blue..3=Green) spread flat on a table
export function scanSpreadPiecesFromImageData(imageData, targetPlayer, pieceCatalog, satThreshold = 0.26, calibration = null) {
  const { data, width, height } = imageData;
  const targetCls = targetPlayer + 1;
  const stride = Math.max(1, Math.round(Math.max(width, height) / 340));
  const gw = Math.floor(width / stride);
  const gh = Math.floor(height / stride);
  const total = gw * gh;
  if (total < 100 || !Array.isArray(pieceCatalog) || pieceCatalog.length === 0) {
    return { detectedMask: 0, pieces: [], blobCount: 0, unmatchedCount: 0, unitSize: 0 };
  }

  // Estimate neutral tabletop background from lowest-saturation 30% of sampled pixels
  const bgSamples = [];
  for (let y = 0; y < gh; y += 2) {
    const py = y * stride;
    for (let x = 0; x < gw; x += 2) {
      const idx = (py * width + x * stride) * 4;
      const r = data[idx], g = data[idx + 1], b = data[idx + 2];
      const { s } = rgbToHsv(r, g, b);
      bgSamples.push({ s, r, g, b });
    }
  }
  bgSamples.sort((a, b) => a.s - b.s);
  const bgCnt = Math.max(20, Math.floor(bgSamples.length * 0.30));
  let bgr = 0, bgg = 0, bgb = 0;
  for (let i = 0; i < bgCnt; i++) {
    bgr += bgSamples[i].r; bgg += bgSamples[i].g; bgb += bgSamples[i].b;
  }
  const bgRgb = { r: bgr / bgCnt, g: bgg / bgCnt, b: bgb / bgCnt };

  const effSat = Math.max(0.16, satThreshold - 0.04);
  const rawMask = new Uint8Array(total);
  for (let y = 0; y < gh; y++) {
    const py = y * stride;
    const ro = y * gw;
    for (let x = 0; x < gw; x++) {
      const idx = (py * width + x * stride) * 4;
      const res = classifyCellProbs(data[idx], data[idx + 1], data[idx + 2], effSat, bgRgb, calibration);
      if (res.cls === targetCls) rawMask[ro + x] = 1;
    }
  }

  // Close glare pinholes (dilate->erode), then remove speckles (erode->dilate)
  const closed = morphPass(morphPass(rawMask, gw, gh, true), gw, gh, false);
  const clean = morphPass(morphPass(closed, gw, gh, false), gw, gh, true);

  // 4-connected components
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  const minBlobPx = Math.max(14, Math.floor(total * 0.00045));
  const maxBlobPx = Math.floor(total * 0.32);
  const blobs = [];

  for (let i = 0; i < total; i++) {
    if (!clean[i] || visited[i]) continue;
    let qh = 0, qt = 0;
    queue[qt++] = i;
    visited[i] = 1;
    while (qh < qt) {
      const cur = queue[qh++];
      const x = cur % gw;
      const y = (cur - x) / gw;
      if (x > 0 && clean[cur - 1] && !visited[cur - 1]) { visited[cur - 1] = 1; queue[qt++] = cur - 1; }
      if (x + 1 < gw && clean[cur + 1] && !visited[cur + 1]) { visited[cur + 1] = 1; queue[qt++] = cur + 1; }
      if (y > 0 && clean[cur - gw] && !visited[cur - gw]) { visited[cur - gw] = 1; queue[qt++] = cur - gw; }
      if (y + 1 < gh && clean[cur + gw] && !visited[cur + gw]) { visited[cur + gw] = 1; queue[qt++] = cur + gw; }
    }
    if (qt < minBlobPx || qt > maxBlobPx) continue;
    const pts = [];
    let sx = 0, sy = 0;
    for (let k = 0; k < qt; k++) {
      const c = queue[k];
      const x = c % gw;
      const y = (c - x) / gw;
      pts.push({ x, y });
      sx += x; sy += y;
    }
    blobs.push({ pts, area: qt, cx: sx / qt, cy: sy / qt });
  }

  if (blobs.length === 0) {
    return { detectedMask: 0, pieces: [], blobCount: 0, unmatchedCount: 0, unitSize: 0 };
  }

  blobs.sort((a, b) => b.area - a.area);
  if (blobs.length > 24) blobs.length = 24;

  // Propose candidate global unit-square sizes u from each blob's area / k (k=1..5)
  const rawU = [];
  for (const b of blobs) {
    for (let k = 1; k <= 5; k++) {
      const u = Math.sqrt(b.area / k);
      if (u >= 3.5 && u <= Math.min(gw, gh) * 0.45) rawU.push(u);
    }
  }
  rawU.sort((a, b) => a - b);
  const uniqU = [];
  for (const u of rawU) {
    if (uniqU.length === 0 || (u - uniqU[uniqU.length - 1]) / u > 0.04) {
      uniqU.push(u);
    }
  }

  // Pre-rank u candidates by area-integer consistency across all blobs
  const rankedU = uniqU.map((u) => {
    const u2 = u * u;
    let s = 0;
    for (const b of blobs) {
      const r = b.area / u2;
      const k = Math.round(r);
      if (k < 1 || k > 5) s -= 0.4;
      else s += Math.exp(-Math.pow((r - k) / 0.28, 2));
    }
    return { u, s };
  }).sort((a, b) => b.s - a.s).slice(0, 7);

  const templates = buildDihedralTemplates(pieceCatalog);

  let bestSolution = { totalScore: -1, u: 0, assigned: [] };
  for (const { u } of rankedU) {
    const allEdges = [];
    for (let bi = 0; bi < blobs.length; bi++) {
      const matches = matchBlobAtUnitSize(blobs[bi], u, templates);
      for (const m of matches) {
        allEdges.push({ bi, ...m });
      }
    }
    allEdges.sort((a, b) => b.score - a.score);

    const usedBlob = new Uint8Array(blobs.length);
    const usedPiece = new Uint8Array(templates.length);
    const assigned = [];
    let totalScore = 0;
    for (const e of allEdges) {
      if (usedBlob[e.bi] || usedPiece[e.pieceIdx]) continue;
      usedBlob[e.bi] = 1;
      usedPiece[e.pieceIdx] = 1;
      assigned.push({
        id: e.pieceId,
        name: e.name,
        score: e.score,
        cx: blobs[e.bi].cx * stride,
        cy: blobs[e.bi].cy * stride,
      });
      totalScore += e.score;
    }

    if (totalScore > bestSolution.totalScore) {
      bestSolution = { totalScore, u, assigned };
    }
  }

  let detectedMask = 0;
  for (const p of bestSolution.assigned) {
    detectedMask |= (1 << p.id);
  }
  bestSolution.assigned.sort((a, b) => a.id - b.id);

  return {
    detectedMask,
    pieces: bestSolution.assigned,
    blobCount: blobs.length,
    unmatchedCount: Math.max(0, blobs.length - bestSolution.assigned.length),
    unitSize: bestSolution.u * stride,
  };
}

