/** Shared fakes for the screen's tests: a clock the test moves by hand, a host window that records what the page sends, and a happy-dom window. */
import { Window } from 'happy-dom';
import type { ScreenClock } from '../src/screen/frame-height.ts';
import type { RunningApp, ScreenData, ScreenLine, StartApp, StartOptions } from '../src/screen/types.ts';

export interface ManualClock extends ScreenClock {
  /** Moves time on, running every timer that falls due, in order. */
  advance(ms: number): Promise<void>;
  /** Timers still waiting. */
  readonly waiting: number;
}

export function manualClock(): ManualClock {
  let t = 0;
  let seq = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const clock: ManualClock = {
    now: () => t,
    setTimeout(fn, ms) {
      const id = ++seq;
      timers.set(id, { at: t + Math.max(0, ms), fn });
      return id;
    },
    clearTimeout(handle) {
      timers.delete(handle as number);
    },
    requestFrame(fn) {
      clock.setTimeout(fn, 16);
    },
    async advance(ms) {
      const end = t + ms;
      for (;;) {
        await settle();
        let next: [number, { at: number; fn: () => void }] | undefined;
        for (const e of timers) if (e[1].at <= end && (next === undefined || e[1].at < next[1].at || (e[1].at === next[1].at && e[0] < next[0]))) next = e;
        if (next === undefined) break;
        timers.delete(next[0]);
        t = next[1].at;
        next[1].fn();
      }
      t = end;
      await settle();
    },
    get waiting() {
      return timers.size;
    },
  };
  return clock;
}

/** Lets promises that are ready run. */
export async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
  await new Promise((r) => setImmediate(r));
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

/**
 * Lets promises that are ready run, as `settle` does, until `done` is true:
 * for work that waits on more than promises, such as a digest the platform
 * works out on a thread of its own. Fails after `ms` of real time.
 */
export async function settleUntil(what: string, done: () => boolean, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  for (;;) {
    await settle();
    if (done()) return;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

export interface Sent {
  jsonrpc: string;
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

export interface FakeHost {
  window: Window;
  document: Document;
  /** The parent window as the page sees it: it records what is posted to it. */
  parent: { postMessage(message: unknown, origin: string): void };
  /** Every message the page posted, in order. */
  sent: Sent[];
  /** Delivers a message to the page as if the host posted it. */
  deliver(data: unknown, source?: unknown): void;
  /** Answers the page's request with this method. */
  answer(method: string, result: Record<string, unknown>): void;
  /** Answers with an error. */
  fail(method: string): void;
  /** Methods the page sent, in order. */
  methods(): string[];
  /** Puts the frame in view or out of it, as a browser's observer of sight tells it. */
  setInView(inView: boolean): void;
  /** Hides the document or shows it, as a browser does when its tab is left or come back to. */
  setHidden(hidden: boolean): void;
  close(): Promise<void>;
}

/** The key the stand-in server writes into the page's document, and the stand-in tools take. */
export const TEST_KEY = 'TestPageKey_0123456789-abcdefghijklmnopqrst';

/**
 * A host window whose document holds the page's key as the server writes it:
 * `key` by default, none for null, or any other text as it is. `hidden`
 * starts the document hidden; a `silent` observer of sight says nothing until
 * `setInView` is called.
 */
export function fakeHost(opts: { key?: string | null; inView?: boolean; hidden?: boolean; observer?: 'tells' | 'silent' } = {}): FakeHost {
  const window = new Window({ url: 'http://localhost/' });
  const document = window.document as unknown as Document;
  let hidden = opts.hidden ?? false;
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') });
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  // An observer of sight as a browser gives one: it tells each new observer, soon after it observes, whether the frame is in view, and tells again on each change.
  let inView = opts.inView ?? true;
  const observers = new Set<(entries: { isIntersecting: boolean }[]) => void>();
  (window as unknown as Record<string, unknown>)['IntersectionObserver'] = class {
    private readonly cb: (entries: { isIntersecting: boolean }[]) => void;
    constructor(cb: (entries: { isIntersecting: boolean }[]) => void) {
      this.cb = cb;
    }
    observe(): void {
      observers.add(this.cb);
      if (opts.observer === 'silent') return;
      queueMicrotask(() => {
        if (observers.has(this.cb)) this.cb([{ isIntersecting: inView }]);
      });
    }
    disconnect(): void {
      observers.delete(this.cb);
    }
  };
  const key = opts.key === undefined ? TEST_KEY : opts.key;
  if (key !== null) {
    const meta = document.createElement('meta');
    meta.setAttribute('name', 'oad-page-key');
    meta.setAttribute('content', key);
    document.head.appendChild(meta);
  }
  const sent: Sent[] = [];
  const parent = {
    postMessage(message: unknown) {
      sent.push(JSON.parse(JSON.stringify(message)) as Sent);
    },
  };
  const deliver = (data: unknown, source: unknown = parent): void => {
    const event = new window.MessageEvent('message', { data });
    Object.defineProperty(event, 'source', { value: source });
    window.dispatchEvent(event);
  };
  const lastRequest = (method: string): Sent => {
    const m = [...sent].reverse().find((s) => s.method === method && s.id !== undefined);
    if (m === undefined) throw new Error(`the page sent no ${method}`);
    return m;
  };
  return {
    window,
    document,
    parent,
    sent,
    deliver,
    answer(method, result) {
      deliver({ jsonrpc: '2.0', id: lastRequest(method).id, result });
    },
    fail(method) {
      deliver({ jsonrpc: '2.0', id: lastRequest(method).id, error: { code: -32000, message: 'refused' } });
    },
    methods: () => sent.filter((s) => s.method !== undefined).map((s) => s.method!),
    setInView(v) {
      inView = v;
      for (const cb of [...observers]) cb([{ isIntersecting: v }]);
    },
    setHidden(h) {
      hidden = h;
      document.dispatchEvent(new window.Event('visibilitychange') as unknown as Event);
    },
    close: async () => {
      await window.happyDOM.close();
    },
  };
}

/** A host context like the one a chat product gives. */
export function hostContext(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    theme: 'dark',
    displayMode: 'inline',
    availableDisplayModes: ['inline', 'fullscreen'],
    containerDimensions: { width: 735, maxHeight: 5000 },
    locale: 'en-US',
    timeZone: 'America/New_York',
    platform: 'desktop',
    safeAreaInsets: { top: 12, right: 12, bottom: 12, left: 12 },
    ...extra,
  };
}

export const ALL_CAPABILITIES = { openLinks: {}, downloadFile: {}, updateModelContext: { text: {} }, message: { text: {} }, serverTools: {}, serverResources: {}, logging: {}, sandbox: {} };

export function initializeResult(capabilities: Record<string, unknown> = ALL_CAPABILITIES, context: Record<string, unknown> = hostContext()): Record<string, unknown> {
  return { protocolVersion: '2026-01-26', hostInfo: { name: 'test-host', version: '1.0.0' }, hostCapabilities: capabilities, hostContext: context };
}

/** A screen's data for a small app. */
export function screenData(extra: Partial<ScreenData> = {}): ScreenData {
  return { oadScreen: 1, app: 'tasks', definition: { oad: '0.2', name: 'Tasks' }, sample: {}, version: '3', address: 'http://127.0.0.1:4100/tasks/', ...extra };
}

export interface FakeApp extends RunningApp {
  readonly calls: string[];
  readonly data: ScreenData | undefined;
  readonly options: StartOptions | undefined;
  say(line: ScreenLine): void;
}

/** A `startApp` that draws one line of text and records what the page asks of it. */
export function fakeStart(opts: { name?: string; sampled?: boolean; stopDelay?: Promise<void> } = {}): { start: StartApp; apps: FakeApp[] } {
  const apps: FakeApp[] = [];
  const start: StartApp = async (root, data, options) => {
    const calls: string[] = [];
    const p = root.ownerDocument.createElement('p');
    p.textContent = 'The app is drawn here.';
    root.appendChild(p);
    const app: FakeApp = {
      open: true,
      name: opts.name ?? 'Tasks',
      sampled: opts.sampled ?? true,
      calls,
      data,
      options,
      setMode: (m) => calls.push(`mode ${m}`),
      setPaused: (p) => calls.push(`paused ${p}`),
      setLanguages: (l) => calls.push(`languages ${l.join(' ')}`),
      stop: async () => {
        calls.push('stop begins');
        if (opts.stopDelay !== undefined) await opts.stopDelay;
        calls.push('stopped');
      },
      say: (line) => options?.say?.(line),
    };
    apps.push(app);
    return app;
  };
  return { start, apps };
}
