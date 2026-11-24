/** Shared setup for the host's tests: temporary folders, small apps on disk, raw requests and a headless page. */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import type { ClientRequest, IncomingHttpHeaders } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connectSession } from '@openappdefinition/view';
import type { RemoteSession, ResolvedSurface, ViewNode, ViewTransport } from '@openappdefinition/view';

type ResolvedView = ResolvedSurface;

export const here = dirname(fileURLToPath(import.meta.url));
export const repo = resolve(here, '../../..');
export const examples = join(repo, 'examples');
export const EXAMPLES = ['expense-agent', 'purchase-approval', 'site-inspection', 'support-dashboard', 'support-dashboard-premium', 'trip-planner', 'trip-savings', 'word-game'];

export function examplePath(name: string): string {
  return join(examples, name, `${name}.oad.json`);
}

/** A fresh temporary folder, removed when the test ends. */
export function tempDir(t: { after(fn: () => void | Promise<void>): void }): string {
  const dir = mkdtempSync(join(tmpdir(), 'oad-host-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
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
      tellMe: { capability: 'notify', scopes: ['notify.self'], reason: 'Tells you when the count is reset.', required: false },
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
 */
export function raw(port: number, options: { method?: string; path: string; headers?: Record<string, string>; body?: string | Buffer }): Promise<RawResponse> {
  return new Promise((resolveResponse, reject) => {
    const headers: Record<string, string> = { host: `127.0.0.1:${port}`, ...(options.headers ?? {}) };
    const named = new Set(Object.keys(headers).map((k) => k.toLowerCase()));
    if (options.body !== undefined && !named.has('content-length') && !named.has('transfer-encoding')) headers['content-length'] = String(Buffer.byteLength(options.body));
    const req = request({ host: '127.0.0.1', port, method: options.method ?? 'GET', path: options.path, headers, agent: false, setHost: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolveResponse({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', reject);
    });
    req.on('error', reject);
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
  status: HostMessage | undefined;
  readonly host: HostMessage[] = [];
  session: RemoteSession | undefined;
  ended = false;
  private req: ClientRequest | undefined;
  private handler: ((text: string) => void) | undefined;
  private readonly waiters = new Set<() => void>();

  private constructor(url: string) {
    this.url = new URL(url);
    this.port = Number(this.url.port);
  }

  static async open(url: string): Promise<HeadlessPage> {
    const page = new HeadlessPage(url);
    await page.connect();
    return page;
  }

  private notify(): void {
    for (const w of [...this.waiters]) w();
  }

  private connect(): Promise<void> {
    return new Promise((resolveConnected, reject) => {
      const req = request(
        { host: '127.0.0.1', port: this.port, method: 'GET', path: `${this.url.pathname}events`, headers: { host: `127.0.0.1:${this.port}`, accept: 'text/event-stream' }, agent: false, setHost: false },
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
    if (event === 'connection') this.connection = (JSON.parse(data) as { id: string }).id;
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
