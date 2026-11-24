/**
 * `runApp`: one process that loads one app and serves its instance to the
 * people who share it, each in a browser on each of their devices, and,
 * optionally, to an agent over MCP at the same time. Pages and the agent are
 * thin clients of this process, which is the one place where grants,
 * confirmation and the audit log are enforced.
 *
 * Each person has an address of their own per device, which carries a token
 * of its own. A page opened at an address is that person's session on that
 * device and nobody else's: nothing a page sends can name another person.
 * Paths, all under one address's token `/<token>/`:
 *
 *   GET  /<token>/                          the page
 *   GET  /<token>/app.js, app.css           its script and styles
 *   GET  /<token>/manifest.webmanifest      the web app manifest
 *   GET  /<token>/icon.svg                  the app's icon
 *   GET  /<token>/oad/fonts/<file>          the bundled typefaces
 *   GET  /<token>/events                    server-sent events: `connection`, `view`, `host`
 *   POST /<token>/view/<connection>         one view session protocol message
 *   POST /<token>/answer                    `{ id, answer }` for a request to this person
 *   POST /<token>/info                      `{ part, ... }`: App info, read as this person
 *   POST /<token>/reopen                    `{ allow }`: open again with declined requests allowed
 *   GET  /<token>/files/<uri>               a stored file this instance was given
 *   POST /<token>/upload                    `{ name, mediaType, data }`, data in base64
 *   *    /mcp                               the agent endpoint, with its own bearer token
 */
import { randomBytes, randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { egressOrigins } from '@openappdefinition/inspect';
import { createAgentServer } from '@openappdefinition/mcp';
import type { AgentServer, EndReason } from '@openappdefinition/mcp';
import type { App, ApprovalContext, ApprovalRequest, Approver, Clock, DeclinedAtLoad, Decision, LoadResult, Principal, Surface } from '@openappdefinition/runtime';
import { createSession, serveSession } from '@openappdefinition/view';
import type { LocalSession, SessionServer, ViewTransport } from '@openappdefinition/view';
import { sectionsOf } from '@openappdefinition/web';
import { agentPrincipal, delegateToAgent, hasAgentSurface } from './agent.ts';
import type { AgentOptions, Delegation } from './agent.ts';
import { DEFAULT_CLOSE_MS, agentFiles, assembleHost, checkInstance, checkPeople, loadFailure, loadInstance, sameRoles, servedSurfaces, settleWork } from './assemble.ts';
import type { Assembled, HostBounds } from './assemble.ts';
import { openAppData } from './data.ts';
import type { AppData } from './data.ts';
import { jsonCopy, validateDecisions } from './decisions.ts';
import { HostError, messageOf } from './errors.ts';
import { SECURITY_HEADERS, Secret, discardBody, headerChecks, isJsonContentType, json, listen, notFound, plain, readBody } from './http.ts';
import type { Listening } from './http.ts';
import { answerInfo } from './info.ts';
import { pageInteractions } from './interactions.ts';
import { FILE_CSP, PAGE_CSS, fontFiles, iconSvg, manifestJson, pageBundle, pageCsp, pageHtml } from './page.ts';
import type { PageData } from './page.ts';
import { painterControls } from './painter.ts';
import { HostRequests } from './requests.ts';
import { loadSource } from './source.ts';
import type { AppSource, LoadedSource, Person } from './source.ts';
import { terminalText } from './text.ts';

export interface RunLimits {
  /** Pages connected at once across the addresses of everyone but the owner (event streams). Default 16. */
  streams: number;
  /** Requests waiting for one person at once. Default 16. */
  pendingRequests: number;
  /** Largest POST body other than an upload, in bytes. Default 262144. */
  bodyBytes: number;
  /** Largest upload body, in bytes. Default 14 MiB, enough for the file store's 10 MiB files in base64. */
  uploadBytes: number;
  /** Agent sessions open at once. Default 4. */
  agentSessions: number;
  /** Largest agent request body, in bytes. Default 1 MiB. */
  agentBodyBytes: number;
  /**
   * Requests at the agent endpoint under way at once, from the moment the
   * bearer token is accepted until the response has ended (a body being
   * read, a call that is held, an open stream). Default 8.
   */
  agentRequests: number;
  /**
   * TCP connections open at once. Default 64. It must be at least what
   * everyone but the owner can hold (`streams` + `requests` +
   * `agentRequests`) plus what one address of the owner holds
   * (`streamsPerAddress` + `requestsPerAddress`).
   */
  connections: number;
  /** Pages connected at once at one address (event streams), the owner's included. Default 4. */
  streamsPerAddress: number;
  /** Requests other than event streams under way at once at one address, the owner's included. Default 8. */
  requestsPerAddress: number;
  /** Requests other than event streams under way at once across the addresses of everyone but the owner. Default 24. */
  requests: number;
  /** Uploads one person may have waiting for something to take them. Default 8. */
  waitingUploads: number;
  /** Bytes of uploads one person may have waiting for something to take them. Default 16 MiB. */
  waitingUploadBytes: number;
  /** Uploads under way at once at one address, the owner's included. Default 2. */
  uploadsPerAddress: number;
  /** Uploads under way at once across the addresses of everyone but the owner. Default 4. */
  uploads: number;
}

export interface RunTimeouts {
  /** Longest wait for the owner to review the app's permissions as it opens. Default 600000 ms. */
  approvalMs?: number;
  /** Longest wait for a person's own step (choosing a file, saving one, a capture, sharing). Default 600000 ms. */
  interactionMs?: number;
  /**
   * How long a person's session on a device stays open after their last
   * page there disconnects, so that a reload does not run the app's `close`
   * and `open` rules. Default 3000 ms; 0 closes it at once.
   */
  pageGraceMs?: number;
  /**
   * Longest wait, as the host closes, for work the runtime is running or has
   * waiting (a rule a wake set off, say) before its clock stops, its code
   * worker ends and the last save is written. Default 5000 ms; on the app's
   * clock.
   */
  closeMs?: number;
  /**
   * How long a connection may take to send its request's head before it is
   * closed. Default 5000 ms.
   */
  headersMs?: number;
  /** How often connections are checked against `headersMs`. Default 1000 ms. */
  headersCheckMs?: number;
}

/** The agent offered over MCP: `true` for one acting for the owner. */
export type RunAgentOptions = AgentOptions;

export interface RunOptions extends AppSource {
  /** Port to listen on. Default 0: any free port. */
  port?: number;
  /** Serve an agent on the same instance over MCP (streamable HTTP): `true` for the owner's, or `{ for: <person id>, ... }`. */
  agent?: boolean | RunAgentOptions;
  /**
   * Called with each log line. `kind` says what a caller that prints may
   * want to pick out: `'listening'` for a line that says where a person's
   * pages are served, `'agent'` for the line that says where an agent is
   * served, `'unattended'` for a line that says the app runs with no page
   * open; it is absent for every other line.
   */
  log?: (line: string, kind?: LogKind) => void;
  /** Include the addresses, with their tokens, in the listening lines. Default false. */
  logUrl?: boolean;
  timeouts?: RunTimeouts;
  limits?: Partial<RunLimits>;
  /**
   * The time source for the app: `env.now` and `env.today`, `every` rules,
   * flow `after` timers, sourced entries' `refresh.every`, scheduled
   * wake-ups, and the times the grant store and audit log record. Default:
   * the system clock. Pass a `ManualClock` from the runtime package to move
   * time by hand in a test. Two of the host's own waits follow it too: how
   * long an upload waits to be taken (`timeouts.interactionMs`) and how long
   * closing waits for work that is running (`timeouts.closeMs`), so with a
   * clock nobody moves, closing waits for running work for as long as it
   * runs. The others
   * (the permission review, a person's own step, the grace period of a
   * session, the page heartbeat and the delay before writes to the data
   * directory) stay on real time.
   */
  clock?: Clock;
  /**
   * Whether the host starts with a network connection (`env.online`).
   * Default true. While offline, the providers that reach a network or a
   * service fail as an unreachable service would; `setOnline` changes it.
   */
  online?: boolean;
  /** Offers the developer part of App info: the resolution report as it stands and the log as each person's session reads it. Default false. */
  developer?: boolean;
  /** Bounds the runtime leaves to a host (see "Bounds" in the README). Default: the runtime's own. */
  bounds?: HostBounds;
}

export type ReadyResult = { ok: true } | { ok: false; error: HostError };

/** What a log line is about, for the lines a caller that prints may pick out. */
export type LogKind = 'listening' | 'agent' | 'unattended';

/** A replacement answer for one operation: a value to return, or a failure with a message. */
export type ProviderAnswer = { value: unknown } | { error: string };

/** One person's addresses, by device. */
export interface PersonAddresses {
  id: string;
  name: string;
  owner: boolean;
  /** The address of each of their devices, by device name. Each carries a token of its own. */
  urls: Record<string, string>;
}

export interface RunningApp {
  /** The app's name as the definition gives it (`meta.name`), not cleaned: a caller that prints it cleans it. */
  name: string;
  /** The owner's address on their first device. It carries the access token. */
  url: string;
  /** Every person's addresses, the owner first. */
  people: PersonAddresses[];
  /** MCP endpoint and bearer token for an agent, when one is served, and the person it acts for. */
  agent?: { url: string; token: string; for: string };
  /**
   * Resolves once the instance is set up (the owner's load succeeded, or it
   * resumed with no session), or with the error that stopped the owner's
   * load. The server keeps running after a failure so the page can show why.
   */
  ready: Promise<ReadyResult>;
  close(): Promise<void>;
  /** Resolves when the server has stopped. */
  closed: Promise<void>;
  /**
   * Goes offline or back online: the providers that reach a network or a
   * service fail as unreachable (or work again), their events stop (or
   * resume), and `env.online` changes for the running app at once.
   */
  setOnline(online: boolean): void;
  /**
   * Delivers an event of a capability as its provider would, to the app's
   * subscriptions under `alias` (or a dotted part key such as
   * `savings.bank`). The runtime checks it like any capability event.
   * Returns how many subscriptions heard it. Throws a `HostError`
   * (`host.options`) when the app declares no such capability or event.
   */
  deliver(alias: string, event: string, payload: unknown): number;
  /**
   * Replaces the answer of one operation from now on: `{ value }` returns
   * that value, `{ error }` fails the call with that message, `undefined`
   * gives the provider its own answers back. The call is still checked
   * against the app's grants first. Throws a `HostError` (`host.options`)
   * when the app declares no such capability or operation.
   */
  answer(alias: string, operation: string, answer: ProviderAnswer | undefined): void;
  /**
   * Takes a member's access away during the run (the runtime's
   * `Host.dismiss`): their sessions and their agent's end at once, their
   * pages are told so, and every address of theirs answers from then on as
   * an address nobody has, whether a page was open there or not. Throws a `HostError` (`host.options`) for the owner
   * and for an id that is not one of the people. A person still listed at
   * the next start is admitted again then.
   */
  dismiss(personId: string): void;
}

export const DEFAULT_LIMITS: Readonly<RunLimits> = Object.freeze({
  streams: 16,
  pendingRequests: 16,
  bodyBytes: 256 * 1024,
  uploadBytes: 14 * 1024 * 1024,
  agentSessions: 4,
  agentBodyBytes: 1024 * 1024,
  agentRequests: 8,
  connections: 64,
  streamsPerAddress: 4,
  requestsPerAddress: 8,
  requests: 24,
  waitingUploads: 8,
  waitingUploadBytes: 16 * 1024 * 1024,
  uploadsPerAddress: 2,
  uploads: 4,
});

/**
 * Bytes of upload bodies kept to be read and thrown away unread since the
 * process started, over every server it runs: a test can show with it that
 * a refused upload's body was never gathered, parsed or decoded.
 */
export const uploadBodies = { gathered: 0, discarded: 0 };

/** The most of an upload's body that is not its content in base64: the name, the media type and the JSON around them. */
const UPLOAD_OVERHEAD = 16 * 1024;

const MAX_STREAM_BUFFER = 32 * 1024 * 1024;
const DEFAULT_PAGE_GRACE_MS = 3_000;
const DEFAULT_HEADERS_MS = 5_000;
const DEFAULT_HEADERS_CHECK_MS = 1_000;
const HEARTBEAT_MS = 15_000;
const INLINE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'audio/mpeg', 'audio/mp4', 'audio/wav', 'audio/ogg', 'audio/webm', 'video/mp4', 'video/webm']);
const MAX_ALLOW = 64;

function positiveInt(v: unknown, fallback: number, what: string): number {
  if (v === undefined) return fallback;
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 1) throw new HostError('host.options', `${what} must be a positive whole number.`);
  return v;
}

function wholeMs(v: unknown, fallback: number, what: string): number {
  if (v === undefined) return fallback;
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0 || v > 2_147_483_647) throw new HostError('host.options', `${what} must be a whole number of milliseconds.`);
  return v;
}

function readLimits(limits: Partial<RunLimits> | undefined): RunLimits {
  const out = { ...DEFAULT_LIMITS };
  if (limits === undefined) return out;
  for (const key of Object.keys(DEFAULT_LIMITS) as (keyof RunLimits)[]) out[key] = positiveInt(limits[key], DEFAULT_LIMITS[key], `limits.${key}`);
  // What everyone but the owner can hold, and what one address of the owner holds, fit in the connections together, so the owner is never kept out.
  const others = out.streams + out.requests + out.agentRequests;
  const owners = out.streamsPerAddress + out.requestsPerAddress;
  if (others + owners > out.connections) {
    throw new HostError(
      'host.options',
      `limits.connections (${out.connections}) must be at least limits.streams + limits.requests + limits.agentRequests (${others}, what everyone but the owner can hold) plus limits.streamsPerAddress + limits.requestsPerAddress (${owners}, what one address of the owner holds), so ${others + owners}. Raise limits.connections or lower the others.`,
    );
  }
  return out;
}

/** A log that never throws and never sees more than one line at a time. */
export function safeLog(log: ((line: string, kind?: LogKind) => void) | undefined): (line: string, kind?: LogKind) => void {
  return (line, kind) => {
    if (log === undefined) return;
    try {
      if (kind === undefined) log(line.replace(/[\r\n]+/g, ' '));
      else log(line.replace(/[\r\n]+/g, ' '), kind);
    } catch {
      // A failing log never stops the host.
    }
  };
}

function principalOf(p: Principal): Record<string, unknown> {
  return jsonCopy(p, 8192) as Record<string, unknown>;
}

/** The person a principal acts for, at the end of its chain. */
function personIdOf(p: Principal | undefined): string | undefined {
  for (let q: Principal | null | undefined = p, i = 0; q !== null && q !== undefined && i < 32; q = q.onBehalfOf, i++) {
    if (q.kind === 'person') return q.id;
  }
  return undefined;
}

/** `Content-Disposition` for a stored file: inline only for media a browser shows without running anything. */
function disposition(name: string, mediaType: string): string {
  const type = mediaType.split(';')[0]!.trim().toLowerCase();
  const kind = INLINE_TYPES.has(type) ? 'inline' : 'attachment';
  const ascii = name.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 100) || 'file';
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

function strictBase64(text: string): Buffer | undefined {
  if (text.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) return undefined;
  const bytes = Buffer.from(text, 'base64');
  return bytes.toString('base64') === text ? bytes : undefined;
}

/**
 * Whether a failed load left a required request unanswered that this person
 * answers (the owner any, a member their own): the sheet was closed or not
 * answered in time, which decides nothing, so it can be shown again.
 */
function leftUnanswered(result: Extract<LoadResult, { ok: false }>, owner: boolean): boolean {
  const items = Array.isArray(result.report?.items) ? result.report.items : [];
  return items.some((i) => {
    const detail = i.detail as { required?: unknown; personal?: unknown } | undefined;
    return i.kind === 'grant' && i.status === 'missing' && i.note === 'not asked yet' && detail?.required === true && (owner || detail.personal === true);
  });
}

interface Connection {
  id: string;
  seat: Seat;
  res: ServerResponse;
  view?: SessionServer;
  handler?: (text: string) => void;
  heartbeat: ReturnType<typeof setInterval>;
  closed: boolean;
}

type SeatState = 'idle' | 'waiting' | 'loading' | 'ready' | 'declined' | 'failed' | 'ended' | 'unanswered';

/** One person on one device: their address, their pages there and their session. */
interface Seat {
  person: Person;
  device: string;
  token: string;
  secret: Secret;
  page: Buffer;
  pages: Map<string, Connection>;
  state: SeatState;
  status: Record<string, unknown>;
  app?: App;
  presenter?: LocalSession;
  declined?: DeclinedAtLoad;
  /** Opening and closing the session, one after another. */
  chain: Promise<void>;
  visualOpen: boolean;
  graceTimer?: ReturnType<typeof setTimeout>;
  /** Set while the host itself ends the session, so its end is not reported as lost access. */
  disposing: boolean;
  /** Requests other than event streams under way at this address. */
  requests: number;
  /** Uploads under way at this address: admitted, their body being read. */
  uploads: number;
}

interface AgentSession {
  transport: StreamableHTTPServerTransport;
  served: AgentServer;
  app: App;
  /** When the session was last used, for closing the least recently used one when all are taken. */
  used: number;
}

class AppServer {
  readonly agentToken: string | undefined;
  private readonly agentSecret: Secret | undefined;
  private readonly source: LoadedSource;
  private readonly data: AppData;
  private readonly assembled: Assembled;
  private readonly limits: RunLimits;
  private readonly log: (line: string, kind?: LogKind) => void;
  private readonly requests: HostRequests;
  /** The words of the last upload refused for each person, which a step that person has open fails with. */
  private readonly refusedUploads = new Map<string, string>();
  readonly seats: Seat[] = [];
  private readonly connections = new Map<string, Connection>();
  private readonly agentSessions = new Map<string, AgentSession>();
  /** Requests at the agent endpoint under way now. */
  private agentRequests = 0;
  /** Agent sessions being started now, not open yet: they hold their place among `limits.agentSessions`. */
  private agentStarting = 0;
  /** The people whose access was taken away during this run: none of their addresses answers again. */
  private readonly withoutAccess = new Set<string>();
  private readonly statics: Map<string, { type: string; body: Buffer }>;
  private readonly approvalMs: number;
  private readonly agent: Principal | undefined;
  readonly agentFor: Person | undefined;
  private readonly agentOptions: AgentOptions | undefined;
  private readonly developer: boolean;
  private readonly appName: string;
  private listening: Listening | undefined;
  private checks: ReturnType<typeof headerChecks> | undefined;
  /** Whether the instance is set up: the owner's load succeeded, or it resumed with no session. */
  private setUp = false;
  private delegation: Delegation | undefined;
  private readonly serves: Surface[];
  private readonly pageGraceMs: number;
  private closing: Promise<void> | undefined;
  private started: Promise<void> | undefined;
  private resolveClosed!: () => void;
  readonly closed: Promise<void>;
  private resolveReady!: (r: ReadyResult) => void;
  readonly ready: Promise<ReadyResult>;
  /** Set when the agent could not be set up: the endpoint then answers as for an app that serves none. */
  private agentOff = false;
  private readonly closeMs: number;
  private readonly headersMs: number;
  private readonly headersCheckMs: number;

  constructor(parts: {
    source: LoadedSource;
    data: AppData;
    script: string;
    limits: RunLimits;
    log: (line: string, kind?: LogKind) => void;
    approvalMs: number;
    interactionMs: number;
    agent: Principal | undefined;
    agentFor: Person | undefined;
    agentOptions: AgentOptions | undefined;
    clock: Clock | undefined;
    online: boolean;
    pageGraceMs: number;
    developer: boolean;
    bounds: HostBounds | undefined;
    closeMs?: number;
    headersMs?: number;
    headersCheckMs?: number;
  }) {
    this.source = parts.source;
    this.data = parts.data;
    this.limits = parts.limits;
    this.log = parts.log;
    this.approvalMs = parts.approvalMs;
    this.agent = parts.agent;
    this.agentFor = parts.agentFor;
    this.agentOptions = parts.agentOptions;
    this.pageGraceMs = parts.pageGraceMs;
    this.developer = parts.developer;
    this.closeMs = parts.closeMs ?? DEFAULT_CLOSE_MS;
    this.headersMs = parts.headersMs ?? DEFAULT_HEADERS_MS;
    this.headersCheckMs = parts.headersCheckMs ?? DEFAULT_HEADERS_CHECK_MS;
    this.serves = servedSurfaces(this.source, { visual: true, agent: this.agent !== undefined });
    if (this.agent !== undefined) {
      this.agentToken = randomBytes(32).toString('base64url');
      this.agentSecret = new Secret(this.agentToken);
    }
    const meta = (this.source.definition as { meta?: { name?: unknown; icon?: unknown } }).meta ?? {};
    // The app's name as the page's title, cleaned as the terminal cleans text from a definition.
    this.appName = terminalText(typeof meta.name === 'string' ? meta.name : '', 120).trim() || 'App';
    const icon = typeof meta.icon === 'string' ? meta.icon : null;
    const fonts = fontFiles();
    this.statics = new Map([
      ['app.js', { type: 'text/javascript; charset=utf-8', body: Buffer.from(parts.script, 'utf8') }],
      ['app.css', { type: 'text/css; charset=utf-8', body: Buffer.from(PAGE_CSS, 'utf8') }],
      ['manifest.webmanifest', { type: 'application/manifest+json; charset=utf-8', body: Buffer.from(manifestJson(this.appName), 'utf8') }],
      ['icon.svg', { type: 'image/svg+xml', body: Buffer.from(iconSvg(icon), 'utf8') }],
      ...[...fonts].map(([name, body]) => [`oad/fonts/${name}`, { type: 'font/woff2', body }] as [string, { type: string; body: Buffer }]),
    ]);
    const sections = sectionsOf(this.source.definition);
    for (const person of this.source.people) {
      for (const device of person.devices) {
        const token = randomBytes(32).toString('base64url');
        const data: PageData = { name: typeof meta.name === 'string' ? meta.name : '', icon, sections, you: person.id, developer: this.developer };
        this.seats.push({
          person,
          device,
          token,
          secret: new Secret(token),
          page: Buffer.from(pageHtml(this.appName, data), 'utf8'),
          pages: new Map(),
          state: 'idle',
          status: { type: 'status', state: 'loading' },
          chain: Promise.resolve(),
          visualOpen: false,
          disposing: false,
          requests: 0,
          uploads: 0,
        });
      }
    }
    this.closed = new Promise((r) => (this.resolveClosed = r));
    this.ready = new Promise((r) => (this.resolveReady = r));
    this.requests = new HostRequests({
      maxPending: this.limits.pendingRequests,
      connected: (person) => this.pagesOf(person).length,
      send: (person, m) => {
        const text = JSON.stringify(m);
        for (const conn of this.pagesOf(person)) this.send(conn, 'host', text);
      },
      log: this.log,
    });
    const approver: Approver = { decide: (requests, ctx) => this.approve(requests, ctx) };
    const people = this.source.people;
    this.assembled = assembleHost(this.source, this.data, {
      approver,
      interactions: pageInteractions({
        requests: this.requests,
        files: () => this.assembled.files,
        waiting: (id, person) => this.assembled.uploads.waitsFor(id, person),
        timeoutMs: parts.interactionMs,
        log: this.log,
        refusedUpload: (person) => {
          const why = this.refusedUploads.get(person);
          this.refusedUploads.delete(person);
          return why;
        },
      }),
      controls: painterControls(),
      surfaces: this.serves,
      online: parts.online,
      config: this.source.config,
      people: () => people.map((p) => p.id),
      ...(parts.bounds === undefined ? {} : { bounds: parts.bounds }),
      ...(parts.clock === undefined ? {} : { clock: parts.clock }),
      // Shared among several people, the instance's optional requests are put to the owner at install, since no member can answer them.
      ...(people.length > 1 ? { askOptional: 'load' as const } : {}),
      uploads: { timeoutMs: parts.interactionMs, maxFiles: this.limits.waitingUploads, maxBytes: this.limits.waitingUploadBytes, log: this.log },
      agentSessions: this.limits.agentSessions,
    });
    this.data.audit.onAppend((record) => {
      // Access may have changed: tell the agent adapters once the grant store has finished.
      if (typeof record.kind === 'string' && (record.kind.startsWith('grant.') || record.kind === 'access')) setImmediate(() => this.refreshAgents());
    });
  }

  private pagesOf(person: string): Connection[] {
    const out: Connection[] = [];
    for (const seat of this.seats) if (seat.person.id === person && seat.state !== 'ended') out.push(...seat.pages.values());
    return out;
  }

  urlOf(seat: Seat): string {
    return `${this.listening!.origin}/${seat.token}/`;
  }

  /** The app's name as the definition gives it, not cleaned. */
  get definitionName(): string {
    const name = (this.source.definition as { meta?: { name?: unknown } }).meta?.name;
    return typeof name === 'string' ? name : '';
  }

  get agentUrl(): string {
    return `${this.listening!.origin}/mcp`;
  }

  get owner(): Person {
    return this.source.people[0]!;
  }

  setOnline(online: boolean): void {
    if (typeof online !== 'boolean') throw new HostError('host.options', 'setOnline takes true or false.');
    if (online === this.assembled.online) return;
    this.assembled.setOnline(online);
    this.log(online ? 'the host is online again' : 'the host is offline: services cannot be reached');
  }

  deliver(alias: string, event: string, payload: unknown): number {
    return this.assembled.deliver(alias, event, payload);
  }

  answer(alias: string, operation: string, answer: ProviderAnswer | undefined): void {
    this.assembled.answer(alias, operation, answer);
  }

  dismiss(personId: string): void {
    const person = typeof personId === 'string' ? this.source.people.find((p) => p.id === personId) : undefined;
    if (person === undefined) throw new HostError('host.options', 'Only one of the people of this app can be dismissed.');
    if (person.owner) throw new HostError('host.options', `The owner, ${terminalText(person.name, 80)}, set the app up and owns it, so their access cannot be taken away.`);
    const revoked = this.assembled.host.dismiss({ id: this.data.appId, instance: this.data.instance }, { id: person.id, kind: 'person' });
    this.log(revoked.length > 0 ? `${person.name}'s access was taken away while the app runs` : `${person.name} held no access to take away`);
    this.accessEnded(person, 'dismissed');
  }

  /**
   * A person's access was taken away: every address of theirs is ended at
   * once, whether a session or a page is open there or not, what waits for
   * their answer is refused, their waiting uploads are removed, and an agent
   * acting for them is served no more.
   */
  private accessEnded(person: Person, reason: string): void {
    if (this.withoutAccess.has(person.id)) return;
    this.withoutAccess.add(person.id);
    for (const seat of this.seats) if (seat.person.id === person.id) this.endSeat(seat, reason);
    this.requests.refuseAll(person.id);
    this.refusedUploads.delete(person.id);
    const removed = this.assembled.uploads.removeAll(person.id);
    if (removed > 0) this.log(`${removed} file${removed === 1 ? '' : 's'} chosen earlier and not used yet ${removed === 1 ? 'was' : 'were'} removed`);
    if (this.agentFor?.id === person.id && this.agent !== undefined && !this.agentOff) {
      this.agentOff = true;
      this.log("the agent's person no longer has access, so the agent is served no more");
      // The runtime ends the agent's sessions itself; any it has not ended by the next turn is closed here.
      setImmediate(() => {
        for (const [id, s] of [...this.agentSessions]) {
          this.agentSessions.delete(id);
          this.log("the agent's session ended, so its connection was closed");
          void s.transport.close().catch(() => {});
          void s.served.close().catch(() => {});
          void s.app.dispose().catch(() => {});
        }
      });
    }
  }

  async listen(port: number): Promise<void> {
    try {
      this.listening = await listen((req, res) => this.handle(req, res), { port, maxConnections: this.limits.connections, headersTimeoutMs: this.headersMs, checkIntervalMs: this.headersCheckMs });
    } catch (e) {
      throw new HostError('host.listen', `The server could not listen on 127.0.0.1:${port}: ${messageOf(e)}`, { cause: e });
    }
    const l = this.listening;
    this.checks = headerChecks(() => l.host, () => l.origin);
  }

  start(): void {
    this.started = this.begin().catch((e: unknown) => {
      const error = e instanceof HostError ? e : new HostError('host.load', `The app could not be opened: ${messageOf(e)}`, { cause: e });
      this.log(`error: ${error.message.split('\n')[0]}`);
      this.resolveReady({ ok: false, error });
    });
  }

  // Starting

  /**
   * An instance that may run with nobody present starts again with no
   * session and asks nobody anything; otherwise the owner's session on their
   * first device is loaded, which asks the owner what the app needs.
   */
  private async begin(): Promise<void> {
    const ref = { id: this.data.appId, instance: this.data.instance };
    if (this.data.grants.owner(ref) !== undefined) {
      const resumed = await this.assembled.host.resume(this.source.definition, this.data.instance);
      if (this.closing !== undefined) return;
      if (resumed.ok) {
        this.log('the app is running with no page open: it holds permission to run in the background', 'unattended');
        await this.instanceSetUp();
        return;
      }
    }
    const seat = this.seats.find((s) => s.person.owner)!;
    await this.loadSeat(seat);
  }

  /** The owner's load succeeded or the instance resumed: people are admitted or dismissed, the agent is given access, and waiting pages open. */
  private async instanceSetUp(): Promise<void> {
    if (this.setUp) return;
    const notAdmitted = this.syncPeople();
    if (this.agent !== undefined && this.agentFor !== undefined) {
      try {
        this.delegation = delegateToAgent(this.data.grants, { id: this.data.appId, instance: this.data.instance }, this.source.linked, this.agentFor.principal, this.agent, this.agentOptions);
        if (this.delegation.ignored.length > 0) this.log(`the agent surface does not offer ${this.delegation.ignored.length} of the names asked for; they were left out`);
        this.log(`the agent may use ${this.delegation.actions.length} tools and read ${this.delegation.resources.length} resources`);
      } catch (e) {
        // The agent never keeps the people out: none is served, and the app opens as if none had been asked for.
        this.delegation = undefined;
        this.agentOff = true;
        this.log(`error: no agent is served: ${messageOf(e).split('\n')[0]}`);
      }
    }
    this.setUp = true;
    this.resolveReady(notAdmitted === undefined ? { ok: true } : { ok: false, error: notAdmitted });
    // Waiting pages open, and so do the owner's other devices whose page shows a decline or an unanswered sheet that no longer holds.
    for (const seat of this.seats) if (seat.state === 'waiting' || (seat.pages.size > 0 && (seat.state === 'idle' || seat.state === 'declined' || seat.state === 'unanswered'))) void this.openSeat(seat);
  }

  /**
   * Admits the people given with their roles, and dismisses anyone admitted
   * before who is no longer among them, both worked out against the owner
   * the instance holds, so a person who is listed is never dismissed. A
   * person who could not be given access is the error `ready` carries.
   */
  private syncPeople(): HostError | undefined {
    const ref = { id: this.data.appId, instance: this.data.instance };
    const owner = this.data.grants.owner(ref);
    if (owner === undefined) return undefined;
    let failure: HostError | undefined;
    const host = this.assembled.host;
    const members = this.data.grants.list({ kind: 'access', app: ref, valid: true }).filter((g) => g.holder.kind === 'person' && g.holder.id !== owner.id && g.issuer.id === owner.id);
    // Someone whose access was taken away during this run stays without it until the next start.
    const wanted = new Map(this.source.people.filter((p) => p.id !== owner.id && !this.withoutAccess.has(p.id)).map((p) => [p.id, p]));
    for (const m of members) {
      if (wanted.has(m.holder.id)) continue;
      host.dismiss(ref, { id: m.holder.id, kind: 'person' });
      this.log(`${m.holder.id} is no longer one of the people of this app, so their access was taken away`);
    }
    for (const p of wanted.values()) {
      const held = members.find((m) => m.holder.id === p.id);
      const roles = p.roles ?? [];
      if (held !== undefined && sameRoles(held.roles as string[] | undefined, roles)) continue;
      try {
        host.admit(ref, p.principal, { roles });
        this.log(`${p.name} was given access${roles.length > 0 ? ` with the roles ${roles.join(', ')}` : ''}`);
      } catch (e) {
        this.log(`error: ${p.name} could not be given access: ${messageOf(e)}`);
        failure ??= new HostError('host.load', `${terminalText(p.name, 80)} could not be given access: ${messageOf(e)}`, { cause: e });
      }
    }
    return failure;
  }

  // Sessions

  private setStatus(seat: Seat, status: Record<string, unknown>): void {
    seat.status = { type: 'status', ...status };
    const text = JSON.stringify(seat.status);
    for (const conn of seat.pages.values()) this.send(conn, 'host', text);
  }

  /** Opens (or joins) the session of a seat whose page connected. */
  private openSeat(seat: Seat): Promise<void> {
    if (this.closing !== undefined) return Promise.resolve();
    switch (seat.state) {
      case 'ready':
        return this.startPresenter(seat);
      case 'idle':
      case 'failed':
      case 'waiting':
      case 'unanswered':
      case 'declined':
        if (!this.setUp && !seat.person.owner) {
          if (seat.state !== 'waiting') {
            seat.state = 'waiting';
            this.setStatus(seat, { state: 'waiting', owner: this.owner.name });
          }
          return Promise.resolve();
        }
        if (!this.setUp && seat.person.owner && this.seats.some((s) => s.person.owner && s.state === 'loading')) {
          // The owner's first load is under way on another device; this one opens once it is set up.
          seat.state = 'waiting';
          this.setStatus(seat, { state: 'loading' });
          return Promise.resolve();
        }
        return this.loadSeat(seat);
      default:
        return Promise.resolve();
    }
  }

  private async loadSeat(seat: Seat, allow?: string[]): Promise<void> {
    seat.state = 'loading';
    seat.declined = undefined;
    this.setStatus(seat, { state: 'loading' });
    const owner = seat.person.owner;
    const result: LoadResult = await loadInstance(this.assembled, this.source, this.data, {
      principal: seat.person.principal,
      device: seat.device,
      ...(allow === undefined ? {} : { allow }),
      ...(owner && seat.person.roles !== undefined ? { ownerRoles: seat.person.roles } : {}),
    });
    if (this.closing !== undefined || (seat.state as SeatState) === 'ended') {
      if (result.ok) await result.app.dispose().catch(() => {});
      return;
    }
    if (!result.ok) {
      if (result.declined !== undefined) {
        seat.state = 'declined';
        seat.declined = result.declined;
        this.setStatus(seat, { state: 'declined', declined: jsonCopy(result.declined, 4 * 1024 * 1024) ?? { requests: [], others: true } });
      } else if (leftUnanswered(result, owner)) {
        // Closing the sheet decides nothing: the app stays closed for now, and the sheet can be shown again.
        seat.state = 'unanswered';
        this.setStatus(seat, { state: 'unanswered' });
      } else {
        seat.state = 'failed';
        // A person without access is told so in a person's words, never the runtime's; other failures keep the runtime's words.
        const words = !owner && result.error.code === 'instance.forbidden' ? `You do not have access to ${this.appName}. ${terminalText(this.owner.name, 80)} set it up here; ask them for access.` : result.error.message.split('\n')[0];
        this.setStatus(seat, { state: 'failed', message: words });
      }
      this.log(`a session did not open for ${seat.person.name}: ${result.error.message.split('\n')[0]}`);
      if (owner && !this.setUp) {
        const error = loadFailure(result);
        this.resolveReady({ ok: false, error });
      }
      return;
    }
    const app = result.app;
    seat.app = app;
    seat.disposing = false;
    app.onEnd((end) => this.seatEnded(seat, app, end.reason));
    seat.state = 'ready';
    this.log(`a session opened for ${seat.person.name}`);
    if (owner && !this.setUp) await this.instanceSetUp();
    this.setStatus(seat, { state: 'ready' });
    if (seat.pages.size > 0) await this.startPresenter(seat);
    else this.pagesChanged(seat);
  }

  /** The presenter and the visual surface follow the seat's pages: open while one is connected. */
  private startPresenter(seat: Seat): Promise<void> {
    seat.chain = seat.chain
      .then(async () => {
        const app = seat.app;
        if (app === undefined || seat.state !== 'ready' || seat.pages.size === 0 || this.closing !== undefined) return;
        if (!seat.visualOpen && this.serves.includes('visual')) {
          seat.visualOpen = true;
          this.log(`the app is open on a page for ${seat.person.name}`);
          await app.open('visual');
        }
        if (seat.presenter === undefined) {
          const files = this.assembled.files;
          seat.presenter = createSession(app, {
            registry: this.source.registry,
            controls: painterControls(),
            acceptFiles: (list) => Array.isArray(list) && list.every((f) => files.owns(f, app.ref)),
          });
        }
        for (const conn of seat.pages.values()) this.attachView(conn);
      })
      .catch((e: unknown) => this.log(`error: the app's page could not be opened: ${messageOf(e)}`));
    return seat.chain;
  }

  /** Ends a seat's session after its last page has gone (and the grace period after it). */
  private stopSeat(seat: Seat): Promise<void> {
    seat.chain = seat.chain
      .then(async () => {
        if (seat.pages.size > 0 || seat.graceTimer !== undefined) return;
        const app = seat.app;
        const presenter = seat.presenter;
        seat.presenter = undefined;
        await presenter?.dispose().catch(() => {});
        if (app === undefined || seat.state !== 'ready') return;
        let background = false;
        try {
          background = app.grants().some((r) => r.status === 'held' && r.request?.traits?.background === true);
        } catch {
          background = false;
        }
        seat.disposing = true;
        if (seat.visualOpen) {
          seat.visualOpen = false;
          await app.close('visual').catch(() => {});
        }
        await app.dispose().catch(() => {});
        seat.app = undefined;
        seat.state = 'idle';
        seat.status = { type: 'status', state: 'loading' };
        this.log(`no page is open for ${seat.person.name} on ${seat.device}, so their session there closed`);
        if (background && this.seats.every((s) => s.app === undefined) && this.agentSessions.size === 0) {
          this.log('the app is running with no page open: it holds permission to run in the background', 'unattended');
        }
      })
      .catch((e: unknown) => this.log(`error: a session could not be closed: ${messageOf(e)}`));
    return seat.chain;
  }

  /**
   * The runtime ended a seat's session: its pages are told once, then its
   * streams end (which frees their places), its presenter goes and its grace
   * timer is cleared, and every later request at its address gets the one 404.
   * When the end means the person no longer has access (`access`,
   * `dismissed`), every address of that person is ended so, not only this one.
   */
  private seatEnded(seat: Seat, app: App, reason: string): void {
    if (seat.app !== app || seat.disposing) return;
    // An end that means the person no longer has access ends every address of theirs; any other ends this one.
    if (reason === 'access' || reason === 'dismissed') this.accessEnded(seat.person, reason);
    else this.endSeat(seat, reason);
  }

  /** Ends one address: see `seatEnded`. Its session, when one is open and still running, is disposed of. */
  private endSeat(seat: Seat, reason: string): void {
    if (seat.state === 'ended') return;
    const app = seat.app;
    seat.app = undefined;
    seat.state = 'ended';
    seat.visualOpen = false;
    if (seat.graceTimer !== undefined) {
      clearTimeout(seat.graceTimer);
      seat.graceTimer = undefined;
    }
    this.log(app !== undefined ? `the session of ${seat.person.name} on ${seat.device} ended (${reason})` : `the address of ${seat.person.name} on ${seat.device} was ended (${reason})`);
    this.setStatus(seat, { state: 'ended', reason });
    // After whatever is opening or closing the session now, and after the presenter's last tree, which carries the end, has gone out.
    seat.chain = seat.chain.then(async () => {
      await new Promise((r) => setImmediate(r));
      for (const conn of [...seat.pages.values()]) this.drop(conn);
      const presenter = seat.presenter;
      seat.presenter = undefined;
      await presenter?.dispose().catch(() => {});
      if (app !== undefined) {
        seat.disposing = true;
        await app.dispose().catch(() => {});
      }
    });
  }

  /** Follows a seat's pages connecting or going away. */
  private pagesChanged(seat: Seat): void {
    if (this.closing !== undefined) return;
    if (seat.pages.size > 0) {
      if (seat.graceTimer !== undefined) {
        clearTimeout(seat.graceTimer);
        seat.graceTimer = undefined;
      }
      void this.openSeat(seat);
      return;
    }
    if (seat.state !== 'ready' || seat.graceTimer !== undefined) return;
    // A session no page has opened yet (the owner's, loaded as the host starts) waits for one.
    if (!seat.visualOpen && seat.presenter === undefined) return;
    if (this.pageGraceMs === 0) {
      void this.stopSeat(seat);
      return;
    }
    seat.graceTimer = setTimeout(() => {
      seat.graceTimer = undefined;
      void this.stopSeat(seat);
    }, this.pageGraceMs);
    seat.graceTimer.unref();
  }

  // Requests to a person

  private async approve(requests: ApprovalRequest[], ctx: ApprovalContext): Promise<Record<string, Decision>> {
    const asked = Array.isArray(requests) ? requests : [];
    const person = personIdOf(ctx?.principal);
    if (person === undefined || !this.source.people.some((p) => p.id === person)) return {};
    const name = this.source.people.find((p) => p.id === person)!.name;
    // As the app opens, the person is waited for; at any other moment they are present, or not asked.
    const waitForPage = ctx.moment === undefined || ctx.moment === 'load' || ctx.moment === 'update';
    // Shared among several people, the optional requests put as the app opens are the instance's, to the owner;
    // a person's own optional requests stay unanswered until their own act first needs them, as with one person.
    const list = waitForPage && this.source.people.length > 1 ? asked.filter((r) => r.required || r.personal !== true) : asked;
    if (list.length === 0) return {};
    this.log(`asking ${name} to review ${list.length} permission${list.length === 1 ? '' : 's'} in the browser`);
    const message = {
      requests: jsonCopy(list, 4 * 1024 * 1024) ?? [],
      app: jsonCopy(ctx.app, 4096),
      principal: principalOf(ctx.principal),
      meta: ctx.meta ?? { name: '', description: '' },
      ...(ctx.moment === undefined ? {} : { moment: ctx.moment }),
    };
    const refusal: Record<string, Decision> = {};
    const decisions = await this.requests.ask(person, 'approve', message, {
      timeoutMs: this.approvalMs,
      waitForPage,
      refusal,
      validate: (raw) => validateDecisions(list, raw, (n) => this.log(`an answer to a permission review held ${n} value${n === 1 ? '' : 's'} that ${n === 1 ? 'is' : 'are'} neither a decline nor a narrowing of the request, so ${n === 1 ? 'it stays' : 'they stay'} unanswered`)),
    });
    if (decisions === refusal) {
      this.log(`the permission review was not answered by ${name}, so nothing was decided`);
      return decisions;
    }
    const given = Object.values(decisions).filter((d) => d !== false).length;
    const declined = Object.keys(decisions).length - given;
    const open = list.length - given - declined;
    this.log(`permissions reviewed by ${name}: ${given} given, ${declined} declined${open > 0 ? `, ${open} left unanswered` : ''}`);
    return decisions;
  }

  private refreshAgents(): void {
    for (const s of this.agentSessions.values()) {
      try {
        s.served.refresh();
      } catch {
        // The next request reflects the change anyway.
      }
    }
  }

  // Pages

  private send(conn: Connection, event: string, data: string): void {
    if (conn.closed) return;
    if (conn.res.writableLength > MAX_STREAM_BUFFER) {
      // A page that does not keep up is dropped; it reconnects and starts from the current tree.
      this.drop(conn);
      return;
    }
    conn.res.write(`event: ${event}\ndata: ${data}\n\n`);
  }

  private attachView(conn: Connection): void {
    const presenter = conn.seat.presenter;
    if (presenter === undefined || conn.view !== undefined || conn.closed) return;
    const transport: ViewTransport = {
      send: (text) => this.send(conn, 'view', text),
      listen: (handler) => {
        conn.handler = handler;
        return () => {
          if (conn.handler === handler) conn.handler = undefined;
        };
      },
    };
    conn.view = serveSession(presenter, transport, { maxMessageLength: 65536, maxPending: 64 });
  }

  private drop(conn: Connection): void {
    if (conn.closed) return;
    conn.closed = true;
    clearInterval(conn.heartbeat);
    try {
      conn.view?.close();
    } catch {
      // Already closed.
    }
    this.connections.delete(conn.id);
    conn.seat.pages.delete(conn.id);
    try {
      conn.res.end();
    } catch {
      // The socket is gone.
    }
    if (this.closing === undefined) {
      this.log(`a page disconnected for ${conn.seat.person.name} (${conn.seat.pages.size} open)`);
      this.pagesChanged(conn.seat);
    }
  }

  /** What the addresses of everyone but the owner hold together, so that no member can keep the owner out. */
  private membersHold(count: (seat: Seat) => number): number {
    let n = 0;
    for (const seat of this.seats) if (!seat.person.owner) n += count(seat);
    return n;
  }

  /**
   * Counts a request other than an event stream while it is under way at its
   * address. Refused with 503 when the address holds as many as it may, or
   * when the people other than the owner hold as many as they may together.
   */
  private admitRequest(seat: Seat, res: ServerResponse): boolean {
    if (seat.requests >= this.limits.requestsPerAddress || (!seat.person.owner && this.membersHold((s) => s.requests) >= this.limits.requests)) {
      plain(res, 503, 'Too many requests are under way at this address. Try again in a moment.');
      return false;
    }
    seat.requests++;
    res.once('close', () => seat.requests--);
    return true;
  }

  private openStream(seat: Seat, req: IncomingMessage, res: ServerResponse): void {
    if (seat.pages.size >= this.limits.streamsPerAddress || (!seat.person.owner && this.membersHold((s) => s.pages.size) >= this.limits.streams)) {
      plain(res, 503, 'Too many pages are open for this app. Close one and reload.');
      return;
    }
    res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'text/event-stream; charset=utf-8', 'X-Accel-Buffering': 'no' });
    res.write('retry: 2000\n\n');
    const conn: Connection = {
      id: randomUUID(),
      seat,
      res,
      closed: false,
      heartbeat: setInterval(() => {
        if (!conn.closed) res.write(': keep-alive\n\n');
      }, HEARTBEAT_MS),
    };
    conn.heartbeat.unref();
    this.connections.set(conn.id, conn);
    seat.pages.set(conn.id, conn);
    req.on('close', () => this.drop(conn));
    res.on('error', () => this.drop(conn));
    this.send(conn, 'connection', JSON.stringify({ id: conn.id }));
    this.send(conn, 'host', JSON.stringify(seat.status));
    if (seat.state !== 'ended') for (const m of this.requests.waiting(seat.person.id)) this.send(conn, 'host', JSON.stringify(m));
    this.log(`a page connected for ${seat.person.name} (${seat.pages.size} open)`);
    this.pagesChanged(seat);
  }

  // Routing

  /** The seat whose token begins the path. Every seat's token is compared, in constant time each. */
  private seatOf(segment: string | undefined): Seat | undefined {
    let found: Seat | undefined;
    for (const seat of this.seats) if (seat.secret.matches(segment) && found === undefined) found = seat;
    return found;
  }

  private handle(req: IncomingMessage, res: ServerResponse): void {
    if (this.closing !== undefined || this.checks === undefined || !this.checks(req)) return notFound(res);
    const target = req.url ?? '';
    if (!target.startsWith('/') || target.length > 4096 || target.includes('?') || target.includes('#')) return notFound(res);
    if (target === '/mcp') {
      if (this.agentSecret === undefined || this.agentOff) return notFound(res);
      void this.mcp(req, res).catch((e: unknown) => {
        this.log(`error: an agent request failed: ${messageOf(e)}`);
        if (!res.headersSent) json(res, 500, { jsonrpc: '2.0', error: { code: -32603, message: 'Internal error' }, id: null });
        else res.destroy();
      });
      return;
    }
    const segments = target.split('/');
    if (segments.length < 3) return notFound(res);
    const seat = this.seatOf(segments[1]);
    if (seat === undefined) return notFound(res);
    // A session the runtime ended leaves nothing served at its address.
    if (seat.state === 'ended') return notFound(res);
    const rest = segments.slice(2);
    const method = req.method;
    const route = rest.join('/');
    // An event stream is counted as a page; every other request while it is under way, so that no address can hold the connections open.
    if (!(method === 'GET' && route === 'events') && !this.admitRequest(seat, res)) return;
    if (method === 'GET') {
      if (rest.length === 1 && rest[0] === '') return this.page(seat, res);
      if (this.statics.has(route)) {
        const s = this.statics.get(route)!;
        res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': s.type, 'Content-Length': String(s.body.byteLength) });
        res.end(s.body);
        return;
      }
      if (route === 'events') return this.openStream(seat, req, res);
      if (rest.length === 2 && rest[0] === 'files') return this.file(seat, rest[1]!, res);
      return notFound(res);
    }
    if (method === 'POST') {
      const kind = rest.length === 2 && rest[0] === 'view' ? 'view' : rest.length === 1 && ['answer', 'upload', 'info', 'reopen'].includes(rest[0]!) ? rest[0]! : undefined;
      if (kind === undefined) return notFound(res);
      if (!isJsonContentType(req.headers['content-type'])) return plain(res, 415, 'Send JSON.');
      void this.post(seat, kind, rest[1], req, res).catch((e: unknown) => {
        this.log(`error: a request failed: ${messageOf(e)}`);
        if (!res.headersSent) plain(res, 500, 'The request failed.');
      });
      return;
    }
    return notFound(res);
  }

  private page(seat: Seat, res: ServerResponse): void {
    const origins = egressOrigins(this.source.linked)
      .map((o) => o.origin)
      .filter((o): o is string => typeof o === 'string');
    res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': String(seat.page.byteLength), 'Content-Security-Policy': pageCsp(origins) });
    res.end(seat.page);
  }

  private file(seat: Seat, segment: string, res: ServerResponse): void {
    let uri: string;
    try {
      uri = decodeURIComponent(segment);
    } catch {
      return notFound(res);
    }
    if (seat.state === 'ended') return notFound(res);
    const ref = { id: this.data.appId, instance: this.data.instance };
    const f = this.assembled.files.resolve(uri, ref);
    if (f === undefined) return notFound(res);
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': f.mediaType,
      'Content-Length': String(f.bytes.byteLength),
      'Content-Security-Policy': FILE_CSP,
      'Content-Disposition': disposition(f.name, f.mediaType),
    });
    res.end(Buffer.from(f.bytes));
  }

  private async post(seat: Seat, kind: string, param: string | undefined, req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (kind === 'upload') return this.upload(seat, req, res);
    const body = await readBody(req, this.limits.bodyBytes);
    // An address ended while the body arrived answers as every ended address does.
    if (seat.state === 'ended') return notFound(res);
    if (!body.ok) {
      return plain(res, body.status, body.status === 413 ? 'The request is too large.' : 'The request could not be read.');
    }
    if (kind === 'view') {
      // A connection is answered only through the address it was opened at.
      const conn = param === undefined ? undefined : this.connections.get(param);
      if (conn === undefined || conn.seat !== seat) return notFound(res);
      conn.handler?.(body.text);
      res.writeHead(204, SECURITY_HEADERS);
      res.end();
      return;
    }
    let value: unknown;
    try {
      value = JSON.parse(body.text);
    } catch {
      return plain(res, 400, 'The request is not JSON.');
    }
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return plain(res, 400, 'The request is not an object.');
    const v = value as Record<string, unknown>;
    if (kind === 'answer') {
      if (!this.requests.answer(seat.person.id, v['id'], v['answer'])) return plain(res, 409, 'That request is not waiting for an answer.');
      res.writeHead(204, SECURITY_HEADERS);
      res.end();
      return;
    }
    if (kind === 'reopen') return this.reopen(seat, v, res);
    const app = seat.app;
    if (app === undefined || seat.state !== 'ready') return plain(res, 503, 'The app is not open here.');
    const answer = await answerInfo(app, v, { developer: this.developer });
    if (answer === undefined) return plain(res, 400, 'That is not something App info reads.');
    return json(res, 200, answer);
  }

  /**
   * An upload: a file the person chose, handed over by them, which waits
   * until something takes it (see uploads.ts). Everything that can refuse it
   * without its content is looked at before any of the body is kept: the
   * address is open, it has a length within `limits.uploadBytes`, fewer
   * uploads than allowed are under way here and across the members, and
   * the least the file can be, from its length alone, fits in what the
   * person may still have waiting and in the members' share. A body refused
   * so is read and thrown away as it arrives, and then the refusal is sent,
   * so the page receives its words and not a broken connection.
   */
  private async upload(seat: Seat, req: IncomingMessage, res: ServerResponse): Promise<void> {
    const person = seat.person.id;
    const refuse = async (status: number, words: string, remember = true): Promise<void> => {
      await discardBody(req, this.limits.uploadBytes, (n) => (uploadBodies.discarded += n));
      if (seat.state === 'ended') return notFound(res);
      // A step of this person's that the file was chosen for fails with the same words.
      if (remember) this.refusedUploads.set(person, words);
      return plain(res, status, words);
    };
    const before = seat.app;
    if (before === undefined || seat.state !== 'ready') return refuse(503, 'The app is not open here.', false);
    const declared = req.headers['content-length'];
    if (declared === undefined || !/^\d{1,15}$/.test(declared)) return refuse(411, 'The file could not be added: it was sent without its length. Choose it again.');
    const length = Number(declared);
    if (length > this.limits.uploadBytes) return refuse(413, 'The file could not be added: it is larger than this app accepts.');
    if (seat.uploads >= this.limits.uploadsPerAddress || (!seat.person.owner && this.membersHold((s) => s.uploads) >= this.limits.uploads)) {
      return refuse(503, 'The file could not be added: other files are still being sent. Wait for them to finish, then choose this file again.');
    }
    // The least the file can be: its content in base64 is all of the body but at most UPLOAD_OVERHEAD bytes.
    const least = Math.max(0, Math.floor((length - UPLOAD_OVERHEAD) / 4) * 3 - 2);
    try {
      this.assembled.uploads.check(person, least);
      this.assembled.uploads.checkShare(person, before.ref, least);
    } catch (e) {
      return refuse(400, `The file could not be added: ${messageOf(e)}`);
    }
    seat.uploads++;
    res.once('close', () => seat.uploads--);
    const body = await readBody(req, this.limits.uploadBytes, (n) => (uploadBodies.gathered += n));
    if ((seat.state as SeatState) === 'ended') return notFound(res);
    if (!body.ok) return plain(res, body.status, body.status === 413 ? 'The file could not be added: it is larger than this app accepts.' : 'The file could not be added: it did not arrive whole. Choose it again.');
    const app = seat.app;
    if (app === undefined || seat.state !== 'ready') return plain(res, 503, 'The app is not open here.');
    let value: unknown;
    try {
      value = JSON.parse(body.text);
    } catch {
      return plain(res, 400, 'The request is not JSON.');
    }
    const v = (value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
    const { name, mediaType, data } = v;
    if (typeof name !== 'string' || typeof mediaType !== 'string' || typeof data !== 'string') return plain(res, 400, 'A file needs a name, a media type and its content in base64.');
    // What is not the content is bounded, so the length alone bounds the file from below (see above).
    if (Buffer.byteLength(body.text, 'utf8') - data.length > UPLOAD_OVERHEAD) return plain(res, 400, "The file could not be added: its name or media type is too long.");
    const bytes = strictBase64(data);
    if (bytes === undefined) return plain(res, 400, 'The file content is not base64.');
    try {
      const ref = this.assembled.uploads.add({ name, mediaType, bytes: new Uint8Array(bytes) }, app.ref, person);
      this.log('a file was added');
      return json(res, 200, ref);
    } catch (e) {
      const words = `The file could not be added: ${messageOf(e)}`;
      this.refusedUploads.set(person, words);
      return plain(res, 400, words);
    }
  }

  /** Opens a seat again whose load failed on declined requests, with the requests the person turned on allowed. */
  private async reopen(seat: Seat, v: Record<string, unknown>, res: ServerResponse): Promise<void> {
    if (seat.state === 'unanswered' && Object.keys(v).length === 0) {
      // What the app needs went unanswered: it is asked again, and the sheet is shown on this person's pages.
      this.log(`${seat.person.name} asked to see what the app needs again`);
      void this.openSeat(seat);
      return json(res, 200, seat.status);
    }
    const allow = v['allow'];
    const offered = new Set((seat.declined?.requests ?? []).map((r) => r.key));
    if (seat.state !== 'declined' || !Array.isArray(allow) || allow.length === 0 || allow.length > MAX_ALLOW || !allow.every((k) => typeof k === 'string' && offered.has(k))) {
      return plain(res, 409, 'There is nothing to turn on here.');
    }
    this.log(`${seat.person.name} turned on ${allow.length} permission${allow.length === 1 ? '' : 's'} the app needs`);
    await this.loadSeat(seat, [...new Set(allow as string[])]);
    return json(res, 200, seat.status);
  }

  // The agent endpoint

  private async mcp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const auth = req.headers.authorization;
    const bearer = typeof auth === 'string' && auth.startsWith('Bearer ') ? auth.slice(7) : undefined;
    if (!this.agentSecret!.matches(bearer)) return notFound(res);
    // Counted from here until the response has ended, by the endpoint's own bound, before any of the body is read.
    if (this.agentRequests >= this.limits.agentRequests) {
      return json(res, 503, { jsonrpc: '2.0', error: { code: -32000, message: 'Too many agent requests are under way. Try again in a moment.' }, id: null });
    }
    this.agentRequests++;
    res.once('close', () => this.agentRequests--);
    if (!this.setUp || this.delegation === undefined) {
      req.resume();
      return json(res, 503, { jsonrpc: '2.0', error: { code: -32000, message: 'The app is not open yet.' }, id: null });
    }
    const header = req.headers['mcp-session-id'];
    const sid = typeof header === 'string' ? header : undefined;
    if (req.method === 'POST') {
      if (!isJsonContentType(req.headers['content-type'])) return plain(res, 415, 'Send JSON.');
      const body = await readBody(req, this.limits.agentBodyBytes);
      if (!body.ok) {
          return plain(res, body.status, body.status === 413 ? 'The request is too large.' : 'The request could not be read.');
      }
      let message: unknown;
      try {
        message = JSON.parse(body.text);
      } catch {
        return json(res, 400, { jsonrpc: '2.0', error: { code: -32700, message: 'Parse error' }, id: null });
      }
      if (sid !== undefined) {
        const s = this.agentSessions.get(sid);
        if (s === undefined) return json(res, 404, { jsonrpc: '2.0', error: { code: -32001, message: 'Session not found' }, id: null });
        s.used = Date.now();
        await s.transport.handleRequest(req, res, message);
        return;
      }
      if (!isInitializeRequest(message)) return json(res, 400, { jsonrpc: '2.0', error: { code: -32000, message: 'Start a session with initialize first.' }, id: null });
      // Every session belongs to the same agent, so a new one replaces the one used least recently, which an agent that went away without closing leaves behind.
      // Its place is taken before anything is awaited, so that sessions open and sessions being started never number more than the limit.
      let making: Promise<void> | undefined;
      if (this.agentSessions.size + this.agentStarting >= this.limits.agentSessions) {
        if (this.agentSessions.size === 0) return json(res, 503, { jsonrpc: '2.0', error: { code: -32000, message: 'Every agent session is being started now. Try again in a moment.' }, id: null });
        making = this.closeLeastRecentAgentSession();
      }
      this.agentStarting++;
      try {
        await making;
        await this.startAgentSession(req, res, message);
      } finally {
        this.agentStarting--;
      }
      return;
    }
    if (req.method === 'GET' || req.method === 'DELETE') {
      const s = sid === undefined ? undefined : this.agentSessions.get(sid);
      if (s === undefined) return json(res, 404, { jsonrpc: '2.0', error: { code: -32001, message: 'Session not found' }, id: null });
      s.used = Date.now();
      await s.transport.handleRequest(req, res);
      return;
    }
    return notFound(res);
  }

  /**
   * A new MCP session is the agent's own session on the instance, loaded
   * for the agent principal, with an adapter of its own. When the runtime
   * ends it, the connection is closed and never serves again; access given
   * again means a new session and a new adapter.
   */
  private async startAgentSession(req: IncomingMessage, res: ServerResponse, message: unknown): Promise<void> {
    const loaded = await this.assembled.host.load(this.source.definition, { principal: this.agent!, instance: this.data.instance });
    if (!loaded.ok) {
      this.log(`the agent's session did not open: ${loaded.error.message.split('\n')[0]}`);
      return json(res, 503, { jsonrpc: '2.0', error: { code: -32000, message: 'The agent holds no access to this app now.' }, id: null });
    }
    const app = loaded.app;
    let id: string | undefined;
    let transport: StreamableHTTPServerTransport | undefined;
    const served = createAgentServer({
      host: this.assembled.host,
      app,
      // The agent never confirms for itself: the runtime asks its person, through that person's pages.
      confirmation: 'ask',
      files: agentFiles(this.assembled, this.log),
      onEnd: (reason: EndReason) => {
        if (reason === 'ended') {
          this.log("the agent's session ended, so its connection was closed");
          if (id !== undefined) this.agentSessions.delete(id);
          void transport?.close().catch(() => {});
          void served.close().catch(() => {});
        }
        void app.dispose().catch(() => {});
      },
    });
    transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (sessionId) => {
        id = sessionId;
        this.agentSessions.set(sessionId, { transport: transport!, served, app, used: Date.now() });
        this.log(`an agent connected (${this.agentSessions.size} open)`);
      },
    });
    const previous = served.server.onclose;
    served.server.onclose = () => {
      previous?.();
      if (id !== undefined && this.agentSessions.delete(id)) this.log('an agent disconnected');
    };
    await served.server.connect(transport);
    await transport.handleRequest(req, res, message);
    if (id === undefined) {
      await served.close().catch(() => {});
      await app.dispose().catch(() => {});
    }
  }

  private async closeLeastRecentAgentSession(): Promise<void> {
    let oldest: [string, AgentSession] | undefined;
    for (const entry of this.agentSessions) if (oldest === undefined || entry[1].used < oldest[1].used) oldest = entry;
    if (oldest === undefined) return;
    this.agentSessions.delete(oldest[0]);
    this.log('closed the agent session used least recently to make room for a new one');
    await oldest[1].transport.close().catch(() => {});
    await oldest[1].served.close().catch(() => {});
    await oldest[1].app.dispose().catch(() => {});
  }

  // Closing

  close(): Promise<void> {
    this.closing ??= this.shutdown();
    return this.closing;
  }

  private async shutdown(): Promise<void> {
    const server = this.listening?.server;
    const stopped = new Promise<void>((resolve) => {
      if (server === undefined) resolve();
      else server.close(() => resolve());
    });
    this.requests.close();
    for (const seat of this.seats) {
      if (seat.graceTimer !== undefined) {
        clearTimeout(seat.graceTimer);
        seat.graceTimer = undefined;
      }
      this.setStatus(seat, { state: 'closed' });
    }
    for (const conn of [...this.connections.values()]) this.drop(conn);
    for (const s of [...this.agentSessions.values()]) {
      await s.transport.close().catch(() => {});
      await s.served.close().catch(() => {});
      await s.app.dispose().catch(() => {});
    }
    this.agentSessions.clear();
    server?.closeAllConnections();
    await this.started?.catch(() => {});
    for (const seat of this.seats) {
      await seat.chain;
      await seat.presenter?.dispose().catch(() => {});
      seat.presenter = undefined;
      const app = seat.app;
      if (app === undefined) continue;
      seat.disposing = true;
      // `close` rules run once, when the open surface closes.
      if (seat.visualOpen) await app.close('visual').catch(() => {});
      await app.dispose().catch(() => {});
      seat.app = undefined;
    }
    // Work still running (a rule a wake set off, say) finishes before the clock stops and the code worker ends.
    await settleWork(this.assembled, this.data, this.closeMs, this.log);
    this.assembled.dispose();
    await this.data.close();
    await stopped;
    this.resolveReady({ ok: false, error: new HostError('host.load', 'The app was closed before it opened.') });
    this.log('stopped');
    this.resolveClosed();
  }
}

/** Loads an app from disk and serves it to its people in a browser and, optionally, an agent. */
export async function runApp(options: RunOptions): Promise<RunningApp> {
  if (options === null || typeof options !== 'object') throw new HostError('host.options', 'runApp needs options.');
  const port = options.port ?? 0;
  if (typeof port !== 'number' || !Number.isSafeInteger(port) || port < 0 || port > 65535) throw new HostError('host.options', 'port must be a whole number from 0 to 65535.');
  const limits = readLimits(options.limits);
  const approvalMs = positiveInt(options.timeouts?.approvalMs, 600_000, 'timeouts.approvalMs');
  const interactionMs = positiveInt(options.timeouts?.interactionMs, 600_000, 'timeouts.interactionMs');
  const pageGraceMs = wholeMs(options.timeouts?.pageGraceMs, DEFAULT_PAGE_GRACE_MS, 'timeouts.pageGraceMs');
  const closeMs = wholeMs(options.timeouts?.closeMs, DEFAULT_CLOSE_MS, 'timeouts.closeMs');
  const headersMs = positiveInt(options.timeouts?.headersMs, DEFAULT_HEADERS_MS, 'timeouts.headersMs');
  const headersCheckMs = positiveInt(options.timeouts?.headersCheckMs, DEFAULT_HEADERS_CHECK_MS, 'timeouts.headersCheckMs');
  // A request's head comes before its body, so it cannot be given longer than the whole request.
  if (headersMs > 60_000 || headersCheckMs > 60_000) throw new HostError('host.options', 'timeouts.headersMs and timeouts.headersCheckMs must be at most 60000 ms, the time a whole request may take.');
  if (options.online !== undefined && typeof options.online !== 'boolean') throw new HostError('host.options', 'online must be true or false.');
  if (options.developer !== undefined && typeof options.developer !== 'boolean') throw new HostError('host.options', 'developer must be true or false.');
  const log = safeLog(options.log);
  const source = await loadSource(options);
  for (const w of source.warnings) log(`warning: ${w}`);
  let agent: Principal | undefined;
  let agentFor: Person | undefined;
  const agentOptions = typeof options.agent === 'object' && options.agent !== null ? options.agent : undefined;
  if (options.agent !== undefined && options.agent !== false) {
    const forId = agentOptions?.for;
    if (forId !== undefined && (typeof forId !== 'string' || !source.people.some((p) => p.id === forId))) throw new HostError('host.options', "The agent's person must be one of the people.");
    agentFor = forId === undefined ? source.people[0]! : source.people.find((p) => p.id === forId)!;
    agent = agentPrincipal(agentOptions, agentFor.principal);
    if (source.people.some((p) => p.id === agent!.id)) throw new HostError('host.options', "The agent's id must differ from every person's.");
    if (!hasAgentSurface(source.linked)) {
      log('the app has no agent surface, so no agent is served');
      agent = undefined;
      agentFor = undefined;
    }
  }
  const page = await pageBundle();
  if (page.needs.length > 0) log(`warning: the page script uses ${page.needs.join(' and ')}, which its Content Security Policy does not allow`);
  const clock = options.clock;
  if (clock !== undefined && (clock === null || typeof clock !== 'object' || typeof clock.now !== 'function' || typeof clock.setTimer !== 'function' || typeof clock.clearTimer !== 'function')) {
    throw new HostError('host.options', 'clock must have now, setTimer and clearTimer.');
  }
  checkPeople(source);
  const data = await openAppData(source.dataDir, source.linked.definition.id, { log, ...(clock === undefined ? {} : { clock }) });
  let server: AppServer;
  try {
    checkInstance(source, data);
    server = new AppServer({ source, data, script: page.script, limits, log, approvalMs, interactionMs, agent, agentFor, agentOptions, clock, online: options.online !== false, pageGraceMs, developer: options.developer === true, bounds: options.bounds, closeMs, headersMs, headersCheckMs });
    await server.listen(port);
  } catch (e) {
    await data.close();
    throw e;
  }
  const people: PersonAddresses[] = source.people.map((p) => ({
    id: p.id,
    name: p.name,
    owner: p.owner,
    urls: Object.fromEntries(server.seats.filter((s) => s.person === p).map((s) => [s.device, server.urlOf(s)])),
  }));
  for (const p of people) {
    for (const [device, url] of Object.entries(p.urls)) {
      const whose = `${terminalText(p.name, 80)}${p.owner ? ' (owner)' : ''}${Object.keys(p.urls).length > 1 ? ` on ${device}` : ''}`;
      log(options.logUrl === true ? `listening for ${whose} at ${url}` : `listening for ${whose} at ${new URL(url).origin}`, 'listening');
    }
  }
  if (agent !== undefined) log(`serving an agent for ${terminalText(agentFor!.name, 80)} at ${server.agentUrl}`, 'agent');
  if (options.online === false) log('the host starts offline: services cannot be reached');
  if (source.without.length > 0) log(`left unbound: ${source.without.join(', ')}`);
  server.start();
  return new Running(server, people, agent !== undefined && server.agentToken !== undefined ? { url: server.agentUrl, token: server.agentToken, for: agentFor!.id } : undefined);
}

/** What `runApp` returns. The addresses, `ready`, `close` and `closed` are its own fields; the controls are methods. */
class Running implements RunningApp {
  readonly name: string;
  readonly url: string;
  readonly people: PersonAddresses[];
  declare readonly agent?: { url: string; token: string; for: string };
  readonly ready: Promise<ReadyResult>;
  readonly close: () => Promise<void>;
  readonly closed: Promise<void>;
  readonly #server: AppServer;

  constructor(server: AppServer, people: PersonAddresses[], agent: { url: string; token: string; for: string } | undefined) {
    this.#server = server;
    this.name = server.definitionName;
    this.people = people;
    this.url = Object.values(people[0]!.urls)[0]!;
    if (agent !== undefined) this.agent = agent;
    this.ready = server.ready;
    this.close = () => server.close();
    this.closed = server.closed;
  }

  setOnline(online: boolean): void {
    this.#server.setOnline(online);
  }

  deliver(alias: string, event: string, payload: unknown): number {
    return this.#server.deliver(alias, event, payload);
  }

  answer(alias: string, operation: string, answer: ProviderAnswer | undefined): void {
    this.#server.answer(alias, operation, answer);
  }

  dismiss(personId: string): void {
    this.#server.dismiss(personId);
  }
}
