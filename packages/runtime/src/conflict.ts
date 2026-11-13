/**
 * Conflict resolution for stored state with `user` or `shared` scope
 * (core section 7). A pure function of three versions of one entry: `base`
 * (what the writer last saw from storage), `ours` (what the writer wants to
 * store) and `theirs` (what storage holds now).
 */
import { deepEqual, define, hasOwn, isObject } from './util.ts';

export type ConflictPolicy = 'lastWrite' | 'merge' | 'reject';

export interface ConflictInput {
  policy: ConflictPolicy;
  base: unknown;
  ours: unknown;
  theirs: unknown;
  /** Element key field for list merges. */
  key?: string;
}

export type ConflictOutcome = { ok: true; value: unknown } | { ok: false; code: 'state.conflict'; message: string };

/**
 * Resolves a stale write.
 *
 * - `lastWrite`: ours wins.
 * - `reject`: the write fails with `state.conflict`, unless storage still
 *   holds a value equal to the base (nothing really changed underneath).
 * - `merge`: lists merge by element key (elements both sides changed take
 *   ours; elements only they changed or added are kept; elements we removed
 *   are removed unless they changed them), objects by field (fields we
 *   changed take ours, the rest take theirs). Anything else falls back to
 *   ours, which is what `lastWrite` would do.
 */
export function resolveConflict(input: ConflictInput): ConflictOutcome {
  const { policy, base, ours, theirs } = input;
  if (deepEqual(base, theirs)) return { ok: true, value: ours };
  switch (policy) {
    case 'reject':
      return { ok: false, code: 'state.conflict', message: 'the value changed since it was read; the write was rejected' };
    case 'merge':
      return { ok: true, value: merge(base, ours, theirs, input.key) };
    case 'lastWrite':
    default:
      return { ok: true, value: ours };
  }
}

function merge(base: unknown, ours: unknown, theirs: unknown, key: string | undefined): unknown {
  if (Array.isArray(ours) && Array.isArray(theirs) && key !== undefined) {
    return mergeLists(Array.isArray(base) ? base : [], ours, theirs, key);
  }
  if (isObject(ours) && isObject(theirs)) return mergeObjects(isObject(base) ? base : {}, ours, theirs);
  return ours;
}

function keyOf(element: unknown, key: string): string | undefined {
  if (!isObject(element) || !hasOwn(element, key)) return undefined;
  const k = element[key];
  return typeof k === 'string' || typeof k === 'number' || typeof k === 'boolean' ? JSON.stringify(k) : undefined;
}

function index(list: readonly unknown[], key: string): Map<string, unknown> {
  const out = new Map<string, unknown>();
  for (const el of list) {
    const k = keyOf(el, key);
    if (k !== undefined && !out.has(k)) out.set(k, el);
  }
  return out;
}

function mergeLists(base: readonly unknown[], ours: readonly unknown[], theirs: readonly unknown[], key: string): unknown[] {
  const b = index(base, key);
  const o = index(ours, key);
  const out: unknown[] = [];
  const placed = new Set<string>();
  for (const t of theirs) {
    const k = keyOf(t, key);
    if (k === undefined) {
      out.push(t);
      continue;
    }
    if (placed.has(k)) continue;
    placed.add(k);
    const inBase = b.has(k);
    const inOurs = o.has(k);
    if (inOurs) {
      const ourEl = o.get(k);
      const baseEl = b.get(k);
      const weChanged = !inBase || !deepEqual(ourEl, baseEl);
      if (!weChanged) out.push(t);
      else if (isObject(ourEl) && isObject(t) && inBase && isObject(baseEl)) out.push(mergeObjects(baseEl, ourEl, t));
      else out.push(ourEl);
    } else if (inBase) {
      // We removed it. Keep it only when they changed it since the base.
      if (!deepEqual(t, b.get(k))) out.push(t);
    } else {
      out.push(t);
    }
  }
  for (const el of ours) {
    const k = keyOf(el, key);
    if (k === undefined) {
      if (!out.some((t) => deepEqual(t, el))) out.push(el);
      continue;
    }
    if (placed.has(k)) continue;
    placed.add(k);
    // In ours but not theirs: new on our side, or removed by them.
    if (!b.has(k)) out.push(el);
    else if (!deepEqual(el, b.get(k))) out.push(el);
  }
  return out;
}

function mergeObjects(base: Record<string, unknown>, ours: Record<string, unknown>, theirs: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const keys = new Set([...Object.keys(theirs), ...Object.keys(ours), ...Object.keys(base)]);
  for (const k of keys) {
    const inOurs = hasOwn(ours, k);
    const inBase = hasOwn(base, k);
    const weChanged = inOurs !== inBase || (inOurs && !deepEqual(ours[k], base[k]));
    if (weChanged) {
      if (inOurs) define(out, k, ours[k]);
    } else if (hasOwn(theirs, k)) {
      define(out, k, theirs[k]);
    }
  }
  return out;
}
