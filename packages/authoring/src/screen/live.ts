/**
 * The app that runs on this computer, painted in the page. The page holds
 * no runtime here: the instance runs in the process of the tools, with its
 * data on disk, as it runs for the browser version. The page draws the
 * trees the instance sends and carries each press back, with the web
 * package's shell and a session over a transport that sends each session
 * message as one `app_view` call through the chat product
 * (`LiveTransport` below), as the browser page does over HTTP.
 *
 * The tools cannot call the page, so the page asks (`app_view` with no
 * message). While it can be seen and something happened in the last two
 * minutes, its question says that it may wait at the tools, up to
 * `HELD_QUESTION_MS`: the tools answer it once there is something new to
 * show (a tree, something the host said, a request, the app's end), or
 * with nothing new once the wait is over, and the page asks again as soon
 * as it has the answer. So what the app changes by itself is drawn soon
 * after it happens, at most about ten times a second, the least gap the
 * tools keep between two trees they give a page. Where the chat product
 * does not let a call wait (such a question fails, is refused, or comes
 * back early with nothing new `EARLY_ANSWERS` times in a row), the page
 * asks once a second instead, for the rest of its life, and says nothing of
 * it; a press the chat product refused at once beside such a question is
 * sent again once the question was answered. Otherwise the page asks every
 * five seconds, every thirty seconds while the app is paused (one answer
 * that says paused while the app ran is asked again after a second, and
 * only a second one shows the pause), never while the document is hidden,
 * the frame is out of view or the page is folded, and at once when it is
 * seen again. A page nobody is looking at asks for nothing: a frame that is out
 * of view when it starts makes its first call, which may start the app,
 * only once it comes into view (or the person presses or types in it), and
 * shows nothing but its strip until then. At most one such call is in
 * flight. What the person does is sent whatever is in flight, in the order
 * they did it, each session message in a call of its own: at most
 * `MESSAGES_ON_THE_WAY` of them are on their way at once, and the next
 * waits its turn, up to `MAX_WAITING_MESSAGES` of them. A message the tools
 * refused as busy, which never reached the app, is sent again after
 * `BUSY_RETRY_MS`, ahead of those that wait behind it. Answers may come
 * back in any order: a tree is
 * drawn only when it is newer than the one drawn, each result goes to the
 * request it answers, and an answer from a run of the app the page has
 * left is dropped. What waits to be sent for a session the page left, or
 * once the page stopped, is dropped.
 *
 * What the host asks the person comes in the answers (`host`). A permission
 * request is put to the person with the web package's sheet, and its answer
 * goes back only after a press of the person's own on the sheet (see
 * `bridge.ts`, rule 6): any press on the sheet that is not the person's
 * (an event the page made itself) is stopped before the sheet sees it. A
 * sheet whose request was withdrawn, or whose run of the app the page left,
 * closes at once with nothing answered. So does every sheet when the page
 * takes the app as paused: what was asked is forgotten, no sheet is shown
 * while it is paused, and once it runs again what still waits is shown
 * again, as every answer for a running app lists it. A step the page cannot take
 * (choosing, saving or sharing a file, a photo, a recording) is put to every
 * page of the person, so the page never answers it by itself: its notice
 * says that the step waits, with `Open in browser` (a page of the app opened
 * there is asked the same step) and `Cancel`, whose press answers it as not
 * taken. A request this page cannot show (too large to be carried here, or
 * one the sheet cannot show) is never answered from here: its notice says it
 * waits, with `Open in browser`, until it is withdrawn or the run is left.
 * A button of the notice is disabled while what its press started is under
 * way, and can be pressed again once that has ended.
 *
 * While the app is paused, and while a step of the person's waits (the app
 * does no other work until the step ends), the app is held: its region is
 * inert and dimmed, so nothing in it can be pressed, typed in or reached
 * with the keyboard, while the notice and its buttons, outside the region,
 * can. The hold is worked out from its reasons each time one of them
 * changes (`hold`), so that ending one never releases the app while another
 * still holds it. While a permission sheet is open over a waiting step, the
 * region is not dimmed, so that the sheet in it can be answered; the app
 * under the sheet stays inert all the same.
 *
 * Each answer of `app_view` for a running app says where answers are given
 * (`answers`): `here`, or `browser` when the tools would refuse them on this
 * connection. Anything else is read as `browser`, and so is every answer
 * after an `app_answer` refused as `not-here`. While answers are given in
 * the browser, the page shows no sheet and offers no `Cancel`: its notice
 * says what waits, with `Open in browser`.
 *
 * The page keeps what it does for hostile content in the preview: no
 * element holds an address the app chose; links that leave the app are
 * held and pictures from the internet are not loaded, each said once.
 *
 * For an app that carries its texts in languages of its own (its definition
 * says so, or a tree it sends does), every call that begins a session says
 * where the person is: their languages and their time zone. When the chat's
 * host says another locale or time zone, the page begins a new session,
 * whose first call says it, and the app follows. A language the person
 * chooses from the frame's entry goes to the tools in a call of its own;
 * each answer says the choice the tools keep for the app, which the entry
 * marks, and each tree the language it is shown in, which the frame's name
 * and the entry's face follow.
 */
import { encodeBase64, fixedText } from '@openappdefinition/core';
import type { Definition } from '@openappdefinition/core';
import { connectSession, surfaceForm } from '@openappdefinition/view';
import type { RemoteSession, ViewSession, ViewTransport } from '@openappdefinition/view';
import { createShell, sectionsOf } from '@openappdefinition/web';
import type { FileAccess, MountOptions, Shell } from '@openappdefinition/web';
import { holdPresses } from './app.ts';
import { MAX_VIEW_LANGUAGES, VIEW_TAG, VIEW_ZONE } from './bridge.ts';
import type { Answer, Bridge } from './bridge.ts';
import { MAX_KEPT, MAX_KEPT_CHARS } from './carried.ts';
import { NOTICE_PRESS_MS } from './frame.ts';
import type { Chrome, NoticeButton } from './frame.ts';
import type { ScreenClock } from './frame-height.ts';
import type { Lines } from './frame-lines.ts';
import type { LanguagesShown } from './types.ts';
import { measureData } from './frame-run.ts';
import type { RoomRoot } from './frame-room.ts';
import {
  ASK_NOT_SHOWN,
  LIVE_PART_TOO_LARGE,
  LIVE_LINK_LINE,
  LIVE_NOT_OPEN,
  LIVE_NOT_SENT,
  LIVE_PICTURES_LINE,
  LIVE_TOO_LARGE,
  liveNotificationLine,
  ASK_IN_BROWSER,
  CANCEL_BUTTON,
  NEWER_SHOWN,
  NO_LONGER_WAITING,
  NOT_CURRENT,
  OPEN_BUTTON,
  OPEN_PAUSED_BUTTON,
  OPENING,
  PAUSED,
  refusalLine,
  SHOW_HERE_BUTTON,
  STOPPED_ANSWERING,
  stepWaitingLine,
  TRY_AGAIN_BUTTON,
  cleanText,
  cannotRetryLine,
  MAX_LINE,
} from './words.ts';

/** How long the page waits for the answer to its first call before it shows the preview instead. */
export const FIRST_CALL_WAIT_MS = 20_000;
/** How long the page waits for the answer to any later call before it says the app stopped answering. */
export const CALL_WAIT_MS = 30_000;
/** How often the page asks while it can be seen and something happened lately, where the chat product does not let its question wait. */
export const FAST_POLL_MS = 1000;
/** How often the page asks otherwise. */
export const SLOW_POLL_MS = 5000;
/** How long something that happened keeps the fast pace. */
export const ACTIVE_MS = 120_000;
/** How often the page asks while the app is paused. */
export const ASLEEP_POLL_MS = 30_000;
/**
 * How long, in milliseconds, a question asked at the fast pace may wait at
 * the tools for something new to show: the most the tools hold one
 * (`MAX_HOLD_MS`). Well under `CALL_WAIT_MS`, so that an answer that never
 * comes is still told apart from one that is held.
 */
export const HELD_QUESTION_MS = 5000;
/**
 * How many answers in a row to a question that may wait, each with nothing
 * new and in under half of `HELD_QUESTION_MS`, make the page take it that
 * the chat product does not let a call wait: from then on it asks once a
 * second. The tools answer such a question early with nothing new only when
 * a newer question of the same page took its place, or as they close.
 */
export const EARLY_ANSWERS = 3;
/**
 * A message whose call failed this soon, while a question that may wait was
 * in flight, is taken as refused by a chat product that runs one call of a
 * page at a time: it never reached the tools, and is sent again once that
 * question was answered.
 */
export const REFUSED_AT_ONCE_MS = 1000;
/** What `call` returns for a message to be sent again once the question in flight was answered. */
const AFTER_QUESTION = '\u0000after the question';
/**
 * How long after one answer that says the app is paused, while it ran,
 * the page asks again: only when that answer says paused too does it take
 * the app as paused, since an app between two versions is answered so for
 * a moment.
 */
export const PAUSE_CHECK_MS = 1000;
/** How long the page waits to be told whether its frame is in view before it takes it as in view. */
export const SIGHT_WAIT_MS = 1000;
/**
 * Most of the page's session messages on their way to the app at once. The
 * bridge lets eight requests of the page wait for an answer, and the tools
 * take eight calls for one app at once: four leave room for the page's own
 * question, the person's answers and the pictures it loads.
 */
export const MESSAGES_ON_THE_WAY = 4;
/**
 * Most of the page's session messages waiting for their turn behind those on
 * their way; one beyond them is not sent, and fails as one that did not
 * reach the app. At the pace the tools answer through a chat this is some
 * seconds of a person's quickest acts; a key held down adds few, since the
 * painter sends a repeat only while few of the board's keys are unanswered.
 */
export const MAX_WAITING_MESSAGES = 64;
/** How long a message the tools refused as busy waits before it is sent again. */
export const BUSY_RETRY_MS = 200;
/** How many times a message the tools refused as busy is sent again before the refusal is shown. */
export const BUSY_RETRIES = 10;
/** Longest tree, written as JSON, the page draws. */
export const MAX_TREE_CHARS = 4_000_000;
/** Deepest a tree the page draws may be nested. */
export const MAX_TREE_DEPTH = 512;
/** Most items of one answer's `host` the page reads. */
export const MAX_HOST_ITEMS = 32;
/** Runs of the app the page remembers it left, so that late answers from them are dropped. */
const MAX_LEFT = 16;
/** Media types of pictures the page shows from `app_file`. */
export const PICTURE_TYPES: readonly string[] = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'image/bmp'];
/** Longest picture, in base64 characters, the page shows from `app_file` (about 768 KB). */
export const MAX_PICTURE_BASE64 = 1_048_576;
/** Most pictures the page keeps: as many as one app carries. */
export const MAX_PICTURES = MAX_KEPT;
/** Most characters of base64 the pictures the page keeps come to: all the pictures of one app at their largest. */
export const MAX_PICTURE_CHARS = MAX_KEPT_CHARS;

const HELLO = '{"v":2,"type":"hello"}';
const REFUSED_CODES = new Set(['unknown-app', 'not-started', 'busy', 'too-large', 'bad-message', 'no-answer', 'unreachable', 'stopping', 'bad-handle', 'not-here']);
/** Most steps of the person's the page keeps as waiting. */
const MAX_STEPS = 16;
/** Refusals of the tools that trying again from here cannot help: the handle names no app this page may show. */
const FINAL_CODES = new Set(['bad-handle', 'unknown-app']);

type Plain = Record<string, unknown>;

function isPlain(v: unknown): v is Plain {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v) as unknown;
  return proto === Object.prototype || proto === null;
}

/** What the tools answered, read: a view of the app, a refusal in their own words, or something the page cannot read. */
export type ViewAnswer =
  | { kind: 'running'; sc: Plain }
  | { kind: 'asleep'; newest: boolean }
  | { kind: 'refused'; code: string; message: string }
  | { kind: 'unreadable' };

/** Reads the answer of an `app_view` call. */
export function readViewAnswer(result: Plain): ViewAnswer {
  const sc = result['structuredContent'];
  if (!isPlain(sc) || sc['oadApp'] !== 1) return { kind: 'unreadable' };
  if (result['isError'] === true) {
    const code = sc['refused'];
    if (typeof code !== 'string' || !REFUSED_CODES.has(code)) return { kind: 'unreadable' };
    return { kind: 'refused', code, message: refusalLine(sc['message']) };
  }
  if (sc['state'] === 'asleep') return { kind: 'asleep', newest: sc['newest'] !== false };
  if (sc['state'] === 'running' && typeof sc['epoch'] === 'string' && sc['epoch'].length > 0 && sc['epoch'].length <= 256) return { kind: 'running', sc };
  return { kind: 'unreadable' };
}

/** The tree of an answer, when it is one the page may draw. */
function treeOf(sc: Plain): Plain | undefined {
  const tree = sc['tree'];
  if (!isPlain(tree) || typeof tree['revision'] !== 'number' || !Number.isSafeInteger(tree['revision'])) return undefined;
  return measureData(tree, MAX_TREE_CHARS, MAX_TREE_DEPTH) === 'ok' ? tree : undefined;
}

export interface LiveOptions {
  window: Window;
  bridge: Bridge;
  chrome: Chrome;
  lines: Lines;
  clock: ScreenClock;
  /** The app's name and icon as its definition gives them, and its sections; the definition when the data held one. */
  definition?: unknown;
  /** The name of the app in the drafts folder, for an app whose data holds no definition. */
  app: string;
  mode?: 'light' | 'dark';
  locale?: string;
  timeZone?: string;
  /** The person's languages, their locale first: said to the tools, at most eight, with every call that begins a session of an app that carries languages of its own. */
  languages?: readonly string[];
  /** The person's time zone said with them: the one the chat's host says, else the page's own. Default `timeZone`. */
  zone?: string;
  /** Told the app's languages, the one it is shown in and the person's choice, each time one of them changes; undefined for an app that carries one language or none. */
  languagesShown?: (shown: LanguagesShown | undefined) => void;
  /** Given the root the app is drawn in, once it is made, so that the page can make room for the host's dialogs (`frame-room.ts`). */
  rooted?: (root: RoomRoot) => void;
  /** Called after the page changed what it shows, so that its height is sent. */
  changed: () => void;
  /** Called when the person presses a button of a notice that opens the app in the browser; may give back a promise that settles when the opening has ended. */
  openInBrowser: () => void | Promise<unknown>;
  /** When it fires before the first call was made, no call is made and `startLive` gives undefined. */
  signal?: AbortSignal;
}

/**
 * Settles once the page can be seen: at once without an observer of
 * sight; otherwise when the observer says the frame is in view, when the
 * person presses or types in the page, or when the observer said nothing
 * within `SIGHT_WAIT_MS` of the document being visible. A hidden document
 * waits to be shown first, and that wait counts only while the document is
 * visible: the observer has `SIGHT_WAIT_MS` again from each time it is
 * shown. Gives false when `signal` fired first.
 */
function untilSeen(options: LiveOptions): Promise<boolean> {
  const { window: win, chrome, clock, signal } = options;
  const doc = win.document;
  const IO = (win as unknown as { IntersectionObserver?: typeof IntersectionObserver }).IntersectionObserver;
  return new Promise((resolve) => {
    let finished = false;
    let timer: unknown;
    let observer: IntersectionObserver | undefined;
    let told = false;
    let inView = typeof IO !== 'function';
    const finish = (seen: boolean): void => {
      if (finished) return;
      finished = true;
      clock.clearTimeout(timer);
      observer?.disconnect();
      for (const t of ['pointerdown', 'keydown']) win.removeEventListener(t, onUse, true);
      doc.removeEventListener('visibilitychange', onVisibility);
      signal?.removeEventListener('abort', onAbort);
      resolve(seen);
    };
    const check = (): void => {
      if (inView && doc.visibilityState !== 'hidden') finish(true);
    };
    const onUse = (event: Event): void => {
      if (event.isTrusted === true) finish(true);
    };
    const onAbort = (): void => finish(false);
    // The wait for the observer runs only while the document is visible, from the start each time it is shown.
    const arm = (): void => {
      clock.clearTimeout(timer);
      timer = undefined;
      if (finished || told || observer === undefined || doc.visibilityState === 'hidden') return;
      timer = clock.setTimeout(() => {
        timer = undefined;
        if (!told && doc.visibilityState !== 'hidden') {
          inView = true;
          check();
        }
      }, SIGHT_WAIT_MS);
    };
    const onVisibility = (): void => {
      arm();
      check();
    };
    if (signal?.aborted === true) {
      finish(false);
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });
    for (const t of ['pointerdown', 'keydown']) win.addEventListener(t, onUse, true);
    doc.addEventListener('visibilitychange', onVisibility);
    if (typeof IO === 'function') {
      try {
        observer = new IO((entries) => {
          const last = entries[entries.length - 1];
          if (last === undefined) return;
          told = true;
          inView = last.isIntersecting;
          check();
        });
        observer.observe(chrome.root);
        arm();
      } catch {
        observer = undefined;
        inView = true;
      }
    }
    check();
  });
}

/** The app that runs on this computer, painted in the page. */
export interface LiveApp {
  /** What the page shows now. */
  readonly shows: 'opening' | 'app' | 'folded' | 'paused' | 'refused' | 'stopped';
  /** The shell, once the app was drawn. */
  readonly shell: Shell | undefined;
  /** The number of `app_view` calls the page made. */
  readonly calls: number;
  /** The revision of the newest tree the current session was given, -1 for none. */
  readonly revision: number;
  /** The current session, through which the painter speaks to the app. */
  readonly session: ViewSession | undefined;
  setMode(mode: 'light' | 'dark'): void;
  /**
   * The person's place changed (the chat's host said another locale or time
   * zone): when it differs from the one said, the page begins a new session,
   * whose first call says it, and the app follows.
   */
  setPlace(languages: readonly string[], timeZone: string | undefined): void;
  /** The person chose a language for the app, or `Match my device` (null): said to the tools, which move the app to it at once. */
  choose(language: string | null): Promise<void>;
  /** Ends everything: no more calls, nothing more drawn. */
  stop(): Promise<void>;
}

/**
 * Makes the page's first call and, when the chat product answered it as the
 * tools would, paints the app that runs and gives the `LiveApp`; gives
 * undefined, with nothing changed on the page, when the chat product
 * refused the call, failed it, or did not answer within `FIRST_CALL_WAIT_MS`
 * (the page then shows its preview).
 */
export async function startLive(options: LiveOptions): Promise<LiveApp | undefined> {
  const { window: win, bridge, chrome, lines, clock } = options;
  const doc = win.document;
  // Until the frame is seen, only its strip.
  chrome.showLiveCaption();
  options.changed();
  if (!(await untilSeen(options))) return undefined;
  const opening = doc.createElement('p');
  opening.className = 'oad-screen-quiet';
  opening.textContent = OPENING;
  chrome.region.appendChild(opening);
  options.changed();

  const sentAt = clock.now();
  const localized = carriesLanguages(options.definition);
  const first = await bridge.view({ since: -1, message: HELLO, start: true, ...(localized ? placeArgs(options.languages, options.zone ?? options.timeZone) : {}) }, FIRST_CALL_WAIT_MS);
  const took = Math.max(0, Math.round(clock.now() - sentAt));
  const read = first.ok ? readViewAnswer(first.result) : ({ kind: 'unreadable' } as const);
  if (read.kind === 'unreadable') {
    opening.remove();
    options.changed();
    return undefined;
  }
  const live = new Live(options, opening, took, localized);
  live.firstAnswer(read);
  return live;
}

/** Whether a definition carries its texts in languages of its own (`localization`). */
function carriesLanguages(definition: unknown): boolean {
  return isPlain(definition) && isPlain(definition['localization']);
}

/**
 * The person's place as `app_view` takes it: each language tag in its
 * canonical form, once, at most `MAX_VIEW_LANGUAGES`, and a time zone of
 * the shape the tools take; what does not pass is left out, so that a tag
 * the tools would refuse never costs the call.
 */
export function placeArgs(languages: readonly string[] | undefined, timeZone: string | undefined): { languages?: string[]; timeZone?: string } {
  const tags: string[] = [];
  for (const raw of languages ?? []) {
    if (tags.length >= MAX_VIEW_LANGUAGES) break;
    let tag: string | undefined;
    try {
      tag = typeof raw === 'string' && raw.length <= 64 ? Intl.getCanonicalLocales(raw)[0] : undefined;
    } catch {
      tag = undefined;
    }
    if (tag !== undefined && VIEW_TAG.test(tag) && !tags.includes(tag)) tags.push(tag);
  }
  const zone = typeof timeZone === 'string' && timeZone.length <= 64 && VIEW_ZONE.test(timeZone) ? timeZone : undefined;
  return { ...(tags.length > 0 ? { languages: tags } : {}), ...(zone === undefined ? {} : { timeZone: zone }) };
}

interface Sheet {
  id: string;
  abort: AbortController;
  /** The request as the host put it. */
  item: Plain;
}

class Live implements LiveApp {
  private readonly o: LiveOptions;
  private readonly doc: Document;
  private opening: HTMLElement | undefined;
  shell: Shell | undefined;
  private current: RemoteSession | undefined;
  /** The number of the session; answers to a session's own messages go to that session only. */
  private generation = 0;
  private deliver: ((text: string) => void) | undefined;
  private epoch: string | undefined;
  private readonly left: string[] = [];
  /** The revision of the newest tree given to the current session, -1 for none. */
  private held = -1;
  /** A tree an answer brought for the session about to begin, given in answer to its hello. */
  private primed: Plain | undefined;
  private took: number | undefined;
  /** The session messages that wait for their turn, oldest first, with the session they belong to and how often the tools refused them as busy. */
  private readonly outbox: { text: string; generation: number; busy: number; order: number }[] = [];
  /** How many session messages of the current session are on their way now. */
  private onTheWay = 0;
  /** Set while a message refused as busy waits to be sent again. */
  private outboxTimer: unknown;
  calls = 0;
  private stopped = false;
  // What the page shows besides the app.
  private folded = false;
  private keptHere = false;
  private asleep = false;
  /** Whether one answer said the app is paused while it ran, and the next is waited for before anything is said. */
  private pauseDoubted = false;
  private notCurrent = false;
  private refused: string | undefined;
  /** Whether the refusal shown is one that trying again cannot help. */
  private refusedFinal = false;
  /** The tools' words when they refused the person's answer to a sheet that is shown again. */
  private answerRefused: string | undefined;
  private answerRefusedFinal = false;
  private notAnswering = false;
  private tooLarge = false;
  private notOpen = false;
  /** Whether the page began a new session because a call was refused as the app was being started again. */
  private renewing = false;
  /** What the notice shows now; undefined makes the next `render` set it again, with its button enabled. */
  private noticeKey: string | undefined = '';
  // Asking.
  private timer: unknown;
  private timerAt = Infinity;
  private polling = false;
  /** Whether the question in flight may wait at the tools. */
  private holding = false;
  /** Set for good once a question that may wait failed, was refused, or came back early with nothing new too often: the page asks once a second, as it would without. */
  private waitLost = false;
  /** Answers in a row to a question that may wait that came back early with nothing new. */
  private early = 0;
  /** Whether the last answer to a question that may wait was one for a running app, and one with nothing new in it. */
  private runningAnswer = false;
  private emptyAnswer = false;
  /** Whether the next question goes out at once: the last one that may wait was answered with news or at the end of its wait. */
  private askNow = false;
  /** Set while messages wait for the question in flight to be answered before they are sent again. */
  private outboxAfterQuestion = false;
  /** Order of the messages handed to the outbox. */
  private nextMessage = 0;
  private lastActivity: number;
  private hidden = false;
  private outOfView = false;
  // What the host asks.
  private readonly sheets: Sheet[] = [];
  private sheetOpen: Sheet | undefined;
  /** While a press on a sheet is handled: the time the bridge was shown it at, which the sheet's own delay reads too. */
  private pressTime: number | undefined;
  private readonly seen = new Set<string>();
  /** Steps of the person's that wait, oldest first. */
  private readonly steps: { id: string; kind: unknown }[] = [];
  /** Requests that wait and that this page cannot show (too large to be carried here, or not shown by the sheet), oldest first. */
  private readonly unshown = new Set<string>();
  /** Whether the last answer of the tools said that answers are given here. */
  private answersHere = false;
  /** Set for good once the tools refused an answer as `not-here`. */
  private answersLost = false;
  private linkSaid = false;
  private picturesSaid = false;
  /** The pictures the page fetched, by the part and the value that named them, most recently used last, with the characters of base64 of each once it came. */
  private readonly pictures = new Map<string, { address: Promise<string | undefined>; chars: number; carried: boolean }>();
  private pictureChars = 0;
  private readonly cleanups: (() => void)[] = [];
  private mode: 'light' | 'dark' | undefined;
  /** Whether the page holds the shell's app inert (`holdApp`), and its region inert and dimmed (`setRegionHeld`), as `hold` last set them. */
  private appHeld = false;
  private regionHeld = false;
  /** Set when the frame is shown here again after a fold: the next answer for a running app says again which steps wait, since one may have ended unseen meanwhile. */
  private relistSteps = false;
  // The person's place and the app's languages.
  /** Whether the calls that begin a session say the person's place: for an app that carries languages of its own, known from its definition or from a tree. */
  private saysPlace: boolean;
  private locale: string | undefined;
  private timeZone: string | undefined;
  /** The person's languages and time zone, as the calls that begin a session say them. */
  private personLanguages: readonly string[] | undefined;
  private placeZone: string | undefined;
  /** The place the last call that began a session said, as one text. */
  private saidPlace = '';
  /** The revision of the newest tree whose languages were read, in the current session. */
  private notedRevision = -1;
  /** The language the app is shown in, as the newest tree says it; its languages when it carries more than one; the choice the tools keep for it. */
  private shownLanguage: string | null = null;
  private appLanguages: readonly string[] | undefined;
  private chosen: string | null = null;
  private toldLanguages = '';

  constructor(options: LiveOptions, opening: HTMLElement, took: number, localized = false) {
    this.o = options;
    this.doc = options.window.document;
    this.opening = opening;
    this.took = took;
    this.calls = 1;
    this.mode = options.mode;
    this.lastActivity = options.clock.now();
    this.saysPlace = localized;
    this.locale = options.locale;
    this.timeZone = options.timeZone;
    this.personLanguages = options.languages;
    this.placeZone = options.zone ?? options.timeZone;
    if (localized) this.saidPlace = JSON.stringify(placeArgs(options.languages, options.zone ?? options.timeZone));
    this.watch();
  }

  /** The place a call that begins a session says, and notes it as said; nothing for an app that carries no languages. */
  private place(): { languages?: string[]; timeZone?: string } {
    if (!this.saysPlace) return {};
    const args = placeArgs(this.personLanguages, this.placeZone);
    this.saidPlace = JSON.stringify(args);
    return args;
  }

  setPlace(languages: readonly string[], timeZone: string | undefined): void {
    if (this.stopped) return;
    this.personLanguages = [...languages];
    this.placeZone = timeZone;
    // An app that carries no languages runs where the tools run it, and is painted, as it always has been.
    if (!this.saysPlace || this.shell === undefined) return;
    this.locale = languages[0];
    this.timeZone = timeZone;
    if (JSON.stringify(placeArgs(this.personLanguages, this.placeZone)) === this.saidPlace) return;
    // A new session, whose hello says the place: the tools open the app's link again where the person is now.
    this.activity();
    this.begin(undefined);
  }

  async choose(language: string | null): Promise<void> {
    if (this.stopped || this.shell === undefined) return;
    this.activity();
    // Marked at once; the tools' answer says the choice they keep, and the app as it is shown in it follows.
    this.chosen = language;
    this.tellLanguages();
    await this.call({ language: language ?? '' }, this.generation);
    this.poll();
  }

  /** Reads the languages of a tree given to the current session: the frame's name follows the language shown, and the entry with it. */
  private noteTree(tree: Plain): boolean {
    const revision = tree['revision'] as number;
    if (revision <= this.notedRevision) return false;
    this.notedRevision = revision;
    const language = typeof tree['language'] === 'string' ? tree['language'] : null;
    const languages = Array.isArray(tree['languages']) ? tree['languages'].filter((l): l is string => typeof l === 'string').slice(0, 64) : [];
    this.appLanguages = languages.length > 1 ? languages : undefined;
    if (language !== this.shownLanguage) {
      this.shownLanguage = language;
      if (language !== null) this.shell?.setIdentity({ name: nameOf(this.o.definition, this.o.app, language).name });
    }
    this.tellLanguages();
    // An app that turns out to carry languages of its own: a new session, which says the person's place.
    if (language !== null && !this.saysPlace) {
      this.saysPlace = true;
      return true;
    }
    return false;
  }

  /** Tells the frame what its language entry shows, when that changed. */
  private tellLanguages(): void {
    const shown: LanguagesShown | undefined = this.appLanguages !== undefined && this.shownLanguage !== null ? { languages: this.appLanguages, shown: this.shownLanguage, chosen: this.chosen } : undefined;
    const key = JSON.stringify(shown ?? null);
    if (key === this.toldLanguages) return;
    this.toldLanguages = key;
    this.o.languagesShown?.(shown);
  }

  get revision(): number {
    return this.held;
  }

  /** Whether the person's answers are given in this page. */
  private get here(): boolean {
    return this.answersHere && !this.answersLost;
  }

  get session(): ViewSession | undefined {
    return this.current;
  }

  get shows(): LiveApp['shows'] {
    if (this.refused !== undefined) return 'refused';
    if (this.notAnswering) return 'stopped';
    if (this.folded) return 'folded';
    if (this.asleep) return 'paused';
    return this.shell === undefined ? 'opening' : 'app';
  }

  firstAnswer(read: ViewAnswer): void {
    this.take(read, this.generation);
    this.render();
    this.schedule();
  }

  setMode(mode: 'light' | 'dark'): void {
    this.mode = mode;
    if (!this.stopped) this.shell?.root.setMode(mode);
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    this.clearTimer();
    this.outbox.length = 0;
    if (this.outboxTimer !== undefined) this.o.clock.clearTimeout(this.outboxTimer);
    this.outboxTimer = undefined;
    for (const s of this.sheets.splice(0)) s.abort.abort();
    this.sheetOpen?.abort.abort();
    for (const c of this.cleanups.splice(0)) {
      try {
        c();
      } catch {
        // Nothing to undo.
      }
    }
    this.deliver = undefined;
    const session = this.current;
    this.current = undefined;
    this.shell?.root.holdApp(true);
    try {
      await session?.dispose();
    } catch {
      // Ending is best effort; nothing more is sent whatever happens.
    }
  }

  // Calls.

  /**
   * Sends one `app_view` call for the session `generation` and takes its
   * answer. With `busy`, a refusal as busy is not taken: its words are
   * returned, and the caller decides.
   */
  private async call(args: { message?: string; start?: true; wait?: number; language?: string }, generation: number, busy = false): Promise<string | undefined> {
    if (this.stopped) return;
    const sentAt = this.o.clock.now();
    const since = this.held;
    const held = args.wait !== undefined;
    // Whether a question that may wait was in flight as this call went out.
    const beside = this.holding;
    // The call that begins a session says where the person is.
    const place = args.message === HELLO ? this.place() : {};
    const answer = await this.o.bridge.view({ since, ...args, ...place, ...(this.took !== undefined ? { took: this.took } : {}) }, CALL_WAIT_MS);
    this.calls++;
    if (this.stopped) return;
    this.took = Math.max(0, Math.round(this.o.clock.now() - sentAt));
    const id = args.message === undefined ? undefined : messageId(args.message);
    if (!answer.ok && held) {
      // The chat product did not let the question wait: the page asks once a second from now on, and says nothing.
      this.waitLost = true;
      return;
    }
    if (!answer.ok && id !== undefined && answer.unsent !== true && (beside || this.holding) && this.o.clock.now() - sentAt < REFUSED_AT_ONCE_MS) {
      // Refused at once beside a question that waits: a chat product that runs one call at a time. Sent again after it.
      this.waitLost = true;
      return AFTER_QUESTION;
    }
    if (!answer.ok) {
      this.pauseDoubted = false;
      this.notAnswering = true;
      if (id !== undefined && generation === this.generation) this.fail(id, LIVE_NOT_SENT);
      this.render();
      return;
    }
    const read = readViewAnswer(answer.result);
    if (held && (read.kind === 'unreadable' || (read.kind === 'refused' && read.code === 'bad-message'))) {
      // Tools that do not take a question that may wait: asked once a second from now on.
      this.waitLost = true;
      return;
    }
    if (held) {
      this.runningAnswer = read.kind === 'running';
      this.emptyAnswer = read.kind === 'running' && read.sc['tree'] === undefined && read.sc['host'] === undefined;
    }
    if (read.kind !== 'asleep') this.pauseDoubted = false;
    if (read.kind === 'unreadable') {
      this.notAnswering = true;
      if (id !== undefined && generation === this.generation) this.fail(id, LIVE_NOT_SENT);
    } else if (read.kind === 'refused' && read.code === 'stopping' && !this.renewing && this.shell !== undefined) {
      // The app was being started again while the call was under way: a new session, once, before anything is said.
      this.notAnswering = false;
      this.renewing = true;
      if (id !== undefined && generation === this.generation) this.fail(id, LIVE_NOT_SENT);
      if (generation === this.generation) this.begin(undefined);
    } else if (read.kind === 'refused' && read.code === 'busy' && busy) {
      return read.message;
    } else if (read.kind === 'refused') {
      this.notAnswering = false;
      this.renewing = false;
      if (read.code === 'too-large') this.tooLarge = true;
      else this.refuse(read);
      if (id !== undefined && generation === this.generation) this.fail(id, read.code === 'too-large' ? LIVE_TOO_LARGE : read.message);
    } else {
      this.take(read, generation);
    }
    this.render();
  }

  /** Shows a refusal of the tools: their words, with Try again unless trying again cannot help. */
  private refuse(read: { code: string; message: string }): void {
    if (read.code === 'not-here') {
      // The tools' words say where to answer; trying again here cannot help.
      this.refusedFinal = true;
      this.refused = read.message;
      return;
    }
    this.refusedFinal = FINAL_CODES.has(read.code);
    this.refused = this.refusedFinal ? cannotRetryLine(read.message) : read.message;
  }

  /** Takes an answer the tools gave: the state, the tree, the result for the session that sent it, and what the host asks. */
  private take(read: ViewAnswer, generation: number): void {
    this.notAnswering = false;
    this.refused = undefined;
    if (read.kind !== 'asleep') this.pauseDoubted = false;
    if (read.kind === 'refused') {
      if (read.code === 'too-large') this.tooLarge = true;
      else this.refuse(read);
      return;
    }
    if (read.kind === 'asleep') {
      if (!read.newest) this.fold();
      // One such answer while the app ran says nothing yet: it is asked again after PAUSE_CHECK_MS, and only a second
      // answer in a row that says paused shows the pause. A page that starts on a paused app says so at once.
      if (!this.asleep && this.shell !== undefined && !this.pauseDoubted) {
        this.pauseDoubted = true;
        // A folded frame asks again only once it is shown here; what it asked is forgotten now, so that showing it
        // shows no sheet of before, and the answer it then gets lists what still waits.
        if (this.folded) this.leaveRun();
        this.schedule();
        return;
      }
      this.pauseDoubted = false;
      this.pause();
      return;
    }
    if (read.kind !== 'running') return;
    this.renewing = false;
    const sc = read.sc;
    const epoch = sc['epoch'] as string;
    // An answer from a run of the app the page has left behind says nothing about the app now.
    if (this.left.includes(epoch)) return;
    if (this.relistSteps) {
      // Every answer for a running app lists the steps that still wait: this one takes the place of those known.
      this.relistSteps = false;
      for (const s of this.steps.splice(0)) this.seen.delete(s.id);
    }
    const wasHere = this.here;
    this.answersHere = sc['answers'] === 'here';
    if (this.asleep) {
      this.asleep = false;
      // Nothing asked before the pause is kept: this answer lists every request that still waits, which is shown again.
      this.leaveRun();
    }
    if (sc['newest'] === false) this.fold();
    this.notCurrent = sc['current'] === false;
    // The language the tools keep as the person's choice for the app, said in every answer while there is one.
    const chosen = typeof sc['chosen'] === 'string' && VIEW_TAG.test(sc['chosen']) ? sc['chosen'] : null;
    if (chosen !== this.chosen) {
      this.chosen = chosen;
      this.tellLanguages();
    }
    const tree = treeOf(sc);
    if (this.shell === undefined) {
      this.epoch = epoch;
      this.paint(tree);
      generation = this.generation;
    } else if (epoch !== this.epoch) {
      // The app was started again: a new session from its first tree, asked for with a hello of its own.
      if (this.epoch !== undefined) {
        this.left.push(this.epoch);
        while (this.left.length > MAX_LEFT) this.left.shift();
      }
      this.epoch = epoch;
      this.leaveRun();
      // The app may have been changed: an asset reference may name another picture now.
      this.forgetCarried();
      this.begin(undefined);
      this.host(sc['host']);
      this.followAnswers(wasHere);
      return;
    }
    else if (tree !== undefined) this.give(tree);
    // A tree the session now holds says the language the app is shown in.
    const renew = tree !== undefined && tree['revision'] === this.held && this.noteTree(tree);
    if (tree !== undefined) this.tooLarge = false;
    const id = sc['id'];
    if (typeof id === 'number' && Number.isSafeInteger(id) && generation === this.generation && isPlain(sc['result'])) {
      this.deliver?.(JSON.stringify({ v: 2, type: 'result', id, result: sc['result'] }));
    } else if (typeof id === 'number' && Number.isSafeInteger(id) && generation === this.generation && sc['waitsOnStep'] === true) {
      // The app acts on what was sent, and waits on a step the person takes in the browser: nothing here waits on it, and no result follows.
      this.deliver?.(JSON.stringify({ v: 2, type: 'result', id, result: { ok: true } }));
    }
    this.host(sc['host']);
    this.followAnswers(wasHere);
    if (renew) this.begin(undefined);
  }

  /** What the page asks of the person follows where answers are given now. */
  private followAnswers(wasHere: boolean): void {
    if (wasHere && !this.here) this.toBrowser();
    else if (!wasHere && this.here) this.nextSheet();
  }

  /** Answers are given in the browser from now: the open sheet closes, unanswered, and its request waits with the rest. */
  private toBrowser(): void {
    const open = this.sheetOpen;
    if (open === undefined) return;
    this.sheetOpen = undefined;
    this.sheets.unshift({ id: open.id, abort: new AbortController(), item: open.item });
    open.abort.abort();
  }

  /**
   * The app is taken as paused: it looks paused and nothing in it can be
   * pressed, and since nothing it asked can be answered while it is paused,
   * the open sheet closes unanswered and what it asked is forgotten.
   */
  private pause(): void {
    this.asleep = true;
    this.leaveRun();
    this.hold();
  }

  /**
   * Holds the app, or releases it, from its reasons now: it is held while it
   * is paused and while a step of the person's waits in a frame that is not
   * folded. The region is dimmed and inert for the same reasons, but not for
   * a step while a permission sheet is open in it, which must be answerable;
   * the shell keeps the app under an open sheet inert by itself. Each is set
   * only when it changes, so that a hold of the shell's own (a session that
   * ended) is not released here.
   */
  private hold(): void {
    if (this.stopped) return;
    const step = this.steps.length > 0 && !this.folded;
    const app = this.asleep || step;
    const region = this.asleep || (step && this.sheetOpen === undefined);
    if (app !== this.appHeld) {
      this.appHeld = app;
      this.shell?.root.holdApp(app);
    }
    if (region !== this.regionHeld) {
      this.regionHeld = region;
      this.o.chrome.setRegionHeld(region);
    }
  }

  /** The app was started again, or is paused: what it asked is forgotten, and the open sheet closes unanswered. */
  private leaveRun(): void {
    for (const s of this.sheets.splice(0)) s.abort.abort();
    const open = this.sheetOpen;
    this.sheetOpen = undefined;
    open?.abort.abort();
    this.seen.clear();
    this.steps.length = 0;
    this.unshown.clear();
    this.answerRefused = undefined;
  }

  /** Gives the session a tree, when it is newer than the newest it holds. */
  private give(tree: Plain): void {
    const revision = tree['revision'] as number;
    if (revision <= this.held || this.deliver === undefined) return;
    let text: string;
    try {
      text = JSON.stringify({ v: 2, type: 'tree', tree });
    } catch {
      return;
    }
    this.held = revision;
    this.activity();
    this.deliver(text);
  }

  /** Tells the session that a request of its own did not reach the app. */
  private fail(id: number, message: string): void {
    this.deliver?.(JSON.stringify({ v: 2, type: 'result', id, result: { ok: false, error: { code: 'action.failed', message: cleanText(message, MAX_LINE) } } }));
  }

  // Painting.

  private paint(tree: Plain | undefined): void {
    this.opening?.remove();
    this.opening = undefined;
    const definition = this.o.definition;
    // The app runs where the tools run it: its first tree says the language that session shows, and the frame's name is read in it.
    const language = isPlain(tree) && typeof tree['language'] === 'string' ? tree['language'] : null;
    const direction = isPlain(tree) && tree['direction'] === 'rtl' ? 'rtl' : 'ltr';
    const { name, icon } = nameOf(definition, this.o.app, language);
    let shell: Shell;
    try {
      shell = createShell(this.o.chrome.region, {
        app: { name, icon },
        sections: sectionsOf(definition),
        // Drawn in its form from the start, so that nothing moves when the app arrives.
        form: surfaceForm(definition),
        dialogs: 'contained',
        appInfo: false,
        bar: 'sections',
        // The frame's window gains the focus at the press made in it: a mouse that was already inside counts from when it came in.
        countFromPointerEntry: true,
        // One clock for the sheet's delay and the bridge's, read at one moment for a press (`guardSheets`).
        now: () => this.pressTime ?? this.o.clock.now(),
        ...(this.mode !== undefined ? { mode: this.mode } : {}),
      });
    } catch {
      this.refusedFinal = false;
      this.refused = refusalLine('');
      return;
    }
    // An app that declares its language turns its frame with it from the first moment.
    if (language !== null) shell.setIdentity({}, { language, direction });
    this.shell = shell;
    this.o.rooted?.(shell.root);
    this.shownLanguage = language;
    const say = (): void => {
      if (!this.linkSaid) {
        this.linkSaid = true;
        this.o.lines.add(LIVE_LINK_LINE);
      }
    };
    // A second guard behind the painter's held links, for the life of the region.
    this.cleanups.push(holdPresses(this.o.chrome.region, say));
    this.o.chrome.showLiveCaption();
    this.begin(tree);
    if (isPlain(tree) && this.noteTree(tree)) this.begin(undefined);
  }

  /** Begins a session: a new one over the transport, with `tree` given in answer to its hello when the page holds one. */
  private begin(tree: Plain | undefined): void {
    const shell = this.shell;
    if (shell === undefined || this.stopped) return;
    const old = this.current;
    this.generation++;
    this.onTheWay = 0;
    this.held = -1;
    this.notedRevision = -1;
    this.deliver = undefined;
    this.primed = tree;
    const generation = this.generation;
    const transport: ViewTransport = {
      send: (text) => this.send(text, generation),
      listen: (handler) => {
        if (generation === this.generation) this.deliver = handler;
        return () => {
          if (this.deliver === handler) this.deliver = undefined;
        };
      },
    };
    const session = connectSession(transport, { maxMessageLength: MAX_TREE_CHARS + 64, maxRequestLength: 65_536 });
    this.current = session;
    shell.connect(session, undefined, this.paintOptions());
    // Connecting releases the shell's app: what holds it still holds it.
    this.appHeld = false;
    this.hold();
    if (old !== undefined) void old.dispose().catch(() => {});
  }

  private send(text: string, generation: number): void {
    if (this.stopped || generation !== this.generation) return;
    if (text === HELLO && this.primed !== undefined) {
      const tree = this.primed;
      this.primed = undefined;
      this.give(tree);
      return;
    }
    this.activity();
    if (this.outbox.length >= MAX_WAITING_MESSAGES) {
      const id = messageId(text);
      if (id !== undefined) this.fail(id, LIVE_NOT_SENT);
      return;
    }
    this.outbox.push({ text, generation, busy: 0, order: this.nextMessage++ });
    this.pump();
  }

  /** Sends the messages that wait, oldest first, while fewer than `MESSAGES_ON_THE_WAY` are on their way. */
  private pump(): void {
    while (!this.stopped && this.outboxTimer === undefined && !this.outboxAfterQuestion && this.onTheWay < MESSAGES_ON_THE_WAY && this.outbox.length > 0) {
      const m = this.outbox.shift()!;
      // A session the page left has nothing more to say.
      if (m.generation !== this.generation) continue;
      this.onTheWay++;
      const answered = (busy: string | undefined): void => {
        // A session the page left no longer counts: the new one's messages never wait for the old one's calls.
        if (m.generation === this.generation) this.onTheWay--;
        if (busy === AFTER_QUESTION) {
          if (this.stopped || m.generation !== this.generation) return;
          // In its place among those that wait, which it was sent before.
          const at = this.outbox.findIndex((o) => o.order > m.order);
          this.outbox.splice(at < 0 ? this.outbox.length : at, 0, m);
          if (this.polling) this.outboxAfterQuestion = true;
          else this.pump();
          return;
        }
        if (busy !== undefined && !this.stopped && m.generation === this.generation) {
          // Refused before it reached the app: it is sent again after a pause, ahead of what waits behind it.
          m.busy++;
          this.outbox.unshift(m);
          if (this.outboxTimer === undefined) {
            this.outboxTimer = this.o.clock.setTimeout(() => {
              this.outboxTimer = undefined;
              this.pump();
            }, BUSY_RETRY_MS);
          }
          return;
        }
        this.pump();
      };
      // A call that failed without an answer gives its place back all the same, so what waits behind it is still sent.
      void this.call({ message: m.text }, m.generation, m.busy < BUSY_RETRIES).then(answered, () => answered(undefined));
    }
  }

  private paintOptions(): MountOptions {
    const files: FileAccess = { url: (uri, from) => this.picture(uri, from?.part) };
    return {
      files,
      ...(this.locale !== undefined ? { locale: this.locale } : {}),
      ...(this.timeZone !== undefined ? { timeZone: this.timeZone } : {}),
      holdLinks: () => {
        if (!this.linkSaid) {
          this.linkSaid = true;
          this.o.lines.add(LIVE_LINK_LINE);
        }
      },
      holdPictures: () => {
        if (!this.picturesSaid) {
          this.picturesSaid = true;
          this.o.lines.add(LIVE_PICTURES_LINE);
        }
      },
    };
  }

  /** Forgets every picture the app carries that the page keeps, so that each is asked for again by reference. */
  private forgetCarried(): void {
    for (const [key, entry] of [...this.pictures]) {
      if (!entry.carried) continue;
      this.pictureChars -= entry.chars;
      this.pictures.delete(key);
    }
  }

  /** Gives up the pictures used longest ago until those kept are within their bounds. */
  private trimPictures(): void {
    while (this.pictures.size > MAX_PICTURES || (this.pictures.size > 1 && this.pictureChars > MAX_PICTURE_CHARS)) {
      const oldest = this.pictures.keys().next().value as string;
      this.pictureChars -= this.pictures.get(oldest)!.chars;
      this.pictures.delete(oldest);
    }
  }

  /**
   * A picture as a `data:` address, through `app_file`: one the instance
   * stores, by its uri, or one the app carries, by its asset reference and
   * the part of the node that draws it, read in parts and checked whole
   * (carried.ts). Kept by part and value.
   */
  private picture(uri: string, part: readonly string[] | undefined): Promise<string | undefined> {
    const path = Array.isArray(part) ? part.filter((n): n is string => typeof n === 'string') : [];
    const key = JSON.stringify([path, uri]);
    const known = this.pictures.get(key);
    if (known !== undefined) {
      this.pictures.delete(key);
      this.pictures.set(key, known);
      return known.address;
    }
    const p: Promise<string | undefined> = typeof uri === 'string' && uri.startsWith('asset:') ? this.carriedPicture(uri, path) : this.storedPicture(uri);
    const entry = { address: p, chars: 0, carried: typeof uri === 'string' && uri.startsWith('asset:') };
    this.pictures.set(key, entry);
    this.trimPictures();
    void p.then((u) => {
      if (this.pictures.get(key) !== entry) return;
      // A picture that could not be had is asked for again when it is drawn again.
      if (u === undefined) {
        this.pictures.delete(key);
        return;
      }
      entry.chars = u.length - u.indexOf(',') - 1;
      this.pictureChars += entry.chars;
      this.trimPictures();
    });
    return p;
  }

  /** A picture the app carries, by reference, as a `data:` address once it is whole and checked. */
  private async carriedPicture(uri: string, part: readonly string[]): Promise<string | undefined> {
    const c = await this.o.bridge.carried.byReference(uri, part);
    return c === undefined ? undefined : `data:${c.type};base64,${encodeBase64(c.bytes)}`;
  }

  /** A picture the instance stores, whole, as `app_file` gives it. */
  private storedPicture(uri: string): Promise<string | undefined> {
    return this.o.bridge.file(uri).then((answer: Answer) => {
      if (!answer.ok || answer.result['isError'] === true) return undefined;
      const sc = answer.result['structuredContent'];
      if (!isPlain(sc) || sc['oadApp'] !== 1) return undefined;
      const type = sc['mediaType'];
      const data = sc['base64'];
      if (typeof type !== 'string' || !PICTURE_TYPES.includes(type)) return undefined;
      if (typeof data !== 'string' || data.length === 0 || data.length > MAX_PICTURE_BASE64 || data.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/u.test(data)) return undefined;
      return `data:${type};base64,${data}`;
    });
  }

  // What the page shows besides the app.

  private fold(): void {
    if (this.keptHere || this.folded) return;
    this.folded = true;
    this.clearTimer();
    this.o.chrome.setRegionHidden(true);
  }

  private render(): void {
    if (this.stopped) return;
    this.hold();
    let key: string;
    let text: string | undefined;
    let button: NoticeButton | undefined;
    let second: NoticeButton | undefined;
    const open: NoticeButton = { label: OPEN_BUTTON, opens: true, press: () => this.underWay(this.o.openInBrowser()) };
    if (this.refused !== undefined) {
      key = `refused:${this.refused}`;
      text = this.refused;
      // Trying again cannot help a refusal that names no app this page may show: the words say what to do instead.
      if (!this.refusedFinal) button = { label: TRY_AGAIN_BUTTON, press: (e) => this.tryAgain(e) };
    } else if (this.answerRefused !== undefined) {
      key = `answer:${this.answerRefused}`;
      text = this.answerRefused;
      if (!this.answerRefusedFinal) button = { label: TRY_AGAIN_BUTTON, press: (e) => this.tryAgain(e) };
    } else if (this.notAnswering) {
      key = 'stopped';
      text = STOPPED_ANSWERING;
      button = { label: TRY_AGAIN_BUTTON, press: (e) => this.tryAgain(e) };
    } else if (this.folded) {
      key = 'folded';
      text = NEWER_SHOWN;
      button = { label: SHOW_HERE_BUTTON, press: () => this.showHere() };
    } else if (!this.here && (this.sheetOpen !== undefined || this.sheets.length > 0)) {
      key = 'ask-in-browser';
      text = ASK_IN_BROWSER;
      button = open;
    } else if (this.unshown.size > 0) {
      key = 'ask-not-shown';
      text = ASK_NOT_SHOWN;
      button = open;
    } else if (this.steps.length > 0) {
      const step = this.steps[0]!;
      const here = this.here;
      key = `step:${step.id}:${here}`;
      text = stepWaitingLine(step.kind);
      button = open;
      if (here) second = { label: CANCEL_BUTTON, press: (e) => this.cancelStep(step.id, e) };
    } else if (this.asleep) {
      key = 'paused';
      text = PAUSED;
      button = { label: OPEN_PAUSED_BUTTON, press: (e) => this.wake(e) };
    } else if (this.tooLarge) {
      key = 'large';
      text = LIVE_TOO_LARGE;
      button = open;
    } else if (this.notOpen) {
      key = 'not-open';
      text = LIVE_NOT_OPEN;
    } else if (this.notCurrent) {
      key = 'not-current';
      text = NOT_CURRENT;
    } else {
      key = '';
      text = undefined;
    }
    if (key === this.noticeKey) return;
    this.noticeKey = key;
    this.o.chrome.setNotice(text, button, second);
    if (this.opening !== undefined && text !== undefined) {
      this.opening.remove();
      this.opening = undefined;
    }
    this.o.changed();
  }

  /** What a press of a notice's button started, as a promise: the one given, or one that settles `NOTICE_PRESS_MS` from now on the page's clock. */
  private underWay(started: unknown): Promise<unknown> {
    if (typeof (started as { then?: unknown } | null)?.then === 'function') return Promise.resolve(started);
    return new Promise((resolve) => this.o.clock.setTimeout(() => resolve(undefined), NOTICE_PRESS_MS));
  }

  private tryAgain(event: Event): Promise<void> | undefined {
    if (this.stopped) return undefined;
    this.noticeKey = undefined;
    this.refused = undefined;
    this.answerRefused = undefined;
    this.notAnswering = false;
    this.activity();
    const start = this.o.bridge.allowStart(event);
    if (this.shell === undefined) return this.firstAgain(start);
    return this.call(start ? { start: true } : {}, this.generation).then(() => this.schedule());
  }

  /** The first call once more, after the tools refused it. */
  private async firstAgain(start: boolean): Promise<void> {
    const sentAt = this.o.clock.now();
    const answer = await this.o.bridge.view({ since: -1, message: HELLO, ...(start ? { start: true as const } : {}), ...this.place(), ...(this.took !== undefined ? { took: this.took } : {}) }, CALL_WAIT_MS);
    this.calls++;
    if (this.stopped) return;
    this.took = Math.max(0, Math.round(this.o.clock.now() - sentAt));
    const read = answer.ok ? readViewAnswer(answer.result) : ({ kind: 'unreadable' } as const);
    if (read.kind === 'unreadable') this.notAnswering = true;
    else this.take(read, this.generation);
    this.render();
    this.schedule();
  }

  private showHere(): void {
    if (this.stopped) return;
    this.folded = false;
    this.keptHere = true;
    this.relistSteps = true;
    this.o.chrome.setRegionHidden(false);
    // The person's own press: the ordinary pace, fast while they use it.
    this.activity();
    this.render();
    this.poll();
  }

  private wake(event: Event): Promise<void> | undefined {
    if (this.stopped) return undefined;
    this.noticeKey = undefined;
    this.activity();
    const start = this.o.bridge.allowStart(event);
    return this.call(start ? { start: true } : {}, this.generation).then(() => {
      this.render();
      this.schedule();
    });
  }

  // What the host asks.

  private host(list: unknown): void {
    if (!Array.isArray(list)) return;
    let notOpen = this.notOpen;
    for (const item of list.slice(0, MAX_HOST_ITEMS)) {
      if (!isPlain(item)) continue;
      const type = item['type'];
      if (item['tooLarge'] === true) {
        // Too large to be carried here: never shown in part and never answered from this page. A request is said in
        // the notice for as long as it waits.
        const id = item['id'];
        if (type === 'request' && typeof id === 'string' && id.length > 0 && id.length <= 128) {
          if (!this.seen.has(id)) {
            this.remember(id);
            this.cannotShow(id);
          }
        } else this.o.lines.add(LIVE_PART_TOO_LARGE);
        continue;
      }
      if (type === 'status') {
        const state = item['state'];
        if (state === 'ready' || state === 'loading') notOpen = false;
        else if (state === 'waiting' || state === 'declined' || state === 'unanswered' || state === 'failed') notOpen = true;
      } else if (type === 'notification') {
        const title = item['title'];
        const body = item['body'];
        if (typeof title === 'string' || typeof body === 'string') this.o.lines.add(liveNotificationLine(title, body));
      } else if (type === 'withdrawn') {
        this.withdraw(item['id']);
      } else if (type === 'request') {
        const id = item['id'];
        if (typeof id !== 'string' || id.length === 0 || id.length > 128 || this.seen.has(id)) continue;
        this.remember(id);
        if (item['kind'] === 'approve') this.ask(id, item);
        else if (item['kind'] === 'interaction') this.stepWaits(id, item);
      }
    }
    this.notOpen = notOpen;
  }

  private remember(id: string): void {
    if (this.seen.size >= 256) this.seen.delete(this.seen.values().next().value as string);
    this.seen.add(id);
  }

  /** A request this page cannot show: it waits, said in the notice with `Open in browser`, until it is withdrawn or the run is left. */
  private cannotShow(id: string): void {
    if (this.unshown.size >= 256) this.unshown.delete(this.unshown.values().next().value as string);
    this.unshown.add(id);
  }

  /** A step of the person's the page cannot take: it waits, said in the notice, until it is withdrawn or the person cancels it here. */
  private stepWaits(id: string, item: Plain): void {
    const request = isPlain(item['request']) ? item['request'] : {};
    const interaction = isPlain(request['interaction']) ? request['interaction'] : {};
    if (this.steps.length >= MAX_STEPS) this.steps.shift();
    this.steps.push({ id, kind: interaction['kind'] });
  }

  /** The person's press on `Cancel` for a step that waits: answered as not taken, through the bridge, which sends it only for that press. */
  private cancelStep(id: string, event: Event): Promise<void> | undefined {
    if (this.stopped || !this.here || !this.steps.some((s) => s.id === id)) return undefined;
    if (!this.o.bridge.allowStep(id, event)) {
      this.noticeKey = undefined;
      this.render();
      return undefined;
    }
    // Cancel stays disabled until the answer was taken or refused; refused, it can be pressed again.
    return this.o.bridge.answerRequest(id, { done: false }).then((sent) => {
      if (this.stopped) return;
      const read = sent.ok && sent.result['isError'] === true ? readViewAnswer(sent.result) : undefined;
      if (sent.ok && read === undefined) this.dropStep(id);
      else if (read?.kind === 'refused' && read.code === 'not-here') this.answersLost = true;
      else if (read?.kind === 'refused' && read.code === 'bad-message') {
        this.dropStep(id);
        this.o.lines.add(NO_LONGER_WAITING);
      } else if (read !== undefined) this.o.lines.add(read.kind === 'refused' ? read.message : refusalLine(''));
      this.noticeKey = undefined;
      this.render();
    });
  }

  private dropStep(id: string): void {
    const i = this.steps.findIndex((s) => s.id === id);
    if (i >= 0) this.steps.splice(i, 1);
  }

  private ask(id: string, item: Plain): void {
    this.sheets.push({ id, abort: new AbortController(), item });
    this.nextSheet();
  }

  private withdraw(id: unknown): void {
    if (typeof id !== 'string') return;
    this.seen.delete(id);
    this.dropStep(id);
    this.unshown.delete(id);
    const i = this.sheets.findIndex((s) => s.id === id);
    if (i >= 0) this.sheets.splice(i, 1);
    // The sheet closes at once and answers nothing; the app is released.
    if (this.sheetOpen?.id === id) this.sheetOpen.abort.abort();
    if (this.answerRefused !== undefined && this.sheetOpen === undefined && this.sheets.length === 0) this.answerRefused = undefined;
  }

  /** Puts the next waiting permission request to the person, one at a time, while answers are given here. */
  private nextSheet(): void {
    const shell = this.shell;
    // A paused app shows no sheet: nothing can be answered while it is paused.
    if (this.sheetOpen !== undefined || shell === undefined || this.stopped || !this.here || this.asleep) return;
    const sheet = this.sheets.shift();
    if (sheet === undefined) return;
    this.sheetOpen = sheet;
    this.hold();
    const item = sheet.item;
    const meta = isPlain(item['meta']) ? item['meta'] : { name: '', description: '' };
    let shown = false;
    let decided: Promise<unknown>;
    try {
      decided = shell.approver.decide(item['requests'] as never, {
        app: item['app'] as never,
        principal: item['principal'] as never,
        meta: meta as never,
        ...(typeof item['moment'] === 'string' ? { moment: item['moment'] as never } : {}),
        signal: sheet.abort.signal,
        // Noted when the sheet is put on the screen, before its own delay starts: the bridge's delay then never counts
        // from later than the sheet's does.
        shown: () => {
          shown = true;
          this.o.bridge.sheetShown(sheet.id);
        },
        appInfoInBrowser: true,
      });
    } catch {
      decided = Promise.resolve(undefined);
    }
    const aborted = new Promise<undefined>((resolve) => sheet.abort.signal.addEventListener('abort', () => resolve(undefined), { once: true }));
    void Promise.race([decided, aborted]).then(async (answer) => {
      if (this.sheetOpen === sheet) this.sheetOpen = undefined;
      this.hold();
      // Withdrawn, left with its run, or moved to the browser: whoever closed it has already said what waits.
      if (sheet.abort.signal.aborted || this.stopped) {
        this.nextSheet();
        return;
      }
      if (!shown) {
        // The sheet could not show this request: it is never answered from here, and waits in the notice.
        this.cannotShow(sheet.id);
        this.render();
        this.nextSheet();
        return;
      }
      if (isPlain(answer)) {
        // The bridge sends it only after the person's own press on this sheet; a sheet closed any other way leaves the request waiting.
        const sent = await this.o.bridge.answerRequest(sheet.id, answer);
        if (this.stopped) return;
        const read = sent.ok && sent.result['isError'] === true ? readViewAnswer(sent.result) : undefined;
        if (!sent.ok && sent.unsent === true) {
          // Closed by a press the bridge does not count (made too soon after the sheet was shown): nothing was
          // answered, so the sheet is shown again at once rather than look answered until the next listing.
          this.sheets.unshift({ id: sheet.id, abort: new AbortController(), item });
        } else if (!sent.ok) this.seen.delete(sheet.id);
        else if (read === undefined) {
          if (this.answerRefused !== undefined) {
            this.answerRefused = undefined;
            this.render();
          }
        } else if (read.kind === 'refused' && read.code === 'not-here') {
          // Answers are given in the browser from now: the request waits there, and the notice says so.
          this.answersLost = true;
          this.sheets.unshift({ id: sheet.id, abort: new AbortController(), item });
          this.render();
        } else if (read.kind === 'refused' && read.code === 'bad-message') {
          // The question no longer waits (answered elsewhere, timed out, or of a run that ended): it is not shown again.
          this.answerRefused = undefined;
          this.o.lines.add(NO_LONGER_WAITING);
          this.render();
        } else {
          // The tools refused the answer (the app no longer runs, or the answer is too large): the sheet is shown again,
          // with their words and Try again beside it.
          this.answerRefusedFinal = read.kind === 'refused' && FINAL_CODES.has(read.code);
          this.answerRefused = read.kind !== 'refused' ? refusalLine('') : this.answerRefusedFinal ? cannotRetryLine(read.message) : read.message;
          this.sheets.unshift({ id: sheet.id, abort: new AbortController(), item });
          this.render();
        }
      } else this.seen.delete(sheet.id);
      this.nextSheet();
    });
  }

  /** Stops every press on a sheet that is not the person's own, and lets the bridge send the answer of one that is. */
  private guardSheets(): void {
    const types = ['click', 'auxclick', 'dblclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'keydown', 'keyup', 'keypress', 'submit', 'input', 'change'];
    const guard = (event: Event): void => {
      let path: readonly EventTarget[];
      try {
        path = event.composedPath();
      } catch {
        path = [];
      }
      const onSheet = path.some((n) => {
        const c = (n as { classList?: { contains?: (name: string) => boolean } }).classList;
        return typeof c?.contains === 'function' && (c.contains('oad-sheet-dialog') || c.contains('oad-prompt-dialog'));
      });
      if (!onSheet) return;
      if (event.isTrusted !== true) {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      const sheet = this.sheetOpen;
      if (sheet === undefined) return;
      if (event.type === 'click' || (event.type === 'keydown' && ((event as KeyboardEvent).key === 'Escape' || (event as KeyboardEvent).key === 'Esc'))) {
        // The sheet's own delay is read at the same moment as the bridge's, for this press: with the bridge's counted
        // from no later than the sheet's (`nextSheet`) and the two delays equal, a press the sheet counts is one the
        // bridge counted too, so the sheet never closes on an answer the bridge then holds back.
        const at = this.o.clock.now();
        this.pressTime = at;
        this.o.bridge.allowAnswer(sheet.id, event);
        this.o.clock.setTimeout(() => {
          if (this.pressTime === at) this.pressTime = undefined;
        }, 0);
      }
    };
    // Once the press has reached the sheet, the clock runs again.
    const handled = (): void => {
      this.pressTime = undefined;
    };
    const win = this.o.window;
    for (const t of types) win.addEventListener(t, guard, true);
    win.addEventListener('click', handled);
    win.addEventListener('keydown', handled);
    this.cleanups.push(() => {
      for (const t of types) win.removeEventListener(t, guard, true);
      win.removeEventListener('click', handled);
      win.removeEventListener('keydown', handled);
    });
  }

  // Asking.

  private watch(): void {
    this.guardSheets();
    const doc = this.doc;
    const onVisibility = (): void => {
      const was = this.hidden;
      this.hidden = doc.visibilityState === 'hidden';
      if (this.hidden) this.clearTimer();
      else if (was) this.poll();
    };
    doc.addEventListener('visibilitychange', onVisibility);
    this.cleanups.push(() => doc.removeEventListener('visibilitychange', onVisibility));
    this.hidden = doc.visibilityState === 'hidden';
    const IO = (this.o.window as unknown as { IntersectionObserver?: typeof IntersectionObserver }).IntersectionObserver;
    if (typeof IO === 'function') {
      try {
        const io = new IO((entries) => {
          const last = entries[entries.length - 1];
          if (last === undefined) return;
          if (last.isIntersecting) this.cameIntoView();
          else {
            this.outOfView = true;
            this.clearTimer();
          }
        });
        io.observe(this.o.chrome.root);
        this.cleanups.push(() => io.disconnect());
      } catch {
        // Without the observer only a hidden document stops the page asking.
      }
    }
    // The person's own press or keystroke anywhere in the page says it is seen, whatever the observer said.
    const win = this.o.window;
    const onSeen = (event: Event): void => {
      if (event.isTrusted === true) this.cameIntoView();
    };
    for (const t of ['pointerdown', 'keydown']) win.addEventListener(t, onSeen, true);
    this.cleanups.push(() => {
      for (const t of ['pointerdown', 'keydown']) win.removeEventListener(t, onSeen, true);
    });
    // The person's own presses and keystrokes in the app keep the fast pace.
    const region = this.o.chrome.region;
    const onUse = (event: Event): void => {
      if (event.isTrusted === true) this.activity();
    };
    for (const t of ['pointerdown', 'keydown', 'input']) region.addEventListener(t, onUse, true);
    this.cleanups.push(() => {
      for (const t of ['pointerdown', 'keydown', 'input']) region.removeEventListener(t, onUse, true);
    });
  }

  private activity(): void {
    this.lastActivity = this.o.clock.now();
    // A slow wait already set is cut short.
    if (this.timer !== undefined && this.timerAt - this.o.clock.now() > FAST_POLL_MS) this.schedule();
  }

  /**
   * Whether the next question may wait at the tools: only at the fast pace
   * (it can be seen, something happened lately, the app is not paused) and
   * while the chat product has let a question wait.
   */
  private mayHold(): boolean {
    if (this.waitLost || this.stopped || this.folded || this.hidden || this.outOfView || this.pauseDoubted || this.asleep) return false;
    return this.o.clock.now() - this.lastActivity < ACTIVE_MS;
  }

  /** How long until the next question, or undefined when the page must not ask now. */
  private pace(): number | undefined {
    if (this.stopped || this.folded || this.hidden || this.outOfView) return undefined;
    if (this.pauseDoubted) return PAUSE_CHECK_MS;
    if (this.asleep) return ASLEEP_POLL_MS;
    return this.o.clock.now() - this.lastActivity < ACTIVE_MS ? FAST_POLL_MS : SLOW_POLL_MS;
  }

  /** The frame was seen again: asks at once. */
  private cameIntoView(): void {
    if (!this.outOfView) return;
    this.outOfView = false;
    this.poll();
  }

  private clearTimer(): void {
    if (this.timer !== undefined) this.o.clock.clearTimeout(this.timer);
    this.timer = undefined;
    this.timerAt = Infinity;
  }

  private schedule(): void {
    this.clearTimer();
    if (this.polling) return;
    const pace = this.pace();
    if (pace === undefined) return;
    // After a question that waited was answered, the next one goes out at once.
    if (this.askNow && this.mayHold()) {
      this.poll();
      return;
    }
    const wait = pace;
    this.timerAt = this.o.clock.now() + wait;
    this.timer = this.o.clock.setTimeout(() => {
      this.timer = undefined;
      this.timerAt = Infinity;
      this.poll();
    }, wait);
  }

  /** Asks at once, unless a question is in flight; the next one is set when it is answered. */
  private poll(): void {
    if (this.polling || this.pace() === undefined) return;
    this.clearTimer();
    this.polling = true;
    const hold = this.mayHold();
    this.holding = hold;
    this.runningAnswer = false;
    this.emptyAnswer = false;
    this.askNow = false;
    const sentAt = this.o.clock.now();
    void this.call(hold ? { wait: HELD_QUESTION_MS } : {}, this.generation).then(() => {
      this.polling = false;
      this.holding = false;
      if (hold && !this.waitLost) {
        // An answer with nothing new long before the wait was over: the chat product may have cut the call short.
        const early = this.emptyAnswer && this.o.clock.now() - sentAt < HELD_QUESTION_MS / 2;
        this.early = early ? this.early + 1 : 0;
        if (this.early >= EARLY_ANSWERS) this.waitLost = true;
        // A refusal is asked about again at the usual pace, as before.
        this.askNow = !early && this.runningAnswer;
      }
      if (this.outboxAfterQuestion) {
        this.outboxAfterQuestion = false;
        this.pump();
      }
      this.schedule();
    });
  }
}

/** The id of a session message the page sends, when it has one. */
function messageId(text: string): number | undefined {
  try {
    const m = JSON.parse(text) as unknown;
    const id = isPlain(m) ? m['id'] : undefined;
    return typeof id === 'number' && Number.isSafeInteger(id) ? id : undefined;
  } catch {
    return undefined;
  }
}

/** The app's name, as a reader of `language` reads it (`null`: the default language), and its icon. */
function nameOf(definition: unknown, app: string, language: string | null): { name: string; icon: string | null } {
  const meta = isPlain(definition) && isPlain(definition['meta']) ? definition['meta'] : undefined;
  let written = typeof meta?.['name'] === 'string' ? meta['name'] : '';
  try {
    written = fixedText(definition as Definition, written, language);
  } catch {
    // A definition the page cannot read keeps its name as written.
  }
  const raw = cleanText(written, 120);
  return { name: raw === '' ? cleanText(app, 64) || 'App' : raw, icon: typeof meta?.['icon'] === 'string' ? cleanText(meta['icon'], 60) : null };
}
