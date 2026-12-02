/**
 * Drives the page of `move-page.ts` in headless Chrome: draws a board on its
 * own or inside a sandboxed frame of another page, as a chat draws an app,
 * and sends pointer, touch and key input as a person sends it, through the
 * browser's own input pipeline.
 */
import type { ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { build } from 'esbuild';
import { pkg } from './helpers.ts';
import { startChrome } from '../../host/test/start-chrome.ts';
import { endChrome } from './playground-browser.ts';


export const CHROME = process.env['OAD_CHROME'];
export const SKIP = CHROME === undefined || CHROME === '' ? 'set OAD_CHROME to the path of a Chrome binary to move items in a real browser' : false;

type Message = { id?: number; result?: unknown; error?: { message: string }; method?: string; params?: Record<string, unknown>; sessionId?: string };

class Protocol {
  private id = 0;
  private buffer = '';
  private readonly pending = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>();
  readonly listeners: ((m: Message) => void)[] = [];
  private readonly input: Writable;
  constructor(input: Writable, output: Readable) {
    this.input = input;
    output.setEncoding('utf8');
    output.on('data', (chunk: string) => {
      this.buffer += chunk;
      let i: number;
      while ((i = this.buffer.indexOf('\0')) >= 0) {
        const msg = JSON.parse(this.buffer.slice(0, i)) as Message;
        this.buffer = this.buffer.slice(i + 1);
        if (msg.id === undefined) {
          for (const l of this.listeners) l(msg);
          continue;
        }
        const p = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error !== undefined) p?.reject(new Error(msg.error.message));
        else p?.resolve(msg.result);
      }
    });
  }
  send<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<T> {
    const id = ++this.id;
    this.input.write(`${JSON.stringify({ id, method, params, ...(sessionId === undefined ? {} : { sessionId }) })}\0`);
    return new Promise<T>((resolve, reject) => this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject }));
  }
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export interface Point {
  x: number;
  y: number;
}
export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

const KEYS: Record<string, { code: string; vk: number; text?: string }> = {
  Enter: { code: 'Enter', vk: 13, text: '\r' },
  ' ': { code: 'Space', vk: 32, text: ' ' },
  Escape: { code: 'Escape', vk: 27 },
  Tab: { code: 'Tab', vk: 9 },
  ArrowDown: { code: 'ArrowDown', vk: 40 },
  ArrowUp: { code: 'ArrowUp', vk: 38 },
  Home: { code: 'Home', vk: 36 },
  End: { code: 'End', vk: 35 },
};

/** A frame page: some of the conversation above the app, the app in a sandboxed frame, and more below. */
function hostPage(height: number, sandbox: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>html,body{margin:0;background:#f4f4f2;font:15px/1.5 system-ui}main{padding:24px 16px}p{margin:0 0 16px}iframe{display:block;width:100%;height:${height}px;border:0;border-radius:12px;background:#fff}</style></head><body><main><p>Here is the board you asked for.</p><iframe sandbox="${sandbox}" src="/?frame=1"></iframe><p style="margin-top:16px">Tell me if a list should be added.</p></main></body></html>`;
}

export class MovePage {
  private dir = '';
  private server: Server | undefined;
  private chrome: ChildProcess | undefined;
  private cdp!: Protocol;
  private page = '';
  /** The session evaluated in: the page's, or the frame's when the board is in a frame of its own process. */
  private target = '';
  private context: number | undefined;
  private frameOffset: Point = { x: 0, y: 0 };
  private pressed = false;
  private touching = false;
  port = 0;
  width = 1280;
  height = 900;

  /** Starts Chrome and serves the page `entry` (a module of the package, bundled for the browser). */
  static async start(entry = 'test/move-page.ts'): Promise<MovePage> {
    const p = new MovePage();
    // A start that fails part way ends what it started and removes its folder before the error goes on.
    return MovePage.begin(p, entry).catch(async (e: unknown) => {
      await p.stop();
      throw e;
    });
  }

  private static async begin(p: MovePage, entry: string): Promise<MovePage> {
    p.dir = mkdtempSync(join(tmpdir(), 'oad-move-browser-'));
    await build({ entryPoints: [join(pkg, entry)], bundle: true, format: 'esm', platform: 'browser', outfile: join(p.dir, 'page.js'), logLevel: 'silent', absWorkingDir: pkg });
    const script = readFileSync(join(p.dir, 'page.js'));
    p.server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://local');
      // A frame without an origin of its own asks for its module script across origins.
      if (url.pathname === '/page.js') res.writeHead(200, { 'content-type': 'text/javascript', 'access-control-allow-origin': '*' }).end(script);
      else if (url.pathname === '/') {
        const framed = url.searchParams.get('frame') === '1';
        // In a frame the app's region scrolls inside the frame and contains what it draws, as the chat's screen keeps it.
        const stage = framed ? 'height:100vh;overflow:auto;position:relative;z-index:0;isolation:isolate;contain:layout paint' : 'min-height:100vh;display:flex;flex-direction:column';
        res.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>html,body{margin:0}#stage{${stage}}#stage>*{flex:1 1 auto}</style></head><body><div id="stage"></div><script type="module" src="page.js"></script></body></html>`);
      } else if (url.pathname === '/host') res.writeHead(200, { 'content-type': 'text/html' }).end(hostPage(Number(url.searchParams.get('h') ?? 420), url.searchParams.get('sandbox') ?? 'allow-scripts'));
      else res.writeHead(404).end();
    });
    await new Promise<void>((r) => p.server!.listen(0, '127.0.0.1', () => r()));
    p.port = (p.server.address() as AddressInfo).port;
    p.chrome = (await startChrome(CHROME!, { profile: join(p.dir, 'profile'), transport: 'pipe', removeOnExit: p.dir, args: ['--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-background-networking', '--disable-component-update', '--hide-scrollbars', '--mute-audio', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', 'about:blank'] })).process;
    p.cdp = new Protocol(p.chrome.stdio[3] as Writable, p.chrome.stdio[4] as Readable);
    const { targetId } = await p.cdp.send<{ targetId: string }>('Target.createTarget', { url: 'about:blank' });
    p.page = (await p.cdp.send<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true })).sessionId;
    p.target = p.page;
    await p.cdp.send('Page.enable', {}, p.page);
    await p.cdp.send('Runtime.enable', {}, p.page);
    await p.cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true }, p.page);
    await p.size(1280, 900);
    return p;
  }

  async stop(): Promise<void> {
    if (this.chrome !== undefined) await endChrome(this.chrome, () => this.cdp.send('Browser.close'));
    await new Promise<void>((r) => (this.server === undefined ? r() : this.server.close(() => r())));
    if (this.dir !== '') rmSync(this.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }

  async size(width: number, height: number, options: { scale?: number; touch?: boolean } = {}): Promise<void> {
    this.width = width;
    this.height = height;
    await this.cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: options.scale ?? 1, mobile: options.touch === true }, this.page);
    await this.cdp.send('Emulation.setTouchEmulationEnabled', options.touch === true ? { enabled: true, maxTouchPoints: 1 } : { enabled: false }, this.page);
  }

  async media(features: { name: string; value: string }[]): Promise<void> {
    await this.cdp.send('Emulation.setEmulatedMedia', { features }, this.page);
  }

  /** Opens the board, on its own or inside a sandboxed frame `frame` pixels high. */
  async open(config: unknown, options: { frame?: number; sandbox?: string } = {}): Promise<void> {
    this.pressed = false;
    this.touching = false;
    this.target = this.page;
    this.context = undefined;
    this.frameOffset = { x: 0, y: 0 };
    const framed = options.frame !== undefined;
    const contexts: { id: number; frameId: string; isDefault: boolean; session: string }[] = [];
    const attached: string[] = [];
    const listen = (m: Message): void => {
      if (m.method === 'Runtime.executionContextCreated') {
        const c = m.params?.['context'] as { id: number; auxData?: { frameId?: string; isDefault?: boolean } };
        contexts.push({ id: c.id, frameId: c.auxData?.frameId ?? '', isDefault: c.auxData?.isDefault === true, session: m.sessionId ?? '' });
      }
      if (m.method === 'Target.attachedToTarget') {
        const s = String(m.params?.['sessionId']);
        attached.push(s);
        void this.cdp.send('Runtime.enable', {}, s).catch(() => undefined);
        void this.cdp.send('Runtime.runIfWaitingForDebugger', {}, s).catch(() => undefined);
      }
    };
    this.cdp.listeners.push(listen);
    try {
      if (framed) await this.cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, this.page);
      await this.cdp.send('Page.navigate', { url: `http://127.0.0.1:${this.port}/${framed ? `host?h=${options.frame}&sandbox=${encodeURIComponent(options.sandbox ?? 'allow-scripts')}` : ''}` }, this.page);
      if (framed) {
        const { frameTree } = await this.cdp.send<{ frameTree: { frame: { id: string } } }>('Page.getFrameTree', {}, this.page);
        const main = frameTree.frame.id;
        // The frame is drawn by a process of its own (its session) or by the page's (one of the page's contexts).
        await this.until('the frame to load', async () => {
          for (const s of attached) {
            const ok = await this.cdp.send<{ result: { value?: unknown } }>('Runtime.evaluate', { expression: 'typeof window.__start === "function"', returnByValue: true }, s).catch(() => null);
            if (ok?.result.value === true) {
              this.target = s;
              this.context = undefined;
              return true;
            }
          }
          for (const c of contexts) {
            if (c.frameId === main || !c.isDefault) continue;
            const ok = await this.cdp.send<{ result: { value?: unknown } }>('Runtime.evaluate', { expression: 'typeof window.__start === "function"', returnByValue: true, contextId: c.id }, c.session || this.page).catch(() => null);
            if (ok?.result.value === true) {
              this.target = c.session || this.page;
              this.context = c.id;
              return true;
            }
          }
          return null;
        });
        const r = await this.top<Box>('(() => { const f = document.querySelector("iframe"); const r = f.getBoundingClientRect(); return { left: r.left + f.clientLeft, top: r.top + f.clientTop }; })()');
        this.frameOffset = { x: r.left, y: r.top };
      } else {
        await this.until('the page', () => this.eval<boolean>('typeof window.__start === "function"'));
      }
    } finally {
      this.cdp.listeners.splice(this.cdp.listeners.indexOf(listen), 1);
    }
    const ok = await this.eval<boolean>(`window.__start(${JSON.stringify(config)})`);
    if (ok !== true) throw new Error('the board did not open');
  }

  async until<T>(what: string, attempt: () => Promise<T | null | undefined | false> | T | null | undefined | false, ms = 15_000): Promise<T> {
    const end = Date.now() + ms;
    for (;;) {
      const v = await attempt();
      if (v !== null && v !== undefined && v !== false) return v;
      if (Date.now() > end) throw new Error(`waited too long for ${what}`);
      await sleep(25);
    }
  }

  /** Evaluates in the board's page. */
  async eval<T = unknown>(expression: string): Promise<T> {
    const r = await this.cdp.send<{ result: { value?: unknown }; exceptionDetails?: { exception?: { description?: string }; text?: string } }>('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, ...(this.context === undefined ? {} : { contextId: this.context }) }, this.target);
    if (r.exceptionDetails !== undefined) throw new Error(String(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? 'the page failed'));
    return r.result.value as T;
  }

  /** Evaluates in the top page (the frame's host when the board is framed). */
  async top<T = unknown>(expression: string): Promise<T> {
    const r = await this.cdp.send<{ result: { value?: unknown } }>('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, this.page);
    return r.result.value as T;
  }

  /** A box in the board's page, in its own coordinates. */
  box(expression: string): Promise<Box> {
    return this.eval<Box>(`window.__box(${expression})`).then((b) => {
      if (b === null) throw new Error(`nothing at ${expression}`);
      return b;
    });
  }

  /** The middle of a box, or a point in it, in the board's coordinates. */
  static at(b: Box, fx = 0.5, fy = 0.5): Point {
    return { x: b.left + b.width * fx, y: b.top + b.height * fy };
  }

  private abs(p: Point): Point {
    return { x: p.x + this.frameOffset.x, y: p.y + this.frameOffset.y };
  }

  /** A mouse (or pen) event at a point of the board's page; the point may lie outside the frame. */
  async mouse(type: 'move' | 'down' | 'up', p: Point, pointerType: 'mouse' | 'pen' = 'mouse'): Promise<void> {
    const a = this.abs(p);
    if (type === 'down') this.pressed = true;
    if (type === 'up') this.pressed = false;
    await this.cdp.send('Input.dispatchMouseEvent', { type: type === 'move' ? 'mouseMoved' : type === 'down' ? 'mousePressed' : 'mouseReleased', x: a.x, y: a.y, button: type === 'move' && !this.pressed ? 'none' : 'left', buttons: this.pressed || type === 'up' ? (type === 'up' ? 0 : 1) : 0, clickCount: type === 'move' ? 0 : 1, pointerType }, this.page);
  }

  /** Presses at `from`, moves to `to` in steps, one frame apart, and lets go unless `hold`. */
  async drag(from: Point, to: Point, options: { steps?: number; hold?: boolean; pointerType?: 'mouse' | 'pen' } = {}): Promise<void> {
    const steps = options.steps ?? 12;
    await this.mouse('move', from, options.pointerType);
    await this.mouse('down', from, options.pointerType);
    for (let i = 1; i <= steps; i++) {
      await this.mouse('move', { x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps }, options.pointerType);
      await sleep(16);
    }
    await sleep(40);
    if (options.hold !== true) await this.mouse('up', to, options.pointerType);
  }

  async touch(type: 'start' | 'move' | 'end', p: Point): Promise<void> {
    const a = this.abs(p);
    if (type === 'start') this.touching = true;
    if (type === 'end') this.touching = false;
    await this.cdp.send('Input.dispatchTouchEvent', { type: type === 'start' ? 'touchStart' : type === 'move' ? 'touchMove' : 'touchEnd', touchPoints: type === 'end' ? [] : [{ x: a.x, y: a.y, id: 1, radiusX: 4, radiusY: 4, force: 1 }] }, this.page);
  }

  async swipe(from: Point, to: Point, steps = 10): Promise<void> {
    await this.touch('start', from);
    for (let i = 1; i <= steps; i++) {
      await this.touch('move', { x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps });
      await sleep(16);
    }
    await sleep(40);
    await this.touch('end', to);
  }

  async tap(p: Point): Promise<void> {
    await this.touch('start', p);
    await sleep(30);
    await this.touch('end', p);
  }

  /** Presses a key, with Shift when `held` is true, or with the modifiers it names. */
  async key(name: string, held: boolean | { shift?: boolean; alt?: boolean } = false): Promise<void> {
    const k = KEYS[name];
    if (k === undefined) throw new Error(`no key ${name}`);
    const mods = typeof held === 'boolean' ? { shift: held } : held;
    const base = { key: name, code: k.code, windowsVirtualKeyCode: k.vk, nativeVirtualKeyCode: k.vk, modifiers: (mods.shift === true ? 8 : 0) | (mods.alt === true ? 1 : 0) };
    await this.cdp.send('Input.dispatchKeyEvent', { type: k.text === undefined ? 'rawKeyDown' : 'keyDown', ...base, ...(k.text === undefined ? {} : { text: k.text, unmodifiedText: k.text }) }, this.page);
    await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base }, this.page);
  }

  /** Types `text` as the keyboard gives it: one key for each character, with that character as its text. */
  async type(text: string): Promise<void> {
    for (const ch of text) {
      await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch, unmodifiedText: ch }, this.page);
      await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch }, this.page);
    }
  }

  /** Holds a key down as a person does: a first press, then `repeats` presses that repeat it, `every` ms apart, then lets it go. */
  async holdKey(name: string, repeats: number, every: number, held: { shift?: boolean; alt?: boolean } = {}): Promise<void> {
    const k = KEYS[name];
    if (k === undefined) throw new Error(`no key ${name}`);
    const base = { key: name, code: k.code, windowsVirtualKeyCode: k.vk, nativeVirtualKeyCode: k.vk, modifiers: (held.shift === true ? 8 : 0) | (held.alt === true ? 1 : 0) };
    for (let i = 0; i <= repeats; i++) {
      await this.cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base, autoRepeat: i > 0 }, this.page);
      await sleep(every);
    }
    await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base }, this.page);
  }

  /** A picture of the page, or of the rectangle `clip` of the board's page in its own coordinates. */
  async screenshot(clip?: { x: number; y: number; width: number; height: number }): Promise<Buffer> {
    const c = clip === undefined ? undefined : { ...this.abs(clip), width: clip.width, height: clip.height, scale: 1 };
    const r = await this.cdp.send<{ data: string }>('Page.captureScreenshot', { format: 'png', ...(c === undefined ? {} : { clip: c }) }, this.page);
    return Buffer.from(r.data, 'base64');
  }

  /** Runs `source` in every page and frame loaded from now on, before the page's own scripts, until `forget` is called with what this returns. */
  async beforeLoad(source: string): Promise<string> {
    const r = await this.cdp.send<{ identifier: string }>('Page.addScriptToEvaluateOnNewDocument', { source }, this.page);
    return r.identifier;
  }

  async forget(identifier: string): Promise<void> {
    await this.cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier }, this.page);
  }

  /** The names the browser gives assistive technology for what the page shows: every name in its accessibility tree. */
  async spoken(): Promise<string[]> {
    const r = await this.cdp.send<{ nodes: { ignored?: boolean; name?: { value?: unknown } }[] }>('Accessibility.getFullAXTree', {}, this.target);
    return r.nodes.filter((n) => n.ignored !== true && typeof n.name?.value === 'string' && n.name.value !== '').map((n) => String(n.name!.value));
  }

  /** The app's frames to settle: two animation frames and a moment. */
  async settle(ms = 30): Promise<void> {
    await this.eval('window.__painted()');
    await sleep(ms);
  }
}
