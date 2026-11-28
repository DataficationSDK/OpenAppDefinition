/**
 * The local HTTP server and its protections. Any web page the person visits
 * can send requests to 127.0.0.1, and a hostile name can be pointed at it
 * (DNS rebinding), so every request is checked before it is routed:
 *
 * - The `Host` header must be exactly the address the server listens on,
 *   and an `Origin` header, when present, exactly its origin. A
 *   `Sec-Fetch-Site` of `cross-site` or `same-site` (another port on this
 *   machine is the same site) is refused.
 * - Page paths start with a random access token, compared in constant time.
 *   The agent endpoint takes its own bearer token in the `Authorization`
 *   header. Tokens are never read from cookies.
 * - Every refusal of those checks, and every unknown path, gets the same
 *   404 response, so nothing tells a prober which check failed.
 * - Requests that change anything are POST with a JSON content type and a
 *   size cap; other content types are refused, so a cross-site form cannot
 *   produce one, and no CORS headers are ever sent.
 * - Static content is served from a fixed in-memory map.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';

/** Headers on every response. */
export const SECURITY_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'X-Frame-Options': 'DENY',
});

const NOT_FOUND_BODY = 'Not found\n';

/**
 * The one answer to anything unknown or refused. Like every response, it
 * closes the connection, so a refused request's body is never read on.
 */
export function notFound(res: ServerResponse): void {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  res.writeHead(404, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': String(Buffer.byteLength(NOT_FOUND_BODY)) });
  res.end(NOT_FOUND_BODY);
}

/** A short plain answer for a request that passed the checks but cannot be served. */
export function plain(res: ServerResponse, status: number, text: string, extra: Record<string, string> = {}): void {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  const body = `${text}\n`;
  res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': String(Buffer.byteLength(body)), ...extra });
  res.end(body);
}

export function json(res: ServerResponse, status: number, value: unknown): void {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  const body = JSON.stringify(value);
  res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': String(Buffer.byteLength(body)) });
  res.end(body);
}

/** A secret compared in constant time: both sides are hashed first, so their lengths do not matter. */
export class Secret {
  private readonly digest: Buffer;
  constructor(value: string) {
    this.digest = createHash('sha256').update(value, 'utf8').digest();
  }
  matches(candidate: unknown): boolean {
    const text = typeof candidate === 'string' ? candidate : '';
    const d = createHash('sha256').update(text, 'utf8').digest();
    return timingSafeEqual(d, this.digest) && typeof candidate === 'string';
  }
}

/** Whether a request's content type is JSON: `application/json`, optionally with a UTF-8 charset. */
export function isJsonContentType(value: string | undefined): boolean {
  if (typeof value !== 'string') return false;
  const [type, ...params] = value.split(';').map((s) => s.trim().toLowerCase());
  if (type !== 'application/json') return false;
  return params.every((p) => p === '' || p === 'charset=utf-8' || p === 'charset="utf-8"');
}

export type BodyResult = { ok: true; text: string } | { ok: false; status: 400 | 413 };

/**
 * Reads a request body as it arrives and keeps none of it, up to `max`
 * bytes; resolves once it has ended, was cut off or failed, so that a
 * refusal can be answered to a client that has finished sending. Calls
 * `count` with the size of each piece thrown away.
 */
export function discardBody(req: IncomingMessage, max: number, count?: (bytes: number) => void): Promise<void> {
  return new Promise((resolve) => {
    let size = 0;
    let done = false;
    const finish = (): void => {
      if (done) return;
      done = true;
      resolve();
    };
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      size += chunk.byteLength;
      count?.(chunk.byteLength);
      if (size > max) {
        // Stop reading what is left; the answer closes the connection, after a moment for the client to read it.
        req.pause();
        lingerAfterAnswer(req.socket);
        finish();
      }
    });
    req.on('end', finish);
    req.on('error', finish);
    req.on('aborted', finish);
    req.on('close', finish);
  });
}

/** How long a connection whose request was left unread stays half open after its answer, at most. */
export const LINGER_MS = 2000;

/**
 * A connection closed while its request is still arriving is reset, and a
 * reset can take with it the answer the client was about to read. Once the
 * answer is sent, this connection is ended from this side only (the client
 * reads the answer, then closes its side), and is closed after `LINGER_MS`
 * if the client has not closed it by then. Nothing more of the request is read.
 */
function lingerAfterAnswer(socket: Socket): void {
  socket.destroySoon = () => {
    socket.end();
    const timer = setTimeout(() => socket.destroy(), LINGER_MS);
    timer.unref();
    socket.once('close', () => clearTimeout(timer));
  };
}

/** Reads a request body up to `max` bytes as UTF-8 text. Calls `count` with the size of each piece kept. */
export function readBody(req: IncomingMessage, max: number, count?: (bytes: number) => void): Promise<BodyResult> {
  const declared = req.headers['content-length'];
  if (declared !== undefined && (!/^\d{1,15}$/.test(declared) || Number(declared) > max)) {
    req.resume();
    return Promise.resolve({ ok: false, status: /^\d{1,15}$/.test(declared) ? 413 : 400 });
  }
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    const finish = (r: BodyResult): void => {
      if (done) return;
      done = true;
      resolve(r);
    };
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      size += chunk.byteLength;
      if (size > max) {
        chunks.length = 0;
        // Stop reading what is left; the answer closes the connection.
        req.pause();
        finish({ ok: false, status: 413 });
        return;
      }
      chunks.push(chunk);
      count?.(chunk.byteLength);
    });
    req.on('end', () => {
      try {
        finish({ ok: true, text: new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)) });
      } catch {
        finish({ ok: false, status: 400 });
      }
    });
    req.on('error', () => finish({ ok: false, status: 400 }));
    req.on('aborted', () => finish({ ok: false, status: 400 }));
  });
}

export interface Listening {
  server: Server;
  port: number;
  /** `127.0.0.1:<port>`, the only `Host` header accepted. */
  host: string;
  /** `http://127.0.0.1:<port>`, the only `Origin` header accepted. */
  origin: string;
}

export interface RequestChecks {
  /** Whether the request's `Host`, `Origin` and `Sec-Fetch-Site` headers are acceptable. */
  (req: IncomingMessage): boolean;
}

/** How many times a header appears in the request as it was sent. */
function countHeader(req: IncomingMessage, name: string): number {
  let n = 0;
  const raw = req.rawHeaders;
  for (let i = 0; i < raw.length; i += 2) if (raw[i]!.toLowerCase() === name) n++;
  return n;
}

/** The header checks every request passes before it is routed. */
export function headerChecks(host: () => string, origin: () => string): RequestChecks {
  return (req) => {
    // Node keeps only the first of repeated headers such as Host; a request that repeats one is refused rather than read one way here and another way elsewhere.
    if (countHeader(req, 'host') !== 1 || countHeader(req, 'origin') > 1 || countHeader(req, 'sec-fetch-site') > 1) return false;
    if (req.headers.host !== host()) return false;
    const o = req.headers.origin;
    if (o !== undefined && o !== origin()) return false;
    const site = req.headers['sec-fetch-site'];
    if (site !== undefined && site !== 'same-origin' && site !== 'none') return false;
    return true;
  };
}

export interface ServerOptions {
  port: number;
  /** Most connections open at once. */
  maxConnections: number;
  /** How long a connection may take to send its request's head, in milliseconds. Default 5000. */
  headersTimeoutMs?: number;
  /** How often connections are checked against `headersTimeoutMs` and the request limit, in milliseconds. Default 1000. */
  checkIntervalMs?: number;
}

/** How long a whole request may take to arrive, head and body. */
const REQUEST_TIMEOUT_MS = 60_000;

/**
 * Starts an HTTP server on 127.0.0.1 only. `handler` is called for every
 * request and must answer it.
 *
 * Every response closes its connection, and a connection carries one
 * request only: a connection is either waiting for its request's head,
 * which it must send within `headersTimeoutMs`, or holds a request the
 * handler counts until its response has ended. No connection stays open,
 * uncounted, once it has been answered.
 */
export function listen(handler: (req: IncomingMessage, res: ServerResponse) => void, options: ServerOptions): Promise<Listening> {
  const server = createServer(
    {
      maxHeaderSize: 16 * 1024,
      requestTimeout: REQUEST_TIMEOUT_MS,
      headersTimeout: options.headersTimeoutMs ?? 5_000,
      connectionsCheckingInterval: options.checkIntervalMs ?? 1_000,
    },
    (req, res) => {
      // No keep-alive: the connection closes once this response has ended. A `Connection` header set by
      // whatever answers (the agent endpoint's transport asks to keep its streams alive) is ignored, so
      // no response can keep its connection open after it, and every client is told so.
      res.shouldKeepAlive = false;
      res.setHeader('Connection', 'close');
      const setHeader = res.setHeader.bind(res);
      res.setHeader = (name, value) => (name.toLowerCase() === 'connection' ? res : setHeader(name, value));
      try {
        handler(req, res);
      } catch {
        plain(res, 500, 'The request failed.');
      }
    },
  );
  server.maxConnections = options.maxConnections;
  // A second request sent on the same connection before the first is answered is refused by the server itself, never handled.
  server.maxRequestsPerSocket = 1;
  server.on('clientError', (_e, socket) => {
    socket.destroy();
  });
  return new Promise((resolve, reject) => {
    const onError = (e: Error): void => reject(e);
    server.once('error', onError);
    server.listen({ port: options.port, host: '127.0.0.1', exclusive: true }, () => {
      server.off('error', onError);
      const port = (server.address() as AddressInfo).port;
      resolve({ server, port, host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}` });
    });
  });
}
