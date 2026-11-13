/**
 * Takes screenshots of the gallery in headless Chrome and checks it in a
 * real browser. One foreground process: it serves dist/ on a local port,
 * starts Chrome, drives it over the DevTools protocol on a pipe (no
 * debugging port is opened), closes Chrome, waits for it to exit and shuts
 * the server down.
 *
 * The protocol is used rather than `--screenshot` with
 * `--virtual-time-budget`, because virtual time fast-forwards the page's
 * timers while the code worker runs in real time, which would make the
 * runner report time limits that were never reached. `--dump-dom` cannot
 * see into shadow roots, so the checks read the page through the protocol.
 *
 * Usage, from packages/web after `node scripts/build.ts`:
 *   node scripts/shoot.ts --out <dir> --profile <dir> [--chrome <path>]
 */
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { createReadStream, existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';

const pkg = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(pkg, 'dist');

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] !== undefined ? (process.argv[i + 1] as string) : fallback;
}

const outDir = resolve(arg('out', join(dist, 'shots')));
const profile = resolve(arg('profile', join(dist, 'chrome-profile')));
const chromePath = arg('chrome', process.env['CHROME'] ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
const only = arg('only', '');

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.map': 'application/json',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
};

function serve(): Promise<{ url: string; close(): Promise<void> }> {
  const server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url ?? '/', 'http://local').pathname);
    if (path === '/favicon.ico') {
      res.writeHead(204).end();
      return;
    }
    const file = normalize(join(dist, path === '/' ? 'gallery.html' : path));
    if (!file.startsWith(dist + sep) || !existsSync(file) || !statSync(file).isFile()) {
      res.writeHead(404).end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
    createReadStream(file).pipe(res);
  });
  return new Promise((ok) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      ok({ url: `http://127.0.0.1:${port}/`, close: () => new Promise<void>((done) => server.close(() => done())) });
    });
  });
}

interface Pending {
  resolve(v: unknown): void;
  reject(e: Error): void;
}

/** A minimal DevTools protocol client over Chrome's pipe: messages are JSON separated by NUL bytes. */
class Protocol {
  private id = 0;
  private buffer = '';
  private readonly pending = new Map<number, Pending>();
  private readonly listeners: ((msg: { method: string; params: Record<string, unknown>; sessionId?: string }) => void)[] = [];
  private readonly input: Writable;

  constructor(input: Writable, output: Readable) {
    this.input = input;
    output.setEncoding('utf8');
    output.on('data', (chunk: string) => {
      this.buffer += chunk;
      let i: number;
      while ((i = this.buffer.indexOf('\0')) >= 0) {
        const text = this.buffer.slice(0, i);
        this.buffer = this.buffer.slice(i + 1);
        const msg = JSON.parse(text) as { id?: number; result?: unknown; error?: { message: string }; method?: string; params?: Record<string, unknown>; sessionId?: string };
        if (msg.id !== undefined) {
          const p = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error !== undefined) p?.reject(new Error(msg.error.message));
          else p?.resolve(msg.result);
        } else if (msg.method !== undefined) {
          for (const l of this.listeners) l({ method: msg.method, params: msg.params ?? {}, ...(msg.sessionId === undefined ? {} : { sessionId: msg.sessionId }) });
        }
      }
    });
  }

  send<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<T> {
    const id = ++this.id;
    this.input.write(`${JSON.stringify({ id, method, params, ...(sessionId === undefined ? {} : { sessionId }) })}\0`);
    return new Promise<T>((resolve, reject) => this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject }));
  }

  on(listener: (msg: { method: string; params: Record<string, unknown>; sessionId?: string }) => void): () => void {
    this.listeners.push(listener);
    return () => {
      const i = this.listeners.indexOf(listener);
      if (i >= 0) this.listeners.splice(i, 1);
    };
  }
}

interface Shot {
  name: string;
  query: string;
  width: number;
  height: number;
  mode: 'light' | 'dark';
  full?: boolean;
  /** An expression that is true once the page is ready to capture. */
  ready?: string;
}

const READY = "document.body && document.body.dataset.ready === 'yes'";
/** Looks into every host root's shadow tree. */
const SHADOW = `(() => { const roots = [...document.querySelectorAll('.oad-host')].map((h) => h.shadowRoot).filter(Boolean); return roots; })()`;

function shots(): Shot[] {
  const views = ['sheet-trip-planner', 'sheet-word-game', 'sheet-support-dashboard-premium', 'sheet-expense-agent', 'sheet-hostile', 'confirm', 'explanation', 'report', 'audit', 'code'];
  const full = new Set(['explanation', 'report', 'audit', 'code']);
  const out: Shot[] = [];
  for (const mode of ['light', 'dark'] as const) {
    for (const v of views) out.push({ name: `${v}-${mode}`, query: `?view=${v}&mode=${mode}`, width: 1280, height: 900, mode, full: full.has(v) });
  }
  for (const v of ['sheet-trip-planner', 'sheet-hostile', 'confirm', 'explanation', 'report', 'audit', 'code']) {
    out.push({ name: `${v}-narrow-light`, query: `?view=${v}&mode=light`, width: 320, height: 720, mode: 'light', full: full.has(v) });
  }
  out.push({ name: 'sheet-trip-planner-narrow-dark', query: '?view=sheet-trip-planner&mode=dark', width: 320, height: 720, mode: 'dark' });
  out.push({ name: 'overview-light', query: '', width: 1280, height: 1400, mode: 'light' });
  // Tall windows show a whole sheet at once.
  out.push({ name: 'sheet-hostile-tall-light', query: '?view=sheet-hostile&mode=light', width: 1280, height: 2400, mode: 'light' });
  out.push({ name: 'sheet-trip-planner-tall-dark', query: '?view=sheet-trip-planner&mode=dark', width: 1280, height: 2000, mode: 'dark' });
  return only === '' ? out : out.filter((s) => s.name.includes(only));
}

async function wait(ms: number): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

async function main(): Promise<number> {
  if (!existsSync(join(dist, 'gallery.html'))) throw new Error('dist/gallery.html is missing: run node scripts/build.ts first');
  mkdirSync(outDir, { recursive: true });
  rmSync(profile, { recursive: true, force: true });
  mkdirSync(profile, { recursive: true });
  const server = await serve();
  let chrome: ChildProcess | undefined;
  const failures: string[] = [];
  const log: string[] = [];
  try {
    chrome = spawn(
      chromePath,
      [
        '--headless=new',
        '--remote-debugging-pipe',
        `--user-data-dir=${profile}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-extensions',
        '--disable-background-networking',
        '--disable-component-update',
        '--disable-sync',
        '--hide-scrollbars',
        '--mute-audio',
        '--window-size=1280,900',
        'about:blank',
      ],
      { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] },
    );
    chrome.stderr?.resume();
    const cdp = new Protocol(chrome.stdio[3] as Writable, chrome.stdio[4] as Readable);
    const exited = new Promise<void>((done) => chrome?.once('exit', () => done()));

    for (const shot of shots()) {
      const { targetId } = await cdp.send<{ targetId: string }>('Target.createTarget', { url: 'about:blank' });
      const { sessionId } = await cdp.send<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true });
      const problems: string[] = [];
      const off = cdp.on((msg) => {
        if (msg.sessionId !== sessionId) return;
        if (msg.method === 'Runtime.exceptionThrown') problems.push(`exception: ${JSON.stringify((msg.params['exceptionDetails'] as { exception?: { description?: string } })?.exception?.description ?? msg.params).slice(0, 400)}`);
        if (msg.method === 'Runtime.consoleAPICalled' && (msg.params['type'] === 'error' || msg.params['type'] === 'warning')) problems.push(`console ${String(msg.params['type'])}: ${JSON.stringify(msg.params['args']).slice(0, 400)}`);
        if (msg.method === 'Log.entryAdded') {
          const entry = msg.params['entry'] as { level?: string; text?: string; url?: string };
          if (entry.level === 'error' || entry.level === 'warning') problems.push(`log ${entry.level}: ${String(entry.text).slice(0, 400)}${entry.url === undefined ? '' : ` (${entry.url})`}`);
        }
        if (msg.method === 'Page.javascriptDialogOpening') {
          problems.push(`a JavaScript dialog opened: ${JSON.stringify(msg.params).slice(0, 200)}`);
          void cdp.send('Page.handleJavaScriptDialog', { accept: false }, sessionId);
        }
      });
      await cdp.send('Page.enable', {}, sessionId);
      await cdp.send('Runtime.enable', {}, sessionId);
      await cdp.send('Log.enable', {}, sessionId);
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: shot.width, height: shot.height, deviceScaleFactor: 1, mobile: shot.width < 500 }, sessionId);
      await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: shot.mode }] }, sessionId);
      await cdp.send('Page.navigate', { url: `${server.url}gallery.html${shot.query}` }, sessionId);
      const evaluate = async (expression: string): Promise<unknown> => {
        const r = await cdp.send<{ result: { value?: unknown }; exceptionDetails?: unknown }>('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
        return r.exceptionDetails === undefined ? r.result.value : undefined;
      };
      const readyExpr = shot.ready ?? READY;
      let ready = false;
      for (let i = 0; i < 300 && !ready; i++) {
        ready = (await evaluate(readyExpr)) === true;
        if (!ready) await wait(100);
      }
      if (!ready) failures.push(`${shot.name}: the page did not become ready`);
      await wait(400);

      // Checks in the real browser.
      const view = shot.query.match(/view=([a-z-]+)/)?.[1] ?? '';
      if (view === 'code') {
        const result = (await evaluate(`(() => { const r = ${SHADOW}.map((s) => s.getElementById('code-result')).find(Boolean); return r ? { state: r.dataset.state, steps: [...r.querySelectorAll('[data-step]')].map((e) => [e.dataset.step, e.textContent]) } : null; })()`)) as { state: string; steps: [string, string][] } | null;
        log.push(`${shot.name}: code result ${JSON.stringify(result)}`);
        const steps = new Map(result?.steps ?? []);
        if (result?.state !== 'done') failures.push(`${shot.name}: the worker run did not finish`);
        if (!(steps.get('words') ?? '').includes('planet')) failures.push(`${shot.name}: findWords did not return the hidden word`);
        if (!(steps.get('loop-limit') ?? '').includes('code.limit')) failures.push(`${shot.name}: the endless module did not fail with code.limit`);
        if (!(steps.get('again') ?? '').includes('stone')) failures.push(`${shot.name}: the replacement worker did not answer`);
      }
      if (view.startsWith('sheet-') || view === 'confirm') {
        const state = (await evaluate(`(() => {
          const s = ${SHADOW}[0];
          const d = s && s.querySelector('dialog');
          const active = s && s.activeElement;
          return {
            open: !!(d && d.open),
            modal: !!(d && d.matches(':modal')),
            label: d && d.getAttribute('aria-labelledby') && s.getElementById(d.getAttribute('aria-labelledby')) ? s.getElementById(d.getAttribute('aria-labelledby')).textContent : null,
            focus: active ? active.tagName + ':' + (active.textContent || '').slice(0, 40) : null,
            appInert: !!s.querySelector('.oad-app[inert]'),
            unsafe: s.querySelectorAll('script, img, svg, iframe, object, embed, [onerror], [onload], [style]:not(.oad-root)').length,
            links: [...s.querySelectorAll('a')].map((a) => a.getAttribute('href')),
          };
        })()`)) as { open: boolean; modal: boolean; label: string | null; focus: string | null; appInert: boolean; unsafe: number; links: string[] };
        log.push(`${shot.name}: dialog ${JSON.stringify(state)}`);
        if (!state.open || !state.modal) failures.push(`${shot.name}: the dialog is not open as a modal`);
        if (!state.appInert) failures.push(`${shot.name}: the app region is not inert while the dialog is open`);
        if (state.unsafe > 0) failures.push(`${shot.name}: ${state.unsafe} unsafe elements or attributes in the host interface`);
        if (state.links.some((l) => !/^https?:/.test(l))) failures.push(`${shot.name}: a link with an unsafe address: ${state.links.join(' ')}`);
        if (state.focus === null || /^BUTTON:(Allow|Run this)/.test(state.focus)) failures.push(`${shot.name}: initial focus is ${state.focus}`);
      }
      if (view === 'confirm' && shot.width > 500) {
        const before = (await evaluate(`${SHADOW}[0].activeElement.textContent`)) as string;
        if (before !== 'Do not run') failures.push(`${shot.name}: initial focus is on ${before}, not the declining button`);
      }

      const metrics = await cdp.send<{ cssContentSize: { width: number; height: number } }>('Page.getLayoutMetrics', {}, sessionId);
      const height = shot.full === true ? Math.min(12000, Math.ceil(metrics.cssContentSize.height)) : shot.height;
      if (shot.width < 500) {
        const overflow = (await evaluate('document.documentElement.scrollWidth')) as number;
        if (overflow > shot.width + 1) failures.push(`${shot.name}: the page is ${overflow}px wide at ${shot.width}px`);
      }
      const shotResult = await cdp.send<{ data: string }>(
        'Page.captureScreenshot',
        { format: 'png', captureBeyondViewport: shot.full === true, clip: { x: 0, y: 0, width: shot.width, height, scale: 1 } },
        sessionId,
      );
      const file = join(outDir, `${shot.name}.png`);
      writeFileSync(file, Buffer.from(shotResult.data, 'base64'));
      log.push(`${shot.name}: ${file}`);

      // Keyboard in the real browser: Tab stays inside the sheet, Escape declines and closes it.
      if (view === 'sheet-trip-planner' && shot.width > 500 && shot.mode === 'light') {
        const escaped: string[] = [];
        for (let i = 0; i < 30; i++) {
          await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 }, sessionId);
          await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 }, sessionId);
          const inside = (await evaluate(`(() => { const s = ${SHADOW}[0]; const d = s.querySelector('dialog'); return !!(s.activeElement && d && d.contains(s.activeElement)); })()`)) as boolean;
          if (!inside) escaped.push(String(i));
        }
        if (escaped.length > 0) failures.push(`${shot.name}: focus left the sheet after Tab presses ${escaped.join(',')}`);
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, sessionId);
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, sessionId);
        await wait(300);
        const after = (await evaluate(`(() => { const s = ${SHADOW}[0]; return { dialogs: s.querySelectorAll('dialog').length, inert: !!s.querySelector('.oad-app[inert]') }; })()`)) as { dialogs: number; inert: boolean };
        log.push(`${shot.name}: after 30 Tabs and Escape ${JSON.stringify({ escaped: escaped.length, ...after })}`);
        if (after.dialogs !== 0 || after.inert) failures.push(`${shot.name}: Escape did not close the sheet`);
      }

      off();
      for (const p of problems) {
        // The sheets wait for a decision that never comes; nothing else should be reported.
        log.push(`${shot.name}: ${p}`);
        failures.push(`${shot.name}: ${p}`);
      }
      await cdp.send('Target.closeTarget', { targetId });
    }
    await cdp.send('Browser.close').catch(() => undefined);
    await Promise.race([exited, wait(10000)]);
  } finally {
    if (chrome !== undefined && chrome.exitCode === null && chrome.signalCode === null) chrome.kill('SIGKILL');
    await server.close();
  }
  process.stdout.write(`${log.join('\n')}\n`);
  if (failures.length > 0) {
    process.stdout.write(`\nFAILURES (${failures.length}):\n${failures.join('\n')}\n`);
    return 1;
  }
  process.stdout.write('\nAll browser checks passed.\n');
  return 0;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (e: unknown) => {
    process.stderr.write(`${e instanceof Error ? (e.stack ?? e.message) : String(e)}\n`);
    process.exitCode = 1;
  },
);
