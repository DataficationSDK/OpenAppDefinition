/**
 * One Chrome of a test's own, with a profile of its own, driven over its
 * debugging interface, for the tests that run the host's page in a real
 * browser. Runs only when OAD_CHROME holds the path of a Chrome binary.
 */
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const CHROME = process.env['OAD_CHROME'];
export const SKIP = CHROME === undefined || CHROME === '' ? 'set OAD_CHROME to the path of a Chrome binary to run the page in a real browser' : false;

/** How many dialogs are open in the page, its shadow roots included. */
export const OPEN_DIALOGS = `(() => { let n = 0; const walk = (r) => { for (const c of r.querySelectorAll('*')) { if (c.tagName === 'DIALOG' && c.open) n++; if (c.shadowRoot) walk(c.shadowRoot); } }; walk(document); return n; })()`;

export async function until<T>(what: string, attempt: () => Promise<T | null | undefined> | T | null | undefined, timeoutMs = 20_000): Promise<T> {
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
export class Browser {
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
    // The processes Chrome started may still be writing into its profile for a moment after it ended, the longer the
    // busier the computer: the removal is tried again meanwhile.
    rmSync(this.profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

