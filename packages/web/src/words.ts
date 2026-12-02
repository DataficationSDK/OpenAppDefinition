/**
 * Plain-language wording the host writes itself. Nothing here takes text an
 * app or provider wrote and turns it into host wording: identifiers are
 * returned separately so callers can show them as identifiers.
 */
import { describePeriod } from '@openappdefinition/grants';
import type { Principal } from '@openappdefinition/grants';
import { clean, exactString } from './dom.ts';

const DURATION = /^P(?!$)(?:(\d+)Y)?(?:(\d+)M)?(?:(\d+)W)?(?:(\d+)D)?(?:T(?=\d)(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/;
const UNITS = ['year', 'month', 'week', 'day', 'hour', 'minute', 'second'] as const;

function joinWords(items: readonly string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** `P9M` reads "9 months", `P1DT12H` reads "1 day and 12 hours". Undefined when it is not a duration. */
export function durationWords(duration: string): string | undefined {
  if (typeof duration !== 'string' || duration.length > 64) return undefined;
  const m = DURATION.exec(duration);
  if (m === null) return undefined;
  const parts: string[] = [];
  UNITS.forEach((unit, i) => {
    const raw = m[i + 1];
    if (raw === undefined) return;
    const n = Number(raw);
    if (n === 0) return;
    parts.push(`${raw} ${unit}${n === 1 ? '' : 's'}`);
  });
  return parts.length === 0 ? undefined : joinWords(parts);
}

/** "up to 8 times a day", "at most once an hour". */
export function rateWords(rate: { count: number; per: string }): string {
  const period = describePeriod(rate.per);
  const count = Number.isFinite(rate.count) ? Math.floor(rate.count) : 0;
  return count === 1 ? `at most once ${period}` : `up to ${count} times ${period}`;
}

export type Sensitivity = 'low' | 'medium' | 'high';

/** Unknown or missing sensitivity is treated as high, never lower. */
export function sensitivityOf(value: unknown): Sensitivity {
  return value === 'low' || value === 'medium' ? value : 'high';
}

export const SENSITIVITY_WORDS: Record<Sensitivity, string> = {
  low: 'Low sensitivity',
  medium: 'Medium sensitivity',
  high: 'High sensitivity',
};

export interface PricingWords {
  model: 'free' | 'paid' | 'metered' | 'unknown';
  text: string;
}

/** Words for a provider's pricing. An unknown model is shown as possibly paid, never as free. */
export function pricingWords(pricing: unknown): PricingWords | undefined {
  if (pricing === undefined || pricing === null) return undefined;
  const model = typeof pricing === 'object' ? (pricing as { model?: unknown }).model : undefined;
  switch (model) {
    case 'free':
      return { model: 'free', text: 'Free of charge.' };
    case 'paid':
      return { model: 'paid', text: 'Paid: this provider charges for this service.' };
    case 'metered':
      return { model: 'metered', text: 'Metered: this provider charges according to how much it is used.' };
    default:
      return { model: 'unknown', text: 'This provider gives pricing this host does not recognise. It may charge for use.' };
  }
}

/** "Alice", "Helper, an agent acting for Alice", "the app itself". Names are the host's record of the principal. */
export function principalWords(p: Principal | { id: string; kind: string; name?: string; onBehalfOf?: unknown } | null | undefined, depth = 0): string {
  if (p === null || p === undefined || typeof p !== 'object') return 'no one recorded';
  if (depth > 4) return 'someone further along the chain';
  const name = exactString(typeof p.name === 'string' && p.name.trim() !== '' ? p.name : String(p.id), 120);
  const behalf = p.onBehalfOf as Principal | { id: string; kind: string; name?: string } | null | undefined;
  switch (p.kind) {
    case 'person':
      return behalf ? `${name}, acting for ${principalWords(behalf, depth + 1)}` : name;
    case 'agent':
      return behalf ? `${name}, an agent acting for ${principalWords(behalf, depth + 1)}` : `${name}, an agent`;
    case 'app':
      return 'the app itself';
    default:
      return name;
  }
}

/** `transactions.read` style contract names into words: `accounts` reads "Accounts". */
export function titleCase(name: string): string {
  const spaced = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[-_]+/g, ' ');
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/**
 * A scope's description as a title a person takes in at a glance: the text
 * up to its first colon or full stop, cut at a word to about `max`
 * characters if it is still longer (a fifth more is kept whole, so a title
 * is not cut a word before its end). `rest` is what the title leaves out, as
 * a sentence of its own (the whole text when the title had to be cut).
 */
export function shortTitle(text: unknown, max = 60): { title: string; rest: string } {
  const one = clean(typeof text === 'string' ? text : '', 2000).replace(/\s+/g, ' ').trim();
  const stop = /[:.](?=\s|$)/.exec(one);
  let title = (stop === null ? one : one.slice(0, stop.index)).trim();
  let rest = stop === null ? '' : one.slice(stop.index + 1).trim();
  const chars = Array.from(title);
  // About `max`: a title only a few words longer is kept whole rather than cut just before its end.
  if (chars.length > max + Math.round(max / 5)) {
    const cut = chars.slice(0, max - 1).join('');
    const space = cut.lastIndexOf(' ');
    title = `${(space >= max / 2 ? cut.slice(0, space) : cut).replace(/[\s,;]+$/, '')}…`;
    rest = one;
  }
  if (rest !== '') {
    rest = rest.charAt(0).toUpperCase() + rest.slice(1);
    if (!/[.!?…]$/.test(rest)) rest = `${rest}.`;
  }
  return { title, rest };
}

/** What a request to run the app's own code lets it do, and the plain line under it. */
export const CODE_TITLE = 'Run its own code';
export const CODE_LINE = 'In a sandbox, with no network and no access to your files.';

/** `com.example.finance:accounts` split into catalog and contract name. */
export function splitContract(contract: string): { catalog: string; name: string } {
  const i = contract.lastIndexOf(':');
  return i < 0 ? { catalog: '', name: contract } : { catalog: contract.slice(0, i), name: contract.slice(i + 1) };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "13 Nov 2026, 10:34:22 UTC": deterministic, so two people see the same time. */
export function timeWords(datetime: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?Z$/.exec(datetime);
  if (m === null) return clean(datetime, 64);
  return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1] ?? m[2]} ${m[1]}, ${m[4]}:${m[5]}:${m[6]} UTC`;
}

/** Every quotation mark, and every character that looks like one. */
const QUOTE_LIKE = /["'`\u00ab\u00bb\u00b4\u02b9-\u02bc\u02c8\u02ca\u02cb\u02dd\u05f3\u05f4\u2018-\u201f\u2032-\u2037\u2039\u203a\u275b-\u2760\u276e\u276f\u2e42\u301d-\u301f\uff02\uff07\u{1f676}-\u{1f678}]/gu;
/** A plain or typographic apostrophe between two letters, as in “Pat’s”. */
const APOSTROPHE = /(?<=\p{L})['\u2019](?=\p{L})/gu;

/**
 * Text of an app, an agent or a person with every quotation mark, and
 * every character that looks like one, removed, so that it cannot close
 * the host's quotation around it and seem to go on in the host's words.
 * An apostrophe inside a word stays (as the typographic one).
 */
export function unquoted(text: string): string {
  return text.replace(APOSTROPHE, '\u0000').replace(QUOTE_LIKE, '').replace(/\u0000/g, '\u2019');
}

/**
 * Text of an app, an agent or a person as a quotation inside the host's own
 * words: cleaned as a string is (`exactString`: no direction marks), with its
 * quotation marks removed.
 */
export function quotedText(text: unknown, max = 2000): string {
  return `\u201c${unquoted(exactString(text, max))}\u201d`;
}

/** The one line a page shows while its host stops in order to start again, until the page opens again by itself. */
export const RETURNING_WORDS = 'Updating. This page opens again by itself.';

/**
 * The one line a page shows once it stopped looking for its app without
 * finding it at its address. It does not invite a reload: by then another
 * program may answer at that address.
 */
export const STOPPED_LOOKING_WORDS = 'The app did not come back at this address. Open it again from where you started it.';

/**
 * The quiet line a page shows when something the person did needed their
 * confirmation and ended unconfirmed without their answering no on this
 * page: the question was withdrawn, answered elsewhere, or went unanswered.
 */
export const NOT_CONFIRMED_WORDS = 'Not confirmed, so nothing was done.';

/** The line a page shows while the connection to its host is lost and it looks for the app again. */
export const CONNECTION_LOST_WORDS = 'The connection to this app was lost. Trying again\u2026';

/**
 * Why a session ended, in the host's words. The reasons are the
 * presenter's (`surface.end.reason`, from the runtime): `disposed`,
 * `access`, `dismissed`, `updated` and `stopped`; any other reason, or none,
 * gets the general sentence.
 */
export function endedWords(reason: unknown): string {
  switch (reason) {
    case 'disposed':
      return 'It was closed.';
    case 'access':
      return 'Your access to it ended.';
    case 'dismissed':
      return 'Its owner removed your access.';
    case 'updated':
      return 'Its owner updated it. Open it again to use the new version.';
    case 'stopped':
      return 'It stopped on this computer.';
    default:
      return 'You no longer have access to it, or it was closed.';
  }
}

/**
 * An app's name as a name inside the host's own sentence: cleaned, on one
 * line, shortened to `max` characters, in quotation marks. It is never used
 * as a button label or an instruction.
 */
export function quotedName(name: unknown, max = 40): string {
  const one = nameText(name, max);
  return one === null ? 'this app' : `“${one}”`;
}

/**
 * An app's name as `quotedName` shows it, without the quotation marks, for a
 * sentence of the host that holds the name in an element of its own; `null`
 * when the name is empty. Cleaned as a string is: no direction marks.
 */
export function nameText(name: unknown, max = 40): string | null {
  const one = unquoted(exactString(typeof name === 'string' ? name : '', 400)).replace(/\s+/g, ' ').trim();
  if (one === '') return null;
  const chars = Array.from(one);
  if (chars.length <= max) return one;
  // Shortened at a word where one ends close to the limit.
  const cut = chars.slice(0, max - 1).join('');
  const space = cut.lastIndexOf(' ');
  return `${(space >= max - 12 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** File sizes in plain words. */
export function sizeWords(bytes: unknown): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${Math.round(bytes)} bytes`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * The host dialog for copying text the app gave, shown when the browser
 * copies only from a press of the person's: who asks, why the press is
 * asked for, and the button that copies.
 */
export const COPY_STEP_WORDS = Object.freeze({
  heading: (app: string): string => `${app} asks to copy text to your clipboard`,
  lead: 'This browser copies only when you press something on the page. Press Copy to put this text on your clipboard.',
  label: 'The text it copies',
  act: 'Copy',
});

/** The host dialog for pasting, shown when the browser reads the clipboard only from a press of the person's. */
export const PASTE_STEP_WORDS = Object.freeze({
  heading: (app: string): string => `${app} asks to paste what is on your clipboard`,
  lead: 'What is on your clipboard may have come from other apps. It is given to the app only when you press Paste.',
  act: 'Paste',
});

/**
 * What the host says about the app's notifications: on a notice at the top
 * of the page, in the Notifications part of App info, and in the browser's
 * own notification while the page is in the background. The app's own
 * words (a title, a body) are never put into these sentences.
 */
export const NOTIFICATION_WORDS = Object.freeze({
  /** The accessible name of the notices on the page. */
  region: 'Notifications',
  open: 'Open',
  dismiss: 'Dismiss notification',
  /** The one line under the notices for those beyond the ones shown. */
  more: (n: number): string => (n === 1 ? '1 more notification' : `${n} more notifications`),
  /** What assistive technology is told as a notice appears. */
  announce: (app: string, title: string): string => `Notification from ${app}: ${title}`,
  /** A notification sent for the person by someone else who uses the app. */
  sentBy: (name: string): string => `Sent by ${name}`,
  /** A notification an agent's work sent: who it acts for (`null` for the person reading) and the agent. */
  agent: (forName: string | null, agent: string): string => `An agent acting for ${forName ?? 'you'} started this: ${agent}.`,
  isNew: 'New',
  /** The line above the list in App info. */
  listLead: (app: string): string => `What ${app} sent you, newest first.`,
  none: 'No notifications.',
  unreadable: 'Notifications could not be read.',
  clear: 'Clear all',
  /** The one control that asks the browser to show notifications while the page is in the background. */
  background: 'Also show notifications when this page is in the background',
  backgroundOn: 'Notifications also show when this page is in the background.',
  backgroundBlocked: 'This browser does not show notifications from this page. That can be changed in the browser’s settings for this site.',
  /** The browser's own notification that stands for several. */
  folded: (n: number): string => `${n} new notifications`,
});

/**
 * What the host says about the app's main navigation: the control that
 * folds the sidebar to a strip of icons and opens it again, the control
 * that opens the sections as a panel on a narrow window, and the line for
 * sections that were left out. The app's own labels are never put into
 * these sentences.
 */
export const NAVIGATION_WORDS = Object.freeze({
  /** The folding control's name while the sidebar is open: what pressing it does. */
  fold: 'Fold the navigation to icons',
  /** The folding control's name while the sidebar is folded. */
  unfold: 'Open the navigation',
  /** Read before the chosen section on the control that opens the panel on a narrow window. */
  sections: 'Main sections:',
  /** The one line at the end for sections that were left out. */
  more: (n: number): string => `${n} more not shown`,
  /** The same, as the folded strip shows it. */
  moreShort: (n: number): string => `+${n}`,
});
