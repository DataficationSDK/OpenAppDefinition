/**
 * Every sentence the screen's own chrome can show. Text that comes from the
 * app (its name, a notification's title and body) is cleaned, cut and
 * quoted here (`quoted`) before it is put into a sentence.
 */
import { catalogWords, fileHolds } from '@openappdefinition/web';
import type { ScreenLine } from './types.ts';

/** The caption when a sample answers for the services. */
export const CAPTION_SAMPLED = 'Preview. Sample data stands in for services, and nothing entered here is kept.';
/** The caption when nothing answers for the services. */
export const CAPTION_PLAIN = 'Preview. It reaches no services, and nothing entered here is kept.';

export const OPEN_BUTTON = 'Open in browser';
export const DOWNLOAD_BUTTON = 'Download';
/** Said in the strip for a few seconds after the chat product saved the app's file. */
export const DOWNLOADED = 'Downloaded. The file holds the app, not what you entered.';
/**
 * Said in the strip for a few seconds after the chat product saved the
 * app's file: what it holds besides the app, in the phrases the host's page
 * and the playground use (`fileHolds`): how many apps it includes and how
 * many design systems it carries, then, when the app or a copy it carries
 * uses a catalog other than the format's own, that the file opens where
 * that catalog is at hand (`catalogWords`). One the tools could not write
 * the copies into, or one saved without the tools that names an app no copy
 * in it answers, says so and why instead, since it will not open alone.
 * One saved without the tools whose app names a design system of its own
 * that the file does not hold says so after what the file holds
 * (`designNotHeldWords`), before the catalog sentence; when the tools said
 * that they find that design system nowhere, it says that instead
 * (`designNotFoundWords`), and sends the person nowhere, since no Download
 * can put it in the file. `name` is the app's name, for what to do instead.
 */
export function downloadedWords(holds: { included: number; designs?: number; catalogs?: readonly string[]; notCarried?: string; notHanded?: true; designNotHeld?: true; designNotFound?: string }, name: unknown = ''): string {
  if (holds.notCarried !== undefined) return `${DOWNLOADED} It does not hold the apps it includes, so it will not open alone: ${quotedReason(holds.notCarried)}.`;
  // Saved from the result's own data, in a chat that does not pass the page's calls to the tools: the page on this computer writes the one file.
  if (holds.notHanded === true) return `${DOWNLOADED} It does not hold the apps it includes, so it will not open alone: this chat cannot hand this page the apps it includes. For one file that holds them, ask in the chat to open ${quoted(name, MAX_NAME)} in your browser and download it there.`;
  const held = `Downloaded. The file holds ${fileHolds(holds.included, holds.designs ?? 0)}, not what you entered.`;
  const line = holds.designNotFound !== undefined ? `${held} ${designNotFoundWords(holds.designNotFound)}` : holds.designNotHeld === true ? `${held} ${designNotHeldWords(name)}` : held;
  const catalogs = catalogWords(holds.catalogs);
  return catalogs === '' ? line : `${line} ${catalogs}`;
}

/**
 * Said after what the file holds when the page wrote the file from the
 * result's own data and the app names a design system of its own that the
 * file does not hold: the file opens, in the default look.
 */
export function designNotHeldWords(name: unknown): string {
  return `It does not hold its design system, so it opens with the default look. For one file that holds it, ask in the chat to open ${quoted(name, MAX_NAME)} in your browser and download it there.`;
}

/**
 * Said after what the file holds when the page wrote the file from the
 * result's own data and the tools said that they find the design system
 * the app names nowhere: its id in brackets, as the catalog sentence shows
 * a catalog's, when it is given.
 */
export function designNotFoundWords(id: string): string {
  const shown = cleanText(id, 120);
  return `The design system the app names was not found${shown === '' ? '' : ` (${shown})`}, so the app opens with the default look.`;
}

/** A reason the tools gave, as one line without a closing period of its own. */
function quotedReason(reason: string): string {
  return reason.replace(/\s+/gu, ' ').trim().replace(/[.]+$/u, '');
}
/** Said in the strip for a few seconds when the app's file was not saved. */
export const NOT_DOWNLOADED = 'Not downloaded.';
/** What the Download button says while the page puts the file together for longer than a moment: it reads the app's pictures. */
export const DOWNLOAD_GATHERING = 'Preparing…';
/** Said in the strip for a few seconds after the chat product saved a file that lacks pictures the page could not have. */
export function downloadedWithout(missing: number): string {
  return `Downloaded, but ${missing === 1 ? 'one picture' : `${missing} pictures`} could not be read, so the file lacks ${missing === 1 ? 'it' : 'them'}.`;
}
export const EXPAND_BUTTON = 'Expand';
/** What the strip says while a dialog of the host has too little room in the frame to show what it asks, where the chat offers full screen. */
export const ROOM_NEEDED_EXPAND = 'Too little room here to show the question. Press Expand, or Open in browser.';
/** The same, where the chat offers no full screen. */
export const ROOM_NEEDED = 'Too little room here to show the question. Press Open in browser.';
export const SHRINK_BUTTON = 'Shrink';
/** The accessible name of the strip's list of the app's languages. */
export const LANGUAGE_LABEL = 'Language';
/** The first entry of that list: the app follows the person's own languages. */
export const MATCH_DEVICE = 'Match my device';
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
// The joiners U+200C and U+200D stay: Persian spelling and joined emoji need
// them, and they change the order of nothing around them.
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u2028\u2029\t\n\r]/gu;
const INVISIBLE = /[\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/gu;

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

/** Shown in the place of an app whose newest change could not be started, when the page cannot show the version that runs. */
export function notStartedLine(name: unknown): string {
  return `The newest change to ${quoted(name, MAX_NAME)} could not be started, so there is nothing to show here. Ask in the chat to try again.`;
}

/** The line for an app that names a catalog, a design system or an included definition the page does not hold. */
export const BEYOND_LINE = `This preview cannot show an app that uses catalogs, designs or parts beyond the built-in ones. The app itself runs: press "${OPEN_BUTTON}".`;

/** The line when the page has no tools to ask to start the app, and no address of its own to open. */
export function cannotStart(name: unknown): string {
  return `This chat cannot start the app from here. Ask in the chat to open ${quoted(name, MAX_NAME)} in your browser.`;
}

/** The line after the page asked the chat product to open the address an earlier result held: the app there may no longer run. */
export function ifNotOpenLine(name: unknown): string {
  return `If the app does not open, ask in the chat to open ${quoted(name, MAX_NAME)} in your browser.`;
}

/** The line when `open_app` answered, with an error or with no address of this computer. Nothing of the answer is shown: it is written partly from a definition. */
export const COULD_NOT_OPEN = 'The app could not be opened from here. Ask in the chat to open it in your browser.';

/** The line when no answer to `open_app` arrived within the wait, or the chat product refused the call. */
export function toolsDidNotAnswer(name: unknown): string {
  return `The tools did not answer. Ask in the chat to open ${quoted(name, MAX_NAME)} in your browser.`;
}

// The words of the page when it shows the app that runs on this computer.

/** The caption of the app that runs on this computer. */
export const CAPTION_LIVE = 'This is the app itself. What it saves is kept on this computer.';
/** The accessible name of the strip of that app. */
export const CAPTION_LIVE_LABEL = 'About this app';
/** Shown while the page waits for the first answer. */
export const OPENING = 'Opening…';
/** The one line of a page that a later one in the chat took over from. */
export const NEWER_SHOWN = 'A newer version of this app is shown in this chat.';
export const SHOW_HERE_BUTTON = 'Show here';
/** The line when the app is not running. */
export const PAUSED = 'This app is paused.';
export const OPEN_PAUSED_BUTTON = 'Open';
export const TRY_AGAIN_BUTTON = 'Try again';
/** The line when a newer version of the definition exists but could not be started, so the one before runs. */
export const NOT_CURRENT = 'The newest change could not be started, so the version before it is shown.';
/** The line when the calls stopped being answered. */
export const STOPPED_ANSWERING = `The app stopped answering. Press "${TRY_AGAIN_BUTTON}", or ask in the chat to open it.`;
/** The line for a link of the app that leaves it. */
export const LIVE_LINK_LINE = `Links are not opened from here. The app in your browser opens them: press "${OPEN_BUTTON}".`;
/** The line for a picture the app names by an address on the internet. */
export const LIVE_PICTURES_LINE = `Pictures from the internet are not shown here. The app in your browser shows them: press "${OPEN_BUTTON}".`;
/** The line when a screen of the app is too large to be sent to the page. */
export const LIVE_TOO_LARGE = `This screen of the app is too large to show here. Press "${OPEN_BUTTON}".`;
/** The line when the app says it did not open for this person (a permission it needs, or a failure). */
export const LIVE_NOT_OPEN = `The app did not open here. Press "${OPEN_BUTTON}" to see why.`;
/** The line for anything else the host said that was too large to be carried to the page. */
export const LIVE_PART_TOO_LARGE = `The app said something that cannot be shown here. Press "${OPEN_BUTTON}" to see it.`;
/** What the painter is told when a press of the person's did not reach the app. */
export const LIVE_NOT_SENT = 'This did not reach the app. Try again in a moment.';
/** Longest message of the tools the page shows. */
export const MAX_REFUSAL = 300;

export const CANCEL_BUTTON = 'Cancel';

/** The notice while a step of the person's waits (choosing a file, taking a photo, saving, sharing), which cannot be taken in the chat. */
export function stepWaitingLine(step: unknown): string {
  const name = typeof step === 'string' && Object.prototype.hasOwnProperty.call(STEP_NAMES, step) ? STEP_NAMES[step]! : UNKNOWN_STEP;
  return `The app is waiting for you to ${name}. That cannot be done in the chat.`;
}

/** The notice while a permission request waits that is answered in the browser, not here. */
export const ASK_IN_BROWSER = 'The app is asking for your permission. Answer it in your browser.';

/** The notice while a request of the app's to the person waits that this page cannot show (too large to be carried here, or one the sheet cannot show). */
export const ASK_NOT_SHOWN = 'The app is asking you something that cannot be shown here. Answer it in your browser.';

/** The line when the tools refused an answer because its question no longer waits. */
export const NO_LONGER_WAITING = 'That question is no longer waiting.';

/** The line for a notification the app sent: the app's title and body, joined and quoted. */
export function liveNotificationLine(title: unknown, body?: unknown): string {
  const t = cleanText(title, MAX_LINE);
  const b = cleanText(body, MAX_LINE);
  const joined = b === '' ? t : t === '' ? b : /[.!?:]$/u.test(t) ? `${t} ${b}` : `${t}. ${b}`;
  return `The app sent a notification: ${quoted(joined)}`;
}

/** The tools' own words for a refusal, cleaned and cut; a fixed sentence when they gave none. */
export function refusalLine(message: unknown): string {
  const m = cleanText(message, MAX_REFUSAL);
  return m === '' ? 'The app could not be reached from here.' : m;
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

/** What the page says after a refusal of the tools that trying again from here cannot help: the app is not one this page may show any more. */
export const ASK_TO_OPEN = 'Ask in the chat to open it.';

/** The tools' own words for such a refusal, then what to do; nothing is added to words that already say what to ask in the chat. */
export function cannotRetryLine(message: string): string {
  if (/\bask in the chat\b/iu.test(message)) return message;
  return /[.!?]$/u.test(message) ? `${message} ${ASK_TO_OPEN}` : `${message}. ${ASK_TO_OPEN}`;
}
