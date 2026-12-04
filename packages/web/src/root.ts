/**
 * The host root: one element in the embedding page that holds, inside a
 * shadow root by default, the base styles, the design tokens, a region for
 * an app's view and a separate layer for host dialogs.
 *
 * The app region and the dialog layer are siblings. The app region is its
 * own stacking context and containing block (`contain: layout paint`), so
 * nothing drawn in it can paint outside it or above the layer, but for one
 * exception: the raised copy of an item the person is holding, and the
 * faint trace over it, are shown in the browser's top layer while the
 * pointer is down and for the moment the copy glides into place, cut there
 * to the app region, and while held they may cover the host's own messages
 * drawn over the region (the said line, a banner, a notice, a toast). The
 * app region is made `inert` while a host dialog is open, so it can neither
 * take focus nor answer input, and a drag ends as soon as the region is made
 * inert, so a host dialog is never drawn under a held copy for longer than
 * that glide. Modal dialogs are opened with `showModal`, which puts them in
 * the browser's top layer above everything in the page.
 */
import { DEFAULT_DESIGN } from './default-design.ts';
import { elements } from './dom.ts';
import { adoptBaseStyles } from './styles.ts';
import { applyTokens, modesOf, resolveTokens } from './theme.ts';
import type { TokenProblem, Tokens } from './theme.ts';

export interface HostRootOptions {
  /** Mount inside a shadow root, so page styles and the host interface cannot affect each other. Default true. */
  shadow?: boolean;
  /** The active design system. Default: the default design system. */
  design?: unknown;
  /** Tokens to use as they are, instead of a design system. */
  tokens?: Tokens;
  /**
   * Mode of the design system: a mode name, `light` for the base tokens, or
   * `auto` (the default) to follow the person's colour scheme and contrast
   * preferences where the design system offers `dark` or `highContrast`.
   */
  mode?: string;
  /**
   * `modal` (the default): dialogs use the browser's modal dialog and cover
   * the whole page. `contained`: dialogs are drawn inside the root only,
   * for previews and galleries; the page outside the root stays usable.
   */
  dialogs?: 'modal' | 'contained';
  /** Accessible name of the app region. */
  label?: string;
  /** Nonce for the `<style>` fallback where constructable stylesheets are not supported. */
  nonce?: string;
  /** The clock activation delays are measured with, in milliseconds. Default `performance.now`. */
  now?: () => number;
  /**
   * For a page drawn in a frame of another page, such as a chat, whose own
   * window gains the focus at the very press the person makes in it, and
   * which the page around can move at any time: a press of the mouse counts
   * only from when that mouse came into the page, whether or not the window
   * had the focus, and focus gained by that press does not start activation
   * delays again. Any other way of gaining the focus starts them again, as
   * without it, and so does a change of the window's size. Default false.
   * `unfocused`: the same for a press in a window that does not hold the
   * focus (a frame beside another one in the same page); a press in a window
   * that holds it counts as without the option.
   */
  countFromPointerEntry?: boolean | 'unfocused';
  /**
   * For an app that is one element of a longer page: a dialog that appears
   * while the focus is elsewhere in the page (no press of the person in the
   * app led to it) is drawn as usual, with the app behind it inert, but takes
   * no focus and holds no keys, so the page neither scrolls to it nor keeps
   * the person's Tab; it becomes modal, as without this, when the focus comes
   * into the app's window. Default false.
   */
  waitForFocus?: boolean;
}

/** What a dialog builder returns. */
export interface DialogContent {
  /** The dialog's content: header, body and footer. */
  content: Node;
  /** Id of the element that names the dialog. */
  labelledBy: string;
  /** Id of the element that describes the dialog. */
  describedBy?: string;
  /** Where focus goes when the dialog opens. Never the approving button. */
  initialFocus: HTMLElement;
  /**
   * The box whose moves and size changes start the activation delay again
   * (`HostRoot.activation`). Default: the whole dialog. A dialog whose
   * approving button stays put while the person opens parts of it names
   * that button, so opening a part does not start the delay again.
   */
  activationBox?: () => Element | null;
}

export interface DialogControl<T> {
  /** Closes the dialog with a value. Only the first call counts. */
  done(value: T): void;
  readonly dialog: HTMLElement;
  /** Milliseconds since the dialog was shown; 0 until then. */
  shownFor(): number;
  /**
   * Measures the box the activation delay watches now, after the dialog's
   * own content changed in a way that may have moved it (a line added): a
   * box that moved counts from now. A dialog placed next to an anchor is
   * measured once more when it has been placed again for its new size.
   * The dialogs that say to press again call it then, and from that call
   * `HostRoot.dialogRoom` stays what it was.
   */
  measure(): void;
}

/**
 * How long after a dialog appears its approving button ignores activation,
 * so a click or key press meant for what was there before cannot approve.
 */
export const ACTIVATION_DELAY_MS = 500;

/**
 * With `HostRootOptions.countFromPointerEntry`: a mouse still for longer
 * than this, and then seen somewhere else, is taken as having come into the
 * page anew, since it may have left and come back, or the page may have moved
 * under it, without the page being told; a press of the mouse then counts
 * only from that moment.
 */
const STILL_MS = 200;

function now(): number {
  const p = (globalThis as { performance?: { now(): number } }).performance;
  return p !== undefined ? p.now() : Date.now();
}

export interface DialogSpec<T> {
  build(control: DialogControl<T>): DialogContent;
  /** The value when the dialog is dismissed: Escape, closing it, or disposing the root. */
  dismissValue: T;
  /**
   * `center` (the default) centres the dialog over the page. `anchor` draws
   * a smaller dialog next to the rectangle `anchor` returns (below it, or
   * above it where there is more room), such as the control the person
   * pressed; without a rectangle it is centred.
   */
  placement?: 'center' | 'anchor';
  anchor?: () => AnchorRect | null | undefined;
}

/** A rectangle in the page's viewport, as `getBoundingClientRect` gives it. */
export interface AnchorRect {
  top: number;
  left: number;
  bottom: number;
  right: number;
}

/** Where a dialog of `width` and `height` goes next to `rect` in a viewport of `vw` by `vh`, 16 pixels clear of every edge. */
export function anchorPosition(rect: AnchorRect, width: number, height: number, vw: number, vh: number): { top: number; left: number } {
  const gap = 8;
  const margin = 16;
  const below = vh - rect.bottom - gap - margin;
  const above = rect.top - gap - margin;
  let top = below >= height || below >= above ? rect.bottom + gap : rect.top - gap - height;
  top = Math.max(margin, Math.min(top, vh - margin - height));
  let left = rect.left;
  left = Math.max(margin, Math.min(left, vw - margin - width));
  return { top: Math.round(top), left: Math.round(left) };
}

export interface DialogHandle<T> {
  readonly result: Promise<T>;
  /** Dismisses the dialog if it is open or still queued. */
  dismiss(): void;
}

export interface HostRoot {
  readonly document: Document;
  /** The element placed in the container. */
  readonly host: HTMLElement;
  readonly shadow: ShadowRoot | null;
  /** The `.oad-root` element that holds tokens, the app region and the layer. */
  readonly element: HTMLElement;
  /** Region for an app's view. */
  readonly app: HTMLElement;
  /** Layer for host dialogs. */
  readonly layer: HTMLElement;
  /** The mode in effect: a mode name or `light`. */
  readonly mode: string;
  /** Token values that were skipped, from the last time tokens were set. */
  readonly problems: TokenProblem[];
  readonly disposed: boolean;
  setDesign(design: unknown, mode?: string): TokenProblem[];
  setTokens(tokens: Tokens): TokenProblem[];
  setMode(mode: string): TokenProblem[];
  /** Opens a host dialog. Dialogs are shown one at a time in the order they were opened. */
  openDialog<T>(spec: DialogSpec<T>): DialogHandle<T>;
  /**
   * With `dialogs: 'contained'`, the height the layer needs to show the open
   * dialog whole: the dialog's own height with nothing limiting it, and the
   * layer's padding round it, in pixels. Undefined while no dialog is open,
   * and always with `modal` dialogs. For a page that sizes the root's
   * container to the dialog, such as a frame in a chat. Once the dialog has
   * said to press again (a press that came too soon), it gives the height it
   * gave before, so that the line it added never changes the room it is
   * given, and with it the place of the button the person is pressing.
   */
  dialogRoom(): number | undefined;
  /** The focused element inside the root, if any. */
  activeElement(): Element | null;
  /** The clock activation delays are measured with, in milliseconds. */
  now(): number;
  /**
   * The one measure of how long something that approves has been there to
   * be seen: the time since it appeared, since the page last became visible
   * or the window last gained focus, or since its box (`box()`) last moved or
   * changed size, whichever is latest. With `countFromPointerEntry`, a press
   * of the mouse counts from the latest of when it appeared or its box last
   * moved, when the page last became visible, when the window's size last
   * changed, and when that mouse came into the page; focus gained by that
   * press adds nothing. The box is measured when this is
   * made or restarted, again once the work that made or restarted it is
   * done (so a button made before it is placed in the page counts from when
   * it was placed), whenever the page or one of its parts scrolls or the
   * window changes size (so a move counts from when it happened), and each
   * time `elapsed()` is asked, so a press on something whose move was not
   * seen in time finds 0. `dispose()` ends the watching; a button that left
   * the page is no longer watched until `restart()`, and the watching never
   * keeps a button alive.
   */
  activation(box: () => Element | null | undefined): Activation;
  /**
   * Keeps the app region inert whatever host dialogs open and close (a
   * session that ended), or lets it follow the dialogs again.
   */
  holdApp(held: boolean): void;
  dispose(): void;
}

/** How long something that approves has been there to be seen, unmoved. */
export interface Activation {
  /**
   * Milliseconds; 0 right after it appeared, after the page became visible or the window gained focus, or after its
   * box moved; with `HostRootOptions.countFromPointerEntry`, also after the window's size changed and, at a press of
   * the mouse, after that mouse came in.
   */
  elapsed(): number;
  /** Starts the measure again from now. */
  restart(): void;
  /** Measures its box now: a box that moved since it was last measured starts the delay again from now. */
  measure(): void;
  /**
   * Stops watching its box for moves (it is gone, or will not be pressed again).
   * `elapsed()` still measures the box when it is asked.
   */
  dispose(): void;
}

/**
 * At most this many activations are watched for moves as they happen; one
 * beyond them has its box measured only when it is pressed.
 */
const MAX_WATCHED = 32;

interface Watched {
  /** Measures the box; false once it left the page after being in it, when it need not be watched any more. */
  check(): boolean;
}

type Box = { x: number; y: number; w: number; h: number } | null;

function measure(el: Element | null | undefined): Box {
  if (el === null || el === undefined || !el.isConnected) return null;
  try {
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) };
  } catch {
    return null;
  }
}

function sameBox(a: Box, b: Box): boolean {
  if (a === null || b === null) return a === b;
  return a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';

function focusables(container: Element): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.closest('[hidden], [inert]') === null);
}

function deepActive(doc: Document): Element | null {
  let a: Element | null = doc.activeElement;
  while (a !== null && a.shadowRoot !== null && a.shadowRoot.activeElement !== null) a = a.shadowRoot.activeElement;
  return a;
}

interface Pending {
  spec: DialogSpec<unknown>;
  resolve(value: unknown): void;
  dismissed: boolean;
  dismiss?: () => void;
  /** The room the dialog needs while it is shown (`HostRoot.dialogRoom`). */
  room?: () => number | undefined;
}

/**
 * The height of a dialog with nothing limiting it, and the padding of the
 * layer it is in. Its limit is lifted and put back before the browser draws
 * again, so nothing is seen of it and no observer of sizes hears of it.
 */
function naturalRoom(dialog: HTMLElement, layer: HTMLElement): number | undefined {
  const win = dialog.ownerDocument.defaultView;
  if (win === null || !dialog.isConnected) return undefined;
  const style = dialog.style;
  const before = style.getPropertyValue('max-height');
  const priority = style.getPropertyPriority('max-height');
  let height: number;
  style.setProperty('max-height', 'none', 'important');
  try {
    height = dialog.getBoundingClientRect().height;
  } finally {
    if (before === '') style.removeProperty('max-height');
    else style.setProperty('max-height', before, priority);
  }
  if (!Number.isFinite(height) || height <= 0) return undefined;
  let padding = 0;
  try {
    const l = win.getComputedStyle(layer);
    padding = (parseFloat(l.paddingTop) || 0) + (parseFloat(l.paddingBottom) || 0);
  } catch {
    padding = 0;
  }
  return Math.ceil(height + padding);
}

/** Creates the host root in a container. */
export function createHostRoot(container: Element, options: HostRootOptions = {}): HostRoot {
  const doc = container.ownerDocument;
  const { h } = elements(doc);
  const useShadow = options.shadow !== false;
  const contained = options.dialogs === 'contained';
  const host = h('div', { class: 'oad-host', attrs: { 'data-oad-host': true } });
  let shadow: ShadowRoot | null = null;
  if (useShadow) {
    shadow = host.attachShadow({ mode: 'open' });
    adoptBaseStyles(shadow, options.nonce === undefined ? {} : { nonce: options.nonce });
  } else {
    adoptBaseStyles(doc, options.nonce === undefined ? {} : { nonce: options.nonce });
  }
  const clock = typeof options.now === 'function' ? options.now : now;
  const app = h('div', { class: 'oad-app', attrs: { role: 'region', 'aria-label': options.label ?? 'App' } });
  const layer = h('div', { class: 'oad-layer oad-hosted', attrs: { 'data-oad-layer': true } });
  const element = h('div', { class: 'oad-root', attrs: { 'data-dialogs': contained ? 'contained' : 'modal' } }, app, layer);
  (shadow ?? host).appendChild(element);
  container.appendChild(host);

  let design: unknown = options.design ?? DEFAULT_DESIGN;
  let fixedTokens: Tokens | undefined = options.tokens;
  let requestedMode = options.mode ?? 'auto';
  let mode = 'light';
  let problems: TokenProblem[] = [];
  let disposed = false;

  const win = doc.defaultView;
  const media = (query: string): MediaQueryList | undefined => {
    try {
      return win?.matchMedia?.(query);
    } catch {
      return undefined;
    }
  };
  const darkQuery = media('(prefers-color-scheme: dark)');
  const contrastQuery = media('(prefers-contrast: more)');

  const chooseMode = (): string => {
    if (fixedTokens !== undefined) return 'light';
    const offered = modesOf(design);
    if (requestedMode !== 'auto') return requestedMode === 'light' || !offered.includes(requestedMode) ? 'light' : requestedMode;
    if (contrastQuery?.matches === true && offered.includes('highContrast')) return 'highContrast';
    if (darkQuery?.matches === true && offered.includes('dark')) return 'dark';
    return 'light';
  };

  const refresh = (): TokenProblem[] => {
    mode = chooseMode();
    let tokens: Tokens;
    const found: TokenProblem[] = [];
    if (fixedTokens !== undefined) tokens = fixedTokens;
    else {
      const r = resolveTokens(design, mode === 'light' ? undefined : mode);
      tokens = r.tokens;
      found.push(...r.problems);
    }
    found.push(...applyTokens(element, tokens).problems);
    element.setAttribute('data-mode', mode === 'dark' ? 'dark' : mode === 'light' ? 'light' : 'other');
    problems = found;
    return found;
  };
  refresh();
  const onScheme = (): void => {
    if (!disposed && requestedMode === 'auto') refresh();
  };
  darkQuery?.addEventListener?.('change', onScheme);
  contrastQuery?.addEventListener?.('change', onScheme);

  // When the page last became visible or the window last gained focus, and with `countFromPointerEntry` also when
  // the window's size last changed and when the mouse that last pressed came in: a press that arrives right after
  // was aimed at what the person saw before, so every activation delay starts again from then.
  let seenAt = Number.NEGATIVE_INFINITY;
  //
  // With `countFromPointerEntry` the page follows the mouse, and a press of the mouse counts from the latest of when
  // the approving button was shown and unmoved, when the page became visible, when the window's size changed, and
  // when that mouse came into the page. Focus gained by that press adds nothing; focus gained any other way starts
  // the delays again, as without the option.
  //
  // Why. A page in a frame of another page (a chat) is in view while the person types in the page around it, and
  // its window gains the focus at the very press made in it, so if that focus started the delays again the first
  // press on an approving button would never count and nothing would say why. And the page around can move the
  // frame on the screen at any time (streamed text, content above it changing), also while the frame has the
  // focus, without any focus event and without anything moving inside the frame: a button measured in the frame's
  // own coordinates stays where it was, yet may just have come under a resting mouse. So the time a press counts
  // from is taken from the mouse that makes it, not from the focus.
  //
  // Why this is sound. The delay exists because a press that comes right after something appears, or right after
  // the person comes back, was aimed at what was there before. The browser tells a page about the mouse while the
  // page is what lies under it, in view, so a mouse that has been inside the page for the whole delay, with the
  // approving button shown and unmoved for the whole delay too, was over what the person sees now. What the page
  // knows of the mouse is trusted only as far as it can be:
  // - only events the browser marks as the person's own are read, and only of a mouse: a touch or a pen says
  //   nothing about where it was before it pressed, so focus gained by one starts the delays again, and in a
  //   window that has the focus its press counts as it does without the option;
  // - the mouse is no longer inside when it leaves the page, when the page is hidden, and when the window loses
  //   the focus, so nothing known before the person went elsewhere is used when they come back;
  // - the browser does not always say when the mouse leaves: when the page around this one moves it, the browser
  //   can tell this page, for a moment, of a mouse that is really over the page around it, and then say nothing
  //   more until the mouse comes back. So a mouse is taken as having come in anew whenever it is seen somewhere
  //   else than it was last seen, in the page or on the screen, after being still for longer than `STILL_MS`, and
  //   whenever it presses somewhere else than it was last seen, or is first seen at its press. (On the screen
  //   too: when the page around moves this one and the person follows the button, the mouse comes back to the
  //   same place in this page.) A person who moves to the button and presses keeps the time since they came in;
  //   one who stops, then moves again, counts from that move;
  // - a change of the window's size starts the delays again: the page around laid this one out anew, and may have
  //   moved it on the screen whether or not anything moved inside it;
  // - focus never makes the delays count from earlier than they already did.
  // What the page cannot see: a move of the page around that sends this page no event at all and leaves it where
  // it was before (moved away and back while the mouse rests), so a press after it counts as if nothing moved.
  const fromEntry = (options.countFromPointerEntry === true || options.countFromPointerEntry === 'unfocused') && win !== null;
  const onlyUnfocused = options.countFromPointerEntry === 'unfocused';
  // When the mouse came into the page; undefined while it is not inside.
  let mouseSince: number | undefined;
  // Where and when the mouse was last seen, in the page's coordinates and on the screen.
  let mouseAt: { x: number; y: number; sx: number; sy: number } | undefined;
  let mouseSeenAt = Number.NEGATIVE_INFINITY;
  // While a press of a mouse that was already inside does its work (and so may give the window the focus): when it came in.
  let pressSince: number | undefined;
  let pressTimer: number | undefined;
  const mouseGone = (): void => {
    mouseSince = undefined;
    mouseAt = undefined;
    pressSince = undefined;
  };
  const onPointer = (event: Event): void => {
    if (event.isTrusted !== true) return;
    const e = event as PointerEvent;
    if (e.pointerType !== 'mouse') {
      // A touch or a pen: the mouse may not be where it was last seen, and focus this press gives starts the delays again.
      mouseGone();
      return;
    }
    if (e.type === 'pointercancel' || (e.type === 'pointerout' && e.relatedTarget === null)) {
      mouseGone();
      return;
    }
    const at = { x: Number(e.clientX), y: Number(e.clientY), sx: Number(e.screenX), sy: Number(e.screenY) };
    if (![at.x, at.y, at.sx, at.sy].every(Number.isFinite)) {
      mouseGone();
      return;
    }
    const t = clock();
    const press = e.type === 'pointerdown';
    // Somewhere else than it was last seen, in the page or on the screen (the page itself moved, and the mouse
    // followed what it showed): after being still, or at a press, it may have got there unseen.
    const away = (by: number): boolean => mouseAt !== undefined && [at.x - mouseAt.x, at.y - mouseAt.y, at.sx - mouseAt.sx, at.sy - mouseAt.sy].some((d) => Math.abs(d) > by);
    const unseen = press ? away(1) : t - mouseSeenAt > STILL_MS && away(3);
    if (mouseSince === undefined || unseen) mouseSince = t;
    mouseAt = at;
    mouseSeenAt = t;
    if (press && !(onlyUnfocused && typeof doc.hasFocus === 'function' && doc.hasFocus())) {
      // A press of a mouse never counts from earlier than when that mouse came in, whether or not the window had the
      // focus: a press of a mouse first seen at that press, or seen somewhere else than it pressed, starts the delays
      // again from the press.
      seenAt = Math.max(seenAt, mouseSince);
      pressSince = mouseSince;
      if (pressTimer !== undefined) win?.clearTimeout(pressTimer);
      // The focus this press gives comes while the press is handled; after that no focus is taken as this press's.
      pressTimer = win?.setTimeout(() => {
        pressTimer = undefined;
        pressSince = undefined;
      }, 0);
    } else if (e.type === 'pointerup') pressSince = undefined;
  };
  const onVisibility = (): void => {
    if (doc.visibilityState !== 'hidden') seenAt = clock();
    else mouseGone();
  };
  const onWindowFocus = (event: Event): void => {
    if (event.target !== win && event.target !== doc) return;
    const t = clock();
    if (fromEntry && event.isTrusted === true && pressSince !== undefined && pressSince <= t) seenAt = Math.max(seenAt, pressSince);
    else seenAt = t;
    pressSince = undefined;
  };
  const onWindowBlur = (event: Event): void => {
    if (event.target === win || event.target === doc) mouseGone();
  };
  // A window whose size changed was laid out anew by the page around it, and may have moved on the screen with
  // nothing in it moving inside it: the delays start again from now.
  const onWindowResize = (): void => {
    seenAt = clock();
  };
  const POINTER_EVENTS = ['pointerover', 'pointermove', 'pointerdown', 'pointerup', 'pointerout', 'pointercancel'];
  doc.addEventListener('visibilitychange', onVisibility);
  win?.addEventListener('focus', onWindowFocus);
  if (fromEntry) {
    for (const type of POINTER_EVENTS) doc.addEventListener(type, onPointer, { capture: true, passive: true });
    win?.addEventListener('blur', onWindowBlur);
    win?.addEventListener('resize', onWindowResize, { passive: true });
  }
  // The activations watched for moves as they happen. Held weakly, so watching never keeps a button alive
  // that left the page; the listeners are there only while one is watched.
  const watched = new Set<{ deref(): Watched | undefined }>();
  let listening = false;
  const onMove = (): void => {
    for (const ref of watched) {
      const w = ref.deref();
      if (w === undefined || !w.check()) watched.delete(ref);
    }
    if (watched.size === 0) unlisten();
  };
  const listen = (): void => {
    if (listening) return;
    listening = true;
    // A scroll of any part of the page, the page itself or the window: capturing, since scroll does not bubble.
    doc.addEventListener('scroll', onMove, { capture: true, passive: true });
    shadow?.addEventListener('scroll', onMove, { capture: true, passive: true });
    win?.addEventListener('resize', onMove, { passive: true });
  };
  const unlisten = (): void => {
    if (!listening) return;
    listening = false;
    doc.removeEventListener('scroll', onMove, { capture: true });
    shadow?.removeEventListener('scroll', onMove, { capture: true });
    win?.removeEventListener('resize', onMove);
  };
  const activation = (box: () => Element | null | undefined): Activation => {
    const look = (): Box => {
      try {
        return measure(box());
      } catch {
        return null;
      }
    };
    let start = clock();
    let at = look();
    // A box that is not where it was last measured moved (or was placed) now: the delay starts again from now.
    const moved = (): boolean => {
      const now = look();
      if (sameBox(now, at)) return false;
      at = now;
      start = clock();
      return true;
    };
    // Measured again once the work that made or moved it is done: a button made before it was placed in the page,
    // or moved again by the same work (focus that scrolls it into view, a layout that settles), is measured where
    // the person will see it, and its delay counts from then. Without this the first press would find it moved.
    const settled = (): void => {
      void Promise.resolve().then(moved);
    };
    const self: Watched = {
      check() {
        const was = at;
        moved();
        return was === null || at !== null;
      },
    };
    let ended = false;
    let ref: { deref(): Watched | undefined } | undefined;
    const watch = (): void => {
      if (ended || disposed || (ref !== undefined && watched.has(ref)) || watched.size >= MAX_WATCHED) return;
      ref = typeof WeakRef === 'function' ? new WeakRef(self) : { deref: () => self };
      watched.add(ref);
      listen();
    };
    settled();
    watch();
    return {
      elapsed() {
        if (moved()) return 0;
        if (doc.visibilityState === 'hidden') return 0;
        return Math.max(0, clock() - Math.max(start, seenAt));
      },
      restart() {
        start = clock();
        at = look();
        settled();
        watch();
      },
      measure() {
        moved();
      },
      dispose() {
        ended = true;
        if (ref !== undefined) watched.delete(ref);
        if (watched.size === 0) unlisten();
      },
    };
  };
  // A session that ended keeps the app region inert, whatever dialogs open and close afterwards.
  let held = false;

  // Dialogs, one at a time.
  const queue: Pending[] = [];
  let active: Pending | undefined;
  // Where focus returns once the last queued dialog has closed.
  let restoreTo: Element | null = null;

  const updateLayer = (): void => {
    const busy = active !== undefined;
    if (busy) layer.setAttribute('data-active', '');
    else layer.removeAttribute('data-active');
    if (busy || held) app.setAttribute('inert', '');
    else app.removeAttribute('inert');
  };

  const showNext = (): void => {
    if (active !== undefined || disposed) return;
    const next = queue.shift();
    if (next === undefined) {
      updateLayer();
      return;
    }
    if (next.dismissed) {
      next.resolve(next.spec.dismissValue);
      showNext();
      return;
    }
    active = next;
    present(next);
  };

  const present = (p: Pending): void => {
    if (restoreTo === null) restoreTo = deepActive(doc);
    const dialog = doc.createElement('dialog');
    dialog.className = 'oad-dialog';
    const anchored = p.spec.placement === 'anchor';
    if (anchored) dialog.setAttribute('data-placement', 'anchor');
    let finished = false;
    let unplace: (() => void) | undefined;
    const finish = (value: unknown): void => {
      if (finished) return;
      finished = true;
      unplace?.();
      shown?.dispose();
      dialog.removeEventListener('keydown', onKey);
      dialog.removeEventListener('cancel', onCancel);
      dialog.removeEventListener('close', onClose);
      win?.removeEventListener('focus', enter);
      try {
        if ((dialog as HTMLDialogElement).open && typeof (dialog as HTMLDialogElement).close === 'function') (dialog as HTMLDialogElement).close();
      } catch {
        // Already closed.
      }
      dialog.remove();
      active = undefined;
      updateLayer();
      if (queue.every((q) => q.dismissed)) {
        const target = restoreTo;
        restoreTo = null;
        if (target !== null && target.isConnected && typeof (target as HTMLElement).focus === 'function') {
          try {
            (target as HTMLElement).focus();
          } catch {
            // The element can no longer take focus.
          }
        }
      }
      p.resolve(value);
      showNext();
    };
    p.dismiss = () => finish(p.spec.dismissValue);
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' || event.key === 'Esc') {
        event.preventDefault();
        event.stopPropagation();
        finish(p.spec.dismissValue);
        return;
      }
      if (event.key !== 'Tab') return;
      const list = focusables(dialog);
      if (list.length === 0) {
        event.preventDefault();
        return;
      }
      const current = (shadow?.activeElement ?? doc.activeElement) as HTMLElement | null;
      const first = list[0] as HTMLElement;
      const last = list[list.length - 1] as HTMLElement;
      const inside = current !== null && dialog.contains(current);
      if (event.shiftKey && (!inside || current === first || !list.includes(current as HTMLElement))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (!inside || current === last)) {
        event.preventDefault();
        first.focus();
      }
    };
    const onCancel = (event: Event): void => {
      event.preventDefault();
      finish(p.spec.dismissValue);
    };
    // Any other way the browser closes the dialog counts as dismissing it.
    const onClose = (): void => finish(p.spec.dismissValue);
    // The focus came into the window: the dialog waiting for it becomes modal where it stands and takes the focus.
    const enter = (event: Event): void => {
      if (event.target !== win && event.target !== doc) return;
      win?.removeEventListener('focus', enter);
      if (finished || !dialog.hasAttribute('data-waiting')) return;
      dialog.removeAttribute('data-waiting');
      dialog.setAttribute('aria-modal', 'true');
      dialog.removeAttribute('open');
      try {
        (dialog as HTMLDialogElement).showModal();
      } catch {
        dialog.setAttribute('open', '');
      }
      try {
        content.initialFocus.focus();
      } catch {
        // Focus is best effort in environments without it.
      }
    };
    let shown: Activation | undefined;
    // Set when the content changed: the next time an anchored dialog is placed for its new size, it is measured again.
    let remeasure = false;
    // The room the dialog needs, as last measured, and whether it is held there since the dialog said to press again.
    let room: number | undefined;
    let roomHeld = false;
    p.room = () => {
      if (finished || !contained) return undefined;
      if (roomHeld && room !== undefined) return room;
      room = naturalRoom(dialog, layer) ?? room;
      return room;
    };
    let content: DialogContent;
    try {
      content = p.spec.build({
        done: (v) => finish(v),
        dialog,
        shownFor: () => (shown === undefined ? 0 : shown.elapsed()),
        measure: () => {
          if (finished || shown === undefined) return;
          // Called when the dialog says to press again: the room it needs stays as it was.
          roomHeld = true;
          shown.measure();
          remeasure = anchored;
        },
      });
    } catch (e) {
      active = undefined;
      updateLayer();
      p.resolve(p.spec.dismissValue);
      showNext();
      throw e;
    }
    dialog.setAttribute('aria-labelledby', content.labelledBy);
    if (content.describedBy !== undefined) dialog.setAttribute('aria-describedby', content.describedBy);
    dialog.setAttribute('aria-modal', 'true');
    dialog.appendChild(content.content);
    dialog.addEventListener('keydown', onKey);
    dialog.addEventListener('cancel', onCancel);
    dialog.addEventListener('close', onClose);
    layer.appendChild(dialog);
    updateLayer();
    const d = dialog as HTMLDialogElement;
    let modal = false;
    // Waiting for the focus: open, and nothing more, until the focus comes into this window (`waitForFocus`).
    const waiting = options.waitForFocus === true && !contained && win !== null && typeof doc.hasFocus === 'function' && !doc.hasFocus();
    if (waiting) {
      // The page around stays reachable while it waits: it is not said to be modal until it is.
      dialog.setAttribute('data-waiting', '');
      dialog.removeAttribute('aria-modal');
      dialog.setAttribute('open', '');
      win?.addEventListener('focus', enter);
    } else if (!contained && typeof d.showModal === 'function') {
      try {
        d.showModal();
        modal = true;
      } catch {
        modal = false;
      }
    }
    if (!modal && !waiting) {
      if (typeof d.show === 'function') {
        try {
          d.show();
        } catch {
          dialog.setAttribute('open', '');
        }
      } else dialog.setAttribute('open', '');
    }
    if (anchored) {
      place(dialog, p.spec.anchor);
      // Its content may arrive or change after it opened (a panel that loads, a tab that is longer):
      // it is placed again whenever its size or the window's changes, so it never runs off the window.
      const again = (): void => {
        if (finished) return;
        place(dialog, p.spec.anchor);
        if (remeasure) {
          remeasure = false;
          shown?.measure();
        }
      };
      const Observer = (win as unknown as { ResizeObserver?: new (cb: () => void) => { observe(el: Element): void; disconnect(): void } } | null)?.ResizeObserver;
      const observer = typeof Observer === 'function' ? new Observer(again) : undefined;
      observer?.observe(dialog);
      win?.addEventListener('resize', again);
      unplace = () => {
        observer?.disconnect();
        win?.removeEventListener('resize', again);
      };
    }
    // Measured once it is in place: a dialog that moves or changes size afterwards starts its delay again.
    const measured = content.activationBox;
    shown = activation(measured === undefined ? () => dialog : () => measured() ?? dialog);
    if (waiting) return;
    try {
      content.initialFocus.focus();
    } catch {
      // Focus is best effort in environments without it.
    }
  };

  /** Puts an anchored dialog next to its anchor; a dialog without one stays centred. */
  const place = (dialog: HTMLElement, anchor: DialogSpec<unknown>['anchor']): void => {
    let rect: AnchorRect | null | undefined;
    try {
      rect = anchor?.();
    } catch {
      rect = undefined;
    }
    const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
    if (rect === null || rect === undefined || !finite(rect.top) || !finite(rect.left) || !finite(rect.bottom) || !finite(rect.right) || contained) return;
    const vw = win?.innerWidth ?? 0;
    const vh = win?.innerHeight ?? 0;
    const box = dialog.getBoundingClientRect();
    if (vw <= 0 || vh <= 0 || box.width <= 0) return;
    const at = anchorPosition(rect, box.width, box.height, vw, vh);
    dialog.setAttribute('data-anchored', '');
    dialog.style.setProperty('margin', '0');
    dialog.style.setProperty('top', `${at.top}px`);
    dialog.style.setProperty('left', `${at.left}px`);
  };

  const root: HostRoot = {
    document: doc,
    host,
    shadow,
    element,
    app,
    layer,
    get mode() {
      return mode;
    },
    get problems() {
      return [...problems];
    },
    get disposed() {
      return disposed;
    },
    setDesign(next, nextMode) {
      design = next;
      fixedTokens = undefined;
      if (nextMode !== undefined) requestedMode = nextMode;
      return refresh();
    },
    setTokens(tokens) {
      fixedTokens = tokens;
      return refresh();
    },
    setMode(next) {
      requestedMode = next;
      return refresh();
    },
    dialogRoom() {
      return active?.room?.();
    },
    openDialog<T>(spec: DialogSpec<T>): DialogHandle<T> {
      let resolve!: (value: T) => void;
      const result = new Promise<T>((r) => {
        resolve = r;
      });
      if (disposed) {
        resolve(spec.dismissValue);
        return { result, dismiss() {} };
      }
      const p: Pending = { spec: spec as DialogSpec<unknown>, resolve: resolve as (v: unknown) => void, dismissed: false };
      queue.push(p);
      showNext();
      return {
        result,
        dismiss() {
          if (active === p) p.dismiss?.();
          else if (!p.dismissed) {
            p.dismissed = true;
            const i = queue.indexOf(p);
            if (i >= 0) queue.splice(i, 1);
            p.resolve(p.spec.dismissValue);
          }
        },
      };
    },
    now: () => clock(),
    activation,
    holdApp(next) {
      held = next === true;
      updateLayer();
    },
    activeElement() {
      return shadow !== null ? shadow.activeElement : element.contains(doc.activeElement) ? doc.activeElement : null;
    },
    dispose() {
      if (disposed) return;
      darkQuery?.removeEventListener?.('change', onScheme);
      contrastQuery?.removeEventListener?.('change', onScheme);
      doc.removeEventListener('visibilitychange', onVisibility);
      win?.removeEventListener('focus', onWindowFocus);
      if (fromEntry) {
        for (const type of POINTER_EVENTS) doc.removeEventListener(type, onPointer, { capture: true });
        win?.removeEventListener('blur', onWindowBlur);
        win?.removeEventListener('resize', onWindowResize);
        if (pressTimer !== undefined) win?.clearTimeout(pressTimer);
        pressTimer = undefined;
        mouseGone();
      }
      watched.clear();
      unlisten();
      const waiting = queue.splice(0);
      active?.dismiss?.();
      disposed = true;
      for (const p of [...waiting, ...queue.splice(0)]) p.resolve(p.spec.dismissValue);
      host.remove();
    },
  };
  return root;
}
