// Projective 3x3 homography and 2D polygon/quad geometry utilities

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

// 2D cross product (O->A) x (O->B)
export function cross2d(o, a, b) {
  return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
}

// Andrew's monotone chain convex hull (returns ordered vertices without duplicate end)
export function convexHull(points) {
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
export function simplifyHullToQuad(hull) {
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
