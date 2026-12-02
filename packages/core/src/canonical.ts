/**
 * Canonical JSON (RFC 8785, the JSON Canonicalization Scheme) and content
 * digests: `sha256-` followed by the unpadded base64url SHA-256 of the UTF-8
 * bytes of the canonical form. The digest of a definition is taken of the
 * definition without the `data` member of each of its assets and without its
 * top-level `included` (core.md, section "Versioning, identity and history"),
 * so a definition that carries its pictures, or copies of what it refers to,
 * and the same definition without them have one digest.
 */
import { formatPointer } from './pointer.ts';

/** Raised by `canonicalize` for a value outside the JSON data model. */
export class CanonicalizationError extends Error {
  readonly code = 'canonical.invalid' as const;
  /** JSON Pointer of the offending value. */
  pointer: string;

  constructor(message: string, pointer: string) {
    super(pointer === '' ? message : `${message} (at ${pointer})`);
    this.name = 'CanonicalizationError';
    this.pointer = pointer;
  }
}

/** Deepest nesting of arrays and objects `canonicalize` accepts. */
export const MAX_CANONICAL_DEPTH = 1000;

const DIGEST_RE = /^sha256-[A-Za-z0-9_-]{43}$/;

function hasLoneSurrogate(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const d = s.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) {
        i++;
        continue;
      }
      return true;
    }
    if (c >= 0xdc00 && c <= 0xdfff) return true;
  }
  return false;
}

function serializeString(s: string, path: (string | number)[]): string {
  if (hasLoneSurrogate(s)) throw new CanonicalizationError('string contains a lone surrogate', formatPointer(path));
  // JSON.stringify escapes exactly the characters RFC 8785 requires, in the
  // required form, once lone surrogates are excluded.
  return JSON.stringify(s);
}

function isPlainObject(v: object): boolean {
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/**
 * `assetData` is true while serializing a definition for its digest: a member
 * named `data` of an object at `/assets/<name>` is skipped, and so is the
 * top-level member `included`.
 */
function serialize(value: unknown, path: (string | number)[], ancestors: Set<object>, assetData = false): string {
  switch (typeof value) {
    case 'string':
      return serializeString(value, path);
    case 'number':
      if (!Number.isFinite(value)) throw new CanonicalizationError('number is not finite', formatPointer(path));
      // Number::toString, which is what RFC 8785 specifies; -0 becomes "0".
      return String(value);
    case 'boolean':
      return value ? 'true' : 'false';
    case 'object': {
      if (value === null) return 'null';
      if (path.length >= MAX_CANONICAL_DEPTH) {
        throw new CanonicalizationError(`nesting deeper than ${MAX_CANONICAL_DEPTH}`, formatPointer(path));
      }
      if (ancestors.has(value)) throw new CanonicalizationError('value is cyclic', formatPointer(path));
      ancestors.add(value);
      try {
        if (Array.isArray(value)) {
          const parts: string[] = [];
          for (let i = 0; i < value.length; i++) {
            if (!Object.hasOwn(value, i)) throw new CanonicalizationError('array has a hole', formatPointer([...path, i]));
            path.push(i);
            parts.push(serialize(value[i], path, ancestors, assetData));
            path.pop();
          }
          return `[${parts.join(',')}]`;
        }
        if (!isPlainObject(value)) throw new CanonicalizationError('value is not a plain object', formatPointer(path));
        // Default string sort compares UTF-16 code units, as RFC 8785 requires.
        const keys = Object.keys(value).sort();
        const parts: string[] = [];
        const skipData = assetData && path.length === 2 && path[0] === 'assets' && typeof path[1] === 'string';
        const skipIncluded = assetData && path.length === 0;
        for (const key of keys) {
          if (skipData && key === 'data') continue;
          if (skipIncluded && key === 'included') continue;
          const desc = Object.getOwnPropertyDescriptor(value, key);
          if (desc === undefined || !('value' in desc)) {
            throw new CanonicalizationError('object member is an accessor', formatPointer([...path, key]));
          }
          path.push(key);
          const k = serializeString(key, path);
          parts.push(`${k}:${serialize(desc.value, path, ancestors, assetData)}`);
          path.pop();
        }
        return `{${parts.join(',')}}`;
      } finally {
        ancestors.delete(value);
      }
    }
    default:
      throw new CanonicalizationError(`a ${typeof value} is not a JSON value`, formatPointer(path));
  }
}

/**
 * Serializes a JSON value in RFC 8785 canonical form. Throws
 * `CanonicalizationError` for values outside the JSON data model: undefined,
 * functions, symbols, bigints, non-finite numbers, strings or keys with lone
 * surrogates, cycles, array holes, accessors, objects that are not plain, and
 * nesting deeper than `MAX_CANONICAL_DEPTH`.
 */
export function canonicalize(value: unknown): string {
  return serialize(value, [], new Set());
}

/** The version markers of the document kinds that are not definitions. */
const OTHER_MARKERS = ['oadCatalog', 'oadDesign', 'oadHistory', 'oadSignature'];

/**
 * True when `value` is taken for a definition when it is digested: a plain
 * object with an own `oad` member and none of the version markers of the
 * other document kinds (`oadCatalog`, `oadDesign`, `oadHistory`,
 * `oadSignature`). Never throws.
 */
export function isDefinitionDocument(value: unknown): boolean {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  try {
    return Object.hasOwn(value, 'oad') && !OTHER_MARKERS.some((m) => Object.hasOwn(value, m));
  } catch {
    return false;
  }
}

/**
 * The canonical form of a definition without the `data` member of each
 * entry of its `assets` and without its top-level `included`: the text the
 * digest of a definition is taken of. Every other member is serialized as
 * `canonicalize` serializes it, and the same values are refused. What is left
 * out is not read, so a value there that is not JSON is not refused. The
 * value is read as a definition whatever its members say.
 */
export function canonicalizeDefinition(value: unknown): string {
  return serialize(value, [], new Set(), true);
}

/**
 * The text a digest of `value` is taken of: `canonicalizeDefinition` for a
 * definition (`isDefinitionDocument`), and `canonicalize` for any other value.
 */
export function canonicalizeForDigest(value: unknown): string {
  return isDefinitionDocument(value) ? canonicalizeDefinition(value) : canonicalize(value);
}

const B64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

function base64url(bytes: Uint8Array): string {
  let out = '';
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
    out += B64URL[(n >> 18) & 63]! + B64URL[(n >> 12) & 63]! + B64URL[(n >> 6) & 63]! + B64URL[n & 63]!;
  }
  const rest = bytes.length - i;
  if (rest === 1) {
    const n = bytes[i]! << 16;
    out += B64URL[(n >> 18) & 63]! + B64URL[(n >> 12) & 63]!;
  } else if (rest === 2) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8);
    out += B64URL[(n >> 18) & 63]! + B64URL[(n >> 12) & 63]! + B64URL[(n >> 6) & 63]!;
  }
  return out;
}

/** The unpadded base64url SHA-256 of `bytes`, using Web Crypto. */
export async function sha256Base64url(bytes: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (subtle === undefined) throw new Error('Web Crypto (globalThis.crypto.subtle) is not available');
  const hash = await subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>);
  return base64url(new Uint8Array(hash));
}

/**
 * The digest of a JSON value: `sha256-` and the unpadded base64url SHA-256
 * of the UTF-8 bytes of its canonical form. For a definition
 * (`isDefinitionDocument`) the canonical form leaves out the `data` of its
 * assets and its `included` (`canonicalizeForDigest`). Rejects with `CanonicalizationError` when
 * the value is not JSON.
 */
export async function digest(value: unknown): Promise<string> {
  const text = canonicalizeForDigest(value);
  return `sha256-${await sha256Base64url(new TextEncoder().encode(text))}`;
}

/** The bytes of a resource: raw bytes, or text encoded as UTF-8. */
export type ResourceBytes = Uint8Array | ArrayBuffer | string;

/**
 * The bytes of a resource: raw bytes as given, and text as UTF-8. Text with a
 * lone surrogate has no UTF-8 form and is refused with
 * `CanonicalizationError`, rather than encoded as U+FFFD, so two different
 * texts never share a digest.
 */
export function resourceBytes(resource: ResourceBytes): Uint8Array {
  if (typeof resource === 'string') {
    if (hasLoneSurrogate(resource)) throw new CanonicalizationError('text contains a lone surrogate, so it has no UTF-8 form', '');
    return new TextEncoder().encode(resource);
  }
  if (resource instanceof Uint8Array) return resource;
  if (resource instanceof ArrayBuffer) return new Uint8Array(resource);
  throw new TypeError('a resource is a Uint8Array, an ArrayBuffer or a string');
}

/**
 * The digest of a resource that is not JSON, such as a code module or a
 * control implementation module: `sha256-` and the unpadded base64url
 * SHA-256 of its bytes. Text is digested as its UTF-8 bytes.
 */
export async function digestBytes(resource: ResourceBytes): Promise<string> {
  return `sha256-${await sha256Base64url(resourceBytes(resource))}`;
}

/** True when `expected` is a well-formed digest equal to the digest of the resource's bytes. Never rejects. */
export async function verifyDigestBytes(resource: ResourceBytes, expected: string): Promise<boolean> {
  if (typeof expected !== 'string' || !DIGEST_RE.test(expected)) return false;
  try {
    return (await digestBytes(resource)) === expected;
  } catch {
    return false;
  }
}

/** True when `expected` is a well-formed digest equal to the digest of `value` (as `digest` takes it). Never rejects. */
export async function verifyDigest(value: unknown, expected: string): Promise<boolean> {
  if (typeof expected !== 'string' || !DIGEST_RE.test(expected)) return false;
  try {
    return (await digest(value)) === expected;
  } catch {
    return false;
  }
}
