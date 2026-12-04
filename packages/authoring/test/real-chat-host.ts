/**
 * Plays the chat product for the real tools in headless Chrome. A
 * conversation is one host page on 127.0.0.1; each tool result that carries
 * the screen is drawn below the ones before it, in a `sandbox="allow-scripts"`
 * frame by `srcdoc`, with the extension's default policy first in its head,
 * and is given the whole result of the model's call. The page itself is the
 * one the page's process (U) gives for `resources/read`. A frame's
 * `tools/call` goes to U over its standard input, refused when U's
 * `tools/list` did not mark the tool for the page, and U's answer goes back
 * to the frame. Every message a frame sends, and every request any frame's
 * document makes, is recorded. Presses are the browser's own input events.
 * A frame's `ui/download-file` is answered as a chat product does: the
 * file is saved from the chat's own page, into the browser's download
 * folder inside its temporary profile.
 *
 * What it assumes of a chat product's frame, to be checked against a real
 * one: a frame starts 150 px tall and 735 px wide; each height the page
 * asks for (`ui/notifications/size-changed`) is given at once and exactly,
 * up to 5000 px, or up to the cap a test sets (`Frame.capHeight`), and the
 * page is not told of that cap; the frame is never given a height the page
 * did not ask for; `Expand` is answered with the inline mode.
 */
import type { ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startChrome } from '../../host/test/start-chrome.ts';
import { HOST_CAPABILITIES, framedDocument, hostContext, until } from './screen-browser-host.ts';
import type { FrameState } from './screen-browser-host.ts';
import type { ListedTool, Served, ToolResult } from './real-chat-server.ts';
import { hiddenWhy, personButton } from './person-view.ts';

export { until };

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** How long a press waits, at most, for the frame to take the height it asked for and for its button to stay inside the window. */
export const AIM_MS = 5000;

/** Words that say a point of the frame is outside the frame's window, where a person cannot press it, else null. */
const OUTSIDE = (p: { x: number; y: number }) =>
  `(${p.x} >= 0 && ${p.x} < innerWidth && ${p.y} >= 0 && ${p.y} < innerHeight) ? null : 'the point ' + JSON.stringify({ x: ${Math.round(p.x)}, y: ${Math.round(p.y)} }) + ' is outside the window of ' + innerWidth + 'x' + innerHeight`;

/** Whether a frame's document fits in its window, so that nothing in it is scrolled out of sight by its own size. */
const FITS = `(document.scrollingElement || document.documentElement).scrollHeight <= innerHeight + 1`;

/** What the chat page draws at a point of its window over frame `index`: null when it is the frame itself, else what covers it there (the chat's own text field, say). */
const COVER = (index: number, x: number, y: number) =>
  `(() => { const f = document.querySelectorAll('iframe')[${index}]; const e = document.elementFromPoint(${x}, ${y}); if (e === f) return null; return e === null ? 'nothing of the chat page' : 'the chat page\\'s ' + e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (e === document.documentElement || e === document.body ? ' (outside the frame)' : ''); })()`;

/** Listens, in a frame, for what of the next press reaches its document: each event's type, whether it is the person's own, its target, and whether something stopped it. */
const HEARD = `(() => { window.__heard = []; window.__heardFrom = Date.now(); if (window.__heardOn) return true; window.__heardOn = true; const name = (e) => { const p = e.composedPath ? e.composedPath()[0] : e.target; return p && p.tagName ? p.tagName.toLowerCase() + ' ' + JSON.stringify((p.innerText || p.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 40)) : String(p); }; for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) { window.addEventListener(type, (e) => { if (window.__heard.length < 20) window.__heard.push({ type, ms: Date.now() - window.__heardFrom, trusted: e.isTrusted, on: name(e) }); }, { capture: true }); window.addEventListener(type, (e) => { if (window.__heard.length < 20 && e.defaultPrevented) window.__heard.push({ type: type + ' stopped', ms: Date.now() - window.__heardFrom }); }); } return true; })()`;

/** Whether the button with this label, or a part of it, is what is drawn at a point of the frame, and what is drawn there. */
const UNDER = (x: number, y: number, label: string) =>
  `(() => { let e = document.elementFromPoint(${x}, ${y}); while (e && e.shadowRoot) { const inner = e.shadowRoot.elementFromPoint(${x}, ${y}); if (!inner || inner === e) break; e = inner; } const t = (b) => (b.innerText || b.textContent || '').replace(/\\s+/g, ' ').trim(); let b = e; while (b && !(b.matches && b.matches('button, [role=button]'))) b = b.parentElement || (b.getRootNode && b.getRootNode().host) || null; return { on: b !== null && t(b) === ${JSON.stringify(label)}, what: e === null ? 'nothing' : e.tagName.toLowerCase() + ' ' + JSON.stringify(t(e).slice(0, 60)) }; })()`;

export interface Logged {
  from: 'host' | 'page';
  at: number;
  msg: { jsonrpc?: string; id?: string | number; method?: string; params?: Record<string, unknown>; result?: Record<string, unknown>; error?: unknown };
}

/** One `tools/call` a frame made, as the chat product passed it on or refused it. */
export interface Relayed {
  frame: number;
  name: string;
  args: Record<string, unknown>;
  sentAt: number;
  ms: number;
  /** The chat product refused it: the tool is not marked for the page, or (with `oneAtATime`) another call of the frame was under way. */
  refusedByChat: boolean;
  /** The chat product ended it with an error after `cutAfterMs`, whatever the tools did with it. */
  cutByChat?: boolean;
  result?: ToolResult;
  error?: string;
}

export interface Frame {
  readonly index: number;
  text(): Promise<string>;
  waitText(part: string, limitMs?: number): Promise<string>;
  /** A real press on the visible button with this label, aimed as `moveTo` aims. */
  press(label: string): Promise<void>;
  /** A real press at the point an expression in the frame gives, aimed as `moveTo` aims, or false when it gives null. */
  pressAt(expression: string): Promise<boolean>;
  type(text: string): Promise<void>;
  inFrame<T>(expression: string): Promise<T>;
  log(): Promise<Logged[]>;
  fromPage(): Promise<Logged['msg'][]>;
  /** Addresses the frame asked the chat product to open. */
  opened(): Promise<string[]>;
  /** When the chat product gave the frame its tool result (`Date.now()`), or null before. */
  givenAt(): Promise<number | null>;
  state(): Promise<FrameState>;
  /** The frame element's height in the conversation. */
  height(): Promise<number>;
  /**
   * Makes the chat give the frame at most `px` from now on, whatever the
   * page asks, as a chat that caps a frame's height does without saying so;
   * null gives it what it asks again.
   */
  capHeight(px: number | null): Promise<void>;
  /**
   * Moves the mouse, in steps, from where it is onto the visible button with
   * this label; false when there is none. As a person aims: it waits, for at
   * most `AIM_MS`, until the frame has the height it last asked for, its
   * document fits in it and the button stays where it is, scrolling the chat
   * as needed, and fails, saying where the button was and where the window
   * ended, when the button is never inside the window.
   */
  moveTo(label: string): Promise<boolean>;
  /**
   * A real press where the mouse is now, without moving it. It fails, saying
   * where, when the mouse is outside the window, or when the button the last
   * `moveTo` aimed at is no longer under it: a person does not press where
   * the button was.
   */
  pressHere(): Promise<void>;
  /** Where the visible button with this label is, in the chat page's viewport, aimed as `moveTo` aims. */
  pointAt(label: string): Promise<{ x: number; y: number }>;
  /** A command of the browser's input to the chat page, as a keyboard or a mouse sends it. */
  input(method: string, params: Record<string, unknown>): Promise<unknown>;
  /** The frame's whole document as markup, shadow roots included. */
  markup(): Promise<string>;
  /**
   * What the frame shows and did, for a test that gave up waiting on it:
   * its text, where it is in the chat page and whether the browser says it
   * is in view and its document visible, and every message it sent and was
   * sent and every call it made, in ms from `since` (`Date.now()`).
   */
  explain(since: number): Promise<string>;
}

export interface DrawnCall {
  tool: string;
  args: Record<string, unknown>;
  result: ToolResult;
}

export interface Conversation {
  /**
   * Draws the page of a tool result below every frame drawn before; `top` puts that much room above it first, as a long
   * conversation does; `capabilities` are what the chat declares to that page, in place of the usual ones.
   */
  /** Draws a result in a new frame; `cap` makes the chat give the frame at most that height from the start (`Frame.capHeight`). */
  draw(call: DrawnCall, options?: { top?: number; capabilities?: Record<string, unknown>; cap?: number }): Promise<Frame>;
  /** The page as U served it for this conversation, before the chat product put its policy in. */
  readonly served: string;
  /** The person types in the chat: the focus goes to the chat's own text field, above the frames, and the mouse rests on it. */
  typingInChat(): Promise<void>;
  /** Runs an expression in the chat product's own page. */
  onTop<T>(expression: string): Promise<T>;
  readonly frames: Frame[];
  /** Every `tools/call` of every frame, in the order they arrived. */
  readonly relayed: Relayed[];
  /** Every request a frame's document made, and every request the chat product's own server was sent beyond its own. */
  requests(): string[];
  /** Page errors seen in any frame. */
  errors(): string[];
  /** Windows or tabs a frame opened. */
  windows(): string[];
  /** Waits until no frame has moved or changed its height for a while, as a person waits for a page to stop moving before pressing. */
  settle(): Promise<void>;
}

export interface Tab {
  /** The address the tab shows. */
  readonly url: string;
  text(): Promise<string>;
  /** A real press on the visible button with this label in the tab, the tab brought to the front first. */
  press(label: string): Promise<void>;
  /** Moves the mouse onto the visible button with this label in the tab, in steps; false when there is none. */
  moveTo(label: string): Promise<boolean>;
  /** A real press where the mouse is now. */
  pressHere(): Promise<void>;
  /** Runs an expression in the tab. */
  inTab<T>(expression: string): Promise<T>;
  /** Presses the button with this label, which opens the browser's file chooser, and chooses this file in it as a person does. */
  chooseFile(label: string, path: string): Promise<void>;
  waitText(part: string, limitMs?: number): Promise<string>;
  close(): Promise<void>;
}

export interface Chat {
  /**
   * A conversation drawn anew, whose frames reach the tools through `u`. The
   * page is read from `u` as the chat product reads it, unless `page` gives
   * one the chat product kept from before. With `latencyMs`, the chat product
   * takes that long to carry each call of a frame to the tools, as a chat
   * product on the internet does, and passes the calls on in the order they
   * came. With `cutAfterMs`, a call that has no answer that long after the
   * frame made it ends with an error, as a chat product that keeps a call
   * open only so long does. With `oneAtATime`, a call a frame makes while
   * another of its calls is under way is refused with an error, as a chat
   * product that runs one call of a page at a time does. With `loses`, a
   * call it says yes to (given its name, its arguments and its place among
   * the calls of the conversation, from 0) ends with an error at once, as a
   * chat product that lost it on its way does. With `context`, each frame
   * is given the host's context with these members in place of its own (a
   * member given as undefined is left out), as a chat product set to
   * another locale or time zone gives it.
   */
  conversation(u: Served, options?: { page?: string; latencyMs?: number; cutAfterMs?: number; oneAtATime?: boolean; loses?: (call: { name: string; args: Record<string, unknown>; index: number }) => boolean; context?: Record<string, unknown> }): Promise<Conversation>;
  /** Opens an address in a tab of the same browser, as the person's browser opens a link. */
  tab(url: string): Promise<Tab>;
  /** The person goes back to the chat: its tab comes to the front. */
  backToChat(): Promise<void>;
  /** The chat page as it is drawn now, as a PNG. */
  screenshot(): Promise<Buffer>;
  /** The folder every download of this browser is saved in, inside its temporary profile: a file the chat saves for a frame lands here. */
  readonly downloads: string;
}

interface CdpMessage {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { message: string };
  sessionId?: string;
}

const HOST_PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>chat</title><link rel="icon" href="data:,">
<style>html,body{margin:0;background:#30302e}iframe{display:block;width:735px;height:150px;border:0;margin:0 0 24px 0}</style></head>
<body><script>
window.__frames = [];
function post(rec, msg) { rec.log.push({ from: 'host', at: Date.now(), msg: msg }); rec.el.contentWindow.postMessage(msg, '*'); }
window.__add = function (cfg) {
  return fetch('/page').then(function (r) { return r.text(); }).then(function (html) {
    if (cfg.top) { var room = document.createElement('div'); room.style.height = cfg.top + 'px'; document.body.appendChild(room); }
    var f = document.createElement('iframe');
    f.setAttribute('sandbox', 'allow-scripts');
    var rec = { el: f, cfg: cfg, log: [], opened: [], givenAt: null, index: window.__frames.length, nextId: 1, cap: cfg.cap || null };
    f.title = 'app ' + rec.index;
    window.__frames.push(rec);
    f.srcdoc = html;
    document.body.appendChild(f);
    return rec.index;
  });
};
window.__cap = function (i, cap) { var rec = window.__frames[i]; rec.cap = cap; if (typeof rec.asked === 'number') rec.el.style.height = Math.min(rec.asked, cap || 5000) + 'px'; return true; };
window.__log = function (i) { return window.__frames[i].log; };
window.__opened = function (i) { return window.__frames[i].opened; };
window.__given = function (i) { return window.__frames[i].givenAt; };
window.addEventListener('message', function (e) {
  var rec = null;
  for (var i = 0; i < window.__frames.length; i++) if (window.__frames[i].el.contentWindow === e.source) rec = window.__frames[i];
  if (rec === null) return;
  var m = e.data;
  rec.log.push({ from: 'page', at: Date.now(), msg: m });
  if (!m || typeof m !== 'object') return;
  var cfg = rec.cfg;
  if (m.method === 'ui/initialize') {
    post(rec, { jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2026-01-26', hostInfo: { name: 'chat-product', version: '1.0.0' }, hostCapabilities: cfg.capabilities, hostContext: cfg.context } });
  } else if (m.method === 'ui/notifications/initialized') {
    post(rec, { jsonrpc: '2.0', method: 'ui/notifications/tool-input', params: { arguments: cfg.input } });
    rec.givenAt = Date.now();
    post(rec, { jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: cfg.result });
  } else if (m.method === 'ui/notifications/size-changed') {
    if (m.params && typeof m.params.height === 'number') rec.asked = Math.min(m.params.height, 5000);
    if (m.params && typeof m.params.height === 'number') rec.el.style.height = Math.min(m.params.height, rec.cap || 5000) + 'px';
  } else if (m.method === 'ui/request-display-mode') {
    post(rec, { jsonrpc: '2.0', id: m.id, result: { mode: 'inline' } });
  } else if (m.method === 'tools/call') {
    fetch('/tool', { method: 'POST', body: JSON.stringify({ frame: rec.index, params: m.params }) }).then(function (r) { return r.ok ? r.json() : null; }).then(function (a) {
      if (a && a.result) post(rec, { jsonrpc: '2.0', id: m.id, result: a.result });
      else post(rec, { jsonrpc: '2.0', id: m.id, error: { code: -32000, message: (a && a.error) || 'The tool did not answer.' } });
    }, function () { post(rec, { jsonrpc: '2.0', id: m.id, error: { code: -32000, message: 'The tool did not answer.' } }); });
  } else if (m.method === 'ui/open-link') {
    rec.opened.push(m.params && m.params.url);
    post(rec, { jsonrpc: '2.0', id: m.id, result: {} });
  } else if (m.method === 'ui/download-file') {
    // As a chat product does: each resource is saved from the chat's own page, under the last part of its address.
    var saved = 0;
    var contents = (m.params && Array.isArray(m.params.contents)) ? m.params.contents : [];
    contents.forEach(function (c) {
      var r = c && c.resource;
      if (!r || typeof r.uri !== 'string') return;
      var name = decodeURIComponent(r.uri.split('/').pop() || '') || 'file';
      var body = typeof r.text === 'string' ? r.text : Uint8Array.from(atob(r.blob || ''), function (ch) { return ch.charCodeAt(0); });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([body], { type: r.mimeType || 'application/octet-stream' }));
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      saved++;
    });
    post(rec, { jsonrpc: '2.0', id: m.id, result: saved > 0 ? {} : { isError: true } });
  } else if (m.id !== undefined && m.method !== undefined) {
    post(rec, { jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Method not found' } });
  }
});
</script></body></html>`;

// Text of a document as a person sees it: text nodes outside script and style, shadow roots included, hidden parts left out.
const TEXT = `(() => { const out = []; const walk = (n) => { for (const c of n.childNodes) { if (c.nodeType === 3) out.push(c.nodeValue); else if (c.nodeType === 1 && c.tagName !== 'SCRIPT' && c.tagName !== 'STYLE' && c.tagName !== 'NOSCRIPT' && !c.hidden && getComputedStyle(c).display !== 'none') { if (c.shadowRoot) walk(c.shadowRoot); walk(c); } } }; if (document.body) walk(document.body); return out.join(' ').replace(/\\s+/g, ' ').trim(); })()`;
/** Where a person can press the button with this label (`personButton`). */
const FIND = (label: string) => personButton(label);
const STATE = `(() => { const root = document.querySelector('.oad-screen'); const cap = document.querySelector('.oad-screen-caption'); const region = document.querySelector('.oad-screen-app'); let stripOnTop = null; if (cap && !cap.hidden) { const r = cap.getBoundingClientRect(); const hit = document.elementFromPoint(r.left + 4, r.top + r.height / 2); stripOnTop = hit !== null && cap.contains(hit); } return { rootHeight: root ? root.getBoundingClientRect().height : null, mode: root ? root.getAttribute('data-mode') : null, display: root ? root.getAttribute('data-display') : null, caption: cap && !cap.hidden ? cap.textContent : null, stripOnTop, regionScrolls: region ? region.scrollHeight > region.clientHeight + 1 : null, innerHeight: window.innerHeight, violations: window.__violations || [], scriptsByAddress: [...document.querySelectorAll('script')].filter((e) => e.hasAttribute('src')).map((e) => e.getAttribute('src')), loaded: performance.getEntriesByType('resource').map((e) => e.name) }; })()`;

// What is drawn at a point of the frame (in its own coordinates), shadow roots included: the element and the start of its text, and how far the frame's document is scrolled.
const HIT = (x: number, y: number) =>
  `(() => { let e = document.elementFromPoint(${x}, ${y}); while (e && e.shadowRoot) { const inner = e.shadowRoot.elementFromPoint(${x}, ${y}); if (!inner || inner === e) break; e = inner; } const what = e === null ? 'nothing' : e.tagName.toLowerCase() + (e.className && typeof e.className === 'string' ? '.' + e.className.split(' ')[0] : '') + ' ' + JSON.stringify((e.innerText || e.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 60)); return what + ', the frame scrolled by ' + Math.round(scrollY); })()`;

// Whether the frame's document is visible and has the focus, and what a new observer of sight says of it within two seconds.
const SIGHT = `(async () => { const io = await new Promise((resolve) => { if (typeof IntersectionObserver !== 'function') { resolve('no observer'); return; } const o = new IntersectionObserver((es) => { o.disconnect(); const e = es[es.length - 1]; resolve(e ? { intersecting: e.isIntersecting, ratio: Number(e.intersectionRatio.toFixed(3)), root: e.rootBounds ? [Math.round(e.rootBounds.width), Math.round(e.rootBounds.height)] : null } : 'no entry'); }); o.observe(document.documentElement); setTimeout(() => resolve('no entry within 2 s'), 2000); }); return JSON.stringify({ visibility: document.visibilityState, focus: document.hasFocus(), innerHeight, observer: io }); })()`;

// The whole document as markup, every shadow root's included.
const MARKUP = `(() => { const out = [document.documentElement.outerHTML]; const walk = (n) => { for (const c of n.querySelectorAll('*')) if (c.shadowRoot) { out.push(c.shadowRoot.innerHTML); walk(c.shadowRoot); } }; walk(document); return out.join('\\n'); })()`;

/** The tools `tools/list` marked for the page: visible to the app and not to the model. */
export function pageTools(tools: readonly ListedTool[]): Set<string> {
  return new Set(tools.filter((t) => t._meta?.ui?.visibility?.includes('app') === true).map((t) => t.name));
}

/** The page's resource, read as a chat product reads it: the address a screen tool names, then `resources/read`. */
export async function readPage(u: Served, tools: readonly ListedTool[]): Promise<string> {
  const uri = tools.find((t) => t.name === 'create_app')?._meta?.ui?.resourceUri;
  if (uri === undefined) throw new Error('create_app names no page');
  const read = await u.request('resources/read', { uri }, 90_000);
  if (read.error !== undefined) throw new Error(`the page could not be read: ${read.error.message}`);
  const c = (read.result as { contents: { mimeType: string; text: string }[] }).contents[0]!;
  if (c.mimeType !== 'text/html;profile=mcp-app') throw new Error(`the page is ${c.mimeType}`);
  return c.text;
}

/** Starts headless Chrome with a profile in the temporary folder, runs `fn`, and always ends Chrome and removes the profile. */
/** Starts the chat in headless Chrome, runs `fn`, and always ends Chrome. `languages` gives the browser's languages (`navigator.languages`), such as "ar-EG". */
export async function withChat(chromePath: string, fn: (chat: Chat) => Promise<void>, chatOptions: { languages?: string } = {}): Promise<void> {
  const profile = mkdtempSync(join(tmpdir(), 'oad-real-chat-chrome-'));
  let chrome: ChildProcess | undefined;
  let server: Server | undefined;
  let ws: WebSocket | undefined;
  const tabs: WebSocket[] = [];
  let page = '';
  let relay: ((frame: number, params: Record<string, unknown>) => Promise<{ result?: unknown; error?: string }>) | undefined;
  const served: string[] = [];
  const fetched: string[] = [];
  const opened: { id: string; url: string }[] = [];
  let cdpPort = '';
  try {
    server = createServer((req, res) => {
      if (req.url === '/tool' && req.method === 'POST') {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          let body: { frame?: number; params?: Record<string, unknown> } = {};
          try {
            body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as typeof body;
          } catch {
            // Answered as no answer below.
          }
          const answering = relay === undefined || typeof body.frame !== 'number' || body.params === undefined ? Promise.resolve({ error: 'The tool did not answer.' }) : relay(body.frame, body.params).catch((e: Error) => ({ error: e.message }));
          void answering.then((answer) => {
            res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
            res.end(JSON.stringify(answer));
          });
        });
        return;
      }
      if (!(req.url === '/page' || req.url?.startsWith('/?visit=') === true)) served.push(String(req.url).slice(0, 300));
      if (req.url?.startsWith('/?') === true) {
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
    if (address === null || typeof address === 'string') throw new Error('the chat page has no port');
    const url = `http://127.0.0.1:${address.port}/`;
    const started = await startChrome(chromePath, { profile, transport: 'port', removeOnExit: profile, args: ['--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--hide-scrollbars', '--window-size=1000,1000', '--disable-extensions', '--disable-background-networking', '--disable-renderer-backgrounding', ...(chatOptions.languages === undefined ? [] : [`--lang=${chatOptions.languages}`, `--accept-lang=${chatOptions.languages}`]), 'about:blank'] });
    chrome = started.process;
    cdpPort = started.port;
    const newTab = (address: string) =>
      until('a tab', async () => {
        try {
          const r = await fetch(`http://127.0.0.1:${cdpPort}/json/new?${address}`, { method: 'PUT' });
          return r.ok ? ((await r.json()) as { webSocketDebuggerUrl: string; id: string }) : null;
        } catch {
          return null;
        }
      });
    const tab = await newTab('about:blank');
    const mainTarget = tab.id;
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
    const framesSeen = new Set<string>();
    const ownTabs = new Set<string>();
    let visits = 0;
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
      } else if (msg.method === 'Runtime.executionContextDestroyed') {
        // A frame's first document gives way to its own: the context of the one that went is forgotten.
        const gone = p['executionContextId'] as number;
        for (const [frame, c] of contexts) if (c.id === gone && c.session === msg.sessionId) contexts.delete(frame);
      } else if (msg.method === 'Target.attachedToTarget') {
        const sid = p['sessionId'] as string;
        void send('Runtime.enable', {}, sid).catch(() => {});
        void send('Network.enable', {}, sid).catch(() => {});
        void send('Runtime.runIfWaitingForDebugger', {}, sid).catch(() => {});
      } else if (msg.method === 'Network.requestWillBeSent') {
        const u = String((p['request'] as { url?: unknown } | undefined)?.url ?? '');
        if (!(u === `${url}page` || u === `${url}tool` || u.startsWith(`${url}?visit=`) || u === 'data:,')) fetched.push(u.slice(0, 300));
      } else if (msg.method === 'Target.targetCreated') {
        const info = p['targetInfo'] as { type?: string; url?: string; targetId?: string };
        if (info.type === 'page' && info.targetId !== mainTarget) opened.push({ id: String(info.targetId), url: String(info.url ?? '').slice(0, 300) });
      } else if (msg.method === 'Runtime.exceptionThrown') {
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
      if (r['exceptionDetails'] !== undefined) throw new Error(`the chat page threw: ${JSON.stringify(r['exceptionDetails']).slice(0, 300)}`);
      return (r['result'] as { value: T }).value;
    };
    // Where the mouse is in the chat page, as the last move left it.
    let mouseAt = { x: 0, y: 0 };
    const glide = async (to: { x: number; y: number }, steps = 8): Promise<void> => {
      const from = mouseAt;
      for (let i = 1; i <= steps; i++) await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps, button: 'none', buttons: 0 });
      mouseAt = to;
    };
    const pressHere = async (): Promise<void> => {
      const { x, y } = mouseAt;
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
    };
    const mouse = async (x: number, y: number): Promise<void> => {
      mouseAt = { x, y };
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 });
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
    };

    await fn({
      downloads: started.downloads,
      async screenshot() {
        const r = await send('Page.captureScreenshot', { format: 'png' });
        return Buffer.from(String(r['data']), 'base64');
      },
      async conversation(u, options = {}) {
        const said = options.context ?? {};
        const listed = await u.list();
        const forPage = pageTools(listed);
        // The page as U served it: the policy goes first in its head and nothing else is put in, the key least of all.
        const servedPage = options.page ?? (await readPage(u, listed));
        page = framedDocument(servedPage, null);
        errors.length = 0;
        served.length = 0;
        fetched.length = 0;
        opened.length = 0;
        const relayed: Relayed[] = [];
        // Calls of each frame under way, for `oneAtATime`.
        const underWay = new Map<number, number>();
        relay = async (frame, params) => {
          const name = String(params['name']);
          const args = (params['arguments'] ?? {}) as Record<string, unknown>;
          const entry: Relayed = { frame, name, args, sentAt: Date.now(), ms: 0, refusedByChat: false };
          relayed.push(entry);
          if (!forPage.has(name)) {
            entry.refusedByChat = true;
            entry.error = 'This tool is not for the page.';
            return { error: entry.error };
          }
          if (options.loses?.({ name, args, index: relayed.length - 1 }) === true) {
            entry.refusedByChat = true;
            entry.error = 'The call was lost on its way.';
            return { error: entry.error };
          }
          if (options.oneAtATime === true && (underWay.get(frame) ?? 0) > 0) {
            entry.refusedByChat = true;
            entry.error = 'Another call of this page is under way.';
            return { error: entry.error };
          }
          underWay.set(frame, (underWay.get(frame) ?? 0) + 1);
          try {
            const carried = (async () => {
              if (options.latencyMs !== undefined) await sleep(options.latencyMs);
              return u.request('tools/call', { name, arguments: args }, 70_000);
            })();
            const cut = options.cutAfterMs;
            const a = cut === undefined ? await carried : await Promise.race([carried, sleep(cut).then(() => 'cut' as const)]);
            entry.ms = Date.now() - entry.sentAt;
            if (a === 'cut') {
              // What the tools answer later is dropped.
              void carried.catch(() => undefined);
              entry.cutByChat = true;
              entry.error = 'The call took too long.';
              return { error: entry.error };
            }
            if (a.error !== undefined) {
              entry.error = a.error.message;
              return { error: a.error.message };
            }
            entry.result = a.result as ToolResult;
            return { result: a.result };
          } catch (e) {
            entry.ms = Date.now() - entry.sentAt;
            entry.error = (e as Error).message;
            return { error: 'The tool did not answer.' };
          } finally {
            underWay.set(frame, (underWay.get(frame) ?? 1) - 1);
          }
        };
        const visit = `?visit=${++visits}`;
        await send('Page.navigate', { url: url + visit });
        await until('the chat page', () => onTop<boolean>(`location.search === ${JSON.stringify(visit)} && typeof window.__add === "function"`).catch(() => false), 60_000);
        const frames: Frame[] = [];
        return {
          frames,
          relayed,
          served: servedPage,
          onTop,
          async typingInChat() {
            await send('Page.bringToFront');
            const at = await onTop<{ x: number; y: number; focused: boolean }>(`(() => { let i = document.getElementById('chat'); if (!i) { i = document.createElement('input'); i.id = 'chat'; i.style.cssText = 'position:fixed;left:8px;bottom:8px;width:300px;height:24px;z-index:1'; document.body.appendChild(i); } i.focus(); const r = i.getBoundingClientRect(); return { x: r.left + 20, y: r.top + r.height / 2, focused: document.activeElement === i }; })()`);
            if (!at.focused) throw new Error('the chat\'s text field did not take the focus');
            await mouse(at.x, at.y);
          },
          requests: () => [...fetched, ...served.map((s) => `server ${s}`)],
          errors: () => [...errors],
          windows: () => opened.filter((o) => !ownTabs.has(o.id)).map((o) => o.url),
          async settle() {
            const rects = () => onTop<string>(`JSON.stringify([...document.querySelectorAll('iframe')].map((f) => { const r = f.getBoundingClientRect(); return [r.top + scrollY, r.height]; }))`);
            let last = await rects();
            let still = 0;
            await until('the frames to stop moving', async () => {
              await sleep(150);
              const now = await rects();
              still = now === last ? still + 1 : 0;
              last = now;
              return still >= 2;
            }, 15_000);
          },
          async draw(call, options = {}) {
            const cfg = { capabilities: options.capabilities ?? HOST_CAPABILITIES, context: hostContext({ theme: 'light', toolInfo: { id: frames.length + 1, tool: { name: call.tool, inputSchema: { type: 'object' } } }, ...said }), input: call.args, result: call.result, top: options.top ?? 0, cap: options.cap ?? null };
            const index = await onTop<number>(`window.__add(${JSON.stringify(cfg)})`);
            const frameId = await until(`the frame ${index}`, async () => {
              const tree = (await send('Page.getFrameTree')) as { frameTree: { childFrames?: { frame: { id: string } }[] } };
              const inTree = tree.frameTree.childFrames?.map((c) => c.frame.id).find((id) => !framesSeen.has(id));
              if (inTree !== undefined) return inTree;
              const targets = (await send('Target.getTargets')) as { targetInfos: { targetId: string; type: string; attached: boolean }[] };
              return targets.targetInfos.find((x) => x.type === 'iframe' && x.attached && !framesSeen.has(x.targetId))?.targetId;
            }, 60_000);
            framesSeen.add(frameId);
            await until(`the frame ${index} to run script`, () => contexts.get(frameId), 60_000);
            const inFrame = async <T>(expression: string): Promise<T> => {
              let r: Record<string, unknown> | undefined;
              // While the frame's first document gives way to its own, its context is gone for a moment: the evaluation waits for the new one.
              for (let tries = 0; r === undefined; tries++) {
                const ctx = await until(`the frame ${index} to run script`, () => contexts.get(frameId), 60_000);
                try {
                  r = await send('Runtime.evaluate', { expression, contextId: ctx.id, returnByValue: true, awaitPromise: true }, ctx.session);
                } catch (e) {
                  if (tries >= 20 || !/Cannot find context/.test((e as Error).message)) throw e;
                  if (contexts.get(frameId) === ctx) contexts.delete(frameId);
                  await sleep(100);
                }
              }
              if (r['exceptionDetails'] !== undefined) throw new Error(`the frame threw: ${JSON.stringify(r['exceptionDetails']).slice(0, 300)}`);
              return (r['result'] as { value: T }).value;
            };
            const text = () => inFrame<string>(TEXT);
            const log = () => onTop<Logged[]>(`window.__log(${index})`);
            // The point in the chat page's viewport of a point in the frame, after the chat page is scrolled to show it.
            const toPage = async (at: { x: number; y: number }): Promise<{ x: number; y: number }> => {
              return onTop<{ x: number; y: number }>(`(() => { const f = document.querySelectorAll('iframe')[${index}]; let r = f.getBoundingClientRect(); const y = r.top + ${at.y}; if (y < 20 || y > innerHeight - 20) { window.scrollBy(0, y - innerHeight / 2); r = f.getBoundingClientRect(); } return { x: r.left + ${at.x}, y: r.top + ${at.y} }; })()`);
            };
            /** Where the last `moveTo` of this frame pointed, and the frame's place then, for `pressHere` and `explain`. */
            let pointed: { label: string; inFrame: { x: number; y: number }; onPage: { x: number; y: number }; at: number; frame: string } | undefined;
            /** The frame's place in the chat page and the height it last asked for, as the chat page holds them. */
            const geometry = () =>
              onTop<{ left: number; top: number; bottom: number; height: number; asked: number | null; innerWidth: number; innerHeight: number; scrollY: number }>(
                `(() => { const rec = window.__frames[${index}]; const r = rec.el.getBoundingClientRect(); return { left: r.left, top: r.top, bottom: r.bottom, height: r.height, asked: typeof rec.asked === 'number' ? Math.min(rec.asked, rec.cap || 5000) : null, innerWidth, innerHeight, scrollY }; })()`,
              );
            const placeText = (g: Awaited<ReturnType<typeof geometry>>) => JSON.stringify({ top: Math.round(g.top), bottom: Math.round(g.bottom), asked: g.asked, innerHeight: g.innerHeight, scrollY: Math.round(g.scrollY) });
            /**
             * Where to press what `expression` finds in the frame, as a person
             * aims: the frame has the height it last asked for and its document
             * fits in it (so the frame will not grow and move what it shows),
             * the point is inside the chat's window after scrolling, and it is
             * the same twice in a row. Waits for that for at most `AIM_MS`;
             * then a point inside the window is taken as it is. Null when the
             * expression finds nothing; an error that says where the point was
             * when it never is inside the window. What the expression finds is
             * aimed at as a person aims (`person-view.ts`): an element a person
             * cannot see whole in the frame, or a point outside the frame's own
             * window, is waited for and then fails with words that say why.
             */
            const aim = async (expression: string, what: string): Promise<{ inFrame: { x: number; y: number }; onPage: { x: number; y: number }; place: string } | null> => {
              const end = Date.now() + AIM_MS;
              let last = '';
              for (;;) {
                const found = await inFrame<{ x: number; y: number } | { hidden: string } | null>(expression);
                if (found === null) return null;
                // Found where a person cannot see it whole: in a frame that is still taking its height that may change, so the aim waits.
                const why = hiddenWhy(found) ?? (await inFrame<string | null>(OUTSIDE(found as { x: number; y: number })));
                if (why !== undefined && why !== null) {
                  if (Date.now() >= end) throw new Error(`${what} in frame ${index}: ${why} (the frame ${placeText(await geometry())}): a person cannot press it`);
                  await sleep(150);
                  continue;
                }
                const at = found as { x: number; y: number };
                const onPage = await toPage(at);
                const g = await geometry();
                const fits = await inFrame<boolean>(FITS).catch(() => false);
                const given = g.asked === null || Math.abs(g.height - g.asked) < 1;
                const inside = onPage.x >= 0 && onPage.x < g.innerWidth && onPage.y >= 0 && onPage.y < g.innerHeight;
                // The chat draws things of its own over the conversation (its text field at the window's bottom): a point under one is not the frame's.
                const covered = inside ? await onTop<string | null>(COVER(index, onPage.x, onPage.y)) : null;
                const now = JSON.stringify([onPage, Math.round(g.top), Math.round(g.height)]);
                if (inside && covered === null && given && fits && now === last) return { inFrame: at, onPage, place: placeText(g) };
                if (Date.now() >= end) {
                  if (inside && covered === null) return { inFrame: at, onPage, place: placeText(g) };
                  const where = `${what} in frame ${index} is at ${JSON.stringify({ x: Math.round(onPage.x), y: Math.round(onPage.y) })} on the chat page`;
                  throw new Error(covered !== null ? `${where}, under ${covered} (the frame ${placeText(g)}): a person cannot press it there` : `${where}, outside its window of ${g.innerWidth}x${g.innerHeight} (the frame ${placeText(g)}, its document ${fits ? 'fits in it' : 'is taller than it'}): a person cannot press it there`);
                }
                // As a person scrolls the chat to bring a covered button into the clear: to the middle of the window.
                if (covered !== null) await onTop(`window.scrollBy(0, ${Math.round(onPage.y - g.innerHeight / 2)})`);
                last = now;
                await sleep(150);
              }
            };
            /** Fails, saying where, when a point of the chat page is outside its window or under something the chat draws over the frame. */
            const inWindow = async (p: { x: number; y: number }, what: string): Promise<void> => {
              const g = await geometry();
              const at = JSON.stringify({ x: Math.round(p.x), y: Math.round(p.y) });
              if (!(p.x >= 0 && p.x < g.innerWidth && p.y >= 0 && p.y < g.innerHeight)) throw new Error(`${what}: the mouse is at ${at} on the chat page, outside its window of ${g.innerWidth}x${g.innerHeight} (frame ${index} ${placeText(g)}): a person cannot press there`);
              const covered = await onTop<string | null>(COVER(index, p.x, p.y));
              if (covered !== null && !covered.endsWith('(outside the frame)')) throw new Error(`${what}: the mouse is at ${at} on the chat page, under ${covered} (frame ${index} ${placeText(g)}): a press there does not reach the frame`);
            };
            const frame: Frame = {
              index,
              text,
              waitText: (part, limitMs = 15_000) => until(`frame ${index} to show ${JSON.stringify(part)}`, async () => ((await text()).includes(part) ? text() : null), limitMs),
              async press(label) {
                const aimed = await until(`a button "${label}" in frame ${index}`, () => aim(FIND(label), `The button "${label}"`), 8000);
                await mouse(aimed.onPage.x, aimed.onPage.y);
              },
              async pressAt(expression) {
                const aimed = await aim(expression, 'The point to press');
                if (aimed === null) return false;
                await mouse(aimed.onPage.x, aimed.onPage.y);
                return true;
              },
              async type(t) {
                await send('Input.insertText', { text: t });
              },
              inFrame,
              log,
              fromPage: async () => (await log()).filter((l) => l.from === 'page').map((l) => l.msg),
              opened: () => onTop<string[]>(`window.__opened(${index})`),
              givenAt: () => onTop<number | null>(`window.__given(${index})`),
              state: () => inFrame<FrameState>(STATE),
              height: () => onTop<number>(`document.querySelectorAll('iframe')[${index}].getBoundingClientRect().height`),
              async capHeight(px) {
                await onTop(`window.__cap(${index}, ${px === null ? 'null' : Math.round(px)})`);
              },
              async moveTo(label) {
                const aimed = await aim(FIND(label), `The button "${label}"`);
                if (aimed === null) return false;
                pointed = { label, inFrame: aimed.inFrame, onPage: aimed.onPage, at: Date.now(), frame: aimed.place };
                await glide(aimed.onPage);
                return true;
              },
              async pressHere() {
                const p = mouseAt;
                await inWindow(p, `A press in frame ${index}`);
                if (pointed !== undefined && pointed.onPage.x === p.x && pointed.onPage.y === p.y) {
                  // The button the mouse was brought to is still what is drawn under it: the frame did not move it away since.
                  const g = await geometry();
                  const under = await inFrame<{ on: boolean; what: string }>(UNDER(p.x - g.left, p.y - g.top, pointed.label));
                  if (!under.on) {
                    throw new Error(`The button "${pointed.label}" in frame ${index} moved after the mouse reached it: the mouse is at ${JSON.stringify({ x: Math.round(p.x), y: Math.round(p.y) })} on the chat page, over ${under.what}; when it was aimed the frame was ${pointed.frame}, now ${placeText(g)}. A person does not press where the button was.`);
                  }
                }
                // What of the press reaches the frame's document, for `explain`.
                await inFrame(HEARD).catch(() => undefined);
                await onTop(HEARD).catch(() => undefined);
                await pressHere();
              },
              async pointAt(label) {
                const aimed = await until(`a button "${label}" in frame ${index}`, () => aim(FIND(label), `The button "${label}"`), 8000);
                return aimed.onPage;
              },
              input: (method, params) => send(method, params),
              markup: () => inFrame<string>(MARKUP),
              async explain(since) {
                const at = (t: number) => `${t - since}`;
                const out: string[] = [];
                out.push(`frame ${index} text: ${await text().catch((e: Error) => `(could not be read: ${e.message})`)}`);
                out.push(`frame ${index} in the chat page: ${await onTop<string>(`(() => { const f = document.querySelectorAll('iframe')[${index}]; const r = f.getBoundingClientRect(); return JSON.stringify({ top: Math.round(r.top), bottom: Math.round(r.bottom), innerHeight, scrollY, visibility: document.visibilityState }); })()`).catch((e: Error) => e.message)}`);
                out.push(`frame ${index} as its document sees itself: ${await inFrame<string>(SIGHT).catch((e: Error) => e.message)}`);
                out.push(`what the frame's document received of the last press: ${await inFrame<string>(`JSON.stringify(window.__heard || 'nothing was listened for')`).catch((e: Error) => e.message)}; the chat page: ${await onTop<string>(`JSON.stringify(window.__heard || 'nothing was listened for')`).catch((e: Error) => e.message)}`);
                if (pointed !== undefined) out.push(`the last move went to ${JSON.stringify(pointed.label)} at ${at(pointed.at)}: ${JSON.stringify(pointed.inFrame)} in the frame, ${JSON.stringify(pointed.onPage)} on the chat page, when the frame was ${pointed.frame}`);
                const place = await onTop<{ left: number; top: number; width: number; height: number }>(`(() => { const r = document.querySelectorAll('iframe')[${index}].getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height }; })()`).catch(() => undefined);
                if (place !== undefined) {
                  const fx = Math.round(mouseAt.x - place.left);
                  const fy = Math.round(mouseAt.y - place.top);
                  const inside = fx >= 0 && fy >= 0 && fx <= place.width && fy <= place.height;
                  out.push(`the mouse is at ${JSON.stringify(mouseAt)} on the chat page: ${inside ? `in the frame at ${JSON.stringify({ x: fx, y: fy })}, over ${await inFrame<string>(HIT(fx, fy)).catch((e: Error) => e.message)}` : `outside the frame, ${JSON.stringify({ x: fx, y: fy })} from its corner`}`);
                }
                const logged = await log().catch(() => [] as Logged[]);
                out.push(`frame ${index} messages (${logged.length}), ms from the mark:`);
                for (const l of logged) {
                  const m = l.msg;
                  const what = m.method ?? (m.error !== undefined ? 'error' : 'result');
                  const body = m.method === 'tools/call' ? JSON.stringify({ ...((m.params?.['arguments'] ?? {}) as Record<string, unknown>), key: undefined, handle: undefined }) : m.method === 'ui/notifications/tool-result' || m.method === 'ui/notifications/tool-input' ? '' : JSON.stringify(m.result ?? m.error ?? m.params ?? {});
                  out.push(`  ${at(l.at)} ${l.from} ${m.id !== undefined ? `#${m.id} ` : ''}${what} ${body.slice(0, 240)}`);
                }
                const calls = relayed.filter((r) => r.frame === index);
                out.push(`frame ${index} calls passed on (${calls.length}):`);
                for (const r of calls) {
                  const sc = r.result?.structuredContent ?? {};
                  const short = { state: sc['state'], newest: sc['newest'], refused: sc['refused'], message: sc['message'], epoch: typeof sc['epoch'] === 'string' ? (sc['epoch'] as string).slice(0, 8) : undefined, tree: (sc['tree'] as { revision?: number } | undefined)?.revision };
                  const answer = r.error !== undefined ? `error ${r.error}` : r.result !== undefined ? JSON.stringify(short) : 'no answer yet';
                  out.push(`  ${at(r.sentAt)} ${r.name} start=${String(r.args['start'] ?? false)} took ${r.ms} ms -> ${answer}`);
                }
                return out.join('\n');
              },
            };
            frames.push(frame);
            return frame;
          },
        };
      },
      async tab(address) {
        const created = await newTab('about:blank');
        ownTabs.add(created.id);
        const t = new WebSocket(created.webSocketDebuggerUrl);
        tabs.push(t);
        await new Promise<void>((resolve, reject) => {
          t.onopen = () => resolve();
          t.onerror = () => reject(new Error('could not reach the tab'));
        });
        let n = 1;
        const w = new Map<number, { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void }>();
        const choosers: { backendNodeId: number }[] = [];
        t.onmessage = (event) => {
          const m = JSON.parse(String(event.data)) as CdpMessage;
          if (m.id !== undefined) {
            const k = w.get(m.id);
            w.delete(m.id);
            if (m.error !== undefined) k?.reject(new Error(m.error.message));
            else k?.resolve(m.result ?? {});
          } else if (m.method === 'Page.fileChooserOpened') choosers.push(m.params as { backendNodeId: number });
        };
        const tsend = (method: string, params: Record<string, unknown> = {}) =>
          new Promise<Record<string, unknown>>((resolve, reject) => {
            const id = n++;
            w.set(id, { resolve, reject });
            t.send(JSON.stringify({ id, method, params }));
          });
        await tsend('Page.enable');
        await tsend('Emulation.setDeviceMetricsOverride', { width: 1000, height: 900, deviceScaleFactor: 1, mobile: false });
        await tsend('Page.bringToFront');
        await tsend('Page.navigate', { url: address });
        const inTab = async <T>(expression: string): Promise<T> => {
          const r = await tsend('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
          if (r['exceptionDetails'] !== undefined) throw new Error(`the tab threw: ${JSON.stringify(r['exceptionDetails']).slice(0, 300)}`);
          return (r['result'] as { value: T }).value;
        };
        const text = async () => String((await inTab<unknown>(TEXT).catch(() => '')) ?? '');
        let at = { x: 0, y: 0 };
        /** Why the last aim found its button where a person cannot press it. */
        let why: string | undefined;
        const moveTo = async (label: string): Promise<boolean> => {
          await tsend('Page.bringToFront');
          const found = await inTab<{ x: number; y: number } | { hidden: string } | null>(FIND(label));
          if (found === null) return false;
          why = hiddenWhy(found);
          if (why !== undefined) return false;
          const to = found as { x: number; y: number };
          for (let i = 1; i <= 8; i++) await tsend('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x + ((to.x - at.x) * i) / 8, y: at.y + ((to.y - at.y) * i) / 8, button: 'none', buttons: 0 });
          at = to;
          return true;
        };
        const pressHere = async (): Promise<void> => {
          await tsend('Input.dispatchMouseEvent', { type: 'mousePressed', x: at.x, y: at.y, button: 'left', buttons: 1, clickCount: 1 });
          await tsend('Input.dispatchMouseEvent', { type: 'mouseReleased', x: at.x, y: at.y, button: 'left', buttons: 0, clickCount: 1 });
        };
        return {
          url: address,
          text,
          inTab,
          moveTo,
          pressHere,
          async press(label) {
            why = undefined;
            await until(`a button "${label}" in the tab`, () => moveTo(label), 10_000).catch((e: Error) => {
              throw new Error(why === undefined ? e.message : `The button "${label}" in the tab: ${why}: a person cannot press it`);
            });
            await pressHere();
          },
          async chooseFile(label, path) {
            await tsend('Page.setInterceptFileChooserDialog', { enabled: true });
            const before = choosers.length;
            await until(`a button "${label}" in the tab`, () => moveTo(label), 10_000);
            await pressHere();
            const chooser = await until('the file chooser to open', () => choosers[before], 10_000);
            await tsend('DOM.setFileInputFiles', { files: [path], backendNodeId: chooser.backendNodeId });
          },
          waitText: (part, limitMs = 15_000) => until(`the tab to show ${JSON.stringify(part)}`, async () => ((await text()).includes(part) ? text() : null), limitMs),
          async close() {
            t.close();
            await fetch(`http://127.0.0.1:${cdpPort}/json/close/${created.id}`).catch(() => {});
            await send('Page.bringToFront').catch(() => {});
          },
        };
      },
      async backToChat() {
        await send('Page.bringToFront');
      },
    });
  } finally {
    for (const t of [ws, ...tabs]) {
      try {
        t?.close();
      } catch {
        // Already closed.
      }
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
