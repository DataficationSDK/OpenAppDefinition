/**
 * `runApp`: one process that loads one app and serves that single running
 * instance to a person in a browser and, optionally, to an agent over MCP at
 * the same time. Both are thin clients of this process, which is the one
 * place where grants, confirmation and the audit log are enforced.
 *
 * Paths, all under the page's access token `/<token>/`:
 *
 *   GET  /<token>/                    the page
 *   GET  /<token>/app.js, app.css     its script and styles
 *   GET  /<token>/events              server-sent events: `connection`, `view`, `host`
 *   POST /<token>/view/<connection>   one view session protocol message
 *   POST /<token>/answer              `{ id, answer }` for a host request
 *   GET  /<token>/info/<what>         `explanation`, `report` or `audit`, as JSON
 *   GET  /<token>/files/<uri>         a stored file this instance was given
 *   POST /<token>/upload              `{ name, mediaType, data }`, data in base64
 *   *    /mcp                         the agent endpoint, with its own bearer token
 */
import { randomBytes, randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { explain, egressOrigins } from '@openappdefinition/inspect';
import { createAgentServer } from '@openappdefinition/mcp';
import type { AgentServer, ConfirmationRequest } from '@openappdefinition/mcp';
import type { App, ApprovalRequest, Approver, Clock, ConfirmPrompt, Decision, LoadResult, Principal, ResolutionReport, Surface } from '@openappdefinition/runtime';
import { createSession, serveSession } from '@openappdefinition/view';
import type { LocalSession, SessionServer, ViewTransport } from '@openappdefinition/view';
import { agentPrincipal, delegateToAgent, hasAgentSurface } from './agent.ts';
import type { AgentOptions, Delegation } from './agent.ts';
import { agentFiles, assembleHost, loadFailure, loadInstance, servedSurfaces, shutDown } from './assemble.ts';
import type { Assembled } from './assemble.ts';
import { openAppData } from './data.ts';
import type { AppData } from './data.ts';
import { jsonCopy, validateConfirmation, validateDecisions } from './decisions.ts';
import { HostError, messageOf } from './errors.ts';
import { SECURITY_HEADERS, Secret, headerChecks, isJsonContentType, json, listen, notFound, plain, readBody } from './http.ts';
import type { Listening } from './http.ts';
import { FILE_CSP, PAGE_CSS, PAGE_HTML, pageBundle, pageCsp } from './page.ts';
import { painterControls } from './painter.ts';
import { HostRequests } from './requests.ts';
import { loadSource } from './source.ts';
import type { AppSource, LoadedSource } from './source.ts';

export interface RunLimits {
  /** Pages connected at once (event streams). Default 4. */
  streams: number;
  /** Host requests waiting for the person at once. Default 16. */
  pendingRequests: number;
  /** Largest POST body other than an upload, in bytes. Default 262144. */
  bodyBytes: number;
  /** Largest upload body, in bytes. Default 14 MiB, enough for the file store's 10 MiB files in base64. */
  uploadBytes: number;
  /** Agent sessions open at once. Default 4. */
  agentSessions: number;
  /** Largest agent request body, in bytes. Default 1 MiB. */
  agentBodyBytes: number;
  /** TCP connections open at once. Default 64. */
  connections: number;
}

export interface RunTimeouts {
  /** Longest wait for the person to review permissions when the app starts. Default 600000 ms. */
  approvalMs?: number;
  /** Longest wait for a confirmation. Default 120000 ms. */
  confirmMs?: number;
  /**
   * How long the app stays open after the last page disconnects, so that a
   * reload does not run its `close` and `open` rules. Default 3000 ms; 0
   * closes it at once.
   */
  pageGraceMs?: number;
}

export interface RunOptions extends AppSource {
  /** Port to listen on. Default 0: any free port. */
  port?: number;
  /** Design mode to start in, such as `dark`; `null` for the base tokens. */
  mode?: string | null;
  /** Serve an agent on the same instance over MCP (streamable HTTP). */
  agent?: boolean | AgentOptions;
  log?: (line: string) => void;
  /** Include the page address, with its token, in the listening line. Default false. */
  logUrl?: boolean;
  timeouts?: RunTimeouts;
  limits?: Partial<RunLimits>;
  /**
   * The time source for the app: `env.now` and `env.today`, `every` rules,
   * flow `after` timers, sourced entries' `refresh.every`, scheduled wake-ups,
   * the runtime's confirmation backstop and the agent adapter's confirmation
   * limit, and the times the grant store and audit log record (so a grant's
   * duration runs on the same clock). Default: the system clock. Pass a
   * `ManualClock` from the runtime package to move time by hand in a test.
   * The host's own waits (the permission review, a confirmation request, the
   * page heartbeat and writes to the data directory) stay on real time.
   */
  clock?: Clock;
  /**
   * Whether the host starts with a network connection (`env.online`).
   * Default true. While offline, the providers that reach a network or a
   * service fail as an unreachable service would; `setOnline` changes it.
   */
  online?: boolean;
}

export type ReadyResult = { ok: true } | { ok: false; error: HostError };

/** A replacement answer for one operation: a value to return, or a failure with a message. */
export type ProviderAnswer = { value: unknown } | { error: string };

export interface RunningApp {
  /** Address to open in a browser. It carries the access token. */
  url: string;
  /** MCP endpoint and bearer token for an agent, when one is served. */
  agent?: { url: string; token: string };
  /**
   * Resolves once the app is loaded and open, or with the error that stopped
   * it. The server keeps running after a failure so the page can show why.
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
   * `savings.bank`). The runtime checks it like any capability event: the
   * payload against the contract, and a grant that covers the event.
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
}

export const DEFAULT_LIMITS: Readonly<RunLimits> = Object.freeze({
  streams: 4,
  pendingRequests: 16,
  bodyBytes: 256 * 1024,
  uploadBytes: 14 * 1024 * 1024,
  agentSessions: 4,
  agentBodyBytes: 1024 * 1024,
  connections: 64,
});

const MAX_STREAM_BUFFER = 32 * 1024 * 1024;
const DEFAULT_PAGE_GRACE_MS = 3_000;
const HEARTBEAT_MS = 15_000;
const MAX_AUDIT_SHOWN = 500;
const MAX_PROMPT_TEXT = 64 * 1024;
/**
 * How much later than the host's own limit the runtime gives up on a confirmation. The host's
 * request ends a confirmation and tells the page so; the runtime's limit is only a backstop, set
 * later so the two never end the same request in either order.
 */
const CONFIRM_BACKSTOP_MS = 5_000;
const INLINE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'audio/mpeg', 'audio/mp4', 'audio/wav', 'audio/ogg', 'audio/webm', 'video/mp4', 'video/webm']);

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
  return out;
}

/** A log that never throws and never sees more than one line at a time. */
export function safeLog(log: ((line: string) => void) | undefined): (line: string) => void {
  return (line) => {
    if (log === undefined) return;
    try {
      log(line.replace(/[\r\n]+/g, ' '));
    } catch {
      // A failing log never stops the host.
    }
  };
}

/** The prompt a page is shown, as plain JSON within a size budget. */
function promptOf(prompt: { action: string; description: string; input: unknown }): Record<string, unknown> {
  const input = jsonCopy(prompt.input, MAX_PROMPT_TEXT);
  return { action: String(prompt.action), description: String(prompt.description), input: input === undefined ? '[too large to show]' : input };
}

function principalOf(p: Principal): Record<string, unknown> {
  return jsonCopy(p, 8192) as Record<string, unknown>;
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

interface Connection {
  id: string;
  res: ServerResponse;
  view?: SessionServer;
  handler?: (text: string) => void;
  heartbeat: ReturnType<typeof setInterval>;
  closed: boolean;
}

interface AgentSession {
  transport: StreamableHTTPServerTransport;
  served: AgentServer;
  /** When the session was last used, for closing the least recently used one when all are taken. */
  used: number;
}

class AppServer {
  readonly token = randomBytes(32).toString('base64url');
  readonly agentToken: string | undefined;
  private readonly pageSecret: Secret;
  private readonly agentSecret: Secret | undefined;
  private readonly source: LoadedSource;
  private readonly data: AppData;
  private readonly assembled: Assembled;
  private readonly limits: RunLimits;
  private readonly log: (line: string) => void;
  private readonly requests: HostRequests;
  private readonly connections = new Map<string, Connection>();
  private readonly agentSessions = new Map<string, AgentSession>();
  private readonly statics: Map<string, { type: string; body: Buffer }>;
  private readonly approvalMs: number;
  private readonly confirmMs: number;
  private readonly mode: string | null;
  private readonly agent: Principal | undefined;
  private readonly agentOptions: AgentOptions | undefined;
  private listening: Listening | undefined;
  private checks: ReturnType<typeof headerChecks> | undefined;
  private app: App | undefined;
  private session: LocalSession | undefined;
  private failure: Extract<LoadResult, { ok: false }> | undefined;
  private delegation: Delegation | undefined;
  private status: Record<string, unknown> = { type: 'status', state: 'loading', message: 'Opening the app…' };
  /** Whether the agent surface was opened (it is, from load, when an agent is served). */
  private agentOpen = false;
  /** Whether the visual surface is open: while a page is connected, and for the grace period after the last one goes. */
  private visualOpen = false;
  private readonly serves: Surface[];
  private readonly pageGraceMs: number;
  private graceTimer: ReturnType<typeof setTimeout> | undefined;
  /** Opening and closing the visual surface, one after another. */
  private surfaceChain: Promise<void> = Promise.resolve();
  private explanation: unknown;
  private closing: Promise<void> | undefined;
  private started: Promise<void> | undefined;
  private resolveClosed!: () => void;
  readonly closed: Promise<void>;
  private resolveReady!: (r: ReadyResult) => void;
  readonly ready: Promise<ReadyResult>;

  constructor(parts: {
    source: LoadedSource;
    data: AppData;
    script: string;
    limits: RunLimits;
    log: (line: string) => void;
    approvalMs: number;
    confirmMs: number;
    mode: string | null;
    agent: Principal | undefined;
    agentOptions: AgentOptions | undefined;
    clock: Clock | undefined;
    online: boolean;
    pageGraceMs: number;
  }) {
    this.source = parts.source;
    this.data = parts.data;
    this.limits = parts.limits;
    this.log = parts.log;
    this.approvalMs = parts.approvalMs;
    this.confirmMs = parts.confirmMs;
    this.mode = parts.mode;
    this.agent = parts.agent;
    this.agentOptions = parts.agentOptions;
    this.pageGraceMs = parts.pageGraceMs;
    this.serves = servedSurfaces(this.source, { visual: true, agent: this.agent !== undefined });
    this.pageSecret = new Secret(this.token);
    if (this.agent !== undefined) {
      this.agentToken = randomBytes(32).toString('base64url');
      this.agentSecret = new Secret(this.agentToken);
    }
    this.statics = new Map([
      ['app.js', { type: 'text/javascript; charset=utf-8', body: Buffer.from(parts.script, 'utf8') }],
      ['app.css', { type: 'text/css; charset=utf-8', body: Buffer.from(PAGE_CSS, 'utf8') }],
    ]);
    this.closed = new Promise((r) => (this.resolveClosed = r));
    this.ready = new Promise((r) => (this.resolveReady = r));
    this.requests = new HostRequests({
      maxPending: this.limits.pendingRequests,
      connected: () => this.connections.size,
      broadcast: (m) => this.broadcast('host', JSON.stringify(m)),
      log: this.log,
    });
    const approver: Approver = { decide: (requests, ctx) => this.approve(requests, ctx) };
    this.assembled = assembleHost(this.source, this.data, {
      approver,
      confirmTimeoutMs: this.confirmMs + CONFIRM_BACKSTOP_MS,
      controls: painterControls(),
      surfaces: this.serves,
      online: parts.online,
      ...(parts.clock === undefined ? {} : { clock: parts.clock }),
    });
    this.data.audit.onAppend((record) => {
      // Access may have changed: tell the agent adapters once the grant store has finished.
      if (typeof record.kind === 'string' && record.kind.startsWith('grant.')) setImmediate(() => this.refreshAgents());
    });
  }

  get url(): string {
    return `${this.listening!.origin}/${this.token}/`;
  }

  get agentUrl(): string {
    return `${this.listening!.origin}/mcp`;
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

  async listen(port: number): Promise<void> {
    try {
      this.listening = await listen((req, res) => this.handle(req, res), { port, maxConnections: this.limits.connections });
    } catch (e) {
      throw new HostError('host.listen', `The server could not listen on 127.0.0.1:${port}: ${messageOf(e)}`, { cause: e });
    }
    const l = this.listening;
    this.checks = headerChecks(() => l.host, () => l.origin);
  }

  start(): void {
    this.started = this.load().catch((e: unknown) => {
      this.fail(e instanceof HostError ? e : new HostError('host.load', `The app could not be opened: ${messageOf(e)}`, { cause: e }));
    });
  }

  // Loading

  private fail(error: HostError): void {
    this.log(`error: ${error.message.split('\n')[0]}`);
    this.setStatus({ state: 'failed', message: error.message.split('\n')[0] });
    this.resolveReady({ ok: false, error });
  }

  private async load(): Promise<void> {
    const result = await loadInstance(this.assembled, this.source, this.data);
    if (this.closing !== undefined) {
      if (result.ok) await shutDown(result.app, []);
      return;
    }
    if (!result.ok) {
      this.failure = result;
      this.fail(loadFailure(result));
      return;
    }
    const app = result.app;
    this.app = app;
    if (this.agent !== undefined) {
      // Offered, the agent surface is served from now on; it does not count as a person having the app open.
      await app.open('agent');
      this.agentOpen = true;
      this.delegation = delegateToAgent(this.data.grants, app.ref, this.source.linked, this.source.person, this.agent, this.agentOptions);
      if (this.delegation.ignored.length > 0) this.log(`the agent surface does not offer ${this.delegation.ignored.length} of the names asked for; they were left out`);
      this.log(`the agent may use ${this.delegation.actions.length} tools and read ${this.delegation.resources.length} resources`);
    }
    const files = this.assembled.files;
    this.session = createSession(app, {
      principal: this.source.person,
      registry: this.source.registry,
      ...(this.mode === null ? {} : { mode: this.mode }),
      controls: painterControls(),
      confirm: (prompt) => this.confirm(prompt, prompt.principal ?? this.source.person),
      acceptFiles: (list) => Array.isArray(list) && list.every((f) => files.owns(f, app.ref)),
    });
    // The visual surface is open while a page is: the pages that connected during the review see the app open, then its first tree.
    await this.syncVisual();
    for (const conn of this.connections.values()) this.attachView(conn);
    this.setStatus({ state: 'ready' });
    this.log('the app is open');
    this.resolveReady({ ok: true });
  }

  private async approve(requests: ApprovalRequest[], ctx: { app: unknown; principal: Principal; meta?: { name: string; description: string } }): Promise<Record<string, Decision>> {
    const list = Array.isArray(requests) ? requests : [];
    this.log(`asking the person to review ${list.length} permission${list.length === 1 ? '' : 's'} in the browser`);
    this.setStatus({ state: 'loading', message: 'Waiting for your decision about the app’s permissions.' });
    const message = {
      requests: jsonCopy(list, 4 * 1024 * 1024) ?? [],
      app: jsonCopy(ctx.app, 4096),
      principal: principalOf(ctx.principal),
      meta: ctx.meta ?? { name: '', description: '' },
    };
    const decisions = await this.requests.ask('approve', message, {
      timeoutMs: this.approvalMs,
      waitForPage: true,
      refusal: {} as Record<string, Decision>,
      validate: (raw) => validateDecisions(list, raw),
    });
    const given = Object.values(decisions).filter((d) => d !== false).length;
    this.log(`permissions reviewed: ${given} given, ${list.length - given} declined`);
    this.setStatus({ state: 'loading', message: 'Opening the app…' });
    return decisions;
  }

  private confirm(prompt: ConfirmPrompt | { action: string; description: string; input: unknown }, principal: Principal): Promise<boolean> {
    this.log(`asking the person to confirm an action ${principal.kind === 'agent' ? 'the agent' : 'they'} started`);
    return this.requests
      .ask('confirm', { prompt: promptOf(prompt), principal: principalOf(principal) }, { timeoutMs: this.confirmMs, refusal: false, validate: validateConfirmation })
      .then((ok) => {
        this.log(ok ? 'the action was confirmed' : 'the action was not confirmed');
        return ok;
      });
  }

  private confirmForAgent(request: ConfirmationRequest, signal: AbortSignal): Promise<boolean> {
    this.log('asking the person to confirm an action the agent started');
    return this.requests
      .ask(
        'confirm',
        { prompt: promptOf({ action: request.action, description: request.description, input: request.input }), principal: principalOf(request.agent) },
        { timeoutMs: this.confirmMs, refusal: false, validate: validateConfirmation, signal },
      )
      .then((ok) => {
        this.log(ok ? 'the action was confirmed' : 'the action was not confirmed');
        return ok;
      });
  }

  // The visual surface follows the pages

  /** Opens the visual surface when a page is connected (or within the grace period), and closes it otherwise. */
  private syncVisual(): Promise<void> {
    const run = this.surfaceChain.then(async () => {
      const app = this.app;
      if (app === undefined || this.session === undefined || this.closing !== undefined || !this.serves.includes('visual')) return;
      const wanted = this.connections.size > 0 || this.graceTimer !== undefined;
      if (wanted && !this.visualOpen) {
        this.visualOpen = true;
        this.log('the app is open on a page');
        await app.open('visual');
      } else if (!wanted && this.visualOpen) {
        this.visualOpen = false;
        this.log('no page is connected, so the app is closed on the page');
        await app.close('visual');
      }
    });
    this.surfaceChain = run.catch((e: unknown) => this.log(`error: the app's page surface could not be changed: ${messageOf(e)}`));
    return this.surfaceChain;
  }

  /** Follows a page connecting or going away. */
  private pagesChanged(): void {
    if (this.closing !== undefined) return;
    if (this.connections.size > 0) {
      if (this.graceTimer !== undefined) {
        clearTimeout(this.graceTimer);
        this.graceTimer = undefined;
      }
      void this.syncVisual();
      return;
    }
    if (!this.visualOpen || this.graceTimer !== undefined) return;
    if (this.pageGraceMs === 0) {
      void this.syncVisual();
      return;
    }
    this.graceTimer = setTimeout(() => {
      this.graceTimer = undefined;
      void this.syncVisual();
    }, this.pageGraceMs);
    this.graceTimer.unref();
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

  private setStatus(status: Record<string, unknown>): void {
    const meta = (this.source.definition as { meta?: { name?: unknown; description?: unknown } }).meta ?? {};
    this.status = { type: 'status', app: { name: String(meta.name ?? ''), description: String(meta.description ?? '') }, mode: this.mode, ...status };
    this.broadcast('host', JSON.stringify(this.status));
  }

  private send(conn: Connection, event: string, data: string): void {
    if (conn.closed) return;
    if (conn.res.writableLength > MAX_STREAM_BUFFER) {
      // A page that does not keep up is dropped; it reconnects and starts from the current tree.
      this.drop(conn);
      return;
    }
    conn.res.write(`event: ${event}\ndata: ${data}\n\n`);
  }

  private broadcast(event: string, data: string): void {
    for (const conn of this.connections.values()) this.send(conn, event, data);
  }

  private attachView(conn: Connection): void {
    if (this.session === undefined || conn.view !== undefined || conn.closed) return;
    const transport: ViewTransport = {
      send: (text) => this.send(conn, 'view', text),
      listen: (handler) => {
        conn.handler = handler;
        return () => {
          if (conn.handler === handler) conn.handler = undefined;
        };
      },
    };
    conn.view = serveSession(this.session, transport, { maxMessageLength: 65536, maxPending: 64 });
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
    try {
      conn.res.end();
    } catch {
      // The socket is gone.
    }
    if (this.closing === undefined) {
      this.log(`a page disconnected (${this.connections.size} open)`);
      this.pagesChanged();
    }
  }

  private openStream(req: IncomingMessage, res: ServerResponse): void {
    if (this.connections.size >= this.limits.streams) {
      plain(res, 503, 'Too many pages are open for this app. Close one and reload.');
      return;
    }
    res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'text/event-stream; charset=utf-8', 'X-Accel-Buffering': 'no' });
    res.write('retry: 2000\n\n');
    const conn: Connection = {
      id: randomUUID(),
      res,
      closed: false,
      heartbeat: setInterval(() => {
        if (!conn.closed) res.write(': keep-alive\n\n');
      }, HEARTBEAT_MS),
    };
    conn.heartbeat.unref();
    this.connections.set(conn.id, conn);
    req.on('close', () => this.drop(conn));
    res.on('error', () => this.drop(conn));
    this.send(conn, 'connection', JSON.stringify({ id: conn.id }));
    this.send(conn, 'host', JSON.stringify(this.status));
    for (const m of this.requests.waiting()) this.send(conn, 'host', JSON.stringify(m));
    this.log(`a page connected (${this.connections.size} open)`);
    this.pagesChanged();
    // The page's view starts once the app is open on it.
    void this.surfaceChain.then(() => this.attachView(conn));
  }

  // Routing

  private handle(req: IncomingMessage, res: ServerResponse): void {
    if (this.closing !== undefined || this.checks === undefined || !this.checks(req)) return notFound(res);
    const target = req.url ?? '';
    if (!target.startsWith('/') || target.length > 4096 || target.includes('?') || target.includes('#')) return notFound(res);
    if (target === '/mcp') {
      if (this.agentSecret === undefined) return notFound(res);
      void this.mcp(req, res).catch((e: unknown) => {
        this.log(`error: an agent request failed: ${messageOf(e)}`);
        if (!res.headersSent) json(res, 500, { jsonrpc: '2.0', error: { code: -32603, message: 'Internal error' }, id: null });
        else res.destroy();
      });
      return;
    }
    const segments = target.split('/');
    if (segments.length < 3 || !this.pageSecret.matches(segments[1])) return notFound(res);
    const rest = segments.slice(2);
    const method = req.method;
    const route = rest.join('/');
    if (method === 'GET') {
      if (rest.length === 1 && rest[0] === '') return this.page(res);
      if (rest.length === 1 && this.statics.has(route)) {
        const s = this.statics.get(route)!;
        res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': s.type, 'Content-Length': String(s.body.byteLength) });
        res.end(s.body);
        return;
      }
      if (route === 'events') return this.openStream(req, res);
      if (rest.length === 2 && rest[0] === 'info') return this.info(rest[1]!, res);
      if (rest.length === 2 && rest[0] === 'files') return this.file(rest[1]!, res);
      return notFound(res);
    }
    if (method === 'POST') {
      const kind = rest.length === 2 && rest[0] === 'view' ? 'view' : rest.length === 1 && (rest[0] === 'answer' || rest[0] === 'upload') ? rest[0] : undefined;
      if (kind === undefined) return notFound(res);
      if (!isJsonContentType(req.headers['content-type'])) return plain(res, 415, 'Send JSON.', { Connection: 'close' });
      void this.post(kind, rest[1], req, res).catch((e: unknown) => {
        this.log(`error: a request failed: ${messageOf(e)}`);
        plain(res, 500, 'The request failed.');
      });
      return;
    }
    return notFound(res);
  }

  private page(res: ServerResponse): void {
    const origins = egressOrigins(this.source.linked)
      .map((o) => o.origin)
      .filter((o): o is string => typeof o === 'string');
    const body = Buffer.from(PAGE_HTML, 'utf8');
    res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': String(body.byteLength), 'Content-Security-Policy': pageCsp(origins) });
    res.end(body);
  }

  private info(what: string, res: ServerResponse): void {
    if (what === 'explanation') {
      this.explanation ??= explain(this.source.linked);
      return json(res, 200, this.explanation);
    }
    if (what === 'report') {
      const report: ResolutionReport | undefined = this.app?.report ?? this.failure?.report;
      return report === undefined ? plain(res, 503, 'The app is still loading.') : json(res, 200, report);
    }
    if (what === 'audit') {
      const records = this.data.audit.query({ app: { id: this.data.appId, instance: this.data.instance } });
      return json(res, 200, { records: records.slice(-MAX_AUDIT_SHOWN).reverse(), total: records.length });
    }
    return notFound(res);
  }

  private file(segment: string, res: ServerResponse): void {
    let uri: string;
    try {
      uri = decodeURIComponent(segment);
    } catch {
      return notFound(res);
    }
    const app = this.app;
    const f = app === undefined ? undefined : this.assembled.files.resolve(uri, app.ref);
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

  private async post(kind: string, param: string | undefined, req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await readBody(req, kind === 'upload' ? this.limits.uploadBytes : this.limits.bodyBytes);
    if (!body.ok) {
      res.setHeader('Connection', 'close');
      return plain(res, body.status, body.status === 413 ? 'The request is too large.' : 'The request could not be read.');
    }
    if (kind === 'view') {
      const conn = param === undefined ? undefined : this.connections.get(param);
      if (conn === undefined) return notFound(res);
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
      if (!this.requests.answer(v['id'], v['answer'])) return plain(res, 409, 'That request is not waiting for an answer.');
      res.writeHead(204, SECURITY_HEADERS);
      res.end();
      return;
    }
    // Upload.
    const app = this.app;
    if (app === undefined) return plain(res, 503, 'The app is still loading.');
    const { name, mediaType, data } = v;
    if (typeof name !== 'string' || typeof mediaType !== 'string' || typeof data !== 'string') return plain(res, 400, 'A file needs a name, a media type and its content in base64.');
    const bytes = strictBase64(data);
    if (bytes === undefined) return plain(res, 400, 'The file content is not base64.');
    try {
      const ref = this.assembled.files.add({ name, mediaType, bytes: new Uint8Array(bytes) }, app.ref);
      this.log('a file was added');
      return json(res, 200, ref);
    } catch (e) {
      return plain(res, 400, `The file could not be added: ${messageOf(e)}`);
    }
  }

  // The agent endpoint

  private async mcp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const auth = req.headers.authorization;
    const bearer = typeof auth === 'string' && auth.startsWith('Bearer ') ? auth.slice(7) : undefined;
    if (!this.agentSecret!.matches(bearer)) return notFound(res);
    const app = this.app;
    if (app === undefined || this.delegation === undefined) {
      req.resume();
      return json(res, 503, { jsonrpc: '2.0', error: { code: -32000, message: 'The app is not open yet.' }, id: null });
    }
    const header = req.headers['mcp-session-id'];
    const sid = typeof header === 'string' ? header : undefined;
    if (req.method === 'POST') {
      if (!isJsonContentType(req.headers['content-type'])) return plain(res, 415, 'Send JSON.', { Connection: 'close' });
      const body = await readBody(req, this.limits.agentBodyBytes);
      if (!body.ok) {
        res.setHeader('Connection', 'close');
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
      if (this.agentSessions.size >= this.limits.agentSessions) await this.closeLeastRecentAgentSession();
      await this.startAgentSession(app, req, res, message);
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

  private async startAgentSession(app: App, req: IncomingMessage, res: ServerResponse, message: unknown): Promise<void> {
    const served = createAgentServer({
      host: this.assembled.host,
      app,
      principal: this.agent!,
      confirmation: { mode: 'ask', ask: (request, ctx) => this.confirmForAgent(request, ctx.signal), timeoutMs: this.confirmMs },
      files: agentFiles(this.assembled, app, this.agent!, this.log),
    });
    let id: string | undefined;
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (sessionId) => {
        id = sessionId;
        this.agentSessions.set(sessionId, { transport, served, used: Date.now() });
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
    if (id === undefined) await served.close().catch(() => {});
  }

  private async closeLeastRecentAgentSession(): Promise<void> {
    let oldest: [string, AgentSession] | undefined;
    for (const entry of this.agentSessions) if (oldest === undefined || entry[1].used < oldest[1].used) oldest = entry;
    if (oldest === undefined) return;
    this.agentSessions.delete(oldest[0]);
    this.log('closed the agent session used least recently to make room for a new one');
    await oldest[1].transport.close().catch(() => {});
    await oldest[1].served.close().catch(() => {});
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
    this.setStatus({ state: 'closed' });
    if (this.graceTimer !== undefined) {
      clearTimeout(this.graceTimer);
      this.graceTimer = undefined;
    }
    for (const conn of [...this.connections.values()]) this.drop(conn);
    for (const s of [...this.agentSessions.values()]) {
      await s.transport.close().catch(() => {});
      await s.served.close().catch(() => {});
    }
    this.agentSessions.clear();
    server?.closeAllConnections();
    await this.started?.catch(() => {});
    await this.surfaceChain;
    await this.session?.dispose().catch(() => {});
    // `close` rules run once, when the last open surface closes.
    await shutDown(this.app, [...(this.visualOpen ? (['visual'] as const) : []), ...(this.agentOpen ? (['agent'] as const) : [])]);
    this.assembled.dispose();
    await this.data.close();
    await stopped;
    this.resolveReady({ ok: false, error: new HostError('host.load', 'The app was closed before it opened.') });
    this.log('stopped');
    this.resolveClosed();
  }
}

/** Loads an app from disk and serves it to a person in a browser and, optionally, an agent. */
export async function runApp(options: RunOptions): Promise<RunningApp> {
  if (options === null || typeof options !== 'object') throw new HostError('host.options', 'runApp needs options.');
  const port = options.port ?? 0;
  if (typeof port !== 'number' || !Number.isSafeInteger(port) || port < 0 || port > 65535) throw new HostError('host.options', 'port must be a whole number from 0 to 65535.');
  if (options.mode !== undefined && options.mode !== null && (typeof options.mode !== 'string' || !/^[A-Za-z][A-Za-z0-9-]{0,63}$/.test(options.mode))) {
    throw new HostError('host.options', 'mode must be the name of a design mode, such as dark.');
  }
  const limits = readLimits(options.limits);
  const approvalMs = positiveInt(options.timeouts?.approvalMs, 600_000, 'timeouts.approvalMs');
  const confirmMs = positiveInt(options.timeouts?.confirmMs, 120_000, 'timeouts.confirmMs');
  const pageGraceMs = wholeMs(options.timeouts?.pageGraceMs, DEFAULT_PAGE_GRACE_MS, 'timeouts.pageGraceMs');
  if (options.online !== undefined && typeof options.online !== 'boolean') throw new HostError('host.options', 'online must be true or false.');
  const log = safeLog(options.log);
  const source = await loadSource(options);
  for (const w of source.warnings) log(`warning: ${w}`);
  let agent: Principal | undefined;
  const agentOptions = typeof options.agent === 'object' && options.agent !== null ? options.agent : undefined;
  if (options.agent !== undefined && options.agent !== false) {
    agent = agentPrincipal(agentOptions, source.person);
    if (!hasAgentSurface(source.linked)) {
      log('the app has no agent surface, so no agent is served');
      agent = undefined;
    }
  }
  const page = await pageBundle();
  if (page.needs.length > 0) log(`warning: the page script uses ${page.needs.join(' and ')}, which its Content Security Policy does not allow`);
  const clock = options.clock;
  if (clock !== undefined && (clock === null || typeof clock !== 'object' || typeof clock.now !== 'function' || typeof clock.setTimer !== 'function' || typeof clock.clearTimer !== 'function')) {
    throw new HostError('host.options', 'clock must have now, setTimer and clearTimer.');
  }
  const data = await openAppData(source.dataDir, source.linked.definition.id, { log, ...(clock === undefined ? {} : { clock }) });
  let server: AppServer;
  try {
    server = new AppServer({ source, data, script: page.script, limits, log, approvalMs, confirmMs, mode: options.mode ?? null, agent, agentOptions, clock, online: options.online !== false, pageGraceMs });
    await server.listen(port);
  } catch (e) {
    await data.close();
    throw e;
  }
  log(options.logUrl === true ? `listening on ${server.url}` : `listening on ${new URL(server.url).origin}`);
  if (agent !== undefined) log(`serving an agent at ${server.agentUrl}`);
  if (options.online === false) log('the host starts offline: services cannot be reached');
  if (source.without.length > 0) log(`left unbound: ${source.without.join(', ')}`);
  server.start();
  return new Running(server, agent !== undefined && server.agentToken !== undefined ? { url: server.agentUrl, token: server.agentToken } : undefined);
}

/** What `runApp` returns. The address, `ready`, `close` and `closed` are its own fields; the controls are methods. */
class Running implements RunningApp {
  readonly url: string;
  declare readonly agent?: { url: string; token: string };
  readonly ready: Promise<ReadyResult>;
  readonly close: () => Promise<void>;
  readonly closed: Promise<void>;
  readonly #server: AppServer;

  constructor(server: AppServer, agent: { url: string; token: string } | undefined) {
    this.#server = server;
    this.url = server.url;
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
}
