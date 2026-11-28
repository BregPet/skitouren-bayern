// Height encodings. Pure: no three.js, no DOM (uses the web-standard Compression Streams,
// available in browsers and in Node 18+).

/** Terrarium tiles: height in metres = R * 256 + G + B / 256 - 32768. */
export function decodeTerrarium(pixels, channels = 3, out = new Float32Array(pixels.length / channels)) {
  for (let i = 0, p = 0; i < out.length; i++, p += channels) {
    out[i] = pixels[p] * 256 + pixels[p + 1] + pixels[p + 2] / 256 - 32768;
  }
  return out;
}

/** Stored heights: u16 = round((h - HEIGHT_OFFSET_M) / HEIGHT_SCALE_M), i.e. 0.25 m steps from -500 m. */
export const HEIGHT_SCALE_M = 0.25;
export const HEIGHT_OFFSET_M = -500;

export function quantizeHeights(heights) {
  const q = new Uint16Array(heights.length);
  for (let i = 0; i < heights.length; i++) {
    const v = Math.round((heights[i] - HEIGHT_OFFSET_M) / HEIGHT_SCALE_M);
    q[i] = v < 0 ? 0 : v > 65535 ? 65535 : v;
  }
  return q;
}

export function dequantizeHeights(q, out = new Float32Array(q.length)) {
  for (let i = 0; i < q.length; i++) out[i] = q[i] * HEIGHT_SCALE_M + HEIGHT_OFFSET_M;
  return out;
}

/** Horizontal predictor per row, zigzag-coded so small steps become small numbers. Returns a new array. */
export function deltaEncodeRows(values, width) {
  const out = new Uint16Array(values.length);
  for (let row = 0; row < values.length; row += width) {
    let prev = 0;
    for (let i = row; i < row + width; i++) {
      const d = ((values[i] - prev) << 16) >> 16; // wrap to int16
      out[i] = ((d << 1) ^ (d >> 15)) & 0xffff;
      prev = values[i];
    }
  }
  return out;
}

/** Inverse of deltaEncodeRows, in place. */
export function deltaDecodeRows(values, width) {
  for (let row = 0; row < values.length; row += width) {
    let prev = 0;
    for (let i = row; i < row + width; i++) {
      const zz = values[i];
      prev = (prev + ((zz >>> 1) ^ -(zz & 1))) & 0xffff;
      values[i] = prev;
    }
  }
  return values;
}

async function throughStream(bytes, stream) {
  const piped = new Blob([bytes]).stream().pipeThrough(stream);
  return new Uint8Array(await new Response(piped).arrayBuffer());
}
export const gzip = (bytes) => throughStream(bytes, new CompressionStream('gzip'));
export const gunzip = (bytes) => throughStream(bytes, new DecompressionStream('gzip'));

const BYTES = { u8: 1, u16: 2 };

/**
 * Raster container used for every `.bin` under public/data/static: little-endian samples,
 * optionally row-delta coded (u16 only), then gzip. The file keeps a neutral `.bin` extension so
 * no web server adds a second Content-Encoding.
 * @param {Uint8Array|Uint16Array} values
 * @param {{width:number,rowDelta?:boolean}} opts
 */
export async function encodeRaster(values, { width, rowDelta = false }) {
  let data = values;
  if (rowDelta) {
    if (!(values instanceof Uint16Array)) throw new TypeError('encodeRaster: rowDelta needs a Uint16Array');
    data = deltaEncodeRows(values, width);
  }
  return gzip(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
}

/**
 * @param {Uint8Array|ArrayBuffer} bytes file content
 * @param {{dtype:'u8'|'u16',width:number,height:number,rowDelta?:boolean}} opts
 */
export async function decodeRaster(bytes, { dtype, width, height, rowDelta = false }) {
  const raw = await gunzip(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
  const expected = width * height * BYTES[dtype];
  if (raw.byteLength !== expected) {
    throw new RangeError(`decodeRaster: got ${raw.byteLength} bytes, expected ${expected} (${width}x${height} ${dtype})`);
  }
  if (dtype === 'u8') return raw;
  const values = new Uint16Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
  return rowDelta ? deltaDecodeRows(values, width) : values;
}
