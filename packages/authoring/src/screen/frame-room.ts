/**
 * Room in the frame for a dialog the host draws over the app: the
 * permission sheet, the prompt for a request asked later, the confirmation
 * an agent asks for before a destructive action, and any other dialog the
 * web host opens, each drawn inside the app's root (`dialogs: 'contained'`).
 *
 * While no dialog is open nothing here acts, and the frame is as tall as the
 * app. While one is open:
 *
 * - The page asks the chat for a frame tall enough to show the dialog
 *   whole: what the frame holds around the app's region, and the larger of
 *   the region's height when the dialog opened and the room the dialog
 *   needs (`HostRoot.dialogRoom`). The room asked for one dialog only grows,
 *   so that a sheet laid out anew in the taller frame cannot make the page
 *   ask back and forth. When the dialog has gone the page asks for the app's
 *   own height again.
 * - The region takes the height the frame leaves it, whatever the chat gave,
 *   and the app's root fills it, so the dialog is centered and limited in the
 *   part of the frame the app has, not in the height of the app's content.
 *   The app keeps the place it was scrolled to, under the dialog and after.
 * - Where the region already has the room and only part of it is in the
 *   chat's window, the dialog is drawn over the part in view (`place`).
 * - Where the region is too short to show any of what is asked
 *   (`MIN_ROOM`), as before the chat has answered or when it gave less, the
 *   app's root is made inert and dimmed, so that no press reaches a button
 *   the person has not been able to read; after `ROOM_WAIT_MS` the strip
 *   says why and how to see it, by its own `Expand` or `Open in browser`.
 */
import type { Chrome } from './frame.ts';
import type { Clock } from './bridge.ts';
import { ROOM_NEEDED, ROOM_NEEDED_EXPAND } from './words.ts';

/**
 * The shortest region, in pixels, in which a dialog shows something of what
 * it asks above its buttons: below it the dialog's root is held. In a region
 * of 140 the permission sheet shows the line that says the computer asks and
 * the top of its heading above the bar of its buttons, and scrolls to show
 * the rest; its heading is whole there unscrolled from a region of 159.
 */
export const MIN_ROOM = 140;
/** How long the dialog is held without a word before the strip says why: the time a chat takes to answer a request for room. */
export const ROOM_WAIT_MS = 700;

/** What the room needs of the host root the app is drawn in (the web host's `HostRoot`). */
export interface RoomRoot {
  /** The element placed in the region. */
  readonly host: HTMLElement;
  /** The app's region inside the root, which scrolls when the root has a height of its own. */
  readonly app: HTMLElement;
  /** The layer the host's dialogs are drawn in; `data-active` while one is open. */
  readonly layer: HTMLElement;
  readonly disposed: boolean;
  dialogRoom(): number | undefined;
}

export interface Room {
  /** Takes the root of the app now drawn in the region: its dialogs are watched from now on. */
  attach(root: RoomRoot): void;
  /** Reads what is open and lays the region out for it. Called before each measure of the page's height. */
  update(): void;
  /** Whether a dialog is open, so that the page's height is `ask()`. */
  readonly open: boolean;
  /** The height the page asks for while a dialog is open. */
  ask(): number;
  /** Whether the dialog is held because the region is too short for it. */
  readonly held: boolean;
  stop(): void;
}

export interface RoomOptions {
  chrome: Chrome;
  clock: Pick<Clock, 'setTimeout' | 'clearTimeout'>;
  /** Something the room watches changed: the page measures again. */
  changed(): void;
  /** Says a line in the strip, or takes back the line it said (`undefined`). */
  say(text: string | undefined): void;
  /** Whether the chat offers full screen, so the line can name `Expand`. */
  expandable(): boolean;
}

export function createRoom(options: RoomOptions): Room {
  const { chrome, clock, changed, say } = options;
  const region = chrome.region;
  let root: RoomRoot | undefined;
  let watchers: (() => void)[] = [];
  let open = false;
  let dialog: Element | null = null;
  /** The region's height when the dialog opened: the app's own height in the frame. */
  let before = 0;
  /** The most room the open dialog has needed. */
  let need = 0;
  let held = false;
  let saying = false;
  let waitTimer: unknown;
  /** Set once the open dialog was placed over the part of the region in view, or that was tried: it is done once per dialog. */
  let placed = false;
  let placing: (() => void) | undefined;
  /** The display mode the dialog was placed in: in another, it is placed again. */
  let placedIn: 'inline' | 'fullscreen' = 'inline';

  const unwatch = (): void => {
    for (const w of watchers.splice(0)) {
      try {
        w();
      } catch {
        // Already gone.
      }
    }
  };

  const hold = (on: boolean): void => {
    if (on === held) return;
    held = on;
    const host = root?.host;
    if (on) {
      host?.setAttribute('inert', '');
      chrome.setCramped(true);
      waitTimer = clock.setTimeout(() => {
        waitTimer = undefined;
        if (!held) return;
        saying = true;
        say(options.expandable() ? ROOM_NEEDED_EXPAND : ROOM_NEEDED);
      }, ROOM_WAIT_MS);
      return;
    }
    if (waitTimer !== undefined) clock.clearTimeout(waitTimer);
    waitTimer = undefined;
    host?.removeAttribute('inert');
    chrome.setCramped(false);
    if (saying) {
      saying = false;
      say(undefined);
    }
  };

  const unplace = (): void => {
    placing?.();
    placing = undefined;
    placed = false;
    root?.host.style.removeProperty('top');
    root?.host.style.removeProperty('bottom');
  };

  /**
   * Places the dialog over the part of the region the person sees, when the
   * region already has the room it needs and only part of it is in the
   * chat's window (a tall app scrolled in the chat). The frame's own page
   * cannot see the chat's, but an observer of where an element meets the
   * window says which part of it is in view, in a frame of another origin
   * too. It is done once, as the dialog opens, in the inline display mode
   * only (in full screen the frame is the chat's window): later the dialog
   * moves with the frame as the person scrolls the chat, as anything in it
   * does.
   */
  const place = (): void => {
    placed = true;
    placedIn = chrome.displayMode;
    const win = region.ownerDocument.defaultView as unknown as { IntersectionObserver?: typeof IntersectionObserver } | null;
    const IO = win?.IntersectionObserver;
    if (typeof IO !== 'function' || root === undefined) return;
    const host = root.host;
    let io: IntersectionObserver;
    try {
      io = new IO((entries) => {
        const e = entries[entries.length - 1];
        if (e === undefined) return;
        const box = region.getBoundingClientRect();
        // An entry measured before the region took its present size says nothing of it: the next one is waited for.
        if (Math.abs(e.boundingClientRect.top - box.top) > 1 || Math.abs(e.boundingClientRect.height - box.height) > 1) return;
        placing?.();
        placing = undefined;
        if (!open || root?.host !== host || chrome.displayMode !== 'inline') return;
        const seenTop = Math.max(e.intersectionRect.top, box.top);
        const seenBottom = Math.min(e.intersectionRect.bottom, box.bottom);
        const height = region.clientHeight;
        if (!e.isIntersecting || seenBottom - seenTop < 1 || seenBottom - seenTop >= height - 1) return;
        // The part in view, made as tall as `MIN_ROOM` where it is less, downwards and inside the region: the dialog is centered and
        // limited in it, as in a frame the chat gives less than it asked.
        const tall = Math.min(height, Math.max(MIN_ROOM, seenBottom - seenTop));
        const top = Math.min(height - tall, Math.max(0, seenTop - box.top - region.clientTop));
        host.style.setProperty('top', `${Math.round(top)}px`);
        host.style.setProperty('bottom', `${Math.round(height - tall - top)}px`);
      });
      io.observe(region);
    } catch {
      return;
    }
    // Until an entry of the region as it is now comes, the observer stays; it is let go with the dialog.
    placing = () => io.disconnect();
  };

  const leave = (): void => {
    if (!open) return;
    unplace();
    hold(false);
    const kept = root?.app.scrollTop ?? 0;
    open = false;
    dialog = null;
    need = 0;
    chrome.setRoom(false);
    // The app is back in the region, which scrolls it again: to where the person left it.
    if (kept > 0) region.scrollTop = kept;
  };

  const enter = (): void => {
    before = region.getBoundingClientRect().height;
    const kept = region.scrollTop;
    open = true;
    chrome.setRoom(true);
    // The app's root has a height of its own now and scrolls the app itself: from the place the region showed.
    if (kept > 0 && root !== undefined) root.app.scrollTop = kept;
  };

  return {
    attach(next) {
      if (next === root) return;
      leave();
      unwatch();
      root = next;
      const win = next.layer.ownerDocument.defaultView;
      if (win === null) return;
      // The layer says when a dialog opens or closes; what is in it may change its size without the dialog's box changing.
      const MO = (win as unknown as { MutationObserver?: typeof MutationObserver }).MutationObserver;
      if (typeof MO === 'function') {
        // A change of inline style alone is left out: measuring the room lifts the dialog's limit and puts it back.
        const mo = new MO((records) => {
          if (records.some((r) => r.type !== 'attributes' || r.attributeName !== 'style')) changed();
        });
        mo.observe(next.layer, { attributes: true, childList: true, subtree: true, characterData: true });
        watchers.push(() => mo.disconnect());
      }
      const RO = (win as unknown as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver;
      if (typeof RO === 'function') {
        const ro = new RO(() => changed());
        ro.observe(next.layer);
        watchers.push(() => ro.disconnect());
      }
      changed();
    },
    update() {
      const r = root;
      const active = r !== undefined && !r.disposed && r.host.isConnected && r.layer.hasAttribute('data-active');
      if (!active) {
        leave();
        return;
      }
      if (!open) enter();
      const now = r.layer.querySelector(':scope > dialog');
      if (now !== dialog) {
        dialog = now;
        need = 0;
        unplace();
      }
      need = Math.max(need, r.dialogRoom() ?? 0);
      hold(region.clientHeight < Math.min(MIN_ROOM, need));
      // A dialog whose room the region already has: over the part of it in view. One that makes the frame grow is not placed.
      if (placed && placedIn !== chrome.displayMode) unplace();
      if (!placed && need > 0) {
        if (chrome.displayMode === 'inline' && need <= region.clientHeight + 1) place();
        else {
          placed = true;
          placedIn = chrome.displayMode;
        }
      }
    },
    get open() {
      return open;
    },
    ask() {
      const rest = chrome.height() - region.getBoundingClientRect().height;
      return Math.max(0, rest) + Math.max(before, need);
    },
    get held() {
      return held;
    },
    stop() {
      leave();
      unwatch();
      root = undefined;
    },
  };
}
