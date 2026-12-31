// Board frame detection (RANSAC 4-edge fitting + 20x20 grid-groove inset refinement), QuadTracker, and MotionGate
import {
  alignQuadToPrev,
  computeHomography,
  convexHull,
  projectPoint,
  simplifyHullToQuad,
} from './geometry.js';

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

// ---- Bright-distractor suppression (#27) --------------------------------------------------
// Glare streaks, lamp reflections, white paper or a light-coloured table next to the tray pass
// the "white & unsaturated" test and merge into the board silhouette, dragging corners outward.
// The board is isolated before quad fitting by (1) filling enclosed holes (pieces, grooves),
// (2) a morphological opening that cuts thin streaks and narrow gaps to neighbouring objects,
// (3) keeping the most board-like component, and (4) dropping mask pixels whose chroma differs
// from the tray's own plastic (warm glare on wood stays warm; the tray is neutral to the camera).

// Square (Chebyshev) erosion or dilation by radius r via separable running sums (O(n), any r);
// pixels outside the image are ignored
function morphSquare(src, gw, gh, r, erode) {
  const tmp = new Uint8Array(src.length);
  const out = new Uint8Array(src.length);
  for (let y = 0; y < gh; y++) {
    const row = y * gw;
    let sum = 0;
    for (let x = 0; x < r && x < gw; x++) sum += src[row + x];
    for (let x = 0; x < gw; x++) {
      if (x + r < gw) sum += src[row + x + r];
      if (x > r) sum -= src[row + x - r - 1];
      const win = (x + r < gw ? x + r : gw - 1) - (x > r ? x - r : 0) + 1;
      tmp[row + x] = erode ? (sum === win ? 1 : 0) : (sum > 0 ? 1 : 0);
    }
  }
  for (let x = 0; x < gw; x++) {
    let sum = 0;
    for (let y = 0; y < r && y < gh; y++) sum += tmp[y * gw + x];
    for (let y = 0; y < gh; y++) {
      if (y + r < gh) sum += tmp[(y + r) * gw + x];
      if (y > r) sum -= tmp[(y - r - 1) * gw + x];
      const win = (y + r < gh ? y + r : gh - 1) - (y > r ? y - r : 0) + 1;
      out[y * gw + x] = erode ? (sum === win ? 1 : 0) : (sum > 0 ? 1 : 0);
    }
  }
  return out;
}

// Fill background regions not connected to the image border (pieces / grooves inside the tray)
function fillHoles(mask, gw, gh) {
  const total = gw * gh;
  const reached = new Uint8Array(total);
  const queue = new Int32Array(total);
  let qt = 0;
  const seed = (i) => { if (!mask[i] && !reached[i]) { reached[i] = 1; queue[qt++] = i; } };
  for (let x = 0; x < gw; x++) { seed(x); seed((gh - 1) * gw + x); }
  for (let y = 0; y < gh; y++) { seed(y * gw); seed(y * gw + gw - 1); }
  for (let qh = 0; qh < qt; qh++) {
    const cur = queue[qh];
    const x = cur % gw;
    if (x > 0) seed(cur - 1);
    if (x + 1 < gw) seed(cur + 1);
    if (cur >= gw) seed(cur - gw);
    if (cur + gw < total) seed(cur + gw);
  }
  const out = new Uint8Array(total);
  for (let i = 0; i < total; i++) out[i] = mask[i] || !reached[i] ? 1 : 0;
  return out;
}

// Opening-based isolation: returns the most board-like opened component, or null
function isolateBoardRegion(mask, gw, gh, r) {
  const total = gw * gh;
  const filled = fillHoles(mask, gw, gh);
  const eroded = morphSquare(filled, gw, gh, r, true);
  const labels = new Int32Array(total);
  const queue = new Int32Array(total);
  let bestLabel = 0, bestScore = 0, bestCount = 0, next = 0;
  for (let i = 0; i < total; i++) {
    if (!eroded[i] || labels[i]) continue;
    next++;
    let qt = 0, holes = 0;
    labels[i] = next;
    queue[qt++] = i;
    for (let qh = 0; qh < qt; qh++) {
      const cur = queue[qh];
      if (!mask[cur]) holes++;
      const x = cur % gw;
      if (x > 0 && eroded[cur - 1] && !labels[cur - 1]) { labels[cur - 1] = next; queue[qt++] = cur - 1; }
      if (x + 1 < gw && eroded[cur + 1] && !labels[cur + 1]) { labels[cur + 1] = next; queue[qt++] = cur + 1; }
      if (cur >= gw && eroded[cur - gw] && !labels[cur - gw]) { labels[cur - gw] = next; queue[qt++] = cur - gw; }
      if (cur + gw < total && eroded[cur + gw] && !labels[cur + gw]) { labels[cur + gw] = next; queue[qt++] = cur + gw; }
    }
    // A Blokus tray is full of grooves and pieces; paper, glare and table highlights are not
    const holeFrac = holes / qt;
    const score = qt * (0.6 + Math.min(0.4, 4 * holeFrac));
    if (score > bestScore) { bestScore = score; bestLabel = next; bestCount = qt; }
  }
  if (!bestLabel || bestCount < total * 0.02) return null;
  const comp = new Uint8Array(total);
  for (let i = 0; i < total; i++) if (labels[i] === bestLabel) comp[i] = 1;
  return { comp, zone: morphSquare(comp, gw, gh, r, false) };
}

function suppressBrightDistractors(mask, gw, gh, chromaU, chromaV) {
  const total = gw * gh;
  const r = Math.max(2, Math.round(Math.max(gw, gh) / 70));
  const iso = isolateBoardRegion(mask, gw, gh, r);
  if (!iso) return null;

  // Chroma profile of the tray plastic, sampled deep inside the isolated board
  const core = morphSquare(iso.comp, gw, gh, 2, true);
  let nCore = 0;
  for (let i = 0; i < total; i++) if (core[i] && mask[i]) nCore++;
  let refined = mask;
  if (nCore >= 30) {
    // Robust median / 95th-percentile spread on <= 1024 evenly subsampled core pixels
    const step = Math.max(1, Math.floor(nCore / 1024));
    const us = new Float32Array(Math.ceil(nCore / step)), vs = new Float32Array(us.length);
    let n = 0, seen = 0;
    for (let i = 0; i < total && n < us.length; i++) {
      if (core[i] && mask[i] && (seen++ % step) === 0) { us[n] = chromaU[i]; vs[n] = chromaV[i]; n++; }
    }
    const mu = us.slice(0, n).sort()[n >> 1];
    const mv = vs.slice(0, n).sort()[n >> 1];
    const d2 = new Float32Array(n);
    for (let k = 0; k < n; k++) { const du = us[k] - mu, dv = vs[k] - mv; d2[k] = du * du + dv * dv; }
    const p95 = Math.sqrt(d2.sort()[Math.floor(n * 0.95)]);
    const tol = Math.max(0.04, Math.min(0.12, p95 * 1.5));
    const tol2 = tol * tol;
    refined = new Uint8Array(total);
    for (let i = 0; i < total; i++) {
      if (!mask[i]) continue;
      const du = chromaU[i] - mu, dv = chromaV[i] - mv;
      if (du * du + dv * dv <= tol2) refined[i] = 1;
    }
  }
  if (refined === mask) {
    const out = new Uint8Array(total);
    for (let i = 0; i < total; i++) out[i] = mask[i] && iso.zone[i] ? 1 : 0;
    return out;
  }
  const iso2 = isolateBoardRegion(refined, gw, gh, r) || iso;
  // Chroma taps straddling the tray edge mix in table colour, so the refined silhouette is ~1 cell
  // too small; restore raw-mask pixels within one cell of it to keep the true rim.
  const zone = morphSquare(iso2.zone, gw, gh, 1, false);
  const out = new Uint8Array(total);
  for (let i = 0; i < total; i++) out[i] = mask[i] && zone[i] ? 1 : 0;
  return out;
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
  // Noise-averaged chroma (2x2 taps per cell) for the tray colour-profile test
  const chromaU = new Float32Array(total);
  const chromaV = new Float32Array(total);
  const half = Math.max(1, stride >> 1);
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
      const px2 = px + half < width ? px + half : px;
      const py2 = py + half < height ? py + half : py;
      const i01 = (py * width + px2) * 4, i10 = (py2 * width + px) * 4, i11 = (py2 * width + px2) * 4;
      const ra = r + data[i01] + data[i10] + data[i11];
      const ga = g + data[i01 + 1] + data[i10 + 1] + data[i11 + 1];
      const ba = b + data[i01 + 2] + data[i10 + 2] + data[i11 + 2];
      const la = (ra + ga + ba) / 3 + 32;
      chromaU[gi] = (ra - ga) / la;
      chromaV[gi] = (ga - ba) / la;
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
  // Prefer the distractor-suppressed silhouette; fall back to the raw mask if that fails
  const extract = (m) => {
    const cleaned = suppressBrightDistractors(m, gw, gh, chromaU, chromaV);
    const q = cleaned ? extractQuadFromMask(cleaned, gw, gh, stride, width, height, imageData) : null;
    return q || extractQuadFromMask(m, gw, gh, stride, width, height, imageData);
  };

  // Pass 1 (Primary): Whiteness Otsu — cleanly isolates white Blokus tray from wood, hands, & spare tiles
  if (wStd >= 10) {
    const otsuW = computeOtsuThreshold(whiteness);
    const whiteT = Math.max(82, Math.min(200, Math.max(otsuW, wMean + 0.22 * wStd)));
    for (let i = 0; i < total; i++) {
      if (whiteness[i] >= whiteT && satArr[i] < 0.28) mask[i] = 1;
    }
    const q1 = extract(mask);
    if (q1) return q1;
  }

  // Pass 2 (Fallback for dim lighting / cool-tinted tables): luminance Otsu with low-saturation guard
  const otsuL = computeOtsuThreshold(lum);
  const lumT = Math.max(85, Math.min(215, otsuL));
  mask.fill(0);
  for (let i = 0; i < total; i++) {
    if (lum[i] >= lumT && satArr[i] < 0.36) mask[i] = 1;
  }
  const q2 = extract(mask);
  if (q2) return q2;

  // Pass 3 (Light table fallback): strict top neutral highlights
  const strictT = Math.max(lumT + 14, Math.min(225, lMean + 0.55 * lStd));
  mask.fill(0);
  for (let i = 0; i < total; i++) {
    if (lum[i] >= strictT && satArr[i] < 0.26) mask[i] = 1;
  }
  return extract(mask);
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
