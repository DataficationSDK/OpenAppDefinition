/**
 * Drives any app definition end to end through the reference host (`runApp`),
 * with nothing mocked beneath it: a headless page answers the permission
 * review, presses, types and answers confirmations over the same channel the
 * browser script uses; an MCP client acts as the agent; a manual clock moves
 * time; the data folder can be reopened to check what persists. A test can
 * also take the host offline and back (`online`, `setOnline`), deliver a
 * capability event (`deliver`), change an operation's answer mid-run
 * (`answer`) and leave capabilities unbound (`without`).
 *
 *   const app = await start(t, { example: 'trip-savings', clock: '2026-11-13T12:00:00Z' });
 *   await app.page.press({ text: 'Add cash' });
 *   await app.page.waitForView('addCash');
 *
 * Every wait has a time limit and fails with a message that says what it was
 * waiting for. Everything started is closed in `t.after`.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ResourceUpdatedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { openAppData, runApp } from '@openappdefinition/host';
import type { ReadyResult, RunOptions, RunningApp } from '@openappdefinition/host';
import { ManualClock } from '@openappdefinition/runtime';
import type { ResolvedView, SessionResult, ViewNode } from '@openappdefinition/view';
import { HeadlessPage, examplePath, nodes, raw } from '../../packages/host/test/helpers.ts';
import type { HostMessage } from '../../packages/host/test/helpers.ts';

export { ManualClock };
export type { ResolvedView, ViewNode };

// `env.today` is the date in the host's time zone. Every test file runs in its
// own process, so fixing the zone here makes dates the same on every machine.
process.env.TZ = 'UTC';

/** Default limit for every wait, in ms. */
export const WAIT_MS = 5_000;

/** What `node:test` gives a test, as far as the harness needs it. */
export interface TestLike {
  after(fn: () => void | Promise<void>): void;
}

// Answers to the permission review

/** A narrowing the page protocol accepts: fewer scopes, a tighter `where`, rate or duration. */
export interface Narrowing {
  scopes?: string[];
  where?: string;
  rate?: { count: number; per: string };
  duration?: string;
}

/** One request of the permission review, as the page receives it. */
export interface ReviewRequest {
  /** Its key: the part path and name joined with dots. */
  key: string;
  name: string;
  part: string[];
  required: boolean;
  changed: boolean;
  raw: Record<string, unknown>;
}

/**
 * How to answer the permission review: `all` approves every request as asked,
 * `none` declines every one, an object answers by key (`true` approves as
 * asked, `false` declines, an object narrows; keys not named are approved),
 * and a function decides per request.
 */
export type Approval = 'all' | 'none' | Record<string, boolean | Narrowing> | ((request: ReviewRequest) => boolean | Narrowing);

function decide(approval: Approval, r: ReviewRequest): false | Narrowing {
  let d: boolean | Narrowing;
  if (approval === 'all') d = true;
  else if (approval === 'none') d = false;
  else if (typeof approval === 'function') d = approval(r);
  else d = Object.hasOwn(approval, r.key) ? approval[r.key]! : true;
  return d === true ? {} : d;
}

// Finding nodes

/** A node by author id (a string), or by any of control, visible text and a predicate. */
export type Selector = string | { id?: string; control?: string; text?: string | RegExp; where?: (n: ViewNode) => boolean; hidden?: boolean };

const CORE = 'org.openappdefinition.core';
const TEXT_PROPS = ['title', 'label', 'value', 'message', 'description', 'hint', 'empty', 'submitLabel', 'cancelLabel', 'placeholder'];

/** The fully qualified control name: `button` and `core:button` mean the core catalog's button. */
export function controlName(name: string): string {
  if (!name.includes(':')) return `${CORE}:${name}`;
  return name.startsWith('core:') ? `${CORE}:${name.slice(5)}` : name;
}

/** The rows a table model shows, when it derived any. */
function shownRows(n: ViewNode): { cells?: { value: unknown }[] }[] | undefined {
  const rows = (n.display as { rows?: unknown } | null)?.rows;
  return Array.isArray(rows) ? (rows as { cells?: { value: unknown }[] }[]) : undefined;
}

/** Whether a list or table shows any item: rows of a table, the count of a list, or item slots. */
function hasItems(n: ViewNode): boolean {
  if ((shownRows(n)?.length ?? 0) > 0) return true;
  const count = (n.display as { count?: unknown } | null)?.count;
  if (typeof count === 'number' && count > 0) return true;
  return Object.values(n.slots).some((list) => list.length > 0);
}

/**
 * The text a person would read on one node: its string and number props in a
 * fixed order, then one line per row a table shows. An `empty` text counts
 * only when the list or table shows no item.
 */
export function nodeText(n: ViewNode): string[] {
  const out: string[] = [];
  const rows = shownRows(n);
  const items = hasItems(n);
  for (const p of TEXT_PROPS) {
    if (p === 'empty' && items) continue;
    const v = n.props[p];
    if (typeof v === 'string' && v !== '') out.push(v);
    else if (typeof v === 'number') out.push(String(v));
  }
  for (const r of rows ?? []) {
    out.push((r.cells ?? []).map((c) => (c.value === null || c.value === undefined ? '' : typeof c.value === 'object' ? JSON.stringify(c.value) : String(c.value))).join(' | '));
  }
  return out;
}

/** Every node that is drawn: hidden nodes and everything inside them are left out. */
export function visibleNodes(tree: ResolvedView): ViewNode[] {
  const out: ViewNode[] = [];
  const visit = (n: ViewNode): void => {
    if (n.hidden) return;
    out.push(n);
    for (const c of n.children) visit(c);
    for (const list of Object.values(n.slots)) for (const inst of list) for (const m of inst.nodes) visit(m);
  };
  if (tree.root !== null) visit(tree.root);
  return out;
}

function matches(n: ViewNode, s: Exclude<Selector, string>): boolean {
  if (s.id !== undefined && n.id !== s.id) return false;
  if (s.control !== undefined && n.control !== controlName(s.control)) return false;
  if (s.text !== undefined) {
    const text = s.text;
    if (!nodeText(n).some((x) => (typeof text === 'string' ? x === text : text.test(x)))) return false;
  }
  return s.where === undefined || s.where(n);
}

/** Every node a selector matches, in tree order. Hidden nodes only when the selector asks for them. */
export function findAll(tree: ResolvedView, selector: Selector): ViewNode[] {
  const s = typeof selector === 'string' ? { id: selector } : selector;
  return (s.hidden === true ? nodes(tree) : visibleNodes(tree)).filter((n) => matches(n, s));
}

function describe(selector: Selector): string {
  if (typeof selector === 'string') return `the node with id ${selector}`;
  const parts: string[] = [];
  if (selector.id !== undefined) parts.push(`id ${selector.id}`);
  if (selector.control !== undefined) parts.push(`control ${selector.control}`);
  if (selector.text !== undefined) parts.push(`text ${String(selector.text)}`);
  if (selector.where !== undefined) parts.push('a condition');
  return `a node with ${parts.join(', ')}`;
}

/** The text of a whole tree: one line per visible node that has any, then one per table row. */
export function screenText(tree: ResolvedView): string {
  return visibleNodes(tree)
    .flatMap((n) => {
      const text = nodeText(n);
      const rows = shownRows(n)?.length ?? 0;
      return [text.slice(0, text.length - rows).join(' | '), ...text.slice(text.length - rows)];
    })
    .filter((l) => l !== '')
    .join('\n');
}

/** Resolves with `work`, or rejects after `ms` with a message that names `what`. */
export function within<T>(work: Promise<T>, what: string, ms = WAIT_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms waiting for ${what}`)), ms);
  });
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}

// The page

/** A request to confirm an action, put to the page. */
export interface Confirmation {
  id: unknown;
  action: string;
  input: unknown;
  principal: { id: string; kind: string; onBehalfOf?: { id: string } | null };
  answer(yes: boolean): Promise<number>;
}

/** A person at the page. */
export class Page {
  readonly headless: HeadlessPage;

  constructor(headless: HeadlessPage) {
    this.headless = headless;
  }

  tree(): ResolvedView {
    return this.headless.tree();
  }

  /** The name of the view shown. */
  get view(): string | null {
    return this.tree().view;
  }

  findAll(selector: Selector): ViewNode[] {
    return findAll(this.tree(), selector);
  }

  /** The node a selector matches, or undefined. */
  find(selector: Selector): ViewNode | undefined {
    return this.findAll(selector)[0];
  }

  /** The node a selector matches; throws with the screen's text when there is none. */
  get(selector: Selector): ViewNode {
    const n = this.find(selector);
    if (n === undefined) throw new Error(`no ${describe(selector)} on view ${String(this.view)}. The screen shows:\n${this.text()}`);
    return n;
  }

  /** What a person reads on the screen, one line per node. */
  text(): string {
    return screenText(this.tree());
  }

  /** Whether some visible node shows this text (exactly, or matching the expression). */
  shows(text: string | RegExp): boolean {
    return this.findAll({ text }).length > 0;
  }

  /** Raises an event on a node and waits for the session's answer. */
  event(selector: Selector, name: string, payload: unknown = {}, ms = WAIT_MS): Promise<SessionResult> {
    const n = this.get(selector);
    return within(this.headless.session!.event(n.key, name, payload), `the ${name} event on ${describe(selector)}`, ms);
  }

  /**
   * Presses a node. A press that needs confirmation does not settle until the
   * confirmation is answered, so take the promise, answer, then await it.
   */
  press(selector: Selector, ms = WAIT_MS): Promise<SessionResult> {
    return this.event(selector, 'press', {}, ms);
  }

  submit(selector: Selector = { control: 'form' }, ms = WAIT_MS): Promise<SessionResult> {
    return this.event(selector, 'submit', {}, ms);
  }

  cancel(selector: Selector = { control: 'form' }, ms = WAIT_MS): Promise<SessionResult> {
    return this.event(selector, 'cancel', {}, ms);
  }

  /** Writes a prop of an input, `value` unless named. */
  input(selector: Selector, value: unknown, prop = 'value', ms = WAIT_MS): Promise<SessionResult> {
    const n = this.get(selector);
    return within(this.headless.session!.input(n.key, prop, value), `input on ${describe(selector)}`, ms);
  }

  back(ms = WAIT_MS): Promise<SessionResult> {
    return within(this.headless.session!.back(), 'going back', ms);
  }

  /** Waits until the tree satisfies `test`; the failure message includes the screen's text. */
  async waitFor(test: (page: Page) => boolean, what = 'the screen to change', ms = WAIT_MS): Promise<void> {
    const ok = (): boolean => {
      try {
        return test(this);
      } catch {
        return false;
      }
    };
    try {
      await this.headless.waitFor(() => this.headless.session !== undefined && ok(), ms, what);
    } catch (e) {
      throw new Error(`${(e as Error).message}. The view is ${String(this.view)} and shows:\n${this.text()}`);
    }
  }

  waitForView(view: string, ms = WAIT_MS): Promise<void> {
    return this.waitFor((p) => p.view === view, `the view ${view}`, ms);
  }

  waitForText(text: string | RegExp, ms = WAIT_MS): Promise<void> {
    return this.waitFor((p) => p.shows(text), `the text ${String(text)}`, ms);
  }

  /** Requests to confirm that are waiting for this page. */
  confirmations(): Confirmation[] {
    return this.headless.open('confirm').map((m) => this.confirmation(m));
  }

  /** Waits for the next confirmation request. */
  async nextConfirmation(ms = WAIT_MS): Promise<Confirmation> {
    return this.confirmation(await this.headless.nextRequest('confirm', ms));
  }

  private confirmation(m: HostMessage): Confirmation {
    const prompt = m['prompt'] as { action: string; input: unknown };
    return {
      id: m['id'],
      action: prompt.action,
      input: prompt.input,
      principal: m['principal'] as Confirmation['principal'],
      answer: (yes) => this.headless.answer(m['id'], yes),
    };
  }

  /** Host messages of a kind, such as `withdrawn`, in the order received. */
  hostMessages(type: string): HostMessage[] {
    return this.headless.host.filter((m) => m.type === type);
  }
}

// The agent

export type CallResult = { ok: true; value: unknown; raw: unknown } | { ok: false; error: { code: string; message: string }; raw: unknown };

/** An MCP client on the agent endpoint. */
export class Agent {
  readonly client: Client;
  private readonly waiters = new Set<() => void>();
  private uris = new Map<string, string>();

  constructor(client: Client) {
    this.client = client;
    client.setNotificationHandler(ResourceUpdatedNotificationSchema, () => {
      for (const w of [...this.waiters]) w();
    });
  }

  /** The tool names, sorted. */
  async tools(): Promise<string[]> {
    return (await within(this.client.listTools(), 'the tool list')).tools.map((t) => t.name).sort();
  }

  /** Calls a tool; the result says whether it worked and, if not, the error code and message. */
  async call(name: string, args: Record<string, unknown> = {}, ms = WAIT_MS): Promise<CallResult> {
    const r = await within(this.client.callTool({ name, arguments: args }), `the tool ${name}`, ms);
    const text = ((r.content as { type: string; text?: string }[] | undefined) ?? []).map((c) => c.text ?? '').join('');
    let parsed: unknown = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      // Not JSON: keep the text.
    }
    if (r.isError === true) {
      const e = parsed as { code?: unknown; message?: unknown };
      return { ok: false, error: { code: String(e?.code ?? ''), message: String(e?.message ?? text) }, raw: r };
    }
    return { ok: true, value: parsed, raw: r };
  }

  /** Resource names (state entries by name, fixed resources by kind), sorted. */
  async resources(): Promise<string[]> {
    const list = (await within(this.client.listResources(), 'the resource list')).resources;
    this.uris = new Map(list.map((r) => [r.name, r.uri]));
    return list.map((r) => r.name).sort();
  }

  /** The URI of a resource by name; throws when the agent does not see it. */
  async uri(name: string): Promise<string> {
    if (!this.uris.has(name)) await this.resources();
    const uri = this.uris.get(name);
    if (uri === undefined) throw new Error(`the agent sees no resource ${name}`);
    return uri;
  }

  /** Reads a resource by name (or by URI) and parses its JSON. */
  async read(nameOrUri: string): Promise<unknown> {
    const uri = nameOrUri.includes('://') ? nameOrUri : await this.uri(nameOrUri);
    const r = await within(this.client.readResource({ uri }), `the resource ${nameOrUri}`);
    const first = r.contents[0] as { text?: string; mimeType?: string } | undefined;
    const text = first?.text ?? '';
    return first?.mimeType === 'application/json' ? (JSON.parse(text) as unknown) : text;
  }

  /** Names of the app events this agent has seen, oldest first. */
  async events(): Promise<string[]> {
    const r = (await this.read('events')) as { events: { name: string }[] };
    return r.events.map((e) => e.name);
  }

  /** Waits until `test` holds for a fresh read, re-checking on every resource update notification. */
  async waitFor(test: () => Promise<boolean>, what: string, ms = WAIT_MS): Promise<void> {
    for (const name of ['events']) await this.client.subscribeResource({ uri: await this.uri(name) });
    let wake: () => void = () => {};
    const waiter = (): void => wake();
    this.waiters.add(waiter);
    try {
      await within(
        (async () => {
          for (;;) {
            const changed = new Promise<void>((r) => (wake = r));
            if (await test()) return;
            await changed;
          }
        })(),
        what,
        ms,
      );
    } finally {
      this.waiters.delete(waiter);
    }
  }

  /** Waits for an app event by name to reach the agent. */
  waitForEvent(name: string, ms = WAIT_MS): Promise<void> {
    return this.waitFor(async () => (await this.events()).includes(name), `the event ${name} to reach the agent`, ms);
  }

  close(): Promise<void> {
    return this.client.close();
  }
}

// Starting an app

export interface StartOptions {
  /** An example by folder name. */
  example?: string;
  /** Any definition file, instead of an example. */
  definition?: string;
  /** A sample document: a path, a replacement object (written to a temporary file), or false for none. Default: the one beside the definition. */
  sample?: string | object | false;
  /** The data folder. Default: a new temporary folder, removed when the test ends. */
  data?: string;
  person?: { id: string; name?: string };
  /** A manual clock, or the instant one starts at. Default: real time. */
  clock?: ManualClock | string;
  /** Serve the agent endpoint, as `runApp` takes it. */
  agent?: RunOptions['agent'];
  /** How to answer the permission review. Default `all`. */
  approve?: Approval;
  timeouts?: RunOptions['timeouts'];
  /** Open a page. Default true. Without one, the review waits `timeouts.approvalMs` and then counts as declined. */
  page?: boolean;
  /** Resolve even when the app does not open, so a test can look at why. Default false. */
  allowFailure?: boolean;
  /** Start with no network connection (`env.online` false; services fail as unreachable). Default: online. */
  online?: boolean;
  /** Capabilities to leave unbound, by alias (or `part.alias`), as on a device that lacks them. */
  without?: string[];
  /** Extra `runApp` options. */
  run?: Partial<RunOptions>;
}

/** A replacement answer for one operation: a value, or a failure with this message. */
export type Answer = { value: unknown } | { error: string };

/** A running app with its page, clock, log and data folder. */
export interface Driven {
  running: RunningApp;
  ready: ReadyResult;
  /** The page. Reading it throws when the app was started with `page: false`. */
  readonly page: Page;
  clock: ManualClock | undefined;
  log: string[];
  data: string;
  definition: string;
  /** The requests of every permission review this run asked, as the page received them. */
  reviewed: ReviewRequest[];
  /** Connects an agent (the app must be started with `agent`). */
  agent(): Promise<Agent>;
  /**
   * The audit records of this instance, oldest first, as the page's audit view
   * reads them: the newest 500 only. Use `auditAll` for the whole log.
   */
  audit(): Promise<AuditRecord[]>;
  /** Reads the audit log until `test` holds for it, checking every 20 ms; fails after `ms`. */
  waitForAudit(test: (records: AuditRecord[]) => boolean, what: string, ms?: number): Promise<AuditRecord[]>;
  /** Closes this run and reads the whole audit log kept in the data folder, oldest first. */
  auditAll(): Promise<AuditRecord[]>;
  /** Closes this run and starts the same app on the same data folder; options given replace the earlier ones. */
  restart(options?: Partial<StartOptions>): Promise<Driven>;
  /** Advances the manual clock by milliseconds or an ISO 8601 duration such as `PT6H`. */
  advance(by: number | string): void;
  /** Goes offline (`false`) or back online (`true`): services fail as unreachable or work again, and `env.online` follows at once. */
  setOnline(online: boolean): void;
  /**
   * Delivers an event of a capability (`alias`, or `part.alias`) as its
   * provider would; the runtime checks the payload and the grant as for any
   * event. Returns how many subscriptions heard it.
   */
  deliver(alias: string, event: string, payload: unknown): number;
  /**
   * Replaces the answer of one operation (`alias.operation`, or
   * `part.alias.operation`) from now on: `{ value }`, `{ error }`, or
   * `undefined` for the sample's own answer again.
   */
  answer(operation: string, answer: Answer | undefined): void;
  close(): Promise<void>;
}

export interface AuditRecord {
  id: string;
  at: string;
  kind: string;
  principal?: { id: string; kind: string; onBehalfOf?: { id: string } };
  surface?: string | null;
  cause?: string;
  data: Record<string, unknown> | null;
  outcome: 'ok' | 'error';
  error?: { code: string; message: string };
}

/** A temporary folder removed when the test ends. */
export function tempFolder(t: TestLike, prefix = 'oad-drive-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** The path of an example's definition. */
export function exampleDefinition(name: string): string {
  return examplePath(name);
}

/** A fresh copy of an example's sample document, to change and pass as `sample`. */
export function exampleSample(name: string): Record<string, Record<string, unknown>> {
  return JSON.parse(readFileSync(join(resolve(examplePath(name), '..'), 'sample-data.json'), 'utf8')) as Record<string, Record<string, unknown>>;
}

/** A copy of a sample document in which the named operations (`alias.operation`) have no answer, so calls to them fail. */
export function withoutAnswers(sample: Record<string, Record<string, unknown>>, ...operations: string[]): Record<string, Record<string, unknown>> {
  const copy = structuredClone(sample);
  for (const op of operations) {
    const [alias = '', operation = ''] = op.split('.');
    if (copy[alias] !== undefined) delete copy[alias][operation];
  }
  return copy;
}

/** Milliseconds in an ISO 8601 duration made of weeks, days, hours, minutes and seconds. */
export function durationMs(iso: string): number {
  const m = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(iso);
  if (m === null || iso === 'P' || iso.endsWith('T')) throw new Error(`not a duration this harness reads: ${iso}`);
  const [, w = '0', d = '0', h = '0', min = '0', s = '0'] = m;
  return ((Number(w) * 7 + Number(d)) * 24 * 3600 + Number(h) * 3600 + Number(min) * 60 + Number(s)) * 1000;
}

/** Starts an app through `runApp`, answers its permission review from a page, and waits until it is open. */
export async function start(t: TestLike, options: StartOptions): Promise<Driven> {
  const definition = options.definition ?? (options.example !== undefined ? examplePath(options.example) : undefined);
  if (definition === undefined) throw new Error('start needs an example or a definition');
  const data = options.data ?? join(tempFolder(t), 'data');
  let sample: string | false | undefined;
  if (options.sample === undefined || options.sample === false || typeof options.sample === 'string') sample = options.sample;
  else {
    sample = join(tempFolder(t, 'oad-sample-'), 'sample-data.json');
    writeFileSync(sample, JSON.stringify(options.sample));
  }
  const clock = options.clock === undefined ? undefined : typeof options.clock === 'string' ? new ManualClock(options.clock) : options.clock;
  const log: string[] = [];
  const running = await runApp({
    definition,
    data,
    ...(sample === undefined ? {} : { sample }),
    ...(options.person === undefined ? {} : { person: options.person }),
    ...(clock === undefined ? {} : { clock }),
    ...(options.agent === undefined ? {} : { agent: options.agent }),
    ...(options.online === undefined ? {} : { online: options.online }),
    ...(options.without === undefined ? {} : { without: options.without }),
    // The app closes on the page as soon as its last page goes, so a test that closes the page sees it closed.
    timeouts: { approvalMs: options.page === false ? 200 : 10_000, confirmMs: 10_000, pageGraceMs: 0, ...options.timeouts },
    log: (line) => log.push(line),
    ...options.run,
  });
  const agents: Agent[] = [];
  let headless: HeadlessPage | undefined;
  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    for (const a of agents) await a.close().catch(() => {});
    headless?.close();
    await running.close();
  };
  t.after(close);

  const reviewed: ReviewRequest[] = [];
  let ready: ReadyResult;
  try {
    if (options.page !== false) {
      headless = await within(HeadlessPage.open(running.url), 'the page to connect');
      const approval = options.approve ?? 'all';
      const done = (): boolean => headless!.status?.['state'] === 'ready' || headless!.status?.['state'] === 'failed';
      for (;;) {
        await headless.waitFor(() => done() || headless!.open('approve').length > 0, 10_000, 'the permission review or the app to open');
        const req = headless.open('approve')[0];
        if (req === undefined) break;
        const answer: Record<string, unknown> = {};
        for (const r of req['requests'] as Record<string, unknown>[]) {
          const part = (r['part'] as string[]) ?? [];
          const rr: ReviewRequest = { key: [...part, String(r['name'])].join('.'), name: String(r['name']), part, required: r['required'] === true, changed: r['changed'] === true, raw: r };
          reviewed.push(rr);
          answer[rr.key] = decide(approval, rr);
        }
        const status = await headless.answer(req['id'], answer);
        if (status !== 204) throw new Error(`the page's answer to the permission review got ${status}`);
      }
    }
    ready = await within(running.ready, 'the app to open', 15_000);
    if (!ready.ok && options.allowFailure !== true) throw new Error(`the app did not open: ${ready.error.message}`);
    if (ready.ok && headless !== undefined) await headless.ready(10_000);
  } catch (e) {
    await close();
    throw e;
  }

  const page = headless === undefined ? undefined : new Page(headless);
  const driven: Driven = {
    running,
    ready,
    get page(): Page {
      if (page === undefined) throw new Error('the app was started without a page');
      return page;
    },
    clock,
    log,
    data,
    definition,
    reviewed,
    async agent() {
      if (running.agent === undefined) throw new Error('the app was started without an agent, or it has no agent surface');
      const client = new Client({ name: 'drive-agent', version: '1.0.0' });
      const transport = new StreamableHTTPClientTransport(new URL(running.agent.url), { requestInit: { headers: { Authorization: `Bearer ${running.agent.token}` } } });
      await within(client.connect(transport), 'the agent to connect');
      const a = new Agent(client);
      agents.push(a);
      return a;
    },
    async audit() {
      const pagePath = new URL(running.url).pathname;
      const r = await within(raw(Number(new URL(running.url).port), { path: `${pagePath}info/audit` }), 'the audit log');
      if (r.status !== 200) throw new Error(`the audit log answered ${r.status}`);
      return ((JSON.parse(r.body) as { records: AuditRecord[] }).records ?? []).slice().reverse();
    },
    async waitForAudit(test, what, ms = WAIT_MS) {
      const deadline = Date.now() + ms;
      for (;;) {
        const records = await driven.audit();
        if (test(records)) return records;
        if (Date.now() > deadline) throw new Error(`timed out after ${ms} ms waiting for ${what} in the audit log`);
        await new Promise((r) => setTimeout(r, 20));
      }
    },
    async auditAll() {
      await close();
      await running.closed;
      const id = (JSON.parse(readFileSync(definition, 'utf8')) as { id: string }).id;
      const store = await openAppData(data, id);
      try {
        return store.audit.query({}) as unknown as AuditRecord[];
      } finally {
        await store.close();
      }
    },
    async restart(more = {}) {
      await close();
      await running.closed;
      return start(t, { ...options, ...more, data, ...(more.clock === undefined && clock !== undefined ? { clock } : {}) });
    },
    advance(by) {
      if (clock === undefined) throw new Error('the app was started without a manual clock');
      clock.advance(typeof by === 'number' ? by : durationMs(by));
    },
    setOnline(online) {
      running.setOnline(online);
    },
    deliver(alias, event, payload) {
      return running.deliver(alias, event, payload);
    },
    answer(operation, answer) {
      const dot = operation.lastIndexOf('.');
      if (dot <= 0) throw new Error(`name the operation as alias.operation, not ${operation}`);
      running.answer(operation.slice(0, dot), operation.slice(dot + 1), answer);
    },
    close,
  };
  return driven;
}

// Reading the audit log

/** Records of capability operations (outside effects), optionally for one `alias.operation`. */
export function operations(records: AuditRecord[], ref?: string): AuditRecord[] {
  return records.filter((r) => r.kind === 'operation' && (ref === undefined || `${String(r.data?.['capability'])}.${String(r.data?.['operation'])}` === ref));
}
