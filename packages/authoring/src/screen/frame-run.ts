/**
 * The screen as a whole: the bridge to the host, the chrome, and the app
 * started in the chrome's region. Everything takes its window, its
 * `startApp` and its clock as values, so tests drive it without a browser.
 */
import { addressFromToolResult, APP_NAME, createBridge, localAddress } from './bridge.ts';
import type { Bridge, HostContext, MessageTarget } from './bridge.ts';
import { createChrome } from './frame.ts';
import type { Chrome } from './frame.ts';
import { capFor, heightReporter } from './frame-height.ts';
import type { HeightReporter, ScreenClock } from './frame-height.ts';
import { createLines } from './frame-lines.ts';
import type { Lines } from './frame-lines.ts';
import type { RunningApp, ScreenData, ScreenMarker, StartApp } from './types.ts';
import { cannotStart, cleanText, COULD_NOT_OPEN, lineText, MAX_LINE, MAX_NAME, QUIET_CANCELLED, QUIET_ERROR, QUIET_NO_HOST, QUIET_NOTHING, TOO_LARGE, toolsDidNotAnswer } from './words.ts';

export interface ScreenOptions {
  window: Window;
  startApp: StartApp;
  clock: ScreenClock;
  /** The window that drew the page. Default: the window's parent, or none when the page is not in a frame. */
  parent?: MessageTarget | null;
}

export type ScreenState = 'waiting' | 'running' | 'quiet' | 'stopped';

export interface Screen {
  readonly state: ScreenState;
  readonly bridge: Bridge;
  readonly chrome: Chrome;
  readonly lines: Lines;
  /** The app, once started. */
  readonly app: RunningApp | undefined;
  /** Whether the app is resting now. */
  readonly paused: boolean;
}

function isPlain(v: unknown): v is Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v) as unknown;
  return proto === Object.prototype || proto === null;
}

/** The most characters the page accepts in the screen's data, written as JSON text. */
export const MAX_DATA_CHARS = 150_000;
/** The deepest the page accepts the screen's data to be nested. */
export const MAX_DATA_DEPTH = 64;

/**
 * Whether a value is JSON data within the page's bounds: `ok`, `large` when
 * its JSON text would be longer than `maxChars` or it is nested deeper than
 * `maxDepth`, or `invalid` when it is not JSON data (a value of another
 * kind, an object that is not plain). The walk counts the text as it goes
 * and stops at the first bound it passes; it never writes out the value,
 * so a value of any size, or one that holds itself, costs at most the bound.
 */
export function measureData(value: unknown, maxChars: number = MAX_DATA_CHARS, maxDepth: number = MAX_DATA_DEPTH): 'ok' | 'large' | 'invalid' {
  let chars = 0;
  const walk = (v: unknown, depth: number): 'ok' | 'large' | 'invalid' => {
    if (chars > maxChars) return 'large';
    if (v === null || v === true || v === false) {
      chars += v === false ? 5 : 4;
    } else if (typeof v === 'number') {
      chars += Number.isFinite(v) ? String(v).length : 4;
    } else if (typeof v === 'string') {
      // Each character takes at least one in the text; the exact count is taken only for a string that may fit.
      if (v.length + 2 > maxChars - chars) return 'large';
      chars += JSON.stringify(v).length;
    } else if (Array.isArray(v)) {
      if (depth >= maxDepth) return 'large';
      chars += 2 + Math.max(0, v.length - 1);
      for (let i = 0; i < v.length; i++) {
        if (chars > maxChars) return 'large';
        const r = walk(v[i] === undefined ? null : v[i], depth + 1);
        if (r !== 'ok') return r;
      }
    } else if (isPlain(v)) {
      if (depth >= maxDepth) return 'large';
      chars += 2;
      let first = true;
      for (const key of Object.keys(v)) {
        const item = v[key];
        if (item === undefined) continue;
        if (!first) chars += 1;
        first = false;
        const k = walk(key, depth + 1);
        if (k !== 'ok') return k;
        chars += 1;
        const r = walk(item, depth + 1);
        if (r !== 'ok') return r;
      }
    } else return 'invalid';
    return chars > maxChars ? 'large' : 'ok';
  };
  return walk(value, 0);
}

/** Whether a value is a marker a tool result carries in the place of data too large to carry. */
export function isScreenMarker(v: unknown): v is ScreenMarker {
  if (!isPlain(v) || v['oadScreen'] !== 1 || v['omitted'] !== 'too-large') return false;
  if (typeof v['app'] !== 'string' || v['app'].length === 0 || v['app'].length > 256) return false;
  if (v['address'] !== undefined && (typeof v['address'] !== 'string' || v['address'].length > 2048)) return false;
  return Object.keys(v).every((k) => k === 'oadScreen' || k === 'app' || k === 'omitted' || k === 'address');
}

/** Whether a value names a draft of the screen's (`oadScreen` and an `app` name), whatever else it holds. */
function namesApp(v: unknown): v is Record<string, unknown> & { app: string } {
  return isPlain(v) && v['oadScreen'] === 1 && typeof v['app'] === 'string' && v['app'].length > 0 && v['app'].length <= 256;
}

/** Whether a value is the screen's data, as a tool result carries it, and within the page's bounds (`measureData`). */
export function isScreenData(v: unknown): v is ScreenData {
  if (!isPlain(v) || v['oadScreen'] !== 1) return false;
  if (measureData(v) !== 'ok') return false;
  if (typeof v['app'] !== 'string' || v['app'].length === 0 || v['app'].length > 256) return false;
  if (!isPlain(v['definition'])) return false;
  if (v['version'] !== undefined && typeof v['version'] !== 'string') return false;
  if (v['address'] !== undefined && typeof v['address'] !== 'string') return false;
  return true;
}

/** The real clock of a window. */
export function windowClock(win: Window): ScreenClock {
  return {
    now: () => win.performance.now(),
    setTimeout: (fn, ms) => win.setTimeout(fn, ms),
    clearTimeout: (h) => win.clearTimeout(h as number),
    requestFrame: (fn) => {
      win.requestAnimationFrame(() => fn());
    },
  };
}

function defaultParent(win: Window): MessageTarget | null {
  try {
    const p = win.parent as unknown;
    if (p === null || p === undefined || p === win) return null;
    return p as MessageTarget;
  } catch {
    return null;
  }
}

/** Starts the screen in the window's document: speaks to the host and draws the first tool result it hears. */
export function runScreen(options: ScreenOptions): Screen {
  const { window: win, startApp, clock } = options;
  const doc = win.document;
  const parent = options.parent === undefined ? defaultParent(win) : options.parent;
  const chrome = createChrome(doc);
  const heights: HeightReporter = heightReporter({ clock, measure: () => chrome.height(), send: (h) => bridge.sizeChanged(h) });
  // No height goes out before the page has drawn something, the app or a quiet line: `heights.begin()` is called then.
  const measureSoon = (): void => heights.schedule();
  const lines = createLines(chrome.lines, clock, measureSoon);
  let state: ScreenState = 'waiting';
  let app: RunningApp | undefined;
  let starting: Promise<RunningApp | undefined> | undefined;
  let data: ScreenData | undefined;
  let colour: 'light' | 'dark' | undefined;
  let hidden = false;
  let outOfView = false;
  let paused = false;
  let opening = false;
  let switching = false;
  const cleanups: (() => void)[] = [];

  function quiet(text: string): void {
    if (state === 'stopped') return;
    state = 'quiet';
    lines.clear();
    chrome.quiet(text);
    heights.setEnabled(true);
    heights.begin();
  }

  function applyContext(ctx: HostContext): void {
    if (ctx.theme !== colour && ctx.theme !== undefined) {
      colour = ctx.theme;
      chrome.setColourMode(colour);
      app?.setMode(colour);
    }
    chrome.setInsets(ctx.safeAreaInsets);
    const cap = capFor(ctx.containerDimensions);
    chrome.setCap(cap);
    heights.setCap(cap);
    chrome.setExpandable((ctx.availableDisplayModes ?? []).includes('fullscreen'));
    if (ctx.displayMode !== undefined) setDisplay(ctx.displayMode === 'fullscreen' ? 'fullscreen' : 'inline');
    measureSoon();
  }

  function setDisplay(mode: 'inline' | 'fullscreen'): void {
    chrome.setDisplayMode(mode);
    heights.setEnabled(mode === 'inline' || chrome.isQuiet);
  }

  function updatePause(): void {
    if (app === undefined || state !== 'running') return;
    const want = hidden || outOfView;
    if (want === paused) return;
    paused = want;
    app.setPaused(want);
  }

  function watchSight(): void {
    const onVisibility = (): void => {
      hidden = doc.visibilityState === 'hidden';
      updatePause();
    };
    doc.addEventListener('visibilitychange', onVisibility);
    cleanups.push(() => doc.removeEventListener('visibilitychange', onVisibility));
    hidden = doc.visibilityState === 'hidden';
    const IO = (win as unknown as { IntersectionObserver?: typeof IntersectionObserver }).IntersectionObserver;
    if (typeof IO === 'function') {
      try {
        const io = new IO((entries) => {
          const last = entries[entries.length - 1];
          if (last === undefined) return;
          outOfView = !last.isIntersecting;
          updatePause();
        });
        io.observe(chrome.root);
        cleanups.push(() => io.disconnect());
      } catch {
        // Without the observer the app rests only when the page is hidden.
      }
    }
    updatePause();
  }

  function watchSize(): void {
    const RO = (win as unknown as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver;
    if (typeof RO !== 'function') return;
    try {
      const ro = new RO(() => measureSoon());
      ro.observe(chrome.root);
      cleanups.push(() => ro.disconnect());
    } catch {
      // Heights are then sent after each change the page makes itself.
    }
  }

  function shownName(): string {
    if (data !== undefined && APP_NAME.test(data.app)) return data.app;
    return cleanText(app?.name ?? '', MAX_NAME);
  }

  async function openPressed(): Promise<void> {
    if (opening || state !== 'running' || data === undefined) return;
    opening = true;
    chrome.setOpening(true);
    try {
      // The tools start the app and answer with its address; the data's own address, when it has one, is only for a chat
      // that cannot call the tools from the page.
      let address: string | undefined;
      let failed: string;
      if (bridge.capabilities.serverTools === true && APP_NAME.test(data.app)) {
        const answer = await bridge.openApp(data.app);
        address = answer.ok ? addressFromToolResult(answer.result) : undefined;
        // The tools answered, with an error or with no address of this computer; or no answer came at all.
        failed = answer.ok ? COULD_NOT_OPEN : toolsDidNotAnswer(shownName());
      } else {
        address = localAddress(data.address);
        failed = cannotStart(shownName());
      }
      if (state !== 'running') return;
      if (address === undefined) {
        lines.add(failed);
        return;
      }
      const opened = bridge.capabilities.openLinks ? await bridge.openLink(address) : false;
      if (!opened && state === 'running') {
        chrome.showAddress(address);
        measureSoon();
      }
    } finally {
      opening = false;
      if (state === 'running') chrome.setOpening(false);
    }
  }

  async function switchPressed(): Promise<void> {
    if (switching || state !== 'running') return;
    switching = true;
    chrome.setSwitching(true);
    try {
      const want = chrome.displayMode === 'fullscreen' ? 'inline' : 'fullscreen';
      const set = await bridge.requestDisplayMode(want);
      if (set !== undefined && state === 'running') setDisplay(set);
    } finally {
      switching = false;
      if (state === 'running') chrome.setSwitching(false);
    }
  }

  /**
   * Shows the strip and its button for an app the page does not run, with
   * `line` in the place of the app. Only the app's name and, when it is a
   * local address, the address are kept.
   */
  function showWithout(d: { app: string; address?: unknown }, line: string): void {
    const address = localAddress(d.address);
    data = { oadScreen: 1, app: d.app, definition: {}, ...(address === undefined ? {} : { address }) };
    state = 'running';
    const p = doc.createElement('p');
    p.className = 'oad-screen-quiet';
    p.textContent = cleanText(line, MAX_LINE);
    chrome.region.appendChild(p);
    chrome.showCaption(false);
    chrome.onOpen(() => void openPressed());
    chrome.onSwitch(() => void switchPressed());
    watchSize();
    heights.begin();
  }

  async function start(d: ScreenData): Promise<void> {
    data = d;
    const ctx = bridge.context;
    starting = startApp(chrome.region, d, {
      ...(colour !== undefined ? { mode: colour } : {}),
      ...(ctx.locale !== undefined ? { locale: ctx.locale } : {}),
      ...(ctx.timeZone !== undefined ? { timeZone: ctx.timeZone } : {}),
      say: (line) => {
        if (state === 'running' || state === 'waiting') lines.add(lineText(line));
      },
    }).catch(() => undefined);
    const started = await starting;
    if (state === 'stopped') return;
    if (started === undefined) {
      quiet(QUIET_NOTHING);
      return;
    }
    app = started;
    state = 'running';
    // The mode may have changed while the app was starting.
    if (colour !== undefined) app.setMode(colour);
    chrome.showCaption(app.sampled);
    chrome.onOpen(() => void openPressed());
    chrome.onSwitch(() => void switchPressed());
    watchSight();
    watchSize();
    heights.begin();
  }

  async function teardown(): Promise<void> {
    const was = state;
    state = 'stopped';
    lines.clear();
    heights.stop();
    for (const c of cleanups.splice(0)) {
      try {
        c();
      } catch {
        // Nothing to undo.
      }
    }
    const running = app ?? (was === 'waiting' && starting !== undefined ? await starting : undefined);
    if (running !== undefined) await running.stop().catch(() => {});
  }

  const bridge: Bridge = createBridge({
    window: win,
    parent,
    clock,
    handlers: {
      ready: (_caps, ctx) => applyContext(ctx),
      noHost: () => {
        quiet(QUIET_NO_HOST);
      },
      toolResult: (result) => {
        if (result['isError'] === true) {
          quiet(QUIET_ERROR);
          return;
        }
        const sc = result['structuredContent'];
        if (!isScreenData(sc)) {
          if (isScreenMarker(sc) || (namesApp(sc) && measureData(sc) === 'large')) showWithout(sc, TOO_LARGE);
          else quiet(QUIET_NOTHING);
          return;
        }
        void start(sc);
      },
      toolCancelled: () => quiet(QUIET_CANCELLED),
      contextChanged: (ctx) => {
        if (state !== 'stopped') applyContext(ctx);
      },
      teardown,
    },
  });

  return {
    get state() {
      return state;
    },
    bridge,
    chrome,
    lines,
    get app() {
      return app;
    },
    get paused() {
      return paused;
    },
  };
}
