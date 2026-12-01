/**
 * Reading the bytes of a file named by a path a person gave, held to the
 * bounds of `import_app`: a full path (starting with `/`, or with `~/` for
 * the home folder), at most `MAX_IMPORT_PATH` characters, with no NUL
 * character, anywhere on this computer the account may read. Only a path
 * whose name ends in one of the caller's endings is taken, compared without
 * regard to case against the path as given, before anything on disk is looked
 * at, so the reader tells nothing about a file of any other name, not even
 * whether it exists. Only a regular
 * file is read: a folder, a device, a socket or a pipe is refused before a
 * byte of it is read. A symbolic link at the path is followed once, and what
 * it points to is judged the same way, its name first; a link to another
 * link is refused.
 * The file is opened without following a link and without waiting on
 * anything that is not a regular file, should the place change after it was
 * looked at. At most the limit plus one byte is read, and a larger file is
 * refused with its size.
 *
 * The function never throws, and its result has the shape of `fetchBytes`.
 * It does not decide what the bytes are; the caller judges that from the
 * bytes themselves, with the picture check of `@openappdefinition/core`.
 */
import { constants } from 'node:fs';
import { lstat, open, readlink } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { importPath, MAX_IMPORT_PATH } from './drafts-import.ts';
import { byteLimit, refusal } from './bytes-result.ts';
import type { BytesResult } from './bytes-result.ts';

const SAID = {
  badPath: `The path must be the full place of the file on this computer, starting with "/" (or "~/" for the home folder), at most ${MAX_IMPORT_PATH} characters.`,
  unreadable: 'There is no file at that place, or this account may not read it, so nothing was read.',
  notAFile: 'That place does not hold a regular file (it holds a folder, a device, a socket or a pipe), so nothing was read.',
  link: 'That place holds a link to another link; one link is followed, not two, so nothing was read.',
} as const;

/** The endings as compared: lower case, empty ones left out. */
function readEndings(endings: unknown): string[] {
  if (!Array.isArray(endings)) return [];
  return endings.filter((e): e is string => typeof e === 'string' && e.length > 0 && e.length <= 40).map((e) => e.toLowerCase());
}

function endsWell(path: string, endings: readonly string[]): boolean {
  const lower = path.toLowerCase();
  return endings.some((e) => lower.endsWith(e));
}

function wrongEnding(endings: readonly string[]): string {
  return endings.length === 0
    ? 'No file-name endings are taken, so nothing was read.'
    : `Only a file whose name ends in ${endings.join(', ')} is read, so nothing was read.`;
}

function tooLarge(max: number, size: number | undefined): string {
  return size === undefined
    ? `The file is larger than the ${max} bytes allowed, so it was not read.`
    : `The file is ${size} bytes, more than the ${max} bytes allowed, so it was not read.`;
}

/**
 * Reads the bytes of the regular file at `path`, at most `maxBytes` of them,
 * when its name (and the name a link points to) ends in one of `endings`.
 * Gives the bytes and the path they were read from (the target, when the
 * path was a link); or a refusal. Never throws.
 */
export async function readFileBytes(path: unknown, maxBytes: number, endings: readonly string[]): Promise<BytesResult> {
  try {
    return await read(path, byteLimit(maxBytes), readEndings(endings));
  } catch {
    return refusal('unreadable', SAID.unreadable);
  }
}

async function read(path: unknown, max: number, endings: readonly string[]): Promise<BytesResult> {
  let at = importPath(path);
  if (at === undefined) return refusal('bad-path', SAID.badPath);
  if (!endsWell(path as string, endings)) return refusal('wrong-ending', wrongEnding(endings));
  let kind;
  try {
    kind = await lstat(at);
  } catch {
    return refusal('unreadable', SAID.unreadable);
  }
  if (kind.isSymbolicLink()) {
    try {
      at = resolve(dirname(at), await readlink(at));
    } catch {
      return refusal('unreadable', SAID.unreadable);
    }
    if (!endsWell(at, endings)) return refusal('wrong-ending', wrongEnding(endings));
    try {
      kind = await lstat(at);
    } catch {
      return refusal('unreadable', SAID.unreadable);
    }
    if (kind.isSymbolicLink()) return refusal('link', SAID.link);
  }
  if (!kind.isFile()) return refusal('not-a-file', SAID.notAFile);
  if (kind.size > max) return refusal('too-large', tooLarge(max, kind.size), { size: kind.size });
  let handle;
  try {
    handle = await open(at, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return code === 'ELOOP' || code === 'EMLINK' ? refusal('link', SAID.link) : refusal('unreadable', SAID.unreadable);
  }
  try {
    const s = await handle.stat();
    if (!s.isFile()) return refusal('not-a-file', SAID.notAFile);
    if (s.size > max) return refusal('too-large', tooLarge(max, s.size), { size: s.size });
    const buffer = new Uint8Array(Math.min(s.size, max) + 1);
    let filled = 0;
    while (filled < buffer.length) {
      const { bytesRead } = await handle.read(buffer, filled, buffer.length - filled, filled);
      if (bytesRead === 0) break;
      filled += bytesRead;
    }
    // The file grew after it was measured.
    if (filled > max) return refusal('too-large', tooLarge(max, undefined));
    return { ok: true, bytes: buffer.slice(0, filled), from: at };
  } catch {
    return refusal('unreadable', SAID.unreadable);
  } finally {
    await handle.close().catch(() => {});
  }
}
