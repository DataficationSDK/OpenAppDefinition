/**
 * What could not be drawn on the screens the host sends a person's pages,
 * for whoever runs the host: each screen carries the presenter's
 * diagnostics, in the presenter's own words, which name no value of the
 * app's state, and each `view.expression` among them (a prop, a `when` or a
 * view title that could not be evaluated, and why) is a problem.
 *
 * A distinct problem is logged once, when it is first seen in this start of
 * the app: where (the pointer, and the label of the node where the
 * definition gives one in plain words) and why. While it lasts it is
 * counted, not repeated: at most one more line a minute, with how many of
 * the screens sent in that minute had it, and none once a minute passes
 * without it. When the app stops, a problem that was still counted gets its
 * last count. At most `MAX_FOLLOWED` distinct problems are followed in one
 * start; the screens that have others are counted together, as one more.
 *
 * The work for one screen is a look at its list of diagnostics, which the
 * presenter has already made and bounds: a screen without problems costs a
 * check of an empty list, whatever its size.
 */
import type { Linked } from '@openappdefinition/core';
import type { Clock } from '@openappdefinition/runtime';
import type { LogKind } from './run.ts';
import { terminalText } from './text.ts';

/** Distinct problems followed in one start, at most. */
export const MAX_FOLLOWED = 20;
/** How long a problem is counted before its count is logged, in milliseconds of the app's clock. */
export const COUNT_MS = 60_000;
/** The codes of the problems followed. */
const FOLLOWED_CODES: ReadonlySet<string> = new Set(['view.expression']);
/** The longest message, pointer and part path taken, in characters; a diagnostic with a longer one is not followed. */
const MAX_MESSAGE = 400;
const MAX_POINTER = 300;
const MAX_PART = 200;

/** Since when the last count of a problem counts, by how its minute began. */
const STOPPED_SINCE: Record<'first' | 'count' | 'again', string> = { first: 'since its first line', count: 'since its last count', again: 'since it was seen again' };

/** One problem followed: where, why, and its count since its last line. */
interface Followed {
  /** Where it is, in words, as each of its lines starts. */
  where: string;
  /** Whether it was seen in the minute counted now. */
  lasting: boolean;
  /** When the minute counted now began, in ms of the clock. */
  since: number;
  /** Screens sent before the minute counted now began. */
  before: number;
  /** Screens of this minute that had it. */
  count: number;
  /** How the minute counted now began: at its first line, at its last count, or when it was seen again after it had stopped. */
  began: 'first' | 'count' | 'again';
}

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function text(v: unknown, max: number): string | undefined {
  return typeof v === 'string' && v.length <= max ? v : undefined;
}

/** The definition of the part at `path` of a linked definition, or undefined. */
function partDefinition(linked: Linked | undefined, path: readonly string[]): unknown {
  let at: Linked | undefined = linked;
  for (const name of path) at = at !== undefined && isObject(at.parts) && Object.hasOwn(at.parts, name) ? at.parts[name] : undefined;
  return at?.definition;
}

/** The label a node shows, where the definition gives it in plain words, at the pointer the presenter gave. */
function labelAt(definition: unknown, pointer: string): string | undefined {
  if (!pointer.startsWith('/')) return undefined;
  let at = definition;
  for (const raw of pointer.slice(1).split('/')) {
    const key = raw.replace(/~1/g, '/').replace(/~0/g, '~');
    if (Array.isArray(at)) at = at[Number(key)];
    else if (isObject(at) && Object.hasOwn(at, key)) at = at[key];
    else return undefined;
  }
  const label = isObject(at) && isObject(at['props']) ? at['props']['label'] : undefined;
  return typeof label === 'string' && label.trim() !== '' && !label.startsWith('=') ? label : undefined;
}

/** A count of screens in words. */
function screens(n: number): string {
  return n === 1 ? '1 screen' : `${n} screens`;
}

/**
 * Follows the problems of the screens one start of an app sends its pages,
 * and logs them with the kind `problem`. `screen` is told each screen as it
 * is sent; `close` logs the last counts and stops the clock's timer.
 */
export class ScreenProblems {
  private readonly followed = new Map<string, Followed>();
  /** The screens that had a problem beyond those followed, counted as one more problem. */
  private beyond: Followed | undefined;
  /** Screens sent in this start. */
  private sent = 0;
  private timer: unknown = undefined;
  private timerAt = Number.POSITIVE_INFINITY;
  private closed = false;
  private readonly linked: Linked | undefined;
  private readonly log: (line: string, kind?: LogKind) => void;
  private readonly clock: Clock;

  constructor(linked: Linked | undefined, log: (line: string, kind?: LogKind) => void, clock: Clock) {
    this.linked = linked;
    this.log = log;
    this.clock = clock;
  }

  private now(): number {
    const ms = Date.parse(this.clock.now());
    return Number.isFinite(ms) ? ms : 0;
  }

  /** Where a problem is, in words: the label of the node and its pointer, in the part it belongs to. */
  private where(pointer: string, part: readonly string[]): string {
    const label = pointer === '' ? undefined : labelAt(partDefinition(this.linked, part), pointer);
    const inPart = part.length > 0 ? ` of the part ${terminalText(part.join('.'), MAX_PART)}` : '';
    if (pointer === '') return `the app${inPart}`;
    return `${label === undefined ? 'the node' : JSON.stringify(terminalText(label, 80))} at ${terminalText(pointer, MAX_POINTER)}${inPart}`;
  }

  /** Counts one screen sent to a page, with its diagnostics as the page receives them. */
  screen(diagnostics: readonly unknown[] | undefined): void {
    if (this.closed) return;
    this.sent++;
    if (!Array.isArray(diagnostics) || diagnostics.length === 0) return;
    let at: number | undefined;
    const seen = new Set<string>();
    let beyond = false;
    for (const d of diagnostics) {
      if (!isObject(d)) continue;
      const code = text(d['code'], 64);
      if (code === undefined || !FOLLOWED_CODES.has(code)) continue;
      const message = text(d['message'], MAX_MESSAGE);
      const pointer = d['pointer'] === undefined ? '' : text(d['pointer'], MAX_POINTER);
      const rawPart = d['part'];
      const part = Array.isArray(rawPart) && rawPart.every((p) => typeof p === 'string') && rawPart.join('.').length <= MAX_PART ? (rawPart as string[]) : rawPart === undefined ? [] : undefined;
      if (message === undefined || pointer === undefined || part === undefined) continue;
      const key = `${code}\u0000${part.join('\u0001')}\u0000${pointer}\u0000${message}`;
      // A repeated node has the same problem in each of its copies: the screen counts once.
      if (seen.has(key)) continue;
      seen.add(key);
      at ??= this.now();
      const f = this.followed.get(key);
      if (f !== undefined) {
        this.hit(f, at);
        continue;
      }
      if (this.followed.size >= MAX_FOLLOWED) {
        beyond = true;
        continue;
      }
      const where = this.where(pointer, part);
      this.followed.set(key, { where, lasting: true, since: at, before: this.sent, count: 0, began: 'first' });
      this.log(`problem: ${where}: ${terminalText(message, MAX_MESSAGE)} (${code}); while it lasts, it is counted once a minute`, 'problem');
      this.schedule(at + COUNT_MS);
    }
    if (beyond) {
      at ??= this.now();
      if (this.beyond !== undefined) this.hit(this.beyond, at);
      else {
        this.beyond = { where: `problems beyond the ${MAX_FOLLOWED} followed in this start`, lasting: true, since: at, before: this.sent, count: 0, began: 'first' };
        this.log(`problem: there are more problems than the ${MAX_FOLLOWED} followed in this start; the screens that have others are counted together once a minute while they last`, 'problem');
        this.schedule(at + COUNT_MS);
      }
    }
  }

  /** A screen of a problem already followed. */
  private hit(f: Followed, at: number): void {
    f.count++;
    if (f.lasting) return;
    // It had stopped: a new minute is counted from this screen.
    f.lasting = true;
    f.since = at;
    f.before = this.sent - 1;
    f.began = 'again';
    this.schedule(at + COUNT_MS);
  }

  private all(): Followed[] {
    return this.beyond === undefined ? [...this.followed.values()] : [...this.followed.values(), this.beyond];
  }

  /** Sets the timer for `due` unless one is set for earlier. */
  private schedule(due: number): void {
    if (this.closed || due >= this.timerAt) return;
    if (this.timer !== undefined) this.clock.clearTimer(this.timer);
    this.timerAt = due;
    this.timer = this.clock.setTimer(() => this.tick(), Math.max(0, due - this.now()), 'host:problems');
  }

  /** Logs the count of each problem whose minute is over, and stops counting those that were not seen in it. */
  private tick(): void {
    this.timer = undefined;
    this.timerAt = Number.POSITIVE_INFINITY;
    if (this.closed) return;
    const now = this.now();
    let next = Number.POSITIVE_INFINITY;
    for (const f of this.all()) {
      if (!f.lasting) continue;
      if (f.since + COUNT_MS > now) {
        next = Math.min(next, f.since + COUNT_MS);
        continue;
      }
      if (f.count === 0) {
        f.lasting = false;
        continue;
      }
      this.logCount(f, f.began === 'first' ? 'in the minute after its first line' : 'in the last minute');
      f.began = 'count';
      f.since = now;
      f.before = this.sent;
      f.count = 0;
      next = Math.min(next, now + COUNT_MS);
    }
    if (next !== Number.POSITIVE_INFINITY) this.schedule(next);
  }

  private logCount(f: Followed, when: string): void {
    const of = Math.max(f.count, this.sent - f.before);
    const what = f === this.beyond ? `${f.where} were on` : `${f.where}: the same again on`;
    this.log(`problem: ${what} ${f.count} of the ${screens(of)} sent ${when}`, 'problem');
  }

  /** The app stops: each problem still counted gets its last count, and nothing is counted after. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.timer !== undefined) this.clock.clearTimer(this.timer);
    this.timer = undefined;
    for (const f of this.all()) {
      if (f.lasting && f.count > 0) this.logCount(f, `${STOPPED_SINCE[f.began]}, until the app stopped`);
    }
  }
}
