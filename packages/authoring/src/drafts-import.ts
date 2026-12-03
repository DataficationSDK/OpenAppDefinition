/**
 * Reading a definition file someone else wrote, to make a draft of it: the
 * file is named by a path the person gave, anywhere on this computer their
 * account can read. Only a regular file whose name ends in `.oad.json`, of
 * at most the bound it is given (`MAX_IMPORT_BYTES` by default), is read; a symbolic link at the name itself is
 * refused, never followed, and so is anything that is not a regular file,
 * found before a byte of it is read. Every refusal says what was wrong in the
 * tools' own words and never repeats anything the file holds.
 */
import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { basename, isAbsolute, join } from 'node:path';
import { DEFAULT_SIZES, limitWords, sizeWords } from './sizes.ts';

/** The largest file read at the default limit of a definition, in bytes: the definition written with indentation, with room for pictures and for the copies it carries (see `SizeBounds.definitionFileBytes`). */
export const MAX_IMPORT_BYTES = DEFAULT_SIZES.definitionFileBytes;
/** The longest path taken, in characters. */
export const MAX_IMPORT_PATH = 4096;
/** The end of the name of a file that is read. */
export const IMPORT_SUFFIX = '.oad.json';

export type ImportRefusalCode = 'bad-input' | 'unreadable' | 'link' | 'not-oad-file' | 'too-large' | 'not-json' | 'not-a-definition';

export type ImportRead = { ok: true; value: Record<string, unknown>; digest: string; stem: string } | { ok: false; code: ImportRefusalCode; message: string };

/** Why a file is not read for its size: how large it is, when that is known, and the most import_app reads. */
function tooLarge(size: number | undefined, maxBytes: number): string {
  return `The file is ${size === undefined ? `more than ${limitWords(maxBytes)}` : sizeWords(size)}, more than the ${limitWords(maxBytes)} import_app reads, so it was not read.`;
}

function refused(code: ImportRefusalCode, message: string): ImportRead {
  return { ok: false, code, message };
}

/** The absolute path a person's path names: as given when absolute, under the home folder when it starts with `~/`; otherwise undefined. */
export function importPath(path: unknown): string | undefined {
  if (typeof path !== 'string' || path.length === 0 || path.length > MAX_IMPORT_PATH || path.includes('\0')) return undefined;
  if (path.startsWith('~/')) return join(homedir(), path.slice(2));
  return isAbsolute(path) ? path : undefined;
}

/**
 * Reads the definition file at `path`. Its bytes must be UTF-8 text of a
 * JSON object with an `oad` member, the mark of a definition; `digest` is
 * the SHA-256 of the bytes, and `stem` the file's name before its suffix.
 */
export async function readImportFile(path: unknown, maxBytes = MAX_IMPORT_BYTES): Promise<ImportRead> {
  const at = importPath(path);
  if (at === undefined) return refused('bad-input', `import_app: path must be the full place of the file on this computer, starting with "/" (or "~/" for the home folder), at most ${MAX_IMPORT_PATH} characters. Ask the person where the file is.`);
  if (!basename(at).endsWith(IMPORT_SUFFIX) || basename(at) === IMPORT_SUFFIX) return refused('not-oad-file', `import_app reads only a file whose name ends in ${IMPORT_SUFFIX}, the name of an app's definition. Ask the person for the definition file itself.`);
  let kind;
  try {
    kind = await lstat(at);
  } catch {
    return refused('unreadable', 'The file could not be read: there is no file at that place, or this account may not read it. Ask the person to check where it is.');
  }
  if (kind.isSymbolicLink()) return refused('link', 'That place holds a symbolic link, and import_app does not follow links. Ask the person for the place of the file itself.');
  if (!kind.isFile()) return refused('unreadable', 'That place does not hold a regular file, so it was not read. Ask the person for the place of the definition file.');
  if (kind.size > maxBytes) return refused('too-large', tooLarge(kind.size, maxBytes));
  let handle;
  try {
    // Without following a link, and without waiting on anything that is not a regular file, should the place change after it was looked at.
    handle = await open(at, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ELOOP' || code === 'EMLINK') return refused('link', 'That place holds a symbolic link, and import_app does not follow links. Ask the person for the place of the file itself.');
    return refused('unreadable', 'The file could not be read: this account may not read it. Ask the person to check where it is.');
  }
  let bytes: Buffer;
  try {
    const s = await handle.stat();
    if (!s.isFile()) return refused('unreadable', 'That place does not hold a regular file, so it was not read. Ask the person for the place of the definition file.');
    if (s.size > maxBytes) return refused('too-large', tooLarge(s.size, maxBytes));
    const buffer = Buffer.alloc(Math.min(s.size, maxBytes) + 1);
    let filled = 0;
    while (filled < buffer.length) {
      const { bytesRead } = await handle.read(buffer, filled, buffer.length - filled, filled);
      if (bytesRead === 0) break;
      filled += bytesRead;
    }
    if (filled > maxBytes) return refused('too-large', tooLarge(undefined, maxBytes));
    bytes = buffer.subarray(0, filled);
  } catch {
    return refused('unreadable', 'The file could not be read. Ask the person to check it.');
  } finally {
    await handle.close().catch(() => {});
  }
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return refused('not-json', 'The file is not text, so it is not JSON and holds no definition.');
  }
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch {
    return refused('not-json', 'The file does not hold valid JSON, so it holds no definition.');
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value) || typeof (value as Record<string, unknown>)['oad'] !== 'string') {
    return refused('not-a-definition', 'The file holds JSON, but not an app\'s definition: a definition is a JSON object whose "oad" member names the version of the standard.');
  }
  return { ok: true, value: value as Record<string, unknown>, digest: createHash('sha256').update(bytes).digest('hex'), stem: basename(at).slice(0, -IMPORT_SUFFIX.length) };
}

/**
 * A draft name made from the file's name: lower-case letters, digits and
 * hyphens, starting with a letter, at most `max` characters; undefined when
 * nothing of the name is left.
 */
export function nameFromFile(stem: string, max: number): string | undefined {
  const words = stem
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^[^a-z]+/, '')
    .slice(0, max)
    .replace(/-+$/, '');
  return words === '' ? undefined : words;
}
