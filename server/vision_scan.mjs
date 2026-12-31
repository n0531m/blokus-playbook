// Server-side "Deep Photo Scan" using Vertex AI Gemini multimodal + native C++ legality repair.
// Uses ai.models.generateContent (Interactions API is not yet supported on Vertex AI).
import express from 'express';
import { GoogleGenAI, Type } from '@google/genai';
import { createRateLimiter } from './rate_limit.mjs';

const CHARS = '.BYRG';
const CHAR_TO_CLS = { '.': 0, B: 1, Y: 2, R: 3, G: 4 };
const ROW_RE = /^[.BYRG]{20}$/;
const MAX_IMAGE_BYTES = Math.floor(2.5 * 1024 * 1024);

export const DEFAULT_VISION_MODEL = process.env.GEMINI_VISION_MODEL || 'gemini-helium';

function detectImageMime(buf) {
  if (buf.length >= 8 &&
      buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
      buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) {
    return 'image/png';
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  if (buf.length >= 12 &&
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WEBP') {
    return 'image/webp';
  }
  return null;
}

function validateScanRequest(body) {
  if (!body || typeof body !== 'object') return { error: 'JSON body required' };
  if (typeof body.imageBase64 !== 'string' || !body.imageBase64.length) {
    return { error: 'imageBase64 required' };
  }
  const rawB64 = body.imageBase64.replace(/^data:image\/[a-z+]+;base64,/i, '');
  if (rawB64.length > Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 64) {
    return { error: 'Image exceeds 2.5 MB limit', status: 413 };
  }
  const imgBuf = Buffer.from(rawB64, 'base64');
  if (imgBuf.length === 0 || imgBuf.length > MAX_IMAGE_BYTES) {
    return { error: 'Image exceeds 2.5 MB limit', status: 413 };
  }
  const mimeType = detectImageMime(imgBuf);
  if (!mimeType) return { error: 'Only JPEG, PNG, and WebP images are supported' };

  let hintGrid = null;
  if (Array.isArray(body.hintGrid) && body.hintGrid.length === 400) {
    hintGrid = new Uint8Array(400);
    for (let i = 0; i < 400; i++) {
      const v = body.hintGrid[i];
      if (!Number.isInteger(v) || v < 0 || v > 4) return { error: `hintGrid[${i}] invalid` };
      hintGrid[i] = v;
    }
  }
  let hintProbs = null;
  if (Array.isArray(body.hintProbs) && body.hintProbs.length === 2000) {
    hintProbs = new Uint8Array(2000);
    for (let i = 0; i < 2000; i++) {
      const v = body.hintProbs[i];
      if (!Number.isInteger(v) || v < 0 || v > 255) return { error: `hintProbs[${i}] invalid` };
      hintProbs[i] = v;
    }
  }
  const activePlayer = body.activePlayer ?? 0;
  if (!Number.isInteger(activePlayer) || activePlayer < 0 || activePlayer > 3) {
    return { error: 'activePlayer must be 0..3' };
  }
  const twoPlayerMode = Boolean(body.twoPlayerMode);
  return {
    value: {
      rawB64: imgBuf.toString('base64'),
      mimeType,
      hintGrid,
      hintProbs,
      activePlayer,
      twoPlayerMode,
    },
  };
}

function buildBlendedProbs(geminiGrid, hintGrid, hintProbs) {
  const probs = new Uint8Array(2000);
  for (let i = 0; i < 400; i++) {
    const gc = geminiGrid[i];
    const off = i * 5;
    if (!hintGrid) {
      for (let k = 0; k < 5; k++) probs[off + k] = k === gc ? 200 : 13;
      continue;
    }
    const hc = hintGrid[i];
    if (hc === gc) {
      // Strong agreement between Gemini and local CV
      for (let k = 0; k < 5; k++) probs[off + k] = k === gc ? 215 : 10;
    } else if (hintProbs) {
      // Blend Gemini (145) with local CV probability mass (scaled to ~110)
      let sum = 0;
      const tmp = [0, 0, 0, 0, 0];
      for (let k = 0; k < 5; k++) {
        tmp[k] = Math.round(hintProbs[off + k] * 0.42) + (k === gc ? 145 : 2);
        sum += tmp[k];
      }
      const scale = sum > 0 ? 255 / sum : 1;
      for (let k = 0; k < 5; k++) probs[off + k] = Math.max(1, Math.min(254, Math.round(tmp[k] * scale)));
    } else {
      // Simple split favouring Gemini slightly while leaving hint plausible for C++ legality repair
      for (let k = 0; k < 5; k++) {
        probs[off + k] = k === gc ? 150 : k === hc ? 90 : 5;
      }
    }
  }
  return probs;
}

function parseGeminiResult(text) {
  const obj = JSON.parse(text);
  if (!obj || !Array.isArray(obj.rows) || obj.rows.length !== 20) {
    throw new Error('Model did not return 20 rows');
  }
  const grid = new Uint8Array(400);
  for (let r = 0; r < 20; r++) {
    const row = String(obj.rows[r] || '').trim().toUpperCase();
    if (!ROW_RE.test(row)) throw new Error(`Row ${r} invalid: ${row}`);
    for (let c = 0; c < 20; c++) {
      grid[r * 20 + c] = CHAR_TO_CLS[row[c]];
    }
  }
  let corners = null;
  if (Array.isArray(obj.corners) && obj.corners.length === 4) {
    const pts = obj.corners.map((p) => ({ x: Number(p?.x), y: Number(p?.y) }));
    if (pts.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y) && p.x >= 0 && p.x <= 1000 && p.y >= 0 && p.y <= 1000)) {
      corners = pts;
    }
  }
  const notes = typeof obj.notes === 'string' ? obj.notes.slice(0, 240) : '';
  return { grid, corners, notes };
}

function applyRepairs(grid, repairs) {
  const out = new Uint8Array(grid);
  for (const rp of repairs || []) {
    if (rp.r >= 0 && rp.r < 20 && rp.c >= 0 && rp.c < 20 && rp.to >= 0 && rp.to <= 4) {
      out[rp.r * 20 + rp.c] = rp.to;
    }
  }
  return out;
}

const VISION_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    corners: {
      type: Type.ARRAY,
      description: 'Four corners of the inner 20x20 Blokus playing grid in normalized [0..1000] image coords ordered TL, TR, BR, BL.',
      items: {
        type: Type.OBJECT,
        properties: {
          x: { type: Type.NUMBER },
          y: { type: Type.NUMBER },
        },
        required: ['x', 'y'],
      },
    },
    rows: {
      type: Type.ARRAY,
      description: 'Exactly 20 strings of length 20 (row 0 = top, col 0 = left) using characters . (empty), B (blue), Y (yellow), R (red), G (green).',
      items: { type: Type.STRING },
    },
    notes: {
      type: Type.STRING,
      description: 'Brief note on glare, shadows, occlusion, or uncertain cells.',
    },
  },
  required: ['corners', 'rows', 'notes'],
};

const VISION_PROMPT = [
  'Analyze this photograph of a standard 20x20 Blokus board.',
  'Ignore table reflections, lamp glare, shadows, hands, and spare pieces outside the plastic tray.',
  '1) Identify the 4 corners of the INNER 20x20 grid (not the outer white rim) in normalized 0..1000 image coordinates, ordered [top-left, top-right, bottom-right, bottom-left].',
  '2) Transcribe every cell of the 20x20 grid into exactly 20 strings of exactly 20 characters using:',
  '   . = empty white/grey square',
  '   B = blue tile',
  '   Y = yellow tile',
  '   R = red tile',
  '   G = green/teal tile',
  'Double-check that every row has length 20 and pieces form valid contiguous Blokus polyominoes.',
].join('\n');

export function initVertexVisionClient() {
  const project = process.env.GCP_PROJECT || process.env.GOOGLE_CLOUD_PROJECT || '';
  if (!project) return null;
  const location = process.env.VERTEX_LOCATION || 'global';
  const model = process.env.GEMINI_VISION_MODEL || DEFAULT_VISION_MODEL;
  try {
    const client = new GoogleGenAI({ vertexai: true, project, location });
    return { client, model, location };
  } catch (err) {
    console.warn('[vision] Vertex AI client disabled:', err?.message || err);
    return null;
  }
}

export function mountVisionRoute(app, {
  pool,
  genaiClient = null,
  model = DEFAULT_VISION_MODEL,
  visionRateLimit = { windowMs: 60_000, max: 10 },
} = {}) {
  const limiter = createRateLimiter(visionRateLimit);

  app.post('/api/vision/scan', limiter, express.json({ limit: '4mb' }), async (req, res) => {
    if (!genaiClient) {
      res.status(503).json({ error: 'vision_unavailable' });
      return;
    }
    const parsed = validateScanRequest(req.body);
    if (parsed.error) {
      res.status(parsed.status || 400).json({ error: parsed.error });
      return;
    }
    const { rawB64, mimeType, hintGrid, hintProbs, activePlayer, twoPlayerMode } = parsed.value;
    const t0 = Date.now();
    try {
      const response = await genaiClient.models.generateContent({
        model,
        contents: [
          { inlineData: { mimeType, data: rawB64 } },
          { text: VISION_PROMPT },
        ],
        config: {
          responseMimeType: 'application/json',
          responseSchema: VISION_SCHEMA,
          temperature: 0.1,
        },
      });
      const text = response?.text;
      if (!text) {
        res.status(502).json({ error: 'empty_model_response' });
        return;
      }
      const gemini = parseGeminiResult(text);
      const blendedProbs = buildBlendedProbs(gemini.grid, hintGrid, hintProbs);
      const repairRes = await pool.repair({
        grid: gemini.grid,
        probs: blendedProbs,
        activePlayer,
        overrideMask: -1,
        twoPlayerMode,
      });
      const repairs = repairRes?.repairs || [];
      const repairedGrid = applyRepairs(gemini.grid, repairs);
      res.json({
        corners: gemini.corners,
        grid: Array.from(repairedGrid),
        rawGeminiGrid: Array.from(gemini.grid),
        repairs,
        anomalies: repairRes?.anomalies || [],
        legalCount: repairRes?.legalCount ?? 0,
        notes: gemini.notes,
        model,
        elapsedMs: Date.now() - t0,
        rows: Array.from({ length: 20 }, (_, r) => {
          let line = '';
          for (let c = 0; c < 20; c++) line += CHARS[repairedGrid[r * 20 + c]];
          return line;
        }),
      });
    } catch (err) {
      console.error('[vision:scan]', err?.message || err);
      res.status(502).json({ error: 'vision_scan_failed' });
    }
  });
}
