/**
 * Definition history: a sidecar document (`*.oad.history.json`) holding the
 * ordered list of patches that produced a definition, each with who made it,
 * who agreed to it, why, and the digest of the document after it.
 */
import { definitionDigest as digest } from './assets.ts';
import { PatchError, applyPatch, deepEqualJson, diff, invertPatch } from './patch.ts';
import type { PatchOperation } from './patch.ts';

export interface HistoryAuthor {
  kind: 'person' | 'agent';
  id: string;
}

/** The person who agreed to a change. */
export interface HistoryApprover {
  kind: 'person';
  id: string;
}

export interface HistoryEntry {
  version: string;
  at: string;
  by: HistoryAuthor;
  /**
   * Who agreed to the change. A tool that applies a change which widens what
   * the app may do (a new or broader grant request, a new capability, code
   * module or network origin) should record it.
   */
  approvedBy?: HistoryApprover;
  intent: string;
  patch: PatchOperation[];
  digest: string;
}

export interface History {
  oadHistory: '0.2';
  id: string;
  base?: { version: string; digest: string };
  entries: HistoryEntry[];
}

/**
 * Raised by `appendHistory` and `undoLast`. `code` is one of
 * `history.invalid`, `history.empty`, `history.baseMissing`,
 * `history.baseMismatch`, `history.headMismatch`, `history.patchFailed` and
 * `history.digestMismatch`.
 */
export class HistoryError extends Error {
  code: string;
  /** Entry index the error concerns, or -1. */
  index: number;

  constructor(code: string, message: string, index = -1) {
    super(message);
    this.name = 'HistoryError';
    this.code = code;
    this.index = index;
  }
}

export interface ReplayResult {
  ok: boolean;
  /** The rebuilt document, present when `ok` is true. */
  document?: unknown;
  errors: { index: number; code: string; message: string }[];
}

function isObj(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function isApprover(v: unknown): v is HistoryApprover {
  return isObj(v) && v['kind'] === 'person' && typeof v['id'] === 'string' && v['id'] !== '';
}

/** The current time as a canonical UTC datetime: `YYYY-MM-DDTHH:MM:SSZ`, with `.mmm` only when non-zero. */
function nowUtc(): string {
  return new Date().toISOString().replace('.000Z', 'Z');
}

/** A new, empty history for the definition `id`, optionally starting from a known base document. */
export function createHistory(id: string, base?: { version: string; digest: string }): History {
  const h: History = { oadHistory: '0.2', id, entries: [] };
  if (base !== undefined) h.base = { version: base.version, digest: base.digest };
  return h;
}

function structureError(history: unknown): string | undefined {
  if (!isObj(history)) return 'a history must be an object';
  if (history['oadHistory'] !== '0.2') return 'oadHistory must be "0.2"';
  if (typeof history['id'] !== 'string') return 'id must be a string';
  const base = history['base'];
  if (base !== undefined && (!isObj(base) || typeof base['digest'] !== 'string' || typeof base['version'] !== 'string')) {
    return 'base must be { version, digest }';
  }
  const entries = history['entries'];
  if (!Array.isArray(entries)) return 'entries must be an array';
  for (let i = 0; i < entries.length; i++) {
    const e: unknown = entries[i];
    if (!isObj(e) || !Array.isArray(e['patch']) || typeof e['digest'] !== 'string') {
      return `entry ${i} must have a patch array and a digest`;
    }
    const approvedBy = e['approvedBy'];
    if (approvedBy !== undefined && !isApprover(approvedBy)) return `entry ${i} has an approvedBy that is not { kind: "person", id }`;
  }
  return undefined;
}

/**
 * Rebuilds the document a history describes and verifies every digest.
 * Without `history.base` it starts from the empty object; with it, `base`
 * must be supplied and must have the digest `history.base.digest`. `count`
 * limits replay to the first entries. Never throws.
 */
async function replay(history: History, base: unknown, count: number): Promise<ReplayResult> {
  const errors: ReplayResult['errors'] = [];
  try {
    const problem = structureError(history);
    if (problem !== undefined) return { ok: false, errors: [{ index: -1, code: 'history.invalid', message: problem }] };
    let doc: unknown;
    if (history.base !== undefined) {
      if (base === undefined) {
        return { ok: false, errors: [{ index: -1, code: 'history.baseMissing', message: 'the history starts from a base document, which was not supplied' }] };
      }
      if ((await digest(base)) !== history.base.digest) {
        return { ok: false, errors: [{ index: -1, code: 'history.baseMismatch', message: 'the supplied base document does not match the base digest' }] };
      }
      doc = base;
    } else {
      if (base !== undefined && !deepEqualJson(base, {})) {
        return { ok: false, errors: [{ index: -1, code: 'history.baseMismatch', message: 'the history has no base, so it starts from the empty object' }] };
      }
      doc = {};
    }
    for (let i = 0; i < count; i++) {
      const entry = history.entries[i]!;
      try {
        doc = applyPatch(doc, entry.patch);
      } catch (e) {
        const message = e instanceof PatchError ? e.message : 'the patch could not be applied';
        errors.push({ index: i, code: 'history.patchFailed', message });
        return { ok: false, errors };
      }
      if ((await digest(doc)) !== entry.digest) {
        errors.push({ index: i, code: 'history.digestMismatch', message: `the document after entry ${i} does not match its digest` });
        return { ok: false, errors };
      }
    }
    return { ok: true, document: doc, errors };
  } catch (e) {
    errors.push({ index: -1, code: 'history.invalid', message: e instanceof Error ? e.message : 'the history could not be replayed' });
    return { ok: false, errors };
  }
}

/** Rebuilds the document a history describes, verifying every digest. Never throws. */
export function replayHistory(history: History, base?: unknown): Promise<ReplayResult> {
  const count = isObj(history) && Array.isArray(history['entries']) ? (history['entries'] as unknown[]).length : 0;
  return replay(history, base, count);
}

async function headDigest(history: History): Promise<string> {
  const last = history.entries[history.entries.length - 1];
  if (last !== undefined) return last.digest;
  if (history.base !== undefined) return history.base.digest;
  return digest({});
}

/**
 * Returns a new history with one more entry recording the change from
 * `before` to `after`. `before` must be the document the history currently
 * ends at (its last entry, its base, or the empty object for a new history
 * without a base). The entry's version is `meta.version`, or `after.version`
 * when that is a string. Throws `HistoryError` (`history.invalid` or
 * `history.headMismatch`) and rejects with `CanonicalizationError` for
 * values that are not JSON.
 */
export async function appendHistory(
  history: History,
  before: unknown,
  after: unknown,
  meta: { by: HistoryAuthor; intent: string; at?: string; version?: string; approvedBy?: HistoryApprover },
): Promise<History> {
  const problem = structureError(history);
  if (problem !== undefined) throw new HistoryError('history.invalid', problem);
  if (!isObj(meta) || !isObj(meta.by) || typeof meta.intent !== 'string') {
    throw new HistoryError('history.invalid', 'meta must have by and intent');
  }
  if (meta.approvedBy !== undefined && !isApprover(meta.approvedBy)) {
    throw new HistoryError('history.invalid', 'approvedBy must be { kind: "person", id }: only a person agrees to a change');
  }
  const version = meta.version ?? (isObj(after) && typeof after['version'] === 'string' ? after['version'] : undefined);
  if (version === undefined) throw new HistoryError('history.invalid', 'no version: pass meta.version or give the document a version');
  if ((await digest(before)) !== (await headDigest(history))) {
    throw new HistoryError('history.headMismatch', 'the document before the change is not the one the history ends at');
  }
  const entry: HistoryEntry = {
    version,
    at: meta.at ?? nowUtc(),
    by: { kind: meta.by.kind, id: meta.by.id },
    intent: meta.intent,
    patch: diff(before, after),
    digest: await digest(after),
  };
  if (meta.approvedBy !== undefined) entry.approvedBy = { kind: 'person', id: meta.approvedBy.id };
  return { ...history, entries: [...history.entries, entry] };
}

/**
 * Undoes the last entry. `current` must be the document the history ends at.
 * The previous document is rebuilt by replay (supply `base` when the history
 * has one), and the result also carries the inverse patch that turns
 * `current` back into it. Throws `HistoryError` with `history.empty` when
 * there is nothing to undo, `history.digestMismatch` when `current` is not
 * the document the history ends at, or the replay error's code.
 */
export async function undoLast(
  history: History,
  current: unknown,
  base?: unknown,
): Promise<{ history: History; document: unknown; inverse: PatchOperation[] }> {
  const problem = structureError(history);
  if (problem !== undefined) throw new HistoryError('history.invalid', problem);
  const n = history.entries.length;
  if (n === 0) throw new HistoryError('history.empty', 'the history has no entries to undo');
  const last = history.entries[n - 1]!;
  let currentDigest: string;
  try {
    currentDigest = await digest(current);
  } catch {
    throw new HistoryError('history.digestMismatch', 'the current document is not JSON', n - 1);
  }
  if (currentDigest !== last.digest) {
    throw new HistoryError('history.digestMismatch', 'the current document is not the one the history ends at', n - 1);
  }
  const previous = await replay(history, base, n - 1);
  if (!previous.ok) {
    const err = previous.errors[0]!;
    throw new HistoryError(err.code, err.message, err.index);
  }
  let inverse: PatchOperation[];
  let document: unknown;
  try {
    inverse = invertPatch(previous.document, last.patch);
    document = applyPatch(current, inverse);
  } catch (e) {
    throw new HistoryError('history.patchFailed', e instanceof Error ? e.message : 'the last patch could not be inverted', n - 1);
  }
  return { history: { ...history, entries: history.entries.slice(0, -1) }, document, inverse };
}
