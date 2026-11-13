// Host-side handling of the data that crosses the sandbox boundary.

import { CodeError, limitError } from './errors.ts';

/** Number of bytes `text` occupies when encoded as UTF-8. */
export function utf8Length(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80) bytes += 1;
    else if (c < 0x800) bytes += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i++;
      } else {
        bytes += 3;
      }
    } else bytes += 3;
  }
  return bytes;
}

/** True when `text` is at most `maxBytes` bytes of UTF-8, without always scanning it. */
export function fitsUtf8(text: string, maxBytes: number): boolean {
  if (text.length > maxBytes) return false;
  if (text.length * 3 <= maxBytes) return true;
  return utf8Length(text) <= maxBytes;
}

function isPlainObject(value: object): boolean {
  const proto: unknown = Object.getPrototypeOf(value);
  // A prototype whose own prototype is null is a root prototype: this realm's
  // Object.prototype, another realm's, or null itself. Class instances,
  // Maps, Dates and the like have longer chains and are rejected.
  return proto === null || Object.getPrototypeOf(proto) === null;
}

function notJson(path: string, what: string): CodeError {
  return new CodeError('code.failed', 'The code module input is not JSON data', `${path} is ${what}`);
}

/**
 * Deepest input nesting accepted. QuickJS parses JSON recursively without
 * checking its own stack limit, so without a fixed cap the depth at which
 * input fails would depend on the host's stack.
 */
export const MAX_INPUT_DEPTH = 1000;

interface Frame {
  node: object;
  /** Key under which `node` sits in its parent. */
  key: string | number;
  /** Own enumerable keys, for objects; null for arrays. */
  keys: string[] | null;
  length: number;
  next: number;
}

/**
 * Checks that `root` is JSON data. Iterative, so that how deeply the input is
 * nested does not depend on how much of the host's stack is in use.
 */
function check(root: unknown): void {
  const stack: Frame[] = [];
  const ancestors = new Set<object>();
  const pathTo = (key?: string | number): string => {
    let s = '$';
    for (let i = 1; i < stack.length; i++) s += segment(stack[i]!.key);
    if (key !== undefined) s += segment(key);
    return s.length > 200 ? `${s.slice(0, 200)}...` : s;
  };
  const segment = (key: string | number): string => (typeof key === 'number' ? `[${key}]` : `.${key}`);

  const visit = (value: unknown, key: string | number | undefined): void => {
    switch (typeof value) {
      case 'string':
      case 'boolean':
        return;
      case 'number':
        if (!Number.isFinite(value)) throw notJson(pathTo(key), 'a non-finite number');
        return;
      case 'object':
        break;
      default:
        throw notJson(pathTo(key), typeof value === 'undefined' ? 'undefined' : `a ${typeof value}`);
    }
    if (value === null) return;
    if (ancestors.has(value)) throw notJson(pathTo(key), 'part of a cycle');
    const isArray = Array.isArray(value);
    if (!isArray && !isPlainObject(value)) throw notJson(pathTo(key), 'an object that is not a plain object');
    if (stack.length >= MAX_INPUT_DEPTH) {
      throw limitError('input', `The input is nested more than ${MAX_INPUT_DEPTH} levels deep`);
    }
    const keys = isArray ? null : Object.keys(value);
    ancestors.add(value);
    stack.push({ node: value, key: key ?? '', keys, length: keys ? keys.length : (value as unknown[]).length, next: 0 });
  };

  visit(root, undefined);
  while (stack.length > 0) {
    const top = stack[stack.length - 1]!;
    if (top.next === top.length) {
      ancestors.delete(top.node);
      stack.pop();
      continue;
    }
    const i = top.next++;
    if (top.keys) {
      const k = top.keys[i]!;
      visit((top.node as Record<string, unknown>)[k], k);
    } else {
      if (!Object.hasOwn(top.node, i)) throw notJson(pathTo(i), 'a hole in an array');
      visit((top.node as unknown[])[i], i);
    }
  }
}

/**
 * Checks that `input` is JSON data and returns it as JSON text no longer than
 * `maxBytes` bytes. Throws CodeError.
 */
export function encodeInput(input: unknown, maxBytes: number): string {
  let text: string;
  try {
    check(input);
    text = JSON.stringify(input);
  } catch (e) {
    if (e instanceof CodeError) throw e;
    throw new CodeError('code.failed', 'The code module input is not JSON data');
  }
  if (!fitsUtf8(text, maxBytes)) {
    throw limitError('input', `The input exceeds ${maxBytes} bytes of JSON text`);
  }
  return text;
}
