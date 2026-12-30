// Projective 3x3 homography + adaptive HSV/chroma 20x20 Blokus board scanner

// Solve 8x8 linear system A * x = b via Gaussian elimination with partial pivoting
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

// Compute inverse of 3x3 matrix H (maps screen/image point (x,y) -> board (u,v) in [0,1]^2)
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

// Convert RGB [0..255] to HSV (h in [0,360), s in [0,1], v in [0,1])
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

// Classify one cell's averaged RGB color into 0=Empty, 1=Blue, 2=Yellow, 3=Red, 4=Green
function classifyCellColor(r, g, b, satThreshold, bgRgb) {
  // White-balance subtly against estimated empty board background
  const gainR = bgRgb.r > 60 ? Math.min(1.4, Math.max(0.7, 220 / bgRgb.r)) : 1.0;
  const gainG = bgRgb.g > 60 ? Math.min(1.4, Math.max(0.7, 220 / bgRgb.g)) : 1.0;
  const gainB = bgRgb.b > 60 ? Math.min(1.4, Math.max(0.7, 220 / bgRgb.b)) : 1.0;

  const br = Math.min(255, r * gainR);
  const bg = Math.min(255, g * gainG);
  const bb = Math.min(255, b * gainB);

  const { h, s, v, chroma } = rgbToHsv(br, bg, bb);

  // Empty white/gray board squares have low saturation & low chroma
  if (s < satThreshold || chroma < satThreshold * 0.55 || v < 0.14) {
    return 0;
  }

  // Blokus hue ranges (calibrated for physical plastic tiles under indoor & daylight lighting)
  if (h >= 332 || h < 22) return 3;      // Red
  if (h >= 22 && h < 74) return 2;       // Yellow
  if (h >= 74 && h < 172) return 4;      // Green
  if (h >= 172 && h < 285) return 1;     // Blue
  return 3;                              // Magenta-tinted red under warm LEDs
}

// Sample 20x20 grid from an ImageData buffer using homography H (unit [0,1]^2 -> pixel coords)
export function scanBoardFromImageData(imageData, H, satThreshold = 0.28) {
  const { data, width, height } = imageData;
  const rawRgb = new Array(400);
  const satList = [];

  // 1. Sample 3x3 interior sub-grid for each of the 400 cells (avoids plastic grooves/borders)
  const offsets = [-0.22, 0.0, 0.22];
  for (let r = 0; r < 20; r++) {
    for (let c = 0; c < 20; c++) {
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
      const avg = cnt > 0 ? { r: sr / cnt, g: sg / cnt, b: sb / cnt } : { r: 220, g: 220, b: 220 };
      rawRgb[r * 20 + c] = avg;
      const hsv = rgbToHsv(avg.r, avg.g, avg.b);
      satList.push({ s: hsv.s, ...avg });
    }
  }

  // 2. Estimate empty-board neutral background from the lowest-saturation 25% of cells
  satList.sort((a, b) => a.s - b.s);
  const bgCount = Math.max(10, Math.floor(satList.length * 0.25));
  let bgr = 0, bgg = 0, bgb = 0;
  for (let i = 0; i < bgCount; i++) {
    bgr += satList[i].r;
    bgg += satList[i].g;
    bgb += satList[i].b;
  }
  const bgRgb = { r: bgr / bgCount, g: bgg / bgCount, b: bgb / bgCount };

  // 3. Classify all 400 cells
  const grid = new Uint8Array(400);
  for (let sq = 0; sq < 400; sq++) {
    const { r, g, b } = rawRgb[sq];
    grid[sq] = classifyCellColor(r, g, b, satThreshold, bgRgb);
  }
  return grid;
}

// Temporal majority-vote smoother across recent live frames to eliminate camera flicker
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

// Draw a realistic tabletop physical Blokus board onto an offscreen canvas (used in Demo Mode)
export function renderSyntheticTabletop(ctx, width, height, grid, quad) {
  // Warm tabletop wood/slate surface
  const bgGrad = ctx.createRadialGradient(width * 0.5, height * 0.45, width * 0.1, width * 0.5, height * 0.5, width * 0.85);
  bgGrad.addColorStop(0, '#2a2623');
  bgGrad.addColorStop(1, '#141210');
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, width, height);

  const H = computeHomography(quad);
  if (!H) return;

  // Outer plastic board tray rim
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

  // Inner white playing surface
  ctx.fillStyle = '#f5f5f4';
  ctx.beginPath();
  ctx.moveTo(quad[0].x, quad[0].y);
  for (let i = 1; i < 4; i++) ctx.lineTo(quad[i].x, quad[i].y);
  ctx.closePath();
  ctx.fill();

  const tileFills = [null, '#2563eb', '#eab308', '#dc2626', '#16a34a'];
  const tileHighlights = [null, '#60a5fa', '#fef08a', '#f87171', '#4ade80'];

  // Draw all 400 cells with subtle molded ridges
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
        // Subtle bevel highlight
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
