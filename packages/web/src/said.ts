/**
 * What the app says it did, as the host shows it for a moment after the
 * person's own act: the `done` message of the action a handler ran (core
 * section 12.2, "Saying what was done").
 *
 * - One short line in the host layer, outside the view, so that it is still
 *   there when the handler went on to navigate. The words are the app's,
 *   cleaned and cut, set in plain text inside the app's own quiet frame as
 *   a notice sets them, never as markup or a link.
 * - It appears without moving anything: at the foot of the region the views
 *   are drawn in, centred on it, so that it covers neither the app's
 *   navigation nor App info, and raised above the control that was pressed
 *   when that control would be under it. The notices are at the top of the
 *   page, and while a host dialog is open the message waits under it, out of
 *   sight.
 * - One message shows at a time: a newer one takes the older one's place.
 * - It leaves by itself once it has been in view for `stayMs`
 *   (`SAID_STAY_MS`, four seconds) with neither the pointer nor the focus on
 *   it; while the page is hidden or a host dialog is open its time waits,
 *   and it starts again in full once it is in view. A person can dismiss it.
 * - It is announced politely to assistive technology and never takes the
 *   focus. It fades in and out, briefly, unless the person asks for reduced
 *   motion.
 */
import { displayText, elements, exactString } from './dom.ts';
import { ordered } from './text-order.ts';
import type { HostRoot } from './root.ts';

/** How long a message stays in view, in milliseconds, before it leaves by itself. */
export const SAID_STAY_MS = 4000;
/** The longest message shown, in characters; a host has cut a longer one already. */
const MAX_CHARS = 200;
/** How long the message takes to fade out, matching the stylesheet's standard duration. */
const FADE_MS = 200;
/** Space kept between the message and what it stays clear of, and the edges of the window. */
const GAP = 12;
/** The widest the message is drawn, in pixels. */
const MAX_WIDTH = 576;

export const SAID_WORDS = Object.freeze({
  dismiss: 'Dismiss this message',
});

/** A rectangle in the window's coordinates. */
interface Box {
  top: number;
  bottom: number;
  left: number;
  right: number;
  width: number;
  height: number;
}

export interface SaidOptions {
  /** The region the views are drawn in: the message is centred at its foot. Default: the window. */
  area?: () => Element | null;
  /** How long a message stays in view before it leaves by itself. Default `SAID_STAY_MS`. */
  stayMs?: number;
  /** Whether the page is hidden. Default: `document.visibilityState`. */
  hidden?: () => boolean;
  /** Whether the person asks for reduced motion. Default: the `prefers-reduced-motion` media query. */
  reducedMotion?: () => boolean;
  /** The clock of the message's time. Default `setTimeout` and `clearTimeout`. */
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  /** The language the app is shown in, set as `lang` on the app's words. Default: none. */
  language?: () => string | null;
}

export interface Said {
  /** Shows what the app said, in place of a message shown now. `near` is the control that was pressed. */
  show(message: unknown, near?: Element | null): void;
  /** Takes the message down at once. */
  dismiss(): void;
  /** The message shown now, or `null`. */
  shown(): string | null;
  dispose(): void;
}

/** The app's words on one line, cleaned and cut. */
function oneLine(value: unknown): string {
  return displayText(String(value ?? '').replace(/\s+/g, ' ').trim(), MAX_CHARS).text;
}

function rectOf(el: Element | null | undefined): Box | null {
  if (el === null || el === undefined || !el.isConnected) return null;
  try {
    const r = el.getBoundingClientRect();
    return r.width === 0 && r.height === 0 ? null : { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height };
  } catch {
    return null;
  }
}

/** Creates the line in the host layer of `root` that says what the app did. */
export function createSaid(root: HostRoot, options: SaidOptions = {}): Said {
  const doc = root.document;
  const win = doc.defaultView as (Window & typeof globalThis) | null;
  const e = elements(doc);
  const { h } = e;
  const stayMs = options.stayMs ?? SAID_STAY_MS;
  const setTimer = options.setTimer ?? ((fn: () => void, ms: number) => (win ?? globalThis).setTimeout(fn, ms));
  const clearTimer = options.clearTimer ?? ((handle: unknown) => (win ?? globalThis).clearTimeout(handle as ReturnType<typeof setTimeout>));
  const hidden = options.hidden ?? (() => doc.visibilityState === 'hidden');
  const reduced =
    options.reducedMotion ??
    ((): boolean => {
      try {
        return win?.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
      } catch {
        return false;
      }
    });

  const live = h('div', { class: 'oad-visually-hidden', attrs: { role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' } });
  // The app's words: plain text in the app's quiet frame, as a notice sets them, so that they cannot read as the host's.
  const text = h('p', { class: 'oad-toast-title oad-said-text' });
  const words = h('div', { class: 'oad-toast-words oad-said-words', attrs: { 'data-source': 'app' } }, text);
  const dismiss = h('button', { class: 'oad-btn oad-btn--quiet oad-icon-btn oad-said-dismiss', attrs: { type: 'button', 'aria-label': SAID_WORDS.dismiss, 'data-action': 'dismiss-said' } }, '✕');
  const box = h('div', { class: 'oad-said', attrs: { hidden: true } }, words, dismiss);
  root.layer.append(box, live);

  let current: string | null = null;
  let near: Element | null = null;
  let timer: unknown;
  let fading: unknown;
  let pointer = false;
  let focus = false;
  let disposed = false;

  const inView = (): boolean => !hidden() && !root.layer.hasAttribute('data-active');

  const stop = (): void => {
    if (timer !== undefined) clearTimer(timer);
    timer = undefined;
  };

  const takeDown = (): void => {
    stop();
    if (fading !== undefined) clearTimer(fading);
    fading = undefined;
    box.hidden = true;
    box.removeAttribute('data-leaving');
    text.textContent = '';
    box.removeAttribute('title');
    current = null;
    near = null;
    pointer = false;
    focus = false;
  };

  /** Leaves with a short fade, or at once when the person asks for reduced motion. */
  const leave = (): void => {
    stop();
    if (current === null) return;
    if (reduced()) {
      takeDown();
      return;
    }
    box.setAttribute('data-leaving', '');
    fading ??= setTimer(() => {
      fading = undefined;
      takeDown();
    }, FADE_MS);
  };

  /** Its time runs only while it is in view and nothing holds it; it starts again in full once it is. */
  const run = (): void => {
    if (current === null || fading !== undefined) return;
    if (!inView() || pointer || focus) {
      stop();
      return;
    }
    timer ??= setTimer(() => {
      timer = undefined;
      leave();
    }, stayMs);
  };

  /**
   * Centred at the foot of the region the views are in, and as wide as the
   * words need within it; raised above the pressed control when that
   * control would be under it, when it still fits in the window above it.
   */
  const place = (): void => {
    const vw = win?.innerWidth ?? 0;
    const vh = win?.innerHeight ?? 0;
    const area = rectOf(options.area?.() ?? null);
    const left = Math.max(0, area?.left ?? 0);
    const right = Math.min(vw > 0 ? vw : Infinity, area?.right ?? vw);
    const width = right - left;
    box.style.removeProperty('bottom');
    if (Number.isFinite(width) && width > 0) {
      box.style.setProperty('left', `${Math.round(left + width / 2)}px`);
      box.style.setProperty('max-width', `${Math.round(Math.max(0, Math.min(MAX_WIDTH, width - 2 * GAP - 4)))}px`);
    } else {
      box.style.removeProperty('left');
      box.style.removeProperty('max-width');
    }
    const pressed = rectOf(near);
    const at = rectOf(box);
    if (pressed === null || at === null || vh <= 0) return;
    const under = pressed.left < at.right + GAP && pressed.right > at.left - GAP && pressed.top < at.bottom + GAP && pressed.bottom > at.top - GAP;
    const above = pressed.top - GAP - at.height;
    if (under && above >= GAP) box.style.setProperty('bottom', `${Math.round(vh - pressed.top + GAP)}px`);
  };

  const onVisibility = (): void => run();
  doc.addEventListener('visibilitychange', onVisibility);
  const onResize = (): void => {
    if (current !== null) place();
  };
  win?.addEventListener('resize', onResize);
  // A host dialog covers the message: its time waits for the dialog to close.
  const MO = (win as { MutationObserver?: typeof MutationObserver } | null)?.MutationObserver;
  const watcher = MO === undefined ? undefined : new MO(() => run());
  watcher?.observe(root.layer, { attributes: true, attributeFilter: ['data-active'] });

  // The pointer or the focus on the message holds it, and its time starts again in full once neither is.
  box.addEventListener('pointerenter', () => {
    pointer = true;
    run();
  });
  box.addEventListener('pointerleave', () => {
    pointer = false;
    run();
  });
  box.addEventListener('focusin', () => {
    focus = true;
    run();
  });
  box.addEventListener('focusout', (event: Event) => {
    const next = (event as FocusEvent).relatedTarget as Node | null;
    if (next !== null && box.contains(next)) return;
    focus = false;
    run();
  });
  dismiss.addEventListener('click', () => takeDown());

  return {
    show(message, pressed) {
      if (disposed) return;
      const line = oneLine(message);
      if (line === '') return;
      // A newer message takes the older one's place, and its time starts in full.
      stop();
      if (fading !== undefined) clearTimer(fading);
      fading = undefined;
      box.removeAttribute('data-leaving');
      current = line;
      near = pressed ?? null;
      let lang: string | null = null;
      try {
        lang = options.language?.() ?? null;
      } catch {
        lang = null;
      }
      text.replaceChildren(ordered(e, line, undefined, lang));
      box.setAttribute('title', exactString(line, 2000));
      box.hidden = false;
      place();
      // Said again even when the words are the same as last time's.
      live.textContent = '';
      void Promise.resolve().then(() => {
        if (current === line) live.textContent = line;
      });
      run();
    },
    dismiss: () => takeDown(),
    shown: () => current,
    dispose() {
      if (disposed) return;
      disposed = true;
      takeDown();
      watcher?.disconnect();
      doc.removeEventListener('visibilitychange', onVisibility);
      win?.removeEventListener('resize', onResize);
      box.remove();
      live.remove();
    },
  };
}
