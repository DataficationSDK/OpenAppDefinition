/**
 * For the playground's tests in a real browser: the build written to a
 * folder of the test's own, a small server for it (at any path, beside
 * pages of the test's own), and one Chrome with a profile of its own,
 * driven over its debugging interface, that records every request any of
 * its pages, frames and workers make. Runs only when OAD_CHROME holds the
 * path of a Chrome binary. Chrome is told that no name but 127.0.0.1
 * exists, so nothing can reach the network even by mistake.
 */
import { spawnSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { createReadStream, existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { extname, join, normalize, sep } from 'node:path';
import { startChrome } from '../../host/test/start-chrome.ts';
import type { StartedChrome } from '../../host/test/start-chrome.ts';
import { pkg } from './helpers.ts';

export const CHROME = process.env['OAD_CHROME'];
export const SKIP = CHROME === undefined || CHROME === '' ? 'set OAD_CHROME to the path of a Chrome binary to run the playground in a real browser' : false;

/** Builds the package into a new folder, without sourcemaps, and returns the folder. */
export function buildInto(): string {
  const out = mkdtempSync(join(tmpdir(), 'oad-playground-build-'));
  const r = spawnSync(process.execPath, ['scripts/build.ts', '--no-sourcemaps', '--out', out], { cwd: pkg, encoding: 'utf8', timeout: 60_000 });
  if (r.status !== 0) throw new Error(`the build failed: ${r.stderr || r.stdout}`);
  return out;
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
};

export interface Served {
  /** The server's origin and the path the build is served under, ending in a slash. */
  base: string;
  origin: string;
  /** Every path the server was asked for. */
  asked: string[];
  close(): Promise<void>;
}

/**
 * Serves `dir` under `prefix` (such as `/` or `/try/it/`) and the given
 * pages at their own paths. A page of the test's own may hold its own
 * Content Security Policy, given as a header.
 */
export function serve(dir: string, prefix = '/', pages: Record<string, { body: string; csp?: string }> = {}): Promise<Served> {
  const asked: string[] = [];
  const server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url ?? '/', 'http://local').pathname);
    asked.push(path);
    const page = pages[path];
    if (page !== undefined) {
      res.writeHead(200, { 'content-type': TYPES[extname(path)] ?? (TYPES['.html'] as string), 'cache-control': 'no-store', ...(page.csp === undefined ? {} : { 'content-security-policy': page.csp }) });
      res.end(page.body);
      return;
    }
    if (!path.startsWith(prefix)) {
      res.writeHead(404).end('not found');
      return;
    }
    const file = normalize(join(dir, path.slice(prefix.length) || 'playground.html'));
    if (!file.startsWith(dir + sep) || !existsSync(file) || !statSync(file).isFile()) {
      res.writeHead(404).end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
    createReadStream(file).pipe(res);
  });
  return new Promise((ok) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      const origin = `http://127.0.0.1:${port}`;
      ok({ base: `${origin}${prefix}`, origin, asked, close: () => new Promise<void>((done) => server.close(() => done())) });
    });
  });
}

export async function until<T>(what: string, attempt: () => Promise<T | null | undefined | false> | T | null | undefined | false, timeoutMs = 20_000): Promise<T> {
  const end = Date.now() + timeoutMs;
  let last: unknown;
  for (;;) {
    try {
      const v = await attempt();
      if (v !== null && v !== undefined && v !== false) return v;
    } catch (e) {
      last = e;
    }
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}${last instanceof Error ? `: ${last.message}` : ''}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

/**
 * Helpers defined in the page: they reach into the playground's shadow
 * root and into the documents of the app's windows.
 */
export const PAGE_HELPERS = `(() => {
  const host = () => document.querySelector('oad-playground');
  const ui = () => host().shadowRoot;
  const pg = () => ui().querySelector('.oadpg');
  const frames = () => [...ui().querySelectorAll('.oadpg-device > iframe')];
  const appRoot = (i = 0) => { const f = frames()[i]; const d = f && f.contentDocument; const h = d && d.querySelector('.oad-host'); return h && h.shadowRoot; };
  const visible = (el) => el && el.getClientRects().length > 0 && el.closest('[hidden], [inert]') === null;
  const offset = (el) => { let x = 0, y = 0; const view = el.ownerDocument.defaultView; if (view !== window) { const f = frames().find((f) => f.contentWindow === view); const r = f.getBoundingClientRect(); x = r.left + f.clientLeft; y = r.top + f.clientTop; } return { x, y }; };
  window.__pg = {
    host, ui, pg, frames, appRoot, visible,
    state: () => pg().getAttribute('data-state'),
    check: () => pg().getAttribute('data-check'),
    status: () => ui().querySelector('.oadpg-status').textContent,
    findings: () => [...ui().querySelectorAll('.oadpg-finding')].map((b) => ({ severity: b.dataset.severity, code: b.dataset.code || '', line: Number(b.dataset.line), text: b.textContent })),
    appText: (i = 0) => { const r = appRoot(i); const m = r && r.querySelector('.oad-shell-main'); return m ? m.innerText : ''; },
    dialog: (i = 0) => { const r = appRoot(i); return r ? r.querySelector('dialog[open]') : null; },
    center: (el) => { el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }); const r = el.getBoundingClientRect(); const o = offset(el); return { x: o.x + r.left + r.width / 2, y: o.y + r.top + r.height / 2 }; },
    appButton: (text, i = 0) => { const r = appRoot(i); return r ? [...r.querySelectorAll('button')].find((b) => b.textContent.trim() === text && visible(b) && !b.disabled) || null : null; },
    uiButton: (text) => [...ui().querySelectorAll('button, a')].find((b) => (b.textContent.trim() === text || b.getAttribute('aria-label') === text) && visible(b) && !b.disabled) || null,
    editor: () => ui().querySelector('.oadpg-input'),
    appField: (label, i = 0) => { const r = appRoot(i); if (!r) return null; const l = [...r.querySelectorAll('label')].find((x) => x.textContent.trim().startsWith(label)); const id = l && l.getAttribute('for'); return id ? r.getElementById(id) : null; },
    failed: (i = 0) => { const r = appRoot(i); return r ? [...r.querySelectorAll('[data-oad-placeholder]')].map((p) => p.getAttribute('data-oad-placeholder') + ': ' + p.textContent).filter((p) => /^(failed|malformed)/.test(p)) : ['no app']; },
    drawn: (i = 0) => { const r = appRoot(i); return r ? r.querySelectorAll('.oad-shell-main [data-oad-key]').length : 0; },
  };
  return true;
})()`;

interface Waiting {
  resolve(v: Record<string, unknown>): void;
  reject(e: Error): void;
}

/** One Chrome of a test's own, driven over its debugging interface; `stop` ends it and removes its profile. */
export class Browser {
  private ws!: WebSocket;
  private next = 1;
  private readonly waiting = new Map<number, Waiting>();
  private readonly listeners: ((m: { method: string; params: Record<string, unknown>; sessionId?: string }) => void)[] = [];
  /** Every address a page, a frame or a worker asked for, in order. */
  readonly requests: string[] = [];
  /** Exceptions and console errors of the page. */
  readonly problems: string[] = [];
  /** What the browser itself reported for the page, such as a request the Content Security Policy refused. */
  readonly reports: string[] = [];
  session = '';

  private readonly chrome: ChildProcess;
  private readonly profile: string;
  /** The folder every download of this browser is saved in, removed with its profile. */
  readonly downloads: string;

  private constructor(chrome: ChildProcess, profile: string, downloads: string) {
    this.chrome = chrome;
    this.profile = profile;
    this.downloads = downloads;
  }

  /** Starts Chrome; with `gpu`, it may fill pixels on the graphics card, where there is one, instead of always on the processor. */
  static async start(path: string, width = 1280, height = 900, options: { gpu?: boolean } = {}): Promise<Browser> {
    const profile = mkdtempSync(join(tmpdir(), 'oad-playground-chrome-'));
    let started: StartedChrome;
    try {
      started = await startChrome(path, { profile, transport: 'port', removeOnExit: profile, args: ['--headless=new', '--no-first-run', '--no-default-browser-check', ...(options.gpu === true ? [] : ['--disable-gpu']), '--disable-extensions', '--disable-background-networking', '--disable-component-update', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', 'about:blank'] });
    } catch (e) {
      rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      throw e;
    }
    const browser = new Browser(started.process, profile, started.downloads);
    try {
      const ws = new WebSocket(started.browserSocket);
      browser.ws = ws;
      await new Promise<void>((resolve, reject) => {
        ws.onopen = () => resolve();
        ws.onerror = () => reject(new Error('could not reach Chrome'));
      });
      ws.onmessage = (event) => {
        const m = JSON.parse(String(event.data)) as { id?: number; result?: Record<string, unknown>; error?: { message: string }; method?: string; params?: Record<string, unknown>; sessionId?: string };
        if (m.id !== undefined) {
          const w = browser.waiting.get(m.id);
          browser.waiting.delete(m.id);
          if (m.error !== undefined) w?.reject(new Error(m.error.message));
          else w?.resolve(m.result ?? {});
          return;
        }
        if (m.method !== undefined) for (const l of browser.listeners) l({ method: m.method, params: m.params ?? {}, ...(m.sessionId === undefined ? {} : { sessionId: m.sessionId }) });
      };
      browser.listeners.push((m) => {
        if (m.method === 'Network.requestWillBeSent') browser.requests.push(String((m.params['request'] as { url?: string } | undefined)?.url ?? ''));
        if (m.method === 'Runtime.exceptionThrown') browser.problems.push(`exception: ${JSON.stringify((m.params['exceptionDetails'] as { exception?: { description?: string } })?.exception?.description ?? m.params).slice(0, 400)}`);
        if (m.method === 'Runtime.consoleAPICalled' && m.params['type'] === 'error') browser.problems.push(`console error: ${JSON.stringify(m.params['args']).slice(0, 400)}`);
        if (m.method === 'Log.entryAdded') {
          const entry = m.params['entry'] as { source?: string; level?: string; text?: string } | undefined;
          if (entry?.level === 'error' || entry?.source === 'security' || /Content Security Policy/i.test(entry?.text ?? '')) browser.reports.push(`${entry?.source ?? ''} ${entry?.level ?? ''}: ${(entry?.text ?? '').slice(0, 400)}`);
        }
        if (m.method === 'Target.attachedToTarget') {
          // A worker or a frame of its own process: its requests are recorded too.
          const sessionId = String(m.params['sessionId']);
          void browser.send('Network.enable', {}, sessionId).catch(() => undefined);
          void browser.send('Log.enable', {}, sessionId).catch(() => undefined);
          void browser.send('Runtime.runIfWaitingForDebugger', {}, sessionId).catch(() => undefined);
        }
      });
      const { targetId } = (await browser.send('Target.createTarget', { url: 'about:blank' }, null)) as { targetId: string };
      const { sessionId } = (await browser.send('Target.attachToTarget', { targetId, flatten: true }, null)) as { sessionId: string };
      browser.session = sessionId;
      await browser.send('Network.enable');
      await browser.send('Runtime.enable');
      await browser.send('Page.enable');
      await browser.send('Log.enable');
      await browser.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
      // The page keeps the focus a window in front has, whatever the keys of a test do, so that it draws its frames as such a window does.
      await browser.send('Emulation.setFocusEmulationEnabled', { enabled: true });
      await browser.size(width, height);
      return browser;
    } catch (e) {
      await browser.stop();
      throw e;
    }
  }

  /** A command to the page this test opened, to another session, or (with null) to the browser. */
  send(method: string, params: Record<string, unknown> = {}, session: string | null = this.session): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const id = this.next++;
      this.waiting.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params, ...(session === null ? {} : { sessionId: session }) }));
    });
  }

  async size(width: number, height: number): Promise<void> {
    await this.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  }

  async colorScheme(mode: 'light' | 'dark'): Promise<void> {
    await this.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: mode }] });
  }

  /** Opens an address and waits until the page has loaded and its helpers are in. */
  async open(url: string): Promise<void> {
    await this.send('Page.navigate', { url });
    await until('the page to load', async () => (await this.value('document.readyState === "complete" && !!document.querySelector("oad-playground") && !!document.querySelector("oad-playground").shadowRoot')) === true, 20_000);
    await this.value(PAGE_HELPERS);
  }

  /** Evaluates an expression in the page and returns its value. */
  async value(expression: string): Promise<unknown> {
    const r = (await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })) as { result?: { value?: unknown }; exceptionDetails?: { text?: string; exception?: { description?: string } } };
    if (r.exceptionDetails !== undefined) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? 'the page threw');
    return r.result?.value;
  }

  /** Waits until an expression in the page is true. */
  async waitFor(what: string, expression: string, timeoutMs = 20_000): Promise<void> {
    await until(what, async () => (await this.value(expression)) === true, timeoutMs);
  }

  /** Presses at the middle of what the expression finds, as a person does with a mouse. */
  async press(what: string, finder: string, timeoutMs = 10_000): Promise<void> {
    const at = await until(`${what} to be there`, async () => (await this.value(`(() => { const el = ${finder}; return el ? window.__pg.center(el) : null; })()`)) as { x: number; y: number } | null, timeoutMs);
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y });
    for (const type of ['mousePressed', 'mouseReleased']) await this.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', clickCount: 1 });
  }

  /** Types text where the focus is, as a keyboard does. */
  async type(text: string): Promise<void> {
    await this.send('Input.insertText', { text });
  }

  /** Presses one key where the focus is: `Tab`, `Enter`, `Escape`, with Shift when asked. */
  async key(key: 'Tab' | 'Enter' | 'Escape' | 'Backspace', shift = false): Promise<void> {
    const codes: Record<string, number> = { Tab: 9, Enter: 13, Escape: 27, Backspace: 8 };
    const base = { key, code: key, windowsVirtualKeyCode: codes[key], nativeVirtualKeyCode: codes[key], modifiers: shift ? 8 : 0 };
    await this.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base });
    if (key === 'Enter') await this.send('Input.dispatchKeyEvent', { type: 'char', ...base, text: '\r' });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  }

  /** Approves the permission sheet in each window, the way a person would: the approving button brought into view first where the window is too short to show all of the sheet, then pressed after its activation delay. */
  async approve(windows = 1): Promise<void> {
    for (let i = 0; i < windows; i++) {
      const open = await this.value(`!!window.__pg.dialog(${i})`);
      if (open !== true) continue;
      await this.value(`(() => { const d = window.__pg.dialog(${i}); const b = d && d.querySelector('[data-action=confirm], [data-action=approve]'); if (b) window.__pg.center(b); return true; })()`);
      await new Promise((r) => setTimeout(r, 700));
      await this.press('the approving button', `(() => { const d = window.__pg.dialog(${i}); return d && d.querySelector('[data-action=confirm], [data-action=approve]'); })()`);
    }
  }

  async screenshot(): Promise<Buffer> {
    const r = (await this.send('Page.captureScreenshot', { format: 'png' })) as { data: string };
    return Buffer.from(r.data, 'base64');
  }

  async stop(): Promise<void> {
    try {
      this.ws?.close();
    } catch {
      // Closed already.
    }
    await endChrome(this.chrome, () => this.chrome.kill('SIGTERM'));
    // The browser's helper processes can still write into the profile for a moment after it ends.
    rmSync(this.profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

/**
 * Ends a Chrome: asks it to close (`ask`), waits for it to end, and kills it
 * if it has not ended within `ms`. It has ended when this returns, so that
 * its profile can be removed; a busy machine can take seconds to close it.
 */
export async function endChrome(chrome: ChildProcess, ask: () => unknown, ms = 10_000): Promise<void> {
  if (chrome.exitCode !== null || chrome.signalCode !== null) return;
  const ended = new Promise<void>((r) => chrome.once('exit', () => r()));
  // Its answer is not waited for: a browser that is closing may end before it answers. If it does not end, it is killed below.
  void Promise.resolve()
    .then(ask)
    .catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<'late'>((r) => (timer = setTimeout(() => r('late'), ms)));
  if ((await Promise.race([ended, late])) === 'late') {
    chrome.kill('SIGKILL');
    await ended;
  }
  clearTimeout(timer);
}

/** The requests that went to another origin than the server's: there must be none. */
export function elsewhere(requests: readonly string[], origin: string): string[] {
  return requests.filter((u) => {
    if (u === '' || u.startsWith('data:') || u.startsWith('blob:') || u === 'about:blank') return false;
    try {
      return new URL(u).origin !== origin;
    } catch {
      return true;
    }
  });
}
