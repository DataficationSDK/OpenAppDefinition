/**
 * What the tests of `fetchBytes` lead a fetch with, so that no test reaches
 * anything outside this computer: a resolver that answers from a table, a
 * connection opener that sends every connection to a server of the test's
 * own on 127.0.0.1 (while the TLS layer still checks the certificate against
 * the address and name the fetch asked for), and a certificate authority
 * made for these tests only. The server's certificate names
 * pictures.example.com, cdn.example.com, other.example.com, 93.184.216.34
 * and 2606:2800:220:1:248:1893:25c8:1946.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer as createHttpsServer } from 'node:https';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { connect as netConnect, createServer as createNetServer } from 'node:net';
import type { AddressInfo, Server, Socket } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import type { ConnectionOptions, TLSSocket } from 'node:tls';
import type { FetchBytesOptions } from '../src/fetch-bytes.ts';

const here = new URL('.', import.meta.url);
export const TEST_CA = readFileSync(new URL('fetch-test-only-ca.pem', here), 'utf8');
export const TEST_KEY = readFileSync(new URL('fetch-test-only-server-key.pem', here), 'utf8');
export const TEST_CERT = readFileSync(new URL('fetch-test-only-server-cert.pem', here), 'utf8');

/** Public addresses the resolver gives; they are never contacted, since every connection is led to 127.0.0.1. */
export const PUBLIC_V4 = '93.184.216.34';
export const PUBLIC_V6 = '2606:2800:220:1:248:1893:25c8:1946';

export interface Received {
  method: string | undefined;
  url: string | undefined;
  rawHeaders: string[];
}

export interface TestServer {
  port: number;
  received: Received[];
  /** Every connection the server accepted. */
  sockets: Socket[];
  close(): Promise<void>;
}

function tracked(server: Server, sockets: Socket[]): void {
  server.on('connection', (s: Socket) => {
    sockets.push(s);
    s.on('error', () => {});
  });
}

async function listening(server: Server): Promise<number> {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return (server.address() as AddressInfo).port;
}

async function closing(server: Server, sockets: Socket[]): Promise<void> {
  for (const s of sockets) s.destroy();
  await new Promise<void>((done) => server.close(() => done()));
}

/** An https server on 127.0.0.1 with the test certificate, answering with `handle`; it records every request as received. */
export async function httpsServer(handle: (req: IncomingMessage, res: ServerResponse, n: number) => void): Promise<TestServer> {
  const received: Received[] = [];
  const sockets: Socket[] = [];
  const server = createHttpsServer({ key: TEST_KEY, cert: TEST_CERT }, (req, res) => {
    received.push({ method: req.method, url: req.url, rawHeaders: [...req.rawHeaders] });
    handle(req, res, received.length);
  });
  tracked(server, sockets);
  const port = await listening(server);
  return { port, received, sockets, close: () => closing(server, sockets) };
}

/** A TCP server on 127.0.0.1 that accepts connections and never sends a byte. */
export async function silentServer(): Promise<TestServer> {
  const sockets: Socket[] = [];
  // It reads what arrives, so that it sees the client end the connection.
  const server = createNetServer((s) => s.resume());
  tracked(server, sockets);
  const port = await listening(server);
  return { port, received: [], sockets, close: () => closing(server, sockets) };
}

export interface Lead {
  connect: (options: ConnectionOptions) => TLSSocket;
  /** The options of every connection the fetch opened, as it gave them. */
  asked: ConnectionOptions[];
  /** Every client connection opened. */
  opened: TLSSocket[];
}

/** A connection opener that sends every connection to `port` on 127.0.0.1, keeping the host and name the fetch gave for the certificate check. */
export function leadTo(port: number | ((options: ConnectionOptions) => number)): Lead {
  const asked: ConnectionOptions[] = [];
  const opened: TLSSocket[] = [];
  const connect = (options: ConnectionOptions): TLSSocket => {
    asked.push({ ...options });
    const to = typeof port === 'number' ? port : port(options);
    const raw = netConnect(to, '127.0.0.1');
    const socket = tlsConnect({ ...options, socket: raw });
    // The TCP connection below the TLS layer is the fixture's own, so it ends with the TLS socket, as the one `tls.connect` opens itself does.
    socket.on('close', () => raw.destroy());
    opened.push(socket);
    return socket;
  };
  return { connect, asked, opened };
}

/** A connection opener for tests that must never connect. */
export function neverConnect(): Lead {
  const asked: ConnectionOptions[] = [];
  return {
    asked,
    opened: [],
    connect: (options) => {
      asked.push({ ...options });
      throw new Error('this test must not connect');
    },
  };
}

export interface Table {
  resolve: (name: string) => Promise<readonly string[]>;
  /** Every name asked for, in order. */
  asked: string[];
}

/** A resolver that answers from `table`; a name not in it is not found. A function entry is given how many times that name was asked before. */
export function table(entries: Record<string, readonly string[] | ((times: number) => readonly string[])>): Table {
  const asked: string[] = [];
  const resolve = async (name: string): Promise<readonly string[]> => {
    const times = asked.filter((n) => n === name).length;
    asked.push(name);
    const entry = entries[name];
    if (entry === undefined) throw Object.assign(new Error(`not found: ${name}`), { code: 'ENOTFOUND' });
    return typeof entry === 'function' ? entry(times) : entry;
  };
  return { resolve, asked };
}

/** The default names of the tests, all resolving to a public address. */
export function publicNames(): Table {
  return table({ 'pictures.example.com': [PUBLIC_V4], 'cdn.example.com': [PUBLIC_V4], 'other.example.com': [PUBLIC_V4], 'elsewhere.example.org': [PUBLIC_V4] });
}

export function optionsFor(lead: Lead, names: Table, extra: Partial<FetchBytesOptions> = {}): FetchBytesOptions {
  return { allowed: true, hosts: 'any', maxBytes: 1000, ...extra, testOnly: { resolve: names.resolve, connect: lead.connect, ca: TEST_CA, ...extra.testOnly } };
}

function count(name: string): number {
  return process.getActiveResourcesInfo().filter((r) => r === name).length;
}

export interface Resources {
  sockets: number;
  timers: number;
}

/** The sockets and timers this process holds now. */
export function resourcesNow(): Resources {
  return { sockets: count('TCPSocketWrap'), timers: count('Timeout') };
}

/**
 * Shows that a fetch left nothing behind: no timer is held the moment it has
 * settled, every client connection it opened is destroyed, every
 * connection the test server accepted has been closed (by the client, since
 * these servers never close a connection themselves), and the process holds
 * no more sockets than before the fetch.
 */
export async function nothingLeft(before: Resources, lead: Lead, servers: TestServer[]): Promise<void> {
  assert.ok(count('Timeout') <= before.timers, 'no timer is left once the fetch has settled');
  for (const s of lead.opened) assert.equal(s.destroyed, true, 'every connection the fetch opened is destroyed');
  const deadline = Date.now() + 3000;
  for (;;) {
    const open = servers.flatMap((s) => s.sockets).filter((s) => !s.closed).length;
    if (open === 0 && count('TCPSocketWrap') <= before.sockets) return;
    if (Date.now() > deadline) assert.fail(`after the fetch, ${open} server-side connections are still open and the process holds ${count('TCPSocketWrap')} sockets (before: ${before.sockets})`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

/** The header names of a request, lowercase, in order. */
export function headerNames(r: Received): string[] {
  return r.rawHeaders.filter((_, i) => i % 2 === 0).map((h) => h.toLowerCase());
}

/** A request's headers as lowercase name and value. */
export function headerMap(r: Received): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < r.rawHeaders.length; i += 2) out[r.rawHeaders[i]!.toLowerCase()] = r.rawHeaders[i + 1]!;
  return out;
}
