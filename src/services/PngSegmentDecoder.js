/**
 * PngSegmentDecoder.js — unpacks HLS segments that a CDN hides inside PNG images.
 *
 * Two layouts exist. In the pixel-packed one the image's pixel bytes carry the
 * media: an optional `kwLn` chunk gives the payload length, and the payload is
 * `KWP1` + u32 length + MPEG-TS, `TIKTIKPX` + u32 length + gzip(MPEG-TS), or
 * bare MPEG-TS (0x47 sync bytes); filtering is undone per the PNG spec. In the
 * prefix one a tiny valid PNG is followed by raw MPEG-TS, either after IEND or
 * straight after IDAT where the next chunk header would be. Non-PNG input is
 * trimmed to its first TS sync run.
 */

const zlib = require('node:zlib');

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const SAMPLES_PER_PIXEL = { 0: 1, 2: 3, 4: 2, 6: 4 };
const TS_PACKET = 188;
const MAX_DIMENSION = 16384;
/** Caps the inflated scanlines so a small compressed segment cannot exhaust memory. */
const MAX_RAW_BYTES = 32 * 1024 * 1024;

/** True when the bytes start with the PNG signature. */
function isPng(bytes) {
  return bytes.length >= 8 && Buffer.compare(bytes.subarray(0, 8), PNG_SIGNATURE) === 0;
}

/** Reverses the per-scanline PNG filters in place over `raw` (filter byte + stride per row). */
function unfilter(raw, width, height, bpp) {
  const stride = width * bpp;
  const out = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const dst = y * stride;
    const prev = dst - stride;
    for (let i = 0; i < stride; i++) {
      const left = i >= bpp ? out[dst + i - bpp] : 0;
      const up = y > 0 ? out[prev + i] : 0;
      const upLeft = y > 0 && i >= bpp ? out[prev + i - bpp] : 0;
      let add;
      switch (filter) {
        case 0: add = 0; break;
        case 1: add = left; break;
        case 2: add = up; break;
        case 3: add = (left + up) >> 1; break;
        case 4: {
          const p = left + up - upLeft;
          const pa = Math.abs(p - left);
          const pb = Math.abs(p - up);
          const pc = Math.abs(p - upLeft);
          add = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
          break;
        }
        default: throw new Error(`Bad PNG filter ${filter}`);
      }
      out[dst + i] = (raw[src + i] + add) & 0xff;
    }
  }
  return out;
}

/** Returns `buf` from its first three-packet 0x47 sync run, or unchanged when already TS-aligned or none exists. */
function trimToTsSync(buf) {
  if (buf[0] === 0x47) return buf;
  const last = buf.length - 2 * TS_PACKET;
  for (let i = 0; i < last; i++) {
    if (buf[i] === 0x47 && buf[i + TS_PACKET] === 0x47 && buf[i + 2 * TS_PACKET] === 0x47) return buf.subarray(i);
  }
  return buf;
}

/** True when `buf` starts with three 0x47 sync bytes at 188-byte stride. */
function startsWithTsRun(buf) {
  return buf.length >= 3 * TS_PACKET && buf[0] === 0x47 && buf[TS_PACKET] === 0x47 && buf[2 * TS_PACKET] === 0x47;
}

/**
 * Decodes a PNG-wrapped segment into MPEG-TS bytes. Non-PNG input that does
 * not already start with TS sync bytes is trimmed to the first run of three
 * sync bytes at 188-byte stride, which removes RIFF/WebP-style wrappers.
 *
 * @param {Buffer|Uint8Array} input
 * @returns {Buffer}
 * @throws {Error} on a malformed or oversized PNG, or one that carries no MPEG-TS
 */
function decodePngSegment(input) {
  const buf = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  if (!isPng(buf)) return trimToTsSync(buf);

  let pos = 8;
  let width = 0, height = 0, bitDepth = 0, colorType = 0, interlace = 0, payloadLen = -1;
  let truncated = '';
  const idat = [];
  while (pos + 12 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('latin1', pos + 4, pos + 8);
    const start = pos + 8;
    const end = start + len;
    if (end + 4 > buf.length) {
      truncated = type;
      break;
    }
    pos = end + 4;
    if (type === 'IHDR') {
      width = buf.readUInt32BE(start);
      height = buf.readUInt32BE(start + 4);
      bitDepth = buf[start + 8];
      colorType = buf[start + 9];
      interlace = buf[start + 12];
    } else if (type === 'kwLn' && len === 4) {
      payloadLen = buf.readUInt32BE(start);
    } else if (type === 'IDAT') {
      idat.push(buf.subarray(start, end));
    } else if (type === 'IEND') {
      break;
    }
  }

  const iendAtEnd = buf.length - pos >= 12 && buf.toString('latin1', buf.length - 8, buf.length - 4) === 'IEND';
  const tailEnd = iendAtEnd ? buf.length - 12 : buf.length;
  if (tailEnd - pos >= 3 * TS_PACKET) {
    const tail = trimToTsSync(buf.subarray(pos, tailEnd));
    if (startsWithTsRun(tail)) return tail;
  }
  if (truncated) throw new Error(`Truncated PNG chunk: ${truncated}`);

  const bpp = SAMPLES_PER_PIXEL[colorType];
  if (bitDepth !== 8 || interlace !== 0 || !bpp) throw new Error('Unsupported PNG layout');
  if (width < 1 || width > MAX_DIMENSION || height < 1 || height > MAX_DIMENSION) {
    throw new Error(`Invalid PNG dimensions: ${width}x${height}`);
  }
  const rawLen = height * (width * bpp + 1);
  if (rawLen > MAX_RAW_BYTES) throw new Error(`PNG raw size ${rawLen} exceeds ${MAX_RAW_BYTES}`);

  let raw;
  try {
    raw = zlib.inflateSync(Buffer.concat(idat), { maxOutputLength: rawLen });
  } catch (err) {
    if (err.code === 'ERR_BUFFER_TOO_LARGE') throw new Error(`Inflated PNG exceeds expected ${rawLen} bytes`);
    throw err;
  }
  if (raw.length !== rawLen) throw new Error(`Inflated PNG is ${raw.length} bytes, expected ${rawLen}`);

  let pixels = unfilter(raw, width, height, bpp);
  if (colorType === 4 || colorType === 6) {
    const keep = colorType === 4 ? 1 : 3;
    const stripped = Buffer.alloc(width * height * keep);
    for (let i = 0, j = 0; j < stripped.length; i += bpp, j += keep) {
      for (let k = 0; k < keep; k++) stripped[j + k] = pixels[i + k];
    }
    pixels = stripped;
  }
  if (payloadLen >= 0 && payloadLen <= pixels.length) pixels = pixels.subarray(0, payloadLen);

  if (pixels.length >= 8 && pixels.toString('latin1', 0, 4) === 'KWP1') {
    const dataLen = pixels.readUInt32BE(4);
    if (8 + dataLen > pixels.length) throw new Error('KWP1 length exceeds decoded bytes');
    return pixels.subarray(8, 8 + dataLen);
  }
  if (pixels.length >= 12 && pixels.toString('latin1', 0, 8) === 'TIKTIKPX') {
    const gzLen = pixels.readUInt32BE(8);
    if (12 + gzLen > pixels.length) throw new Error('TIKTIKPX length exceeds decoded bytes');
    const gz = pixels.subarray(12, 12 + gzLen);
    if (gz[0] !== 0x1f || gz[1] !== 0x8b) throw new Error('TIKTIKPX payload is not gzip');
    return zlib.gunzipSync(gz);
  }
  if (pixels.length >= TS_PACKET && pixels[0] === 0x47) {
    let end = Math.floor(pixels.length / TS_PACKET) * TS_PACKET;
    while (end >= 2 * TS_PACKET && (pixels[end - TS_PACKET] !== 0x47 || pixels[end - 2 * TS_PACKET] !== 0x47)) end -= TS_PACKET;
    return end > 0 ? pixels.subarray(0, end) : pixels;
  }
  throw new Error('Decoded pixels do not start with KWP1, TIKTIKPX, or an MPEG-TS sync byte');
}

module.exports = { decodePngSegment, isPng };
