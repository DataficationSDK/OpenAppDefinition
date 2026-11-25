/**
 * Every sentence the screen's own chrome can show. Text that comes from the
 * app (its name, a notification's title and body) is cleaned, cut and
 * quoted here (`quoted`) before it is put into a sentence.
 */
import type { ScreenLine } from './types.ts';

/** The caption when a sample answers for the services. */
export const CAPTION_SAMPLED = 'Preview. Sample data stands in for services, and nothing entered here is kept.';
/** The caption when nothing answers for the services. */
export const CAPTION_PLAIN = 'Preview. It reaches no services, and nothing entered here is kept.';

export const OPEN_BUTTON = 'Open in browser';
export const EXPAND_BUTTON = 'Expand';
export const SHRINK_BUTTON = 'Shrink';
/** Put before the app's address when the page shows it as text. */
export const ADDRESS_LEAD = 'The app is at ';
/** The accessible name of the strip. */
export const CAPTION_LABEL = 'About this preview';

/** The tool answered with an error. */
export const QUIET_ERROR = 'This call changed nothing, so there is nothing new to show.';
/** The call was cancelled. */
export const QUIET_CANCELLED = 'The call was cancelled.';
/** The result holds no screen data, or data the page cannot read. */
export const QUIET_NOTHING = 'Nothing to show for this call.';
/** No host answered. */
export const QUIET_NO_HOST = 'This page shows an app inside a chat. On its own it has nothing to show.';

/** What a step is called, by the kind of interaction the app asked for. */
export const STEP_NAMES: Readonly<Record<string, string>> = Object.freeze({
  pickFiles: 'choose a file',
  saveFile: 'save a file',
  share: 'share',
  capturePhoto: 'take a photo',
  captureAudio: 'record sound',
});
/** What a step of a kind the page does not know is called. */
export const UNKNOWN_STEP = 'do that step';

/** Longest name of the app the chrome shows. */
export const MAX_NAME = 64;
/** Longest text of the app (a notification's title and body together, a problem, a reason) quoted in one of the page's sentences, before it is written as a JSON string. */
export const MAX_QUOTED = 120;
/** Longest line the chrome shows. */
export const MAX_LINE = 500;

// Bidirectional controls can reorder the text around them, so app text
// could make the page's own words read differently. They and other
// invisible formatting characters are removed; other controls become spaces.
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u2028\u2029\t\n\r]/gu;
const INVISIBLE = /[\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/gu;

/** Untrusted text made safe to show as text: invisible and direction-changing characters removed, controls made spaces, cut to `max` characters. */
export function cleanText(value: unknown, max: number): string {
  let s = typeof value === 'string' ? value : '';
  s = s.replace(INVISIBLE, '').replace(CONTROL, ' ').replace(/ {2,}/g, ' ').trim();
  const chars = [...s];
  if (chars.length <= max) return s;
  return `${chars.slice(0, Math.max(1, max - 1)).join('')}…`;
}

/**
 * Text of the app inside one of the page's sentences: cleaned, cut to `max`
 * characters, and written as a JSON string, so it is always in quotes and
 * no text of the app can read as a sentence of the page.
 */
export function quoted(value: unknown, max: number = MAX_QUOTED): string {
  return JSON.stringify(cleanText(value, max));
}

/** The line for a step the page cannot offer. */
export function stepLine(step: unknown): string {
  const name = typeof step === 'string' && Object.prototype.hasOwnProperty.call(STEP_NAMES, step) ? STEP_NAMES[step]! : UNKNOWN_STEP;
  return `This preview cannot ${name}. The app itself can: press "${OPEN_BUTTON}".`;
}

/** The line for a notification the app sent: the page's sentence around the app's title and body, joined and quoted. */
export function notificationLine(title: unknown, body?: unknown): string {
  const t = cleanText(title, MAX_LINE);
  const b = cleanText(body, MAX_LINE);
  const joined = b === '' ? t : t === '' ? b : /[.!?:]$/u.test(t) ? `${t} ${b}` : `${t}. ${b}`;
  return `The app sent a notification, which reached nobody: ${quoted(joined)}`;
}

/** The line for the app's own code, which the page cannot run. */
export const CODE_LINE = `This preview cannot run the app's own code. The app itself can: press "${OPEN_BUTTON}".`;

/** The line for a picture the app names by an address on the internet, which the page does not load. */
export const PICTURES_LINE = `This preview does not load pictures from the internet. The app itself does: press "${OPEN_BUTTON}".`;

/** The line for a link of the app that leaves it, which the page does not follow. */
export const LINK_LINE = `This preview does not open links. The app itself does: press "${OPEN_BUTTON}".`;

/** Shown in the place of an app whose data is larger than the page accepts. */
export const TOO_LARGE = `This app is too large to preview here. Press "${OPEN_BUTTON}".`;

/** The line for an app that names a catalog, a design system or an included definition the page does not hold. */
export const BEYOND_LINE = `This preview cannot show an app that uses catalogs, designs or parts beyond the built-in ones. The app itself runs: press "${OPEN_BUTTON}".`;

/** The line when the page has no tools to ask to start the app, and no address of its own to open. */
export function cannotStart(name: unknown): string {
  return `This chat cannot start the app from here. Ask in the chat to open ${quoted(name, MAX_NAME)} in your browser.`;
}

/** The line when `open_app` answered, with an error or with no address of this computer. Nothing of the answer is shown: it is written partly from a definition. */
export const COULD_NOT_OPEN = 'The app could not be opened from here. Ask in the chat to open it in your browser.';

/** The line when no answer to `open_app` arrived within the wait, or the chat product refused the call. */
export function toolsDidNotAnswer(name: unknown): string {
  return `The tools did not answer. Ask in the chat to open ${quoted(name, MAX_NAME)} in your browser.`;
}

/** The text of one of the page's own lines. */
export function lineText(line: ScreenLine): string {
  switch (line.kind) {
    case 'step':
      return stepLine(line.step);
    case 'notification':
      return notificationLine(line.title, line.body);
    case 'code':
      return CODE_LINE;
    case 'pictures':
      return PICTURES_LINE;
    case 'link':
      return LINK_LINE;
    default:
      return '';
  }
}
