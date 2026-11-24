/**
 * Looking at an app without a browser: `look` opens a definition on a host
 * that reaches nothing real, answers every permission by itself, shows each
 * main section or follows the acts it is given, and returns what a person
 * would see as text. `lookText` turns the result into one text for a
 * terminal or a model.
 *
 * A look runs what nobody has read, so it is held to these rules: no
 * network, device or real service is reached (services answer only from the
 * sample document, and every other one fails as unreachable); nothing is
 * kept on disk, sent, shown or scheduled outside the look; every step the
 * person would take in the host's own interface (choosing a file, a capture,
 * saving, sharing) is answered as cancelled; and the whole look is bounded
 * in time, in acts and in the size of what it returns.
 */
import { realpath, stat } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { clean, fileName } from './look-clean.ts';
import { fitResult, lookLines } from './look-fit.ts';
import { beyondActsWords, lookLimits } from './look-run.ts';
import { lookInThread } from './look-thread.ts';

export interface LookSource {
  /** Path of the definition file. */
  definition: string;
  /** Path of the sample document, or false for none. Default: `sample-data.json` beside the definition when it exists. */
  sample?: string | false;
  /** Extra directories searched for catalogs, design systems and included definitions. */
  registry?: string[];
  /**
   * The folder the caller keeps its apps in, as an absolute path. A definition elsewhere is refused before anything of it is
   * looked up, and nothing outside this folder is read but the core catalog. The caller sets it, never the model it serves.
   */
  within?: string;
}

export type LookAct =
  /** Go to a main section, by its id or its label. */
  | { section: string }
  /**
   * Press the control with this accessible name: a button, a link, a tab, a form's submit or cancel label, or a table row by its text
   * or by the text of one of its cells (whole, or a part of at least 3 characters that exactly one row shows).
   * `in` looks for it inside one item of a list, one row of a table, or one group or card, named by a text it shows or by its key;
   * `nth` (from 1) picks among controls of the name, counted in the order the screen prints them.
   */
  | { press: string; in?: string; nth?: number }
  /** Write a value to the input with this accessible name; a choice takes an option's value or its label. `in` and `nth` as for `press`. */
  | { set: string; value: unknown; in?: string; nth?: number }
  /** Go on as another of the look's `people`, by id: the same app, with what the others did to it, on that person's screen. */
  | { as: string }
  /**
   * Move the look's clock forward by an ISO 8601 duration (`PT2H`, `P1D`, `P1W`), with nobody at a screen, letting what falls due in
   * between happen in order; then the person is back and the screen is read. One wait is at most 366 days and the waits of a look
   * at most 5 years together; at most 500 things fall due in one wait.
   */
  | { wait: string }
  /** Leave the view on top. */
  | { back: true }
  /** Answer the confirmation the app is asking for. */
  | { answer: 'yes' | 'no' };

export interface LookOptions {
  /** The people who share the app, the owner first, at most 64; each id and name at most 200 characters, at most 64 roles of 64 characters. Default: one owner who holds every role. */
  people?: { id: string; name?: string; roles?: string[] }[];
  /** Whose screen to look at, by id. Default: the owner. */
  as?: string;
  /** Requests to decline, by their key in the definition (at most 100 keys of 200 characters), to see the app without them. Every other request is allowed when it is asked. */
  decline?: string[];
  /** What to do after the app opens, in order. With none, every main section is shown once. */
  acts?: LookAct[];
  /** The moment the app's clock shows when the look starts, as an ISO date and time. Default: now. Only a `wait` act moves it. */
  now?: string;
  /** The most characters the look returns in all, as `lookText` gives it. Default 60000, at least 2000 and at most 1000000. */
  maxChars?: number;
  /**
   * The most time the whole look may take, waiting for its turn included. Default 20000 ms, at least 3000 (starting the look takes
   * most of a second of it) and at most 60000; a value outside is brought within, with a note.
   */
  timeoutMs?: number;
  /**
   * When an optional request is answered: `'when needed'` (the default) at the moment an act of the look first needs it, as the
   * reference host asks one person; `'at once'` as the app opens, to see everything the app can show with it allowed.
   */
  allowOptional?: 'when needed' | 'at once';
  /**
   * Which screens are printed whole: `'all'` (the default), or `'last'`, where every screen but the last keeps its line of what
   * led to it, its problem lines, the questions waiting, the presenter's diagnostics and a line if the session ended, and one
   * line in place of its tree. With `'last'` the last screen is always printed: room for it and its problem lines is set aside
   * first, and the earlier screens get what is left, the oldest left out first, with one line that says how many. When a walk
   * ended at an act that could not be done, the screen it ended on is the last.
   */
  show?: 'all' | 'last';
}

export interface LookScreen {
  /** What led here: 'opened', or the act in words. */
  after: string;
  /** The screen as text, cleaned for a terminal. */
  text: string;
  /** One line for each node that draws as an error, and for each act that could not be done. */
  problems: string[];
  /**
   * The screen's number in the walk, from 1, given when screens before it were left out to keep the look within `maxChars`;
   * otherwise it is one more than the screen before it.
   */
  number?: number;
}

export interface LookResult {
  /** False when the app did not open: the checks failed, or the host refused it. */
  ok: boolean;
  /** The diagnostics of the checks, when they failed (as `oad validate` gives them). */
  diagnostics?: unknown[];
  /**
   * The warnings of the checks, when the definition passed them with warnings, at most 20: the checks are those of `oad validate`,
   * so a look that opened with none listed is of a definition that validates clean.
   */
  warnings?: { severity: string; code: string; pointer: string; message: string }[];
  /** Present when the definition passed its checks: how many warnings they gave, all of them, those not listed under `warnings` too. */
  checks?: { warnings: number };
  /** Why the app did not open, in the host's words, when it was not the checks. */
  failure?: string;
  /** The app's id and name, each at most 120 characters, and its version, at most 40. */
  app?: { id: string; name: string; version: string };
  /** The moment the look's clock showed as the app opened, as an ISO date and time: `now`, or the moment the look started. Only a `wait` act moves it. */
  clock?: string;
  /**
   * Whose screen the look opened on: the owner (who holds every role, unless `people` names the owner's roles) or a member,
   * with the roles they hold. An `as` act goes on as another person; the screens after it are theirs.
   */
  person?: {
    /** At most 64 characters. */
    id: string;
    /** At most 80 characters. */
    name: string;
    owner: boolean;
    /** At most 5, each at most 40 characters; `rolesBeyond` counts the rest. */
    roles: string[];
    everyRole: boolean;
    /** How many roles they hold beyond those in `roles`. */
    rolesBeyond?: number;
  };
  /** Every request the definition declares, each in the words the permission sheet uses, and how this look answered it: `not asked` when nothing the look did needed it. */
  asked: { key: string; required: boolean; text: string; answer: 'allowed' | 'declined' | 'not asked' }[];
  sections: { id: string; label: string }[];
  /** How many sections there are beyond those in `sections`, left out to keep the look within `maxChars`. */
  sectionsBeyond?: number;
  /**
   * The definition's stored entries (not derived, not read from a service, not view state), at most 30: whether each is one value
   * for everyone (`shared`), one for each person (`user`, the default), one for each person on each device (`device`), or kept for
   * the session only (`session`); `list` when it holds a list.
   */
  keeps?: { name: string; scope: 'shared' | 'user' | 'device' | 'session'; list: boolean }[];
  /** How many stored entries there are beyond those in `keeps`. */
  keepsBeyond?: number;
  screens: LookScreen[];
  /**
   * How many acts were not tried because an act before them could not be done as a person would do it (what the app refuses in
   * its own words does not end a walk): the walk ends at the first such act, whose screen is the last, and its problem lines say
   * so. Absent when every act given was tried.
   */
  actsNotTried?: number;
  /** Things the reader should know: a service the sample document does not answer for, text that was cut, the limit that ended the look. */
  notes: string[];
}

/** Acts done in one look, at most. */
export const MAX_ACTS = 40;
/** Characters of screen text returned by default, and at most. */
export const DEFAULT_MAX_CHARS = 60_000;
export const MAX_MAX_CHARS = 1_000_000;
/** Time a look may take by default, and at most, in milliseconds. */
export const DEFAULT_TIMEOUT_MS = 20_000;
export const MAX_TIMEOUT_MS = 60_000;

/** The largest definition file and sample document a look reads, in bytes. */
export const MAX_LOOK_FILE_BYTES = 2 * 1024 * 1024;
/** Registry directories a look searches, at most, besides the definition's own folder. */
export const MAX_LOOK_REGISTRY = 8;
/** Entries of `registry` a look takes, at most, duplicates included. */
const MAX_LOOK_REGISTRY_ENTRIES = 64;
/** The longest path a look takes, in characters. */
export const MAX_LOOK_PATH = 4096;

function refused(failure: string, notes: string[] = []): LookResult {
  return { ok: false, failure, asked: [], sections: [], screens: [], notes };
}

/** The source, checked for its shape and its bounds without reading anything: the source to give the look, or why it is refused. */
function checkSource(source: unknown): LookSource | string {
  if (source === null || typeof source !== 'object' || Array.isArray(source)) return 'The look could not start: the source must be an object that names the definition file.';
  const s = source as Record<string, unknown>;
  const path = (v: unknown): boolean => typeof v === 'string' && v !== '' && v.length <= MAX_LOOK_PATH;
  if (!path(s['definition'])) return `The look could not start: definition must be the path of the definition file, at most ${MAX_LOOK_PATH} characters.`;
  const out: LookSource = { definition: s['definition'] as string };
  if (s['sample'] !== undefined) {
    if (s['sample'] !== false && !path(s['sample'])) return `The look could not start: sample must be the path of a sample document, at most ${MAX_LOOK_PATH} characters, or false for none.`;
    out.sample = s['sample'] as string | false;
  }
  if (s['registry'] !== undefined) {
    const list = s['registry'];
    if (Array.isArray(list) && list.length > MAX_LOOK_REGISTRY_ENTRIES) return `The look could not start: registry lists ${list.length} entries; a look takes at most ${MAX_LOOK_REGISTRY_ENTRIES}, of which at most ${MAX_LOOK_REGISTRY} different directories.`;
    if (!Array.isArray(list) || !list.every(path)) return `The look could not start: registry must be a list of directory paths, each at most ${MAX_LOOK_PATH} characters.`;
    const seen = new Set<string>();
    const dirs: string[] = [];
    for (const d of list as string[]) {
      const at = resolve(d);
      if (seen.has(at)) continue;
      seen.add(at);
      dirs.push(d);
    }
    if (dirs.length > MAX_LOOK_REGISTRY) return `The look could not start: registry lists ${dirs.length} different directories; a look searches at most ${MAX_LOOK_REGISTRY}.`;
    out.registry = dirs;
  }
  // Whether the definition lies inside is the host's to decide, in one place.
  if (s['within'] !== undefined) {
    if (!path(s['within'])) return `The look could not start: within must be the path of the folder the apps are kept in, at most ${MAX_LOOK_PATH} characters.`;
    out.within = s['within'] as string;
  }
  return out;
}

/** Whether `path` lies below one of `folders`, by the path as written. */
function below(path: string, folders: readonly string[]): boolean {
  return folders.some((f) => path.startsWith(f.endsWith(sep) ? f : f + sep));
}

/**
 * Why the definition or the sample is too large to look at, by the size the file system gives; undefined when neither is. A file
 * that cannot be found is left for the look to report. A file the host would refuse without looking it up (a definition outside
 * `within`, a sample outside the definition's folder) is not looked up here either, so its size is never told.
 */
async function checkSizes(source: LookSource): Promise<string | undefined> {
  const definition = resolve(source.definition);
  const folder = dirname(definition);
  const kept: string[] = [];
  if (source.within !== undefined) {
    kept.push(resolve(source.within));
    try {
      kept.push(await realpath(kept[0]!));
    } catch {
      // The host says why the folder cannot be used.
    }
    if (!below(definition, kept)) return undefined;
  }
  const files: [string, string][] = [['definition file', definition]];
  if (typeof source.sample === 'string') {
    const sample = resolve(source.sample);
    if (below(sample, [folder])) files.push(['sample document', sample]);
  } else if (source.sample === undefined) files.push(['sample document', join(folder, 'sample-data.json')]);
  for (const [what, file] of files) {
    let size: number;
    try {
      const s = await stat(file);
      if (!s.isFile()) continue;
      size = s.size;
    } catch {
      continue;
    }
    if (size > MAX_LOOK_FILE_BYTES) return `The ${what} ${fileName(file, folder)} is larger than ${MAX_LOOK_FILE_BYTES} bytes (2 MiB), the most a look reads.`;
  }
  return undefined;
}

/** The longest value of a `set` act, as JSON. */
const MAX_SET_JSON = 64 * 1024;
/** The longest text each key of an act takes, as the look's thread bounds it; any other key's text is bounded by `MAX_ACT_TEXT`. */
const ACT_TEXT_BOUNDS: Readonly<Record<string, number>> = { section: 500, press: 500, set: 500, in: 500, as: 500, wait: 64 };
const MAX_ACT_TEXT = 500;
/** Keys of one act, at most, and the longest key. */
const MAX_ACT_KEYS = 8;
const MAX_ACT_KEY = 64;

/**
 * Whether `value` would be longer than `limit` characters as JSON, found
 * without writing it out: each text counts by its length alone, and the walk
 * stops as soon as the count passes `limit`, so its steps are bounded by
 * `limit` and never by the length of a text. A value nested without end is
 * longer than any limit.
 */
function longerThan(value: unknown, limit: number): boolean {
  let size = 0;
  const stack: unknown[] = [value];
  while (stack.length > 0) {
    const v = stack.pop();
    if (typeof v === 'string') size += v.length + 2;
    else if (v !== null && typeof v === 'object') {
      if (Array.isArray(v)) {
        size += 2 + v.length;
        if (size > limit) return true;
        for (let i = 0; i < v.length; i++) stack.push(v[i]);
      } else {
        const keys = Object.keys(v);
        size += 2 + keys.length;
        if (size > limit) return true;
        for (const k of keys) {
          size += k.length + 3;
          if (size > limit) return true;
          stack.push((v as Record<string, unknown>)[k]);
        }
      }
    } else size += 5;
    if (size > limit) return true;
  }
  return false;
}

/**
 * Why act `n` cannot be handed to the look's thread, checked by the lengths
 * and counts of its parts alone; undefined when it can. A text longer than
 * its bound, a list as an act, or a list or an object where a text belongs
 * is refused before anything is copied. A short act of the wrong shape is
 * left for the look, which names it in a problem line.
 */
function actBounds(act: unknown, n: number): string | undefined {
  const shape = 'an act is an object such as { "press": "Save" }';
  if (typeof act === 'string') return act.length > MAX_ACT_TEXT ? `act ${n} is a text of ${act.length} characters; ${shape}` : undefined;
  if (act === null || typeof act !== 'object') return undefined;
  if (Array.isArray(act)) return `act ${n} is a list; ${shape}`;
  const keys = Object.keys(act);
  if (keys.length > MAX_ACT_KEYS) return `act ${n} has ${keys.length} keys; ${shape}, with at most ${MAX_ACT_KEYS} keys`;
  for (const key of keys) {
    if (key.length > MAX_ACT_KEY) return `act ${n} has a key of ${key.length} characters; a key of an act is at most ${MAX_ACT_KEY}`;
    if (key === 'value') continue;
    const v = (act as Record<string, unknown>)[key];
    const named = clean(key, MAX_ACT_KEY);
    if (typeof v === 'string') {
      const bound = ACT_TEXT_BOUNDS[key] ?? MAX_ACT_TEXT;
      if (v.length > bound) return `act ${n}: ${named} is ${v.length} characters long, and an act's ${named} is at most ${bound} characters`;
    } else if (v !== null && typeof v === 'object') return `act ${n}: ${named} is ${Array.isArray(v) ? 'a list' : 'an object'}; it must be a text or a number`;
  }
  return undefined;
}

/**
 * An act as the look's thread is given it. A value that is not JSON data of
 * at most `MAX_SET_JSON` characters (one nested too deeply among them) is
 * left out, so the act gives its problem line in the look instead of
 * failing to reach the thread. Its size is measured without writing out a
 * value that is longer.
 */
function sendable(act: LookAct): LookAct {
  if (act === null || typeof act !== 'object' || !('value' in act)) return act;
  if (longerThan(act.value, MAX_SET_JSON)) return { ...act, value: undefined };
  let json: string | undefined;
  try {
    json = JSON.stringify(act.value);
  } catch {
    json = undefined;
  }
  return json === undefined || json.length > MAX_SET_JSON ? { ...act, value: undefined } : act;
}

/**
 * The options the look's thread is given: the known ones only, each person
 * with their id, name and roles only, and no more acts than a look does; or
 * why they cannot be given. Every check is by length and count, in a number
 * of steps set by the count of acts and people, so nothing long is looked
 * at or copied. The other options were bounded by `lookLimits`.
 */
function optionsToSend(options: LookOptions | undefined, notes: string[]): LookOptions | string {
  const o = options ?? {};
  const out: LookOptions = {};
  for (const key of ['as', 'decline', 'now', 'maxChars', 'timeoutMs', 'allowOptional', 'show'] as const) {
    if (o[key] !== undefined) (out as Record<string, unknown>)[key] = o[key];
  }
  if (Array.isArray(o.people)) out.people = o.people.map((p) => ({ id: p.id, ...(p.name === undefined ? {} : { name: p.name }), ...(p.roles === undefined ? {} : { roles: p.roles }) }));
  if (Array.isArray(o.acts)) {
    if (o.acts.length > MAX_ACTS) notes.push(beyondActsWords(o.acts.length));
    const acts = o.acts.slice(0, MAX_ACTS);
    for (let i = 0; i < acts.length; i++) {
      const why = actBounds(acts[i], i + 1);
      if (why !== undefined) return `The look could not start: ${why}; nothing of the look was started.`;
    }
    out.acts = acts.map(sendable);
  } else if (o.acts !== undefined) out.acts = o.acts;
  return out;
}

/**
 * Opens the app as a person would see it and returns what they would see.
 * The look runs in a thread of its own, which is ended at the time limit
 * whatever it is doing; nothing of it runs in the caller's thread. Never
 * throws and never rejects: a look that cannot start says why in `failure`.
 */
export async function look(source: LookSource, options?: LookOptions): Promise<LookResult> {
  const startedAt = Date.now();
  try {
    const limits = lookLimits(options);
    if (!limits.ok) return refused(limits.failure);
    const checked = checkSource(source);
    if (typeof checked === 'string') return refused(checked, limits.notes);
    const notes = [...limits.notes];
    const sent = optionsToSend(options, notes);
    if (typeof sent === 'string') return refused(sent, limits.notes);
    const endsAt = startedAt + limits.timeoutMs;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<'late'>((r) => (timer = setTimeout(() => r('late'), Math.max(0, endsAt - Date.now()))));
    const sized = await Promise.race([checkSizes(checked), late]).finally(() => clearTimeout(timer));
    if (sized === 'late') return refused(`The app did not open within the time limit of ${limits.timeoutMs} ms.`, [...limits.notes, `the look reached its time limit of ${limits.timeoutMs} ms before its files could be measured`]);
    if (sized !== undefined) return refused(sized, limits.notes);
    return fitResult(await lookInThread({ data: { source: checked, options: sent, endsAt, startedAt }, timeoutMs: limits.timeoutMs, startedAt, notes }), limits.maxChars, limits.show);
  } catch {
    return refused('The look could not run; nothing of the app was opened.');
  }
}

/**
 * The result as one text for a terminal or a model: what was asked, the
 * sections, each screen, the notes. Every line is cleaned for a terminal, and
 * a value from the app is kept to one line or put under an indentation of its
 * own, so nothing from the app can start a line of the look's own. For a
 * result `look` gave, the text is at most `maxChars` long.
 */
export function lookText(result: LookResult): string {
  return `${lookLines(result).join('\n')}\n`;
}
