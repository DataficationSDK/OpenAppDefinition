/**
 * Fetching the bytes at a public `https` address, for a tool server that
 * fetches because an agent asked. The agent may have been misled by what it
 * read, so the fetch is held to these rules:
 *
 * - It can be switched off; then nothing is parsed, resolved or contacted.
 * - Only `https`, on port 443 unless the address names another port, and no
 *   user name or password in the address.
 * - Only hosts on the caller's list, unless the list is `'any'`: an address
 *   carries a message in its path, query and name, so a fetch of any address
 *   an agent names would let a misled agent send out what it knows. The list
 *   is checked for the first address and every redirect before anything is
 *   resolved or contacted.
 * - Only the public internet. A host name is resolved once, and every
 *   address the resolver gives must be public (see `isPublicAddress`); names
 *   such as `localhost`, single-label names and names that end in a suffix
 *   used only on private networks are refused without resolving them. The
 *   connection is made to an address that was checked, with the name given
 *   only for the certificate and the `Host` header, so the name is never
 *   resolved a second time. Where the name gives several addresses, each is
 *   tried in the resolver's order, at most `FETCH_MAX_ATTEMPTS`, the next
 *   only after the one before failed to connect or to complete the TLS
 *   handshake. An address given as an IP literal is checked the same way.
 * - Redirects (301, 302, 303, 307, 308) are followed by hand, at most
 *   `FETCH_MAX_REDIRECTS`, each one under every rule here from the start; a
 *   circle of redirects is given up as soon as it closes.
 * - Nothing of the person's goes with a request: the headers are always
 *   exactly `Host`, `Accept`, `Accept-Encoding: identity` and `User-Agent`
 *   (the tool's name and version and a page about the tool, or what the tool
 *   server's settings give in its place), with no cookie, credential or
 *   referrer, nothing read from the environment, and no proxy.
 * - Only status 200 is taken. A `Content-Length` over the limit is refused
 *   before the body is read; otherwise the body is read until it passes the
 *   limit and the connection is then ended. The whole fetch, redirects
 *   included, has a total time, and the connection a shorter time in which
 *   some byte must arrive.
 * - The certificate is checked as Node checks it by default.
 *
 * The function never throws: it gives the bytes, or a refusal with a code and
 * one sentence that never repeats a response's body or headers. Every
 * refusal leaves no socket, timer or listener behind. It does not decide what
 * the bytes are; the caller judges that from the bytes themselves, with the
 * picture check of `@openappdefinition/core`, and the media type the server
 * named is returned only for a message.
 */
import { readFileSync } from 'node:fs';
import { lookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import type { ClientRequest, IncomingMessage } from 'node:http';
import { isIPv4, isIPv6 } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import type { ConnectionOptions, TLSSocket } from 'node:tls';
import { PRIVATE_SUFFIXES, specialIpv4 } from '@openappdefinition/providers';
import { byteLimit, refusal } from './bytes-result.ts';
import type { BytesRefusalCode, BytesRefused, BytesResult } from './bytes-result.ts';

/** The longest a whole fetch may take, redirects included, in ms, unless the caller says otherwise. */
export const FETCH_TOTAL_MS = 15_000;
/** The longest a connection may go without a byte arriving, in ms, unless the caller says otherwise. */
export const FETCH_IDLE_MS = 5_000;
/** The most redirects followed. */
export const FETCH_MAX_REDIRECTS = 3;
/** The most addresses of one name a connection is tried to. */
export const FETCH_MAX_ATTEMPTS = 4;
/** The most hosts a refusal names. */
const HOSTS_NAMED = 12;
/** The longest address taken, in characters. */
export const FETCH_MAX_ADDRESS = 8192;
/** The `Accept` header of every request: the four picture types. */
export const FETCH_ACCEPT = 'image/png, image/jpeg, image/gif, image/webp';

function toolVersion(): string {
  try {
    const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version?: unknown };
    return typeof manifest.version === 'string' && /^[0-9A-Za-z.+-]{1,40}$/.test(manifest.version) ? manifest.version : '0.0.0';
  } catch {
    return '0.0.0';
  }
}

/**
 * The `User-Agent` header of every request unless the caller gives another:
 * the tool's name and version and a page about the tool, since picture
 * libraries refuse requests that name no tool and no contact.
 */
export const FETCH_USER_AGENT = `oad-author/${toolVersion()} (https://openappdefinition.org)`;

/** A `User-Agent` the caller gives: 1 to 200 characters from space to tilde, so nothing can end the header line; otherwise undefined. */
function userAgentOf(value: unknown): string | undefined {
  return typeof value === 'string' && /^[\x20-\x7e]{1,200}$/.test(value) ? value : undefined;
}

/** Resolves a host name to its addresses, as text. */
export type FetchResolve = (name: string) => Promise<readonly string[]>;
/** Opens a TLS connection, as `tls.connect` does. */
export type FetchConnect = (options: ConnectionOptions) => TLSSocket;

export interface FetchBytesOptions {
  /** Whether fetching is allowed at all. Anything but `true` refuses with `off` before anything is resolved. */
  allowed: boolean;
  /**
   * The hosts fetched from: `'any'`, or a list. An entry names one host
   * exactly or, when it starts with a dot, every host whose name ends with
   * it (`.wikimedia.org` takes `upload.wikimedia.org`, not `wikimedia.org`
   * itself). Names are compared in lower case without a trailing dot, in the
   * ASCII form an address gives them. An IP literal is fetched only when the
   * list holds that literal (an IPv6 one with or without brackets). An empty
   * list, or anything that is not a list, refuses every address.
   */
  hosts: 'any' | readonly string[];
  /** The most bytes taken. A body larger than this is refused. */
  maxBytes: number;
  /**
   * The `User-Agent` sent on every request in place of `FETCH_USER_AGENT`:
   * 1 to 200 characters from space to tilde. Anything else is not sent; the
   * default is used instead.
   */
  userAgent?: string;
  /** The longest the whole fetch may take, redirects included, in ms. Default `FETCH_TOTAL_MS`. */
  totalMs?: number;
  /** The longest a connection may go without a byte arriving, in ms. Default `FETCH_IDLE_MS`, never more than the total. */
  idleMs?: number;
  /**
   * Only for tests, to lead a fetch to a server of the test's own: the
   * resolver (default: the system's), the function that opens a connection
   * (default: `tls.connect`), and the certificate authorities trusted
   * (default: Node's own). Nothing else sets these.
   */
  testOnly?: { resolve?: FetchResolve; connect?: FetchConnect; ca?: string | readonly string[] };
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

const SAID = {
  off: 'Fetching from the web is switched off for this tool server, so nothing was fetched.',
  badAddress: 'The address is not a complete web address, so nothing was fetched.',
  credentials: 'The address names a user name or password, which is never sent, so nothing was fetched.',
  redirectBad: 'The server redirected to something that is not a complete web address, so the redirect was not followed.',
  redirectCredentials: 'The server redirected to an address that names a user name or password, so the redirect was not followed.',
  notHttps: 'Only https addresses are fetched, and this address uses another scheme, so nothing was fetched.',
  redirectNotHttps: 'The server redirected to an address that is not https, so the redirect was not followed.',
  notPublic: 'The address is on this computer or on a local or private network, not on the public internet, so nothing was fetched.',
  redirectNotPublic: 'The server redirected to an address on this computer or on a local or private network, so the redirect was not followed.',
  noName: 'The host name was not found on the public internet, so nothing was fetched.',
  redirectNoName: 'The server redirected to a host name that was not found on the public internet, so the redirect was not followed.',
  noHosts: 'No hosts are on the list of hosts fetched from, so nothing was fetched.',
  noConnection: 'No connection could be made to the server, or the connection ended before the whole answer arrived.',
  timeout: 'The server did not answer in time, so the fetch was given up.',
  certificate: 'The server\'s certificate was not accepted for this address, so nothing was fetched.',
  tooManyRedirects: `The address redirected more than ${FETCH_MAX_REDIRECTS} times, so the fetch was given up.`,
  circle: 'The address redirects in a circle, so the fetch was given up.',
} as const;

function status(code: number): string {
  return `The server answered with status ${code}, and only status 200 is taken, so nothing was fetched.`;
}

/** The hosts of a list, as a refusal names them: the first `HOSTS_NAMED`, then how many more. */
function namedHosts(hosts: readonly string[]): string {
  const shown = hosts.slice(0, HOSTS_NAMED).join(', ');
  return hosts.length > HOSTS_NAMED ? `${shown} and ${hosts.length - HOSTS_NAMED} more` : shown;
}

function notListed(hosts: readonly string[], redirected: boolean): BytesRefused {
  if (hosts.length === 0) return refusal('not-listed', SAID.noHosts);
  return refusal(
    'not-listed',
    redirected
      ? `The server redirected to a host that is not on the list of hosts fetched from (${namedHosts(hosts)}), so the redirect was not followed.`
      : `Only these hosts are fetched from: ${namedHosts(hosts)}; this address is on another host, so nothing was fetched.`,
  );
}

/** A list entry in the form an address gives a host: lower case, ASCII, without a trailing dot, an IPv6 literal in brackets; undefined when it names no host. */
export function fetchHostEntry(entry: unknown): string | undefined {
  if (typeof entry !== 'string' || entry.length === 0 || entry.length > 300) return undefined;
  const suffix = entry.startsWith('.');
  const body = suffix ? entry.slice(1) : entry;
  if (body === '' || body.startsWith('.') || /[/?#@\s\\%]/.test(body)) return undefined;
  const bracketed = !suffix && isIPv6(body) ? `[${body}]` : body;
  let host: string;
  try {
    const url = new URL(`https://${bracketed}/`);
    if (url.port !== '') return undefined;
    host = url.hostname;
  } catch {
    return undefined;
  }
  host = host.endsWith('.') ? host.slice(0, -1) : host;
  if (host === '') return undefined;
  // A suffix applies to names only, never to the digits of an IP literal.
  if (suffix && (isIPv4(host) || host.startsWith('['))) return undefined;
  return suffix ? `.${host}` : host;
}

/** The list as entries in compared form, or `'any'`. Anything that is not a list is an empty one. */
function readHosts(hosts: unknown): 'any' | string[] {
  if (hosts === 'any') return 'any';
  if (!Array.isArray(hosts)) return [];
  const out: string[] = [];
  for (const h of hosts.slice(0, 10_000)) {
    const e = fetchHostEntry(h);
    if (e !== undefined && !out.includes(e)) out.push(e);
  }
  return out;
}

/** Whether the host of `url` is on the list. */
function listed(url: URL, hosts: 'any' | readonly string[]): boolean {
  if (hosts === 'any') return true;
  const raw = url.hostname;
  const host = raw.endsWith('.') ? raw.slice(0, -1) : raw;
  const literal = isIPv4(host) || host.startsWith('[');
  return hosts.some((e) => e === host || (!literal && e.startsWith('.') && host.endsWith(e)));
}

function statusWithoutPlace(code: number): string {
  return `The server answered with status ${code} without saying where to go, so nothing was fetched.`;
}

function tooLarge(max: number, size?: number): string {
  return size === undefined
    ? `The answer is larger than the ${max} bytes allowed, so the fetch was stopped.`
    : `The server says the answer is ${size} bytes, more than the ${max} bytes allowed, so it was not fetched.`;
}

function ipv4Parts(text: string): number[] | undefined {
  if (!isIPv4(text)) return undefined;
  return text.split('.').map(Number);
}

function wordsToIpv4(high: number, low: number): number[] {
  return [high >> 8, high & 0xff, low >> 8, low & 0xff];
}

/** The eight 16-bit words of an IPv6 address, or undefined when the text is not one (an address with a zone is not taken). */
function ipv6Words(text: string): number[] | undefined {
  if (text.includes('%') || !isIPv6(text)) return undefined;
  let s = text.toLowerCase();
  const last = s.lastIndexOf(':');
  const tail = s.slice(last + 1);
  if (tail.includes('.')) {
    const v4 = ipv4Parts(tail);
    if (v4 === undefined) return undefined;
    s = `${s.slice(0, last + 1)}${((v4[0]! << 8) | v4[1]!).toString(16)}:${((v4[2]! << 8) | v4[3]!).toString(16)}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return undefined;
  const head = halves[0] === '' ? [] : halves[0]!.split(':');
  const rest = halves.length === 2 ? (halves[1] === '' ? [] : halves[1]!.split(':')) : [];
  const fill = halves.length === 2 ? 8 - head.length - rest.length : 0;
  if (fill < 0 || (halves.length === 1 && head.length !== 8)) return undefined;
  const words = [...head, ...Array<string>(fill).fill('0'), ...rest].map((w) => parseInt(w, 16));
  return words.length === 8 && words.every((w) => Number.isInteger(w) && w >= 0 && w <= 0xffff) ? words : undefined;
}

/**
 * Whether an IP address, as text, is on the public internet. IPv4 is judged
 * by the rules of the `http` capability: not this network, private,
 * loopback, shared address space (carrier-grade NAT), link-local, protocol
 * assignments, documentation, relay anycast, benchmarking, multicast,
 * reserved or broadcast. IPv6 is public only in global unicast (`2000::/3`)
 * outside the IETF protocol assignments (`2001::/23`, which holds Teredo),
 * documentation (`2001:db8::/32`, `3fff::/20`), and an IPv4 address written
 * inside IPv6 (mapped `::ffff:0:0/96`, the NAT64 prefix `64:ff9b::/96`, and
 * 6to4 `2002::/16`) is public only when that IPv4 address is. So loopback,
 * unspecified, unique local, link-local, site-local, multicast, discard,
 * IPv4-compatible and translated forms and the local NAT64 prefix are all
 * refused. Anything that is not an address is not public.
 */
export function isPublicAddress(text: string): boolean {
  if (typeof text !== 'string') return false;
  const v4 = ipv4Parts(text);
  if (v4 !== undefined) return !specialIpv4(v4);
  const w = ipv6Words(text);
  if (w === undefined) return false;
  const [w0, w1, w2, w3, w4, w5, w6, w7] = w as [number, number, number, number, number, number, number, number];
  if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0xffff) return !specialIpv4(wordsToIpv4(w6, w7)); // IPv4-mapped
  if (w0 === 0x64 && w1 === 0xff9b && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0) return !specialIpv4(wordsToIpv4(w6, w7)); // NAT64
  if ((w0 & 0xe000) !== 0x2000) return false; // outside global unicast
  if (w0 === 0x2001 && w1 < 0x0200) return false; // IETF protocol assignments, Teredo among them
  if (w0 === 0x2001 && w1 === 0x0db8) return false; // documentation
  if (w0 === 0x3fff && (w1 & 0xf000) === 0) return false; // documentation
  if (w0 === 0x2002) return !specialIpv4(wordsToIpv4(w1, w2)); // 6to4
  return true;
}

/** Whether a host name may be on the public internet by its shape alone, by the rules of the `http` capability. */
function publicName(name: string): boolean {
  return name !== '' && name !== 'localhost' && name.includes('.') && !name.startsWith('.') && !PRIVATE_SUFFIXES.some((s) => name.endsWith(s));
}

async function systemResolve(name: string): Promise<readonly string[]> {
  const found = await lookup(name, { all: true, verbatim: true });
  return found.map((a) => a.address);
}

const ABORTED = Symbol('aborted');

/** The value of `promise`, or `ABORTED` once `signal` is aborted, whichever comes first; nothing is left listening. */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T | typeof ABORTED> {
  return new Promise((settle, fail) => {
    if (signal.aborted) {
      promise.catch(() => {});
      settle(ABORTED);
      return;
    }
    const onAbort = (): void => settle(ABORTED);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        settle(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        fail(error);
      },
    );
  });
}

/** An `https` address checked for its scheme and credentials, without its fragment; or a refusal. */
function checkedUrl(value: unknown, base: URL | undefined): URL | BytesRefused {
  const redirected = base !== undefined;
  if (typeof value !== 'string' || value.length === 0 || value.length > FETCH_MAX_ADDRESS) return refusal('bad-address', redirected ? SAID.redirectBad : SAID.badAddress);
  let url: URL;
  try {
    url = new URL(value, base);
  } catch {
    return refusal('bad-address', redirected ? SAID.redirectBad : SAID.badAddress);
  }
  if (url.protocol !== 'https:') return refusal('not-https', redirected ? SAID.redirectNotHttps : SAID.notHttps);
  if (url.username !== '' || url.password !== '') return refusal('bad-address', redirected ? SAID.redirectCredentials : SAID.credentials);
  if (url.port === '0' || url.hostname === '') return refusal('bad-address', redirected ? SAID.redirectBad : SAID.badAddress);
  url.hash = '';
  if (url.href.length > FETCH_MAX_ADDRESS) return refusal('bad-address', redirected ? SAID.redirectBad : SAID.badAddress);
  return url;
}

/** Where a connection goes: the checked addresses in the order they are tried, the port, the name for the certificate (absent for an IP literal) and the `Host` header. */
interface Target {
  addresses: readonly string[];
  port: number;
  servername: string | undefined;
  host: string;
}

async function placeOf(url: URL, redirected: boolean, resolve: FetchResolve, signal: AbortSignal): Promise<Target | BytesRefused> {
  const notPublic = (): BytesRefused => refusal('not-public', redirected ? SAID.redirectNotPublic : SAID.notPublic);
  const port = url.port === '' ? 443 : Number(url.port);
  const portSuffix = url.port === '' ? '' : `:${url.port}`;
  const hostname = url.hostname;
  if (hostname.startsWith('[') && hostname.endsWith(']')) {
    const literal = hostname.slice(1, -1);
    return isPublicAddress(literal) ? { addresses: [literal], port, servername: undefined, host: `${hostname}${portSuffix}` } : notPublic();
  }
  if (isIPv4(hostname)) return isPublicAddress(hostname) ? { addresses: [hostname], port, servername: undefined, host: `${hostname}${portSuffix}` } : notPublic();
  const name = hostname.endsWith('.') ? hostname.slice(0, -1) : hostname;
  if (!publicName(name)) return notPublic();
  // A name that does not resolve and a name that resolves to an address that is not public give one and the same
  // refusal: told apart, they would tell an agent which names exist on the person's own network.
  const notFound = (): BytesRefused => refusal('no-name', redirected ? SAID.redirectNoName : SAID.noName);
  let found: readonly string[] | typeof ABORTED;
  try {
    found = await untilAborted(Promise.resolve().then(() => resolve(name)), signal);
  } catch {
    return notFound();
  }
  if (found === ABORTED) return refusal('timeout', SAID.timeout);
  if (!Array.isArray(found) || found.length === 0) return notFound();
  // Every address must be public, not only the ones connected to.
  if (!found.every((a) => typeof a === 'string' && isPublicAddress(a))) return notFound();
  return { addresses: (found as string[]).slice(0, FETCH_MAX_ATTEMPTS), port, servername: name, host: `${name}${portSuffix}` };
}

/** The media type a `Content-Type` names, when it is a plain type and subtype. */
function mediaTypeOf(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const type = value.split(';')[0]!.trim().toLowerCase();
  return /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,63}$/.test(type) ? type : undefined;
}

/** The refusal for a connection that failed: the certificate, or no connection. */
function connectionFailed(error: unknown): BytesRefused {
  const code = String((error as { code?: unknown } | null)?.code ?? '');
  return /CERT|SELF_SIGNED|UNABLE_TO_GET_ISSUER|UNABLE_TO_VERIFY|HOSTNAME_MISMATCH/.test(code) ? refusal('certificate', SAID.certificate) : refusal('no-connection', SAID.noConnection);
}

/** An answer; `retry` when the connection failed before its TLS handshake was complete, so no request was sent and the next address may be tried. */
type Answer = { kind: 'result'; result: BytesResult; retry?: boolean } | { kind: 'redirect'; location: string };

interface Exchange {
  max: number;
  idleMs: number;
  connect: FetchConnect;
  ca: string | readonly string[] | undefined;
  signal: AbortSignal;
  userAgent: string;
}

/** One request to one checked address of a target, and its answer. Whatever happens, the connection is ended and nothing is left listening when it settles. */
function exchange(url: URL, target: Target, address: string, x: Exchange): Promise<Answer> {
  return new Promise((settle) => {
    let done = false;
    let secured = false;
    let socket: TLSSocket | undefined;
    let req: ClientRequest | undefined;
    let idle: ReturnType<typeof setTimeout> | undefined;
    const finish = (answer: Answer): void => {
      if (done) return;
      done = true;
      clearTimeout(idle);
      x.signal.removeEventListener('abort', onAbort);
      if (socket !== undefined) socket.destroy();
      req?.destroy();
      settle(answer);
    };
    const refuse = (code: BytesRefusalCode, message: string, extra: { status?: number; size?: number } = {}): void => finish({ kind: 'result', result: refusal(code, message, extra) });
    const onAbort = (): void => refuse('timeout', SAID.timeout);
    // A failure before the handshake is complete: nothing was sent, so another address may be tried.
    const failed = (result: BytesRefused): void => finish({ kind: 'result', result, retry: !secured });
    if (x.signal.aborted) {
      onAbort();
      return;
    }
    x.signal.addEventListener('abort', onAbort, { once: true });
    // The time without progress: started now, and started again when the handshake completes, when the answer's
    // head arrives and with every part of its body. The handshake counts as one step.
    const progressed = (): void => {
      clearTimeout(idle);
      if (!done) idle = setTimeout(() => failed(refusal('timeout', SAID.timeout)), x.idleMs);
    };
    progressed();
    try {
      const options: ConnectionOptions = { host: address, port: target.port, ALPNProtocols: ['http/1.1'], rejectUnauthorized: true };
      if (target.servername !== undefined) options.servername = target.servername;
      if (x.ca !== undefined) options.ca = typeof x.ca === 'string' ? x.ca : [...x.ca];
      socket = x.connect(options);
    } catch (e) {
      failed(connectionFailed(e));
      return;
    }
    const opened = socket;
    opened.once('secureConnect', () => {
      secured = true;
      progressed();
    });
    opened.on('error', (e) => failed(connectionFailed(e)));
    try {
      req = httpRequest({
        createConnection: () => opened,
        method: 'GET',
        path: `${url.pathname}${url.search}`,
        setHost: false,
        headers: { Host: target.host, Accept: FETCH_ACCEPT, 'Accept-Encoding': 'identity', 'User-Agent': x.userAgent },
        insecureHTTPParser: false,
      });
      // No `Connection` header either: the connection is ended once the answer is in.
      req.removeHeader('connection');
    } catch (e) {
      failed(connectionFailed(e));
      return;
    }
    req.on('error', (e) => failed(connectionFailed(e)));
    req.on('response', (res: IncomingMessage) => {
      progressed();
      res.on('error', () => refuse('no-connection', SAID.noConnection));
      const code = res.statusCode ?? 0;
      if (REDIRECT_STATUSES.has(code)) {
        const location = res.headers.location;
        if (typeof location !== 'string' || location === '') {
          refuse('status', statusWithoutPlace(code), { status: code });
          return;
        }
        finish({ kind: 'redirect', location });
        return;
      }
      if (code !== 200) {
        refuse('status', status(code), { status: code });
        return;
      }
      const declared = res.headers['content-length'];
      if (declared !== undefined) {
        const size = Number(declared);
        if (Number.isSafeInteger(size) && size > x.max) {
          refuse('too-large', tooLarge(x.max, size), { size });
          return;
        }
      }
      const mediaType = mediaTypeOf(res.headers['content-type']);
      const chunks: Buffer[] = [];
      let total = 0;
      const taken = (): void => {
        if (done) return;
        if (!res.complete) {
          refuse('no-connection', SAID.noConnection);
          return;
        }
        const bytes = new Uint8Array(Buffer.concat(chunks, total));
        finish({ kind: 'result', result: mediaType === undefined ? { ok: true, bytes, from: url.href } : { ok: true, bytes, from: url.href, mediaType } });
      };
      res.on('data', (chunk: Buffer) => {
        if (done) return;
        progressed();
        total += chunk.length;
        if (total > x.max) {
          refuse('too-large', tooLarge(x.max));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', taken);
      res.on('close', taken);
    });
    req.end();
  });
}

/**
 * Fetches the bytes at `address`, a public `https` address, under the rules
 * above. Gives the bytes, the address they finally came from and the media
 * type the server named; or a refusal. Never throws. Whether the bytes are a
 * picture is for the caller to judge from the bytes, with the picture check
 * of `@openappdefinition/core`.
 */
export async function fetchBytes(address: unknown, options: FetchBytesOptions): Promise<BytesResult> {
  try {
    if (options === null || typeof options !== 'object' || options.allowed !== true) return refusal('off', SAID.off);
    const max = byteLimit(options.maxBytes);
    const totalMs = positiveMs(options.totalMs, FETCH_TOTAL_MS);
    const idleMs = Math.min(positiveMs(options.idleMs, FETCH_IDLE_MS), totalMs);
    const test = options.testOnly ?? {};
    const resolve = test.resolve ?? systemResolve;
    const connect = test.connect ?? tlsConnect;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), totalMs);
    try {
      return await follow(address, { max, idleMs, connect, ca: test.ca, signal: controller.signal, userAgent: userAgentOf(options.userAgent) ?? FETCH_USER_AGENT }, resolve, readHosts(options.hosts));
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return refusal('no-connection', SAID.noConnection);
  }
}

function positiveMs(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.min(value, 2 ** 31 - 1) : fallback;
}

async function follow(address: unknown, x: Exchange, resolve: FetchResolve, hosts: 'any' | readonly string[]): Promise<BytesResult> {
  let url = checkedUrl(address, undefined);
  if (!(url instanceof URL)) return url;
  if (!listed(url, hosts)) return notListed(hosts as readonly string[], false);
  const seen = new Set<string>([url.href]);
  for (let redirects = 0; ; redirects++) {
    const target = await placeOf(url, redirects > 0, resolve, x.signal);
    if (!('addresses' in target)) return target;
    let answer: Answer | undefined;
    // Each checked address in turn, the next only when the one before failed before anything was sent.
    for (const address of target.addresses) {
      answer = await exchange(url, target, address, x);
      if (answer.kind !== 'result' || answer.retry !== true) break;
    }
    if (answer === undefined) return refusal('no-connection', SAID.noConnection);
    if (answer.kind === 'result') return answer.result;
    if (redirects === FETCH_MAX_REDIRECTS) return refusal('too-many-redirects', SAID.tooManyRedirects);
    const next = checkedUrl(answer.location, url);
    if (!(next instanceof URL)) return next;
    if (!listed(next, hosts)) return notListed(hosts as readonly string[], true);
    if (seen.has(next.href)) return refusal('too-many-redirects', SAID.circle);
    seen.add(next.href);
    url = next;
  }
}
