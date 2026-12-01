/**
 * Pictures for the tests of making a picture fit, all made by the tests:
 * PNGs written byte by byte (noise, which does not compress, and two flat
 * halves), and JPEG and HEIC pictures made from them with the picture tool of
 * this Mac, run only on files inside the test's own temporary folder. A
 * stand-in for the tool, for the tests that run everywhere, is a small shell
 * script the test writes.
 */
import { execFileSync } from 'node:child_process';
import { accessSync, chmodSync, constants, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { exifTiff, segment } from '../../core/test/located-pictures.ts';

/** True when this computer has the picture tool of a Mac, so the tests that use it for real can run. */
export const HAS_SIPS = (() => {
  if (process.platform !== 'darwin') return false;
  try {
    accessSync('/usr/bin/sips', constants.X_OK);
    return true;
  } catch {
    return false;
  }
})();

/** Why the tests that need the picture tool of a Mac are skipped here, or false when they run. */
export const NEEDS_SIPS = HAS_SIPS ? false : 'needs macOS and its picture tool, /usr/bin/sips';

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const body = Buffer.concat([head.subarray(4), data]);
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc(body), 0);
  return Buffer.concat([head.subarray(0, 4), body, tail]);
}

/** A PNG of 8-bit RGB (or RGBA with `alpha`) whose pixels `pixel` gives, row by row. */
function pngOf(width: number, height: number, alpha: boolean, fillRow: (row: Buffer, y: number) => void, level = 6): Uint8Array {
  const channels = alpha ? 4 : 3;
  const stride = 1 + width * channels;
  const raw = Buffer.alloc(stride * height);
  const row = Buffer.alloc(width * channels);
  for (let y = 0; y < height; y++) {
    fillRow(row, y);
    raw[y * stride] = 0;
    row.copy(raw, y * stride + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = alpha ? 6 : 2;
  return new Uint8Array(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level })), chunk('IEND', new Uint8Array(0))]));
}

/** A PNG of noise, which does not compress: as large in bytes as a picture of its pixels can be. */
export function noisePng(width: number, height: number, alpha = false, seed = 1): Uint8Array {
  let s = seed >>> 0;
  return pngOf(width, height, alpha, (row) => {
    for (let i = 0; i < row.length; i++) {
      s = (s * 1664525 + 1013904223) >>> 0;
      row[i] = s >>> 24;
    }
    // Half transparent, where there is an alpha channel.
    if (alpha) for (let i = 3; i < row.length; i += 4) row[i] = 128;
  }, 1);
}

/** A PNG whose left half is red and right half blue, flat: few bytes for many pixels. With `alpha`, its right half is transparent. */
export function halvesPng(width: number, height: number, alpha = false): Uint8Array {
  const channels = alpha ? 4 : 3;
  return pngOf(width, height, alpha, (row) => {
    for (let x = 0; x < width; x++) {
      const at = x * channels;
      const left = x < width / 2;
      row[at] = left ? 220 : 20;
      row[at + 1] = 20;
      row[at + 2] = left ? 20 : 220;
      if (alpha) row[at + 3] = left ? 255 : 0;
    }
  });
}

/** Runs the picture tool of this Mac on files of the test's own folder, within a time limit. */
export function sips(args: string[]): void {
  execFileSync('/usr/bin/sips', args, { timeout: 60_000, stdio: 'ignore' });
}

/** A JPEG made by the picture tool from a PNG of the test's own, at a quality. */
export function jpegFrom(dir: string, png: Uint8Array, name: string, quality = 95): string {
  const from = join(dir, `${name}-source.png`);
  const to = join(dir, `${name}.jpg`);
  writeFileSync(from, png);
  sips(['-s', 'format', 'jpeg', '-s', 'formatOptions', String(quality), from, '--out', to]);
  return to;
}

/** A HEIC made by the picture tool from a PNG of the test's own. */
export function heicFrom(dir: string, png: Uint8Array, name: string): string {
  const from = join(dir, `${name}-source.png`);
  const to = join(dir, `${name}.heic`);
  writeFileSync(from, png);
  sips(['-s', 'format', 'heic', from, '--out', to]);
  return to;
}

/** A JPEG with an EXIF block put in after its start: an orientation, a copyright notice and a GPS location. */
export function withExif(jpeg: Uint8Array, orientation: number): Uint8Array {
  const app1 = segment(0xe1, [...Buffer.from('Exif\0\0', 'latin1'), ...exifTiff({ gps: 'full', orientation })]);
  return new Uint8Array(Buffer.concat([jpeg.subarray(0, 2), Buffer.from(app1), jpeg.subarray(2)]));
}

/** A GIF of two pictures, an animation, whose screen is `width` pixels wide and one high. */
export function animatedGif(width: number): Uint8Array {
  const frame = (): number[] => {
    // Code size 2: a clear code before each pixel, then the end code; codes of 3 bits.
    const codes: number[] = [];
    for (let i = 0; i < width; i++) codes.push(4, 0);
    codes.push(5);
    const data: number[] = [];
    let acc = 0;
    let bits = 0;
    for (const c of codes) {
      acc |= c << bits;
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
    return [0x2c, 0, 0, 0, 0, width & 255, width >> 8, 1, 0, 0, 2, ...blocks, 0];
  };
  return Uint8Array.from([...Buffer.from('GIF89a', 'latin1'), width & 255, width >> 8, 1, 0, 0x80, 0, 0, 200, 40, 40, 0, 0, 0, ...frame(), ...frame(), 0x3b]);
}

/** A stand-in for the picture tool: a shell script with the given body, in the test's folder. */
export function standIn(dir: string, name: string, body: string): string {
  const path = join(dir, name);
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

/** The times of a file that a write, a move or a change of its data would change. */
export function timesOf(path: string): { size: number; mtime: number; ctime: number; birthtime: number } {
  const s = statSync(path);
  return { size: s.size, mtime: s.mtimeMs, ctime: s.ctimeMs, birthtime: s.birthtimeMs };
}
