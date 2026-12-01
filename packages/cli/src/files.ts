/**
 * Reading and writing files. Reads are capped, so a huge file or a device
 * that never ends cannot exhaust memory, and refuse anything that is not a
 * regular file, so a named pipe cannot block the command. Writes go to a new
 * temporary file in the target's directory and are then renamed over the
 * target, so a reader never sees a half-written file and a failed write
 * leaves the original as it was.
 */
import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { open, rename, stat, unlink } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { MAX_DOCUMENT_DEPTH } from '@openappdefinition/core';
import { UsageError } from './args.ts';

/**
 * The largest file any command reads, in bytes: room for a definition of
 * the 2.5 MiB every host accepts, written with indentation, with the
 * pictures it carries, many times over.
 */
export const MAX_FILE_BYTES = 16 * 1024 * 1024;

/** Bytes in MB with one decimal at most: a size rounded up, a limit rounded down, so a size over a limit never reads as the limit. */
function megabytes(bytes: number, round: 'up' | 'down'): string {
  const tenths = (round === 'up' ? Math.ceil : Math.floor)((bytes / (1024 * 1024)) * 10);
  return `${String(Number((tenths / 10).toFixed(1)))} MB`;
}

/** Why a file or a stream is not read for its size: its size when it is known, and the limit. */
function tooLarge(label: string, size?: number): InputError {
  const limit = megabytes(MAX_FILE_BYTES, 'down');
  return new InputError('document.invalid', size === undefined ? `${label}: larger than the limit of ${limit}` : `${label}: ${megabytes(size, 'up')}, larger than the limit of ${limit}`);
}

/** A problem with the input itself: exit status 1. */
export class InputError extends Error {
  /** The diagnostic code the problem is reported under. */
  code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'InputError';
    this.code = code;
  }
}

function describeFsError(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  switch (code) {
    case 'ENOENT': return 'no such file';
    case 'EACCES':
    case 'EPERM': return 'permission denied';
    case 'EISDIR': return 'is a directory';
    case 'ENOTDIR': return 'a part of the path is not a directory';
    case 'ELOOP': return 'too many symbolic links';
    default: return error instanceof Error ? error.message : String(error);
  }
}

/**
 * Reads a regular file of at most `MAX_FILE_BYTES`. A missing or unreadable
 * file is a usage error (exit 2); a file over the limit is an input error
 * (exit 1).
 */
export async function readCapped(path: string, label = path): Promise<Uint8Array> {
  return readBounded(path, label, MAX_FILE_BYTES, (size) => tooLarge(label, size));
}

/**
 * Reads a regular file of at most `limit` bytes, following a symbolic link
 * to the file it names. A missing or unreadable file, a folder and anything
 * that is not a regular file are usage errors (exit 2); a file over the limit
 * is refused with the error `over` makes, given its size when it is known
 * before reading.
 */
export async function readBounded(path: string, label: string, limit: number, over: (size?: number) => Error): Promise<Uint8Array> {
  let handle;
  try {
    // Opening without blocking and then checking the open file, rather than
    // the path, means a named pipe swapped in cannot make the open wait.
    handle = await open(path, constants.O_NONBLOCK === undefined ? constants.O_RDONLY : constants.O_RDONLY | constants.O_NONBLOCK);
  } catch (error) {
    throw new UsageError(`cannot read ${label}: ${describeFsError(error)}`);
  }
  try {
    const info = await handle.stat();
    if (info.isDirectory()) throw new UsageError(`${label}: is a directory, not a file`);
    if (!info.isFile()) throw new UsageError(`${label}: not a regular file`);
    if (info.size > limit) throw over(info.size);
  } catch (error) {
    await handle.close();
    if (error instanceof InputError || error instanceof UsageError) throw error;
    throw new UsageError(`cannot read ${label}: ${describeFsError(error)}`);
  }
  try {
    const chunks: Uint8Array[] = [];
    let total = 0;
    const buffer = new Uint8Array(Math.min(1024 * 1024, limit + 1));
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > limit) throw over();
      chunks.push(buffer.slice(0, bytesRead));
    }
    return concat(chunks, total);
  } catch (error) {
    if (error instanceof InputError) throw error;
    throw new UsageError(`cannot read ${label}: ${describeFsError(error)}`);
  } finally {
    await handle.close();
  }
}

/** Reads a stream to its end, refusing more than `MAX_FILE_BYTES`. */
export async function readStreamCapped(stream: NodeJS.ReadableStream, label: string): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of stream as AsyncIterable<string | Uint8Array>) {
    const bytes = typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk;
    total += bytes.length;
    if (total > MAX_FILE_BYTES) {
      // Stop reading; the rest of the stream is not wanted.
      (stream as { destroy?: () => void }).destroy?.();
      throw tooLarge(label);
    }
    chunks.push(bytes);
  }
  return concat(chunks, total);
}

function concat(chunks: Uint8Array[], total: number): Uint8Array {
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

/**
 * How deep the arrays and objects of a parsed JSON value go, counted as the
 * core check counts it: the outermost array or object is at depth 0, and a
 * value without any is at -1. Counted without recursion, and stops once a
 * container deeper than `limit` is found.
 */
export function depthOf(value: unknown, limit: number): number {
  let deepest = -1;
  const stack: [unknown, number][] = [[value, 0]];
  while (stack.length > 0) {
    const [v, d] = stack.pop()!;
    if (v === null || typeof v !== 'object') continue;
    if (d > deepest) deepest = d;
    if (d > limit) return d;
    const children = Array.isArray(v) ? v : Object.values(v as Record<string, unknown>);
    for (const child of children) if (child !== null && typeof child === 'object') stack.push([child, d + 1]);
  }
  return deepest;
}

/**
 * Decodes UTF-8 (a leading byte order mark is ignored) and parses JSON.
 * Invalid UTF-8, text that is not JSON, and nesting deeper than
 * `MAX_DOCUMENT_DEPTH` are input errors.
 */
export function parseJson(bytes: Uint8Array, label: string, maxDepth = MAX_DOCUMENT_DEPTH): unknown {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    throw new InputError('document.invalid', `${label}: not valid UTF-8 text`);
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new InputError('document.invalid', `${label}: not JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (depthOf(value, maxDepth) > maxDepth) {
    throw new InputError('document.invalid', `${label}: nested more than ${maxDepth} levels deep`);
  }
  return value;
}

/** Reads and parses a JSON file. */
export async function readJsonFile(path: string, label = path, maxDepth = MAX_DOCUMENT_DEPTH): Promise<unknown> {
  return parseJson(await readCapped(path, label), label, maxDepth);
}

/** True when `path` exists (following symbolic links). */
export async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Writes `text` (or bytes) to `path` atomically: a new file is created beside it with a
 * random name (never one that already exists), filled, flushed to disk and
 * renamed over `path`. A symbolic link at `path` is replaced, not followed,
 * so the write lands at the path named and nowhere else. The original file's
 * permission bits are kept. A new file takes the permission bits of
 * `modeFrom` when that is given and exists, so a sidecar created beside a
 * file can be read by no more people than that file.
 */
export async function writeAtomic(path: string, text: string | Uint8Array, label = path, modeFrom?: string): Promise<void> {
  let mode = 0o666;
  let found = false;
  try {
    const info = await stat(path);
    if (info.isDirectory()) throw new UsageError(`cannot write ${label}: is a directory`);
    mode = info.mode & 0o777;
    found = true;
  } catch (error) {
    if (error instanceof UsageError) throw error;
  }
  if (!found && modeFrom !== undefined) {
    try {
      mode = (await stat(modeFrom)).mode & 0o777;
    } catch {
      // Without the file to follow, the new file gets the default bits.
    }
  }
  const dir = dirname(path);
  const temp = join(dir, `.${basename(path)}.${randomBytes(6).toString('hex')}.tmp`);
  let handle;
  try {
    handle = await open(temp, 'wx', mode);
  } catch (error) {
    throw new UsageError(`cannot write ${label}: ${describeFsError(error)}`);
  }
  try {
    if (typeof text === 'string') await handle.writeFile(text, 'utf8');
    else await handle.writeFile(text);
    await handle.sync();
    await handle.close();
    handle = undefined;
    await rename(temp, path);
  } catch (error) {
    if (handle !== undefined) await handle.close().catch(() => undefined);
    await unlink(temp).catch(() => undefined);
    throw new UsageError(`cannot write ${label}: ${describeFsError(error)}`);
  }
}

/**
 * True when both paths name one existing file, however each is spelled:
 * through a link, in another letter case on a file system that ignores
 * case, or by another route through the folders.
 */
export async function sameFile(a: string, b: string): Promise<boolean> {
  try {
    const [x, y] = await Promise.all([stat(a), stat(b)]);
    return x.dev === y.dev && x.ino === y.ino;
  } catch {
    return false;
  }
}

/** The stem of a definition path: `app.oad.json` and `app.json` both give `app`. */
function stem(path: string): string {
  const name = basename(path);
  if (name.endsWith('.oad.json')) return name.slice(0, -'.oad.json'.length);
  if (name.endsWith('.json')) return name.slice(0, -'.json'.length);
  return name;
}

/** The history sidecar of a definition: `app.oad.json` has `app.oad.history.json` beside it. */
export function historyPath(definitionPath: string): string {
  return join(dirname(definitionPath), `${stem(definitionPath)}.oad.history.json`);
}

/** Resolves a path given on the command line against the working directory. */
export function resolvePath(cwd: string, path: string): string {
  return resolve(cwd, path);
}
