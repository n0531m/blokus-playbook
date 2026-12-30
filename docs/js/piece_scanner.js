// Offline "Scan Spread Pieces" rotation/flip/scale-invariant silhouette scanner
import { classifyCellProbs, rgbToHsv } from './color_scan.js';

function buildDihedralTemplates(pieceCatalog) {
  const templates = [];
  for (const pc of pieceCatalog) {
    const seen = new Set();
    const orients = [];
    for (let flip = 0; flip < 2; flip++) {
      for (let rot = 0; rot < 4; rot++) {
        const cells = pc.cells.map(([r, c]) => {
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
