// Minimal dependency-free PNG / PPM codec for the vision benchmark harness (Node only).
// Decodes 8-bit, non-interlaced PNG (grey, grey+alpha, RGB, RGBA, palette) and binary PPM (P6)
// into an ImageData-like {width, height, data: Uint8ClampedArray RGBA}.
import zlib from 'node:zlib';

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

export function decodePNG(buf) {
  if (buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIG)) throw new Error('Not a PNG file');
  let off = 8;
  let width = 0, height = 0, bitDepth = 0, colorType = 0, interlace = 0;
  let palette = null, trns = null;
  const idat = [];
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('latin1', off + 4, off + 8);
    const body = buf.subarray(off + 8, off + 8 + len);
    off += 12 + len;
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      bitDepth = body[8];
      colorType = body[9];
      interlace = body[12];
    } else if (type === 'PLTE') {
      palette = body;
    } else if (type === 'tRNS') {
      trns = body;
    } else if (type === 'IDAT') {
      idat.push(body);
    } else if (type === 'IEND') {
      break;
    }
  }
  if (bitDepth !== 8) throw new Error(`Unsupported PNG bit depth ${bitDepth} (convert with scripts/photo_to_fixture.py)`);
  if (interlace !== 0) throw new Error('Interlaced PNG unsupported (convert with scripts/photo_to_fixture.py)');
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType];
  if (!channels) throw new Error(`Unsupported PNG colour type ${colorType}`);

  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const px = new Uint8Array(height * stride);
  let prev = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const out = px.subarray(y * stride, (y + 1) * stride);
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? out[i - channels] : 0;
      const b = prev[i];
      const c = i >= channels ? prev[i - channels] : 0;
      let v = line[i];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) v += paeth(a, b, c);
      else if (filter !== 0) throw new Error(`Bad PNG filter ${filter}`);
      out[i] = v & 0xff;
    }
    prev = out;
  }

  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0, j = 0; i < width * height; i++, j += channels) {
    let r, g, b, a = 255;
    if (colorType === 0) { r = g = b = px[j]; }
    else if (colorType === 4) { r = g = b = px[j]; a = px[j + 1]; }
    else if (colorType === 2) { r = px[j]; g = px[j + 1]; b = px[j + 2]; }
    else if (colorType === 6) { r = px[j]; g = px[j + 1]; b = px[j + 2]; a = px[j + 3]; }
    else {
      const k = px[j];
      r = palette[k * 3]; g = palette[k * 3 + 1]; b = palette[k * 3 + 2];
      if (trns && k < trns.length) a = trns[k];
    }
    data[i * 4] = r; data[i * 4 + 1] = g; data[i * 4 + 2] = b; data[i * 4 + 3] = a;
  }
  return { width, height, data };
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, body) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])), 0);
  return Buffer.concat([head, body, crc]);
}

/** Encode RGBA ImageData-like as an 8-bit RGBA PNG (Up filter). Used by tests and the self-test. */
export function encodePNG({ width, height, data }) {
  const stride = width * 4;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 2; // Up
    for (let i = 0; i < stride; i++) {
      const cur = data[y * stride + i];
      const up = y > 0 ? data[(y - 1) * stride + i] : 0;
      raw[y * (stride + 1) + 1 + i] = (cur - up) & 0xff;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    PNG_SIG,
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

export function decodePPM(buf) {
  // P6 <w> <h> <maxval>\n<binary RGB>; '#' comments allowed in the header
  const tokens = [];
  let i = 0;
  while (tokens.length < 4 && i < buf.length) {
    const ch = buf[i];
    if (ch === 0x23) { while (i < buf.length && buf[i] !== 0x0a) i++; continue; }
    if (ch <= 0x20) { i++; continue; }
    let s = '';
    while (i < buf.length && buf[i] > 0x20) s += String.fromCharCode(buf[i++]);
    tokens.push(s);
  }
  i++; // single whitespace after maxval
  if (tokens[0] !== 'P6') throw new Error('Only binary PPM (P6) is supported');
  const [width, height, maxval] = tokens.slice(1).map(Number);
  if (maxval !== 255) throw new Error('Only 8-bit PPM is supported');
  const data = new Uint8ClampedArray(width * height * 4);
  for (let p = 0; p < width * height; p++) {
    data[p * 4] = buf[i + p * 3];
    data[p * 4 + 1] = buf[i + p * 3 + 1];
    data[p * 4 + 2] = buf[i + p * 3 + 2];
    data[p * 4 + 3] = 255;
  }
  return { width, height, data };
}

export function decodeImageFile(buf, filename) {
  if (/\.png$/i.test(filename)) return decodePNG(buf);
  if (/\.ppm$/i.test(filename)) return decodePPM(buf);
  throw new Error(`Unsupported image format for ${filename} (use PNG or PPM; convert JPEGs with scripts/photo_to_fixture.py)`);
}

/** Area-average downscale so the longest side is <= maxSide (mirrors canvas drawImage sampling). */
export function downscale(img, maxSide) {
  const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
  if (scale >= 1) return { img, scale: 1 };
  const w = Math.max(1, Math.round(img.width * scale));
  const h = Math.max(1, Math.round(img.height * scale));
  const data = new Uint8ClampedArray(w * h * 4);
  const sx = img.width / w, sy = img.height / h;
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor(y * sy), y1 = Math.max(y0 + 1, Math.floor((y + 1) * sy));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor(x * sx), x1 = Math.max(x0 + 1, Math.floor((x + 1) * sx));
      let r = 0, g = 0, b = 0, a = 0, n = 0;
      for (let yy = y0; yy < y1; yy++) {
        for (let xx = x0; xx < x1; xx++) {
          const k = (yy * img.width + xx) * 4;
          r += img.data[k]; g += img.data[k + 1]; b += img.data[k + 2]; a += img.data[k + 3]; n++;
        }
      }
      const o = (y * w + x) * 4;
      data[o] = r / n; data[o + 1] = g / n; data[o + 2] = b / n; data[o + 3] = a / n;
    }
  }
  return { img: { width: w, height: h, data }, scale: w / img.width };
}
