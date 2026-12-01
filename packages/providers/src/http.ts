/**
 * Reference provider for `org.openappdefinition.core:http`. Each connection
 * talks to exactly one origin, named by `config.origin`, and nothing an app
 * supplies can make a request go anywhere else:
 *
 * - The configured origin must be an `https` origin (or `http`, only when
 *   the host allows it) with a host name or IPv4 address and an optional
 *   port. Loopback, private, link-local and other special addresses,
 *   `localhost` and single-label names are refused unless the host allows
 *   private origins.
 * - A `path` must be origin-relative and is taken literally: it must start
 *   with one `/`, use only the characters RFC 3986 allows in a path, contain
 *   no dot segments (also not percent-encoded, also not with `;` parameters),
 *   no encoded slash, backslash, dot, percent sign or control character, and must come out
 *   of the URL parser unchanged. A grant's `where` therefore sees exactly the
 *   path the service receives.
 * - After the URL is built its origin is compared with the configured one,
 *   and nothing is sent unless they are equal.
 * - Redirects are never followed. A 3xx answer is returned to the app as
 *   it is; a platform that hides redirects (browsers) fails the call.
 * - Headers that an app must not set are refused, not silently dropped.
 * - With `auth: "host"`, the credential comes from the factory's `secrets`
 *   and is attached only to this origin. It never appears in a response, an
 *   error or anything else the app can read; occurrences a service echoes
 *   back are replaced.
 * - The response body is read as a stream and refused once it exceeds the
 *   limit (1 MiB by default), and a service that has not answered in full
 *   within the time limit (30 s by default) fails the call.
 * - A `send` that carries a `once` key is made once per key; a repeat is
 *   answered with the first response.
 */
import { SystemClock } from '@openappdefinition/runtime';
import type { AppRef, CapabilityProvider, Clock, ProviderInstance } from '@openappdefinition/runtime';
import {
  guarded,
  CORE_CATALOG,
  CORE_VERSION,
  Connection,
  OnceLogs,
  ProviderError,
  clockMs,
  define,
  depthOf,
  fail,
  hasOwn,
  isObject,
  limitOption,
  plainJson,
  readConnect,
  readEnum,
  readInput,
  readPrincipal,
  readSignal,
  throwIfAborted,
  untilAborted,
  DEFAULT_PROVIDER_NAMES,
  providerName,
} from './util.ts';

/** A credential: an `Authorization` header value, or a named header and its value. */
export type HttpSecret = string | { header: string; value: string };

export type HttpSecrets =
  | Record<string, HttpSecret>
  | ((request: { origin: string; app: AppRef; alias: string; part: string[] }) => HttpSecret | undefined | Promise<HttpSecret | undefined>);

/** The subset of the platform `fetch` the provider uses. */
export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface HttpOptions {
  id?: string;
  /** The name a person is shown for this provider when asked for a permission: plain text, at most 80 characters. Default: "Requests to the web". */
  name?: string;
  /** The `fetch` to send requests with. Default: the platform's. */
  fetch?: FetchLike;
  /**
   * Credentials for `auth: "host"`, by origin (`https://api.example.com`), or
   * a function that looks one up per call. The app never sees them.
   */
  secrets?: HttpSecrets;
  /** Allow origins on loopback, private, link-local and other special addresses, `localhost` and single-label names. Default false. */
  allowPrivate?: boolean;
  /** Allow `http` origins as well as `https`. Default false, as the contract's config pattern says. */
  allowHttp?: boolean;
  /** Largest response body in bytes. Default 1 MiB. */
  maxResponseBytes?: number;
  /** Largest request body in bytes. Default 1 MiB. */
  maxRequestBytes?: number;
  /** Longest wait for a service to answer in full, response body included, in ms. Default 30000. */
  timeoutMs?: number;
  /** The clock the time limit and `once` records are timed on. */
  clock?: Clock;
}

export const HTTP_DEFAULT_MAX_BYTES = 1024 * 1024;

const MAX_PATH = 2048;
const MAX_URL = 8192;
const MAX_QUERY_ENTRIES = 100;
const MAX_HEADERS = 50;
const MAX_HEADER_VALUE = 8192;
const MAX_RESPONSE_HEADERS = 200;
/** Deepest parsed JSON body returned as a value; anything deeper is returned as its text. */
const MAX_BODY_DEPTH = 60;

/** Whether a response says it came from `origin`: its `url`, when the platform gives one, has that origin. */
function answeredFrom(response: Response, origin: string): boolean {
  const u = (response as { url?: unknown }).url;
  if (typeof u !== 'string' || u === '') return true;
  try {
    return new URL(u).origin === origin;
  } catch {
    return false;
  }
}

/** Header names an app may never set, matched lowercase. */
const FORBIDDEN_HEADERS = new Set([
  'host',
  'cookie',
  'cookie2',
  'set-cookie',
  'set-cookie2',
  'connection',
  'keep-alive',
  'transfer-encoding',
  'te',
  'trailer',
  'upgrade',
  'content-length',
  'expect',
  'origin',
  'referer',
  'via',
  'forwarded',
  'max-forwards',
  'http2-settings',
  'accept-encoding',
  'accept-charset',
  'date',
  'dnt',
  'access-control-request-headers',
  'access-control-request-method',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'x-forwarded-port',
  'x-forwarded-prefix',
  'x-real-ip',
  'x-original-url',
  'x-rewrite-url',
  'x-http-method-override',
  'x-http-method',
  'x-method-override',
]);
/** Header name prefixes an app may never use. */
const FORBIDDEN_PREFIXES = ['proxy-', 'sec-', 'x-forwarded-'];

const TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const HEADER_VALUE = /^[\t\x20-\x7e]*$/;
/** RFC 3986 path characters: unreserved, sub-delims, `:`, `@`, `/` and percent signs (checked separately). */
const PATH_CHARS = /^[A-Za-z0-9\-._~!$&'()*+,;=:@/%]*$/;
const ORIGIN_SYNTAX = /^(https?):\/\/([A-Za-z0-9.-]+)(?::([0-9]{1,5}))?$/;

function ipv4(host: string): number[] | undefined {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (m === null) return undefined;
  const parts = [m[1], m[2], m[3], m[4]].map(Number);
  return parts.every((p) => p >= 0 && p <= 255) ? parts : undefined;
}

/** Whether an IPv4 address is in a range that is not the public internet. */
export function specialIpv4([a = 0, b = 0, c = 0]: number[]): boolean {
  return (
    a === 0 || // this network
    a === 10 || // private
    a === 127 || // loopback
    (a === 100 && b >= 64 && b <= 127) || // shared address space
    (a === 169 && b === 254) || // link-local
    (a === 172 && b >= 16 && b <= 31) || // private
    (a === 192 && b === 0 && c === 0) || // protocol assignments
    (a === 192 && b === 0 && c === 2) || // documentation
    (a === 192 && b === 88 && c === 99) || // relay anycast
    (a === 192 && b === 168) || // private
    (a === 198 && (b === 18 || b === 19)) || // benchmarking
    (a === 198 && b === 51 && c === 100) || // documentation
    (a === 203 && b === 0 && c === 113) || // documentation
    a >= 224 // multicast, reserved and broadcast
  );
}

/** Name endings used only on local and private networks, never on the public internet. */
export const PRIVATE_SUFFIXES: readonly string[] = ['.localhost', '.local', '.internal', '.intranet', '.lan', '.home.arpa', '.corp', '.private'];

/**
 * Checks and canonicalizes a configured origin. Returns the lowercase
 * `scheme://host[:port]` without a default port, or throws with a message
 * that says what is wrong.
 */
export function canonicalOrigin(value: unknown, opts: { allowPrivate?: boolean; allowHttp?: boolean } = {}): string {
  if (typeof value !== 'string' || value.length > 300) fail('the origin must be text such as https://api.example.com');
  const m = ORIGIN_SYNTAX.exec(value);
  if (m === null) fail('the origin must be a scheme, a host name and an optional port, with no path, such as https://api.example.com');
  const scheme = m[1]!.toLowerCase();
  if (scheme !== 'https' && !(scheme === 'http' && opts.allowHttp === true)) fail('the origin must use https');
  if (m[3] !== undefined) {
    const port = Number(m[3]);
    if (port < 1 || port > 65535) fail('the origin has an invalid port');
  }
  let url: URL;
  try {
    url = new URL(`${value}/`);
  } catch {
    return fail('the origin is not a valid address');
  }
  if (url.protocol !== `${scheme}:` || url.username !== '' || url.password !== '' || url.pathname !== '/' || url.search !== '' || url.hash !== '') {
    fail('the origin is not a valid address');
  }
  const host = url.hostname.toLowerCase();
  const bare = host.endsWith('.') ? host.slice(0, -1) : host;
  if (bare === '' || bare.startsWith('.') || bare.includes('..')) fail('the origin has an invalid host name');
  const labels = bare.split('.');
  const literal = ipv4(bare);
  if (literal === undefined) {
    for (const label of labels) {
      if (label.length < 1 || label.length > 63 || !/^[a-z0-9-]+$/.test(label) || label.startsWith('-') || label.endsWith('-')) fail('the origin has an invalid host name');
    }
    // A name made only of digits and dots that is not a valid address would be read as one by other parsers.
    if (/^[0-9.]+$/.test(bare)) fail('the origin has an invalid host name');
  }
  if (opts.allowPrivate !== true) {
    const isPrivate =
      (literal !== undefined && specialIpv4(literal)) ||
      (literal === undefined && (bare === 'localhost' || labels.length < 2 || PRIVATE_SUFFIXES.some((s) => bare.endsWith(s))));
    if (isPrivate) fail('the origin is a local or private network address, which this host does not allow');
  }
  return url.origin;
}

/** Checks an app-supplied path. Returns it unchanged or throws. */
export function checkPath(value: unknown): string {
  if (value === undefined) return '/';
  if (typeof value !== 'string') fail('path must be text');
  if (value.length === 0 || value.length > MAX_PATH) fail(`path must be 1 to ${MAX_PATH} characters`);
  if (!value.startsWith('/')) fail('path must start with /');
  if (value.startsWith('//')) fail('path must start with a single /');
  if (!PATH_CHARS.test(value)) fail('path contains characters that are not allowed in a path (use query for parameters)');
  for (let i = value.indexOf('%'); i >= 0; i = value.indexOf('%', i + 1)) {
    const hex = value.slice(i + 1, i + 3);
    if (!/^[0-9A-Fa-f]{2}$/.test(hex)) fail('path contains a malformed percent escape');
    const code = parseInt(hex, 16);
    // Encoded slashes, backslashes, dots, percent signs (decoded twice by some services) and control
    // characters can be turned into another path by the service.
    if (code === 0x2f || code === 0x5c || code === 0x2e || code === 0x25 || code < 0x20 || code === 0x7f) fail('path contains an encoded character that is not allowed');
  }
  for (const segment of value.split('/')) {
    const plain = segment.split(';')[0] ?? '';
    if (plain === '.' || plain === '..') fail('path must not contain . or .. segments');
  }
  checkDecoded(value);
  return value;
}

/** Characters a decoded path may not contain: C0 and C1 controls, DEL, backslash and percent. */
const DECODED_FORBIDDEN = /[\u0000-\u001f\u007f-\u009f\\%]/;

/**
 * Applies the path rules to the path as a service would decode it. Every
 * run of percent escapes must be well-formed UTF-8 under strict decoding,
 * so overlong forms (`%c0%ae` for a dot), lone continuation bytes, invalid
 * lead bytes and encoded surrogates are refused: a service that decodes
 * them leniently could read them as dots or slashes past a prefix check
 * such as a grant's `where`. The decoded path, and its compatibility
 * normalization (which turns a fullwidth dot into a dot), must contain no
 * forbidden character, no slash or backslash the literal path did not
 * have, and no dot segment.
 */
function checkDecoded(path: string): void {
  if (!path.includes('%')) return;
  const segments = path.split('/');
  for (const segment of segments) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      return fail('path contains a percent escape that is not valid UTF-8');
    }
    for (const form of [decoded, decoded.normalize('NFKC')]) {
      if (DECODED_FORBIDDEN.test(form) || form.includes('/')) fail('path contains an encoded character that is not allowed');
      const plain = form.split(';')[0] ?? '';
      if (plain === '.' || plain === '..') fail('path must not contain . or .. segments');
    }
  }
}

/** Builds the request URL and proves it stays on the origin. */
export function buildUrl(origin: string, path: string, query: Record<string, string> | undefined): URL {
  let url: URL;
  try {
    url = new URL(`${origin}${path}`);
  } catch {
    return fail('path does not form a valid address');
  }
  if (url.origin !== origin || url.username !== '' || url.password !== '' || url.pathname !== path || url.search !== '' || url.hash !== '') {
    fail('path does not stay on the configured origin');
  }
  if (query !== undefined) for (const [k, v] of Object.entries(query)) url.searchParams.append(k, v);
  if (url.origin !== origin) fail('the request does not stay on the configured origin');
  if (url.href.length > MAX_URL) fail(`the address is longer than ${MAX_URL} characters`);
  return url;
}

function readQuery(value: unknown): Record<string, string> | undefined {
  if (value === undefined) return undefined;
  if (!isObject(value)) fail('query must be an object of text values');
  const entries = Object.entries(value);
  if (entries.length > MAX_QUERY_ENTRIES) fail(`query has more than ${MAX_QUERY_ENTRIES} parameters`);
  const out: Record<string, string> = {};
  for (const [k, v] of entries) {
    if (typeof v !== 'string') fail('every query value must be text');
    if (k.length > 256 || v.length > 4096) fail('a query parameter is too long');
    define(out, k, v);
  }
  return out;
}

function headerForbidden(lower: string): boolean {
  return FORBIDDEN_HEADERS.has(lower) || FORBIDDEN_PREFIXES.some((p) => lower.startsWith(p));
}

function readHeaders(value: unknown, reserved: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (value === undefined) return out;
  if (!isObject(value)) fail('headers must be an object of text values');
  const entries = Object.entries(value);
  if (entries.length > MAX_HEADERS) fail(`more than ${MAX_HEADERS} headers`);
  for (const [name, v] of entries) {
    if (!TOKEN.test(name) || name.length > 128) fail('a header name contains characters that are not allowed');
    const lower = name.toLowerCase();
    if (typeof v !== 'string') fail(`the header ${lower} must be text`);
    if (v.length > MAX_HEADER_VALUE || !HEADER_VALUE.test(v)) fail(`the header ${lower} contains characters that are not allowed`);
    if (headerForbidden(lower)) fail(`the header ${lower} cannot be set by an app`);
    if (reserved !== undefined && lower === reserved) fail(`the header ${lower} is set by the host`);
    if (hasOwn(out, lower)) fail(`the header ${lower} is given more than once`);
    define(out, lower, v);
  }
  return out;
}

/** Encodes a request body. */
function encodeBody(body: unknown, encoding: 'json' | 'form' | 'text'): { text: string; type: string } | undefined {
  if (body === undefined) return undefined;
  if (encoding === 'json') return { text: JSON.stringify(plainJson(body, 'body')), type: 'application/json' };
  if (encoding === 'text') {
    if (typeof body !== 'string') fail('with encoding text, body must be text');
    return { text: body, type: 'text/plain; charset=utf-8' };
  }
  const v = plainJson(body, 'body');
  if (!isObject(v)) fail('with encoding form, body must be an object');
  const params = new URLSearchParams();
  const scalar = (k: string, x: unknown): void => {
    if (typeof x === 'string') params.append(k, x);
    else if (typeof x === 'number' || typeof x === 'boolean') params.append(k, String(x));
    else if (x === null) params.append(k, '');
    else fail('with encoding form, body values must be text, numbers, true or false, or lists of them');
  };
  for (const [k, x] of Object.entries(v)) {
    if (Array.isArray(x)) for (const item of x) scalar(k, item);
    else scalar(k, x);
  }
  return { text: params.toString(), type: 'application/x-www-form-urlencoded' };
}

interface Credential {
  header: string;
  value: string;
}

function readSecret(secret: unknown): Credential {
  const c: Credential | undefined =
    typeof secret === 'string'
      ? { header: 'authorization', value: secret }
      : isObject(secret) && typeof secret['header'] === 'string' && typeof secret['value'] === 'string'
        ? { header: secret['header'].toLowerCase(), value: secret['value'] }
        : undefined;
  // The message never includes the credential itself.
  if (c === undefined || c.value.length === 0 || c.value.length > MAX_HEADER_VALUE || !HEADER_VALUE.test(c.value) || !TOKEN.test(c.header)) {
    fail('the credentials connected for this service are not usable');
  }
  if (FORBIDDEN_HEADERS.has(c.header) || c.header === 'content-type') fail('the credentials connected for this service are not usable');
  return c;
}

/** Text forms a credential may take in an echo, longest first. */
function secretNeedles(c: Credential): string[] {
  const out = new Set<string>([c.value]);
  const sp = c.value.indexOf(' ');
  // For `Bearer <token>` and similar, the token alone is the secret part.
  if (sp > 0 && c.value.length - sp - 1 >= 8) out.add(c.value.slice(sp + 1));
  for (const n of [...out]) {
    const json = JSON.stringify(n).slice(1, -1);
    if (json !== n) out.add(json);
    out.add(encodeURIComponent(n));
  }
  return [...out].filter((n) => n.length >= 4).sort((a, b) => b.length - a.length);
}

const WITHHELD = '[withheld]';

function scrubText(text: string, needles: string[]): string {
  let out = text;
  for (const n of needles) if (out.includes(n)) out = out.split(n).join(WITHHELD);
  return out;
}

function scrubValue(value: unknown, needles: string[]): unknown {
  if (needles.length === 0) return value;
  if (typeof value === 'string') return scrubText(value, needles);
  if (Array.isArray(value)) return value.map((v) => scrubValue(v, needles));
  if (isObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) define(out, scrubText(k, needles), scrubValue(v, needles));
    return out;
  }
  return value;
}

function isJsonType(contentType: string | undefined): boolean {
  if (contentType === undefined) return false;
  const essence = contentType.split(';')[0]!.trim().toLowerCase();
  return essence === 'application/json' || (essence.startsWith('application/') && essence.endsWith('+json'));
}

async function cancelBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // The body is being discarded either way.
  }
}

/** Reads a response body as bytes, refusing more than `max` and stopping when `signal` aborts. */
async function readCapped(response: Response, max: number, signal: AbortSignal | undefined): Promise<Uint8Array> {
  const declared = response.headers.get('content-length');
  if (declared !== null && /^\d+$/.test(declared.trim()) && Number(declared.trim()) > max) {
    await cancelBody(response);
    fail(`the response is larger than ${max} bytes`);
  }
  const stream = response.body;
  if (stream === null) return new Uint8Array(0);
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  const onAbort = (): void => {
    reader.cancel().catch(() => {});
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    for (;;) {
      throwIfAborted(signal);
      let step: { done: boolean; value?: unknown };
      try {
        step = (await reader.read()) as { done: boolean; value?: unknown };
      } catch {
        throwIfAborted(signal);
        return fail('the response could not be read');
      }
      throwIfAborted(signal);
      if (step.done) break;
      const chunk = step.value;
      if (!(chunk instanceof Uint8Array)) fail('the response could not be read');
      size += chunk.byteLength;
      if (size > max) {
        reader.cancel().catch(() => {});
        fail(`the response is larger than ${max} bytes`);
      }
      chunks.push(chunk);
    }
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

export interface HttpProvider extends CapabilityProvider {}

export function httpProvider(options: HttpOptions = {}): HttpProvider {
  const maxResponse = limitOption(options.maxResponseBytes, 'maxResponseBytes', HTTP_DEFAULT_MAX_BYTES);
  const maxRequest = limitOption(options.maxRequestBytes, 'maxRequestBytes', HTTP_DEFAULT_MAX_BYTES);
  const timeoutMs = limitOption(options.timeoutMs, 'timeoutMs', 30_000);
  const clock = options.clock ?? new SystemClock();
  const once = new OnceLogs(() => clockMs(clock));
  const originOpts = { allowPrivate: options.allowPrivate === true, allowHttp: options.allowHttp === true };
  // Secret keys are canonicalized once, so a lookup by the configured origin is exact.
  const secretTable = new Map<string, unknown>();
  const secretFn = typeof options.secrets === 'function' ? options.secrets : undefined;
  if (isObject(options.secrets)) {
    for (const [origin, secret] of Object.entries(options.secrets)) {
      let canonical: string;
      try {
        canonical = canonicalOrigin(origin, { allowPrivate: true, allowHttp: true });
      } catch {
        throw new TypeError('every key of secrets must be an origin such as https://api.example.com');
      }
      secretTable.set(canonical, secret);
    }
  }

  return {
    id: options.id ?? 'org.openappdefinition.providers.http',
    name: providerName(options.name, DEFAULT_PROVIDER_NAMES.http),
    contract: `${CORE_CATALOG}:http`,
    version: CORE_VERSION,
    pricing: { model: 'free' },
    connect(config: unknown, ctx: unknown): ProviderInstance {
      const { app, alias, part } = readConnect(ctx);
      const cfg = readInput(config, 'the http config', ['origin', 'auth']);
      const origin = canonicalOrigin(cfg['origin'], originOpts);
      const auth = readEnum(cfg['auth'], 'auth', ['none', 'host'] as const, 'none');
      let fixed: Credential | undefined;
      if (auth === 'host' && secretFn === undefined) {
        if (!secretTable.has(origin)) fail('no credentials are connected for this service');
        fixed = readSecret(secretTable.get(origin));
      }
      const conn = new Connection();

      // The credential is the owner's, connected for the origin: every call of the instance carries it, whoever is using the app.
      const credentialFor = async (signal: AbortSignal | undefined): Promise<Credential | undefined> => {
        if (auth !== 'host') return undefined;
        if (fixed !== undefined) return fixed;
        let found: unknown;
        try {
          found = await secretFn!({ origin, app: { ...app }, alias, part: [...part] });
        } catch {
          found = undefined;
        }
        throwIfAborted(signal);
        if (found === undefined || found === null) fail('no credentials are connected for this service');
        return readSecret(found);
      };

      const doFetch = options.fetch ?? (globalThis as { fetch?: FetchLike }).fetch?.bind(globalThis);

      return guarded({
        async call(operation, input, callCtx) {
          conn.check();
          const signal = readSignal(callCtx);
          throwIfAborted(signal);
          readPrincipal(callCtx);
          let method: string;
          let v: Record<string, unknown>;
          if (operation === 'get') {
            v = readInput(input, 'get', ['path', 'query', 'headers']);
            method = 'GET';
          } else if (operation === 'send') {
            v = readInput(input, 'send', ['method', 'path', 'query', 'headers', 'body', 'encoding']);
            method = readEnum(v['method'], 'method', ['POST', 'PUT', 'PATCH', 'DELETE'] as const, 'POST');
          } else {
            return fail(`http has no operation ${JSON.stringify(String(operation).slice(0, 64))}`);
          }
          const path = checkPath(v['path']);
          const url = buildUrl(origin, path, readQuery(v['query']));
          const credential = await credentialFor(signal);
          const headers = readHeaders(v['headers'], credential?.header);
          let body: string | undefined;
          if (operation === 'send') {
            const encoding = readEnum(v['encoding'], 'encoding', ['json', 'form', 'text'] as const, 'json');
            const encoded = encodeBody(v['body'], encoding);
            if (encoded !== undefined) {
              if (new TextEncoder().encode(encoded.text).byteLength > maxRequest) fail(`the request body is larger than ${maxRequest} bytes`);
              body = encoded.text;
              if (!hasOwn(headers, 'content-type')) define(headers, 'content-type', encoded.type);
            }
          }
          if (credential !== undefined) define(headers, credential.header, credential.value);
          // The last line of defence: whatever happened above, nothing leaves for another origin.
          if (url.origin !== origin) fail('the request does not stay on the configured origin');
          if (doFetch === undefined) fail('this host cannot make network requests');
          const run = (made: () => void): Promise<unknown> => send(doFetch, url, method, headers, body, credential, signal, made);
          // Only a send has an effect to make once; a get is a read.
          return operation === 'send' ? once.run(app, callCtx, [part, alias, 'send'], v, run) : run(() => {});
        },
        dispose: () => conn.dispose(),
      });

      /** Sends one request and reads its response, within the time limit. */
      async function send(doFetch: FetchLike, url: URL, method: string, headers: Record<string, string>, body: string | undefined, credential: Credential | undefined, outer: AbortSignal | undefined, made: () => void): Promise<unknown> {
        throwIfAborted(outer);
        const limit = new AbortController();
        let timedOut = false;
        const onOuter = (): void => limit.abort(outer?.reason);
        outer?.addEventListener('abort', onOuter, { once: true });
        const timer = clock.setTimer(() => {
          timedOut = true;
          limit.abort(new ProviderError('timed out'));
        }, timeoutMs);
        try {
          return await exchange(doFetch, url, method, headers, body, credential, limit.signal, made);
        } catch (e) {
          if (timedOut && !(outer?.aborted ?? false)) fail(`the service at ${origin} did not answer within ${timeoutMs} ms`);
          throw e;
        } finally {
          clock.clearTimer(timer);
          outer?.removeEventListener('abort', onOuter);
        }
      }

      async function exchange(doFetch: FetchLike, url: URL, method: string, headers: Record<string, string>, body: string | undefined, credential: Credential | undefined, signal: AbortSignal, made: () => void): Promise<unknown> {
          const init: RequestInit = {
            method,
            headers,
            redirect: 'manual',
            credentials: 'omit',
            referrerPolicy: 'no-referrer',
            cache: 'no-store',
          };
          if (body !== undefined) init.body = body;
          init.signal = signal;
          throwIfAborted(signal);
          let response: Response;
          const pending = Promise.resolve().then(() => doFetch(url.href, init));
          try {
            // The wait ends on abort even with a fetch that ignores its signal.
            response = await untilAborted(pending, signal);
          } catch {
            // An answer that arrives after the wait ended is discarded.
            pending.then((late) => cancelBody(late), () => {});
            throwIfAborted(signal);
            return fail(`the request to ${origin} failed`);
          }
          // The service has answered, so the request reached it: the effect is made, whatever happens to the answer.
          made();
          if (!isObject(response) || typeof response.status !== 'number' || !isObject(response.headers)) fail(`the request to ${origin} failed`);
          if (conn.disposed) {
            await cancelBody(response);
            conn.check();
          }
          if (response.type === 'opaqueredirect' || response.status === 0) {
            await cancelBody(response);
            fail('the service answered with a redirect, and redirects are not followed');
          }
          // A fetch that followed a redirect anyway (a host's own, or a polyfill) gave the answer of another address.
          if (response.redirected === true || !answeredFrom(response, origin)) {
            await cancelBody(response);
            fail('the answer came from another address than the service, and redirects are not followed');
          }
          if (!Number.isInteger(response.status) || response.status < 100 || response.status > 599) {
            await cancelBody(response);
            fail(`the service at ${origin} gave an invalid answer`);
          }
          const needles = credential === undefined ? [] : secretNeedles(credential);
          const outHeaders: Record<string, string> = {};
          let count = 0;
          response.headers.forEach((value, name) => {
            const lower = name.toLowerCase();
            // Cookies belong to the host's session with the service, never to the app.
            if (lower === 'set-cookie' || lower === 'set-cookie2') return;
            if (++count > MAX_RESPONSE_HEADERS) return;
            define(outHeaders, scrubText(lower, needles), scrubText(value, needles));
          });
          const bytes = await readCapped(response, maxResponse, signal);
          let text: string;
          try {
            text = new TextDecoder('utf-8', { fatal: false, ignoreBOM: false }).decode(bytes);
          } catch {
            return fail('the response could not be read');
          }
          text = scrubText(text, needles);
          let out: unknown = null;
          if (bytes.byteLength > 0) {
            out = text;
            if (isJsonType(response.headers.get('content-type') ?? undefined)) {
              let parsed: unknown = text;
              try {
                // JSON.parse gives plain data only; a key such as __proto__ becomes an own property.
                parsed = JSON.parse(text) as unknown;
              } catch {
                parsed = text;
              }
              // A service that declares JSON and sends something else, or JSON nested deeper than an app
              // value may be, is answered with the text it sent.
              out = parsed !== text && depthOf(parsed, MAX_BODY_DEPTH) <= MAX_BODY_DEPTH ? scrubValue(parsed, needles) : text;
            }
          }
          return { status: response.status, headers: outHeaders, body: out };
      }
    },
  };
}
