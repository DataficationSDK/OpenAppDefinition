/**
 * Paths name writable locations, such as `state.form.amount`. In 0.1 a path is
 * one or more dotted names with no whitespace, indexes or expressions.
 */
import { ExprEvalError, ExprSyntaxError } from './errors.ts';
import { RESERVED_WORDS } from './parser.ts';
import { defineEntry, describeKind, getOwn, isMap } from './values.ts';
import type { MapValue } from './values.ts';

const SEGMENT = /^[A-Za-z_$][A-Za-z0-9_]*$/;

/** Splits a path into its names. Throws `ExprSyntaxError` if it is malformed. */
export function parsePath(source: string): string[] {
  if (typeof source !== 'string' || source === '') throw new ExprSyntaxError('a path must be a non-empty string', 0);
  const segments = source.split('.');
  let pos = 0;
  segments.forEach((seg, i) => {
    if (!SEGMENT.test(seg)) {
      throw new ExprSyntaxError(
        seg === '' ? 'empty name in path' : `invalid name ${JSON.stringify(seg)} in path; paths are dotted names`,
        pos,
      );
    }
    if (i === 0 && RESERVED_WORDS.has(seg)) throw new ExprSyntaxError(`'${seg}' cannot start a path`, pos);
    pos += seg.length + 1;
  });
  return segments;
}

/** Reads the value at a path. Returns `undefined` if any step is absent or not a map. */
export function getPath(root: unknown, path: string[]): unknown {
  let cur: unknown = root;
  for (const seg of path) {
    if (!isMap(cur)) return undefined;
    cur = getOwn(cur, seg);
    if (cur === undefined) return undefined;
  }
  return cur;
}

/**
 * Returns a copy of `root` with `value` written at `path`. Only the maps along
 * the path are copied; everything else is shared. Missing or null
 * intermediate steps become empty maps. Throws `ExprEvalError` (subcode
 * `type`) if a step is neither a map, null nor absent.
 */
export function setPath<T>(root: T, path: string[], value: unknown): T {
  return setAt(root, path, 0, value) as T;
}

function setAt(node: unknown, path: string[], i: number, value: unknown): unknown {
  if (i === path.length) return value;
  const key = path[i] as string;
  let base: MapValue;
  if (node === undefined || node === null) base = {};
  else if (isMap(node)) base = node;
  else {
    throw new ExprEvalError('type', `cannot write '${path.slice(0, i + 1).join('.')}': '${path.slice(0, i).join('.') || 'root'}' is a ${describeKind(node)}`, 0);
  }
  const copy: MapValue = {};
  for (const k of Object.keys(base)) defineEntry(copy, k, base[k]);
  defineEntry(copy, key, setAt(getOwn(base, key), path, i + 1, value));
  return copy;
}
