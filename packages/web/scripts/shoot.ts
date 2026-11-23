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
 * The playground is opened for each example with a visual surface: the
 * permission sheet is approved, the app's view is captured in light and
 * dark at desktop width and in light at 320 pixels, and one real
 * interaction per example (typing into a field and pressing a button) is
 * driven through the protocol and checked.
 *
 * The look page is opened for each of its scenes, in light and dark at 1280
 * pixels and in light at 390, with the second design system as well, and in
 * a few states a person reaches by hand (a row selected, the second page,
 * keyboard focus on a button, a field and a table row). Each is checked for
 * something drawn, no control that failed to draw, no sideways scrolling at
 * 390 pixels, text contrast of at least 4.5 to 1 against what is behind it,
 * and pointer targets at least 44 pixels in one dimension. `--only look`
 * runs only these.
 *
 * Usage, from packages/web after `node scripts/build.ts`:
 *   node scripts/shoot.ts --out <dir> --profile <dir> [--chrome <path>] [--only <name part>]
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
  '.woff2': 'font/woff2',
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
  const views = ['sheet-trip-planner', 'sheet-word-game', 'sheet-support-dashboard-premium', 'sheet-expense-agent', 'sheet-hostile', 'sheet-changed', 'confirm', 'explanation', 'report', 'audit', 'code'];
  const full = new Set(['explanation', 'report', 'audit', 'code']);
  const out: Shot[] = [];
  for (const mode of ['light', 'dark'] as const) {
    for (const v of views) out.push({ name: `${v}-${mode}`, query: `?view=${v}&mode=${mode}`, width: 1280, height: 900, mode, full: full.has(v) });
  }
  for (const v of ['sheet-trip-planner', 'sheet-hostile', 'sheet-changed', 'confirm', 'explanation', 'report', 'audit', 'code']) {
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

type Evaluate = (expression: string) => Promise<unknown>;

interface Target {
  sessionId: string;
  evaluate: Evaluate;
  problems: string[];
  close(): Promise<void>;
}

async function openTarget(cdp: Protocol, url: string, width: number, height: number, mode: 'light' | 'dark'): Promise<Target> {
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
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 500 }, sessionId);
  await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: mode }] }, sessionId);
  await cdp.send('Page.navigate', { url }, sessionId);
  const evaluate: Evaluate = async (expression) => {
    const r = await cdp.send<{ result: { value?: unknown }; exceptionDetails?: { exception?: { description?: string } } }>('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
    if (r.exceptionDetails !== undefined) throw new Error(`evaluation failed: ${String(r.exceptionDetails.exception?.description ?? '').slice(0, 300)}`);
    return r.result.value;
  };
  return {
    sessionId,
    evaluate,
    problems,
    close: async () => {
      off();
      await cdp.send('Target.closeTarget', { targetId });
    },
  };
}

/** Helpers defined in the page for the checks below: they look inside the host root's shadow tree. */
const PAGE_HELPERS = `(() => {
  const shadow = () => [...document.querySelectorAll('.oad-host')].map((h) => h.shadowRoot).filter(Boolean)[0];
  const visible = (el) => el && el.closest('[hidden], [inert]') === null && el.getClientRects().length > 0;
  window.__oad = {
    shadow,
    dialog: () => { const s = shadow(); return s && s.querySelector('dialog[open]'); },
    field: (label) => {
      const s = shadow();
      const labels = [...s.querySelectorAll('.oad-surface label, .oad-surface legend')].filter((l) => l.textContent.trim().startsWith(label));
      for (const l of labels) {
        const id = l.getAttribute('for');
        const el = id ? s.getElementById(id) : l.parentElement && l.parentElement.querySelector('input, select, textarea');
        if (el && visible(el)) return el;
      }
      return null;
    },
    button: (text) => [...shadow().querySelectorAll('.oad-surface button')].find((b) => b.textContent.trim() === text && visible(b) && !b.disabled) || null,
    center: (el) => { el.scrollIntoView({ block: 'center', inline: 'center' }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; },
    text: () => shadow().querySelector('.oad-surface-main').innerText,
  };
  return true;
})()`;

interface Interaction {
  /** Steps: press a button, type into a field labelled so, or choose an option of a drop-down. */
  steps: ({ press: string } | { type: string; into: string } | { choose: string; in: string })[];
  /** A text the view shows afterwards, a view name it is on, or both. */
  expectText?: string;
  expectView?: string;
  /** Code runs through the worker that must have finished. */
  codeRuns?: number;
}

const INTERACTIONS: Record<string, Interaction> = {
  'purchase-approval': { steps: [{ type: '750', into: 'Approval limit' }, { press: 'Change limit' }], expectText: 'now 750' },
  'site-inspection': { steps: [{ press: 'Add your details' }, { type: 'Sam Lee', into: 'Your name' }, { type: 'Acme Surveys', into: 'Company' }, { press: 'Save' }], expectView: 'home', expectText: 'Sam Lee' },
  'support-dashboard': { steps: [{ type: 'export', into: 'Words in the subject' }, { press: 'Search' }], expectText: 'How do I export my data?' },
  'support-dashboard-premium': { steps: [{ type: 'refund', into: 'Words in the subject' }, { press: 'Search' }], expectText: 'Refund not received for order' },
  'trip-planner': { steps: [{ press: 'Add a cost' }, { type: 'Flights to Lisbon', into: 'What is it?' }, { choose: 'Flights', in: 'Category' }, { type: '320', into: 'Amount' }, { press: 'Add cost' }], expectView: 'home', expectText: 'Flights to Lisbon' },
  'trip-savings': { steps: [{ press: 'Add cash' }, { type: '25', into: 'Amount' }, { type: 'Birthday money', into: 'Note' }, { press: 'Add' }], expectView: 'home', expectText: 'Birthday money' },
  // The game's messages are drawn on its canvas; the round starting shows the Pause button.
  'word-game': { steps: [{ press: 'Start' }, { type: 'zzz', into: 'Type a word' }, { press: 'Try it' }], expectText: 'Pause', codeRuns: 1 },
};

const VISUAL_EXAMPLES = ['purchase-approval', 'site-inspection', 'support-dashboard', 'support-dashboard-premium', 'trip-planner', 'trip-savings', 'word-game'];

async function waitFor(evaluate: Evaluate, expression: string, ms: number): Promise<boolean> {
  for (let i = 0; i < ms / 100; i++) {
    if ((await evaluate(expression).catch(() => false)) === true) return true;
    await wait(100);
  }
  return false;
}

/** Approves the permission sheet (and any confirmation) the way a person would, after the activation delay. */
async function approveDialogs(evaluate: Evaluate, until: string, ms: number): Promise<boolean> {
  for (let i = 0; i < ms / 100; i++) {
    if ((await evaluate(until).catch(() => false)) === true) return true;
    const open = (await evaluate('!!(window.__oad && window.__oad.dialog())').catch(() => false)) === true;
    if (open) {
      await wait(700);
      await evaluate(`(() => {
        const d = window.__oad.dialog(); if (!d) return false;
        for (const r of d.querySelectorAll('input[type=radio][value=allow]')) if (!r.disabled && !r.checked) r.click();
        const b = d.querySelector('[data-action=confirm], [data-action=approve]'); if (b) b.click();
        return true;
      })()`);
      await wait(300);
    } else await wait(100);
  }
  return false;
}

async function clickAt(cdp: Protocol, sessionId: string, x: number, y: number): Promise<void> {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }, sessionId);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 }, sessionId);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }, sessionId);
}

async function playgroundShots(cdp: Protocol, base: string, failures: string[], log: string[]): Promise<void> {
  const variants: { suffix: string; width: number; height: number; mode: 'light' | 'dark'; interact: boolean }[] = [
    { suffix: 'light', width: 1280, height: 900, mode: 'light', interact: true },
    { suffix: 'dark', width: 1280, height: 900, mode: 'dark', interact: false },
    { suffix: 'narrow-light', width: 320, height: 720, mode: 'light', interact: false },
  ];
  for (const example of VISUAL_EXAMPLES) {
    for (const v of variants) {
      const name = `playground-${example}-${v.suffix}`;
      if (only !== '' && !name.includes(only)) continue;
      const t = await openTarget(cdp, `${base}playground.html?example=${example}&mode=${v.mode}`, v.width, v.height, v.mode);
      try {
        await waitFor(t.evaluate, 'document.readyState === "complete" && !!document.querySelector(".oad-host")', 15000);
        await t.evaluate(PAGE_HELPERS);
        const ready = await approveDialogs(t.evaluate, "document.body.dataset.ready === 'yes' || document.body.dataset.ready === 'failed'", 30000);
        const state = await t.evaluate('document.body.dataset.ready');
        if (!ready || state !== 'yes') {
          failures.push(`${name}: the app did not open (${String(state)})`);
          continue;
        }
        await wait(800);
        // Checks in the real browser: nothing unsafe in the app region, no top-layer element, every link safe.
        const check = (await t.evaluate(`(() => {
          const s = window.__oad.shadow(); const app = s.querySelector('.oad-app');
          return {
            unsafe: app.querySelectorAll('script, iframe, object, embed, foreignObject, use, image, [onerror], [onload], [onclick], [style*="url("]').length,
            links: [...app.querySelectorAll('a[href]')].map((a) => a.getAttribute('href')),
            images: [...app.querySelectorAll('img')].map((i) => i.getAttribute('src')),
            dialogs: app.querySelectorAll('dialog, [popover]').length,
            placeholders: [...app.querySelectorAll('[data-oad-placeholder]')].map((p) => p.getAttribute('data-oad-placeholder') + ':' + p.textContent),
            nodes: app.querySelectorAll('[data-oad-key]').length,
            title: (s.querySelector('.oad-surface-title') || {}).textContent,
          };
        })()`)) as { unsafe: number; links: string[]; images: string[]; dialogs: number; placeholders: string[]; nodes: number; title: string };
        log.push(`${name}: ${JSON.stringify(check)}`);
        if (check.unsafe > 0) failures.push(`${name}: ${check.unsafe} unsafe elements in the app region`);
        if (check.links.some((l) => !/^(https?|mailto|tel):/.test(l))) failures.push(`${name}: an unsafe link: ${check.links.join(' ')}`);
        if (check.images.some((l) => !/^(https?|blob):/.test(l))) failures.push(`${name}: an unsafe image source: ${check.images.join(' ')}`);
        if (check.dialogs > 0) failures.push(`${name}: the app region holds a dialog or popover element`);
        if (check.placeholders.some((p) => p.startsWith('failed') || p.startsWith('malformed'))) failures.push(`${name}: a control could not be drawn: ${check.placeholders.join(' ')}`);
        if (check.nodes === 0) failures.push(`${name}: nothing was drawn`);
        if (v.width < 500) {
          const overflow = (await t.evaluate('document.documentElement.scrollWidth')) as number;
          if (overflow > v.width + 1) {
            const wide = await t.evaluate(`(() => { const out = []; const visit = (root) => { for (const el of root.querySelectorAll('*')) { const r = el.getBoundingClientRect(); if (r.right > ${v.width} + 1 && r.width > 0) out.push(el.localName + '.' + [...el.classList].join('.') + ' ' + Math.round(r.left) + '..' + Math.round(r.right)); if (el.shadowRoot) visit(el.shadowRoot); } }; visit(document); return out.slice(0, 8); })()`);
            failures.push(`${name}: the page is ${overflow}px wide at ${v.width}px: ${JSON.stringify(wide)}`);
          }
        }
        await cdp.send('Runtime.evaluate', { expression: 'window.scrollTo(0, 0)' }, t.sessionId);
        await wait(200);
        const metrics = await cdp.send<{ cssContentSize: { width: number; height: number } }>('Page.getLayoutMetrics', {}, t.sessionId);
        const height = Math.min(6000, Math.ceil(metrics.cssContentSize.height));
        const shot = await cdp.send<{ data: string }>('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: v.width, height, scale: 1 } }, t.sessionId);
        const file = join(outDir, `${name}.png`);
        writeFileSync(file, Buffer.from(shot.data, 'base64'));
        log.push(`${name}: ${file}`);
        {
          // The first screen as well, at its real size, since a long page is hard to read scaled down.
          const top = await cdp.send<{ data: string }>('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }, t.sessionId);
          const topFile = join(outDir, `${name}-top.png`);
          writeFileSync(topFile, Buffer.from(top.data, 'base64'));
          log.push(`${name}: ${topFile}`);
        }

        if (v.interact) {
          const plan = INTERACTIONS[example];
          if (plan === undefined) continue;
          const before = (await t.evaluate('window.__oad.text()')) as string;
          for (const step of plan.steps) {
            if ('press' in step) {
              const ok = await waitFor(t.evaluate, `!!window.__oad.button(${JSON.stringify(step.press)})`, 5000);
              if (!ok) {
                failures.push(`${name}: no button ${step.press}`);
                break;
              }
              const at = (await t.evaluate(`window.__oad.center(window.__oad.button(${JSON.stringify(step.press)}))`)) as { x: number; y: number };
              await clickAt(cdp, t.sessionId, at.x, at.y);
              await approveDialogs(t.evaluate, '!window.__oad.dialog()', 3000);
              await wait(400);
            } else if ('type' in step) {
              const ok = await waitFor(t.evaluate, `!!window.__oad.field(${JSON.stringify(step.into)})`, 5000);
              if (!ok) {
                failures.push(`${name}: no field ${step.into}`);
                break;
              }
              const at = (await t.evaluate(`window.__oad.center(window.__oad.field(${JSON.stringify(step.into)}))`)) as { x: number; y: number };
              await clickAt(cdp, t.sessionId, at.x, at.y);
              await cdp.send('Input.insertText', { text: step.type }, t.sessionId);
              await wait(150);
            } else {
              const ok = await t.evaluate(`(() => { const el = window.__oad.field(${JSON.stringify(step.in)}); if (!el || el.localName !== 'select') return false; const o = [...el.options].find((x) => x.textContent === ${JSON.stringify(step.choose)}); if (!o) return false; el.focus(); el.value = o.value; el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
              if (ok !== true) failures.push(`${name}: could not choose ${step.choose} in ${step.in}`);
              await wait(150);
            }
          }
          await wait(800);
          const after = (await t.evaluate('window.__oad.text()')) as string;
          const viewName = (await t.evaluate('document.body.dataset.view')) as string;
          const runs = Number((await t.evaluate('document.body.dataset.codeRuns || 0')) as string);
          log.push(`${name}: after the interaction the view is ${viewName}, ${runs} code run(s) through the worker`);
          if (after === before) failures.push(`${name}: the view did not change after the interaction`);
          if (plan.expectView !== undefined && viewName !== plan.expectView) failures.push(`${name}: expected the view ${plan.expectView} afterwards, got ${viewName}`);
          if (plan.expectText !== undefined && !after.includes(plan.expectText)) failures.push(`${name}: expected ${JSON.stringify(plan.expectText)} in the view afterwards`);
          if (plan.codeRuns !== undefined && !(runs >= plan.codeRuns)) failures.push(`${name}: expected at least ${plan.codeRuns} code run(s) through the worker, saw ${runs}`);
          // The host's own views open as modal host dialogs over the app, and Escape closes them.
          for (const which of ['explanation', 'report', 'audit']) {
            await t.evaluate(`document.querySelector('[data-show=${which}]').click()`);
            await wait(400);
            const d = (await t.evaluate(`(() => { const d = window.__oad.dialog(); return d ? { modal: d.matches(':modal'), label: (window.__oad.shadow().getElementById(d.getAttribute('aria-labelledby')) || {}).textContent || null, inert: !!window.__oad.shadow().querySelector('.oad-app[inert]'), size: d.querySelector('.oad-dialog-body').textContent.length } : null; })()`)) as { modal: boolean; label: string | null; inert: boolean; size: number } | null;
            log.push(`${name}: host view ${which} ${JSON.stringify(d)}`);
            if (d === null || !d.modal || d.label === null || !d.inert || d.size < 20) failures.push(`${name}: the ${which} did not open as a labelled modal host dialog`);
            if (which === 'report') {
              const shotR = await cdp.send<{ data: string }>('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }, t.sessionId);
              const fileR = join(outDir, `${name}-report.png`);
              writeFileSync(fileR, Buffer.from(shotR.data, 'base64'));
              log.push(`${name}: ${fileR}`);
            }
            await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, t.sessionId);
            await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, t.sessionId);
            await wait(300);
            if ((await t.evaluate('!!window.__oad.dialog()')) === true) failures.push(`${name}: Escape did not close the ${which}`);
          }
          await t.evaluate('window.scrollTo(0, 0)');
          const shot2 = await cdp.send<{ data: string }>('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }, t.sessionId);
          const file2 = join(outDir, `${name}-after.png`);
          writeFileSync(file2, Buffer.from(shot2.data, 'base64'));
          log.push(`${name}: ${file2}`);
        }
      } finally {
        for (const p of t.problems) {
          log.push(`${name}: ${p}`);
          failures.push(`${name}: ${p}`);
        }
        await t.close();
      }
    }
  }
}


const LOOK_SCENES = ['workspace', 'cards', 'form', 'nested', 'controls', 'charts', 'tables'];

/**
 * Checks of a look page in the real browser, run in the page: what was
 * drawn, controls that failed, the worst text contrast pairs and pointer
 * targets smaller than 44 pixels in both dimensions. Colours are read back
 * through a 1 by 1 canvas, so any CSS colour form the browser computes works.
 */
const LOOK_CHECK = `(() => {
  const host = document.querySelector('.oad-host');
  const s = host && host.shadowRoot;
  const app = s && s.querySelector('.oad-app');
  if (!app) return { nodes: 0, failed: [], contrast: [], targets: [], width: document.documentElement.scrollWidth };
  const canvas = document.createElement('canvas'); canvas.width = 1; canvas.height = 1;
  const g = canvas.getContext('2d', { willReadFrequently: true });
  const rgba = (css) => { g.clearRect(0, 0, 1, 1); g.fillStyle = '#000'; g.fillStyle = css; g.fillRect(0, 0, 1, 1); const d = g.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
  const over = (top, under) => { const a = top[3]; return [0, 1, 2].map((i) => top[i] * a + under[i] * (1 - a)).concat(1); };
  const background = (el) => {
    const layers = [];
    for (let e = el; e; e = e.parentElement || (e.getRootNode() && e.getRootNode().host) || null) {
      const c = rgba(getComputedStyle(e).backgroundColor);
      if (c[3] > 0) layers.push(c);
      if (c[3] >= 1) break;
    }
    let base = [255, 255, 255, 1];
    for (let i = layers.length - 1; i >= 0; i--) base = over(layers[i], base);
    return base;
  };
  const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
  const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const hex = (c) => '#' + c.slice(0, 3).map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
  const shown = (el) => { if (el.closest('[hidden], .oad-visually-hidden, [aria-hidden="true"]')) return false; const r = el.getBoundingClientRect(); if (r.width < 2 || r.height < 2) return false; const st = getComputedStyle(el); return st.visibility !== 'hidden' && st.opacity !== '0' && st.clip !== 'rect(0px, 0px, 0px, 0px)' && st.clipPath !== 'inset(50%)'; };
  const disabled = (el) => !!el.closest(':disabled, [aria-disabled="true"], [data-oad-disabled], fieldset:disabled');
  const pairs = new Map();
  const consider = (el, what) => {
    if (!shown(el) || disabled(el)) return;
    const st = getComputedStyle(el);
    const fg = rgba(st.color);
    const bg = background(el);
    const r = ratio(over(fg, bg), bg);
    const key = hex(fg) + ' on ' + hex(bg) + ' (' + Math.round(parseFloat(st.fontSize)) + 'px ' + st.fontWeight + ')';
    const prev = pairs.get(key);
    if (!prev) pairs.set(key, { pair: key, ratio: Math.round(r * 100) / 100, sample: what.slice(0, 40) });
  };
  const walker = document.createTreeWalker(app, NodeFilter.SHOW_TEXT);
  for (let t = walker.nextNode(); t; t = walker.nextNode()) if (t.textContent.trim() !== '' && t.parentElement) consider(t.parentElement, t.textContent.trim());
  for (const el of app.querySelectorAll('input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=file]), select, textarea')) if (el.value) consider(el, el.value);
  const contrast = [...pairs.values()].sort((a, b) => a.ratio - b.ratio);
  const targets = [];
  const interactive = app.querySelectorAll('button, a[href], [role=link], input:not([type=hidden]), select, textarea, summary, [tabindex="0"]');
  for (const el of interactive) {
    if (el.closest('[hidden], [inert]') || el.getAttribute('aria-hidden') === 'true' || (el.localName === 'input' && el.type === 'file')) continue;
    let box = el;
    if (el.localName === 'input' && (el.type === 'checkbox' || el.type === 'radio')) box = el.closest('label, tr') || el;
    const r = box.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) continue;
    if (r.width < 44 && r.height < 44) targets.push((el.getAttribute('aria-label') || el.textContent || el.localName).trim().slice(0, 40) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height));
  }
  return {
    nodes: app.querySelectorAll('[data-oad-key]').length,
    failed: [...app.querySelectorAll('[data-oad-placeholder]')].filter((p) => !(p.getAttribute('data-oad-key') || '').startsWith('/look/expected-failure')).map((p) => p.getAttribute('data-oad-placeholder') + ':' + p.getAttribute('data-oad-key')).filter((x) => x.startsWith('failed') || x.startsWith('malformed')),
    contrast,
    targets,
    width: document.documentElement.scrollWidth,
  };
})()`;

interface LookResult {
  nodes: number;
  failed: string[];
  contrast: { pair: string; ratio: number; sample: string }[];
  targets: string[];
  width: number;
}

async function lookShots(cdp: Protocol, base: string, failures: string[], log: string[]): Promise<void> {
  const runs: { name: string; query: string; width: number; height: number; mode: 'light' | 'dark'; after?: string; focus?: string }[] = [];
  for (const scene of LOOK_SCENES) {
    runs.push({ name: `look-${scene}-light`, query: `scene=${scene}&mode=light`, width: 1280, height: 900, mode: 'light' });
    runs.push({ name: `look-${scene}-dark`, query: `scene=${scene}&mode=dark`, width: 1280, height: 900, mode: 'dark' });
    runs.push({ name: `look-${scene}-narrow-light`, query: `scene=${scene}&mode=light`, width: 390, height: 844, mode: 'light' });
  }
  for (const scene of ['workspace', 'cards', 'controls', 'form']) {
    runs.push({ name: `look-${scene}-brand-light`, query: `scene=${scene}&mode=light&design=brand`, width: 1280, height: 900, mode: 'light' });
    runs.push({ name: `look-${scene}-brand-dark`, query: `scene=${scene}&mode=dark&design=brand`, width: 1280, height: 900, mode: 'dark' });
  }
  // States a person reaches by hand.
  runs.push({ name: 'look-workspace-selected-light', query: 'scene=workspace&mode=light', width: 1280, height: 900, mode: 'light', after: `(() => { const s = document.querySelector('.oad-host').shadowRoot; const rows = s.querySelectorAll('.oad-c-table tbody tr'); const td = rows[2] && rows[2].querySelector('td:last-child'); if (!td) return false; td.click(); return true; })()` });
  runs.push({ name: 'look-workspace-selected-dark', query: 'scene=workspace&mode=dark', width: 1280, height: 900, mode: 'dark', after: `(() => { const s = document.querySelector('.oad-host').shadowRoot; const rows = s.querySelectorAll('.oad-c-table tbody tr'); const td = rows[2] && rows[2].querySelector('td:last-child'); if (!td) return false; td.click(); return true; })()` });
  runs.push({ name: 'look-workspace-page2-light', query: 'scene=workspace&mode=light', width: 1280, height: 900, mode: 'light', after: `(() => { const b = document.querySelector('.oad-host').shadowRoot.querySelector('[data-action="next-page"]'); if (!b) return false; b.click(); return true; })()` });
  runs.push({ name: 'look-workspace-page2-narrow-light', query: 'scene=workspace&mode=light', width: 390, height: 844, mode: 'light', after: `(() => { const b = document.querySelector('.oad-host').shadowRoot.querySelector('[data-action="next-page"]'); if (!b) return false; b.click(); return true; })()` });
  const focusOn = (selector: string): string => `(() => { const el = document.querySelector('.oad-host').shadowRoot.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.scrollIntoView({ block: 'center' }); el.focus(); return true; })()`;
  runs.push({ name: 'look-controls-focus-button-light', query: 'scene=controls&mode=light', width: 1280, height: 900, mode: 'light', focus: focusOn('[data-oad-key="/k/b2"]') });
  runs.push({ name: 'look-controls-focus-input-light', query: 'scene=controls&mode=light', width: 1280, height: 900, mode: 'light', focus: focusOn('[data-oad-key="/k/t1"] input') });
  runs.push({ name: 'look-controls-focus-row-light', query: 'scene=controls&mode=light', width: 1280, height: 900, mode: 'light', focus: focusOn('[data-oad-key="/k/table-small"] tbody tr') });
  runs.push({ name: 'look-controls-focus-button-dark', query: 'scene=controls&mode=dark', width: 1280, height: 900, mode: 'dark', focus: focusOn('[data-oad-key="/k/b2"]') });
  runs.push({ name: 'look-controls-focus-row-dark', query: 'scene=controls&mode=dark', width: 1280, height: 900, mode: 'dark', focus: focusOn('[data-oad-key="/k/table-small"] tbody tr') });
  runs.push({ name: 'look-charts-focus-plot-light', query: 'scene=charts&mode=light', width: 1280, height: 900, mode: 'light', focus: focusOn('[data-oad-key="/ch/bar3"] .oad-c-chart-plot') });

  for (const run of runs) {
    if (only !== '' && !run.name.includes(only)) continue;
    const t = await openTarget(cdp, `${base}look.html?${run.query}`, run.width, run.height, run.mode);
    try {
      const ready = await waitFor(t.evaluate, "document.body && document.body.dataset.ready === 'yes'", 15000);
      if (!ready) {
        failures.push(`${run.name}: the look page did not become ready`);
        continue;
      }
      await t.evaluate('document.fonts ? document.fonts.ready.then(() => true) : true');
      await wait(500);
      if (run.after !== undefined) {
        const done = await t.evaluate(run.after);
        if (done !== true) failures.push(`${run.name}: could not reach the state to capture`);
        await wait(500);
      }
      const check = (await t.evaluate(LOOK_CHECK)) as LookResult;
      const worst = check.contrast.slice(0, 3);
      log.push(`${run.name}: ${check.nodes} nodes, worst contrast ${JSON.stringify(worst)}, small targets ${JSON.stringify(check.targets.slice(0, 6))}`);
      if (check.nodes === 0) failures.push(`${run.name}: nothing was drawn`);
      if (check.failed.length > 0) failures.push(`${run.name}: a control could not be drawn: ${check.failed.join(' ')}`);
      const low = check.contrast.filter((c) => c.ratio < 4.5);
      // The second design system's own colours are its author's choice: its pairs are reported, not failed.
      if (low.length > 0) (run.query.includes('design=brand') ? log : failures).push(`${run.name}: text below 4.5:1: ${JSON.stringify(low.slice(0, 6))}`);
      if (check.targets.length > 0) failures.push(`${run.name}: pointer targets under 44 pixels: ${check.targets.slice(0, 8).join('; ')}`);
      if (run.width < 500 && check.width > run.width + 1) {
        const wide = await t.evaluate(`(() => { const out = []; const visit = (root) => { for (const el of root.querySelectorAll('*')) { const r = el.getBoundingClientRect(); if (r.right > ${run.width} + 1 && r.width > 0 && !el.closest('.oad-c-table-wrap')) out.push(el.localName + '.' + [...el.classList].join('.') + ' ' + Math.round(r.left) + '..' + Math.round(r.right)); if (el.shadowRoot) visit(el.shadowRoot); } }; visit(document); return out.slice(0, 8); })()`);
        failures.push(`${run.name}: the page is ${check.width}px wide at ${run.width}px: ${JSON.stringify(wide)}`);
      }
      if (run.focus !== undefined) {
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Shift', code: 'ShiftLeft', windowsVirtualKeyCode: 16 }, t.sessionId);
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Shift', code: 'ShiftLeft', windowsVirtualKeyCode: 16 }, t.sessionId);
        const focused = await t.evaluate(run.focus);
        if (focused !== true) failures.push(`${run.name}: nothing to focus`);
        await wait(300);
        const shot = await cdp.send<{ data: string }>('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }, t.sessionId);
        writeFileSync(join(outDir, `${run.name}.png`), Buffer.from(shot.data, 'base64'));
        log.push(`${run.name}: ${join(outDir, `${run.name}.png`)}`);
        continue;
      }
      await t.evaluate('window.scrollTo(0, 0)');
      await wait(150);
      const metrics = await cdp.send<{ cssContentSize: { width: number; height: number } }>('Page.getLayoutMetrics', {}, t.sessionId);
      const height = Math.min(9000, Math.ceil(metrics.cssContentSize.height));
      const shot = await cdp.send<{ data: string }>('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: run.width, height, scale: 1 } }, t.sessionId);
      writeFileSync(join(outDir, `${run.name}.png`), Buffer.from(shot.data, 'base64'));
      log.push(`${run.name}: ${join(outDir, `${run.name}.png`)}`);
    } finally {
      for (const p of t.problems) {
        log.push(`${run.name}: ${p}`);
        failures.push(`${run.name}: ${p}`);
      }
      await t.close();
    }
  }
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
      if (view === 'sheet-changed') {
        // The changed request is marked, says why, and starts with no choice made; the unchanged one starts allowed.
        const changed = (await evaluate(`(() => {
          const s = ${SHADOW}[0];
          const card = (k) => [...s.querySelectorAll('[data-request]')].find((c) => c.getAttribute('data-request') === k);
          const a = card('readNotes'); const b = card('remind');
          return {
            badge: !!a && a.textContent.includes('Changed since you allowed it'),
            notice: !!(a && a.querySelector('[data-changed]')),
            open: !!a && ![...a.querySelectorAll('input[type=radio]')].some((r) => r.checked),
            other: !!b && !b.querySelector('[data-changed]') && !!b.querySelector('input[type=radio][value=allow]:checked'),
            summary: [...s.querySelectorAll('dialog p.oad-strong')].map((p) => p.textContent).join(' '),
          };
        })()`)) as { badge: boolean; notice: boolean; open: boolean; other: boolean; summary: string };
        log.push(`${shot.name}: changed request ${JSON.stringify(changed)}`);
        if (!changed.badge || !changed.notice || !changed.open || !changed.other) failures.push(`${shot.name}: the changed request is not shown as changed and open`);
        if (!changed.summary.includes('1 needs your own choice because it has changed since you allowed it.')) failures.push(`${shot.name}: the summary does not give the change as the reason`);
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
    if (existsSync(join(dist, 'playground.html'))) await playgroundShots(cdp, server.url, failures, log);
    if (existsSync(join(dist, 'look.html'))) await lookShots(cdp, server.url, failures, log);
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
