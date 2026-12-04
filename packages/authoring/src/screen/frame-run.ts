/**
 * The screen as a whole: the bridge to the host, the chrome, and the app in
 * the chrome's region. Everything takes its window, its `startApp` and its
 * clock as values, so tests drive it without a browser.
 *
 * Which app the page shows is chosen once, when the tool result came. With
 * a handle in the result and a host that passes tool calls, the page paints
 * the app that runs on this computer (`live.ts`), when the first call is
 * answered as the tools answer. Otherwise, or when the host refuses that
 * call, fails it, or does not answer it within `FIRST_CALL_WAIT_MS`, the
 * page runs the preview from the data (`app.ts`), or, for a result that
 * holds no definition, says why there is nothing to show. The page never
 * goes from the app that runs to the preview after that.
 *
 * The page's key is in its own document, put there by the server that
 * served the page (`takePageKey`). It is read and its element removed
 * before anything else is drawn, and it is given to the bridge only. A page
 * whose document held no key of the right shape calls no tool.
 */
import { APP_NAME, createBridge, localAddress, PAGE_KEY, PAGE_KEY_NAME } from './bridge.ts';
import type { Bridge, HostContext, MessageTarget } from './bridge.ts';
import { createChrome } from './frame.ts';
import type { Chrome } from './frame.ts';
import { capFor, HEIGHT_CAP, heightReporter, ROOM_HEIGHT_CAP } from './frame-height.ts';
import { createRoom } from './frame-room.ts';
import type { Room } from './frame-room.ts';
import type { HeightReporter, ScreenClock } from './frame-height.ts';
import { createLines, MAX_SHOWN_MS, SHOWN_MS_PER_CHAR, shownMs } from './frame-lines.ts';
import type { Lines } from './frame-lines.ts';
import { startLive } from './live.ts';
import type { LiveApp, LiveOptions } from './live.ts';
import type { RunningApp, ScreenData, ScreenMarker, StartApp } from './types.ts';
import { cannotStart, cleanText, COULD_NOT_OPEN, downloadedWithout, downloadedWords, ifNotOpenLine, NOT_DOWNLOADED, lineText, MAX_LINE, MAX_NAME, notStartedLine, QUIET_CANCELLED, QUIET_ERROR, QUIET_NO_HOST, QUIET_NOTHING, TOO_LARGE, toolsDidNotAnswer } from './words.ts';
import { pageLanguages, pageZone, personLanguages } from './person-languages.ts';
import { languageChoices } from '@openappdefinition/web';
import type { LanguagesShown } from './types.ts';

export interface ScreenOptions {
  window: Window;
  startApp: StartApp;
  clock: ScreenClock;
  /** The window that drew the page. Default: the window's parent, or none when the page is not in a frame. */
  parent?: MessageTarget | null;
  /** Paints the app that runs on this computer. Default `startLive`. */
  startLive?: (options: LiveOptions) => Promise<LiveApp | undefined>;
}

export type ScreenState = 'waiting' | 'running' | 'quiet' | 'stopped';

export interface Screen {
  readonly state: ScreenState;
  readonly bridge: Bridge;
  readonly chrome: Chrome;
  readonly lines: Lines;
  /** The app, once started in the page as a preview. */
  readonly app: RunningApp | undefined;
  /** The app that runs on this computer, once painted. */
  readonly live: LiveApp | undefined;
  /** Whether the app is resting now. */
  readonly paused: boolean;
}

function isPlain(v: unknown): v is Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v) as unknown;
  return proto === Object.prototype || proto === null;
}

/** The shortest time the strip says whether the app's file was saved, before its caption comes back. */
export const SAID_MS = 5000;
/** How much longer the strip holds such a line for each of its characters, in milliseconds: the rule of the lines above it. */
export const SAID_MS_PER_CHAR = SHOWN_MS_PER_CHAR;
/** The longest time the strip holds such a line: that of the lines above it. */
export const MAX_SAID_MS = MAX_SHOWN_MS;

/**
 * How long the strip holds `line`: as long as it takes to read, by the rule
 * that times the lines above it (`shownMs`), at `SAID_MS_PER_CHAR` for each
 * character, never less than `SAID_MS` and never more than `MAX_SAID_MS`.
 */
export function saidMs(line: string): number {
  return shownMs(line, SAID_MS);
}
/** How long a save may take before the Download button says that the file is being put together, in milliseconds. */
export const GATHERING_MS = 400;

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

/** Whether a value is a marker a tool result carries in the place of the screen's data: too large to carry, or of a version that could not be started. */
export function isScreenMarker(v: unknown): v is ScreenMarker {
  if (!isPlain(v) || v['oadScreen'] !== 1 || (v['omitted'] !== 'too-large' && v['omitted'] !== 'not-started')) return false;
  if (typeof v['app'] !== 'string' || v['app'].length === 0 || v['app'].length > 256) return false;
  if (v['address'] !== undefined && (typeof v['address'] !== 'string' || v['address'].length > 2048)) return false;
  if (v['handle'] !== undefined && (typeof v['handle'] !== 'string' || v['handle'].length === 0 || v['handle'].length > 512)) return false;
  return Object.keys(v).every((k) => k === 'oadScreen' || k === 'app' || k === 'omitted' || k === 'address' || k === 'handle');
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

/**
 * The page's key from its document: the `content` of its one
 * `<meta name="oad-page-key">`, when that is a key of the right shape.
 * Every such element is removed, whatever it held, so that no element of
 * the document holds the key once the page has started.
 */
export function takePageKey(doc: Document): string | undefined {
  let found: Element[];
  try {
    found = [...doc.querySelectorAll(`meta[name="${PAGE_KEY_NAME}"]`)];
  } catch {
    return undefined;
  }
  const value = found.length === 1 ? found[0]!.getAttribute('content') : null;
  for (const e of found) e.remove();
  return value !== null && PAGE_KEY.test(value) ? value : undefined;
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
  const live = options.startLive ?? startLive;
  const doc = win.document;
  const parent = options.parent === undefined ? defaultParent(win) : options.parent;
  // Read before anything is drawn; from here on only the bridge holds it.
  const key = takePageKey(doc);
  const chrome = createChrome(doc);
  // A window the host has not given a size yet is not laid out: what it measures is no height, and none is sent. A frame
  // made as tall as that would never be seen, so the page would wait for good; it measures again once the window has its size.
  // The same holds for a page that measures as tall as nothing: once it has drawn, its strip always has a height.
  /** The cap of the page's height for the app alone, and while the host draws a dialog over it. */
  let inlineCap = HEIGHT_CAP;
  let roomCap = ROOM_HEIGHT_CAP;
  // While the host draws a dialog over the app, the height is the one the dialog needs (`frame-room.ts`).
  const measure = (): number => {
    const height = win.innerWidth === 0 ? 0 : room.open ? room.ask() : chrome.height();
    return height > 0 ? height : Number.NaN;
  };
  const heights: HeightReporter = heightReporter({ clock, measure, send: (h) => bridge.sizeChanged(h) });
  // No height goes out before the page has drawn something, the app or a quiet line: `heights.begin()` is called then.
  /**
   * The page around the app takes the app's ground, so that the frame is one ground from edge to edge in either mode;
   * while no app is drawn the page keeps its own. Read after the work already queued, so a change of mode the app's
   * shell applies in a moment is seen.
   */
  const paintGround = (): void => {
    queueMicrotask(() => {
      let color: string | undefined;
      try {
        const host = chrome.region.querySelector('.oad-host');
        const shell = (host?.shadowRoot ?? chrome.region).querySelector('.oad-shell');
        if (shell !== null && !chrome.region.hidden && !chrome.isQuiet) {
          const c = win.getComputedStyle(shell).backgroundColor;
          if (c !== '' && c !== 'transparent' && !/^rgba\(.*,\s*0\)$/.test(c)) color = c;
        }
      } catch {
        color = undefined;
      }
      chrome.setGround(color);
    });
  };
  const measureSoon = (): void => {
    chrome.fit();
    room.update();
    // While the host draws a dialog, the page may ask for more than an app alone is given, up to what the host allows.
    heights.setCap(room.open ? roomCap : inlineCap);
    heights.schedule();
    paintGround();
  };
  win.addEventListener('resize', measureSoon);
  const lines = createLines(chrome.lines, clock, measureSoon);
  let state: ScreenState = 'waiting';
  let app: RunningApp | undefined;
  let liveApp: LiveApp | undefined;
  let living: Promise<LiveApp | undefined> | undefined;
  let starting: Promise<RunningApp | undefined> | undefined;
  let data: ScreenData | undefined;
  let colour: 'light' | 'dark' | undefined;
  let hidden = false;
  let outOfView = false;
  let paused = false;
  let opening = false;
  let switching = false;
  let downloading = false;
  /** Counts what the strip was told to say, so that only the latest is taken back. */
  let sayings = 0;
  const cleanups: (() => void)[] = [];
  /** Fired at teardown: a page still waiting to be seen then makes no call. */
  const ending = new AbortController();
  cleanups.push(() => win.removeEventListener('resize', measureSoon));
  /** Counts what the strip was told for a dialog that has too little room, so that the room takes back only its own line. */
  let roomSaid = -1;
  const room: Room = createRoom({
    chrome,
    clock,
    changed: () => measureSoon(),
    say: (text) => {
      if (text !== undefined) {
        roomSaid = ++sayings;
        chrome.say(text);
      } else if (roomSaid === sayings) chrome.say(undefined);
    },
    expandable: () => chrome.expandable,
  });
  cleanups.push(() => room.stop());

  function quiet(text: string): void {
    if (state === 'stopped') return;
    state = 'quiet';
    lines.clear();
    chrome.quiet(text);
    paintGround();
    heights.setEnabled(true);
    heights.begin();
  }

  /** The display mode the host's context said when it was last applied. */
  let saidMode: HostContext['displayMode'];
  /** The locale the host's context said when the app of the page was started, or last given it. */
  let startedLocale: string | undefined;
  /** The time zone the host's context said when the app that runs on this computer was painted, or last given it. */
  let startedZone: string | undefined;

  /** The person's place for the app that runs on this computer: their languages, at most eight, and their time zone, the host's else the page's. */
  function livePlace(ctx: HostContext): { languages: string[]; zone: string | undefined } {
    return { languages: personLanguages(ctx.locale, pageLanguages(win)).slice(0, 8), zone: ctx.timeZone ?? pageZone() };
  }

  /** Gives the app that runs on this computer the person's place anew, when the host said another locale or time zone. */
  function followPlace(ctx: HostContext): void {
    if (liveApp === undefined || (ctx.locale === startedLocale && ctx.timeZone === startedZone)) return;
    startedLocale = ctx.locale;
    startedZone = ctx.timeZone;
    const place = livePlace(ctx);
    liveApp.setPlace(place.languages, place.zone);
  }

  /** The strip's entry of the app's languages, as the app now says them. */
  function showLanguages(shown: LanguagesShown | undefined): void {
    if (state === 'stopped') return;
    chrome.setLanguages(shown === undefined ? undefined : { choices: languageChoices(shown.languages), shown: shown.shown, chosen: shown.chosen });
    measureSoon();
  }

  function applyContext(ctx: HostContext): void {
    if (ctx.theme !== colour && ctx.theme !== undefined) {
      colour = ctx.theme;
      chrome.setColourMode(colour);
      app?.setMode(colour);
      liveApp?.setMode(colour);
    }
    // Another locale from the host: the app of the page is given the person's languages anew, and may show another of its languages.
    if (ctx.locale !== startedLocale && app !== undefined) {
      startedLocale = ctx.locale;
      app.setLanguages(personLanguages(ctx.locale, pageLanguages(win)));
    }
    followPlace(ctx);
    chrome.setInsets(ctx.safeAreaInsets);
    const cap = capFor(ctx.containerDimensions);
    chrome.setCap(cap);
    inlineCap = cap;
    roomCap = capFor(ctx.containerDimensions, ROOM_HEIGHT_CAP);
    heights.setCap(room.open ? roomCap : inlineCap);
    chrome.setExpandable((ctx.availableDisplayModes ?? []).includes('fullscreen'));
    // The context is the whole of what the host has said, so a mode it said before an answer to `Expand` or `Shrink`
    // is still in it after; only a mode the host says anew is applied.
    if (ctx.displayMode !== undefined && ctx.displayMode !== saidMode) setDisplay(ctx.displayMode === 'fullscreen' ? 'fullscreen' : 'inline');
    saidMode = ctx.displayMode;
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
      // The tools start the app and answer with its address; the data's own address, when it has one, is only for a page
      // that cannot call the tools.
      let address: string | undefined;
      let failed: string;
      if (bridge.canCall) {
        const answer = await bridge.openInBrowser();
        address = answer.ok ? answer.address : undefined;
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
      const asked = bridge.capabilities.openLinks;
      const opened = asked ? await bridge.openLink(address) : false;
      if (!opened && state === 'running') {
        chrome.showAddress(address);
        measureSoon();
      }
      // An address from an earlier result may be of an app that no longer runs there.
      if (asked && !bridge.canCall && state === 'running') lines.add(ifNotOpenLine(shownName()));
    } finally {
      opening = false;
      if (state === 'running') chrome.setOpening(false);
    }
  }

  /** A press of Download: one request to save per press of the person's own, and the strip says how it went. */
  async function downloadPressed(event: Event): Promise<void> {
    if (downloading || state !== 'running' || !bridge.canDownload || !bridge.allowDownload(event)) return;
    downloading = true;
    chrome.setDownloading(true);
    // Reading the app's pictures may take more than a moment: the button then says that the file is being put together, until it is.
    let gathered = false;
    clock.setTimeout(() => {
      if (downloading && !gathered && state === 'running') chrome.setDownloading(true, true);
    }, GATHERING_MS);
    let saved = false;
    try {
      saved = await bridge.download(() => {
        gathered = true;
        if (state === 'running') chrome.setDownloading(true);
      });
    } catch {
      saved = false;
    } finally {
      downloading = false;
      if (state === 'running') chrome.setDownloading(false);
    }
    if (state !== 'running') return;
    const said = ++sayings;
    const missing = bridge.missingPictures;
    const line = saved ? (missing > 0 ? downloadedWithout(missing) : downloadedWords(bridge.savedHolds, shownName())) : NOT_DOWNLOADED;
    chrome.say(line);
    measureSoon();
    // Each line stays as long as it takes to read; a later press in this frame says its own line and starts its own time.
    clock.setTimeout(() => {
      if (said !== sayings || state === 'stopped') return;
      chrome.say(undefined);
      measureSoon();
    }, saidMs(line));
  }

  /** The strip's buttons, once the page shows an app: Download only where the page can save the app's file. */
  function wireStrip(): void {
    chrome.onOpen(() => void openPressed());
    chrome.onSwitch(() => void switchPressed());
    chrome.onDownload((event) => void downloadPressed(event));
    chrome.setDownloadable(bridge.canDownload);
    // A language chosen from the strip: the tools move the app that runs on this computer to it; the app of the page is moved by the shell.
    chrome.onLanguage((language) => {
      if (state !== 'running') return;
      if (liveApp !== undefined) void liveApp.choose(language);
      else app?.choose?.(language);
    });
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
    if (state === 'stopped') return;
    const address = localAddress(d.address);
    data = { oadScreen: 1, app: d.app, definition: {}, ...(address === undefined ? {} : { address }) };
    state = 'running';
    const p = doc.createElement('p');
    p.className = 'oad-screen-quiet';
    p.textContent = cleanText(line, MAX_LINE);
    chrome.region.appendChild(p);
    chrome.showCaption(false);
    wireStrip();
    watchSize();
    heights.begin();
  }

  async function start(d: ScreenData): Promise<void> {
    data = d;
    const ctx = bridge.context;
    startedLocale = ctx.locale;
    starting = startApp(chrome.region, d, {
      ...(colour !== undefined ? { mode: colour } : {}),
      ...(ctx.locale !== undefined ? { locale: ctx.locale } : {}),
      // The person's languages: the locale the chat's host says, then the page's own.
      languages: personLanguages(ctx.locale, pageLanguages(win)),
      ...(ctx.timeZone !== undefined ? { timeZone: ctx.timeZone } : {}),
      say: (line) => {
        if (state === 'running' || state === 'waiting') lines.add(lineText(line));
      },
      // The pictures the app carries, by digest through the tools, where the page can call them.
      ...(bridge.canCall ? { pictures: { get: (digest: string) => bridge.carried.byDigest(digest) } } : {}),
      languagesShown: showLanguages,
      rooted: (root) => room.attach(root),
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
    wireStrip();
    watchSight();
    watchSize();
    heights.begin();
  }

  /**
   * Paints the app that runs on this computer, for data or a marker with a
   * handle; `instead` is what the page shows when that cannot be.
   */
  async function goLive(d: { app: string; definition?: unknown; address?: unknown }, instead: () => void): Promise<void> {
    const address = localAddress(d.address);
    data = { oadScreen: 1, app: d.app, definition: isPlain(d.definition) ? d.definition : {}, ...(address === undefined ? {} : { address }) };
    const ctx = bridge.context;
    heights.begin();
    startedLocale = ctx.locale;
    startedZone = ctx.timeZone;
    const place = livePlace(ctx);
    living = live({
      window: win,
      bridge,
      chrome,
      lines,
      clock,
      app: d.app,
      ...(isPlain(d.definition) ? { definition: d.definition } : {}),
      ...(colour !== undefined ? { mode: colour } : {}),
      ...(ctx.locale !== undefined ? { locale: ctx.locale } : {}),
      ...(ctx.timeZone !== undefined ? { timeZone: ctx.timeZone } : {}),
      // Where the person is, said to the tools for an app that carries languages of its own.
      languages: place.languages,
      ...(place.zone !== undefined ? { zone: place.zone } : {}),
      languagesShown: showLanguages,
      changed: measureSoon,
      rooted: (root) => room.attach(root),
      openInBrowser: () => void openPressed(),
      signal: ending.signal,
    }).catch(() => undefined);
    const started = await living;
    if (state === 'stopped') {
      await started?.stop();
      return;
    }
    if (started === undefined) {
      instead();
      return;
    }
    liveApp = started;
    state = 'running';
    if (colour !== undefined) started.setMode(colour);
    // A locale or time zone the host said while the first call was under way.
    followPlace(bridge.context);
    wireStrip();
    watchSize();
    heights.begin();
  }

  async function teardown(): Promise<void> {
    const was = state;
    state = 'stopped';
    ending.abort();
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
    const painted = liveApp ?? (was === 'waiting' && living !== undefined ? await living : undefined);
    if (painted !== undefined) await painted.stop().catch(() => {});
  }

  const bridge: Bridge = createBridge({
    window: win,
    parent,
    clock,
    ...(key === undefined ? {} : { key }),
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
        const canLive = bridge.canCall;
        if (!isScreenData(sc)) {
          if (isScreenMarker(sc) || (namesApp(sc) && measureData(sc) === 'large')) {
            const line = isScreenMarker(sc) && sc.omitted === 'not-started' ? notStartedLine(sc.app) : TOO_LARGE;
            if (canLive) void goLive({ app: sc.app, address: sc.address }, () => showWithout(sc, line));
            else showWithout(sc, line);
          } else quiet(QUIET_NOTHING);
          return;
        }
        if (canLive) void goLive(sc, () => void start(sc));
        else void start(sc);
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
    get live() {
      return liveApp;
    },
    get paused() {
      return paused;
    },
  };
}
