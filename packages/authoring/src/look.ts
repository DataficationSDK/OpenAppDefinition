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
import { DEFAULT_MAX_INCLUDED, FLOOR_ASSET_BYTES, FLOOR_ASSET_COUNT, MAX_INCLUDED_CEILING } from '@openappdefinition/core';
import { clean, fileName } from './look-clean.ts';
import { MAX_ACTS_CEILING, fitResult, lookLines } from './look-fit.ts';

export { MAX_ACTS_CEILING } from './look-fit.ts';
import { DEFAULT_SIZES, limitWords, sizeBounds, sizeWords } from './sizes.ts';
import { beyondActsWords, lookLimits } from './look-run.ts';

export { FRAMES_MS, MAX_FRAMES } from './look-run.ts';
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
  /**
   * The definitions the app includes as parts, at every depth, as the caller found them, at most `maxIncluded`: for a caller that
   * keeps its apps in a store of its own and finds each included definition there by its id and version. With them, no `source`
   * hint is followed. These are the host's option of that name, not the copies a definition file carries in its own `included`,
   * which the host reads from the file. The caller sets it, never the model it serves.
   */
  included?: unknown[];
  /**
   * The most apps the app may include in all, counting the parts of its parts once each, whether its file carries them or they are
   * found elsewhere (the setting `maxIncluded`): a whole number from 0 to `MAX_INCLUDED_CEILING`. Default `DEFAULT_MAX_INCLUDED`. It
   * also bounds `included` and `pictures`. The caller sets it, never the model it serves.
   */
  maxIncluded?: number;
  /**
   * The bytes of pictures by digest, for assets that come without `data`, such as those of the included definitions: for a caller
   * that keeps an app's pictures apart from its definitions. At most `MAX_LOOK_PICTURES`, each at most the bytes of one picture
   * every host accepts. Each is checked against the entry that names it before it is used. The caller sets it, never the model.
   */
  pictures?: ReadonlyMap<string, Uint8Array>;
}

/** Pictures a look takes by digest, at most, for a setting `maxIncluded`: those of an app and of every definition it may include, at the count every host accepts. */
export function lookPictures(maxIncluded: number = DEFAULT_MAX_INCLUDED): number {
  return FLOOR_ASSET_COUNT * (maxIncluded + 1);
}
/** Pictures a look takes by digest, at most, at the default setting `maxIncluded`. */
export const MAX_LOOK_PICTURES = lookPictures();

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
  /**
   * Select a row of the list or the table with this accessible name, by its number from 1 in the order the screen prints the rows,
   * as a person's press on the row selects it. Only a list or a table whose selection the app takes can be selected in.
   */
  | { select: string; row: number; nth?: number }
  /**
   * Move an item of the list with this accessible name to another list, as the item's Move menu on the page does: the item by
   * its row, from 1 in the order the screen prints the rows, and the list it goes to by its label, as the menu names it. Only a
   * list whose items the app lets a person move offers it. `at` is the row the item has after the move in the list it lands
   * in, from 1, for a list a person puts in order; without `to` the item stays in its own list, and `at` is then required.
   * Onto another list a person orders, without `at` the item takes the first row, as the menu gives it. `nth` (from 1) picks
   * among lists of the name.
   */
  | { move: string; row: number; to?: string; at?: number; nth?: number }
  /**
   * Press on the canvas with this accessible name, as a person's pointer does. `grid` lays columns and rows over the canvas
   * (a number for as many of each, or `[columns, rows]`), and each of `cells` is `[column, row]`, counted from 0 at the top left;
   * the canvas is pressed at the middle of each cell. Each cell is pressed and released in turn; with `drag`, the pointer is
   * pressed at the first cell, moved through the others in order and released at the last. Only a canvas that takes the pointer
   * can be painted on. For both, `nth` (from 1) picks among controls of the name, counted in the order the screen prints them.
   */
  | { paint: string; grid: number | [number, number]; cells: [number, number][]; drag?: boolean; nth?: number }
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
  /**
   * The people who share the app, the owner first, at most 64; each id and name at most 200 characters, at most 64 roles of 64
   * characters, and at most 16 language tags of 64 characters. Default: one owner who holds every role.
   */
  people?: { id: string; name?: string; roles?: string[]; languages?: string[] }[];
  /** Whose screen to look at, by id. Default: the owner. */
  as?: string;
  /**
   * The languages of the person looked as (`as`, or the owner), in order of preference, as a browser gives them (`ar-EG`, `ja`),
   * at most 16 tags of 64 characters: an app that carries its texts in several languages is shown as that person reads it. It
   * takes the place of the languages `people` gives that person. Default: the person's own from `people`, else none, and an app
   * that declares its languages is then shown in the language of the look's locale (en-US) where it carries one, else in its default.
   */
  languages?: string[];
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
   * The largest definition the look takes, in bytes as compact JSON. Default `DEFAULT_DEFINITION_BYTES` (2.5 MiB), the size every
   * host accepts; the drafts give their own. The largest definition file and sample document read follow from it
   * (`SizeBounds.definitionFileBytes`).
   */
  maxDefinitionBytes?: number;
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
  /**
   * The most acts the look does (the setting `maxActs`): a whole number from 1 to `MAX_ACTS_CEILING`. Default `DEFAULT_MAX_ACTS`.
   * Acts given beyond it are not tried, and a note says how many, the number in force and that `--max-acts` (of `oad author` and `oad look`) raises it.
   * It is the setting of whoever runs the look, such as the tool server, and not an input of the agent.
   */
  maxActs?: number;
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
  /**
   * The main section chosen on this screen, by its id as `sections` lists it; `null` when the app has main sections and none of
   * them is chosen (a view that is not a section's is at the bottom), and absent when the app has none. Each screen says its own,
   * since an act may choose another.
   */
  section?: string | null;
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
   * For an app that declares its languages (`localization`): the language the screen of the person looked as is shown in (one of
   * the app's own tags), its direction, the locale numbers and dates are written for, the app's languages (at most 64, each at most
   * 40 characters) and its default, and the languages the look was given for that person.
   */
  language?: { language: string; direction: 'ltr' | 'rtl'; locale: string; languages: string[]; default: string; person?: string[] };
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
  asked: { key: string; required: boolean; text: string; answer: 'allowed' | 'declined' | 'not asked' | 'given without asking'; given?: string }[];
  /**
   * The main sections offered as the app opened, in order: each by its id and label, the heading of the group it is in when it is in
   * one (each at most 200 characters), and how many things wait in it then, when that is above zero. Which one is chosen is said
   * by each screen (`LookScreen.section`).
   */
  sections: { id: string; label: string; group?: string; count?: number }[];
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
  /**
   * The expressions that used more than 80 percent of the cost budget one expression may use (100000 units) while the look ran
   * the app, or ran out of it: one line each, the costliest first, that says where the expression is (its pointer in the
   * definition, and the label of the part it draws where it has one), what it cost and what to do. At most 10, then a line that
   * counts the rest. Absent when there are none.
   */
  costs?: string[];
  /**
   * For an app with a rule on a timer of under a second (an animation): the frames the look ran after its last screen, by
   * letting that rule fall due on the look's clock with the person at the screen, at most `MAX_FRAMES` of them and for at most
   * `FRAMES_MS` milliseconds; how many of them had a part that could not be drawn, and the first such problem. The screens
   * printed are those before these frames. Absent when the app has no such rule or the look stopped before.
   */
  frames?: { rule: string; every: string; ran: number; failed: number; ms: number; first?: string };
}

/** Acts done in one look, at most, when the setting `maxActs` is not given. */
export const DEFAULT_MAX_ACTS = 100;

/** Why `value` cannot be the setting `maxActs`, or undefined when it can. */
export function maxActsProblem(value: unknown): string | undefined {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > MAX_ACTS_CEILING) {
    return `The most acts one look does (maxActs) must be a whole number from 1 to ${MAX_ACTS_CEILING}.`;
  }
  return undefined;
}
/** The largest row number a `select` act gives, and the largest `nth` of an act. */
export const MAX_SELECT_ROW = 10_000;
export const MAX_NTH = 10_000;
/** Cells one `paint` act presses, at most: a picture of 16 by 16 in one act. */
export const MAX_PAINT_CELLS = 256;
/** Columns, and rows, of the grid a `paint` act lays over a canvas, at most. */
export const MAX_PAINT_GRID = 1000;
/** Characters of screen text returned by default, and at most. */
export const DEFAULT_MAX_CHARS = 60_000;
export const MAX_MAX_CHARS = 1_000_000;
/** Time a look may take by default, and at most, in milliseconds. */
export const DEFAULT_TIMEOUT_MS = 20_000;
export const MAX_TIMEOUT_MS = 60_000;

/**
 * The largest definition file a look reads by default, in bytes: a definition of the size every host accepts, written with
 * indentation, with room for pictures and for the copies it carries (see `SizeBounds.definitionFileBytes`).
 */
export const MAX_LOOK_FILE_BYTES = DEFAULT_SIZES.definitionFileBytes;
/** The largest sample document a look reads by default, in bytes (see `SizeBounds.fileBytes`). */
export const MAX_LOOK_SAMPLE_BYTES = DEFAULT_SIZES.fileBytes;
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
  const most = s['maxIncluded'] ?? DEFAULT_MAX_INCLUDED;
  if (typeof most !== 'number' || !Number.isInteger(most) || most < 0 || most > MAX_INCLUDED_CEILING) return `The look could not start: maxIncluded must be a whole number from 0 to ${MAX_INCLUDED_CEILING}.`;
  if (s['maxIncluded'] !== undefined) out.maxIncluded = most;
  if (s['included'] !== undefined) {
    const list = s['included'];
    if (!Array.isArray(list) || list.length > most || !list.every((d) => d !== null && typeof d === 'object' && !Array.isArray(d))) {
      return `The look could not start: included must be a list of at most ${most} definitions (the setting maxIncluded is ${most}, and oad author --max-included raises it).`;
    }
    if (list.length > 0) out.included = list;
  }
  if (s['pictures'] !== undefined) {
    const map = s['pictures'];
    const pictures = lookPictures(most);
    if (!(map instanceof Map) || map.size > pictures || ![...map].every(([k, v]) => typeof k === 'string' && k.length <= 128 && v instanceof Uint8Array && v.length <= FLOOR_ASSET_BYTES)) {
      return `The look could not start: pictures must map at most ${pictures} digests to the bytes of a picture of at most ${FLOOR_ASSET_BYTES} bytes.`;
    }
    if (map.size > 0) out.pictures = map as ReadonlyMap<string, Uint8Array>;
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
async function checkSizes(source: LookSource, bounds: { definition: number; sample: number }): Promise<string | undefined> {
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
    const maxBytes = what === 'definition file' ? bounds.definition : bounds.sample;
    if (size > maxBytes) return `The ${what} ${fileName(file, folder)} is ${sizeWords(size)}, more than the ${limitWords(maxBytes)} a look reads.`;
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

/** A whole number from `min` to `max`. */
function whole(v: unknown, min: number, max: number): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
}

/** Why a `select` act is not one a look takes, by its shape and bounds alone; undefined when it is. */
export function selectProblem(act: Record<string, unknown>): string | undefined {
  const keys = Object.keys(act);
  if (!keys.every((k) => k === 'select' || k === 'row' || k === 'nth') || !keys.includes('row')) return 'a select act is { "select": "Layers", "row": 2 }, with "nth" when several have the name, and no other fields';
  if (typeof act['select'] !== 'string') return 'select names a list or a table by its label, as a text';
  if (act['select'].length > MAX_ACT_TEXT) return `select is ${act['select'].length} characters long, and a name is at most ${MAX_ACT_TEXT} characters`;
  if (!whole(act['row'], 1, MAX_SELECT_ROW)) return `row must be a whole number from 1 to ${MAX_SELECT_ROW}`;
  if (act['nth'] !== undefined && !whole(act['nth'], 1, MAX_NTH)) return `nth must be a whole number from 1 to ${MAX_NTH}`;
  return undefined;
}

/** Why a `move` act is not one a look takes, by its shape and bounds alone; undefined when it is. */
export function moveProblem(act: Record<string, unknown>): string | undefined {
  const keys = Object.keys(act);
  if (!keys.every((k) => k === 'move' || k === 'row' || k === 'to' || k === 'at' || k === 'nth') || !keys.includes('row') || (!keys.includes('to') && !keys.includes('at')))
    return 'a move act is { "move": "To do", "row": 2, "to": "Done" }, with "at" for the row it takes in a list a person puts in order, { "move": "Priorities", "row": 4, "at": 1 } to put it elsewhere in its own list, "nth" when several lists have the name, and no other fields';
  if (typeof act['move'] !== 'string') return 'move names a list by its label, as a text';
  if (act['move'].length > MAX_ACT_TEXT) return `move is ${act['move'].length} characters long, and a name is at most ${MAX_ACT_TEXT} characters`;
  if (act['to'] !== undefined && typeof act['to'] !== 'string') return 'to names the list the item goes to by its label, as a text';
  if (typeof act['to'] === 'string' && act['to'].length > MAX_ACT_TEXT) return `to is ${act['to'].length} characters long, and a name is at most ${MAX_ACT_TEXT} characters`;
  if (!whole(act['row'], 1, MAX_SELECT_ROW)) return `row must be a whole number from 1 to ${MAX_SELECT_ROW}`;
  if (act['at'] !== undefined && !whole(act['at'], 1, MAX_SELECT_ROW)) return `at must be a whole number from 1 to ${MAX_SELECT_ROW}`;
  if (act['nth'] !== undefined && !whole(act['nth'], 1, MAX_NTH)) return `nth must be a whole number from 1 to ${MAX_NTH}`;
  return undefined;
}

/** A `paint` act as it is done: the canvas's name, the grid over it, the cells in order, and whether they are one drag. */
export interface PaintPlan {
  name: string;
  columns: number;
  rows: number;
  cells: [number, number][];
  drag: boolean;
  nth?: number;
}

/**
 * A `paint` act as it is done, or why it is not one a look takes, by its
 * shape and bounds alone: the count of cells is checked before any cell is
 * read, and each column and row is a whole number inside the grid.
 */
export function paintPlan(act: Record<string, unknown>): PaintPlan | string {
  const keys = Object.keys(act);
  if (!keys.every((k) => ['paint', 'grid', 'cells', 'drag', 'nth'].includes(k)) || !keys.includes('grid') || !keys.includes('cells')) return 'a paint act is { "paint": "Picture", "grid": 16, "cells": [[3, 4], [4, 4]] }, with "drag": true when the cells are one drag, "nth" when several have the name, and no other fields';
  const name = act['paint'];
  if (typeof name !== 'string') return 'paint names a canvas by its label, as a text';
  if (name.length > MAX_ACT_TEXT) return `paint is ${name.length} characters long, and a name is at most ${MAX_ACT_TEXT} characters`;
  const grid = act['grid'];
  const gridWords = `grid must be a whole number from 1 to ${MAX_PAINT_GRID}, or [columns, rows] of two such numbers`;
  let columns: number;
  let rows: number;
  if (whole(grid, 1, MAX_PAINT_GRID)) columns = rows = grid;
  else if (Array.isArray(grid) && grid.length === 2 && whole(grid[0], 1, MAX_PAINT_GRID) && whole(grid[1], 1, MAX_PAINT_GRID)) [columns, rows] = [grid[0], grid[1]];
  else return gridWords;
  if (act['drag'] !== undefined && typeof act['drag'] !== 'boolean') return 'drag must be true or false';
  const nth = act['nth'];
  if (nth !== undefined && !whole(nth, 1, MAX_NTH)) return `nth must be a whole number from 1 to ${MAX_NTH}`;
  const cells = act['cells'];
  if (!Array.isArray(cells) || cells.length === 0) return `cells must be a list of 1 to ${MAX_PAINT_CELLS} cells, each [column, row]`;
  if (cells.length > MAX_PAINT_CELLS) return `cells lists ${cells.length} cells; one paint act presses at most ${MAX_PAINT_CELLS}, so paint in several acts`;
  const out: [number, number][] = [];
  for (let i = 0; i < cells.length; i++) {
    const c: unknown = cells[i];
    if (!Array.isArray(c) || c.length !== 2 || !whole(c[0], 0, columns - 1) || !whole(c[1], 0, rows - 1)) return `cell ${i + 1} must be [column, row], a column a whole number from 0 to ${columns - 1} and a row from 0 to ${rows - 1}, for a grid of ${columns} by ${rows}`;
    out.push([c[0], c[1]]);
  }
  return { name, columns, rows, cells: out, drag: act['drag'] === true, ...(typeof nth === 'number' ? { nth } : {}) };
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
  // The two acts with numbers and cells are checked whole, their bounds included, before anything runs.
  if (keys.includes('paint')) {
    const plan = paintPlan(act as Record<string, unknown>);
    return typeof plan === 'string' ? `act ${n}: ${plan}` : undefined;
  }
  if (keys.includes('select')) {
    const why = selectProblem(act as Record<string, unknown>);
    return why === undefined ? undefined : `act ${n}: ${why}`;
  }
  if (keys.includes('move')) {
    const why = moveProblem(act as Record<string, unknown>);
    return why === undefined ? undefined : `act ${n}: ${why}`;
  }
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
 * with their id, name, roles and languages only, and no more acts than a look does; or
 * why they cannot be given. Every check is by length and count, in a number
 * of steps set by the count of acts and people, so nothing long is looked
 * at or copied. The other options were bounded by `lookLimits`.
 */
function optionsToSend(options: LookOptions | undefined, notes: string[]): LookOptions | string {
  const o = options ?? {};
  const out: LookOptions = {};
  for (const key of ['as', 'decline', 'now', 'maxChars', 'timeoutMs', 'allowOptional', 'show', 'maxDefinitionBytes', 'languages', 'maxActs'] as const) {
    if (o[key] !== undefined) (out as Record<string, unknown>)[key] = o[key];
  }
  if (Array.isArray(o.people)) out.people = o.people.map((p) => ({ id: p.id, ...(p.name === undefined ? {} : { name: p.name }), ...(p.roles === undefined ? {} : { roles: p.roles }), ...(p.languages === undefined ? {} : { languages: p.languages }) }));
  if (Array.isArray(o.acts)) {
    // The setting was checked by `lookLimits` before this runs.
    const most = o.maxActs ?? DEFAULT_MAX_ACTS;
    if (o.acts.length > most) notes.push(beyondActsWords(o.acts.length, most));
    const acts = o.acts.slice(0, most);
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
    // A definition file has room for the copies it carries; a sample document does not carry any.
    const sizes = options?.maxDefinitionBytes === undefined ? DEFAULT_SIZES : sizeBounds(options.maxDefinitionBytes);
    const sized = await Promise.race([checkSizes(checked, { definition: sizes.definitionFileBytes, sample: sizes.fileBytes }), late]).finally(() => clearTimeout(timer));
    if (sized === 'late') return refused(`The app did not open within the time limit of ${limits.timeoutMs} ms.`, [...limits.notes, `the look reached its time limit of ${limits.timeoutMs} ms before its files could be measured`]);
    if (sized !== undefined) return refused(sized, limits.notes);
    return fitResult(await lookInThread({ data: { source: checked, options: sent, endsAt, startedAt }, timeoutMs: limits.timeoutMs, startedAt, notes, show: limits.show }), limits.maxChars, limits.show);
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
