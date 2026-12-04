/**
 * Plays a chat product's part for the screen in headless Chrome: a host page
 * on 127.0.0.1 that puts the screen into a `sandbox="allow-scripts"` frame by
 * `srcdoc`, with the extension's default policy as a `meta` element first in
 * its head; answers the handshake; sends a tool result; records every message
 * the frame sends; and looks inside the frame through the DevTools protocol.
 */
import type { ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { startChrome } from '../../host/test/start-chrome.ts';
import { TEST_KEY } from './screen-frame-fakes.ts';
import { hiddenWhy, personButton } from './person-view.ts';

/** The policy the extension gives a page that declares none. */
export const POLICY = "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' data:; connect-src 'none';";

/** A host context like the one a chat product gives. */
export function hostContext(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    theme: 'dark',
    styles: { variables: { '--color-background-primary': '#262624', '--color-text-primary': '#f5f4ee', '--font-sans': 'system-ui' } },
    displayMode: 'inline',
    availableDisplayModes: ['inline', 'fullscreen'],
    containerDimensions: { width: 735, maxHeight: 5000 },
    locale: 'en-US',
    timeZone: 'America/New_York',
    platform: 'desktop',
    userAgent: 'test-host/1.0.0',
    safeAreaInsets: { top: 12, right: 12, bottom: 12, left: 12 },
    deviceCapabilities: { touch: false, hover: true },
    toolInfo: { id: 7, tool: { name: 'write_app', inputSchema: { type: 'object' } } },
    ...extra,
  };
}

export const HOST_CAPABILITIES = { openLinks: {}, downloadFile: {}, updateModelContext: { text: {} }, message: { text: {} }, serverTools: {}, serverResources: {}, logging: {}, sandbox: {} };

/**
 * The screen's document with the policy first in its head and a recorder of
 * policy violations after it, and the page's key written in as the server
 * writes it (`key`, by default the test key; null leaves the element empty).
 */
export function framedDocument(html: string, key: string | null = TEST_KEY): string {
  if (key !== null) html = html.replace('<meta name="oad-page-key" content="">', () => `<meta name="oad-page-key" content="${key}">`);
  const watcher = "<script>window.__violations=[];document.addEventListener('securitypolicyviolation',function(e){window.__violations.push(e.effectiveDirective+' '+(e.blockedURI||'inline'))});</script>";
  const head = `<meta http-equiv="Content-Security-Policy" content="${POLICY}">${watcher}`;
  const m = /<head[^>]*>/i.exec(html);
  if (m === null) throw new Error('the screen page has no head');
  return html.slice(0, m.index + m[0].length) + head + html.slice(m.index + m[0].length);
}

export interface HostConfig {
  capabilities?: Record<string, unknown>;
  context?: Record<string, unknown>;
  /** False: the host never answers `ui/initialize`. */
  answerInitialize?: boolean;
  /** The tool result sent once the page is initialized; 'cancel' sends tool-cancelled instead. */
  result?: Record<string, unknown> | 'cancel';
  /** The answer the host gives to `tools/call`. */
  openAppAnswer?: Record<string, unknown>;
  /** The frame's `sandbox` attribute. Default `allow-scripts`, as a chat product gives it. */
  sandbox?: string;
  /**
   * Passes each `tools/call` on to this function in the test, as a chat
   * product passes it to the tool server, and gives its answer back; an
   * answer of undefined is given as an error, as a chat product does when
   * the tool server does not answer. Without it, `openAppAnswer` answers.
   */
  tools?: (params: Record<string, unknown>) => Promise<Record<string, unknown> | undefined>;
  /** How far down the stand-in chat page the frame is drawn, in pixels: far enough, and it starts out of view. Default 0. */
  top?: number;
  /** How the host answers `ui/download-file`: saved, with an error, or never. Default: as a method it does not know. */
  download?: 'saved' | 'error' | 'never';
  /** The frame's width in pixels. Default 735. */
  width?: number;
}

/** A frame laxer than a chat product gives: same origin as the host page, and allowed to open windows. */
export const LAX_SANDBOX = 'allow-scripts allow-same-origin allow-popups';

const HOST_PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>host</title><link rel="icon" href="data:,">
<style>html,body{margin:0;background:#30302e}iframe{display:block;width:735px;height:150px;border:0}iframe.full{position:fixed;left:0;top:0;width:100%;height:100%}</style></head>
<body><script>
window.__log = []; window.__opened = []; window.__mode = 'inline'; window.__answers = [];
var frame = null, cfg = null, nextId = 1000;
function post(msg) { window.__log.push({ from: 'host', at: performance.now(), msg: msg }); frame.contentWindow.postMessage(msg, '*'); }
window.__send = post;
window.__teardown = function () { var id = 'teardown-' + (nextId++); post({ jsonrpc: '2.0', id: id, method: 'ui/resource-teardown', params: {} }); return id; };
window.__start = function (c) {
  cfg = c;
  return fetch('/page').then(function (r) { return r.text(); }).then(function (html) {
    frame = document.createElement('iframe');
    frame.setAttribute('sandbox', cfg.sandbox || 'allow-scripts');
    frame.title = 'app';
    if (cfg.top) frame.style.marginTop = cfg.top + 'px';
    if (cfg.width) frame.style.width = cfg.width + 'px';
    frame.srcdoc = html;
    document.body.appendChild(frame);
    return true;
  });
};
var inlineHeight = '';
function apply(mode) {
  if (mode === 'fullscreen' && window.__mode !== 'fullscreen') { inlineHeight = frame.style.height; frame.style.height = ''; }
  else if (mode !== 'fullscreen' && window.__mode === 'fullscreen') frame.style.height = inlineHeight;
  window.__mode = mode;
  frame.className = mode === 'fullscreen' ? 'full' : '';
}
window.addEventListener('message', function (e) {
  if (frame === null || e.source !== frame.contentWindow) return;
  var m = e.data;
  window.__log.push({ from: 'page', at: performance.now(), msg: m });
  if (!m || typeof m !== 'object') return;
  var max = cfg.context.containerDimensions && cfg.context.containerDimensions.maxHeight || 5000;
  if (m.method === 'ui/initialize' && cfg.answerInitialize !== false) {
    post({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2026-01-26', hostInfo: { name: 'test-host', version: '1.0.0' }, hostCapabilities: cfg.capabilities, hostContext: cfg.context } });
  } else if (m.method === 'ui/notifications/initialized') {
    setTimeout(function () {
      post({ jsonrpc: '2.0', method: 'ui/notifications/tool-input', params: { arguments: { name: 'tasks' } } });
      if (cfg.result === 'cancel') post({ jsonrpc: '2.0', method: 'ui/notifications/tool-cancelled', params: { reason: 'user action' } });
      else post({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: cfg.result });
    }, 50);
  } else if (m.method === 'ui/notifications/size-changed') {
    if (m.params && typeof m.params.height === 'number') window.__asked = Math.min(m.params.height, max);
    if (window.__mode === 'inline' && m.params && typeof m.params.height === 'number') frame.style.height = Math.min(m.params.height, max) + 'px';
  } else if (m.method === 'ui/request-display-mode') {
    apply(m.params.mode);
    post({ jsonrpc: '2.0', id: m.id, result: { mode: m.params.mode } });
    post({ jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: { displayMode: m.params.mode } });
  } else if (m.method === 'tools/call' && cfg.relay) {
    var sent = performance.now();
    fetch('/tool', { method: 'POST', body: JSON.stringify(m.params) }).then(function (r) { return r.ok ? r.json() : null; }).then(function (answer) {
      window.__answers.push({ id: m.id, sent: sent, at: performance.now() });
      if (answer) post({ jsonrpc: '2.0', id: m.id, result: answer });
      else post({ jsonrpc: '2.0', id: m.id, error: { code: -32000, message: 'The tool did not answer.' } });
    }, function () { post({ jsonrpc: '2.0', id: m.id, error: { code: -32000, message: 'The tool did not answer.' } }); });
  } else if (m.method === 'tools/call') {
    post({ jsonrpc: '2.0', id: m.id, result: cfg.openAppAnswer || { content: [{ type: 'text', text: 'no answer set' }], isError: true } });
  } else if (m.method === 'ui/download-file' && cfg.download) {
    window.__downloads = (window.__downloads || []).concat([m.params]);
    if (cfg.download === 'saved') post({ jsonrpc: '2.0', id: m.id, result: {} });
    else if (cfg.download === 'error') post({ jsonrpc: '2.0', id: m.id, result: { isError: true } });
  } else if (m.method === 'ui/open-link') {
    window.__opened.push(m.params.url);
    post({ jsonrpc: '2.0', id: m.id, result: {} });
  } else if (m.id !== undefined && m.method !== undefined) {
    post({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Method not found' } });
  }
});
</script></body></html>`;

/** What a message the host page recorded looks like. */
export interface Logged {
  from: 'host' | 'page';
  at: number;
  msg: { jsonrpc?: string; id?: string | number; method?: string; params?: Record<string, unknown>; result?: Record<string, unknown>; error?: unknown };
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** How long `moveTo` waits, at most, for the frame to take the height it asked for and for the point to stay inside the window. */
export const AIM_MS = 5000;

export async function until<T>(what: string, cond: () => Promise<T | null | undefined | false> | T | null | undefined | false, limitMs = 15_000): Promise<T> {
  const end = Date.now() + limitMs;
  for (;;) {
    const v = await cond();
    if (v !== null && v !== undefined && v !== false) return v as T;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(50);
  }
}

// Text of the frame as a person sees it: text nodes outside script and style, shadow roots included, hidden parts left out.
const TEXT = `(() => { const out = []; const walk = (n) => { for (const c of n.childNodes) { if (c.nodeType === 3) out.push(c.nodeValue); else if (c.nodeType === 1 && c.tagName !== 'SCRIPT' && c.tagName !== 'STYLE' && !c.hidden && getComputedStyle(c).display !== 'none') { if (c.shadowRoot) walk(c.shadowRoot); walk(c); } } }; walk(document.body); return out.join(' ').replace(/\\s+/g, ' ').trim(); })()`;
/** Where a person can press the button with this label (`personButton`). */
const FIND = (label: string) => personButton(label);
const STATE = `(() => { const root = document.querySelector('.oad-screen'); const cap = document.querySelector('.oad-screen-caption'); const region = document.querySelector('.oad-screen-app'); let stripOnTop = null; if (cap && !cap.hidden) { const r = cap.getBoundingClientRect(); const hit = document.elementFromPoint(r.left + 4, r.top + r.height / 2); stripOnTop = hit !== null && cap.contains(hit); } return { rootHeight: root ? root.getBoundingClientRect().height : null, mode: root ? root.getAttribute('data-mode') : null, display: root ? root.getAttribute('data-display') : null, caption: cap && !cap.hidden ? cap.textContent : null, stripOnTop, regionScrolls: region ? region.scrollHeight > region.clientHeight + 1 : null, innerHeight: window.innerHeight, violations: window.__violations || [], scriptsByAddress: [...document.querySelectorAll('script')].filter((e) => e.hasAttribute('src')).map((e) => e.getAttribute('src')), loaded: performance.getEntriesByType('resource').map((e) => e.name) }; })()`;

export interface FrameState {
  rootHeight: number | null;
  mode: string | null;
  display: string | null;
  caption: string | null;
  stripOnTop: boolean | null;
  regionScrolls: boolean | null;
  innerHeight: number;
  /** Every refusal the frame's policy reported, as directive and blocked address. */
  violations: string[];
  /** The address of every script element in the frame that names one. */
  scriptsByAddress: string[];
  /** Every resource the frame fetched. */
  loaded: string[];
}

export interface HostPage {
  /** Text of the frame. */
  text(): Promise<string>;
  /** Waits until the frame's text holds `part`. */
  waitText(part: string, limitMs?: number): Promise<string>;
  /** A real mouse press on the visible button with this label inside the frame. */
  press(label: string): Promise<void>;
  /** Every message recorded so far. */
  log(): Promise<Logged[]>;
  /** Messages the page sent. */
  fromPage(): Promise<Logged['msg'][]>;
  /** Addresses the host was asked to open. */
  opened(): Promise<string[]>;
  /** Sends a message to the frame as the host. */
  send(msg: Record<string, unknown>): Promise<void>;
  /** Asks the frame to tear down; resolves with the answer. */
  teardown(): Promise<Logged['msg']>;
  /** The chrome's state inside the frame. */
  state(): Promise<FrameState>;
  /** The frame element's height in the host page. */
  frameHeight(): Promise<number>;
  /** Evaluates in the frame. */
  inFrame<T>(expression: string): Promise<T>;
  /** Evaluates in the host page. */
  onHost<T>(expression: string): Promise<T>;
  /** Page errors seen in the frame. */
  errors(): string[];
  /** A real mouse press at the point an expression in the frame gives (`{ x, y }` in the frame, or null), with this button and these modifiers (1 Alt, 2 Ctrl, 4 Meta, 8 Shift). */
  pressAt(expression: string, button?: 'left' | 'middle', modifiers?: number): Promise<boolean>;
  /** Gives the browser window the focus, as the window of a chat a person types in has it. */
  focusWindow(): Promise<void>;
  /** Moves the mouse to a point of the host page, outside the frame or in it, as one move. */
  moveOnHost(x: number, y: number): Promise<void>;
  /**
   * Moves the mouse from where it is, in small steps as a hand moves it, to
   * the point an expression in the frame gives (`{ x, y }` in the frame, or
   * null). As a person aims: it waits, for at most `AIM_MS`, until the
   * frame inline has the height it last asked for, its document fits in it
   * and the point stays where it is, and fails, saying where, when the point
   * is never inside the window.
   */
  moveTo(expression: string, steps?: number): Promise<boolean>;
  /** A press of the mouse where it is, without moving it: down, then up. A pen presses as a pen. It fails, saying where, when the mouse is outside the window. */
  pressHere(pointerType?: 'mouse' | 'pen'): Promise<void>;
  /** A real key press, to whatever has the focus; with `text`, the key types it. */
  key(key: string, code: string, keyCode: number, text?: string): Promise<void>;
  /** Text typed into whatever has the focus. */
  type(text: string): Promise<void>;
  /** Every request any page or frame of this visit made, other than for the host page and the screen's page, and every request the test's server was sent besides those. */
  requests(): string[];
  /** Every window or tab opened since this visit began. */
  windows(): string[];
  /** Sets the size of the browser's window, as a person sizes the chat product's window. It stays for the pages opened after. */
  setWindow(width: number, height: number): Promise<void>;
  /** A picture of the frame as it is drawn now, as PNG bytes. */
  screenshot(): Promise<Buffer>;
}

export interface Browser {
  /** Serves `html` and opens a fresh host page that frames it. */
  open(html: string, config: HostConfig): Promise<HostPage>;
  /** The origin of the test's server, which records every request it is sent. */
  readonly origin: string;
}

interface CdpMessage {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { message: string };
  sessionId?: string;
}

/** Starts headless Chrome with a profile in the system's temporary folder, runs `fn`, and always ends Chrome and removes the profile. `languages` gives the browser's languages (`navigator.languages`), such as "ja". */
export async function withChrome(chromePath: string, fn: (browser: Browser) => Promise<void>, options: { languages?: string } = {}): Promise<void> {
  const profile = mkdtempSync(join(tmpdir(), 'oad-screen-chrome-'));
  let chrome: ChildProcess | undefined;
  let server: Server | undefined;
  let ws: WebSocket | undefined;
  let page = '';
  let tools: HostConfig['tools'];
  // What was asked of the test's server, what the browser fetched, and what windows it opened, since the visit began.
  const served: string[] = [];
  const fetched: string[] = [];
  const opened: string[] = [];
  try {
    server = createServer((req, res) => {
      if (req.url === '/tool' && req.method === 'POST') {
        // The chat product's own road to the tool server: not a request of the page.
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          let params: Record<string, unknown> = {};
          try {
            params = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
          } catch {
            // Answered as no answer below.
          }
          const answering = tools === undefined ? Promise.resolve(undefined) : tools(params).catch(() => undefined);
          void answering.then((answer) => {
            if (answer === undefined) {
              res.writeHead(503);
              res.end();
              return;
            }
            res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
            res.end(JSON.stringify(answer));
          });
        });
        return;
      }
      if (!(req.url === '/page' || req.url === '/' || req.url?.startsWith('/?visit=') === true)) served.push(String(req.url).slice(0, 300));
      if (req.url === '/' || req.url?.startsWith('/?') === true) {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        res.end(HOST_PAGE);
      } else if (req.url === '/page') {
        res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
        res.end(page);
      } else {
        res.writeHead(404);
        res.end();
      }
    });
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()));
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('the host page has no port');
    const url = `http://127.0.0.1:${address.port}/`;
    const started = await startChrome(chromePath, { profile, transport: 'port', removeOnExit: profile, args: ['--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--hide-scrollbars', '--disable-extensions', '--disable-background-networking', '--disable-renderer-backgrounding', ...(options.languages === undefined ? [] : [`--lang=${options.languages}`, `--accept-lang=${options.languages}`]), 'about:blank'] });
    chrome = started.process;
    const cdpPort = started.port;
    let mainTarget = '';
    const tab = await until('a tab', async () => {
      try {
        const r = await fetch(`http://127.0.0.1:${cdpPort}/json/new?about:blank`, { method: 'PUT' });
        return r.ok ? ((await r.json()) as { webSocketDebuggerUrl: string; id: string }) : null;
      } catch {
        return null;
      }
    });
    mainTarget = tab.id;
    const socket = new WebSocket(tab.webSocketDebuggerUrl);
    ws = socket;
    await new Promise<void>((resolve, reject) => {
      socket.onopen = () => resolve();
      socket.onerror = () => reject(new Error('could not reach Chrome'));
    });
    let nextId = 1;
    const waiting = new Map<number, { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void }>();
    const contexts = new Map<string, { id: number; session: string | undefined }>();
    const errors: string[] = [];
    let visits = 0;
    const framesSeen = new Set<string>();
    const send = (method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<Record<string, unknown>> =>
      new Promise((resolve, reject) => {
        const id = nextId++;
        waiting.set(id, { resolve, reject });
        socket.send(JSON.stringify({ id, method, params, ...(sessionId !== undefined ? { sessionId } : {}) }));
      });
    socket.onmessage = (event) => {
      const msg = JSON.parse(String(event.data)) as CdpMessage;
      if (msg.id !== undefined) {
        const w = waiting.get(msg.id);
        waiting.delete(msg.id);
        if (w !== undefined) {
          if (msg.error !== undefined) w.reject(new Error(msg.error.message));
          else w.resolve(msg.result ?? {});
        }
        return;
      }
      const p = msg.params ?? {};
      if (msg.method === 'Runtime.executionContextCreated') {
        const c = p['context'] as { id: number; auxData?: { isDefault?: boolean; frameId?: string } };
        if (c.auxData?.isDefault === true && c.auxData.frameId !== undefined) contexts.set(c.auxData.frameId, { id: c.id, session: msg.sessionId });
      } else if (msg.method === 'Target.attachedToTarget') {
        // A frame with an opaque origin may run in a process of its own: its runtime is enabled on its own session.
        const sid = p['sessionId'] as string;
        void send('Runtime.enable', {}, sid).catch(() => {});
        void send('Network.enable', {}, sid).catch(() => {});
        void send('Runtime.runIfWaitingForDebugger', {}, sid).catch(() => {});
      } else if (msg.method === 'Network.requestWillBeSent') {
        const u = String((p['request'] as { url?: unknown } | undefined)?.url ?? '');
        if (!(u === `${url}page` || u === `${url}tool` || u.startsWith(`${url}?visit=`))) fetched.push(u.slice(0, 300));
      } else if (msg.method === 'Target.targetCreated') {
        const info = p['targetInfo'] as { type?: string; url?: string; targetId?: string };
        if (info.type === 'page' && info.targetId !== mainTarget) opened.push(String(info.url ?? '').slice(0, 300));
      } else if (msg.method === 'Runtime.exceptionThrown') {
        // From the frame, whether it runs in the page's process or in one of its own; the host page throws nothing either.
        const d = p['exceptionDetails'] as { text?: string; exception?: { description?: string } };
        errors.push(String(d.exception?.description ?? d.text ?? 'an exception').slice(0, 500));
      }
    };
    await send('Page.enable');
    await send('Runtime.enable');
    await send('Network.enable');
    await send('Target.setDiscoverTargets', { discover: true });
    await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
    await send('Emulation.setDeviceMetricsOverride', { width: 800, height: 900, deviceScaleFactor: 1, mobile: false });
    const onTop = async <T>(expression: string): Promise<T> => {
      const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (r['exceptionDetails'] !== undefined) throw new Error(`the host page threw: ${JSON.stringify(r['exceptionDetails']).slice(0, 300)}`);
      return (r['result'] as { value: T }).value;
    };

    await fn({
      origin: url.slice(0, -1),
      async open(html, config) {
        page = html;
        tools = config.tools;
        errors.length = 0;
        served.length = 0;
        fetched.length = 0;
        opened.length = 0;
        // Each page is a navigation of its own, told apart by its query, so nothing of the page before is taken for it.
        const visit = `?visit=${++visits}`;
        await send('Page.navigate', { url: url + visit });
        await until('the host page', () => onTop<boolean>(`location.search === ${JSON.stringify(visit)} && typeof window.__start === "function"`).catch(() => false));
        const cfg = { capabilities: config.capabilities ?? HOST_CAPABILITIES, context: config.context ?? hostContext(), answerInitialize: config.answerInitialize ?? true, result: config.result ?? null, openAppAnswer: config.openAppAnswer ?? null, sandbox: config.sandbox ?? null, relay: config.tools !== undefined, top: config.top ?? 0, download: config.download ?? null, width: config.width ?? null };
        await onTop(`window.__start(${JSON.stringify(cfg)})`);
        const frameId = await until(`the frame of page ${visits}`, async () => {
          const tree = (await send('Page.getFrameTree')) as { frameTree: { childFrames?: { frame: { id: string } }[] } };
          const inTree = tree.frameTree.childFrames?.[0]?.frame.id;
          if (inTree !== undefined && !framesSeen.has(inTree)) return inTree;
          // A frame with an opaque origin may run in a process of its own: it is then a target of its own, not in the page's tree, and its target id is its frame's id.
          const targets = (await send('Target.getTargets')) as { targetInfos: { targetId: string; type: string; attached: boolean }[] };
          return targets.targetInfos.find((x) => x.type === 'iframe' && x.attached && !framesSeen.has(x.targetId))?.targetId;
        }, 60_000);
        framesSeen.add(frameId);
        const ctx = await until('the frame to run script', () => contexts.get(frameId), 60_000);
        const inFrame = async <T>(expression: string): Promise<T> => {
          const r = await send('Runtime.evaluate', { expression, contextId: ctx.id, returnByValue: true, awaitPromise: true }, ctx.session);
          if (r['exceptionDetails'] !== undefined) throw new Error(`the frame threw: ${JSON.stringify(r['exceptionDetails']).slice(0, 300)}`);
          return (r['result'] as { value: T }).value;
        };
        const text = () => inFrame<string>(TEXT);
        // Where the mouse is, in the host page, as the moves of `moveOnHost` and `moveTo` left it.
        let mouseAt = { x: 0, y: 0 };
        const log = () => onTop<Logged[]>('window.__log');
        return {
          text,
          waitText: (part, limitMs = 15_000) => until(`the frame to show ${JSON.stringify(part)}`, async () => ((await text()).includes(part) ? text() : null), limitMs),
          async press(label) {
            let why: string | undefined;
            const at = await until(
              `a button "${label}"`,
              async () => {
                const found = await inFrame<{ x: number; y: number } | { hidden: string } | null>(FIND(label));
                why = hiddenWhy(found);
                return why === undefined ? (found as { x: number; y: number } | null) : null;
              },
              5000,
            ).catch((e: Error) => {
              throw new Error(why === undefined ? e.message : `The button "${label}": ${why}: a person cannot press it`);
            });
            const box = await onTop<{ x: number; y: number }>(`(() => { const r = document.querySelector('iframe').getBoundingClientRect(); return { x: r.left, y: r.top }; })()`);
            for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
              await send('Input.dispatchMouseEvent', { type, x: box.x + at.x, y: box.y + at.y, button: 'left', clickCount: 1 });
            }
          },
          log,
          fromPage: async () => (await log()).filter((l) => l.from === 'page').map((l) => l.msg),
          opened: () => onTop<string[]>('window.__opened'),
          send: async (msg) => {
            await onTop(`window.__send(${JSON.stringify(msg)})`);
          },
          async teardown() {
            const id = await onTop<string>('window.__teardown()');
            return until('the answer to teardown', async () => (await log()).find((l) => l.from === 'page' && l.msg.id === id && l.msg.method === undefined)?.msg);
          },
          state: () => inFrame<FrameState>(STATE),
          frameHeight: () => onTop<number>(`document.querySelector('iframe').getBoundingClientRect().height`),
          inFrame,
          onHost: onTop,
          errors: () => [...errors],
          async pressAt(expression, button = 'left', modifiers = 0) {
            const found = await inFrame<{ x: number; y: number } | { hidden: string } | null>(expression);
            if (found === null) return false;
            const why = hiddenWhy(found);
            if (why !== undefined) throw new Error(`The point to press: ${why}: a person cannot press it`);
            const at = found as { x: number; y: number };
            const box = await onTop<{ x: number; y: number }>(`(() => { const r = document.querySelector('iframe').getBoundingClientRect(); return { x: r.left, y: r.top }; })()`);
            for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
              await send('Input.dispatchMouseEvent', { type, x: box.x + at.x, y: box.y + at.y, button: type === 'mouseMoved' ? 'none' : button, buttons: type === 'mousePressed' ? (button === 'left' ? 1 : 4) : 0, clickCount: 1, modifiers });
            }
            return true;
          },
          async focusWindow() {
            await send('Page.bringToFront');
          },
          async moveOnHost(x, y) {
            mouseAt = { x, y };
            await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 });
          },
          async moveTo(expression, steps = 8) {
            // As a person aims: once the frame has the height it asked for, its document fits in it, and the point stays put inside the window.
            const end = Date.now() + AIM_MS;
            let last = '';
            let to: { x: number; y: number };
            for (;;) {
              const found = await inFrame<{ x: number; y: number } | { hidden: string } | null>(expression);
              if (found === null) return false;
              // Found where a person cannot see it whole: the frame may still be taking its height, so this waits, then says why.
              const why = hiddenWhy(found);
              if (why !== undefined) {
                if (Date.now() >= end) throw new Error(`The point to move to: ${why}: a person cannot reach it`);
                await sleep(150);
                continue;
              }
              const at = found as { x: number; y: number };
              const g = await onTop<{ x: number; y: number; height: number; asked: number | null; inline: boolean; innerWidth: number; innerHeight: number }>(
                `(() => { const r = document.querySelector('iframe').getBoundingClientRect(); return { x: r.left, y: r.top, height: r.height, asked: typeof window.__asked === 'number' ? window.__asked : null, inline: window.__mode === 'inline', innerWidth, innerHeight }; })()`,
              );
              const fits = await inFrame<boolean>(`(document.scrollingElement || document.documentElement).scrollHeight <= innerHeight + 1`).catch(() => false);
              to = { x: g.x + at.x, y: g.y + at.y };
              const inside = to.x >= 0 && to.x < g.innerWidth && to.y >= 0 && to.y < g.innerHeight;
              const given = !g.inline || g.asked === null || Math.abs(g.height - g.asked) < 1;
              const now = JSON.stringify([to, Math.round(g.height)]);
              if (inside && given && fits && now === last) break;
              if (Date.now() >= end) {
                if (inside) break;
                throw new Error(`The point to move to is at ${JSON.stringify({ x: Math.round(to.x), y: Math.round(to.y) })} on the host page, outside its window of ${g.innerWidth}x${g.innerHeight} (the frame from ${Math.round(g.y)}, ${Math.round(g.height)} high): a person cannot reach it there`);
              }
              last = now;
              await sleep(150);
            }
            const from = mouseAt;
            for (let i = 1; i <= steps; i++) {
              const x = from.x + ((to.x - from.x) * i) / steps;
              const y = from.y + ((to.y - from.y) * i) / steps;
              await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 });
            }
            mouseAt = to;
            return true;
          },
          async pressHere(pointerType = 'mouse') {
            const { x, y } = mouseAt;
            const win = await onTop<{ w: number; h: number }>('({ w: innerWidth, h: innerHeight })');
            if (!(x >= 0 && x < win.w && y >= 0 && y < win.h)) throw new Error(`A press: the mouse is at ${JSON.stringify({ x: Math.round(x), y: Math.round(y) })} on the host page, outside its window of ${win.w}x${win.h}: a person cannot press there`);
            await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1, pointerType });
            await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1, pointerType });
          },
          async key(key, code, keyCode, text) {
            for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode: keyCode, ...(key === 'Enter' && type === 'keyDown' ? { text: '\r' } : {}), ...(text !== undefined && type === 'keyDown' ? { text } : {}) });
          },
          async type(text) {
            await send('Input.insertText', { text });
          },
          requests: () => [...fetched, ...served.map((u) => `server ${u}`)],
          windows: () => [...opened],
          async setWindow(width, height) {
            await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
            // The frame takes its new size a moment later, on a busy machine later still: a press aimed before that would land where the old layout had put its target.
            const frameWidth = await until('the window to take its new size', () => onTop<number | null>(`innerWidth === ${width} && innerHeight === ${height} ? document.querySelector('iframe').clientWidth : null`), 10_000);
            await until('the frame to take its new size', async () => Math.abs((await inFrame<number>('innerWidth')) - frameWidth) < 1, 10_000);
            await inFrame('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))');
          },
          async screenshot() {
            const box = await onTop<{ x: number; y: number; width: number; height: number }>(`(() => { const r = document.querySelector('iframe').getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height }; })()`);
            const shot = (await send('Page.captureScreenshot', { format: 'png', clip: { ...box, scale: 1 }, captureBeyondViewport: true })) as { data: string };
            return Buffer.from(shot.data, 'base64');
          },
        };
      },
    });
  } finally {
    try {
      ws?.close();
    } catch {
      // Already closed.
    }
    if (chrome !== undefined && chrome.exitCode === null && chrome.signalCode === null) {
      chrome.kill('SIGTERM');
      await until('Chrome to end', () => chrome!.exitCode !== null || chrome!.signalCode !== null, 3000).catch(async () => {
        chrome!.kill('SIGKILL');
        // A busy computer may take a while to end it; its profile is removed only once it has.
        await until('Chrome to end when killed', () => chrome!.exitCode !== null || chrome!.signalCode !== null, 30_000).catch(() => {});
      });
    }
    if (server !== undefined) {
      server.closeAllConnections();
      await new Promise<void>((r) => server!.close(() => r()));
    }
    await sleep(200);
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

/** Methods the screen may send. */
export const ALLOWED_METHODS = ['ui/initialize', 'ui/notifications/initialized', 'ui/notifications/size-changed', 'ui/request-display-mode', 'ui/open-link', 'tools/call'];

/** The address the screen's data names, which the preview opens. */
export const FAKE_ADDRESS = 'http://127.0.0.1:4100/tasks/';

export interface AppCase {
  /** What the case is called in messages. */
  name: string;
  /** The screen's data the tool result carries. */
  data: Record<string, unknown>;
  /** Text the app draws at first. */
  expect: string;
  /** A button of the app to press. */
  press: string;
  /** Text the app draws after the press. */
  after: string;
  /** Whether the app is taller than the cap. */
  tall: boolean;
}

/** Every message the page sent is on the list, it called none of the tools (a preview whose data has no handle has none to call), and the policy saw nothing to refuse. */
async function checkSent(host: HostPage, name: string): Promise<void> {
  const sent = await host.fromPage();
  for (const m of sent) {
    if (m.method === undefined) {
      assert.ok(m.id !== undefined && (m.result !== undefined || m.error !== undefined), `${name}: the page sent something that is neither a message on the list nor an answer: ${JSON.stringify(m).slice(0, 200)}`);
    } else assert.ok(ALLOWED_METHODS.includes(m.method), `${name}: the page sent ${m.method}`);
    assert.notEqual(m.method, 'tools/call', `${name}: the page called a tool: ${String(JSON.stringify(m.params)).slice(0, 200)}`);
  }
  const state = await host.state();
  // The apps run here name no image or other address, so every refusal would be the page's own.
  assert.deepEqual(state.violations, [], `${name}: the policy refused something the page did`);
  assert.deepEqual(state.scriptsByAddress, [], `${name}: a script came from an address`);
  assert.deepEqual(state.loaded, [], `${name}: the page loaded something by address`);
  assert.deepEqual(host.errors(), [], `${name}: the page threw`);
}

function heightsOf(sent: Logged['msg'][]): number[] {
  return sent.filter((m) => m.method === 'ui/notifications/size-changed').map((m) => (m.params as { height: number }).height);
}

/** Waits until the page has sent no height for a second, and gives every height it sent. */
async function settledHeights(host: HostPage, name: string): Promise<number[]> {
  let count = -1;
  let since = Date.now();
  for (;;) {
    const now = heightsOf(await host.fromPage()).length;
    if (now !== count) {
      count = now;
      since = Date.now();
    } else if (Date.now() - since >= 1000) break;
    if (Date.now() - since > 10_000) throw new Error(`${name}: the heights never settle`);
    await sleep(100);
  }
  return heightsOf(await host.fromPage());
}

interface Box {
  top: number;
  bottom: number;
  left: number;
  right: number;
  height: number;
  width: number;
}

/** Where the page's parts are in the frame. */
export interface Boxes {
  innerHeight: number;
  innerWidth: number;
  root: Box;
  region: Box;
  strip: Box;
  /** The top of the first part after the region that takes room: the notice, the lines or the strip. */
  next: number;
  /** The first text the app draws. */
  text: Box | null;
  /** The outermost box of the app narrower than its region, when there is one: the app's own column. */
  column: Box | null;
  regionScrolls: boolean;
  /** Whether something in the region or the strip is wider than it. */
  cutSideways: boolean;
}

const BOXES = `(() => {
  const box = (r) => ({ top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height, width: r.width });
  const of = (e) => box(e.getBoundingClientRect());
  const root = document.querySelector('.oad-screen');
  const region = document.querySelector('.oad-screen-app');
  const strip = document.querySelector('.oad-screen-caption');
  let next = region.nextElementSibling;
  while (next && (getComputedStyle(next).display === 'none' || next.getBoundingClientRect().height === 0)) next = next.nextElementSibling;
  let text = null;
  const walk = (n) => { for (const c of n.childNodes) { if (text) return; if (c.nodeType === 3 && c.nodeValue.trim() !== '') { const range = document.createRange(); range.selectNodeContents(c); const rs = range.getClientRects(); if (rs.length > 0 && rs[0].height > 0) text = box(rs[0]); } else if (c.nodeType === 1 && c.tagName !== 'STYLE' && c.tagName !== 'SCRIPT') { if (c.shadowRoot) walk(c.shadowRoot); walk(c); } } };
  walk(region);
  const kids = (e) => [...(e.shadowRoot ? e.shadowRoot.children : []), ...e.children].filter((k) => k.tagName !== 'STYLE' && k.tagName !== 'SCRIPT' && k.getBoundingClientRect().width > 0);
  let column = region.firstElementChild;
  for (let i = 0; column && i < 40 && column.getBoundingClientRect().width >= region.clientWidth - 1; i++) { const k = kids(column); column = k.length > 0 ? k.reduce((a, b) => (a.getBoundingClientRect().width >= b.getBoundingClientRect().width ? a : b)) : null; }
  return { innerHeight: window.innerHeight, innerWidth: window.innerWidth, root: of(root), region: of(region), strip: of(strip), next: next ? next.getBoundingClientRect().top : NaN, text, column: column ? of(column) : null, regionScrolls: region.scrollHeight > region.clientHeight + 1, cutSideways: region.scrollWidth > region.clientWidth + 1 || strip.scrollWidth > strip.clientWidth + 1 };
})()`;

const px = (n: number | undefined) => (n === undefined ? '-' : String(Math.round(n * 10) / 10));

/** The heights of the page's parts, as a line of a note. */
function boxesNote(b: Boxes): string {
  return `frame ${px(b.innerWidth)}x${px(b.innerHeight)}, root ${px(b.root.height)}, region ${px(b.region.top)}-${px(b.region.bottom)} (${px(b.region.height)}${b.regionScrolls ? ', scrolls' : ''}), strip ${px(b.strip.top)}-${px(b.strip.bottom)}, app's first text at ${px(b.text?.top)}${b.column !== null ? `, app's column ${px(b.column.width)} wide at ${px(b.column.left)}` : ''}`;
}

/** The window the full-screen check sizes the browser to: taller than the inline cap by far, as a person's tall window is. */
export const TALL_WINDOW = { width: 1000, height: 1480 };

/**
 * In full screen the page fills the frame: the root is as high as the
 * frame, the strip sits at its bottom, above the bottom inset the host
 * gives, the region takes the height left, the region scrolls for a tall
 * app, a short app starts at the top, and no height is sent. A context of
 * the host while in full screen (a theme, a container maximum, insets)
 * changes none of that. Back inline, the cap holds again and the height is
 * sent again. The browser's window is set to `TALL_WINDOW` for the check
 * and to 800 by 900 after it.
 */
export async function checkFullScreen(host: HostPage, name: string, tall: boolean): Promise<string> {
  await host.setWindow(TALL_WINDOW.width, TALL_WINDOW.height);
  const notes: string[] = [];
  const sentBefore = heightsOf(await host.fromPage()).length;
  await host.press('Expand');
  await until(`${name}: full screen`, async () => (await host.state()).display === 'fullscreen', 5000);
  assert.ok((await host.fromPage()).some((m) => m.method === 'ui/request-display-mode' && (m.params as { mode: string }).mode === 'fullscreen'), `${name}: full screen was not asked of the host`);
  const fills = async (when: string, inset: { top: number; bottom: number }): Promise<Boxes> => {
    await sleep(300);
    const b = await host.inFrame<Boxes>(BOXES);
    const seen = `${name}, ${when}: ${boxesNote(b)}`;
    assert.ok(Math.abs(b.innerHeight - TALL_WINDOW.height) < 1, `${seen}: the host's frame does not fill the window`);
    assert.ok(Math.abs(b.root.height - b.innerHeight) < 1, `${seen}: the page does not fill the frame`);
    assert.ok(Math.abs(b.strip.bottom - (b.innerHeight - inset.bottom)) < 1, `${seen}: the strip is not at the frame's bottom, above the inset of ${inset.bottom}`);
    assert.ok(Math.abs(b.region.top - inset.top) < 1, `${seen}: the region does not start at the top, below the inset of ${inset.top}`);
    assert.ok(Math.abs(b.region.bottom - b.next) < 1 && b.region.bottom <= b.strip.top + 0.5, `${seen}: the region does not take the height the strip and the lines leave`);
    if (tall) assert.equal(b.regionScrolls, true, `${seen}: a tall app does not scroll inside its region`);
    else {
      assert.equal(b.regionScrolls, false, `${seen}: a short app scrolls`);
      assert.ok(b.text !== null && b.text.top < b.region.top + 100, `${seen}: a short app does not start at the top of its region`);
    }
    assert.equal(b.cutSideways, false, `${seen}: something is cut off at the side`);
    assert.equal((await host.state()).stripOnTop, true, `${seen}: something covers the caption strip`);
    notes.push(`${when}: ${boxesNote(b)}`);
    return b;
  };
  await fills('after Expand', { top: 12, bottom: 12 });
  // The context a chat product sends while in full screen: a theme, its container, and insets of its own.
  await host.send({ jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: { theme: 'light', containerDimensions: { maxHeight: 5000 }, safeAreaInsets: { top: 0, right: 0, bottom: 40, left: 0 } } });
  await until(`${name}: the light mode in full screen`, async () => (await host.state()).mode === 'light', 5000);
  await fills('after a context in full screen', { top: 0, bottom: 40 });
  // A wide window: the strip spans the frame, and the app keeps the width of its own layout.
  await host.setWindow(2400, TALL_WINDOW.height);
  await sleep(300);
  const wide = await host.inFrame<Boxes>(BOXES);
  assert.ok(Math.abs(wide.innerWidth - 2400) < 1 && Math.abs(wide.strip.width - wide.innerWidth) < 1, `${name}, 2400 wide: the strip does not span the frame: ${boxesNote(wide)}, strip ${px(wide.strip.width)} wide`);
  assert.equal(wide.cutSideways, false, `${name}, 2400 wide: something is cut off at the side`);
  notes.push(`2400 wide: ${boxesNote(wide)}, strip ${px(wide.strip.width)} wide`);
  await host.setWindow(TALL_WINDOW.width, TALL_WINDOW.height);
  assert.equal(heightsOf(await host.fromPage()).length, sentBefore, `${name}: heights were sent in full screen`);

  await host.press('Shrink');
  await until(`${name}: inline again`, async () => (await host.state()).display === 'inline', 5000);
  await until(`${name}: a height after full screen`, async () => heightsOf(await host.fromPage()).length > sentBefore, 5000);
  const back = await settledHeights(host, name);
  const st = await host.state();
  assert.ok(st.rootHeight !== null && st.rootHeight <= 640.5, `${name}: back inline the page is ${st.rootHeight} px tall`);
  if (tall) assert.equal(back.at(-1), 640, `${name}: back inline a tall app does not send the cap: ${back.slice(sentBefore).join(', ')}`);
  else assert.ok(st.rootHeight !== null && Math.abs(back.at(-1)! - Math.ceil(st.rootHeight)) <= 1, `${name}: back inline the height sent is not the page's: ${back.slice(sentBefore).join(', ')}, page ${st.rootHeight}`);
  notes.push(`back inline: root ${px(st.rootHeight ?? undefined)}, heights sent ${back.slice(sentBefore).join(', ')}`);
  await host.setWindow(800, 900);
  return `${name} in full screen; ${notes.join('; ')}`;
}

/** Runs one app through the screen: draw, press, heights, full screen, colour mode, Open in browser, teardown. */
export async function checkApp(browser: Browser, html: string, c: AppCase): Promise<string> {
  const host = await browser.open(html, {
    result: { content: [{ type: 'text', text: 'Saved the app.' }], structuredContent: c.data },
    openAppAnswer: { content: [{ type: 'text', text: `The app runs at ${FAKE_ADDRESS}` }], structuredContent: { address: FAKE_ADDRESS } },
  });
  await host.waitText(c.expect, 20_000);
  const first = await host.state();
  assert.ok(first.caption?.startsWith('Preview.'), `${c.name}: the caption is missing: ${first.caption}`);
  assert.equal(first.mode, 'dark', `${c.name}: the dark mode of the host is not followed`);
  // The frame takes its height before a person can aim at anything in it.
  await settledHeights(host, c.name);
  await host.press(c.press);
  await host.waitText(c.after, 5000);

  const heights = await settledHeights(host, c.name);
  assert.ok(heights.length > 0, `${c.name}: no height was sent`);
  assert.ok(heights.length <= 12, `${c.name}: ${heights.length} heights were sent: ${heights.join(', ')}`);
  for (const h of heights) assert.ok(h > 0 && h <= 640, `${c.name}: a height of ${h} is outside the cap`);
  const settled = await host.state();
  assert.ok(Math.abs((await host.frameHeight()) - heights.at(-1)!) < 1, `${c.name}: the frame is not as tall as the last height sent`);
  assert.ok(settled.rootHeight !== null && settled.rootHeight <= 640.5, `${c.name}: the page is ${settled.rootHeight} px tall`);
  assert.equal(settled.stripOnTop, true, `${c.name}: something covers the caption strip`);
  if (c.tall) {
    assert.equal(heights.at(-1), 640, `${c.name}: a tall app does not reach the cap`);
    assert.equal(settled.regionScrolls, true, `${c.name}: a tall app does not scroll inside the frame`);
  }

  const full = await checkFullScreen(host, c.name, c.tall);

  // The full-screen check left the page in the light mode.
  await host.send({ jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: { theme: 'dark' } });
  await until(`${c.name}: the dark mode again`, async () => (await host.state()).mode === 'dark', 5000);

  await host.press('Open in browser');
  await until(`${c.name}: the address opened`, async () => (await host.opened()).includes(FAKE_ADDRESS), 5000);
  // With no handle in the data there are no tools to call: the address of the data is opened.
  assert.equal((await host.fromPage()).some((m) => m.method === 'tools/call'), false, `${c.name}: the page called a tool`);

  const answer = await host.teardown();
  assert.deepEqual(answer.result, {}, `${c.name}: teardown was not answered`);
  await checkSent(host, c.name);
  const methods = [...new Set((await host.fromPage()).map((m) => m.method ?? 'answer'))].sort();
  return `${c.name}: ${heights.length} heights (${heights.join(', ')}), methods ${methods.join(', ')}; ${full}`;
}

/** The four quiet lines, each in a frame of its own. */
export async function checkQuiet(browser: Browser, html: string): Promise<string> {
  const data = (extra: Record<string, unknown>) => ({ content: [{ type: 'text', text: 'Saved the app.' }], ...extra });
  const cases: [string, HostConfig, string][] = [
    ['an error result', { result: data({ isError: true }) }, 'This call changed nothing, so there is nothing new to show.'],
    ['a cancelled call', { result: 'cancel' }, 'The call was cancelled.'],
    ['a result without screen data', { result: data({ structuredContent: { other: true } }) }, 'Nothing to show for this call.'],
    ['no host', { answerInitialize: false }, 'This page shows an app inside a chat. On its own it has nothing to show.'],
  ];
  const notes: string[] = [];
  for (const [name, config, line] of cases) {
    const host = await browser.open(html, config);
    const text = await host.waitText(line, 10_000);
    assert.equal(text, line, `${name}: the page shows more than the quiet line`);
    const st = await host.state();
    assert.equal(st.caption, null, `${name}: the strip is shown`);
    assert.ok(st.rootHeight !== null && st.rootHeight < 80, `${name}: the quiet page is ${st.rootHeight} px tall`);
    const sent = await host.fromPage();
    if (name === 'no host') {
      await sleep(500);
      assert.deepEqual((await host.fromPage()).map((m) => m.method), ['ui/initialize'], 'without a host the page says nothing more');
    } else {
      await until(`${name}: a height`, async () => heightsOf(await host.fromPage()).length > 0, 5000);
      assert.ok((await host.frameHeight()) < 80, `${name}: the frame is not small`);
    }
    await checkSent(host, name);
    notes.push(`${name}: "${line}", ${Math.round(st.rootHeight ?? 0)} px, ${sent.length} messages`);
  }
  return notes.join('; ');
}

/** Pages that cannot start, each in a frame of its own: each shows only the line, throws nothing, sends nothing and loads nothing. */
export async function checkCannot(browser: Browser, pages: [string, string][], line: string): Promise<string> {
  const notes: string[] = [];
  for (const [name, html] of pages) {
    const host = await browser.open(html, {});
    const text = await host.waitText(line, 10_000);
    assert.equal(text, line, `${name}: the page shows more than the line`);
    await sleep(300);
    // The line is the body's one element; the markup's own line breaks after the script may follow it.
    assert.deepEqual(await host.inFrame<[number, string]>(`[document.body.children.length, document.body.textContent.trim()]`), [1, line], `${name}: something else is in the page`);
    assert.equal(await host.inFrame<string>(`getComputedStyle(document.querySelector('.oad-screen-cannot')).fontFamily`), 'system-ui, -apple-system, "Segoe UI", sans-serif', `${name}: the line is not in the page's typeface`);
    assert.deepEqual(await host.fromPage(), [], `${name}: the page sent a message`);
    const st = await host.state();
    assert.deepEqual(st.violations, [], `${name}: the policy refused something the page did`);
    assert.deepEqual(st.scriptsByAddress, [], `${name}: a script came from an address`);
    assert.deepEqual(st.loaded, [], `${name}: the page loaded something by address`);
    assert.deepEqual(host.errors(), [], `${name}: the page threw`);
    notes.push(`${name}: "${text}"`);
  }
  return notes.join('; ');
}

/**
 * A page whose packed text is a probe in the place of the bundle: the probe
 * runs as the bundle runs, from the script element the page adds, and tries
 * eval. The eval must be refused, as the policy says, while the probe itself ran.
 */
export async function checkPolicy(browser: Browser, html: string): Promise<string> {
  const host = await browser.open(html, {});
  const probe = await until('the probe to run', () => host.inFrame<string | null>('window.__probe || null'), 10_000);
  assert.equal(probe, 'EvalError', 'eval was not refused: the policy is not in force');
  const st = await host.state();
  assert.deepEqual(st.violations, ['script-src eval'], 'the policy saw something other than the eval');
  assert.deepEqual(host.errors(), [], 'the page threw');
  assert.equal(await host.text(), 'the probe ran', 'the probe did not run to its end');
  return `an added script ran and its eval was refused (${probe}; ${st.violations.join(', ')})`;
}
