/**
 * File helpers for the data directory: directories only the owner can enter,
 * files only the owner can read, and writes that replace a file in one step.
 */
import { randomBytes } from 'node:crypto';
import { chmod, mkdir, open, readdir, rename, stat, unlink } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import process from 'node:process';
import { HostError, messageOf } from './errors.ts';

const POSIX = process.platform !== 'win32';

/**
 * Makes sure `dir` exists as a directory the current user owns and only the
 * owner can enter. A directory owned by someone else is refused: whoever owns
 * it could read or replace what is stored there. Group and other permissions
 * on a directory the user owns are removed.
 */
export async function ensurePrivateDir(dir: string, log?: (line: string) => void): Promise<void> {
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
  } catch (e) {
    throw new HostError('host.data', `The data directory ${dir} could not be created: ${messageOf(e)}`, { cause: e });
  }
  let s;
  try {
    s = await stat(dir);
  } catch (e) {
    throw new HostError('host.data', `The data directory ${dir} could not be read: ${messageOf(e)}`, { cause: e });
  }
  if (!s.isDirectory()) throw new HostError('host.data', `${dir} is not a directory, so it cannot hold the app's data.`);
  if (!POSIX) return;
  const uid = typeof process.getuid === 'function' ? process.getuid() : undefined;
  if (uid !== undefined && s.uid !== uid) {
    throw new HostError('host.data', `The data directory ${dir} belongs to another user, so what is stored there cannot be trusted. Choose a directory of your own.`);
  }
  if ((s.mode & 0o077) !== 0) {
    try {
      await chmod(dir, 0o700);
      log?.(`made ${dir} private to its owner`);
    } catch (e) {
      throw new HostError('host.data', `The data directory ${dir} is open to other users and could not be made private: ${messageOf(e)}`, { cause: e });
    }
  }
}

/** Removes group and other permissions from a file the user owns, saying so when it had any. */
export async function ensurePrivateFile(path: string, log?: (line: string) => void): Promise<void> {
  if (!POSIX) return;
  const s = await stat(path);
  const uid = typeof process.getuid === 'function' ? process.getuid() : undefined;
  if (uid !== undefined && s.uid !== uid) throw new HostError('host.data', `${path} belongs to another user, so it cannot be trusted.`);
  if ((s.mode & 0o077) !== 0) {
    await chmod(path, 0o600);
    log?.(`made ${basename(path)} private to its owner`);
  }
}

const TEMP_SUFFIX = '.tmp';

/**
 * Writes a file by writing a temporary file beside it, flushing it to disk
 * and renaming it over the target. A crash leaves either the old file or the
 * new one, never a mix. The file is created readable by its owner only.
 */
export async function writeFileAtomic(path: string, text: string | Uint8Array): Promise<void> {
  const temp = join(dirname(path), `.${basename(path)}.${process.pid}.${randomBytes(6).toString('hex')}${TEMP_SUFFIX}`);
  const handle = await open(temp, 'wx', 0o600);
  try {
    if (typeof text === 'string') await handle.writeFile(text, 'utf8');
    else await handle.writeFile(text);
    await handle.sync();
  } catch (e) {
    await handle.close().catch(() => {});
    await unlink(temp).catch(() => {});
    throw e;
  }
  await handle.close();
  try {
    await rename(temp, path);
  } catch (e) {
    await unlink(temp).catch(() => {});
    throw e;
  }
  // Flushing the directory makes the rename itself durable where the platform allows it.
  try {
    const d = await open(dirname(path), 'r');
    try {
      await d.sync();
    } finally {
      await d.close();
    }
  } catch {
    // Not every platform can flush a directory.
  }
}

/** Removes temporary files a crash left behind in `dir`. */
export async function removeStaleTemporaries(dir: string): Promise<void> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return;
  }
  for (const name of names) if (name.startsWith('.') && name.endsWith(TEMP_SUFFIX)) await unlink(join(dir, name)).catch(() => {});
}

/** Reads a file's bytes, or undefined when it does not exist. Other failures throw, and so does a file larger than `maxBytes`. */
export function readBytesIfExists(path: string, maxBytes: number): Buffer | undefined {
  let buffer: Buffer;
  try {
    buffer = readFileSync(path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw e;
  }
  if (buffer.byteLength > maxBytes) throw new Error(`${basename(path)} is larger than ${maxBytes} bytes`);
  return buffer;
}

/** Reads a text file, or undefined when it does not exist. Other failures throw. */
export function readTextIfExists(path: string, maxBytes: number): string | undefined {
  let buffer: Buffer;
  try {
    buffer = readFileSync(path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw e;
  }
  if (buffer.byteLength > maxBytes) throw new Error(`${basename(path)} is larger than ${maxBytes} bytes`);
  return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
}

/** Whether a path exists. */
export async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}
