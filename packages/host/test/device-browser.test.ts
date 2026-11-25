/**
 * The position and the clipboard of the person's device in a real browser:
 * the host's page in Chrome, with the permissions granted (or refused) and
 * a position set through the browser's own debugging interface. Runs only
 * when OAD_CHROME holds the path of a Chrome binary.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { coarsen } from '@openappdefinition/providers';
import { COPY_STEP_WORDS } from '@openappdefinition/web';
import { DEVICE_WORDS, approveInTerminal, runApp } from '../src/index.ts';
import { tempDir, writeApp } from './helpers.ts';
import { COPIED, deviceApp } from './device-app.ts';

const CHROME = process.env['OAD_CHROME'];
const SKIP = CHROME === undefined || CHROME === '' ? 'set OAD_CHROME to the path of a Chrome binary to run the page in a real browser' : false;

const HERE = { latitude: 51.50135, longitude: -0.14189, accuracy: 12 };

/** How many dialogs are open in the page, its shadow roots included. */
const OPEN_DIALOGS = `(() => { let n = 0; const walk = (r) => { for (const c of r.querySelectorAll('*')) { if (c.tagName === 'DIALOG' && c.open) n++; if (c.shadowRoot) walk(c.shadowRoot); } }; walk(document); return n; })()`;

async function until<T>(what: string, attempt: () => Promise<T | null | undefined> | T | null | undefined, timeoutMs = 20_000): Promise<T> {
  const end = Date.now() + timeoutMs;
  let last: unknown;
  for (;;) {
    try {
      const v = await attempt();
      if (v !== null && v !== undefined) return v;
    } catch (e) {
      last = e;
    }
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}${last instanceof Error ? `: ${last.message}` : ''}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** One Chrome of this test's own, with a profile of its own, driven over its debugging interface; ended when the test ends. */
class Browser {
  private ws!: WebSocket;
  private next = 1;
  private readonly waiting = new Map<number, { resolve(v: Record<string, unknown>): void; reject(e: Error): void }>();
  session = '';

  private readonly chrome: ChildProcess;
  private readonly profile: string;

  private constructor(chrome: ChildProcess, profile: string) {
    this.chrome = chrome;
    this.profile = profile;
  }

  static async start(path: string): Promise<Browser> {
    const profile = mkdtempSync(join(tmpdir(), 'oad-device-chrome-'));
    const chrome = spawn(path, ['--headless=new', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--disable-extensions', '--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', 'about:blank'], { stdio: 'ignore' });
    const browser = new Browser(chrome, profile);
    try {
      const portFile = join(profile, 'DevToolsActivePort');
      const port = await until('Chrome to start', () => (existsSync(portFile) ? readFileSync(portFile, 'utf8').split('\n')[0] || null : null));
      const version = await until('the debugging interface', async () => {
        const r = await fetch(`http://127.0.0.1:${port}/json/version`);
        return r.ok ? ((await r.json()) as { webSocketDebuggerUrl: string }) : null;
      });
      const ws = new WebSocket(version.webSocketDebuggerUrl);
      browser.ws = ws;
      await new Promise<void>((resolve, reject) => {
        ws.onopen = () => resolve();
        ws.onerror = () => reject(new Error('could not reach Chrome'));
      });
      ws.onmessage = (event) => {
        const m = JSON.parse(String(event.data)) as { id?: number; result?: Record<string, unknown>; error?: { message: string } };
        if (m.id === undefined) return;
        const w = browser.waiting.get(m.id);
        browser.waiting.delete(m.id);
        if (m.error !== undefined) w?.reject(new Error(m.error.message));
        else w?.resolve(m.result ?? {});
      };
      const { targetId } = (await browser.send('Target.createTarget', { url: 'about:blank' }, false)) as { targetId: string };
      const { sessionId } = (await browser.send('Target.attachToTarget', { targetId, flatten: true }, false)) as { sessionId: string };
      browser.session = sessionId;
      return browser;
    } catch (e) {
      await browser.stop();
      throw e;
    }
  }

  /** A command to the browser (`page` false) or to the page this test opened. */
  send(method: string, params: Record<string, unknown> = {}, page = true): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const id = this.next++;
      this.waiting.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params, ...(page ? { sessionId: this.session } : {}) }));
    });
  }

  /** Evaluates an expression in the page and returns its value. */
  async value(expression: string, userGesture = false): Promise<unknown> {
    const r = (await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture })) as { result?: { value?: unknown }; exceptionDetails?: { text?: string; exception?: { description?: string } } };
    if (r.exceptionDetails !== undefined) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? 'the page threw');
    return r.result?.value;
  }

  /** The text of the page, its shadow roots included, as the person sees it. */
  text(): Promise<string> {
    return this.value(`(() => { const out = []; const walk = (n) => { for (const c of n.childNodes) { if (c.nodeType === 3) out.push(c.nodeValue); else if (c.nodeType === 1 && c.tagName !== 'SCRIPT' && c.tagName !== 'STYLE') { if (c.shadowRoot) walk(c.shadowRoot); walk(c); } } }; walk(document.body); return out.join(' ').replace(/\\s+/g, ' ').trim(); })()`) as Promise<string>;
  }

  async waitText(what: string, test: (text: string) => boolean, timeoutMs = 20_000): Promise<string> {
    let seen = '';
    try {
      return await until(what, async () => {
        seen = await this.text();
        return test(seen) ? seen : null;
      }, timeoutMs);
    } catch (e) {
      const where = await this.value('location.href').catch(() => 'unknown');
      throw new Error(`${(e as Error).message}; the page at ${String(where).replace(/\/[A-Za-z0-9_-]{20,}\//, '/<token>/')} showed: ${seen.replace(/\s+/g, ' ').slice(0, 600)}`);
    }
  }

  /** Presses the button with this label as a person does: the pointer goes down and up over it. */
  async press(label: string): Promise<void> {
    const box = (await until(`the button ${label}`, () => this.value(`(() => { const all = []; const walk = (n) => { for (const c of n.querySelectorAll('*')) { all.push(c); if (c.shadowRoot) walk(c.shadowRoot); } }; walk(document); const want = ${JSON.stringify(label)}; const open = all.filter((d) => d.tagName === 'DIALOG' && d.open); const scope = open.length > 0 ? all.filter((b) => open.some((d) => d.contains(b))) : all; const b = scope.find((b) => b.tagName === 'BUTTON' && !b.disabled && b.textContent.replace(/\\s+/g, ' ').trim() === want && b.getClientRects().length > 0); if (!b) return null; b.scrollIntoView({ block: 'nearest' }); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`))) as { x: number; y: number };
    for (const type of ['mousePressed', 'mouseReleased']) await this.send('Input.dispatchMouseEvent', { type, x: box.x, y: box.y, button: 'left', clickCount: 1 });
  }

  /** Opens another tab in front of the page, so that the page no longer has focus. */
  async openTabInFront(): Promise<void> {
    const { targetId } = (await this.send('Target.createTarget', { url: 'about:blank' }, false)) as { targetId: string };
    await this.send('Target.activateTarget', { targetId }, false);
  }

  async stop(): Promise<void> {
    try {
      this.ws?.close();
    } catch {
      // Closed already.
    }
    if (this.chrome.exitCode === null && this.chrome.signalCode === null) {
      const ended = new Promise<void>((r) => this.chrome.once('exit', () => r()));
      this.chrome.kill('SIGTERM');
      const timer = setTimeout(() => this.chrome.kill('SIGKILL'), 3000);
      await ended;
      clearTimeout(timer);
    }
    rmSync(this.profile, { recursive: true, force: true });
  }
}

test('in Chrome the app shows where the device is, coarse for approximate, copies to and pastes from the browser clipboard, and is told of a refusal', { skip: SKIP, timeout: 100_000 }, async (t) => {
  const dir = tempDir(t);
  const path = writeApp(dir, deviceApp());
  const data = join(dir, 'data');
  // Approved beforehand, so the page opens straight to the app.
  const review = await approveInTerminal({ definition: path, data, approveAll: true, output: new PassThrough() });
  assert.equal(review.ok, true);
  const lines: string[] = [];
  const running = await runApp({ definition: path, data, log: (l) => lines.push(l), agent: true });
  t.after(() => running.close());
  const origin = new URL(running.url).origin;
  const browser = await Browser.start(CHROME!);
  t.after(() => browser.stop());
  await browser.send('Browser.grantPermissions', { origin, permissions: ['geolocation', 'clipboardReadWrite', 'clipboardSanitizedWrite'] }, false);
  await browser.send('Emulation.setGeolocationOverride', HERE);
  await browser.send('Page.enable');
  await browser.send('Page.navigate', { url: running.url });
  await browser.waitText('the app', (s) => s.includes('Where am I'));
  await until('the page to say what it can do', () => (lines.some((l) => l.includes('can tell where the device is, copy, paste')) ? true : null));

  // Approximate: the provider made it coarse.
  const coarse = coarsen(HERE);
  await browser.press('Where am I');
  await browser.waitText('the coarse position', (s) => s.includes(`here ${coarse.latitude} ${coarse.longitude} ${coarse.accuracy}`));
  // Precise: as the browser measured it.
  await browser.press('Exactly where');
  await browser.waitText('the precise position', (s) => s.includes(`here ${HERE.latitude} ${HERE.longitude} ${HERE.accuracy}`));

  // The app's Copy puts the text on the browser's clipboard, and Paste reads it back.
  await browser.value('navigator.clipboard.writeText("before")', true);
  await browser.press('Copy');
  await browser.waitText('the copy', (s) => s.includes('copied yes'));
  assert.equal(await browser.value('navigator.clipboard.readText()', true), COPIED);
  await browser.value('navigator.clipboard.writeText("Put there by the person")', true);
  await browser.press('Paste');
  await browser.waitText('the paste', (s) => s.includes('pasted Put there by the person'));

  // With another tab in front the page has no focus, and Chrome refuses to copy ("Document is not focused"): an agent's
  // copy then shows the host's dialog in the page, and its Copy press, once the page is in front again, copies.
  await browser.openTabInFront();
  assert.equal(await browser.value('document.hasFocus()'), false);
  const client = new Client({ name: 'test-agent', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(running.agent!.url), { requestInit: { headers: { Authorization: `Bearer ${running.agent!.token}` } } }));
  t.after(() => client.close());
  const copying = client.callTool({ name: 'copy', arguments: {} });
  await browser.waitText('the dialog', (s) => s.includes(COPY_STEP_WORDS.heading('“Whereabouts”')) && s.includes(COPIED));
  await browser.send('Page.bringToFront');
  await new Promise((r) => setTimeout(r, 800));
  await browser.press('Copy');
  assert.notEqual((await copying).isError, true);
  assert.equal(await browser.value(OPEN_DIALOGS), 0);
  assert.equal(await browser.value('navigator.clipboard.readText()', true), COPIED, 'copied from the press in the dialog');

  // With the permission refused in the browser, the app is told.
  await browser.send('Browser.setPermission', { origin, permission: { name: 'geolocation' }, setting: 'denied' }, false);
  await browser.press('Where am I');
  await browser.waitText('the refusal', (s) => s.includes('problem capability.unavailable') && s.includes(DEVICE_WORDS.positionRefused));
  await browser.send('Browser.setPermission', { origin, permission: { name: 'clipboard-read' }, setting: 'denied' }, false);
  await browser.press('Paste');
  await browser.waitText('the paste refused', (s) => s.includes('problem capability.unavailable') && s.includes(DEVICE_WORDS.pasteRefused));
  assert.equal(await browser.value(OPEN_DIALOGS), 0, 'a browser that refuses outright shows no dialog');
});
