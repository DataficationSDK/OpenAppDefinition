/**
 * Definitions kept unfinished. A definition given to create_app that does
 * not pass its checks is kept, so that small patches with change_app can
 * mend it instead of the whole definition being sent again:
 *
 *     <drafts>/.unfinished/<name>.json
 *
 * One file for each, written in one step and readable by its owner only,
 * that holds the definition as it was given and as patches left it, the
 * sample document when one was given, the intent and the author given to
 * create_app, when it was kept, when it was last changed, how many changes
 * it had since, and what its last check found. Keeping all of it in one
 * file means a definition and its sample are never half replaced; and the
 * sweep of the kept pictures (pictures.ts), which reads the JSON files of
 * each folder of the drafts folder, sees every picture it names.
 *
 * It is not an app: no draft name begins with a dot, so nothing that lists,
 * counts, opens, serves, exports or cleans the apps of a drafts folder takes
 * the folder for one. Nothing in it is ever run, and it has no history. It
 * is changed only by the process that holds the lock of its name, the same
 * lock as an app of that name has (drafts-lock.ts).
 *
 * At most `MAX_UNFINISHED` are kept in a drafts folder: keeping one more
 * drops the one left untouched longest, by the time its file last changed.
 */
import { link, mkdir, opendir, rename, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { HistoryAuthor } from '@openappdefinition/core';
import { terminalText } from '@openappdefinition/host';
import { lockPath, takeLock } from './drafts-lock.ts';
import { DraftFileError, documentText, entryKind, readJsonBounded, writeAtomic } from './drafts-files.ts';
import type { SizeBounds } from './sizes.ts';

/** The folder of the drafts folder that holds the definitions kept unfinished. */
export const UNFINISHED_FOLDER = '.unfinished';
/** The most definitions kept unfinished in one drafts folder. */
export const MAX_UNFINISHED = 5;
/** Entries of the folder looked at, at most, to list what it holds. */
const MAX_LISTED_ENTRIES = 2000;
/** A name as a draft has one: what each file is named by, before `.json`. */
const NAME = /^[a-z][a-z0-9-]*$/;
const MAX_NAME = 40;

/** What is kept of a definition that did not pass the checks of create_app. */
export interface UnfinishedRecord {
  /** The intent given to create_app, which the app's history starts with once it is made. */
  intent: string;
  /** The author given to create_app, recorded in that first entry. */
  by: HistoryAuthor;
  /** When create_app kept it, in ISO 8601. */
  kept: string;
  /** When it was last kept or changed, in ISO 8601. */
  changed: string;
  /** How many patches changed it since create_app kept it. */
  changes: number;
  /** The diagnostics of its last check, one line each, as `diagnosticLines` gives them. */
  diagnostics: string[];
  /** How many diagnostics its last check found; undefined when the last check did not get as far as the diagnostics. */
  diagnosticCount?: number;
  /** Why the app was not made after the last change, when that was not its diagnostics. */
  problem?: string;
  definition: Record<string, unknown>;
  sample?: Record<string, unknown>;
}

/** One definition kept unfinished, as a list gives it. */
export interface UnfinishedEntry {
  name: string;
  /** When its file last changed, in milliseconds since the epoch. */
  touched: number;
}

export type UnfinishedRead = { ok: true; record: UnfinishedRecord } | { ok: false; why: 'missing' } | { ok: false; why: 'unreadable'; message: string };

function isObj(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** Whether `name` names a definition kept unfinished as a draft's name does. */
function validName(name: string): boolean {
  return name.length <= MAX_NAME && NAME.test(name) && name !== 'catalogs';
}

/** The folder of the definitions kept unfinished. */
export function unfinishedFolder(drafts: string): string {
  return join(drafts, UNFINISHED_FOLDER);
}

/** The file of one definition kept unfinished. The name must have been checked. */
export function unfinishedPath(drafts: string, name: string): string {
  if (!validName(name)) throw new Error('A name was used for an unfinished definition before it was checked.');
  return join(unfinishedFolder(drafts), `${name}.json`);
}

/** The largest file of a definition kept unfinished the tools read: a definition, a sample and the record, with room to spare. */
export function unfinishedBytes(sizes: Readonly<SizeBounds>): number {
  return sizes.definitionFileBytes + sizes.fileBytes + 256 * 1024;
}

/** The sentence every tool but change_app, read_app and list_apps answers with for the name of a definition kept unfinished. */
export function unfinishedWords(name: string): string {
  return `"${name}" is not an app yet but a definition kept unfinished, since it did not pass the checks of create_app: change_app mends it with a patch, and read_app shows it with what is still wrong.`;
}

/** Whether the folder of the definitions kept unfinished is a folder of its own, not a link. */
async function folderUsable(drafts: string): Promise<boolean> {
  return (await entryKind(unfinishedFolder(drafts))) === 'folder';
}

/** Whether a definition is kept unfinished under `name`: a file, not a link, in a folder that is not a link. */
export async function hasUnfinished(drafts: string, name: string): Promise<boolean> {
  if (!validName(name) || !(await folderUsable(drafts))) return false;
  return (await entryKind(unfinishedPath(drafts, name))) === 'file';
}

/** The record's shape, checked as it is read: a file changed by hand into something else is unreadable, never half used. */
function recordOf(value: unknown): UnfinishedRecord | undefined {
  if (!isObj(value) || value['unfinished'] !== 1) return undefined;
  const { intent, by, kept, changed, changes, diagnostics, diagnosticCount, problem, definition, sample } = value;
  if (typeof intent !== 'string' || typeof kept !== 'string' || typeof changed !== 'string') return undefined;
  if (!isObj(by) || (by['kind'] !== 'person' && by['kind'] !== 'agent') || typeof by['id'] !== 'string') return undefined;
  if (typeof changes !== 'number' || !Number.isSafeInteger(changes) || changes < 0) return undefined;
  if (!Array.isArray(diagnostics) || !diagnostics.every((d) => typeof d === 'string')) return undefined;
  if (diagnosticCount !== undefined && (typeof diagnosticCount !== 'number' || !Number.isSafeInteger(diagnosticCount) || diagnosticCount < 0)) return undefined;
  if (problem !== undefined && typeof problem !== 'string') return undefined;
  if (!isObj(definition) || (sample !== undefined && !isObj(sample))) return undefined;
  return {
    intent,
    by: { kind: by['kind'], id: by['id'] },
    kept,
    changed,
    changes,
    diagnostics: diagnostics as string[],
    ...(diagnosticCount === undefined ? {} : { diagnosticCount }),
    ...(problem === undefined ? {} : { problem }),
    definition,
    ...(sample === undefined ? {} : { sample }),
  };
}

/** Reads the definition kept unfinished under `name`, without following a link. */
export async function readUnfinished(drafts: string, name: string, sizes: Readonly<SizeBounds>): Promise<UnfinishedRead> {
  if (!validName(name)) return { ok: false, why: 'missing' };
  const folder = await entryKind(unfinishedFolder(drafts));
  if (folder === 'missing') return { ok: false, why: 'missing' };
  if (folder !== 'folder') return { ok: false, why: 'unreadable', message: `${UNFINISHED_FOLDER} in the drafts folder is not a folder of its own, and the tools do not follow links` };
  let read;
  try {
    read = await readJsonBounded(unfinishedPath(drafts, name), unfinishedBytes(sizes), `the file of the unfinished definition "${name}"`);
  } catch (e) {
    return { ok: false, why: 'unreadable', message: e instanceof DraftFileError ? e.message.replace(/\.$/, '') : 'its file could not be read' };
  }
  if (read === undefined) return { ok: false, why: 'missing' };
  const record = recordOf(read.value);
  if (record === undefined) return { ok: false, why: 'unreadable', message: 'its file does not hold what these tools keep there' };
  return { ok: true, record };
}

/**
 * Writes the definition kept unfinished under `name`, in one step, making
 * the folder (readable by its owner only) when there is none. False when
 * the folder cannot be written, or is a link or not a folder.
 */
export async function writeUnfinished(drafts: string, name: string, record: UnfinishedRecord, sizes: Readonly<SizeBounds>): Promise<boolean> {
  const folder = unfinishedFolder(drafts);
  try {
    const kind = await entryKind(folder);
    if (kind === 'missing') {
      try {
        await mkdir(folder, { mode: 0o700 });
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') return false;
      }
      if ((await entryKind(folder)) !== 'folder') return false;
    } else if (kind !== 'folder') return false;
    const text = documentText({ unfinished: 1, ...record }, unfinishedBytes(sizes));
    if (Buffer.byteLength(text, 'utf8') > unfinishedBytes(sizes)) return false;
    await writeAtomic(unfinishedPath(drafts, name), text);
    return true;
  } catch {
    return false;
  }
}

/** Removes the definition kept unfinished under `name`; nothing when there is none. False when it is there and cannot be removed. */
export async function removeUnfinished(drafts: string, name: string): Promise<boolean> {
  if (!validName(name) || !(await folderUsable(drafts))) return true;
  try {
    await unlink(unfinishedPath(drafts, name));
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT';
  }
}

/** The definitions kept unfinished, by name, with when each was last touched. */
export async function listUnfinished(drafts: string): Promise<UnfinishedEntry[]> {
  if (!(await folderUsable(drafts))) return [];
  const folder = unfinishedFolder(drafts);
  const out: UnfinishedEntry[] = [];
  let seen = 0;
  try {
    for await (const e of await opendir(folder)) {
      if (++seen > MAX_LISTED_ENTRIES) break;
      if (!e.isFile() || !e.name.endsWith('.json')) continue;
      const name = e.name.slice(0, -'.json'.length);
      if (!validName(name)) continue;
      try {
        out.push({ name, touched: (await stat(join(folder, e.name))).mtimeMs });
      } catch {
        // Removed meanwhile.
      }
    }
  } catch {
    return [];
  }
  return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/**
 * Drops the definitions kept unfinished, the one left untouched longest
 * first, until at most `MAX_UNFINISHED` are kept; `keep` is never dropped.
 * One whose lock another operation holds is being changed, so it is passed
 * over. Gives the names dropped.
 */
export async function trimUnfinished(drafts: string, keep: string, most = MAX_UNFINISHED): Promise<string[]> {
  const all = await listUnfinished(drafts);
  const others = all.filter((e) => e.name !== keep).sort((a, b) => a.touched - b.touched || (a.name < b.name ? -1 : 1));
  let over = all.length - most;
  const dropped: string[] = [];
  for (const e of others) {
    if (over <= 0) break;
    const lock = await takeLock(lockPath(drafts, e.name), { waitMs: 0 });
    if (!lock.ok) continue;
    try {
      // Touched again meanwhile by another process is no longer the one left untouched longest.
      const now = await stat(unfinishedPath(drafts, e.name)).catch(() => undefined);
      if (now === undefined) {
        over--;
        continue;
      }
      if (now.mtimeMs !== e.touched) continue;
      if (await removeUnfinished(drafts, e.name)) {
        dropped.push(e.name);
        over--;
      }
    } finally {
      await lock.release();
    }
  }
  return dropped;
}

/**
 * Moves the definition kept unfinished under `from` to `to` without ever
 * writing over anything: a link that fails when `to` exists, then the old
 * name removed. On a file system without links it is renamed, once `to`
 * is seen to be free; the caller holds the locks of both names. False when
 * it could not be moved.
 */
export async function moveUnfinished(drafts: string, from: string, to: string): Promise<boolean> {
  if (!validName(from) || !validName(to)) return false;
  try {
    await link(unfinishedPath(drafts, from), unfinishedPath(drafts, to));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST' || (await entryKind(unfinishedPath(drafts, to))) !== 'missing') return false;
    try {
      await rename(unfinishedPath(drafts, from), unfinishedPath(drafts, to));
      return true;
    } catch {
      return false;
    }
  }
  try {
    await unlink(unfinishedPath(drafts, from));
  } catch {
    // Both names hold it now; the new one is what the result names, and the old one is set aside again next time.
  }
  return true;
}

/** The line that says which definitions kept unfinished were dropped to keep this one. */
export function droppedWords(dropped: readonly string[]): string | undefined {
  if (dropped.length === 0) return undefined;
  const names = dropped.map((n) => `"${terminalText(n, MAX_NAME)}"`).join(', ');
  return dropped.length === 1
    ? `At most ${MAX_UNFINISHED} unfinished definitions are kept, so ${names}, the one left untouched longest, was dropped.`
    : `At most ${MAX_UNFINISHED} unfinished definitions are kept, so ${names}, the ones left untouched longest, were dropped.`;
}
