/**
 * The file work of the drafts store: reading a file of a draft without
 * following a symbolic link and without reading more than a bound, writing
 * one in a single step, and measuring a JSON value without writing it out.
 */
import { constants } from 'node:fs';
import { lstat, open, rename, rm, unlink } from 'node:fs/promises';
import { writeFileAtomic } from '@openappdefinition/host';

/** Why a file of a draft could not be read, in words a model can act on. */
export class DraftFileError extends Error {
  readonly code: 'link' | 'not-file' | 'too-large' | 'unreadable' | 'not-json';
  constructor(code: DraftFileError['code'], message: string) {
    super(message);
    this.name = 'DraftFileError';
    this.code = code;
  }
}

/**
 * The text of a file, read without following a symbolic link at its own
 * name and never more than `max` bytes; undefined when there is no file.
 * `label` names the file in messages.
 */
export async function readBounded(path: string, max: number, label: string): Promise<string | undefined> {
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return undefined;
    if (code === 'ELOOP' || code === 'EMLINK') throw new DraftFileError('link', `${label} is a symbolic link, and the tools do not follow links. Replace it with the file itself.`);
    throw new DraftFileError('unreadable', `${label} could not be read.`);
  }
  try {
    const s = await handle.stat();
    if (!s.isFile()) throw new DraftFileError('not-file', `${label} is not a file.`);
    if (s.size > max) throw new DraftFileError('too-large', `${label} is ${s.size} bytes, larger than the ${max} bytes the tools read.`);
    const buffer = Buffer.alloc(Math.min(s.size, max) + 1);
    let filled = 0;
    while (filled < buffer.length) {
      const { bytesRead } = await handle.read(buffer, filled, buffer.length - filled, filled);
      if (bytesRead === 0) break;
      filled += bytesRead;
    }
    if (filled > max) throw new DraftFileError('too-large', `${label} is larger than the ${max} bytes the tools read.`);
    return buffer.subarray(0, filled).toString('utf8');
  } finally {
    await handle.close().catch(() => {});
  }
}

/** The JSON a file holds, read as `readBounded` reads it; undefined when there is no file. */
export async function readJsonBounded(path: string, max: number, label: string): Promise<{ text: string; value: unknown } | undefined> {
  const text = await readBounded(path, max, label);
  if (text === undefined) return undefined;
  try {
    return { text, value: JSON.parse(text) as unknown };
  } catch {
    throw new DraftFileError('not-json', `${label} does not hold valid JSON.`);
  }
}

/** Writes a file in one step: a temporary file in the same folder, flushed, then renamed over it. */
export function writeAtomic(path: string, text: string): Promise<void> {
  return writeFileAtomic(path, text);
}

/** Removes a file, and does nothing when there is none. */
export async function removeFile(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
}

/** Removes a folder and what it holds, and does nothing when there is none. */
export async function removeFolder(path: string): Promise<void> {
  await rm(path, { recursive: true, force: true });
}

export async function moveFile(from: string, to: string): Promise<void> {
  await rename(from, to);
}

/** What is at `path`, without following a symbolic link: 'missing', 'link', 'folder', 'file' or 'other'. */
export async function entryKind(path: string): Promise<'missing' | 'link' | 'folder' | 'file' | 'other'> {
  try {
    const s = await lstat(path);
    if (s.isSymbolicLink()) return 'link';
    if (s.isDirectory()) return 'folder';
    if (s.isFile()) return 'file';
    return 'other';
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return 'missing';
    return 'other';
  }
}

/**
 * What a member adds to the floor of its parent besides its value: its key,
 * quotes, colon and comma in an object; its comma in a list. A container
 * with members has one comma fewer than members, so the first member put in
 * an empty container adds one less, and the last taken out takes one less.
 */
export function memberFloor(key: string, inList: boolean): number {
  return inList ? 1 : key.length + 4;
}

/** Whether a container has no members of its own. */
export function emptyContainer(container: unknown): boolean {
  if (Array.isArray(container)) return container.length === 0;
  if (container === null || typeof container !== 'object') return false;
  for (const k in container) if (Object.hasOwn(container, k)) return false;
  return true;
}

/** Whether a container has exactly one member of its own. */
export function oneMember(container: unknown): boolean {
  if (Array.isArray(container)) return container.length === 1;
  if (container === null || typeof container !== 'object') return false;
  let n = 0;
  for (const k in container) if (Object.hasOwn(container, k) && ++n > 1) return false;
  return n === 1;
}

/**
 * A lower bound of the size of `value` as compact JSON, in bytes and in
 * characters, and how deep it nests (a value inside nothing is at depth 0),
 * found by a walk that stops as soon as the bound passes `limit`, so its
 * steps are bounded by the limit and not by the value. The bound is the sum
 * over the value's parts: each container counts its brackets and one comma
 * fewer than its members, so the floor of a document changes by the floor of
 * what an operation puts in or takes out, together with `memberFloor`.
 */
export function jsonFloor(value: unknown, limit: number): { fit: 'ok'; size: number; depth: number } | { fit: 'large' | 'not-json' } {
  let size = 0;
  let deepest = 0;
  const stack: [unknown, number][] = [[value, 0]];
  while (stack.length > 0) {
    const [v, depth] = stack.pop()!;
    if (depth > deepest) deepest = depth;
    if (typeof v === 'string') size += v.length + 2;
    else if (typeof v === 'number') {
      if (!Number.isFinite(v)) return { fit: 'not-json' };
      size += 1;
    } else if (typeof v === 'boolean') size += 4;
    else if (v === null) size += 4;
    else if (typeof v === 'object') {
      if (Array.isArray(v)) {
        size += v.length === 0 ? 2 : 1 + v.length;
        if (size > limit) return { fit: 'large' };
        for (let i = 0; i < v.length; i++) stack.push([v[i], depth + 1]);
      } else {
        const proto = Object.getPrototypeOf(v) as unknown;
        if (proto !== Object.prototype && proto !== null) return { fit: 'not-json' };
        const keys = Object.keys(v);
        size += keys.length === 0 ? 2 : 1;
        if (size > limit) return { fit: 'large' };
        for (const k of keys) {
          size += memberFloor(k, false);
          if (size > limit) return { fit: 'large' };
          stack.push([(v as Record<string, unknown>)[k], depth + 1]);
        }
      }
    } else return { fit: 'not-json' };
    if (size > limit) return { fit: 'large' };
  }
  return { fit: 'ok', size, depth: deepest };
}

/**
 * Whether `value` is JSON data of at most `limit` bytes, nested at most
 * `maxDepth` deep: 'ok', 'large', 'deep' or 'not-json'. `jsonFloor` walks it
 * first, within the limit; only a value within that bound is written out to
 * be measured exactly.
 */
export function measureJson(value: unknown, limit: number, maxDepth: number): { fit: 'ok'; text: string } | { fit: 'large' | 'deep' | 'not-json' } {
  const floor = jsonFloor(value, limit);
  if (floor.fit !== 'ok') return floor;
  if (floor.depth > maxDepth) return { fit: 'deep' };
  let text: string;
  try {
    text = JSON.stringify(value);
  } catch {
    return { fit: 'not-json' };
  }
  if (Buffer.byteLength(text, 'utf8') > limit) return { fit: 'large' };
  return { fit: 'ok', text };
}

/** JSON as the drafts keep it on disk: indented when that fits within `max` bytes, compact otherwise, with a final newline. */
export function documentText(value: unknown, max: number): string {
  const pretty = `${JSON.stringify(value, null, 2)}\n`;
  return Buffer.byteLength(pretty, 'utf8') <= max ? pretty : `${JSON.stringify(value)}\n`;
}
