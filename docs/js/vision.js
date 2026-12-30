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

function applyWhiteBalance(r, g, b, bgRgb) {
  const gainR = bgRgb.r > 60 ? Math.min(1.4, Math.max(0.7, 220 / bgRgb.r)) : 1.0;
  const gainG = bgRgb.g > 60 ? Math.min(1.4, Math.max(0.7, 220 / bgRgb.g)) : 1.0;
  const gainB = bgRgb.b > 60 ? Math.min(1.4, Math.max(0.7, 220 / bgRgb.b)) : 1.0;
  return [
    Math.min(255, r * gainR),
    Math.min(255, g * gainG),
    Math.min(255, b * gainB),
  ];
}

// Classify one cell into 0=Empty, 1=Blue, 2=Yellow, 3=Red, 4=Green
function classifyCellColor(r, g, b, satThreshold, bgRgb, calibration = null) {
  if (Array.isArray(calibration) && calibration.length === 5 && calibration.every((p) => Array.isArray(p))) {
    const lab = rgbToLab(r, g, b);
    // Sensitivity slider nudges the Empty bias so users can tighten/loosen glare rejection
    const emptyBias = (satThreshold - 0.28) * 32.0;
    let bestCls = 0;
    let bestDist = deltaE(lab, calibration[0]) - emptyBias;
    for (let c = 1; c < 5; c++) {
      const d = deltaE(lab, calibration[c]);
      if (d < bestDist) {
        bestDist = d;
        bestCls = c;
      }
    }
    return bestCls;
  }

  const [br, bg, bb] = applyWhiteBalance(r, g, b, bgRgb);
  const { h, s, v, chroma } = rgbToHsv(br, bg, bb);
  const lab = rgbToLab(br, bg, bb);
  const labChroma = Math.hypot(lab[1], lab[2]);

  // Translucent yellow tiles over white grids often read desaturated; give yellow extra margin
  const isYellowish = (h >= 24 && h < 74 && lab[2] > 14);
  const effSat = isYellowish ? satThreshold * 0.72 : satThreshold;
  const minLabChroma = isYellowish ? (satThreshold * 46) : (satThreshold * 54);

  if ((s < effSat && labChroma < minLabChroma) || chroma < effSat * 0.45) {
    return 0;
  }
  // Allow darker shadowed Blue/Green tiles if chroma is clear
  if (v < 0.10 || (v < 0.15 && labChroma < 18)) {
    return 0;
  }

  if (h >= 330 || h < 22) return 3;      // Red
  if (h >= 22 && h < 74) return 2;       // Yellow
  if (h >= 74 && h < 174) return 4;      // Green
  if (h >= 174 && h < 288) return 1;     // Blue
  return 3;
}

// Sample averaged interior 3x3 RGB for a single cell (r, c) — used by 5-tap color calibration
export function sampleCellRgb(imageData, H, r, c) {
  const { data, width, height } = imageData;
  const offsets = [-0.22, 0.0, 0.22];
  let sr = 0, sg = 0, sb = 0, cnt = 0;
  for (const dy of offsets) {
    for (const dx of offsets) {
      const pt = projectPoint(H, (c + 0.5 + dx) / 20, (r + 0.5 + dy) / 20);
      const px = Math.round(pt.x);
      const py = Math.round(pt.y);
      if (px >= 0 && px < width && py >= 0 && py < height) {
        const idx = (py * width + px) * 4;
        sr += data[idx];
        sg += data[idx + 1];
        sb += data[idx + 2];
        cnt++;
      }
    }
  }
  return cnt > 0 ? { r: sr / cnt, g: sg / cnt, b: sb / cnt } : { r: 220, g: 220, b: 220 };
}

// Sample 20x20 grid from an ImageData buffer using homography H (unit [0,1]^2 -> pixel coords)
export function scanBoardFromImageData(imageData, H, satThreshold = 0.28, calibration = null) {
  const rawRgb = new Array(400);
  const satList = [];

  for (let r = 0; r < 20; r++) {
    for (let c = 0; c < 20; c++) {
      const avg = sampleCellRgb(imageData, H, r, c);
      rawRgb[r * 20 + c] = avg;
      const hsv = rgbToHsv(avg.r, avg.g, avg.b);
      satList.push({ s: hsv.s, ...avg });
    }
  }

  // Estimate empty-board neutral background from the lowest-saturation 25% of cells
  satList.sort((a, b) => a.s - b.s);
  const bgCount = Math.max(10, Math.floor(satList.length * 0.25));
  let bgr = 0, bgg = 0, bgb = 0;
  for (let i = 0; i < bgCount; i++) {
    bgr += satList[i].r;
    bgg += satList[i].g;
    bgb += satList[i].b;
  }
  const bgRgb = { r: bgr / bgCount, g: bgg / bgCount, b: bgb / bgCount };

  const grid = new Uint8Array(400);
  for (let sq = 0; sq < 400; sq++) {
    const { r, g, b } = rawRgb[sq];
    grid[sq] = classifyCellColor(r, g, b, satThreshold, bgRgb, calibration);
  }
  return grid;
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

// Run connected-component + convex-hull quad extraction on a binary mask
function extractQuadFromMask(mask, gw, gh, stride, width, height) {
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

  // Collect only outer boundary pixels of the winning component for fast convex hull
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
  const quad = simplifyHullToQuad(hull);
  if (!quad) return null;

  const ordered = alignQuadToPrev(quad, null);

  // Geometric validity: side lengths, perspective taper ratio, interior angles, and solidity
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const sides = [
    dist(ordered[0], ordered[1]),
    dist(ordered[1], ordered[2]),
    dist(ordered[2], ordered[3]),
    dist(ordered[3], ordered[0]),
  ];
  const minSide = Math.min(...sides);
  if (minSide < Math.min(width, height) * 0.14) return null;

  const avgW = (sides[0] + sides[2]) * 0.5;
  const avgH = (sides[1] + sides[3]) * 0.5;
  const aspect = avgW / Math.max(1, avgH);
  if (aspect < 0.38 || aspect > 2.65) return null;

  // Opposite-edge taper check (allows steep handheld perspective while rejecting triangles)
  const wTaper = Math.max(sides[0], sides[2]) / Math.max(1, Math.min(sides[0], sides[2]));
  const hTaper = Math.max(sides[1], sides[3]) / Math.max(1, Math.min(sides[1], sides[3]));
  if (wTaper > 2.4 || hTaper > 2.4) return null;

  // Interior corner angle check (must be roughly 40°..145°)
  for (let i = 0; i < 4; i++) {
    const pPrev = ordered[(i + 3) % 4];
    const pCur = ordered[i];
    const pNext = ordered[(i + 1) % 4];
    const v1x = pPrev.x - pCur.x, v1y = pPrev.y - pCur.y;
    const v2x = pNext.x - pCur.x, v2y = pNext.y - pCur.y;
    const d1 = Math.hypot(v1x, v1y), d2 = Math.hypot(v2x, v2y);
    if (d1 < 1 || d2 < 1) return null;
    const cosA = (v1x * v2x + v1y * v2y) / (d1 * d2);
    if (cosA > 0.78 || cosA < -0.84) return null;
  }

  let polyArea = 0;
  for (let i = 0; i < 4; i++) {
    const a = ordered[i], b = ordered[(i + 1) % 4];
    polyArea += (a.x * b.y - b.x * a.y);
  }
  polyArea = Math.abs(polyArea) * 0.5;
  const quadFrac = polyArea / (width * height);
  if (quadFrac < 0.06 || quadFrac > 0.94) return null;

  // Solidity check: component must meaningfully fill the candidate quad (rejects sparse clutter)
  const compAreaPx = bestCount * stride * stride;
  const solidity = compAreaPx / Math.max(1, polyArea);
  if (solidity < 0.36) return null;

  // Inset 3.4% toward centroid to align with inner 20x20 playing grid instead of outer white rim
  const cx = (ordered[0].x + ordered[1].x + ordered[2].x + ordered[3].x) * 0.25;
  const cy = (ordered[0].y + ordered[1].y + ordered[2].y + ordered[3].y) * 0.25;
  const inset = 0.034;
  return ordered.map((pt) => ({
    x: pt.x + (cx - pt.x) * inset,
    y: pt.y + (cy - pt.y) * inset,
  }));
}

// Auto-detect Blokus board quad at arbitrary rotation and perspective angle
export function detectBoardQuad(imageData) {
  const { data, width, height } = imageData;
  const stride = Math.max(2, Math.round(Math.max(width, height) / 140));
  const gw = Math.floor(width / stride);
  const gh = Math.floor(height / stride);
  const total = gw * gh;
  if (total < 120) return null;

  const lum = new Float32Array(total);
  const satArr = new Float32Array(total);
  let sum = 0, sumSq = 0;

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
      // Slightly attenuate saturated background objects while preserving white tray + bright yellow
      const score = sat > 0.40 ? l * 0.88 : l;
      const gi = y * gw + x;
      lum[gi] = score;
      satArr[gi] = sat;
      sum += score;
      sumSq += score * score;
    }
  }

  const mean = sum / total;
  const std = Math.sqrt(Math.max(0, sumSq / total - mean * mean));
  if (std < 12) return null; // Flat/blank frame with no contrast

  const otsuT = computeOtsuThreshold(lum);
  const primaryT = Math.max(85, Math.min(215, otsuT));

  const mask = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    if (lum[i] >= primaryT) mask[i] = 1;
  }

  let quad = extractQuadFromMask(mask, gw, gh, stride, width, height);
  if (quad) return quad;

  // Fallback pass for lighter tables: tighten threshold + prefer neutral white plastic rim
  const strictT = Math.max(primaryT + 14, Math.min(225, mean + 0.55 * std));
  mask.fill(0);
  for (let i = 0; i < total; i++) {
    if (lum[i] >= strictT && satArr[i] < 0.38) mask[i] = 1;
  }
  return extractQuadFromMask(mask, gw, gh, stride, width, height);
}

// Smooth, flicker-resistant continuous 4-corner tracker for handheld live camera AR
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
      if (this.missedFrames >= 12) {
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
    for (let i = 0; i < 4; i++) {
      totalDisp += Math.hypot(aligned[i].x - currentQuad[i].x, aligned[i].y - currentQuad[i].y);
    }
    const avgDisp = totalDisp * 0.25;

    // Reject single-frame sudden jumps (e.g., hand crossing in front of the lens)
    const jumpLimit = Math.max(90, stageW * 0.30);
    if (this.consecutiveLocks >= 4 && avgDisp > jumpLimit) {
      if (this.pendingJumpQuad) {
        let pDisp = 0;
        for (let i = 0; i < 4; i++) {
          pDisp += Math.hypot(aligned[i].x - this.pendingJumpQuad[i].x, aligned[i].y - this.pendingJumpQuad[i].y);
        }
        if (pDisp * 0.25 < 45) {
          this.pendingJumpCount++;
        } else {
          this.pendingJumpQuad = aligned;
          this.pendingJumpCount = 1;
        }
      } else {
        this.pendingJumpQuad = aligned;
        this.pendingJumpCount = 1;
      }

      if (this.pendingJumpCount < 2) {
        return { quad: currentQuad, movedPx: 0, status: 'holding' };
      }
      this.pendingJumpQuad = null;
      this.pendingJumpCount = 0;
    } else {
      this.pendingJumpQuad = null;
      this.pendingJumpCount = 0;
    }

    this.consecutiveLocks++;

    // Adaptive EMA: strong damping on micro-jitter, fast response when camera moves
    let alpha = 0.30;
    if (avgDisp < 2.2) alpha = 0.12;
    else if (avgDisp < 10) alpha = 0.26;
    else if (avgDisp < 36) alpha = 0.48;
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
