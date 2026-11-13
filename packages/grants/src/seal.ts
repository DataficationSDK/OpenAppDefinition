/**
 * Authenticated snapshots. `restore` checks that a snapshot is well formed
 * and internally consistent, but a consistent edit (a lengthened expiry, a
 * deleted revocation, usage removed from a rate window) passes those checks.
 * Sealing a snapshot with a key only the host holds lets the host detect any
 * change to it, and a sequence number lets it detect an older sealed
 * snapshot being put back in place of the latest one.
 *
 * Uses Web Crypto (`crypto.subtle`) only, so it runs in browsers and Node
 * alike. Works for any JSON snapshot: the grant store's and the audit log's.
 */
import { GrantError } from './errors.ts';
import { isPlainObject, own } from './validate.ts';

/** The value of a sealed snapshot's `format` member. */
export const SEALED_FORMAT = 'oad-sealed';

/** A snapshot with an HMAC-SHA-256 over its exact JSON text and its sequence. */
export interface SealedSnapshot {
  format: 'oad-sealed';
  version: 1;
  /** A non-negative integer the host increases with every snapshot it writes. Optional. */
  sequence?: number;
  /** The snapshot's JSON text, exactly as it was authenticated. */
  text: string;
  /** Base64url (no padding) of the HMAC-SHA-256 tag. */
  mac: string;
}

export interface SealOptions {
  sequence?: number;
}

export interface OpenOptions {
  /** Refuse a sealed snapshot whose sequence is missing or lower than this. */
  minSequence?: number;
}

/**
 * A Web Crypto key, described structurally so that the package needs no
 * platform type definitions. Any `CryptoKey` satisfies it.
 */
export interface WebCryptoKey {
  readonly algorithm: object;
  readonly usages: readonly string[];
  readonly type: string;
}

/**
 * A key for sealing: an HMAC CryptoKey for SHA-256, or at least 32 bytes of
 * raw key material.
 */
export type SealKey = WebCryptoKey | Uint8Array | ArrayBuffer;

/** The part of `crypto.subtle` used here. */
interface Subtle {
  importKey(format: 'raw', key: Uint8Array<ArrayBuffer>, algorithm: { name: 'HMAC'; hash: 'SHA-256' }, extractable: false, usages: string[]): Promise<WebCryptoKey>;
  sign(algorithm: 'HMAC', key: WebCryptoKey, data: Uint8Array<ArrayBuffer>): Promise<ArrayBuffer>;
  verify(algorithm: 'HMAC', key: WebCryptoKey, signature: Uint8Array<ArrayBuffer>, data: Uint8Array<ArrayBuffer>): Promise<boolean>;
}

const MIN_KEY_BYTES = 32;
const MAC_BYTES = 32;
const SEALED_KEYS = ['format', 'version', 'sequence', 'text', 'mac'];

function refuse(message: string): never {
  throw new GrantError('tampered', message);
}

function invalid(message: string): never {
  throw new GrantError('invalid', message);
}

function subtle(): Subtle {
  const c = (globalThis as { crypto?: { subtle?: Subtle } }).crypto;
  if (c?.subtle === undefined) invalid('Web Crypto (crypto.subtle) is not available');
  return c.subtle;
}

function isSequence(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
}

async function hmacKey(key: SealKey, usage: 'sign' | 'verify'): Promise<WebCryptoKey> {
  if (key instanceof Uint8Array || key instanceof ArrayBuffer) {
    const bytes = key instanceof Uint8Array ? new Uint8Array(key) : new Uint8Array(key.slice(0));
    if (bytes.byteLength < MIN_KEY_BYTES) invalid(`a sealing key needs at least ${MIN_KEY_BYTES} bytes`);
    return subtle().importKey('raw', bytes, { name: 'HMAC', hash: 'SHA-256' }, false, [usage]);
  }
  const k = key as WebCryptoKey | null | undefined;
  const algorithm = k?.algorithm as { name?: unknown; hash?: { name?: unknown } } | undefined;
  if (k === null || typeof k !== 'object' || algorithm?.name !== 'HMAC' || algorithm.hash?.name !== 'SHA-256') {
    invalid('a sealing key must be an HMAC SHA-256 CryptoKey or raw key bytes');
  }
  if (!Array.isArray(k.usages) || !k.usages.includes(usage)) invalid(`the sealing key does not allow ${usage}`);
  return k;
}

/**
 * The authenticated bytes: a domain label, the sequence (or `-` when there
 * is none) and the text, separated by newlines. The sequence is digits or a
 * dash, so the first newline after it ends it and no two inputs share bytes.
 */
function macInput(sequence: number | undefined, text: string): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(`${SEALED_FORMAT}/1\n${sequence === undefined ? '-' : String(sequence)}\n${text}`);
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

function toBase64Url(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] as number;
    const b = i + 1 < bytes.length ? (bytes[i + 1] as number) : 0;
    const c = i + 2 < bytes.length ? (bytes[i + 2] as number) : 0;
    const n = (a << 16) | (b << 8) | c;
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]!;
    if (i + 1 < bytes.length) out += B64[(n >> 6) & 63]!;
    if (i + 2 < bytes.length) out += B64[n & 63]!;
  }
  return out;
}

/** Decodes canonical unpadded base64url, or returns undefined for anything else. */
function fromBase64Url(text: string): Uint8Array<ArrayBuffer> | undefined {
  if (!/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) return undefined;
  const out: number[] = [];
  let bits = 0;
  let acc = 0;
  for (const ch of text) {
    acc = (acc << 6) | B64.indexOf(ch);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((acc >> bits) & 255);
    }
  }
  const bytes = new Uint8Array(out);
  // Only the canonical encoding is accepted, so one tag has one spelling.
  return toBase64Url(bytes) === text ? bytes : undefined;
}

/**
 * Seals a JSON snapshot with an HMAC-SHA-256 over its exact JSON text and
 * the optional sequence. Throws a `GrantError` with reason `invalid` for a
 * value that is not JSON, a malformed sequence or an unusable key.
 */
export async function sealSnapshot(snapshot: unknown, key: SealKey, options: SealOptions = {}): Promise<SealedSnapshot> {
  if (!isPlainObject(options)) invalid('options must be an object');
  const sequence = own(options, 'sequence');
  if (sequence !== undefined && !isSequence(sequence)) invalid('sequence must be a non-negative integer');
  let text: unknown;
  try {
    text = JSON.stringify(snapshot);
  } catch (e) {
    invalid(`the snapshot is not JSON: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (typeof text !== 'string') invalid('the snapshot is not JSON');
  const k = await hmacKey(key, 'sign');
  const tag = new Uint8Array(await subtle().sign('HMAC', k, macInput(sequence, text)));
  const mac = toBase64Url(tag);
  return sequence === undefined ? { format: SEALED_FORMAT, version: 1, text, mac } : { format: SEALED_FORMAT, version: 1, sequence, text, mac };
}

/**
 * Verifies a sealed snapshot and returns the parsed snapshot. Refuses, with
 * a `GrantError` whose reason is `tampered`, anything that is not exactly a
 * sealed snapshot, whose tag does not verify under the key, or whose
 * sequence is missing or below `options.minSequence`. The text is parsed
 * only after the tag has been verified. The result still has to be passed to
 * `GrantStore.restore` or `AuditLog.restore`, which check its structure.
 */
export async function openSnapshot(sealed: unknown, key: SealKey, options: OpenOptions = {}): Promise<unknown> {
  if (!isPlainObject(options)) invalid('options must be an object');
  const minSequence = own(options, 'minSequence');
  if (minSequence !== undefined && !isSequence(minSequence)) invalid('minSequence must be a non-negative integer');
  const k = await hmacKey(key, 'verify');
  if (!isPlainObject(sealed)) refuse('a sealed snapshot must be an object');
  for (const name of Reflect.ownKeys(sealed)) {
    if (typeof name !== 'string' || !SEALED_KEYS.includes(name)) refuse('a sealed snapshot has an unknown member');
    const desc = Object.getOwnPropertyDescriptor(sealed, name);
    if (desc === undefined || !('value' in desc)) refuse('a sealed snapshot has an accessor member');
  }
  if (own(sealed, 'format') !== SEALED_FORMAT || own(sealed, 'version') !== 1) refuse('not an oad-sealed version 1 snapshot');
  const text = own(sealed, 'text');
  const mac = own(sealed, 'mac');
  const sequence = own(sealed, 'sequence');
  if (typeof text !== 'string') refuse('the sealed text must be a string');
  if (typeof mac !== 'string') refuse('the seal must be a string');
  if (sequence !== undefined && !isSequence(sequence)) refuse('the sequence must be a non-negative integer');
  const tag = fromBase64Url(mac);
  if (tag === undefined || tag.byteLength !== MAC_BYTES) refuse('the seal is malformed');
  let ok = false;
  try {
    ok = await subtle().verify('HMAC', k, tag, macInput(sequence, text));
  } catch {
    ok = false;
  }
  if (!ok) refuse('the seal does not match: the snapshot was changed or sealed with another key');
  if (minSequence !== undefined && (sequence === undefined || sequence < minSequence)) {
    refuse(`the snapshot is older than the latest one written (sequence ${sequence === undefined ? 'missing' : sequence}, expected at least ${minSequence})`);
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return refuse('the sealed text is not JSON');
  }
}
