/**
 * The page's own lines: short sentences shown in a small region above the
 * caption strip for as long as each takes to read, announced politely to
 * assistive technology. A few at once, more waiting in a bounded queue, and
 * the same line twice within a few seconds shown once. A line the pointer
 * rests on stays until the pointer leaves it. The lines take no keyboard
 * focus: they hold no control, and assistive technology reads them as they
 * come.
 */
import type { Clock } from './bridge.ts';
import { cleanText, MAX_LINE } from './words.ts';

/** The shortest time a line stays. */
export const LINE_SHOWN_MS = 6000;
/** How much longer a line stays for each of its characters, in milliseconds; the strip holds its own lines by the same rule. */
export const SHOWN_MS_PER_CHAR = 70;
/** The longest time a line stays while nobody points at it; the strip holds its own lines at most as long. */
export const MAX_SHOWN_MS = 20_000;

/**
 * How long `text` is shown: as long as it takes to read, at
 * `SHOWN_MS_PER_CHAR` for each character, never less than `least` and never
 * more than `MAX_SHOWN_MS`. The lines above the strip and the strip's own
 * lines are both timed by it, each with its own shortest time.
 */
export function shownMs(text: string, least: number): number {
  return Math.min(MAX_SHOWN_MS, Math.max(least, [...text].length * SHOWN_MS_PER_CHAR));
}

/** How long one of the lines above the strip stays while nobody points at it. */
export function lineMs(text: string): number {
  return shownMs(text, LINE_SHOWN_MS);
}
/** Most lines shown at once. */
export const MAX_SHOWN = 3;
/** Most lines waiting to be shown; further ones are dropped. */
export const MAX_WAITING = 10;
/** A line the same as one shown or waiting within this time is not shown again. */
export const SAME_LINE_MS = 5000;
/** Most lines remembered for that comparison. */
const MAX_REMEMBERED = 64;

export interface Lines {
  /** Shows a line, or queues it; false when it was dropped as a repeat or because the queue is full. */
  add(text: string): boolean;
  /** Lines shown now, oldest first. */
  readonly shown: readonly string[];
  /** Lines waiting. */
  readonly waiting: number;
  /** Removes every line and stops every timer. */
  clear(): void;
}

export function createLines(container: HTMLElement, clock: Clock, changed: () => void = () => {}): Lines {
  const doc = container.ownerDocument;
  const shown: { text: string; el: HTMLElement; timer: unknown }[] = [];
  const queue: string[] = [];
  const recent = new Map<string, number>();
  let cleared = false;

  function remember(text: string): void {
    const now = clock.now();
    for (const [t, at] of recent) if (now - at >= SAME_LINE_MS) recent.delete(t);
    recent.delete(text);
    recent.set(text, now);
    while (recent.size > MAX_REMEMBERED) recent.delete(recent.keys().next().value as string);
  }

  /** Whether the pointer rests on `el`, by the browser's own record when the line came under a pointer that did not move. */
  function hovered(el: HTMLElement): boolean {
    try {
      return el.matches(':hover');
    } catch {
      return false;
    }
  }

  function show(text: string): void {
    const el = doc.createElement('p');
    el.className = 'oad-screen-line';
    el.textContent = text;
    container.appendChild(el);
    const entry = { text, el, timer: undefined as unknown };
    let pointed = false;
    let due = false;
    const leave = (): void => {
      const i = shown.indexOf(entry);
      if (i < 0) return;
      shown.splice(i, 1);
      el.remove();
      const next = queue.shift();
      if (next !== undefined && !cleared) {
        show(next);
        remember(next);
      }
      changed();
    };
    // A line the pointer rests on stays while it rests there, and leaves as the pointer leaves once its time is up.
    el.addEventListener('pointerenter', () => {
      pointed = true;
    });
    el.addEventListener('pointerleave', () => {
      pointed = false;
      if (due) leave();
    });
    entry.timer = clock.setTimeout(() => {
      if (pointed || hovered(el)) {
        due = true;
        return;
      }
      leave();
    }, lineMs(text));
    shown.push(entry);
  }

  return {
    add(raw) {
      if (cleared) return false;
      const text = cleanText(raw, MAX_LINE);
      if (text === '') return false;
      const at = recent.get(text);
      if (at !== undefined && clock.now() - at < SAME_LINE_MS) return false;
      if (shown.some((s) => s.text === text) || queue.includes(text)) return false;
      if (shown.length < MAX_SHOWN) {
        show(text);
        remember(text);
        changed();
        return true;
      }
      if (queue.length >= MAX_WAITING) return false;
      queue.push(text);
      remember(text);
      return true;
    },
    get shown() {
      return shown.map((s) => s.text);
    },
    get waiting() {
      return queue.length;
    },
    clear() {
      cleared = true;
      for (const s of shown.splice(0)) {
        clock.clearTimeout(s.timer);
        s.el.remove();
      }
      queue.length = 0;
      recent.clear();
    },
  };
}
