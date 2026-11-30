/** Shared setup for the host's tests: temporary folders, small apps on disk, raw requests and a headless page. */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import type { ClientRequest, IncomingHttpHeaders } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connectSession } from '@openappdefinition/view';
import type { RemoteSession, ResolvedSurface, ViewNode, ViewTransport } from '@openappdefinition/view';
import { askPage, pageLife, pageSender } from '../src/browser/rejoin.ts';
import type { PageLife } from '../src/browser/rejoin.ts';

type ResolvedView = ResolvedSurface;

export const here = dirname(fileURLToPath(import.meta.url));
export const repo = resolve(here, '../../..');
export const examples = join(repo, 'examples');
export const EXAMPLES = ['component-gallery', 'expense-agent', 'five-in-a-row', 'grid-sketch', 'orrery', 'purchase-approval', 'rosette', 'site-inspection', 'slide', 'stackfall', 'support-dashboard', 'support-dashboard-premium', 'trip-planner', 'trip-savings', 'word-game'];

export function examplePath(name: string): string {
  return join(examples, name, `${name}.oad.json`);
}

/** Folders of the tests here, removed again as the test process ends. */
const made = new Set<string>();
process.once('exit', () => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

/** A fresh temporary folder, removed when the test ends. */
export function tempDir(t: { after(fn: () => void | Promise<void>): void }): string {
  const dir = mkdtempSync(join(tmpdir(), 'oad-host-test-'));
  made.add(dir);
  // An app that a later hook closes may still write into the folder while it is removed, and a closing app writes its
  // last save into it: the removal is tried again for up to a second, a folder that still cannot be removed is left so
  // that the later hooks run and close the app, and whatever is there is removed again as the test process ends.
  t.after(() => {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    } catch {
      // Removed as the test process ends.
    }
  });
  return dir;
}

export const CORE = { id: 'org.openappdefinition.core', version: '^0.2.0' };

/**
 * A counter with a visual and an agent surface, an action that needs
 * confirmation, a sensitive entry, an optional notification grant and a
 * code module that never returns.
 */
export function counterDefinition(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.hostcounter',
    version: '1.0.0',
    meta: { name: 'Counter', description: 'Counts presses.' },
    uses: { catalogs: { core: CORE } },
    capabilities: { notify: { contract: 'core:notify', description: 'Tells you about the count.', required: false } },
    grants: {
      // Notifying other people reaches beyond the app, so the host asks for this; a notice to the person alone it would not ask for.
      tellMe: { capability: 'notify', scopes: ['notify.self', 'notify.others'], reason: 'Tells you when the count is reset.', required: false },
      // A code module runs in the sandbox, so the host gives this without asking.
      spinning: { code: 'spin', reason: 'Runs a module that never ends, for testing.', required: false },
    },
    code: {
      spin: { description: 'Never returns.', runtime: 'js', input: {}, output: 'integer', source: 'export default function () { for (;;) {} }', limits: { timeMs: 1500 } },
    },
    state: {
      count: { type: 'integer', initial: 0, description: 'How many presses.' },
      note: { type: 'string?', description: 'A note.' },
      pin: { type: 'string?', sensitive: true, description: 'A secret.' },
    },
    actions: {
      bump: { description: 'Add one.', steps: [{ set: 'state.count', to: '=state.count + 1' }] },
      reset: { description: 'Start again from zero.', confirm: true, steps: [{ set: 'state.count', to: 0 }] },
      spin: { description: 'Run the module that never ends.', steps: [{ code: 'spin', with: {}, as: 'r', onError: [{ set: 'state.note', to: '=error.code' }] }] },
      setPin: { description: 'Set the secret.', input: { pin: { type: 'string' } }, steps: [{ set: 'state.pin', to: '=input.pin' }] },
    },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Counter',
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:text', props: { value: '=`Count ${state.count}`' } },
                { control: 'core:button', id: 'bump', props: { label: 'Bump' }, on: { press: { run: 'bump' } } },
                { control: 'core:button', id: 'reset', props: { label: 'Reset' }, on: { press: { run: 'reset' } } },
                { control: 'core:button', id: 'spin', props: { label: 'Spin' }, on: { press: { run: 'spin' } } },
                { control: 'core:textInput', id: 'note', props: { label: 'Note' }, bind: { value: 'state.note' } },
              ],
            },
          },
        },
      },
      agent: { instructions: 'Use bump to count.', tools: { exclude: ['spin', 'setPin'] } },
    },
    ...extra,
  };
}

/** Writes a definition (and optionally a sample document) into a folder and returns the definition's path. */
export function writeApp(dir: string, definition: unknown, name = 'app', sample?: unknown): string {
  const path = join(dir, `${name}.oad.json`);
  writeFileSync(path, JSON.stringify(definition, null, 2));
  if (sample !== undefined) writeFileSync(join(dir, 'sample-data.json'), JSON.stringify(sample));
  return path;
}

export interface RawResponse {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}

/**
 * A request with exactly the headers given (plus `Host` unless it is given,
 * and, with a body, its `Content-Length` as a browser sends it unless a
 * length or `Transfer-Encoding` is given), through no client library.
 *
 * Once the whole answer has arrived it resolves with it, even when writing
 * the rest of the body then fails: a host that refuses a body answers and
 * closes the connection while the client is still sending (`EPIPE`,
 * `ECONNRESET`).
 */
export function raw(port: number, options: { method?: string; path: string; headers?: Record<string, string>; body?: string | Buffer }): Promise<RawResponse> {
  return new Promise((resolveResponse, reject) => {
    const headers: Record<string, string> = { host: `127.0.0.1:${port}`, ...(options.headers ?? {}) };
    const named = new Set(Object.keys(headers).map((k) => k.toLowerCase()));
    if (options.body !== undefined && !named.has('content-length') && !named.has('transfer-encoding')) headers['content-length'] = String(Buffer.byteLength(options.body));
    let failure: Error | undefined;
    let answered = false;
    const req = request({ host: '127.0.0.1', port, method: options.method ?? 'GET', path: options.path, headers, agent: false, setHost: false }, (res) => {
      answered = true;
      const chunks: Buffer[] = [];
      const done = (): void => resolveResponse({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') });
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', done);
      res.on('error', (e) => (failure ??= e));
      // The answer arrived whole although the connection then failed: it is the answer.
      res.on('close', () => (res.complete ? done() : reject(failure ?? new Error('the answer was cut off'))));
    });
    req.on('error', (e) => {
      if (!answered) reject(e);
      else failure ??= e;
    });
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });
}

/** The parts of a response that must be identical between two refusals. */
export function shape(r: RawResponse): unknown {
  const { date: _date, connection: _connection, 'keep-alive': _keepAlive, ...headers } = r.headers;
  return { status: r.status, headers, body: r.body };
}

export interface HostMessage {
  type: string;
  [key: string]: unknown;
}

/**
 * A page without a browser: it opens the event stream, keeps the host's
 * messages, and drives the view session over the same channel the browser
 * script uses.
 */
export class HeadlessPage {
  readonly url: URL;
  readonly port: number;
  connection: string | undefined;
  /** The run number the stream's first event named. */
  run: unknown;
  /** The mark the stream's first event carried. */
  mark: unknown;
  status: HostMessage | undefined;
  readonly host: HostMessage[] = [];
  /** Every event of the stream in the order it arrived: its name and its text. */
  readonly arrivals: { event: string; data: string }[] = [];
  session: RemoteSession | undefined;
  ended = false;
  private req: ClientRequest | undefined;
  private handler: ((text: string) => void) | undefined;
  private readonly waiters = new Set<() => void>();
  private readonly says: string;

  private constructor(url: string, says: string) {
    this.url = new URL(url);
    this.port = Number(this.url.port);
    this.says = says;
  }

  /** Opens the stream; `says` is what the page says it can do with the device in the stream's address (such as `position+copy`), nothing by default. */
  static async open(url: string, says = ''): Promise<HeadlessPage> {
    const page = new HeadlessPage(url, says);
    await page.connect();
    return page;
  }

  private notify(): void {
    for (const w of [...this.waiters]) w();
  }

  private connect(): Promise<void> {
    return new Promise((resolveConnected, reject) => {
      const req = request(
        { host: '127.0.0.1', port: this.port, method: 'GET', path: `${this.url.pathname}events${this.says === '' ? '' : `/${this.says}`}`, headers: { host: `127.0.0.1:${this.port}`, accept: 'text/event-stream' }, agent: false, setHost: false },
        (res) => {
          if (res.statusCode !== 200) {
            reject(new Error(`the event stream answered ${res.statusCode}`));
            res.resume();
            return;
          }
          let buffer = '';
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => {
            buffer += chunk;
            let i: number;
            while ((i = buffer.indexOf('\n\n')) >= 0) {
              const block = buffer.slice(0, i);
              buffer = buffer.slice(i + 2);
              let event = 'message';
              const data: string[] = [];
              for (const line of block.split('\n')) {
                if (line.startsWith('event: ')) event = line.slice(7);
                else if (line.startsWith('data: ')) data.push(line.slice(6));
              }
              if (data.length === 0) continue;
              this.onEvent(event, data.join('\n'));
              if (event === 'connection') resolveConnected();
            }
          });
          // A stream that ends on its own fails whatever is waiting on it, so a test reports it and does not wait forever.
          const over = (): void => {
            this.ended = true;
            reject(new Error('the event stream ended before it named its connection'));
            void this.session?.dispose();
            this.notify();
          };
          res.on('end', over);
          res.on('error', over);
        },
      );
      req.on('error', reject);
      req.end();
      this.req = req;
    });
  }

  private onEvent(event: string, data: string): void {
    this.arrivals.push({ event, data });
    if (event === 'connection') {
      const first = JSON.parse(data) as { id: string; run?: unknown; mark?: unknown };
      this.connection = first.id;
      this.run = first.run;
      this.mark = first.mark;
    }
    else if (event === 'view') this.handler?.(data);
    else if (event === 'host') {
      const msg = JSON.parse(data) as HostMessage;
      this.host.push(msg);
      if (msg.type === 'status') this.status = msg;
    }
    this.notify();
  }

  /**
   * Calls `listener` whenever the page has received something (a message of
   * the host or the view session, or the end of its stream). Returns a
   * function that removes it.
   */
  onChange(listener: () => void): () => void {
    const entry = (): void => listener();
    this.waiters.add(entry);
    return () => {
      this.waiters.delete(entry);
    };
  }

  /** Resolves when `test` holds, checking after every message; rejects after `timeoutMs`. */
  waitFor(test: () => boolean, timeoutMs = 10_000, what = 'the expected message'): Promise<void> {
    if (test()) return Promise.resolve();
    return new Promise((resolveWait, reject) => {
      const check = (): void => {
        if (!test()) return;
        clearTimeout(timer);
        this.waiters.delete(check);
        resolveWait();
      };
      const timer = setTimeout(() => {
        this.waiters.delete(check);
        reject(new Error(`timed out waiting for ${what}`));
      }, timeoutMs);
      this.waiters.add(check);
    });
  }

  /** Requests the host put to this page that have not been withdrawn or answered from here. */
  open(kind?: string): HostMessage[] {
    const withdrawn = new Set(this.host.filter((m) => m.type === 'withdrawn').map((m) => m['id']));
    return this.host.filter((m) => m.type === 'request' && !withdrawn.has(m['id']) && !this.answered.has(m['id']) && (kind === undefined || m['kind'] === kind));
  }

  /** Ids this page has answered; the withdrawal may arrive after the answer's response. */
  private readonly answered = new Set<unknown>();

  async nextRequest(kind: string, timeoutMs = 10_000): Promise<HostMessage> {
    await this.waitFor(() => this.open(kind).length > 0, timeoutMs, `a ${kind} request`);
    return this.open(kind)[0]!;
  }

  async post(path: string, body: string, headers: Record<string, string> = {}): Promise<RawResponse> {
    return raw(this.port, { method: 'POST', path: `${this.url.pathname}${path}`, headers: { 'content-type': 'application/json', ...headers }, body });
  }

  /** App info, read through this page's address. */
  async info(part: string, extra: Record<string, unknown> = {}): Promise<{ status: number; value: unknown }> {
    const r = await this.post('info', JSON.stringify({ part, ...extra }));
    let value: unknown;
    try {
      value = JSON.parse(r.body);
    } catch {
      value = r.body;
    }
    return { status: r.status, value };
  }

  async answer(id: unknown, answer: unknown): Promise<number> {
    this.answered.add(id);
    return (await this.post('answer', JSON.stringify({ id, answer }))).status;
  }

  /** Waits for the status to reach one of `states`. */
  async state(states: string[], timeoutMs = 20_000): Promise<HostMessage> {
    await this.waitFor(() => states.includes(String(this.status?.['state'])), timeoutMs, `the page to be ${states.join(' or ')}`);
    return this.status!;
  }

  /** Waits for the app to be open and connects the view session. */
  async ready(timeoutMs = 20_000): Promise<RemoteSession> {
    await this.waitFor(() => ['ready', 'failed', 'declined', 'ended'].includes(String(this.status?.['state'])), timeoutMs, 'the app to open');
    if (this.status?.['state'] !== 'ready') throw new Error(`the app did not open: ${String(this.status?.['message'])}`);
    const connection = this.connection!;
    const transport: ViewTransport = {
      send: (text) => {
        // A request that cannot be delivered ends the session, which answers everything still waiting.
        this.post(`view/${connection}`, text).then(
          (r) => {
            if (r.status !== 204) void this.session?.dispose();
          },
          () => void this.session?.dispose(),
        );
      },
      listen: (handler) => {
        this.handler = handler;
        return () => {
          this.handler = undefined;
        };
      },
    };
    this.session = connectSession(transport);
    await this.waitFor(() => (this.session?.current().revision ?? 0) > 0, timeoutMs, 'the first tree');
    return this.session;
  }

  tree(): ResolvedView {
    return this.session!.current();
  }

  /** Waits until the current tree satisfies `test`. */
  async treeWhere(test: (tree: ResolvedView) => boolean, timeoutMs = 10_000): Promise<ResolvedView> {
    await this.waitFor(() => this.session !== undefined && test(this.session.current()), timeoutMs, 'the tree to change');
    return this.tree();
  }

  close(): void {
    this.req?.destroy();
    void this.session?.dispose();
  }
}

/** Every node of a tree, depth first. */
export function nodes(tree: ResolvedView): ViewNode[] {
  const out: ViewNode[] = [];
  const visit = (n: ViewNode): void => {
    out.push(n);
    for (const c of n.children) visit(c);
    for (const list of Object.values(n.slots)) for (const inst of list) for (const m of inst.nodes) visit(m);
  };
  for (const v of tree.views) if (v.root !== null) visit(v.root);
  return out;
}

/** The node with an author's id. */
export function byId(tree: ResolvedView, id: string): ViewNode {
  const n = nodes(tree).find((x) => x.id === id);
  if (n === undefined) throw new Error(`no node ${id}`);
  return n;
}

/** The text of the first text node, for the counter. */
export function countText(tree: ResolvedView): string {
  const n = nodes(tree).find((x) => x.control === 'org.openappdefinition.core:text');
  return String(n?.props['value'] ?? '');
}

/** A person's address on a device, as `runApp` gives it. */
export function addressOf(running: { people: { id: string; urls: Record<string, string> }[] }, person: string, device?: string): string {
  const p = running.people.find((x) => x.id === person);
  if (p === undefined) throw new Error(`no person ${person}`);
  const url = device === undefined ? Object.values(p.urls)[0] : p.urls[device];
  if (url === undefined) throw new Error(`no device ${String(device)} for ${person}`);
  return url;
}

/** Collects log lines. */
export function logger(): { lines: string[]; log: (line: string) => void } {
  const lines: string[] = [];
  return { lines, log: (line) => lines.push(line) };
}

/**
 * Resolves with the first value `attempt` gives that `test` accepts, trying
 * again every few milliseconds; rejects after `timeoutMs`. For a condition
 * the server reaches on its own a moment after a test acts.
 */
export async function eventually<T>(attempt: () => T | Promise<T>, test: (value: T) => boolean, what: string, timeoutMs = 10_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await attempt();
    if (test(value)) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

/** Whether an event stream at an address is accepted: its status, without keeping the stream. */
export async function streamStatus(url: string): Promise<number> {
  try {
    const page = await HeadlessPage.open(url);
    page.close();
    return 200;
  } catch (e) {
    const m = /answered (\d+)/.exec((e as Error).message);
    return m === null ? 0 : Number(m[1]);
  }
}

/**
 * Opens a page and the app on it, allowing everything a sheet asks as it
 * opens (an app shared among several people puts its optional instance
 * requests to the owner then).
 */
export async function openAllowing(url: string, timeoutMs = 20_000): Promise<HeadlessPage> {
  const page = await HeadlessPage.open(url);
  await page.waitFor(() => page.open('approve').length > 0 || ['ready', 'failed', 'declined', 'unanswered'].includes(String(page.status?.['state'])), timeoutMs, 'the sheet or the app');
  for (const req of page.open('approve')) {
    const answer: Record<string, unknown> = {};
    for (const r of req['requests'] as { key: string }[]) answer[r.key] = {};
    await page.answer(req['id'], answer);
  }
  await page.ready(timeoutMs);
  return page;
}

/** A clock moved by hand. Timers fire in order as it moves. */
export class HandClock {
  t = 0;
  private next = 1;
  readonly timers = new Map<number, { at: number; fn: () => void }>();
  now = (): number => this.t;
  setTimer = (fn: () => void, ms: number): unknown => {
    const id = this.next++;
    this.timers.set(id, { at: this.t + ms, fn });
    return id;
  };
  clearTimer = (handle: unknown): void => {
    this.timers.delete(handle as number);
  };
  /** Moves the clock on to the next timer and fires it. Returns the gap moved, or undefined when none is set. */
  fireNext(): number | undefined {
    let first: [number, { at: number; fn: () => void }] | undefined;
    for (const entry of this.timers) if (first === undefined || entry[1].at < first[1].at) first = entry;
    if (first === undefined) return undefined;
    const moved = first[1].at - this.t;
    this.t = first[1].at;
    this.timers.delete(first[0]);
    first[1].fn();
    return moved;
  }
}

/** The data block of the page at an address, as the page's script reads it. */
export async function pageDataAt(url: string): Promise<Record<string, unknown> | undefined> {
  const u = new URL(url);
  const r = await raw(Number(u.port), { path: u.pathname });
  const block = /<script type="application\/json" id="oad-app">([^<]*)<\/script>/.exec(r.body)?.[1];
  return block === undefined ? undefined : (JSON.parse(block) as Record<string, unknown>);
}

/**
 * The page's script without a browser: the real decisions of `pageLife`,
 * wired as the page's script wires them, over a stream that behaves as a
 * browser's event stream does. A stream that drops is connected again once
 * `retry` resolves (the browser's own wait), unless the page closed it; a
 * stream answered with anything but a stream is given up for good. The
 * looking runs on a clock moved by hand, and every request it makes waits
 * for `asking` first, so a test decides when each goes out. What the person
 * would send (`send`) goes through the page script's own gate, `pageSender`.
 */
export class StandInPage {
  readonly url: URL;
  readonly done: string[] = [];
  readonly life: PageLife;
  readonly clock = new HandClock();
  /** What the browser waits on before it connects a stream that dropped again. */
  retry: Promise<void> = Promise.resolve();
  /** What each request of the looking waits on before it goes out. */
  asking: Promise<void> = Promise.resolve();
  /** While asleep, the page acts on nothing that arrives: the stream still drops and connects again. */
  asleep = false;
  /** How many times the stream was connected. */
  connects = 0;
  /** How many times the stream dropped or was refused. */
  drops = 0;
  /** How many times a stream was answered as a stream (opened). */
  opens = 0;
  status: Record<string, unknown> | undefined;
  private req: ClientRequest | undefined;
  private closedByPage = false;
  private readonly sender: (url: string, body: string) => Promise<Response>;

  constructor(url: string, data: Record<string, unknown>) {
    this.url = new URL(url);
    this.life = pageLife({
      run: data['run'],
      mark: data['mark'],
      ask: async (signal) => {
        await this.asking;
        return askPage(this.url.href, signal);
      },
      reload: () => this.done.push('reload'),
      closeStream: () => {
        this.done.push('closeStream');
        this.closedByPage = true;
        this.req?.destroy();
      },
      showEnded: (reason) => this.done.push(`ended:${String(reason)}`),
      showReturning: () => this.done.push('returning'),
      showStoppedLooking: () => this.done.push('stoppedLooking'),
      now: this.clock.now,
      setTimer: this.clock.setTimer,
      clearTimer: this.clock.clearTimer,
    });
    this.sender = pageSender(this.life);
  }

  /** Sends `value` as JSON to `path` under the page's address, as the page's script sends anything: through its gate. */
  send(path: string, value: unknown): Promise<Response> {
    return this.sender(new URL(path, this.url).href, JSON.stringify(value));
  }

  /** The stream drops (the network went away, the computer slept) without the page or the host closing it: the browser connects it again once `retry` resolves. */
  drop(): void {
    this.req?.destroy();
  }

  /** Reads the page's data at its address, as a browser loading it would, and connects its stream. */
  static async open(url: string): Promise<StandInPage> {
    const data = await pageDataAt(url);
    if (data === undefined) throw new Error('the address did not answer with a page');
    const page = new StandInPage(url, data);
    page.connect();
    await page.waitFor(() => page.status !== undefined, 10_000, 'the first status');
    return page;
  }

  /** Resolves once `test` holds, checking as things arrive and every few milliseconds; rejects after `timeoutMs`. */
  waitFor(test: () => boolean, timeoutMs: number, what: string): Promise<void> {
    return eventually(() => test(), (v) => v, what, timeoutMs).then(() => undefined);
  }

  /** Connects the page's stream, as the browser does when the page's script starts. */
  connect(): void {
    if (this.closedByPage) return;
    this.connects++;
    let over = false;
    const dropped = (gaveUp: boolean): void => {
      if (over) return;
      over = true;
      this.drops++;
      if (this.closedByPage) return;
      this.life.streamFailed(gaveUp);
      if (!gaveUp) void this.retry.then(() => this.connect());
    };
    const req = request({ host: '127.0.0.1', port: Number(this.url.port), method: 'GET', path: `${this.url.pathname}events`, headers: { host: this.url.host, accept: 'text/event-stream' }, agent: false, setHost: false }, (res) => {
      if (res.statusCode !== 200 || !String(res.headers['content-type'] ?? '').startsWith('text/event-stream')) {
        res.resume();
        return dropped(true);
      }
      this.opens++;
      this.life.opened();
      let buffer = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => {
        buffer += chunk;
        let i: number;
        while ((i = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, i);
          buffer = buffer.slice(i + 2);
          let event = 'message';
          const data: string[] = [];
          for (const line of block.split('\n')) {
            if (line.startsWith('event: ')) event = line.slice(7);
            else if (line.startsWith('data: ')) data.push(line.slice(6));
          }
          if (data.length === 0 || this.asleep) continue;
          this.onEvent(event, data.join('\n'));
        }
      });
      res.on('end', () => dropped(false));
      res.on('error', () => dropped(false));
      res.on('close', () => dropped(false));
    });
    req.on('error', () => dropped(false));
    req.end();
    this.req = req;
  }

  private onEvent(type: string, text: string): void {
    if (!this.life.event(type, text)) return;
    if (type !== 'host') return;
    const msg = JSON.parse(text) as Record<string, unknown>;
    if (msg['type'] !== 'status') return;
    this.status = msg;
    if (msg['state'] === 'ended') this.life.ended(msg);
    else if (msg['state'] === 'closed') this.life.closed(msg);
  }

  /** Closes the stream for good, as leaving the page does. */
  close(): void {
    this.closedByPage = true;
    this.req?.destroy();
  }
}
