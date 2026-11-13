// Code evaluated in every fresh sandbox context before the module.
//
// It deletes the globals that are not on the allowlist, takes the clock and
// randomness out of `Date` and `Math`, and returns helper functions to the
// host. The helpers close over intrinsics captured before any module code
// runs, so a module that tampers with globals or prototypes can only corrupt
// its own result, never the host's view of it: every helper returns a string,
// and the host parses result JSON itself.
//
// Helper results are tagged strings:
//   "O<json>"    the result, as JSON text
//   "F<detail>"  the module failed (code.failed)
//   "L<kind>"    a limit was hit inside the sandbox: memory, stack or output
//   "P"          a returned promise is pending; drain jobs, then call settle
//
// QuickJS spends about 85 microseconds per kilobyte compiling this text, and
// it is compiled for every run, so it is kept short.
//
// The serialiser is strict where JSON.stringify is lenient: it never calls
// toJSON, never drops a property, and rejects undefined, functions, symbols,
// BigInts, non-finite numbers, holes, cycles and any object whose prototype
// is not Object.prototype, null, or (for arrays) Array.prototype.

/**
 * Own properties of the sandbox global object after hardening, as
 * `String(key)`. Anything else a fresh engine context has is deleted before
 * module code runs.
 */
export const SANDBOX_GLOBALS: readonly string[] = Object.freeze([
  'AggregateError',
  'Array',
  'ArrayBuffer',
  'BigInt',
  'BigInt64Array',
  'BigUint64Array',
  'Boolean',
  'DataView',
  'Date',
  'Error',
  'EvalError',
  'Float32Array',
  'Float64Array',
  'Function',
  'Infinity',
  'Int16Array',
  'Int32Array',
  'Int8Array',
  'InternalError',
  'JSON',
  'Map',
  'Math',
  'NaN',
  'Number',
  'Object',
  'Promise',
  'Proxy',
  'RangeError',
  'ReferenceError',
  'Reflect',
  'RegExp',
  'Set',
  'String',
  'Symbol',
  'Symbol(Symbol.toStringTag)',
  'SyntaxError',
  'TypeError',
  'URIError',
  'Uint16Array',
  'Uint32Array',
  'Uint8Array',
  'Uint8ClampedArray',
  'WeakMap',
  'WeakSet',
  'decodeURI',
  'decodeURIComponent',
  'encodeURI',
  'encodeURIComponent',
  'escape',
  'eval',
  'globalThis',
  'isFinite',
  'isNaN',
  'parseFloat',
  'parseInt',
  'undefined',
  'unescape',
]);

/** Lists `String(key)` of every own property of a fresh context's global object. */
export const GLOBAL_KEYS_SOURCE = 'Reflect.ownKeys(globalThis).map(String)';

/**
 * Builds the prelude for an engine whose fresh contexts have the global keys
 * `engineGlobals` (as listed by GLOBAL_KEYS_SOURCE).
 */
export function preludeSource(engineGlobals: readonly string[]): string {
  const allowed = new Set(SANDBOX_GLOBALS);
  const remove = engineGlobals.filter((k) => !allowed.has(k));
  return `(() => {
'use strict';
const g = globalThis, O = Object, R = Reflect, OP = O.prototype, AP = Array.prototype, EP = Error.prototype,
 IEP = InternalError.prototype, SEP = SyntaxError.prototype, proto = O.getPrototypeOf, keys = O.keys,
 syms = O.getOwnPropertySymbols, gopd = O.getOwnPropertyDescriptor, dp = O.defineProperty, hasOwn = O.hasOwn,
 isEnum = OP.propertyIsEnumerable, apply = R.apply, isArray = Array.isArray, parse = JSON.parse, json = JSON.stringify,
 finite = Number.isFinite, str = String, slice = String.prototype.slice, fnStr = Function.prototype.toString,
 P = Promise, resolve = P.resolve, then = P.prototype.then, S = Set, has = S.prototype.has, add = S.prototype.add,
 del = S.prototype.delete, TE = TypeError, D = Date;

const SafeDate = function Date(...a) {
 if (new.target === undefined || a.length === 0) throw new TE('Date needs explicit arguments: this sandbox has no clock');
 return R.construct(D, a, new.target);
};
dp(SafeDate, 'prototype', { value: D.prototype, writable: false });
dp(SafeDate, 'length', { value: 7 });
dp(SafeDate, 'UTC', { value: D.UTC, writable: true, configurable: true });
dp(SafeDate, 'parse', { value: D.parse, writable: true, configurable: true });
dp(D.prototype, 'constructor', { value: SafeDate });
dp(g, 'Date', { value: SafeDate });
if (!R.deleteProperty(Math, 'random')) throw new TE('Math.random');
const remove = ${JSON.stringify(remove)};
for (const k of R.ownKeys(g)) if (remove.includes(str(k)) && !R.deleteProperty(g, k)) throw new TE(str(k));

const clip = (s) => (s.length > 500 ? apply(slice, s, [0, 500]) + '...' : s);
const limitTag = (e) => {
 try {
  if (e === null || typeof e !== 'object') return '';
  const p = proto(e), d = gopd(e, 'message');
  if ((p !== IEP && p !== SEP) || d === undefined || !hasOwn(d, 'value')) return '';
  return d.value === 'out of memory' ? 'Lmemory' : d.value === 'stack overflow' ? 'Lstack' : '';
 } catch (x) { return ''; }
};
const isError = (e) => { for (let p = proto(e), i = 0; p !== null && i < 1e4; p = proto(p), i++) if (p === EP) return true; return false; };
const describe = (e) => {
 try {
  if (e === null || (typeof e !== 'object' && typeof e !== 'function')) return 'FA value that is not an Error was thrown: ' + clip(str(e));
  if (!isError(e)) return 'FA value that is not an Error was thrown: ' + (typeof e === 'function' ? 'a function' : 'an object');
  const n = e.name, m = e.message, name = typeof n === 'string' && n !== '' ? n : 'Error', msg = m === undefined ? '' : str(m);
  return 'F' + clip(msg === '' ? name : name + ': ' + msg);
 } catch (x) { return limitTag(x) || 'FAn exception was thrown that could not be described'; }
};
const failure = (e) => limitTag(e) || describe(e);

const NOT_JSON = {}, TOO_LARGE = {};
let reason = '';
const serialize = (root, max) => {
 let out = '', depth = 0;
 const seen = new S(), path = O.create(null);
 const reject = (what) => {
  let s = '$';
  for (let i = 0; i < depth && s.length < 500; i++) s += typeof path[i] === 'number' ? '[' + path[i] + ']' : '.' + path[i];
  reason = clip(s) + ' is ' + what;
  throw NOT_JSON;
 };
 const w = (s) => { out += s; if (out.length > max) throw TOO_LARGE; };
 const visit = (v) => {
  const t = typeof v;
  if (t === 'string' || t === 'boolean') return w(json(v));
  if (t === 'number') return finite(v) ? w(json(v)) : reject('a non-finite number');
  if (t !== 'object') return reject(t === 'undefined' ? 'undefined' : t === 'bigint' ? 'a BigInt' : 'a ' + t);
  if (v === null) return w('null');
  if (apply(has, seen, [v])) reject('part of a cycle');
  const p = proto(v), arr = isArray(v);
  if (arr ? p !== AP : p !== OP && p !== null) reject('not plain data (an object with another prototype)');
  apply(add, seen, [v]);
  if (arr) {
   w('[');
   for (let i = 0, n = v.length; i < n; i++) {
    if (i > 0) w(',');
    path[depth++] = i;
    if (!hasOwn(v, i)) reject('a hole in an array');
    visit(v[i]);
    depth--;
   }
   w(']');
  } else {
   const s = syms(v);
   for (let i = 0; i < s.length; i++) if (apply(isEnum, v, [s[i]])) reject('an object with a symbol-keyed property');
   const k = keys(v);
   w('{');
   for (let i = 0; i < k.length; i++) {
    if (i > 0) w(',');
    w(json(k[i]) + ':');
    path[depth++] = k[i];
    visit(v[k[i]]);
    depth--;
   }
   w('}');
  }
  apply(del, seen, [v]);
 };
 visit(root);
 return out;
};
const result = (v, max) => {
 try { return 'O' + serialize(v, max); }
 catch (e) { return e === NOT_JSON ? 'FThe result is not JSON data: ' + reason : e === TOO_LARGE ? 'Loutput' : failure(e); }
};

let settled = null, awaited = false;
return {
 prepare(ns) {
  try {
   if (!hasOwn(ns, 'default')) return 'FThe module has no default export';
   const f = ns.default;
   if (typeof f !== 'function') return 'FThe default export is not a function (it is ' + (f === null ? 'null' : typeof f) + ')';
   let src = '';
   try { src = apply(fnStr, f, []); } catch (x) {}
   if (apply(slice, src, [0, 5]) === 'class') return 'FThe default export is a class, not a function';
   return f;
  } catch (e) { return failure(e); }
 },
 invoke(f, input, max) {
  let v, t;
  try { v = apply(f, undefined, [parse(input)]); } catch (e) { return failure(e); }
  try { if (v !== null && (typeof v === 'object' || typeof v === 'function')) t = v.then; } catch (e) { return failure(e); }
  if (typeof t !== 'function') return result(v, max);
  if (awaited) return 'FThe result was awaited twice';
  awaited = true;
  try { apply(then, apply(resolve, P, [v]), [(x) => { settled = { ok: true, v: x }; }, (x) => { settled = { ok: false, v: x }; }]); }
  catch (e) { return failure(e); }
  return 'P';
 },
 settle(max) {
  return settled === null ? 'FThe returned promise did not settle' : settled.ok ? result(settled.v, max) : failure(settled.v);
 },
 failure,
};
})()`;
}
