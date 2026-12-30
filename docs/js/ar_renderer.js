// 60fps Perspective-Tracked AR Canvas Renderer & Piece Mini-Preview Helper
import { computeHomography, projectPoint, renderSyntheticTabletop } from './vision.js';

export const COLORS = [
  { id: 0, hex: '#2563eb', light: '#93c5fd', fill: 'rgba(37, 99, 235, 0.54)', arFill: 'rgba(37, 99, 235, 0.34)', arStroke: 'rgba(147, 197, 253, 0.88)' },
  { id: 1, hex: '#eab308', light: '#fef08a', fill: 'rgba(234, 179, 8, 0.58)', arFill: 'rgba(234, 179, 8, 0.36)', arStroke: 'rgba(254, 240, 138, 0.92)' },
  { id: 2, hex: '#dc2626', light: '#fca5a5', fill: 'rgba(220, 38, 38, 0.54)', arFill: 'rgba(220, 38, 38, 0.34)', arStroke: 'rgba(252, 165, 165, 0.88)' },
  { id: 3, hex: '#16a34a', light: '#86efac', fill: 'rgba(22, 163, 74, 0.54)', arFill: 'rgba(22, 163, 74, 0.34)', arStroke: 'rgba(134, 239, 172, 0.88)' },
];

export function getCoverRect(srcW, srcH, dstW, dstH) {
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

export function drawPieceMini(targetCtx, w, h, cells, colorHex) {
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

function strokeProjectedCell(ctx, H, r, c, pad = 0) {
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
  return { p0, p2 };
}

export function renderArFrame(ctx, w, h, ts, state, videoEl) {
  ctx.clearRect(0, 0, w, h);

  // 1. Background media layer (live camera, frozen frame, uploaded photo, or synthetic demo tabletop)
  if (state.sourceMode === 'camera') {
    const srcEl = (state.isFrozen && state.frozenCanvas) ? state.frozenCanvas : videoEl;
    const sw = (state.isFrozen && state.frozenCanvas) ? srcEl.width : videoEl.videoWidth;
    const sh = (state.isFrozen && state.frozenCanvas) ? srcEl.height : videoEl.videoHeight;
    if (sw > 0 && sh > 0) {
      const cover = getCoverRect(sw, sh, w, h);
      ctx.drawImage(srcEl, cover.ox, cover.oy, cover.drawW, cover.drawH);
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

  // 2. Dim outside the board quad slightly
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

  // 3. Outer AR quad frame + 20x20 grid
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

  // 4. Perspective-tracked AR overlay of detected pieces following live camera homography H
  if (state.showCellDots && (state.sourceMode !== 'demo' || state.editMode)) {
    const isCameraOrPhoto = state.sourceMode !== 'demo';
    ctx.save();
    for (let r = 0; r < 20; r++) {
      for (let c = 0; c < 20; c++) {
        const sq = r * 20 + c;
        const wasRepaired = isCameraOrPhoto && state.repairedMap.has(sq);
        const v = wasRepaired ? state.repairedMap.get(sq) : state.grid[sq];
        if (v < 1 || v > 4) continue;
        const col = COLORS[v - 1];

        if (isCameraOrPhoto) {
          strokeProjectedCell(ctx, H, r, c, 0.08);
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

  // 5. Subtle amber highlight on low-confidence/glared camera cells
  if (state.sourceMode !== 'demo' && state.cellConfidence && !state.calibrating) {
    const ambPulse = 0.45 + 0.35 * Math.sin(ts * 0.005);
    ctx.save();
    ctx.strokeStyle = `rgba(251, 191, 36, ${ambPulse.toFixed(2)})`;
    ctx.lineWidth = 1.6;
    ctx.setLineDash([3, 3]);
    for (let sq = 0; sq < 400; sq++) {
      if (state.cellConfidence[sq] >= 0.62 || state.repairedMap.has(sq)) continue;
      strokeProjectedCell(ctx, H, (sq / 20) | 0, sq % 20, 0.1);
      ctx.stroke();
    }
    ctx.restore();
  }

  // 6. Shape anomalies flagged by WASM
  if (state.analysis?.anomalies?.length > 0 && !state.calibrating) {
    ctx.save();
    ctx.strokeStyle = '#facc15';
    ctx.lineWidth = 2;
    ctx.setLineDash([4, 3]);
    for (const anom of state.analysis.anomalies) {
      for (const [r, c] of anom.cells) {
        strokeProjectedCell(ctx, H, r, c, 0);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  // 7. Projected recommended move + floating rank pill
  if (!state.calibrating && state.analysis?.moves?.length > 0) {
    const mv = state.analysis.moves[Math.min(state.selectedRank, state.analysis.moves.length - 1)];
    const col = COLORS[state.activePlayer];
    const pulse = 0.5 + 0.5 * Math.sin(ts * 0.006);

    let sumX = 0, sumY = 0;
    ctx.save();
    for (const [r, c] of mv.cells) {
      const { p0, p2 } = strokeProjectedCell(ctx, H, r, c, 0);
      sumX += (p0.x + p2.x) * 0.5;
      sumY += (p0.y + p2.y) * 0.5;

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

  // 8. Corner Handles (sleek AR viewfinder brackets when auto-locked; round draggable handles otherwise)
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
