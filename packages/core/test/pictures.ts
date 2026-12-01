/**
 * Small pictures of flat color, built byte by byte for the tests of assets:
 * a PNG, a GIF, a baseline JPEG, and WebP in its three forms (lossy, lossless
 * and extended). Every picture here is made by this code; none is copied.
 *
 * The PNG, GIF, JPEG, lossless and extended WebP are complete pictures. The
 * lossy WebP has a complete VP8 frame header and a stand-in for the
 * compressed frame, which is enough for a reader of headers.
 */

function u16le(n: number): number[] {
  return [n & 255, (n >> 8) & 255];
}

function u16be(n: number): number[] {
  return [(n >> 8) & 255, n & 255];
}

function u24le(n: number): number[] {
  return [n & 255, (n >> 8) & 255, (n >> 16) & 255];
}

function u32le(n: number): number[] {
  return [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
}

function u32be(n: number): number[] {
  return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
}

function ascii(text: string): number[] {
  return [...text].map((c) => c.charCodeAt(0));
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: readonly number[]): number {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 255]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function adler32(bytes: readonly number[]): number {
  let a = 1;
  let b = 0;
  for (const x of bytes) {
    a = (a + x) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

function append(out: number[], items: readonly number[]): void {
  for (const item of items) out.push(item);
}

function pngChunk(type: string, data: readonly number[]): number[] {
  const body = ascii(type);
  append(body, data);
  const out = u32be(data.length);
  append(out, body);
  append(out, u32be(crc32(body)));
  return out;
}

/**
 * A PNG of `width` by `height` pixels of one RGB color, its pixel data in
 * stored (uncompressed) deflate blocks. `pad` adds a private ancillary chunk
 * of that many bytes, to make a picture of a given length.
 */
export function png(width: number, height: number, rgb: [number, number, number] = [200, 40, 40], pad = 0): Uint8Array {
  const raw: number[] = [];
  for (let y = 0; y < height; y++) {
    raw.push(0);
    for (let x = 0; x < width; x++) raw.push(...rgb);
  }
  const zlib: number[] = [0x78, 0x01];
  for (let at = 0; at < raw.length || at === 0; at += 65535) {
    const block = raw.slice(at, at + 65535);
    const last = at + 65535 >= raw.length;
    zlib.push(last ? 1 : 0, ...u16le(block.length), ...u16le(~block.length & 0xffff));
    append(zlib, block);
    if (raw.length === 0) break;
  }
  zlib.push(...u32be(adler32(raw)));
  const ihdr = [...u32be(width), ...u32be(height), 8, 2, 0, 0, 0];
  const out = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...pngChunk('IHDR', ihdr)];
  if (pad > 0) append(out, pngChunk('prVt', new Array<number>(pad).fill(0x2e)));
  append(out, pngChunk('IDAT', zlib));
  append(out, pngChunk('IEND', []));
  return Uint8Array.from(out);
}

/** The start of a PNG whose header gives any size, up to its IHDR chunk: what a reader of headers reads. */
export function pngHeaderOnly(width: number, height: number): Uint8Array {
  const out = png(1, 1).slice(0, 33);
  out.set(u32be(width), 16);
  out.set(u32be(height), 20);
  return out;
}

/** A PNG of exactly `length` bytes: a small picture padded with a private chunk. */
export function pngOfLength(length: number, width = 2, height = 2): Uint8Array {
  const base = png(width, height).length;
  const out = png(width, height, [200, 40, 40], length - base - 12);
  if (out.length !== length) throw new Error(`a PNG of ${length} bytes cannot be made; got ${out.length}`);
  return out;
}

/** A GIF89a of `width` by `height` pixels of one color: every pixel coded as its own LZW code after a clear code. */
export function gif(width: number, height: number, rgb: [number, number, number] = [40, 120, 200]): Uint8Array {
  // Code size 2: clear is 4, end is 5, and every code is 3 bits wide while a clear code comes before each pixel.
  const codes: number[] = [];
  for (let i = 0; i < width * height; i++) codes.push(4, 0);
  codes.push(5);
  const data: number[] = [];
  let acc = 0;
  let bits = 0;
  for (const code of codes) {
    acc |= code << bits;
    bits += 3;
    while (bits >= 8) {
      data.push(acc & 255);
      acc >>= 8;
      bits -= 8;
    }
  }
  if (bits > 0) data.push(acc & 255);
  const blocks: number[] = [];
  for (let at = 0; at < data.length; at += 255) {
    const part = data.slice(at, at + 255);
    blocks.push(part.length, ...part);
  }
  return Uint8Array.from([
    ...ascii('GIF89a'), ...u16le(width), ...u16le(height), 0x80, 0, 0,
    ...rgb, 0, 0, 0,
    0x2c, 0, 0, 0, 0, ...u16le(width), ...u16le(height), 0,
    2, ...blocks, 0,
    0x3b,
  ]);
}

/**
 * A baseline grayscale JPEG of `width` by `height` pixels, all middle gray:
 * one quantization table, a DC table and an AC table of one code each, and
 * every 8 by 8 block coded as "no difference, end of block".
 */
export function jpeg(width: number, height: number): Uint8Array {
  const blocks = Math.ceil(width / 8) * Math.ceil(height / 8);
  const scan: number[] = [];
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < blocks * 2; i++) {
    acc = (acc << 1) | 0;
    bits++;
    if (bits === 8) {
      scan.push(acc);
      if (acc === 0xff) scan.push(0);
      acc = 0;
      bits = 0;
    }
  }
  if (bits > 0) scan.push(((acc << (8 - bits)) | ((1 << (8 - bits)) - 1)) & 255);
  const counts = (first: number): number[] => [first, ...new Array<number>(15).fill(0)];
  return Uint8Array.from([
    0xff, 0xd8,
    0xff, 0xdb, ...u16be(67), 0x00, ...new Array<number>(64).fill(1),
    0xff, 0xc0, ...u16be(11), 8, ...u16be(height), ...u16be(width), 1, 1, 0x11, 0,
    0xff, 0xc4, ...u16be(20), 0x00, ...counts(1), 0x00,
    0xff, 0xc4, ...u16be(20), 0x10, ...counts(1), 0x00,
    0xff, 0xda, ...u16be(8), 1, 1, 0x00, 0, 63, 0,
    ...scan,
    0xff, 0xd9,
  ]);
}

/** Bits written least significant first, as VP8L reads them. */
class BitWriter {
  readonly bytes: number[] = [];
  private acc = 0;
  private used = 0;

  write(value: number, count: number): void {
    for (let i = 0; i < count; i++) {
      this.acc |= ((value >> i) & 1) << this.used;
      this.used++;
      if (this.used === 8) {
        this.bytes.push(this.acc);
        this.acc = 0;
        this.used = 0;
      }
    }
  }

  done(): number[] {
    if (this.used > 0) this.bytes.push(this.acc);
    this.acc = 0;
    this.used = 0;
    return this.bytes;
  }
}

function riff(chunks: number[]): Uint8Array {
  return Uint8Array.from([...ascii('RIFF'), ...u32le(4 + chunks.length), ...ascii('WEBP'), ...chunks]);
}

function riffChunk(type: string, payload: readonly number[]): number[] {
  return [...ascii(type), ...u32le(payload.length), ...payload, ...(payload.length % 2 === 1 ? [0] : [])];
}

/**
 * The VP8L bitstream of a picture of one ARGB color: no transforms, no color
 * cache, and five prefix codes of one symbol each, so every pixel takes no bits.
 */
function vp8l(width: number, height: number, argb: [number, number, number, number]): number[] {
  const w = new BitWriter();
  w.write(0x2f, 8);
  w.write(width - 1, 14);
  w.write(height - 1, 14);
  w.write(argb[0] === 255 ? 0 : 1, 1);
  w.write(0, 3);
  w.write(0, 1); // no transform
  w.write(0, 1); // no color cache
  w.write(0, 1); // no meta prefix codes
  // Green, red, blue, alpha, distance: each a simple code of one symbol.
  for (const symbol of [argb[2], argb[1], argb[3], argb[0], 0]) {
    w.write(1, 1);
    w.write(0, 1);
    if (symbol < 2) {
      w.write(0, 1);
      w.write(symbol, 1);
    } else {
      w.write(1, 1);
      w.write(symbol, 8);
    }
  }
  return w.done();
}

/** A lossless WebP (simple form, a VP8L chunk) of one color. */
export function webpLossless(width: number, height: number, argb: [number, number, number, number] = [255, 30, 160, 90]): Uint8Array {
  return riff(riffChunk('VP8L', vp8l(width, height, argb)));
}

/** An extended WebP: a VP8X chunk that gives the canvas size, then a VP8L chunk of that size. */
export function webpExtended(width: number, height: number, argb: [number, number, number, number] = [128, 30, 160, 90]): Uint8Array {
  const flags = argb[0] === 255 ? 0 : 0x10;
  const vp8x = [flags, 0, 0, 0, ...u24le(width - 1), ...u24le(height - 1)];
  return riff([...riffChunk('VP8X', vp8x), ...riffChunk('VP8L', vp8l(width, height, argb))]);
}

/**
 * A lossy WebP (simple form, a VP8 chunk): a key frame tag, the start code,
 * the 14-bit width and height, and a stand-in for the compressed frame.
 */
export function webpLossy(width: number, height: number): Uint8Array {
  const first = 16;
  const tag = 0 | (0 << 1) | (1 << 4) | (first << 5);
  const frame = [tag & 255, (tag >> 8) & 255, (tag >> 16) & 255, 0x9d, 0x01, 0x2a, ...u16le(width & 0x3fff), ...u16le(height & 0x3fff), ...new Array<number>(first).fill(0)];
  return riff(riffChunk('VP8 ', frame));
}

/** One picture of each type and of each WebP form, with what its header says. */
export function everyPicture(): { name: string; bytes: Uint8Array; type: string; width: number; height: number }[] {
  return [
    { name: 'PNG', bytes: png(3, 2), type: 'image/png', width: 3, height: 2 },
    { name: 'GIF', bytes: gif(2, 3), type: 'image/gif', width: 2, height: 3 },
    { name: 'JPEG', bytes: jpeg(9, 7), type: 'image/jpeg', width: 9, height: 7 },
    { name: 'WebP lossy', bytes: webpLossy(16, 12), type: 'image/webp', width: 16, height: 12 },
    { name: 'WebP lossless', bytes: webpLossless(5, 4), type: 'image/webp', width: 5, height: 4 },
    { name: 'WebP extended', bytes: webpExtended(4, 6), type: 'image/webp', width: 4, height: 6 },
  ];
}
