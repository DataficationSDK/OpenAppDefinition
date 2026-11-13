/**
 * Semantic versions (semver 2.0.0) and the version range subset that
 * definitions use in `uses`: exact versions, comparators, space-separated
 * comparator sets, caret and tilde ranges, `x` and `*` wildcards with partial
 * versions, hyphen ranges, and `||` alternatives. Range semantics follow the
 * conventional (node-semver) reading of each form.
 */

export interface SemVer {
  major: number;
  minor: number;
  patch: number;
  prerelease: (string | number)[];
  build: string[];
  raw: string;
}

const MAX_VERSION_LENGTH = 256;
const MAX_RANGE_LENGTH = 1024;

const NUM = '0|[1-9][0-9]*';
const PRE_ID = '0|[1-9][0-9]*|[0-9]*[a-zA-Z-][0-9a-zA-Z-]*';
const VERSION_RE = new RegExp(
  `^(${NUM})\\.(${NUM})\\.(${NUM})(?:-((?:${PRE_ID})(?:\\.(?:${PRE_ID}))*))?(?:\\+([0-9a-zA-Z-]+(?:\\.[0-9a-zA-Z-]+)*))?$`,
);

function toSafeInt(text: string): number | undefined {
  const n = Number(text);
  return Number.isSafeInteger(n) ? n : undefined;
}

/** Parses a strict semver 2.0.0 version. Returns `undefined` for anything else. */
export function parseVersion(v: string): SemVer | undefined {
  if (typeof v !== 'string' || v.length > MAX_VERSION_LENGTH) return undefined;
  const m = VERSION_RE.exec(v);
  if (m === null) return undefined;
  const major = toSafeInt(m[1]!);
  const minor = toSafeInt(m[2]!);
  const patch = toSafeInt(m[3]!);
  if (major === undefined || minor === undefined || patch === undefined) return undefined;
  const prerelease: (string | number)[] = [];
  if (m[4] !== undefined) {
    for (const id of m[4].split('.')) {
      if (/^[0-9]+$/.test(id)) {
        const n = toSafeInt(id);
        if (n === undefined) return undefined;
        prerelease.push(n);
      } else {
        prerelease.push(id);
      }
    }
  }
  const build = m[5] !== undefined ? m[5].split('.') : [];
  return { major, minor, patch, prerelease, build, raw: v };
}

function make(major: number, minor: number, patch: number, prerelease: (string | number)[] = []): SemVer {
  const pre = prerelease.length > 0 ? `-${prerelease.join('.')}` : '';
  return { major, minor, patch, prerelease, build: [], raw: `${major}.${minor}.${patch}${pre}` };
}

function compareIdentifiers(a: string | number, b: string | number): number {
  if (typeof a === 'number' && typeof b === 'number') return a < b ? -1 : a > b ? 1 : 0;
  if (typeof a === 'number') return -1;
  if (typeof b === 'number') return 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareParsed(a: SemVer, b: SemVer): number {
  if (a.major !== b.major) return a.major < b.major ? -1 : 1;
  if (a.minor !== b.minor) return a.minor < b.minor ? -1 : 1;
  if (a.patch !== b.patch) return a.patch < b.patch ? -1 : 1;
  const ap = a.prerelease;
  const bp = b.prerelease;
  if (ap.length === 0 && bp.length === 0) return 0;
  if (ap.length === 0) return 1;
  if (bp.length === 0) return -1;
  const n = Math.min(ap.length, bp.length);
  for (let i = 0; i < n; i++) {
    const c = compareIdentifiers(ap[i]!, bp[i]!);
    if (c !== 0) return c;
  }
  return ap.length === bp.length ? 0 : ap.length < bp.length ? -1 : 1;
}

function coerce(v: string | SemVer): SemVer {
  if (typeof v === 'string') {
    const parsed = parseVersion(v);
    if (parsed === undefined) throw new TypeError(`not a semantic version: ${JSON.stringify(v.slice(0, 80))}`);
    return parsed;
  }
  if (v === null || typeof v !== 'object') throw new TypeError('not a semantic version');
  return v;
}

/**
 * Compares two versions by semver precedence: -1, 0 or 1. Build metadata is
 * ignored. Throws `TypeError` when a string argument is not a valid version.
 */
export function compareVersions(a: string | SemVer, b: string | SemVer): number {
  return compareParsed(coerce(a), coerce(b));
}

// Ranges

type Op = '<' | '<=' | '>' | '>=' | '=';

interface Comparator {
  op: Op;
  v: SemVer;
}

/** A comparator set; an empty set matches every version (subject to the prerelease rule). */
type ComparatorSet = Comparator[];

/** A partial version: undefined components are wildcards. */
interface Partial {
  major?: number;
  minor?: number;
  patch?: number;
  prerelease: (string | number)[];
}

const PART = '(?:0|[1-9][0-9]*|[xX*])';
const PARTIAL_RE = new RegExp(
  `^(${PART})(?:\\.(${PART})(?:\\.(${PART})(?:-([0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*))?(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?)?)?$`,
);

function parsePartial(text: string): Partial | undefined {
  const m = PARTIAL_RE.exec(text);
  if (m === null) return undefined;
  const out: Partial = { prerelease: [] };
  const parts = [m[1], m[2], m[3]];
  let wild = false;
  const nums: (number | undefined)[] = [];
  for (const p of parts) {
    if (p === undefined || wild || p === 'x' || p === 'X' || p === '*') {
      wild = true;
      nums.push(undefined);
      continue;
    }
    const n = toSafeInt(p);
    if (n === undefined) return undefined;
    nums.push(n);
  }
  if (nums[0] !== undefined) out.major = nums[0];
  if (nums[1] !== undefined) out.minor = nums[1];
  if (nums[2] !== undefined) out.patch = nums[2];
  if (!wild && m[4] !== undefined) {
    for (const id of m[4].split('.')) {
      if (/^(?:0|[1-9][0-9]*)$/.test(id)) {
        const n = toSafeInt(id);
        if (n === undefined) return undefined;
        out.prerelease.push(n);
      } else {
        out.prerelease.push(id);
      }
    }
  }
  return out;
}

function lowerOf(p: Partial): SemVer {
  return make(p.major ?? 0, p.minor ?? 0, p.patch ?? 0, p.prerelease);
}

/** Comparators for a partial version with an optional operator. */
function desugar(op: string, p: Partial): ComparatorSet | null {
  const M = p.major;
  const m = p.minor;
  const pa = p.patch;
  const full = M !== undefined && m !== undefined && pa !== undefined;
  const none: ComparatorSet = [{ op: '<', v: make(0, 0, 0, [0]) }];
  switch (op) {
    case '':
    case '=': {
      if (M === undefined) return [];
      if (full) return [{ op: '=', v: lowerOf(p) }];
      if (m === undefined) return [{ op: '>=', v: make(M, 0, 0) }, { op: '<', v: make(M + 1, 0, 0, [0]) }];
      return [{ op: '>=', v: make(M, m, 0) }, { op: '<', v: make(M, m + 1, 0, [0]) }];
    }
    case '>': {
      if (M === undefined) return none;
      if (full) return [{ op: '>', v: lowerOf(p) }];
      if (m === undefined) return [{ op: '>=', v: make(M + 1, 0, 0) }];
      return [{ op: '>=', v: make(M, m + 1, 0) }];
    }
    case '>=': {
      if (M === undefined) return [];
      return [{ op: '>=', v: lowerOf(p) }];
    }
    case '<': {
      if (M === undefined) return none;
      if (full) return [{ op: '<', v: lowerOf(p) }];
      if (m === undefined) return [{ op: '<', v: make(M, 0, 0, [0]) }];
      return [{ op: '<', v: make(M, m, 0, [0]) }];
    }
    case '<=': {
      if (M === undefined) return [];
      if (full) return [{ op: '<=', v: lowerOf(p) }];
      if (m === undefined) return [{ op: '<', v: make(M + 1, 0, 0, [0]) }];
      return [{ op: '<', v: make(M, m + 1, 0, [0]) }];
    }
    case '~': {
      if (M === undefined) return [];
      if (m === undefined) return [{ op: '>=', v: make(M, 0, 0) }, { op: '<', v: make(M + 1, 0, 0, [0]) }];
      return [{ op: '>=', v: lowerOf(p) }, { op: '<', v: make(M, m + 1, 0, [0]) }];
    }
    case '^': {
      if (M === undefined) return [];
      if (m === undefined) return [{ op: '>=', v: make(M, 0, 0) }, { op: '<', v: make(M + 1, 0, 0, [0]) }];
      if (pa === undefined) {
        if (M > 0) return [{ op: '>=', v: make(M, m, 0) }, { op: '<', v: make(M + 1, 0, 0, [0]) }];
        return [{ op: '>=', v: make(0, m, 0) }, { op: '<', v: make(0, m + 1, 0, [0]) }];
      }
      const lo = lowerOf(p);
      if (M > 0) return [{ op: '>=', v: lo }, { op: '<', v: make(M + 1, 0, 0, [0]) }];
      if (m > 0) return [{ op: '>=', v: lo }, { op: '<', v: make(0, m + 1, 0, [0]) }];
      return [{ op: '>=', v: lo }, { op: '<', v: make(0, 0, pa + 1, [0]) }];
    }
    default:
      return null;
  }
}

function hyphen(lo: Partial, hi: Partial): ComparatorSet {
  const out: ComparatorSet = [];
  if (lo.major !== undefined) out.push({ op: '>=', v: lowerOf(lo) });
  if (hi.major !== undefined) {
    if (hi.minor === undefined) out.push({ op: '<', v: make(hi.major + 1, 0, 0, [0]) });
    else if (hi.patch === undefined) out.push({ op: '<', v: make(hi.major, hi.minor + 1, 0, [0]) });
    else out.push({ op: '<=', v: lowerOf(hi) });
  }
  return out;
}

const COMPARATOR_RE = /^(<=|>=|<|>|=|\^|~)?(.*)$/;

function parseSet(text: string): ComparatorSet | null {
  const hy = / - /.exec(text);
  if (hy !== null) {
    const parts = text.split(' - ');
    if (parts.length !== 2) return null;
    const lo = parsePartial(parts[0]!);
    const hi = parsePartial(parts[1]!);
    if (lo === undefined || hi === undefined) return null;
    return hyphen(lo, hi);
  }
  const out: ComparatorSet = [];
  for (const token of text.split(' ')) {
    const m = COMPARATOR_RE.exec(token);
    if (m === null) return null;
    const p = parsePartial(m[2]!);
    if (p === undefined) return null;
    const cs = desugar(m[1] ?? '', p);
    if (cs === null) return null;
    out.push(...cs);
  }
  return out;
}

function parseRange(range: string): ComparatorSet[] | null {
  if (typeof range !== 'string' || range.length === 0 || range.length > MAX_RANGE_LENGTH) return null;
  const sets: ComparatorSet[] = [];
  for (const alt of range.split(' || ')) {
    if (alt === '' || alt.startsWith(' ') || alt.endsWith(' ') || alt.includes('  ')) return null;
    const set = parseSet(alt);
    if (set === null) return null;
    sets.push(set);
  }
  return sets;
}

/** True when `range` is in the supported range syntax. */
export function isValidRange(range: string): boolean {
  return parseRange(range) !== null;
}

function test(c: Comparator, v: SemVer): boolean {
  const r = compareParsed(v, c.v);
  switch (c.op) {
    case '<': return r < 0;
    case '<=': return r <= 0;
    case '>': return r > 0;
    case '>=': return r >= 0;
    case '=': return r === 0;
  }
}

function testSet(set: ComparatorSet, v: SemVer): boolean {
  for (const c of set) if (!test(c, v)) return false;
  if (v.prerelease.length > 0) {
    // A prerelease only matches when the set names a prerelease of the same version.
    return set.some((c) => c.v.prerelease.length > 0 && c.v.major === v.major && c.v.minor === v.minor && c.v.patch === v.patch);
  }
  return true;
}

/** True when `version` is a valid version that satisfies `range`. Never throws. */
export function satisfies(version: string, range: string): boolean {
  const v = parseVersion(version);
  if (v === undefined) return false;
  const sets = parseRange(range);
  if (sets === null) return false;
  return sets.some((s) => testSet(s, v));
}

/** The highest of `versions` that satisfies `range`, or `undefined`. Invalid entries are skipped. */
export function maxSatisfying(versions: readonly string[], range: string): string | undefined {
  if (!Array.isArray(versions)) return undefined;
  const sets = parseRange(range);
  if (sets === null) return undefined;
  let best: SemVer | undefined;
  for (const raw of versions) {
    const v = parseVersion(raw);
    if (v === undefined || !sets.some((s) => testSet(s, v))) continue;
    if (best === undefined || compareParsed(v, best) > 0) best = v;
  }
  return best?.raw;
}
