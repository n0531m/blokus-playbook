// Deterministic synthetic tabletop "photos" for the vision benchmark (no real board required).
// Each scene renders a board (given grid) in perspective on a wood table with uneven lighting,
// sensor noise and an optional distractor, then round-trips through the PNG codec.
//
// Distractors model common real-world failure modes for board-corner detection (#27):
//   'board-glare'  specular streak on the board only (baseline; should be easy)
//   'table-streak' a specular streak crossing both the board and the table
//   'lamp-hotspot' a bright, desaturated lamp reflection on the table touching the tray rim
//   'paper'        a sheet of white paper lying next to the board with a small gap
//   'rim-flare'    a broad soft highlight washing out one side of the table next to the board
import { computeHomography, invert3x3, projectPoint } from '../../docs/js/vision.js';
import { decodePNG, encodePNG } from './image_io.mjs';

const PALETTE = [[228, 228, 224], [30, 80, 186], [238, 196, 36], [206, 42, 48], [24, 138, 118]];

const POSES = {
  // Mild perspective, slight rotation (original self-test pose)
  a: [{ x: 205, y: 92 }, { x: 610, y: 118 }, { x: 668, y: 530 }, { x: 140, y: 505 }],
  // Stronger rotation and keystone, board right of centre
  b: [{ x: 330, y: 70 }, { x: 700, y: 160 }, { x: 610, y: 560 }, { x: 205, y: 450 }],
  // Smaller board, left of centre, leaving more table visible
  c: [{ x: 120, y: 150 }, { x: 450, y: 130 }, { x: 485, y: 470 }, { x: 95, y: 480 }],
};

function insideQuad(pts, x, y) {
  let sign = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    const cr = (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x);
    if (cr !== 0) {
      const s = Math.sign(cr);
      if (sign === 0) sign = s;
      else if (s !== sign) return false;
    }
  }
  return true;
}

/**
 * @param {Uint8Array} truth 400-cell grid (0 empty, 1..4 colours)
 * @param {{name:string, pose?:'a'|'b'|'c', distractor?:string, seed?:number}} scene
 */
export function renderScene(truth, { pose = 'a', distractor = 'board-glare', seed = 12345 } = {}) {
  const W = 800, Hh = 600;
  const corners = POSES[pose];
  const Hinv = invert3x3(computeHomography(corners));
  let s = seed;
  const rand = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const data = new Uint8ClampedArray(W * Hh * 4);
  const border = 0.028; // tray rim beyond the grid, in board units

  // Distractor geometry, derived from the pose so it always sits just outside the tray
  const ctr = corners.reduce((a, p) => ({ x: a.x + p.x / 4, y: a.y + p.y / 4 }), { x: 0, y: 0 });
  const sideMid = { x: (corners[1].x + corners[2].x) / 2, y: (corners[1].y + corners[2].y) / 2 };
  const outDir = (() => {
    const vx = sideMid.x - ctr.x, vy = sideMid.y - ctr.y, d = Math.hypot(vx, vy);
    return { x: vx / d, y: vy / d };
  })();
  const sideLen = Math.hypot(corners[2].x - corners[1].x, corners[2].y - corners[1].y);
  const hotspot = { x: sideMid.x + outDir.x * 40, y: sideMid.y + outDir.y * 40, r: 70 };
  // Paper: a rectangle parallel to the right side, separated by a ~12 px gap
  const tx = (corners[2].x - corners[1].x) / sideLen, ty = (corners[2].y - corners[1].y) / sideLen;
  const gap = 12 + border * sideLen;
  const pw = 150, ph = sideLen * 0.7;
  const p0 = { x: sideMid.x + outDir.x * gap - tx * ph / 2, y: sideMid.y + outDir.y * gap - ty * ph / 2 };
  const paper = [
    p0,
    { x: p0.x + tx * ph, y: p0.y + ty * ph },
    { x: p0.x + tx * ph + outDir.x * pw, y: p0.y + ty * ph + outDir.y * pw },
    { x: p0.x + outDir.x * pw, y: p0.y + outDir.y * pw },
  ];

  for (let y = 0; y < Hh; y++) {
    for (let x = 0; x < W; x++) {
      const uv = projectPoint(Hinv, x, y);
      let rgb;
      let onBoard = true;
      if (uv.x >= 0 && uv.x < 1 && uv.y >= 0 && uv.y < 1) {
        const c = Math.floor(uv.x * 20), r = Math.floor(uv.y * 20);
        const fx = uv.x * 20 - c, fy = uv.y * 20 - r;
        const groove = fx < 0.06 || fy < 0.06 || fx > 0.94 || fy > 0.94;
        rgb = groove ? [150, 150, 148] : PALETTE[truth[r * 20 + c]];
      } else if (uv.x >= -border && uv.x < 1 + border && uv.y >= -border && uv.y < 1 + border) {
        rgb = [236, 236, 232];
      } else if (distractor === 'paper' && insideQuad(paper, x, y)) {
        rgb = [238, 236, 230];
        onBoard = false;
      } else {
        rgb = [150 + 12 * Math.sin(y / 9 + x / 70), 112, 76];
        onBoard = false;
      }

      const light = 1.08 - 0.32 * ((x / W) * 0.6 + (y / Hh) * 0.4);
      let glare = 0;
      const streak = Math.max(0, 1 - Math.abs((x - 0.9 * y) - 160) / 22) * 0.55;
      if (distractor === 'board-glare' || distractor === 'paper') glare = onBoard ? streak : 0;
      else if (distractor === 'table-streak') glare = streak;
      else if (distractor === 'lamp-hotspot') {
        const d = Math.hypot(x - hotspot.x, y - hotspot.y) / hotspot.r;
        glare = Math.max(onBoard ? streak : 0, 0.85 * Math.exp(-d * d * 1.6));
      } else if (distractor === 'rim-flare') {
        // Broad soft highlight strongest along the right side of the tray, fading into the table
        const dist = (x - sideMid.x) * outDir.x + (y - sideMid.y) * outDir.y;
        const along = Math.abs((x - sideMid.x) * tx + (y - sideMid.y) * ty) / (sideLen * 0.6);
        glare = dist > -20 ? 0.6 * Math.exp(-Math.max(0, dist) / 55) * Math.max(0, 1 - along * along) : 0;
      }
      for (let k = 0; k < 3; k++) {
        const v = rgb[k] * light + glare * (255 - rgb[k] * light) + (rand() - 0.5) * 18;
        data[(y * W + x) * 4 + k] = v;
      }
      data[(y * W + x) * 4 + 3] = 255;
    }
  }
  return { img: decodePNG(encodePNG({ width: W, height: Hh, data })), corners };
}

/** Synthetic self-test suite. Expectations encode the #27 acceptance criteria. */
export const SYNTHETIC_SCENES = [
  { name: 'synthetic-perspective', pose: 'a', distractor: 'board-glare' },
  { name: 'synthetic-table-glare', pose: 'a', distractor: 'table-streak' },
  { name: 'synthetic-table-glare-b', pose: 'b', distractor: 'table-streak' },
  { name: 'synthetic-lamp-hotspot', pose: 'a', distractor: 'lamp-hotspot' },
  { name: 'synthetic-lamp-hotspot-c', pose: 'c', distractor: 'lamp-hotspot' },
  { name: 'synthetic-paper', pose: 'c', distractor: 'paper' },
  { name: 'synthetic-rim-flare', pose: 'b', distractor: 'rim-flare' },
];
