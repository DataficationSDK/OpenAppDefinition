/**
 * The app's notifications as the shell shows them, in the host layer, where
 * the app cannot draw.
 *
 * - A notice at the top of the page on the trailing side (across the top on
 *   a narrow window), below what it must not cover where that is at the top,
 *   such as App info: the app's icon and name as the sender, the title, the
 *   beginning of the body, the time, `Open` when it names a view, and a way
 *   to dismiss it. The title and the body are the app's words: cleaned and
 *   cut, set in plain text inside the app's own quiet frame, never as markup
 *   or a link. A notification an agent's work sent says that an agent
 *   acting for the person started it.
 * - At most three notices show at once, the newest on top; beyond them one
 *   line says how many more there are and opens the list in App info.
 *   Further notifications go to the list only.
 * - A notice leaves by itself once it has been in view for `stayMs` (ten
 *   seconds) with neither the pointer nor the focus on it; only then does
 *   it count as seen. While the page is hidden, or a host dialog is open, it
 *   waits, and its time starts again once it is in view. A notice is
 *   announced politely to assistive technology and never takes the focus.
 * - While the page is hidden and the browser's own notifications are
 *   allowed for it, a notification is also shown through the browser, at
 *   most one in `browserGapMs` (ten seconds), the rest folded into one that
 *   says how many. Pressing it brings the page to the front. The page never
 *   asks the browser for that permission by itself: the Notifications part
 *   of App info has the one control that does (`notificationsPart`).
 */
import { displayText, elements, exactString } from './dom.ts';
import { ordered } from './text-order.ts';
import type { Elements } from './dom.ts';
import { iconElement } from './controls/icons.ts';
import type { HostRoot } from './root.ts';
import { NOTIFICATION_WORDS, quotedName, timeWords } from './words.ts';

/** One notification as a page is told of it. */
export interface NoticeEntry {
  id: string;
  /** When it was sent: an ISO 8601 date and time. */
  at: string;
  /** The app's title. */
  title: string;
  /** The beginning of the app's body. */
  body?: string;
  /** Whether it names a view, which `Open` shows. */
  opens: boolean;
  /** The agent whose work sent it. */
  agent?: { id: string; name?: string } | null;
  /** For one sent on another person's behalf: that person's name. */
  from?: string;
  /** Whether the person has not seen it yet. */
  new?: boolean;
}

/** The person's notifications, as the list in App info reads them. */
export interface NoticePage {
  items: readonly NoticeEntry[];
  unseen?: number;
}

/** Where the person's notifications are kept: the host, reached through the page's own address. */
export interface NotificationSource {
  /** The person's notifications, newest first. */
  list(): Promise<NoticePage>;
  /** Shows the view a notification names, in this page. Resolves whether it did. */
  open(id: string): Promise<boolean>;
  /** The person dismissed a notice: it counts as seen. */
  dismiss(id: string): void | Promise<void>;
  /** These were in view, on a visible page, for a notice's whole time, or listed while the list was in view. */
  seen(ids: string[]): void | Promise<void>;
  /** Forgets every notification of the person. Resolves whether it did. */
  clear(): Promise<boolean>;
}

/** The browser's own notifications, as the page uses them. */
export interface BrowserNotifications {
  /** `granted`, `denied` or `default`. */
  permission(): string;
  /** Asks the browser; only ever from the person's press. */
  request(): Promise<string>;
  /** Shows one notification; `pressed` is called when the person presses it. */
  show(title: string, body: string, pressed: () => void): void;
}

export interface NoticeOptions {
  source?: NotificationSource;
  /** The app's name and icon as the shell shows them now, and the language it is shown in when one is known. */
  identity(): { name: string; icon: string | null; language?: string | null };
  /** Opens the list in App info. */
  openList(): void;
  /** How long a notice stays in view before it leaves by itself. Default 10000 ms. */
  stayMs?: number;
  /** The shortest time between two of the browser's own notifications from this page. Default 10000 ms. */
  browserGapMs?: number;
  /** The browser's own notifications; `null` where the page cannot use them. Default: the page's own, where it can. */
  browser?: BrowserNotifications | null;
  /** Whether the page is hidden. Default: `document.visibilityState`. */
  hidden?: () => boolean;
  /** The clock of the notices' times. Default `Date.now`, `setTimeout` and `clearTimeout`. */
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  /**
   * What the notices must not cover, such as the App info button: when one
   * of them is in view across the notices' width and above their foot, the
   * notices start below it. Looked at as notices appear and as the window
   * changes size, never while the page scrolls.
   */
  keepClear?: () => readonly (Element | null | undefined)[];
}

export interface Notices {
  /** Shows notifications the host sent (`added`, newest first), with how many more it did not send. */
  add(added: unknown, more?: unknown): void;
  /** Takes down the notices of these ids: they were seen, here or on another page. */
  drop(ids: unknown): void;
  /** Takes down every notice: the person cleared them. */
  clear(): void;
  /** The notices shown now, newest first, by id. */
  shown(): string[];
  /** The browser's own notifications, where this page can use them. */
  readonly browser: BrowserNotifications | null;
  dispose(): void;
}

/** Most notices shown at once. */
export const MAX_NOTICES = 3;
/** The longest title a notice or a row of the list shows. */
const TITLE_CHARS = 120;
/** The longest beginning of a body a notice or a row of the list shows. */
const BODY_CHARS = 180;

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** The app's words on one line, cleaned and cut. */
function oneLine(value: unknown, max: number): string {
  return displayText(String(value ?? '').replace(/\s+/g, ' ').trim(), max).text;
}

/** Notifications as a host message carries them: anything that does not fit is left out. */
export function noticeEntries(raw: unknown): NoticeEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: NoticeEntry[] = [];
  for (const v of raw.slice(0, 200)) {
    if (!isObject(v) || typeof v['id'] !== 'string' || v['id'] === '' || v['id'].length > 256 || typeof v['title'] !== 'string') continue;
    const agent = isObject(v['agent']) && typeof v['agent']['id'] === 'string' ? { id: v['agent']['id'], ...(typeof v['agent']['name'] === 'string' ? { name: v['agent']['name'] } : {}) } : null;
    out.push({
      id: v['id'],
      at: typeof v['at'] === 'string' ? v['at'] : '',
      title: v['title'],
      ...(typeof v['body'] === 'string' ? { body: v['body'] } : {}),
      opens: v['opens'] === true,
      agent,
      ...(typeof v['from'] === 'string' ? { from: v['from'] } : {}),
      new: v['new'] !== false,
    });
  }
  return out;
}

/** A time as a person reads it beside a notification: the hour and minute today, the day otherwise. */
export function noticeTime(at: string, now: Date = new Date()): string {
  const d = new Date(at);
  if (!Number.isFinite(d.getTime())) return oneLine(at, 40);
  try {
    const sameDay = d.toDateString() === now.toDateString();
    return sameDay ? d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) });
  } catch {
    return timeWords(at);
  }
}

/** The page's own browser notifications, where the browser has the interface and treats the connection as secure; null otherwise. */
export function pageBrowserNotifications(win: (Window & typeof globalThis) | null | undefined): BrowserNotifications | null {
  const N = (win as { Notification?: unknown } | null | undefined)?.Notification as
    | (((new (title: string, options?: { body?: string }) => { onclick: (() => void) | null; close(): void }) & { permission: string; requestPermission(): Promise<string> }))
    | undefined;
  if (typeof N !== 'function' || win?.isSecureContext !== true || typeof N.requestPermission !== 'function') return null;
  return {
    permission: () => String(N.permission),
    request: async () => String(await N.requestPermission()),
    show(title, body, pressed) {
      try {
        const n = new N(title, { body });
        n.onclick = () => {
          try {
            win.focus();
          } catch {
            // Bringing the page to the front is the browser's to allow.
          }
          n.close();
          pressed();
        };
      } catch {
        // A browser that refuses to show one shows none.
      }
    },
  };
}

/** The parts of one notification as the host shows them: the app's words in their frame, and the host's notes about who started it. */
function noticeParts(e: Elements, n: NoticeEntry, lang?: string | null): { words: HTMLElement; notes: HTMLElement[] } {
  const { h } = e;
  const title = oneLine(n.title, TITLE_CHARS);
  const body = n.body === undefined ? '' : oneLine(n.body, BODY_CHARS);
  // The app's words: plain text in the app's quiet frame, so that they cannot read as the host's.
  const words = h('div', { class: 'oad-toast-words', attrs: { 'data-source': 'app' } }, h('p', { class: 'oad-toast-title' }, ordered(e, title, undefined, lang)), body === '' ? null : h('p', { class: 'oad-toast-body' }, ordered(e, body, undefined, lang)));
  const notes: HTMLElement[] = [];
  // Put into a sentence of the host as a string: no direction marks.
  const from = typeof n.from === 'string' && n.from.trim() !== '' ? exactString(n.from.replace(/\s+/g, ' ').trim(), 80) : null;
  if (from !== null) notes.push(h('p', { class: 'oad-toast-note', attrs: { 'data-note': 'from' } }, NOTIFICATION_WORDS.sentBy(from)));
  if (n.agent !== null && n.agent !== undefined) {
    const who = typeof n.agent.name === 'string' && n.agent.name.trim() !== '' ? n.agent.name : n.agent.id;
    notes.push(h('p', { class: 'oad-toast-note', attrs: { 'data-note': 'agent' } }, NOTIFICATION_WORDS.agent(from, oneLine(who, 80))));
  }
  return { words, notes };
}

interface Shown {
  entry: NoticeEntry;
  el: HTMLElement;
  /** The pointer is on it. */
  pointer: boolean;
  /** The focus is in it. */
  focus: boolean;
  timer?: unknown;
}

/** Tells the host something; a failure to reach it changes nothing on the page. */
function tell(fn: () => unknown): void {
  try {
    void Promise.resolve(fn()).catch(() => undefined);
  } catch {
    // Nothing more to do.
  }
}

/** Creates the notices of a page, drawn in the host layer of `root`. */
export function createNotices(root: HostRoot, options: NoticeOptions): Notices {
  const doc = root.document;
  const win = doc.defaultView as (Window & typeof globalThis) | null;
  const e = elements(doc);
  const { h } = e;
  const stayMs = options.stayMs ?? 10_000;
  const gapMs = options.browserGapMs ?? 10_000;
  const now = options.now ?? (() => Date.now());
  // The page's own timers, which end with the page.
  const setTimer = options.setTimer ?? ((fn: () => void, ms: number) => (win ?? globalThis).setTimeout(fn, ms));
  const clearTimer = options.clearTimer ?? ((handle: unknown) => (win ?? globalThis).clearTimeout(handle as ReturnType<typeof setTimeout>));
  const hidden = options.hidden ?? (() => doc.visibilityState === 'hidden');
  const browser = options.browser !== undefined ? options.browser : pageBrowserNotifications(win);

  const live = h('div', { class: 'oad-visually-hidden', attrs: { role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' } });
  const list = h('div', { class: 'oad-toasts-list' });
  const more = h('button', { class: 'oad-toasts-more', attrs: { type: 'button', 'data-action': 'more-notifications', hidden: true } }) as HTMLButtonElement;
  const box = h('section', { class: 'oad-toasts', attrs: { 'aria-label': NOTIFICATION_WORDS.region, hidden: true } }, list, more);
  root.layer.append(box, live);

  let shown: Shown[] = [];
  /** Notifications beyond the notices shown, which only the list holds. */
  let beyond = 0;
  let disposed = false;

  /** Starts the notices below what they must not cover, where it would be under them. */
  const keepClear = (): void => {
    box.style.removeProperty('top');
    if (box.hidden || options.keepClear === undefined) return;
    let list: readonly (Element | null | undefined)[];
    try {
      list = options.keepClear();
    } catch {
      return;
    }
    const at = box.getBoundingClientRect();
    if (at.width === 0 && at.height === 0) return;
    let top = at.top;
    for (const el of list) {
      if (el === null || el === undefined || !el.isConnected) continue;
      // Looked at again when it changes size, as it does when the frame takes another form.
      if (!watched.has(el)) {
        watched.add(el);
        sizes?.observe(el);
      }
      const r = el.getBoundingClientRect();
      if ((r.width === 0 && r.height === 0) || r.bottom <= 0) continue;
      if (r.right <= at.left || r.left >= at.right || r.top >= at.bottom) continue;
      top = Math.max(top, r.bottom + 8);
    }
    if (top > at.top) box.style.setProperty('top', `${Math.round(top)}px`);
  };
  const watched = new WeakSet<Element>();
  const RO = (win as { ResizeObserver?: typeof ResizeObserver } | null)?.ResizeObserver;
  const sizes = RO === undefined ? undefined : new RO(() => keepClear());
  const onResize = (): void => keepClear();
  win?.addEventListener('resize', onResize);

  /** Whether the notices can be seen now: the page is not hidden and no host dialog covers them. */
  const inView = (): boolean => !hidden() && !root.layer.hasAttribute('data-active');

  const stop = (s: Shown): void => {
    if (s.timer !== undefined) clearTimer(s.timer);
    s.timer = undefined;
  };

  /** Each notice's time runs only while it is in view and nothing holds it; it starts again in full once it is. */
  const run = (): void => {
    const visible = inView();
    for (const s of shown) {
      if (!visible || s.pointer || s.focus) {
        stop(s);
        continue;
      }
      if (s.timer !== undefined) continue;
      s.timer = setTimer(() => {
        s.timer = undefined;
        // In view for its whole time: the person saw it.
        take([s.entry.id]);
        tell(() => options.source?.seen([s.entry.id]));
      }, stayMs);
    }
  };

  const drawMore = (): void => {
    more.textContent = NOTIFICATION_WORDS.more(beyond);
    more.hidden = beyond <= 0 || shown.length === 0;
    box.hidden = shown.length === 0;
  };

  /** Takes notices down. */
  const take = (ids: readonly string[]): void => {
    const gone = new Set(ids);
    for (const s of shown) {
      if (!gone.has(s.entry.id)) continue;
      stop(s);
      s.el.remove();
    }
    shown = shown.filter((s) => !gone.has(s.entry.id));
    if (shown.length === 0) beyond = 0;
    drawMore();
  };

  const draw = (n: NoticeEntry): Shown => {
    const app = options.identity();
    const glyph = iconElement(e, app.icon ?? 'app') ?? iconElement(e, 'app', undefined, true);
    const dismiss = h('button', { class: 'oad-btn oad-btn--quiet oad-icon-btn oad-toast-dismiss', attrs: { type: 'button', 'aria-label': NOTIFICATION_WORDS.dismiss, 'data-action': 'dismiss' } }, '✕');
    const time = h('time', { class: 'oad-toast-time', attrs: { datetime: oneLine(n.at, 40), title: timeWords(n.at) } }, noticeTime(n.at));
    const head = h('div', { class: 'oad-toast-head' }, h('span', { class: 'oad-toast-icon', attrs: { 'aria-hidden': 'true' } }, glyph ?? ''), h('span', { class: 'oad-toast-app' }, ordered(e, oneLine(app.name, 60), undefined, app.language)), time, dismiss);
    const { words, notes } = noticeParts(e, n, app.language);
    const open = n.opens ? (h('button', { class: 'oad-btn oad-btn--small', attrs: { type: 'button', 'data-action': 'open' } }, NOTIFICATION_WORDS.open) as HTMLButtonElement) : null;
    const el = h('div', { class: 'oad-toast', attrs: { 'data-id': oneLine(n.id, 256), 'data-new': n.new === false ? null : '' } }, head, words, ...notes, open === null ? null : h('div', { class: 'oad-toast-actions' }, open));
    const s: Shown = { entry: n, el, pointer: false, focus: false };
    dismiss.addEventListener('click', () => {
      take([n.id]);
      tell(() => options.source?.dismiss(n.id));
    });
    open?.addEventListener('click', () => {
      open.disabled = true;
      take([n.id]);
      tell(() => options.source?.open(n.id));
    });
    // The pointer or the focus on a notice holds it, and its time starts again in full once neither is.
    el.addEventListener('pointerenter', () => {
      s.pointer = true;
      run();
    });
    el.addEventListener('pointerleave', () => {
      s.pointer = false;
      run();
    });
    el.addEventListener('focusin', () => {
      s.focus = true;
      run();
    });
    el.addEventListener('focusout', (event: Event) => {
      const next = (event as FocusEvent).relatedTarget as Node | null;
      if (next !== null && el.contains(next)) return;
      s.focus = false;
      run();
    });
    return s;
  };

  // The browser's own notifications while the page is hidden: at most one per gap, the rest folded into one.
  let lastBrowser = -Infinity;
  let waiting: NoticeEntry[] = [];
  let waitingMore = 0;
  let browserTimer: unknown;
  // The browser's interface brings the page to the front when the person presses its notification.
  const bringToFront = (): void => undefined;
  const sendBrowser = (): void => {
    if (browser === null || waiting.length === 0) return;
    if (!hidden() || browser.permission() !== 'granted') {
      waiting = [];
      waitingMore = 0;
      return;
    }
    const wait = lastBrowser + gapMs - now();
    if (wait > 0) {
      browserTimer ??= setTimer(() => {
        browserTimer = undefined;
        sendBrowser();
      }, wait);
      return;
    }
    const list = waiting;
    const count = list.length + waitingMore;
    waiting = [];
    waitingMore = 0;
    lastBrowser = now();
    const app = oneLine(options.identity().name, 60) || 'App';
    if (count === 1 && list[0] !== undefined) {
      const first = list[0];
      const body = first.body === undefined ? '' : oneLine(first.body, BODY_CHARS);
      browser.show(app, body === '' ? oneLine(first.title, TITLE_CHARS) : `${oneLine(first.title, TITLE_CHARS)}\n${body}`, bringToFront);
    } else browser.show(app, NOTIFICATION_WORDS.folded(count), bringToFront);
  };

  const onVisibility = (): void => {
    if (!hidden()) {
      waiting = [];
      waitingMore = 0;
    }
    run();
  };
  doc.addEventListener('visibilitychange', onVisibility);
  // A host dialog covers the notices: their time waits for it to close.
  const MO = (win as { MutationObserver?: typeof MutationObserver } | null)?.MutationObserver;
  const watcher = MO === undefined ? undefined : new MO(() => run());
  watcher?.observe(root.layer, { attributes: true, attributeFilter: ['data-active'] });

  more.addEventListener('click', () => options.openList());

  return {
    browser,
    add(added, extra) {
      if (disposed) return;
      const fresh = noticeEntries(added).filter((n) => !shown.some((s) => s.entry.id === n.id));
      const count = typeof extra === 'number' && Number.isSafeInteger(extra) && extra > 0 ? extra : 0;
      if (fresh.length === 0 && count === 0) return;
      // The newest three show; the rest, and those they push down, are counted in the line under them.
      const next = [...fresh.map((n) => draw(n)), ...shown];
      const kept = next.slice(0, MAX_NOTICES);
      for (const s of next.slice(MAX_NOTICES)) {
        stop(s);
        s.el.remove();
      }
      beyond += next.length - kept.length + count;
      shown = kept;
      list.replaceChildren(...shown.map((s) => s.el));
      drawMore();
      keepClear();
      const newest = fresh[0];
      if (newest !== undefined) live.textContent = NOTIFICATION_WORDS.announce(oneLine(options.identity().name, 60) || 'App', oneLine(newest.title, TITLE_CHARS));
      waiting.push(...fresh);
      waitingMore += count;
      sendBrowser();
      run();
    },
    drop(ids) {
      if (!Array.isArray(ids)) return;
      take(ids.filter((x): x is string => typeof x === 'string'));
    },
    clear() {
      take(shown.map((s) => s.entry.id));
      beyond = 0;
      drawMore();
    },
    shown: () => shown.map((s) => s.entry.id),
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const s of shown) stop(s);
      if (browserTimer !== undefined) clearTimer(browserTimer);
      watcher?.disconnect();
      doc.removeEventListener('visibilitychange', onVisibility);
      win?.removeEventListener('resize', onResize);
      sizes?.disconnect();
      box.remove();
      live.remove();
    },
  };
}

/**
 * The Notifications part of App info: the person's kept notifications,
 * newest first, each with its time, whether it is new, and `Open` when it
 * names a view; a way to clear them all; and, where the browser can show
 * notifications for this page, the one control that asks it to while the
 * page is in the background. `inView` is called when the part is shown: the
 * notifications it lists then count as seen.
 */
export function notificationsPart(
  e: Elements,
  ctx: { source: NotificationSource; browser: BrowserNotifications | null; appName: () => { name: string; icon: string | null }; close: () => void },
): { content: HTMLElement; ready: Promise<void>; inView: () => void } {
  const { h } = e;
  const content = h('div', { class: 'oad-info-notifications' }, h('p', { class: 'oad-muted' }, 'Loading…'));
  let listed: NoticeEntry[] = [];
  let visible = false;
  const markSeen = (): void => {
    const ids = listed.filter((n) => n.new !== false).map((n) => n.id);
    if (!visible || ids.length === 0) return;
    for (const n of listed) n.new = false;
    tell(() => ctx.source.seen(ids));
  };

  const backgroundControl = (): HTMLElement | null => {
    const b = ctx.browser;
    if (b === null) return null;
    const state = b.permission();
    if (state === 'granted') return h('p', { class: 'oad-muted oad-small', attrs: { 'data-note': 'background-on' } }, NOTIFICATION_WORDS.backgroundOn);
    if (state === 'denied') return h('p', { class: 'oad-muted oad-small', attrs: { 'data-note': 'background-blocked' } }, NOTIFICATION_WORDS.backgroundBlocked);
    const button = h('button', { class: 'oad-btn oad-btn--small oad-info-notifications-background', attrs: { type: 'button', 'data-action': 'background-notifications' } }, NOTIFICATION_WORDS.background) as HTMLButtonElement;
    button.addEventListener('click', () => {
      button.disabled = true;
      void b
        .request()
        .catch(() => 'default')
        .then(() => void draw());
    });
    return button;
  };

  const draw = async (): Promise<void> => {
    let page: NoticePage | undefined;
    try {
      page = await ctx.source.list();
    } catch {
      page = undefined;
    }
    const items = noticeEntries(page?.items);
    listed = items;
    const background = backgroundControl();
    if (page === undefined || !Array.isArray(page.items)) {
      content.replaceChildren(h('p', { class: 'oad-muted' }, NOTIFICATION_WORDS.unreadable), ...(background === null ? [] : [background]));
      return;
    }
    if (items.length === 0) {
      content.replaceChildren(h('p', { class: 'oad-muted' }, NOTIFICATION_WORDS.none), ...(background === null ? [] : [background]));
      return;
    }
    const app = ctx.appName();
    const rows = h('ul', { class: 'oad-info-events oad-info-notification-list' });
    for (const n of items) {
      const { words, notes } = noticeParts(e, n);
      const open = n.opens ? (h('button', { class: 'oad-btn oad-btn--small', attrs: { type: 'button', 'data-action': 'open' } }, NOTIFICATION_WORDS.open) as HTMLButtonElement) : null;
      open?.addEventListener('click', () => {
        open.disabled = true;
        ctx.close();
        void ctx.source.open(n.id).catch(() => false);
      });
      rows.append(
        h(
          'li',
          { class: 'oad-info-event oad-info-notification', attrs: { 'data-id': oneLine(n.id, 256), 'data-new': n.new === false ? null : '' } },
          h('div', { class: 'oad-info-notification-when' }, h('time', { class: 'oad-info-time', attrs: { datetime: oneLine(n.at, 40), title: timeWords(n.at) } }, noticeTime(n.at)), n.new === false ? null : h('span', { class: 'oad-badge oad-badge--accent', attrs: { 'data-note': 'new' } }, NOTIFICATION_WORDS.isNew)),
          h('div', { class: 'oad-info-notification-text' }, words, ...notes),
          open,
        ),
      );
    }
    const clear = h('button', { class: 'oad-btn oad-btn--small', attrs: { type: 'button', 'data-action': 'clear-notifications' } }, NOTIFICATION_WORDS.clear) as HTMLButtonElement;
    clear.addEventListener('click', () => {
      clear.disabled = true;
      void ctx.source
        .clear()
        .catch(() => false)
        .then(() => draw());
    });
    content.replaceChildren(h('p', { class: 'oad-muted oad-small' }, NOTIFICATION_WORDS.listLead(quotedName(app.name))), rows, h('div', { class: 'oad-info-notifications-actions' }, clear), ...(background === null ? [] : [background]));
    markSeen();
  };

  const ready = draw();
  return {
    content,
    ready,
    inView() {
      visible = true;
      markSeen();
    },
  };
}
