/**
 * The screen's side of its conversation with the host: JSON-RPC 2.0 over
 * `postMessage` with the parent window, as the MCP Apps extension
 * (`io.modelcontextprotocol/ui`) describes it. Written by hand, with no
 * dependency.
 *
 * What the page may send is a fixed list, and `send` is the one function that
 * posts anything: it refuses every other method, every other tool, and every
 * address it cannot prove local, whoever asks. The definition shown in the
 * page was written by a model that may have been misled, so nothing in the
 * page may speak to the model or to the tools except the one call to
 * `open_app` that the person's press on the page's own button makes.
 */

/** The version of the extension's protocol this page speaks. */
export const PROTOCOL_VERSION = '2026-01-26';

/** The one tool the page may call. */
export const OPEN_APP_TOOL = 'open_app';

/** A name the page may send to `open_app`: 1 to 64 lower-case letters, digits and hyphens. */
export const APP_NAME = /^[a-z0-9-]{1,64}$/;

/** Requests the page may send. */
export const PAGE_REQUESTS: readonly string[] = ['ui/initialize', 'ui/request-display-mode', 'ui/open-link', 'tools/call'];

/** Notifications the page may send. */
export const PAGE_NOTIFICATIONS: readonly string[] = ['ui/notifications/initialized', 'ui/notifications/size-changed'];

/** How long the page waits for the host to answer `ui/initialize`. */
export const HOST_WAIT_MS = 3000;
/** How long the page waits for the answer to a display mode request. */
export const DISPLAY_MODE_WAIT_MS = 10_000;
/** How long the page waits for the host to open a link (the host may ask the person first). */
export const OPEN_LINK_WAIT_MS = 120_000;
/** How long the page waits for the answer of `open_app`. Hosts cut such a call off after 60 seconds. */
export const TOOL_CALL_WAIT_MS = 65_000;
/** Most requests of the page waiting for an answer at once. */
export const MAX_PENDING = 8;
/** Most requests of the host the page owes an answer at once. */
export const MAX_OWED = 16;
/** Longest address the page opens or shows. */
export const MAX_ADDRESS = 2048;

/** The page's clock: a value, so that tests drive time themselves. */
export interface Clock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export type DisplayMode = 'inline' | 'fullscreen';

/** What the page uses of the host's capabilities. */
export interface HostCapabilities {
  openLinks: boolean;
  serverTools: boolean;
}

/** What the page keeps of the host's context: known members only, each checked. */
export interface HostContext {
  theme?: 'light' | 'dark';
  displayMode?: 'inline' | 'fullscreen' | 'pip';
  availableDisplayModes?: ('inline' | 'fullscreen' | 'pip')[];
  containerDimensions?: { width?: number; maxWidth?: number; height?: number; maxHeight?: number };
  locale?: string;
  timeZone?: string;
  safeAreaInsets?: { top: number; right: number; bottom: number; left: number };
}

/** What the page hears from the host. */
export interface BridgeHandlers {
  /** The host answered `ui/initialize`; the page told it it is ready. */
  ready(capabilities: HostCapabilities, context: HostContext): void;
  /** No host answered `ui/initialize` in time, or the answer could not be read. The bridge is closed. */
  noHost(): void;
  /** The first tool result of the page's life: the `CallToolResult`, unread. */
  toolResult(result: Record<string, unknown>): void;
  /** The tool call was cancelled before any result came. */
  toolCancelled(): void;
  /** The host's context changed; this is the whole context after the change. */
  contextChanged(context: HostContext): void;
  /** The host is about to remove the page. The answer goes out when this settles. */
  teardown(): Promise<void>;
}

/** Anything a message can be posted to. */
export interface MessageTarget {
  postMessage(message: unknown, targetOrigin: string): void;
}

export interface BridgeOptions {
  /** The page's window, where the host's messages arrive. */
  window: { addEventListener(type: 'message', fn: (event: MessageEvent) => void): void; removeEventListener(type: 'message', fn: (event: MessageEvent) => void): void };
  /** The window that drew the page, or null when the page is not in a frame. */
  parent: MessageTarget | null;
  clock: Clock;
  handlers: BridgeHandlers;
  /** The name and version the page gives the host. */
  appInfo?: { name: string; version: string };
}

export type BridgeState = 'starting' | 'ready' | 'no-host' | 'closed';

/** The answer to a request: its result, or that it failed or was not answered. */
export type Answer = { ok: true; result: Record<string, unknown> } | { ok: false };

export interface Bridge {
  readonly state: BridgeState;
  readonly capabilities: HostCapabilities;
  readonly context: HostContext;
  /**
   * The one function that posts a message to the host. It returns false, and
   * posts nothing, for anything outside the page's fixed list.
   */
  send(message: unknown): boolean;
  /** Asks the host for another display mode; gives the mode the host set. */
  requestDisplayMode(mode: DisplayMode): Promise<DisplayMode | undefined>;
  /** Asks the host to open a local address; true when the host says it did. */
  openLink(url: string): Promise<boolean>;
  /** Calls `open_app` with the app's name. */
  openApp(name: string): Promise<Answer>;
  /** Tells the host the page's height. */
  sizeChanged(height: number): boolean;
  /** Stops listening and sending. */
  close(): void;
}

type Plain = Record<string, unknown>;

function isPlain(v: unknown): v is Plain {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v) as unknown;
  return proto === Object.prototype || proto === null;
}

function hasOwn(o: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(o, key);
}

function validId(id: unknown): id is string | number {
  return (typeof id === 'string' && id.length <= 128) || (typeof id === 'number' && Number.isSafeInteger(id));
}

function validMethod(m: unknown): m is string {
  return typeof m === 'string' && m.length > 0 && m.length <= 128;
}

/**
 * The address as `URL` writes it when it is plain `http` on `127.0.0.1`,
 * `localhost` or `[::1]`, with a port and no credentials; otherwise undefined.
 */
export function localAddress(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_ADDRESS) return undefined;
  // The URL parser drops tabs, newlines and outer spaces silently: an address holding any is refused instead.
  if (/[\u0000- \u007f-\u009f]/u.test(value)) return undefined;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'http:') return undefined;
  if (url.username !== '' || url.password !== '') return undefined;
  if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost' && url.hostname !== '[::1]') return undefined;
  if (url.port === '') return undefined;
  if (url.href.length > MAX_ADDRESS) return undefined;
  return url.href;
}

/** The first address in `text` that passes `localAddress`. */
export function addressInText(text: unknown): string | undefined {
  if (typeof text !== 'string') return undefined;
  const pattern = /http:\/\/[^\s<>"'`]+/giu;
  let tries = 0;
  for (const m of text.slice(0, 20_000).matchAll(pattern)) {
    if (++tries > 50) break;
    const candidate = m[0].replace(/[.,;:!?)\]}]+$/u, '');
    const ok = localAddress(candidate);
    if (ok !== undefined) return ok;
  }
  return undefined;
}

/**
 * The address in the answer of `open_app`: its `structuredContent.address`
 * when that passes `localAddress`, failing that the first address in its
 * text that does. Undefined for an error result or one with no such address.
 */
export function addressFromToolResult(result: unknown): string | undefined {
  if (!isPlain(result) || result['isError'] === true) return undefined;
  const structured = result['structuredContent'];
  if (isPlain(structured)) {
    const a = localAddress(structured['address']);
    if (a !== undefined) return a;
  }
  const content = result['content'];
  if (!Array.isArray(content)) return undefined;
  for (const block of content.slice(0, 20)) {
    if (isPlain(block) && block['type'] === 'text') {
      const a = addressInText(block['text']);
      if (a !== undefined) return a;
    }
  }
  return undefined;
}

function finite(v: unknown, min = 0, max = 100_000): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
}

const MODES = ['inline', 'fullscreen', 'pip'] as const;
type AnyMode = (typeof MODES)[number];
function isMode(v: unknown): v is AnyMode {
  return typeof v === 'string' && (MODES as readonly string[]).includes(v);
}

/** The known members of a host context, each checked; anything else is dropped. */
export function readContext(raw: unknown): HostContext {
  const out: HostContext = {};
  if (!isPlain(raw)) return out;
  if (raw['theme'] === 'light' || raw['theme'] === 'dark') out.theme = raw['theme'];
  if (isMode(raw['displayMode'])) out.displayMode = raw['displayMode'];
  const modes = raw['availableDisplayModes'];
  if (Array.isArray(modes) && modes.length <= 8) out.availableDisplayModes = [...new Set(modes.filter(isMode))];
  const dims = raw['containerDimensions'];
  if (isPlain(dims)) {
    const d: NonNullable<HostContext['containerDimensions']> = {};
    for (const k of ['width', 'maxWidth', 'height', 'maxHeight'] as const) if (finite(dims[k])) d[k] = dims[k];
    out.containerDimensions = d;
  }
  if (typeof raw['locale'] === 'string' && /^[A-Za-z0-9-]{1,64}$/u.test(raw['locale'])) out.locale = raw['locale'];
  if (typeof raw['timeZone'] === 'string' && /^[A-Za-z0-9_+\-/]{1,64}$/u.test(raw['timeZone'])) out.timeZone = raw['timeZone'];
  const insets = raw['safeAreaInsets'];
  if (isPlain(insets) && finite(insets['top'], 0, 500) && finite(insets['right'], 0, 500) && finite(insets['bottom'], 0, 500) && finite(insets['left'], 0, 500)) {
    out.safeAreaInsets = { top: insets['top'], right: insets['right'], bottom: insets['bottom'], left: insets['left'] };
  }
  return out;
}

function readCapabilities(raw: unknown): HostCapabilities {
  const caps = isPlain(raw) ? raw : {};
  return { openLinks: isPlain(caps['openLinks']), serverTools: isPlain(caps['serverTools']) };
}

interface Pending {
  method: string;
  timer: unknown;
  done(answer: Answer): void;
}

/** Starts the conversation with the host: sends `ui/initialize` at once. */
export function createBridge(options: BridgeOptions): Bridge {
  const { window: win, parent, clock, handlers } = options;
  const appInfo = options.appInfo ?? { name: 'oad-screen', version: '0.2.0' };
  let state: BridgeState = 'starting';
  let capabilities: HostCapabilities = { openLinks: false, serverTools: false };
  let context: HostContext = {};
  let nextId = 1;
  let initializeSent = false;
  let initializedSent = false;
  let resultSeen = false;
  let tearingDown = false;
  const pending = new Map<number, Pending>();
  const owed = new Set<string | number>();
  const teardownIds: (string | number)[] = [];

  // Every rule of what may leave the page is here, and only here.
  function allowed(message: unknown): boolean {
    if (state === 'closed' || state === 'no-host' || parent === null) return false;
    if (!isPlain(message) || message['jsonrpc'] !== '2.0') return false;
    const keys = Object.keys(message);
    if (!hasOwn(message, 'method')) {
      // An answer: only to a request of the host that is still owed, with a result or an error.
      const id = message['id'];
      if (!validId(id) || !owed.has(id)) return false;
      const hasResult = hasOwn(message, 'result');
      const hasError = hasOwn(message, 'error');
      if (hasResult === hasError) return false;
      if (hasResult && !isPlain(message['result'])) return false;
      if (hasError) {
        const e = message['error'];
        if (!isPlain(e) || typeof e['code'] !== 'number' || typeof e['message'] !== 'string') return false;
      }
      return keys.every((k) => k === 'jsonrpc' || k === 'id' || k === 'result' || k === 'error');
    }
    const method = message['method'];
    const params = message['params'];
    if (typeof method !== 'string') return false;
    if (!keys.every((k) => k === 'jsonrpc' || k === 'id' || k === 'method' || k === 'params')) return false;
    if (params !== undefined && !isPlain(params)) return false;
    const isRequest = hasOwn(message, 'id');
    if (isRequest) {
      if (!PAGE_REQUESTS.includes(method)) return false;
      if (typeof message['id'] !== 'number' || !pending.has(message['id'])) return false;
    } else if (!PAGE_NOTIFICATIONS.includes(method)) return false;
    const p = params ?? {};
    switch (method) {
      case 'ui/initialize':
        return !initializeSent && state === 'starting';
      case 'ui/notifications/initialized':
        return !initializedSent && state === 'ready';
      case 'ui/notifications/size-changed':
        return state === 'ready' && Object.keys(p).every((k) => k === 'height' || k === 'width') && finite(p['height'], 0, 1_000_000) && (p['width'] === undefined || finite(p['width'], 0, 1_000_000));
      case 'ui/request-display-mode':
        return state === 'ready' && Object.keys(p).length === 1 && (p['mode'] === 'inline' || p['mode'] === 'fullscreen');
      case 'ui/open-link':
        return state === 'ready' && capabilities.openLinks && Object.keys(p).length === 1 && localAddress(p['url']) === p['url'];
      case 'tools/call': {
        if (state !== 'ready' || !capabilities.serverTools) return false;
        if (Object.keys(p).length !== 2 || p['name'] !== OPEN_APP_TOOL) return false;
        const args = p['arguments'];
        return isPlain(args) && Object.keys(args).length === 1 && typeof args['name'] === 'string' && APP_NAME.test(args['name']);
      }
      default:
        return false;
    }
  }

  function send(message: unknown): boolean {
    if (!allowed(message)) return false;
    try {
      parent!.postMessage(message, '*');
    } catch {
      return false;
    }
    const m = message as Plain;
    if (m['method'] === 'ui/initialize') initializeSent = true;
    if (m['method'] === 'ui/notifications/initialized') initializedSent = true;
    if (!hasOwn(m, 'method')) owed.delete(m['id'] as string | number);
    return true;
  }

  function request(method: string, params: Plain, waitMs: number): Promise<Answer> {
    return new Promise((resolve) => {
      if (pending.size >= MAX_PENDING) {
        resolve({ ok: false });
        return;
      }
      const id = nextId++;
      const entry: Pending = {
        method,
        timer: undefined,
        done: (answer) => {
          if (!pending.has(id)) return;
          pending.delete(id);
          clock.clearTimeout(entry.timer);
          resolve(answer);
        },
      };
      pending.set(id, entry);
      entry.timer = clock.setTimeout(() => entry.done({ ok: false }), waitMs);
      if (!send({ jsonrpc: '2.0', id, method, params })) entry.done({ ok: false });
    });
  }

  function answer(id: string | number, result: Plain): void {
    send({ jsonrpc: '2.0', id, result });
  }

  function owe(id: string | number): boolean {
    if (owed.has(id) || owed.size >= MAX_OWED) return false;
    owed.add(id);
    return true;
  }

  function onResponse(msg: Plain): void {
    const id = msg['id'];
    if (typeof id !== 'number') return;
    const p = pending.get(id);
    if (p === undefined) return;
    if (hasOwn(msg, 'error')) p.done({ ok: false });
    else if (isPlain(msg['result'])) p.done({ ok: true, result: msg['result'] });
    else p.done({ ok: false });
  }

  function onRequest(id: string | number, method: string): void {
    if (state !== 'ready') return;
    if (!owe(id)) return;
    if (method === 'ping') {
      answer(id, {});
      return;
    }
    if (method === 'ui/resource-teardown') {
      teardownIds.push(id);
      if (tearingDown) return;
      tearingDown = true;
      let finished: Promise<void>;
      try {
        finished = Promise.resolve(handlers.teardown());
      } catch {
        finished = Promise.resolve();
      }
      void finished
        .catch(() => {})
        .then(() => {
          for (const t of teardownIds.splice(0)) answer(t, {});
          close();
        });
      return;
    }
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } });
  }

  function onNotification(method: string, params: unknown): void {
    if (state !== 'ready' || tearingDown) return;
    switch (method) {
      case 'ui/notifications/tool-result':
        if (resultSeen || !isPlain(params)) return;
        resultSeen = true;
        handlers.toolResult(params);
        return;
      case 'ui/notifications/tool-cancelled':
        if (resultSeen) return;
        resultSeen = true;
        handlers.toolCancelled();
        return;
      case 'ui/notifications/host-context-changed': {
        if (!isPlain(params)) return;
        const change = readContext(params);
        if (Object.keys(change).length === 0) return;
        context = { ...context, ...change };
        handlers.contextChanged(context);
        return;
      }
      default:
        // Tool input, whole or partial, and anything unknown: the page draws only what the server answered.
        return;
    }
  }

  function onMessage(event: MessageEvent): void {
    if (state === 'closed' || state === 'no-host' || parent === null) return;
    if (event.source !== (parent as unknown)) return;
    const msg = event.data as unknown;
    if (!isPlain(msg) || msg['jsonrpc'] !== '2.0') return;
    const hasMethod = hasOwn(msg, 'method');
    const hasId = hasOwn(msg, 'id');
    try {
      if (!hasMethod) {
        if (hasId && validId(msg['id']) && (hasOwn(msg, 'result') || hasOwn(msg, 'error'))) onResponse(msg);
        return;
      }
      const method = msg['method'];
      if (!validMethod(method)) return;
      if (msg['params'] !== undefined && !isPlain(msg['params'])) return;
      if (hasId) {
        if (validId(msg['id'])) onRequest(msg['id'], method);
        return;
      }
      onNotification(method, msg['params']);
    } catch {
      // A handler that throws must not stop the page from hearing the next message.
    }
  }

  function close(): void {
    if (state === 'closed') return;
    if (state !== 'no-host') state = 'closed';
    win.removeEventListener('message', onMessage);
    for (const p of [...pending.values()]) p.done({ ok: false });
    owed.clear();
  }

  function giveUp(): void {
    if (state !== 'starting') return;
    close();
    state = 'no-host';
    handlers.noHost();
  }

  win.addEventListener('message', onMessage);
  if (parent === null) {
    // Not in a frame: nobody to talk to. Said on the next turn, so the caller has the bridge first.
    clock.setTimeout(giveUp, 0);
  } else {
    void request('ui/initialize', { appInfo: { name: appInfo.name, version: appInfo.version }, appCapabilities: { availableDisplayModes: ['inline', 'fullscreen'] }, protocolVersion: PROTOCOL_VERSION }, HOST_WAIT_MS).then((a) => {
      if (state !== 'starting') return;
      if (!a.ok || typeof a.result['protocolVersion'] !== 'string' || !isPlain(a.result['hostCapabilities']) || !isPlain(a.result['hostContext'])) {
        giveUp();
        return;
      }
      capabilities = readCapabilities(a.result['hostCapabilities']);
      context = readContext(a.result['hostContext']);
      state = 'ready';
      send({ jsonrpc: '2.0', method: 'ui/notifications/initialized', params: {} });
      handlers.ready(capabilities, context);
    });
  }

  return {
    get state() {
      return state;
    },
    get capabilities() {
      return capabilities;
    },
    get context() {
      return context;
    },
    send,
    async requestDisplayMode(mode) {
      const a = await request('ui/request-display-mode', { mode }, DISPLAY_MODE_WAIT_MS);
      if (!a.ok) return undefined;
      const set = a.result['mode'];
      return set === 'inline' || set === 'fullscreen' ? set : undefined;
    },
    async openLink(url) {
      const local = localAddress(url);
      if (local === undefined || !capabilities.openLinks) return false;
      const a = await request('ui/open-link', { url: local }, OPEN_LINK_WAIT_MS);
      return a.ok && a.result['isError'] !== true;
    },
    async openApp(name) {
      if (!APP_NAME.test(name)) return { ok: false };
      return request('tools/call', { name: OPEN_APP_TOOL, arguments: { name } }, TOOL_CALL_WAIT_MS);
    },
    sizeChanged(height) {
      return send({ jsonrpc: '2.0', method: 'ui/notifications/size-changed', params: { height } });
    },
    close,
  };
}
