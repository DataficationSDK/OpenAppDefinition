/**
 * The history of a draft: reading it with its bounds, telling whether it
 * matches the definition file by digests alone, recording a change made
 * outside the tools, and rolling it over when it would grow past its bounds.
 */
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { digest, withoutIncluded } from '@openappdefinition/core';
import type { History, HistoryAuthor, HistoryEntry } from '@openappdefinition/core';
import { DraftFileError, indentedExtra, readJsonBounded } from './drafts-files.ts';
import { DEFAULT_SIZES, limitWords } from './sizes.ts';

/** Entries a history holds at most, and the largest history file at the default limit of a definition, in bytes (see `SizeBounds.historyBytes`). */
export const MAX_HISTORY_ENTRIES = 200;
export const MAX_HISTORY_BYTES = DEFAULT_SIZES.historyBytes;
/** Histories moved aside by a roll-over that a draft keeps, at most. */
export const MAX_ROLLED_OVER = 5;

export const HISTORY_FILE = 'app.oad.history.json';
export const BASE_FILE = 'app.oad.base.json';
const ROLLED_PREFIX = 'app.oad.history.rolled-over-';
const UNREADABLE_PREFIX = 'app.oad.history.unreadable-';

/** The intents of the first entry of a history the tools started again from the file as it stood: it had none, or it could not be read. */
export const STARTED_INTENT = 'Started the history from the file as it stood, which had none';
export const RESTARTED_INTENT = 'Started the history again from the file as it stood, because the earlier one could not be read; it is kept beside it';

/**
 * The intent of the entry recorded when the file differs from the end of its
 * history: it was changed outside these tools, or a change of theirs was not
 * finished. The entry says only that, and names who made the change nowhere.
 */
export const OUTSIDE_INTENT = 'The file differed from the end of its history, and these tools recorded the difference so that the history is whole. Who made it is not known: it was changed outside these tools, or by a change that was not finished';

/** The author of an entry the tools record of their own accord, such as the difference between the file and its history. */
export const TOOLS_AUTHOR: HistoryAuthor = { kind: 'agent', id: 'authoring-tools' };

/** Operations a history of the tools holds. A history with others was not written by them and is not replayed. */
const REPLAYED_OPS = new Set(['add', 'remove', 'replace', 'test']);

export type ReadHistory =
  | { state: 'ok'; history: History; bytes: number }
  | { state: 'missing' }
  | { state: 'unreadable'; why: string };

function isObj(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** Why `value` is not a history the tools can keep using, or undefined when it is one. */
function historyProblem(value: unknown, id: unknown): string | undefined {
  if (!isObj(value)) return 'it is not an object';
  if (value['oadHistory'] !== '0.2') return 'it is not a history of version 0.2';
  if (typeof value['id'] !== 'string') return 'it names no app id';
  if (value['id'] !== id) return 'it belongs to an app with another id';
  const base = value['base'];
  if (base !== undefined && (!isObj(base) || typeof base['digest'] !== 'string' || typeof base['version'] !== 'string')) return 'its base is not { version, digest }';
  const entries = value['entries'];
  if (!Array.isArray(entries)) return 'it has no list of entries';
  if (entries.length > MAX_HISTORY_ENTRIES) return `it holds ${entries.length} entries, more than the ${MAX_HISTORY_ENTRIES} the tools keep`;
  for (let i = 0; i < entries.length; i++) {
    const e: unknown = entries[i];
    if (!isObj(e) || typeof e['digest'] !== 'string' || typeof e['version'] !== 'string' || typeof e['intent'] !== 'string' || !Array.isArray(e['patch'])) return `entry ${i} is not a history entry`;
    const by = e['by'];
    if (!isObj(by) || (by['kind'] !== 'person' && by['kind'] !== 'agent') || typeof by['id'] !== 'string') return `entry ${i} names no author`;
    const approvedBy = e['approvedBy'];
    if (approvedBy !== undefined && (!isObj(approvedBy) || approvedBy['kind'] !== 'person' || typeof approvedBy['id'] !== 'string' || approvedBy['id'] === '')) return `entry ${i} has an approvedBy that is not a person`;
    for (const op of e['patch'] as unknown[]) {
      if (!isObj(op) || typeof op['op'] !== 'string' || !REPLAYED_OPS.has(op['op'])) return `entry ${i} holds an operation the tools do not write (only add, remove, replace and test are replayed)`;
    }
  }
  return undefined;
}

/** Reads a draft's history; one that is too large, not JSON or not of the tools' shape is unreadable. */
export async function readHistory(folder: string, id: unknown, maxBytes = MAX_HISTORY_BYTES): Promise<ReadHistory> {
  let read;
  try {
    read = await readJsonBounded(join(folder, HISTORY_FILE), maxBytes, `The history ${HISTORY_FILE}`);
  } catch (e) {
    const why = e instanceof DraftFileError ? e.code : 'unreadable';
    const words: Record<string, string> = { link: 'it is a symbolic link', 'not-file': 'it is not a file', 'too-large': `it is larger than the ${limitWords(maxBytes)} a history holds`, unreadable: 'it could not be read', 'not-json': 'it is not valid JSON' };
    return { state: 'unreadable', why: words[why] ?? 'it could not be read' };
  }
  if (read === undefined) return { state: 'missing' };
  const problem = historyProblem(read.value, id);
  if (problem !== undefined) return { state: 'unreadable', why: problem };
  return { state: 'ok', history: read.value as History, bytes: Buffer.byteLength(read.text, 'utf8') };
}

/** The digest of the document the history ends at. */
export async function headDigest(history: History): Promise<string> {
  const last = history.entries[history.entries.length - 1];
  if (last !== undefined) return last.digest;
  if (history.base !== undefined) return history.base.digest;
  return digest({});
}

/** The current time as a UTC datetime ending in `Z`, with milliseconds only when they are not zero. */
export function nowUtc(now: Date = new Date()): string {
  return now.toISOString().replace('.000Z', 'Z');
}

/** An entry whose patch replaces the whole document with `document`. */
export async function wholeEntry(document: Record<string, unknown>, by: HistoryAuthor, intent: string, at: string, root: 'add' | 'replace'): Promise<HistoryEntry> {
  // No entry holds a copy the file carries: the definition is recorded without `included`, which its digest leaves out too.
  document = withoutIncluded(document);
  return {
    version: typeof document['version'] === 'string' ? document['version'] : '',
    at,
    by: { kind: by.kind, id: by.id },
    intent,
    patch: [{ op: root, path: '', value: document }],
    digest: await digest(document),
  };
}

/** The size in bytes a history has as compact JSON, which bounds the file the tools write. */
export function historyBytes(history: History): number {
  return Buffer.byteLength(JSON.stringify(history), 'utf8');
}

/** Whether a history is within its bounds: its entries and its size as compact JSON. */
export function historyFits(history: History, maxBytes = MAX_HISTORY_BYTES): boolean {
  return history.entries.length <= MAX_HISTORY_ENTRIES && historyBytes(history) <= maxBytes;
}

/** The text of a history file as the tools write it, or undefined when it would be larger than the bound: such a history is never written. */
export function historyText(history: History, maxBytes = MAX_HISTORY_BYTES): string | undefined {
  if (history.entries.length > MAX_HISTORY_ENTRIES) return undefined;
  const compact = `${JSON.stringify(history)}\n`;
  const bytes = Buffer.byteLength(compact, 'utf8');
  if (bytes > maxBytes) return undefined;
  // The indented text is built only when it is known to fit.
  return bytes + indentedExtra(history, maxBytes - bytes) <= maxBytes ? `${JSON.stringify(history, null, 2)}\n` : compact;
}

/** How deep core's diff writes pointers: a value that differs further down is replaced at that depth. */
const DIFF_DEPTH = 64;

/** The length of a key as a reference token of a JSON pointer, where `~` and `/` take two characters each. */
function escapedLength(key: string): number {
  let n = key.length;
  for (let i = 0; i < key.length; i++) {
    const c = key.charCodeAt(i);
    if (c === 126 || c === 47) n++;
  }
  return n;
}

/**
 * The most a diff of `a` and `b` could write as JSON pointers, in
 * characters: for every part of either, down to the depth the diff goes,
 * the length of its pointer, built from its parent's (the parent's length,
 * one for the slash, and the escaped key). Core's diff writes the pointer of
 * each part it visits, adds, removes or replaces, escaping every key above
 * it again, so its work and its output grow with this sum and not with the
 * size of the documents alone. The walk stops as soon as the sum passes
 * `limit` and then gives Infinity; its own steps are one for each part.
 */
export function diffPointerWork(a: unknown, b: unknown, limit: number): number {
  let sum = 0;
  const stack: [unknown, number, number][] = [[a, 0, 0], [b, 0, 0]];
  while (stack.length > 0) {
    const [v, length, depth] = stack.pop()!;
    if (depth >= DIFF_DEPTH || v === null || typeof v !== 'object') continue;
    if (Array.isArray(v)) {
      for (let i = 0; i < v.length; i++) {
        const own = length + 1 + String(i).length;
        sum += own;
        if (sum > limit) return Infinity;
        stack.push([v[i], own, depth + 1]);
      }
    } else {
      for (const k of Object.keys(v)) {
        const own = length + 1 + escapedLength(k);
        sum += own;
        if (sum > limit) return Infinity;
        stack.push([(v as Record<string, unknown>)[k], own, depth + 1]);
      }
    }
  }
  return sum;
}

/** A time stamp for a file name, sortable and free of characters a file system treats specially. */
function stamp(now: Date): string {
  return now.toISOString().replace(/[:.]/g, '-');
}

/** The time a stamp names, in milliseconds, or undefined when it is not one `stamp` writes. */
function stampTime(text: string): number | undefined {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/.exec(text);
  if (m === null) return undefined;
  const ms = Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`);
  return Number.isFinite(ms) ? ms : undefined;
}

/**
 * A name for a history moved aside, which says why, and which no file of
 * the folder holds yet. Its time is the clock's, or one millisecond after
 * the latest time a history set aside for the same reason is named by, when
 * that is later: names then sort in the order the histories were set aside,
 * also when the clock was set back between two of them.
 */
export async function asideName(folder: string, why: 'rolled-over' | 'unreadable', now: Date): Promise<string> {
  const prefix = why === 'rolled-over' ? ROLLED_PREFIX : UNREADABLE_PREFIX;
  const all = await readdir(folder).catch(() => [] as string[]);
  const names = new Set(all);
  let at = now.getTime();
  for (const n of all) {
    if (!n.startsWith(prefix)) continue;
    const t = stampTime(/^(.*?)(?:-[0-9]+)?\.json$/.exec(n.slice(prefix.length))?.[1] ?? '');
    if (t !== undefined && t >= at) at = t + 1;
  }
  const first = `${prefix}${stamp(new Date(Math.min(at, 8.64e15)))}`;
  let name = `${first}.json`;
  for (let n = 2; names.has(name); n++) name = `${first}-${n}.json`;
  return name;
}

/**
 * The histories moved aside in a draft folder for one reason, oldest first:
 * by the time in the name, then by the number `asideName` adds to a second
 * name of the same time. Since `asideName` never names one before the
 * latest, this is the order they were set aside in.
 */
export async function setAside(folder: string, why: 'rolled-over' | 'unreadable'): Promise<string[]> {
  const prefix = why === 'rolled-over' ? ROLLED_PREFIX : UNREADABLE_PREFIX;
  const names = await readdir(folder).catch(() => [] as string[]);
  const order = (n: string): [string, number] => {
    const m = /^(.*?)(?:-([0-9]+))?\.json$/.exec(n.slice(prefix.length))!;
    return [m[1]!, m[2] === undefined ? 1 : Number(m[2])];
  };
  return names
    .filter((n) => n.startsWith(prefix) && n.endsWith('.json'))
    .map((n) => [n, ...order(n)] as const)
    .sort((a, b) => (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : a[2] - b[2]))
    .map((e) => e[0]);
}
