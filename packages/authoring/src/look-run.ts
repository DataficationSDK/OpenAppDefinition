/**
 * How a look runs: the definition is read and checked as the host reads it
 * (`loadSource`), opened on a host of its own (`lookHost`), and shown through
 * the view presenter's session, which a painter would draw. Every wait is
 * bounded by the look's time limit, and whatever happens the host is taken
 * down before the look returns.
 */
import { DEFAULT_DEFINITION_BYTES, definitionLimitProblem } from './sizes.ts';
import { DEFAULT_PERSON, HostError, checkInstance, checkPeople, loadFailure, loadSource } from '@openappdefinition/host';
import type { AppData, LoadedSource, Person, PersonSpec } from '@openappdefinition/host';
import { appLanguages } from '@openappdefinition/core';
import type { AssetSource } from '@openappdefinition/core';
import type { FetchLike } from '@openappdefinition/providers';
import { CORE_CATALOG, SAMPLE_RECORDS, treeBindings } from '@openappdefinition/providers';
import { dirname } from 'node:path';
import { evaluate } from '@openappdefinition/expr';
import { MAX_CASCADE } from '@openappdefinition/runtime';
import type { App, RequestView } from '@openappdefinition/runtime';
import { choiceForm, choiceOptions, choiceRole, createSession, doneLine, renderText } from '@openappdefinition/view';
import type { LocalSession, ResolvedSurface, Section, SessionResult, ViewNode } from '@openappdefinition/view';
import { FileNames, MAX_LINE, clean, cleanText } from './look-clean.ts';
import { MAX_NAMES_LOOKED, MAX_OFFERED, MIN_PART, Places, byName, mapScreen, readable, shortControl, textsOf } from './look-scope.ts';
import type { ScreenMap, Target } from './look-scope.ts';
import { MAX_APP_ID, MAX_APP_NAME, MAX_APP_VERSION, MAX_KEEPS, MAX_WARNINGS, MIN_MAX_CHARS, MAX_CLEANED, MAX_PROBLEM, OFFERS, boundedPerson, cutLine, fitLine, fitResult, fitText, fitted, personWords, said, token, unprinted } from './look-fit.ts';
import { MAX_ASKED, MAX_SENT, declaredRoles, lookHost, unreachableInLook, wording } from './look-host.ts';
import { CostTally, costWarnings, fastRules } from './look-costs.ts';
import type { LinkedTree, TimedRule } from './look-costs.ts';
import type { AskedRequest, LookClock, LookHost } from './look-host.ts';
import { DEFAULT_MAX_ACTS, DEFAULT_MAX_CHARS, MAX_ACTS_CEILING, DEFAULT_TIMEOUT_MS, MAX_MAX_CHARS, MAX_TIMEOUT_MS, maxActsProblem, moveProblem, paintPlan, selectProblem } from './look.ts';
import type { LookOptions, LookResult, LookScreen, LookSource, PaintPlan } from './look.ts';
import { MOVE_WORDS, hasIcon, hitTest, listMoveOffer, shapesOf } from '@openappdefinition/web';
import { CoveredTexts } from './look-canvas.ts';
import { MissingTokens } from './look-colors.ts';

/** For tests only: stand-ins a test uses to watch what a look does. */
export interface LookHooks {
  /** What the HTTP provider is given in place of the network. */
  fetch?: FetchLike;
  /** Told each step as it starts (`loaded`, `opened`, `act 1`, ...). A hook that throws stops the look there. */
  step?: (name: string) => void;
  /** The moment on `Date.now()` by which the look must have ended, when that comes before its own time limit. */
  endsAt?: number;
  /** How many milliseconds of the time limit had gone, on `Date.now()`, before the look's thread was ready to open the app. */
  started?: number;
  /** Told what the look has read so far, after each screen, so that it is not lost when the look is ended from outside. */
  progress?: (so: LookProgress) => void;
  /** Told, as the look ends, how many timers its clock fired: `fired` that fell due, `ticks` refreshes of `env`. */
  clock?: (counts: { fired: number; ticks: number }) => void;
  /** Bounds of the look lowered, so that a test reaches them in a few acts; each is at most the look's own. */
  bounds?: Partial<LookBounds>;
}

/** Bounds of what a look keeps and reads for each screen, which a test may lower through `LookHooks.bounds`. */
export interface LookBounds {
  /** Audit records read for one screen to find the operations refused for want of a permission. */
  deniedRead: number;
  /** Lines about permissions on one screen, before the line that counts the rest. */
  permissionLines: number;
  /** Inputs kept touched for each person. */
  touched: number;
}

export const LOOK_BOUNDS: Readonly<LookBounds> = { deniedRead: 2000, permissionLines: 6, touched: 500 };

/** The look's bounds with those a test lowered: never above the look's own, never below 1. */
function boundsOf(given: Partial<LookBounds> | undefined): LookBounds {
  const out = { ...LOOK_BOUNDS };
  for (const k of Object.keys(out) as (keyof LookBounds)[]) {
    const v = given?.[k];
    if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 1) out[k] = Math.min(v, LOOK_BOUNDS[k]);
  }
  return out;
}

/** What a look has read so far: the last screen read, and what is known by then. */
export interface LookProgress {
  app?: LookResult['app'];
  person?: LookResult['person'];
  keeps?: LookResult['keeps'];
  keepsBeyond?: number;
  warnings?: LookResult['warnings'];
  checks?: LookResult['checks'];
  clock?: string;
  language?: LookResult['language'];
  actsNotTried?: number;
  /** How far the walk of the acts given had come when this screen was read. */
  walk?: Walk;
  sections: LookResult['sections'];
  asked: LookResult['asked'];
  notes: string[];
  screen: LookScreen;
  /** With show "last": the short form of the screen before `screen`, which takes its place now that it is no longer the last. */
  previous?: LookScreen;
}

/** The shortest time limit a look takes: starting the look's thread takes most of a second, and the app needs time of its own. */
const MIN_TIMEOUT_MS = 3000;
const MAX_PEOPLE = 64;
/** The longest id or name of a person, the most roles one holds and the longest role, as the host takes them. */
const MAX_PERSON_TEXT = 200;
const MAX_PERSON_ROLES = 64;
const MAX_ROLE_TEXT = 64;
/** Requests a look may decline, at most, and the longest key. */
const MAX_DECLINE = 100;
const MAX_DECLINE_KEY = 200;
/** The longest moment `now` takes. */
const MAX_NOW = 64;
const MAX_NOTES = 60;
const MAX_PROBLEMS = 40;
const MAX_NAMES_LISTED = 30;
const MAX_VALUE_JSON = 64 * 1024;

class OptionsError extends Error {}

/** The look ran out of time. */
class TimeUp extends Error {}

/** The look's time limit, on the real clock: every wait of the look races it. */
class Deadline {
  private readonly timer: ReturnType<typeof setTimeout>;
  private readonly gate: Promise<typeof TimeUp>;
  private readonly end: number;

  constructor(ms: number) {
    this.end = Date.now() + ms;
    let fire: (v: typeof TimeUp) => void = () => {};
    this.gate = new Promise((resolve) => (fire = resolve));
    this.timer = setTimeout(() => fire(TimeUp), ms);
  }

  /** The value of `work`, or a `TimeUp` thrown when the time limit comes first. */
  async race<T>(work: Promise<T>): Promise<T> {
    work.catch(() => {});
    const r = await Promise.race([work, this.gate]);
    if (r === TimeUp) throw new TimeUp();
    return r as T;
  }

  /** Waits for `work` at most `ms` (and never past the time limit). */
  async within<T>(work: Promise<T>, ms: number): Promise<{ done: true; value: T } | { done: false }> {
    work.catch(() => {});
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = new Promise<'waited'>((resolve) => (timer = setTimeout(() => resolve('waited'), Math.max(0, Math.min(ms, this.end - Date.now())))));
    try {
      const r = await this.race(Promise.race([work.then((value) => ({ value })), waited]));
      return r === 'waited' ? { done: false } : { done: true, value: r.value };
    } finally {
      clearTimeout(timer);
    }
  }

  clear(): void {
    clearTimeout(this.timer);
  }
}

/** Waits for `work` at most `ms`, whatever it does. */
async function bounded(work: Promise<unknown>, ms: number): Promise<void> {
  work.catch(() => {});
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([work.then(() => {}, () => {}), new Promise<void>((resolve) => (timer = setTimeout(resolve, ms)))]);
  clearTimeout(timer);
}

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

interface Read {
  people: PersonSpec[];
  /** The languages of each person that has them, by id. */
  languages: Map<string, string[]>;
  /** Whether the caller gave the people, rather than the one owner of every look. */
  peopleGiven: boolean;
  as: string;
  decline: Set<string>;
  acts: unknown[] | undefined;
  now: string;
  maxChars: number;
  timeoutMs: number;
  allowOptional: 'when needed' | 'at once';
  show: 'all' | 'last';
  /** The largest definition the look takes, in bytes as compact JSON. */
  maxDefinitionBytes: number;
  /** The most acts the look does. */
  maxActs: number;
}

/** The most language tags a person of the look is given, and the longest tag. */
const MAX_PERSON_LANGUAGES = 16;
const MAX_LANGUAGE_TAG = 64;

/** A person's languages, checked by count and length; the tags themselves are read by the engine, which skips one it cannot read. */
function languageList(value: unknown, what: string): string[] {
  if (!Array.isArray(value) || value.length > MAX_PERSON_LANGUAGES || !value.every((t) => typeof t === 'string' && t.length > 0 && t.length <= MAX_LANGUAGE_TAG)) {
    throw new OptionsError(`${what} must be a list of at most ${MAX_PERSON_LANGUAGES} language tags, such as ["ar-EG"] or ["ja-JP", "en"], each at most ${MAX_LANGUAGE_TAG} characters`);
  }
  return [...value] as string[];
}

/** The session's environment for a person of the look: their languages, when the look was given them. */
function envOf(o: Read, id: string): { env?: { languages: string[] } } {
  const languages = o.languages.get(id);
  return languages === undefined ? {} : { env: { languages } };
}

/**
 * What the screen of a person is shown in, for an app that declares its languages: the shown language, its direction and the
 * locale from the app's session, and the app's own languages; undefined for an app without `localization`.
 */
function shownLanguageOf(definition: unknown, app: App, person: readonly string[] | undefined): LookResult['language'] {
  const shown = app.language();
  if (shown.language === null) return undefined;
  const localization = (definition as { localization?: { default?: unknown } }).localization;
  const dflt = typeof localization?.default === 'string' ? localization.default : shown.language;
  const languages = appLanguages(definition as never);
  return {
    language: cutLine(shown.language, 40),
    direction: shown.direction,
    locale: cutLine(shown.locale, 40),
    languages: languages.slice(0, 64).map((l) => cutLine(l, 40)),
    default: cutLine(dflt, 40),
    ...(person === undefined ? {} : { person: person.map((l) => cutLine(l, 40)) }),
  };
}

/** The options, checked. Throws `OptionsError` with words that say what to change. */
function readOptions(options: unknown, notes: Notes): Read {
  if (options === undefined) options = {};
  if (!isObject(options)) throw new OptionsError('the options must be an object');
  const o = options as LookOptions;
  const languages = new Map<string, string[]>();
  let people: PersonSpec[] = [{ id: DEFAULT_PERSON.id, name: DEFAULT_PERSON.name }];
  if (o.people !== undefined) {
    if (!Array.isArray(o.people) || o.people.length === 0 || o.people.length > MAX_PEOPLE) throw new OptionsError(`people must list from 1 to ${MAX_PEOPLE} people, the owner first`);
    people = o.people.map((p, i) => {
      // Each is checked by length and count alone, before any text of it is looked at.
      if (!isObject(p) || typeof p['id'] !== 'string') throw new OptionsError(`person ${i + 1} needs an id`);
      if (p['id'].length > MAX_PERSON_TEXT) throw new OptionsError(`the id of person ${i + 1} is ${p['id'].length} characters long; an id is at most ${MAX_PERSON_TEXT}`);
      if (p['name'] !== undefined && (typeof p['name'] !== 'string' || p['name'].length > MAX_PERSON_TEXT)) throw new OptionsError(`the name of ${token(p['id'], 64)} must be a text of at most ${MAX_PERSON_TEXT} characters`);
      const roles = p['roles'];
      if (roles !== undefined && (!Array.isArray(roles) || roles.length > MAX_PERSON_ROLES || !roles.every((r) => typeof r === 'string' && r.length <= MAX_ROLE_TEXT))) {
        throw new OptionsError(`the roles of ${token(p['id'], 64)} must be a list of at most ${MAX_PERSON_ROLES} role names, each at most ${MAX_ROLE_TEXT} characters`);
      }
      const id = p['id'] as string;
      if (p['languages'] !== undefined) languages.set(id, languageList(p['languages'], `the languages of ${token(id, 64)}`));
      return { id, name: (p['name'] as string | undefined) ?? id, ...(p['roles'] === undefined ? {} : { roles: p['roles'] as string[] }) };
    });
  }
  const as = o.as === undefined ? people[0]!.id : o.as;
  if (typeof as !== 'string' || as.length > MAX_PERSON_TEXT || !people.some((p) => p.id === as)) throw new OptionsError(`as must be the id of one of the people: ${people.map((p) => token(p.id, 64)).join(', ')}`);
  if (o.languages !== undefined) languages.set(as, languageList(o.languages, 'languages'));
  if (o.decline !== undefined && (!Array.isArray(o.decline) || o.decline.length > MAX_DECLINE || !o.decline.every((k) => typeof k === 'string' && k.length <= MAX_DECLINE_KEY))) {
    throw new OptionsError(`decline must be a list of at most ${MAX_DECLINE} request keys, each at most ${MAX_DECLINE_KEY} characters, such as readSavings or budget.readSavings`);
  }
  if (o.acts !== undefined && !Array.isArray(o.acts)) throw new OptionsError('acts must be a list');
  let now: string;
  if (o.now === undefined) now = new Date(Math.floor(Date.now() / 1000) * 1000).toISOString().replace('.000Z', 'Z');
  else {
    const ms = typeof o.now === 'string' && o.now.length <= MAX_NOW ? Date.parse(o.now) : NaN;
    if (!Number.isFinite(ms)) throw new OptionsError('now must be a date and time, such as 2026-11-24T09:00:00Z');
    now = new Date(ms).toISOString().replace('.000Z', 'Z');
  }
  let maxChars = o.maxChars ?? DEFAULT_MAX_CHARS;
  if (!Number.isSafeInteger(maxChars) || maxChars > MAX_MAX_CHARS) throw new OptionsError(`maxChars must be a whole number of at most ${MAX_MAX_CHARS}`);
  if (maxChars < MIN_MAX_CHARS) {
    notes.add(`maxChars ${maxChars} is below ${MIN_MAX_CHARS}; the look took ${MIN_MAX_CHARS}`);
    maxChars = MIN_MAX_CHARS;
  }
  let timeoutMs = o.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw new OptionsError('timeoutMs must be a whole number of milliseconds');
  if (timeoutMs > MAX_TIMEOUT_MS || timeoutMs < MIN_TIMEOUT_MS) {
    const to = Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, timeoutMs));
    notes.add(`timeoutMs ${timeoutMs} is outside ${MIN_TIMEOUT_MS} to ${MAX_TIMEOUT_MS}; the look took ${to}`);
    timeoutMs = to;
  }
  const allowOptional = o.allowOptional ?? 'when needed';
  if (allowOptional !== 'when needed' && allowOptional !== 'at once') throw new OptionsError('allowOptional must be "when needed" or "at once"');
  const show = o.show === undefined ? 'all' : o.show;
  // Compared with the two values only, so a long text is never looked at or copied.
  if (show !== 'all' && show !== 'last') throw new OptionsError('show must be "all" or "last"');
  const maxDefinitionBytes = o.maxDefinitionBytes ?? DEFAULT_DEFINITION_BYTES;
  const limitProblem = definitionLimitProblem(maxDefinitionBytes);
  if (limitProblem !== undefined) throw new OptionsError(`maxDefinitionBytes: ${limitProblem}`);
  const maxActs = o.maxActs ?? DEFAULT_MAX_ACTS;
  if (maxActsProblem(maxActs) !== undefined) throw new OptionsError(`maxActs must be a whole number from 1 to ${MAX_ACTS_CEILING}`);
  return { people, languages, peopleGiven: o.people !== undefined, as, decline: new Set(o.decline ?? []), acts: o.acts, now, maxChars, timeoutMs, allowOptional, show, maxDefinitionBytes, maxActs };
}

/**
 * The options as `look` reads them before it starts the look's thread: its
 * limits and the notes about them, or why the options are refused.
 */
export function lookLimits(options: unknown): { ok: true; timeoutMs: number; maxChars: number; show: 'all' | 'last'; notes: string[] } | { ok: false; failure: string } {
  const list: string[] = [];
  try {
    const o = readOptions(options, new Notes(list));
    return { ok: true, timeoutMs: o.timeoutMs, maxChars: o.maxChars, show: o.show, notes: list };
  } catch (e) {
    return { ok: false, failure: `The look could not start: ${fitted(messageOf(e), 600)}.` };
  }
}

/** Notes, each once, at most `MAX_NOTES`; a note given again with the same words is counted, and ends "(4 times)". */
class Notes {
  private readonly list: string[];
  private dropped = 0;
  private readonly times = new Map<string, number>();

  constructor(list: string[]) {
    this.list = list;
  }

  /** Names files in the notes without a path of the machine, once the source is known. */
  names: FileNames | undefined = undefined;

  add(text: string, times = 1): void {
    // Room is kept for the count of repeats within the longest note.
    const t = fitted(this.names === undefined ? text : this.names.words(text), 580);
    const seen = this.times.get(t);
    if (seen !== undefined) {
      this.times.set(t, seen + times);
      return;
    }
    if (this.list.length >= MAX_NOTES - 1) {
      this.dropped++;
      return;
    }
    this.times.set(t, times);
    this.list.push(t);
  }

  finish(): void {
    for (let i = 0; i < this.list.length; i++) {
      const n = this.times.get(this.list[i]!) ?? 1;
      if (n > 1) this.list[i] = `${this.list[i]!} (${n} times)`;
    }
    if (this.dropped > 0) this.list.push(`and ${this.dropped} more notes`);
  }
}

/** The code of an action whose confirmation was declined. */
const DECLINED = 'action.declined';
/** The line a screen gives after the person answered no to a confirmation. */
const NOT_CONFIRMED = 'not confirmed: the answer was no, so the action was not done';

/** How the host starts the words of an app that could not be loaded. */
const NOT_LOADED = 'The app could not be loaded: ';

/**
 * Why the app could not be loaded, within `max` characters: the host's
 * reason comes from the runtime and names what the definition declares (a
 * request's key, a capability), so it is quoted after the host's own start.
 */
function loadWords(message: string, max: number): string {
  const rest = message.startsWith(NOT_LOADED) ? message.slice(NOT_LOADED.length) : message;
  return fitted(`${NOT_LOADED}${JSON.stringify(clean(rest, MAX_CLEANED))}`, max);
}

/**
 * A person's name inside the look's own words: the look's own name for the
 * owner it makes up as it is, any name the people option gives quoted as
 * `said` quotes it, since whoever wrote the option chose it.
 */
function personName(p: { id: unknown; name: unknown }): string {
  return p.id === DEFAULT_PERSON.id && p.name === DEFAULT_PERSON.name ? DEFAULT_PERSON.name : said(p.name, 80);
}

// Reading the screen

/** One line, cleaned: what the outline prints without quoting it. */
function flat(v: string): string {
  return clean(v, 400);
}

/** Props the outline prints without quoting their value. */
const UNQUOTED_PROPS = new Set(['style', 'format', 'icon', 'view', 'name', 'tone', 'emphasis', 'kind', 'direction']);

function flatKeys<T>(record: Record<string, T>, value: (k: string, v: T) => T = (_k, v) => v): Record<string, T> {
  const out: Record<string, T> = {};
  for (const [k, v] of Object.entries(record)) out[flat(k)] = value(k, v);
  return out;
}

function flatDisplay(display: ViewNode['display']): ViewNode['display'] {
  if (!isObject(display)) return display;
  const out: Record<string, ViewNode['display']> = { ...display };
  const sort = display['sort'];
  if (isObject(sort)) out['sort'] = { ...sort, ...(typeof sort['direction'] === 'string' ? { direction: flat(sort['direction']) } : {}) };
  if (Array.isArray(display['rows'])) {
    out['rows'] = display['rows'].map((row) => {
      if (!isObject(row) || !Array.isArray(row['cells'])) return row;
      return {
        ...row,
        cells: row['cells'].map((c) => {
          if (!isObject(c)) return c;
          return { ...c, ...(typeof c['field'] === 'string' ? { field: flat(c['field']) } : {}), ...(typeof c['slot'] === 'string' ? { slot: flat(c['slot']) } : {}) };
        }),
      };
    });
  }
  return out as ViewNode['display'];
}

/** A node as the outline prints it, with every text it prints without quoting cleaned to one line. Quoted texts are left as they are. */
function flatNode(n: ViewNode): ViewNode {
  return {
    ...n,
    control: n.control === null ? null : flat(n.control),
    accessibility: { ...n.accessibility, role: flat(n.accessibility.role) as ViewNode['accessibility']['role'] },
    replaced: n.replaced === null ? null : { ...n.replaced, by: flat(n.replaced.by) as typeof n.replaced.by, requested: flat(n.replaced.requested) },
    variant: n.variant === null ? null : flat(n.variant),
    degraded: n.degraded.map(flat),
    // A problem and a handler's error are quoted by the outline itself; here they are only cleaned and cut.
    problems: n.problems.map((p) => ({ ...p, message: flat(p.message) })),
    blocked: n.blocked.map((b) => ({ ...b, prop: flat(b.prop), path: flat(b.path), code: flat(b.code) })),
    // The page never shows a declined confirmation at the control as a failure.
    error: n.error === null || n.error.code === DECLINED ? null : { ...n.error, message: flat(n.error.message) },
    handled: n.handled.map(flat),
    writable: flatKeys(n.writable),
    props: flatKeys(n.props, (k, v) => (UNQUOTED_PROPS.has(k) && typeof v === 'string' ? flat(v) : v)),
    display: flatDisplay(n.display),
    slots: flatKeys(n.slots, (_k, list) => list.map((inst) => ({ ...inst, id: flat(inst.id), nodes: inst.nodes.map(flatNode) }))),
    children: n.children.map(flatNode),
  };
}

/**
 * The surface as the outline prints it: every text the outline writes
 * without quoting (the diagnostics' codes, messages, pointers and parts,
 * view and section ids, slot instance ids, the design system's id, version
 * and mode, node facts and flags, the questions' ids and actions) is cleaned
 * to one line, so nothing from the app's files can start a line of its own.
 */
function flatSurface(surface: ResolvedSurface): ResolvedSurface {
  return {
    ...surface,
    end: surface.end === null ? null : { ...surface.end, reason: flat(surface.end.reason) as typeof surface.end.reason },
    sections: surface.sections === null ? null : surface.sections.map((x) => ({ ...x, view: flat(x.view), icon: x.icon === null ? null : flat(x.icon) })),
    views: surface.views.map((v) => ({ ...v, view: flat(v.view), root: v.root === null ? null : flatNode(v.root) })),
    design: { ...surface.design, id: flat(surface.design.id), version: flat(surface.design.version), mode: surface.design.mode === null ? null : flat(surface.design.mode) },
    questions: surface.questions.map((q) => ({ ...q, id: flat(q.id), action: flat(q.action), part: q.part.map(flat), cut: q.cut.map((c) => ({ ...c, pointer: flat(c.pointer) })) })),
    diagnostics: surface.diagnostics.map((d) => ({
      ...d,
      code: flat(d.code),
      message: flat(d.message),
      ...(d.pointer === undefined ? {} : { pointer: flat(d.pointer) }),
      ...(d.part === undefined ? {} : { part: d.part.map(flat) }),
    })),
  };
}

/** Segments of a node's pointer a look follows, at most. */
const MAX_POINTER_STEPS = 64;

/** The definition node at `pointer` in the definition of the part `part` names; undefined when there is none. */
function authored(linked: App['linked'], part: string[], pointer: string): Record<string, unknown> | undefined {
  let l: App['linked'] | undefined = linked;
  for (const alias of part) l = l?.parts[alias];
  if (l === undefined || !pointer.startsWith('/')) return undefined;
  const steps = pointer.slice(1).split('/');
  if (steps.length > MAX_POINTER_STEPS) return undefined;
  let at: unknown = l.definition;
  for (const step of steps) {
    if (at === null || typeof at !== 'object') return undefined;
    const key = step.replace(/~1/g, '/').replace(/~0/g, '~');
    at = Object.hasOwn(at, key) ? (at as Record<string, unknown>)[key] : undefined;
  }
  return isObject(at) ? at : undefined;
}

/** Whether a definition asks for money in so many words: the format `currency` written as it is, not as an expression. */
function asksMoney(x: unknown): boolean {
  return isObject(x) && x['format'] === 'currency';
}

/**
 * The surface with every money format the presenter showed as a plain
 * number, for want of a currency, given back as `currency` with
 * `currency: null`, so the outline says so: the presenter turns a currency
 * format with no currency into a plain number (`number` for a table column)
 * when the host knows no currency for the person, and the look's host knows
 * none. Read from what the screen shows (the resolved format, plain where
 * the definition wrote `currency`), so a currency given as an expression is
 * read as it came out. A format given as an expression leaves no trace once
 * turned plain, so it is given no words. Found by the definition node each
 * node comes from: a stat's, a progress's, a number input's or a slider's
 * own format and a chart's; a table's columns and a chart's series each by
 * its position, as the presenter keeps them.
 */
function moneyShown(surface: ResolvedSurface, linked: App['linked']): ResolvedSurface {
  const mark = (n: ViewNode): ViewNode => {
    const out: ViewNode = { ...n, children: n.children.map(mark), slots: Object.fromEntries(Object.entries(n.slots).map(([k, list]) => [k, list.map((inst) => ({ ...inst, nodes: inst.nodes.map(mark) }))])) };
    const control = shortControl(n.control);
    if (!['stat', 'progress', 'numberInput', 'slider', 'table', 'chart'].includes(control) || n.control?.startsWith('org.openappdefinition.core:') !== true) return out;
    const def = authored(linked, n.part, n.pointer);
    const props = isObject(def?.['props']) ? def['props'] : undefined;
    if (props === undefined) return out;
    const p: Record<string, ViewNode['props'][string]> = { ...n.props };
    // Shown plain although the definition asked for money: the presenter found no currency.
    const plain = (x: unknown, as: string): boolean => isObject(x) && x['format'] === as && typeof x['currency'] !== 'string';
    if (control !== 'table' && asksMoney(props) && plain(n.props, 'plain')) Object.assign(p, { format: 'currency', currency: null });
    if (control === 'table' && Array.isArray(props['columns']) && Array.isArray(n.props['columns'])) {
      // The presenter keeps the columns in their order and drops only those without a field.
      const asked = props['columns'].filter((c) => isObject(c) && typeof c['field'] === 'string');
      p['columns'] = n.props['columns'].map((c, i) => (plain(c, 'number') && asksMoney(asked[i]) ? { ...(c as Record<string, ViewNode['props'][string]>), format: 'currency', currency: null } : c));
    }
    if (control === 'chart' && Array.isArray(props['series']) && Array.isArray(n.props['series']) && props['series'].length === n.props['series'].length && typeof n.props['currency'] !== 'string') {
      // The presenter keeps every series, in its order.
      const asked = props['series'];
      const series = n.props['series'].map((x, i) => (plain(x, 'plain') && asksMoney(asked[i]) ? { ...(x as Record<string, ViewNode['props'][string]>), format: 'currency' } : x));
      if (series.some((x, i) => x !== (n.props['series'] as unknown[])[i])) {
        p['series'] = series;
        p['currency'] = null;
      }
    }
    return { ...out, props: p };
  };
  return { ...surface, views: surface.views.map((v) => ({ ...v, root: v.root === null ? null : mark(v.root) })) };
}

/** Every node drawn in the views shown: hidden nodes and what is inside them are left out. */
function drawn(surface: ResolvedSurface): ViewNode[] {
  const out: ViewNode[] = [];
  const visit = (n: ViewNode): void => {
    if (n.hidden) return;
    out.push(n);
    for (const c of n.children) visit(c);
    for (const list of Object.values(n.slots)) for (const inst of list) for (const m of inst.nodes) visit(m);
  };
  for (const v of surface.views) if (v.root !== null) visit(v.root);
  return out;
}

/** The web host, which draws the page the look reads: a choice is named by the form it is drawn in. */
const PAGE_HOST = { drawsIcon: hasIcon };

/** A node's role as the page gives it: a choice's from the form the page draws it in. */
function pageRole(n: ViewNode): string {
  return n.control === 'org.openappdefinition.core:choice' ? choiceRole(choiceForm(choiceOptions(n.props['options'], hasIcon))) : n.accessibility.role;
}

function nodeWords(n: ViewNode): string {
  const label = n.accessibility.label;
  return `${pageRole(n)} (${token(shortControl(n.control), 120)})${label === null || label === '' ? '' : ` ${said(label, 120)}`}`;
}

/**
 * One line for each node that draws as an error (a handler's failure shown at
 * it, a placeholder where a control could not be drawn, an address it was
 * not allowed to load) and for a session that ended. The presenter's
 * diagnostics are in the screen text itself.
 */
function screenProblems(surface: ResolvedSurface): string[] {
  const out: string[] = [];
  if (surface.ended) out.push(`the session ended (${token(surface.end?.reason ?? 'unknown', 40)})`);
  for (const n of drawn(surface)) {
    if (n.error !== null && n.error.code !== DECLINED) out.push(`${nodeWords(n)} shows an error${n.error.by === 'app' ? ' in the app\'s words' : ''}: ${said(n.error.message, 400)}`);
    if (n.replaced !== null && n.replaced.by === 'placeholder') out.push(`${nodeWords(n)} stands in for ${token(n.replaced.requested, 120)}, which could not be drawn: ${clean(n.replaced.note, 300)}`);
    for (const b of n.blocked) out.push(`${nodeWords(n)} was not allowed to load ${token(b.prop, 80)}: ${token(b.code, 80)}`);
  }
  return out;
}

/** The children and the slot instances' nodes of a node, in the order the screen prints them. */
function inside(n: ViewNode): ViewNode[] {
  const out: ViewNode[] = [];
  for (const list of Object.values(n.slots)) for (const inst of list) out.push(...inst.nodes);
  return [...out, ...n.children];
}

/**
 * The open dialog that node `key` sits behind, as the presenter makes the
 * rest of a view unavailable while a dialog is open in it (`modal`): every
 * node of that view but the dialog and what is inside it. Undefined when
 * the node is in the dialog, or in a view with no dialog open.
 */
function dialogOver(surface: ResolvedSurface, key: string): ViewNode | undefined {
  for (const v of surface.views) {
    if (v.root === null || v.modal === null) continue;
    let dialog: ViewNode | undefined;
    let found: boolean | undefined;
    const visit = (n: ViewNode, within: boolean): void => {
      const here = within || n.key === v.modal;
      if (n.key === v.modal) dialog = n;
      if (n.key === key) found = here;
      for (const m of inside(n)) visit(m, here);
    };
    visit(v.root, false);
    if (found !== undefined) return found ? undefined : dialog;
  }
  return undefined;
}

/** Texts and controls a problem line names of an open dialog, at most, and the longest of each. */
const MAX_DIALOG_TEXTS = 2;
const MAX_DIALOG_CONTROLS = 4;
const MAX_DIALOG_NAME = 50;

/** Names as a problem line lists them: each quoted and cut, at most `max`, then how many more. */
function fewNames(list: string[], max: number): string {
  const names = [...new Set(list.map((t) => readable(t)).filter((t) => t !== ''))];
  const shown = names.slice(0, max).map((t) => JSON.stringify(t.length > MAX_DIALOG_NAME ? `${t.slice(0, MAX_DIALOG_NAME - 3)}...` : t));
  return `${shown.join(', ')}${names.length > max ? ` and ${names.length - max} more` : ''}`;
}

/** An open dialog in words: its title, what it shows and what in it can be pressed or filled in. */
function dialogWords(d: ViewNode): string {
  const title = d.accessibility.label === null || d.accessibility.label === '' ? 'dialog' : `dialog ${said(d.accessibility.label, 80)}`;
  const texts: string[] = [];
  const visit = (n: ViewNode): void => {
    if (n.hidden) return;
    if (n !== d && n.events.length === 0 && n.writable['value'] === undefined) texts.push(...textsOf(n));
    for (const m of inside(n)) visit(m);
  };
  visit(d);
  const map = mapScreen({ views: [{ visit: 0, position: 0, view: '', title: null, root: d, modal: null }] } as unknown as ResolvedSurface);
  const press = map.pressables.filter((t) => t.first !== true).map((t) => t.name);
  const fill = map.writables.map((t) => t.name);
  const shows = texts.length === 0 ? 'shows no text' : `shows ${fewNames(texts, MAX_DIALOG_TEXTS)}`;
  const offers = [...(press.length === 0 ? [] : [`to press ${fewNames(press, MAX_DIALOG_CONTROLS)}`]), ...(fill.length === 0 ? [] : [`to fill in ${fewNames(fill, MAX_DIALOG_CONTROLS)}`])];
  return `the open ${title}, which ${shows} and offers ${offers.length === 0 ? 'nothing to press or fill in' : offers.join(' and ')}`;
}

/** The question an event of this screen waits on, in words: where it was asked and what it asks. */
function questionWords(surface: ResolvedSurface, q: ResolvedSurface['questions'][number]): string {
  const at = q.key === null ? undefined : drawn(surface).find((n) => n.key === q.key);
  return `${at === undefined ? '' : ` at ${nodeWords(at)}`}${q.message === null ? '' : ` (${JSON.stringify(clean(q.message.text, 120))})`}`;
}

function namesListed(items: { name: string }[]): string {
  const names = [...new Set(items.map((i) => i.name))];
  if (names.length === 0) return 'none';
  const shown = names.slice(0, MAX_NAMES_LISTED).map((n) => said(readable(n), 80));
  return `${shown.join(', ')}${names.length > MAX_NAMES_LISTED ? ` and ${names.length - MAX_NAMES_LISTED} more` : ''}`;
}

/** A section's id as a look lists it and an act may name it: its key, on one line. For a section that is not repeated and opens without input that is its view's name. */
function sectionId(s: Section): string {
  return clean(s.key, 200);
}

/**
 * The sections offered, as the look lists them: each by its id and label,
 * the heading of the group it is in, and how many things wait in it.
 */
function sectionsListed(surface: ResolvedSurface): LookResult['sections'] {
  const all = surface.sections ?? [];
  const groups = new Map<number, string>();
  for (const item of surface.navigation?.items ?? []) if (item.kind === 'group') for (const entry of item.items) for (const i of entry.sections) groups.set(i, clean(item.heading, 200));
  return all.map((x, i) => {
    const group = groups.get(i);
    const count = typeof x.count === 'number' && Number.isSafeInteger(x.count) && x.count > 0 ? x.count : undefined;
    return { id: sectionId(x), label: clean(x.label, 200), ...(group === undefined ? {} : { group }), ...(count === undefined ? {} : { count }) };
  });
}

/** The section chosen on a screen, by its id: null when the app has sections and none is chosen, undefined when it has none. */
function chosenSection(surface: ResolvedSurface): string | null | undefined {
  if (surface.sections === null) return undefined;
  const s = surface.sections.find((x) => x.current);
  return s === undefined ? null : sectionId(s);
}

/**
 * The sections a look with no acts visits, and how many it leaves out: of
 * the sections one repeated section offers for the items of its list, only
 * the first, so that a list of fifty items is not fifty screens.
 */
function sectionsToVisit(surface: ResolvedSurface): { visit: Section[]; beyond: number } {
  const all = surface.sections ?? [];
  if (surface.navigation === null) return { visit: all, beyond: 0 };
  const visit: Section[] = [];
  for (const item of surface.navigation.items) {
    for (const entry of item.kind === 'group' ? item.items : [item]) {
      const first = entry.sections[0];
      if (first !== undefined && all[first] !== undefined) visit.push(all[first]);
    }
  }
  return { visit, beyond: all.length - visit.length };
}

function refusal(r: SessionResult): string {
  return r.ok ? '' : said(r.error.message, 300);
}

/** The longest text of a value kept when a value written as JSON is too long for its line. */
const MAX_VALUE_TEXT = 40;

/**
 * A value written as JSON within `max` characters: when it is longer, its
 * texts are cut before they are written, and when even that is too long
 * the words `long` stand for it; `odd` stand for one that is not JSON.
 */
function jsonWords(value: unknown, max: number, long: string, odd: string): string {
  let text: string | undefined;
  try {
    text = JSON.stringify(value);
  } catch {
    return odd;
  }
  if (text === undefined) return 'nothing';
  text = clean(text, MAX_CLEANED);
  if (text.length <= max) return text;
  const shorter = clean(JSON.stringify(value, (_k, v: unknown) => (typeof v === 'string' && v.length > MAX_VALUE_TEXT ? `${v.slice(0, MAX_VALUE_TEXT)}...` : v)) ?? '', MAX_CLEANED);
  return shorter.length <= max ? shorter : long;
}

function actWords(act: unknown): string {
  return jsonWords(act, 200, '(too long to write here)', '(not JSON)');
}

function valueWords(value: unknown): string {
  return jsonWords(value, 120, 'a value too long to write here', 'a value that is not JSON');
}

/** Options listed in a problem line, at most. */
const MAX_OPTIONS_LISTED = 12;

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

/** The options of a choice as a problem line lists them: `label (value)`, at most `MAX_OPTIONS_LISTED`. */
function optionsListed(options: Record<string, unknown>[]): string {
  if (options.length === 0) return 'it has no options';
  const words = (v: unknown): string => (typeof v === 'string' ? said(v, 80) : valueWords(v));
  const shown = options.slice(0, MAX_OPTIONS_LISTED).map((o) => `${typeof o['label'] === 'string' ? said(o['label'], 80) : words(o['value'])} (${words(o['value'])})`);
  return `its options are ${shown.join(', ')}${options.length > MAX_OPTIONS_LISTED ? ` and ${options.length - MAX_OPTIONS_LISTED} more` : ''}`;
}

/**
 * A value a person would give, in the form the control takes: an option by
 * its value, or by its label when the value is none of the option values
 * and the label is that of exactly one option (the whole label first, then
 * without regard to case); a number typed as text. A value that is neither
 * an option's value nor one option's label is refused with the options.
 */
function valueFor(n: ViewNode, value: unknown): { ok: true; value: unknown } | { ok: false; problem: string } {
  const control = shortControl(n.control);
  const options = Array.isArray(n.props['options']) ? (n.props['options'] as unknown[]).filter(isObject) : [];
  const option = (v: unknown): { found: true; value: unknown } | { found: false } => {
    if (options.some((o) => sameValue(o['value'], v))) return { found: true, value: v };
    if (typeof v !== 'string') return { found: false };
    const exact = options.filter((o) => o['label'] === v);
    if (exact.length === 1) return { found: true, value: exact[0]!['value'] };
    if (exact.length > 1) return { found: false };
    const read = readable(v).toLowerCase();
    const same = options.filter((o) => typeof o['label'] === 'string' && readable(o['label']).toLowerCase() === read);
    return same.length === 1 ? { found: true, value: same[0]!['value'] } : { found: false };
  };
  const refused = (v: unknown): { ok: false; problem: string } => ({ ok: false, problem: `${valueWords(v)} is neither the value nor the label of one of its options; ${optionsListed(options)}` });
  if (control === 'choice') {
    if (value === null) return { ok: true, value };
    const o = option(value);
    return o.found ? { ok: true, value: o.value } : refused(value);
  }
  if (control === 'multiChoice' && Array.isArray(value)) {
    const out: unknown[] = [];
    for (const v of value) {
      const o = option(v);
      if (!o.found) return refused(v);
      out.push(o.value);
    }
    return { ok: true, value: out };
  }
  if ((control === 'numberInput' || control === 'slider') && typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return { ok: true, value: Number(value) };
  return { ok: true, value };
}

/** The longest text an act gives where it gives a text. */
const MAX_ACT_TEXT = 500;
/** The largest `nth`. */
const MAX_NTH = 10_000;
const ACT_SHAPES = '{ section }, { press, in?, nth? }, { set, value, in?, nth? }, { select, row, nth? }, { move, row, to, nth? }, { paint, grid, cells, drag?, nth? }, { back: true }, { answer: "yes" | "no" }, { as } or { wait }';
/** Cells a screen's line names of a paint act, at most; the rest are counted. */
const MAX_CELLS_NAMED = 8;
/** Requests named in the note about those never asked, at most. */
const MAX_UNASKED_NAMED = 10;
/** People whose screens one look opens, at most. */
const MAX_VIEWERS = 4;

/** A person whose screen the look has opened. */
interface Viewer {
  person: Person;
  app: App;
  presenter: LocalSession;
  /** An event waiting for the answer to the question it asked. */
  pending?: Promise<SessionResult>;
  /** The inputs the look wrote a value to, by node key, as the page keeps them touched. */
  touched?: Map<string, Touch>;
}

/**
 * An input the person worked on, as the page keeps it: touched once the
 * person sent it a value, and untouched again when the app sets a value of
 * its own (one the person did not send, such as a field cleared after a
 * submit). `sent` holds the values sent and not yet seen, `seen` the value
 * the screen showed when it was last read.
 */
interface Touch {
  sent: Set<string>;
  seen?: string;
}


/** A value as the page compares it: as JSON, with nothing as null. */
function valueKey(v: unknown): string {
  try {
    return JSON.stringify(v ?? null) ?? 'null';
  } catch {
    return 'null';
  }
}

/**
 * The surface with the problems of each input as the page shows them: an
 * input's problems wait until the person worked on its value or its form
 * tried to submit, but the author's own error is shown at once. A required
 * input that waits still says that it is required. `touched` is brought up
 * to the screen as the page does it, reading each value once; and an input
 * no longer on the screen is forgotten, as the page forgets it when it takes
 * the view down (leaving a view and coming back builds it anew, untouched).
 */
function pageProblems(surface: ResolvedSurface, touched: Map<string, Touch>): ResolvedSurface {
  const drawnKeys = new Set<string>();
  const visit = (n: ViewNode, attempted: boolean): ViewNode => {
    drawnKeys.add(n.key);
    const form = n.control === 'org.openappdefinition.core:form' ? isObject(n.display) && n.display['attempted'] === true : attempted;
    const t = touched.get(n.key);
    if (t !== undefined) {
      const k = valueKey(n.props['value']);
      if (t.seen !== undefined && k !== t.seen && !t.sent.has(k)) touched.delete(n.key);
      else {
        if (t.sent.has(k)) t.sent.clear();
        t.seen = k;
      }
    }
    const shown = n.problems.length === 0 || n.problems.some((p) => p.code === 'error') || touched.has(n.key) || attempted;
    return {
      ...n,
      problems: shown ? n.problems : [],
      children: n.children.map((c) => visit(c, form)),
      slots: Object.fromEntries(Object.entries(n.slots).map(([k, list]) => [k, list.map((inst) => ({ ...inst, nodes: inst.nodes.map((m) => visit(m, form)) }))])),
    };
  };
  const out = { ...surface, views: surface.views.map((v) => ({ ...v, root: v.root === null ? null : visit(v.root, false) })) };
  for (const key of [...touched.keys()]) if (!drawnKeys.has(key)) touched.delete(key);
  return out;
}

/** The look's people, and the screens opened for them. */
interface People {
  list: Person[];
  given: boolean;
  viewers: Map<string, Viewer>;
  /** The roles the definition declares. */
  declared: string[];
  /** Opens the app for a person, or says why it did not open. */
  open(p: Person): Promise<Viewer | string>;
  /** Tells the host whose screen the look reads from now on. */
  looking(id: string): void;
  /** The look's clock, which only a `wait` act moves. */
  clock: LookClock;
  /** Every session of the app the look holds, the owner's first. */
  apps(): App[];
  /** Brings the environment of every session, and of the work of no session, up to the clock, as the host does when it changes. */
  refresh(): void;
  /** The look's host: what it was asked and how it answered. */
  host: LookHost;
  /** The definition's requests, by key. */
  grants: Record<string, unknown>;
}

/** The longest line of a screen about permissions. */
const MAX_PERMISSION_LINE = 300;
/** Wakes named in the line after a wait, at most. */
const MAX_WAKES_LISTED = 3;
/** Audit records read in one page while looking for operations refused for want of a permission. */
const DENIED_PAGE = 500;

const DAY_MS = 86_400_000;
/** The longest one wait, and all the waits of a look together, in ms. */
const MAX_WAIT_MS = 366 * DAY_MS;
const MAX_WAITS_MS = 1826 * DAY_MS;
/** Things that fall due in one wait, at most. */
const MAX_DUE_PER_WAIT = 500;
/** Steps one wait takes, at most, whatever falls due: a bound on the loop itself. */
const MAX_WAIT_STEPS = 5000;
const DURATION = /^P(?!$)(?:\d+Y)?(?:\d+M)?(?:\d+W)?(?:\d+D)?(?:T(?=\d)(?:\d+H)?(?:\d+M)?(?:\d+(?:\.\d+)?S)?)?$/;

/** The length of an ISO 8601 duration added at `from`, in ms, months and years by the calendar; NaN when it is not one. */
function durationFrom(duration: string, from: string): number {
  if (!DURATION.test(duration)) return Number.NaN;
  try {
    const end = evaluate('addDuration(t, d)', { t: from, d: duration });
    return typeof end === 'string' ? Date.parse(end) - Date.parse(from) : Number.NaN;
  } catch {
    return Number.NaN;
  }
}

/** Who is looking, as the result says it. */
function personOf(p: Person, declared: string[]): NonNullable<LookResult['person']> {
  const every = p.owner && p.roles === undefined;
  return boundedPerson({ id: p.id, name: p.name, owner: p.owner, roles: every ? declared : (p.roles ?? []), everyRole: every });
}

/** Where an act looks for its control: inside the place `in` names, the `nth` of those with the name. */
interface Where {
  in?: string;
  nth?: number;
}

/** The act's `in` and `nth`, checked, or the problem line that says what is wrong with them. */
function whereOf(act: Record<string, unknown>): Where | string {
  const out: Where = {};
  if ('in' in act) {
    const v = act['in'];
    if (typeof v !== 'string' || v.trim() === '' || v.length > MAX_ACT_TEXT) return `in must be a text of at most ${MAX_ACT_TEXT} characters that an item, a row or a group on the screen shows; the act was skipped`;
    out.in = v;
  }
  if ('nth' in act) {
    const v = act['nth'];
    if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 1 || v > MAX_NTH) return `nth must be a whole number from 1 to ${MAX_NTH}, counting the controls of the name in the order the screen prints them; the act was skipped`;
    out.nth = v;
  }
  return out;
}

/** The longest text of a place a line of the look gives, and the mark for text left out of it. */
const MAX_PLACE_WORDS = 120;
const LEFT_OUT = '...';

/**
 * The text of a place as a line of the look gives it: whole when it is at
 * most `max` characters long as a person reads it; else the part
 * around `part`, the part of it an act named it by, with `...` on each side
 * where text was left out, so that places whose texts begin alike are told
 * apart. Without a part, or when it is not found, the beginning.
 */
export function placeWords(whole: string, part?: string, max = MAX_PLACE_WORDS): string {
  const w = readable(whole);
  if (w.length <= max) return w;
  const p = part === undefined ? '' : readable(part).toLowerCase();
  const lower = w.toLowerCase();
  const at = p === '' || lower.length !== w.length ? -1 : lower.indexOf(p);
  const room = max - 2 * LEFT_OUT.length;
  let start = at < 0 ? 0 : Math.max(0, at - Math.max(0, Math.floor((room - p.length) / 2)));
  let end = Math.min(w.length, start + (start === 0 ? room + LEFT_OUT.length : room));
  if (end === w.length) start = Math.max(0, end - room);
  // Never half of a character written as two code units.
  if (start > 0 && /[\uDC00-\uDFFF]/.test(w[start]!)) start++;
  if (end < w.length && /[\uD800-\uDBFF]/.test(w[end - 1]!)) end--;
  return `${start > 0 ? LEFT_OUT : ''}${w.slice(start, end)}${end < w.length ? LEFT_OUT : ''}`;
}

/** Where an act looked, in words; `shown` is the whole text of the place when `in` named it by a part of that text. */
function whereWords(w: Where, shown?: string): string {
  const place = w.in === undefined ? '' : ` in ${shown === undefined ? said(w.in, MAX_PLACE_WORDS) : JSON.stringify(placeWords(shown, w.in))}`;
  return `${place}${w.nth === undefined ? '' : ` number ${w.nth}`}`;
}

/** The targets of a name: by the names on them, and only then rows by the text of one of their cells. */
function named(pool: Target[], name: string): Target[] {
  const n = byName(pool.filter((p) => p.first !== true), name);
  return n.length > 0 ? n : byName(pool.filter((p) => p.first === true), name);
}

/** Says that no text names one of `count` places alone, of the first `MAX_NAMES_LOOKED` when there are more. */
function noNames(count: number, where: string): string {
  return count > MAX_NAMES_LOOKED ? `None of the first ${MAX_NAMES_LOOKED} items, rows or groups ${where} can be named with in; use nth.` : `Nothing ${where} can be named with in.`;
}

/**
 * Says that none of the places `list` holds can be offered by a text that
 * names it alone: when one of them shows a text too long to offer, that it
 * does (a key that names a place alone is always offered), else that none
 * has a text of its own.
 */
function unnamed(places: Places, list: number[]): string {
  const first = list.length > MAX_NAMES_LOOKED ? `the first ${MAX_NAMES_LOOKED} of them` : 'them';
  if (places.longTexts(list)) return `The texts of ${first} are longer than ${MAX_OFFERED} characters, too long to offer, and none has a key that names it alone; use a part of one of the texts, or nth.`;
  return list.length > MAX_NAMES_LOOKED ? `None of the first ${MAX_NAMES_LOOKED} of them has a text of its own; use nth.` : 'None of them has a text of its own; use nth.';
}

function quoted(list: string[]): string {
  return list.map((t) => JSON.stringify(t)).join(', ');
}

/** Whether a place holds a control of the name, without regard to case: worked out once for all places. */
function holding(all: Target[], name: string): (place: number) => boolean {
  const loose = readable(name).toLowerCase();
  const places = new Set<number>();
  for (const t of all) if (readable(t.name).toLowerCase() === loose) for (const p of t.places) places.add(p);
  return (p) => places.has(p);
}

/** An act as a problem line gives it, ready to use. */
function actText(act: Record<string, unknown>): string {
  let text: string;
  try {
    text = JSON.stringify(act) ?? '';
  } catch {
    text = '';
  }
  // Never cut: an act is offered only whole, once it was read back, and the line that offers it is fitted by leaving acts out.
  return clean(text, MAX_CLEANED);
}

/**
 * What an act's `in` and `nth` reach among `all`: the one target, or why
 * there is none. `shown` is the whole text of the place when `in` named it
 * by a part of that text.
 */
type Picked = (
  | { hit: Target }
  | { none: true }
  | { several: number[]; nested: boolean }
  | { parts: number[] }
  | { missing: Target[] }
  | { short: number; byRow?: true; byItem?: true }
  | { many: Target[] }
  | { rows: Target[]; part: boolean }
) & { shown?: string; cell?: string };

/** Which row of which table a target is. */
function rowOf(t: Target): string {
  return `${t.node.key}\u0000${String(t.payload['index'])}`;
}

/** One target for each row among `list`, the first of each. */
function oneEach(list: Target[]): Target[] {
  const seen = new Set<string>();
  const out: Target[] = [];
  for (const t of list) {
    if (seen.has(rowOf(t))) continue;
    seen.add(rowOf(t));
    out.push(t);
  }
  return out;
}

/**
 * The rows among `pool` whose cells show `name` as a part of the text of
 * one of them, compared as a person reads it and without regard to case,
 * one target for each row; none when `name` is shorter than `MIN_PART`.
 */
function cellParts(pool: Target[], name: string): Target[] {
  const part = readable(name).toLowerCase();
  if ([...part].length < MIN_PART) return [];
  return oneEach(pool.filter((t) => t.first === true && readable(t.name).toLowerCase().includes(part)));
}

/**
 * The target an act names among `all`, as an act takes it: inside the
 * place `in` names when given (counting the controls of that place's own
 * level first, then those of items and rows nested in it), the `nth` of
 * those with the name when given. A place no text names whole is named by
 * a part of its own text only when exactly one place shows that part.
 */
function pick(places: Places, all: Target[], name: string, where: Where): Picked {
  let pool = all;
  let place: number | undefined;
  let shown: string | undefined;
  if (where.in !== undefined) {
    // Of several places the text names, the one that holds a control of the name is the one meant, unless they sit one inside another.
    const found = places.resolve(where.in, holding(all, name));
    if (found.length > 1) return { several: found, nested: places.nested(found) };
    if (found.length === 1) place = found[0]!;
    else {
      const parts = places.partly(where.in);
      if (parts.length === 0) return { none: true };
      if (parts.length > 1) return { parts: parts.map((p) => p.place) };
      place = parts[0]!.place;
      shown = parts[0]!.text;
    }
    pool = all.filter((t) => t.places.includes(place!));
  }
  const at = shown === undefined ? {} : { shown };
  const { list, rows, part } = reached(places, pool, name, place);
  if (list.length === 0) return { missing: pool, ...at };
  const cell = part ? (t: Target): { cell: string } => ({ cell: t.name }) : (): object => ({});
  // nth counts the rows when the name is the text of a cell, or a part of one; else the controls of the name.
  if (where.nth !== undefined) return where.nth > list.length ? { short: list.length, ...(rows ? (list.every((t) => t.item === true) ? { byItem: true as const } : { byRow: true as const }) : {}), ...at } : { hit: list[where.nth - 1]!, ...cell(list[where.nth - 1]!), ...at };
  if (list.length === 1) return { hit: list[0]!, ...cell(list[0]!), ...at };
  // Several rows that show the text in a cell, or a part of it: it does not say which row is meant, unless nth does.
  return rows ? { rows: list, part, ...at } : { many: list, ...at };
}

/**
 * What an act's name reaches among `pool`, in the order `nth` counts them:
 * the controls of the name; or, when the name is the text of a cell, one
 * target for each row that shows it; or, when nothing has the name, one for
 * each row with a cell that shows it as a part. `pick` and the ready acts
 * both count by it, so an offered `nth` is the one the act takes.
 */
function reached(places: Places, pool: Target[], name: string, place?: number): { list: Target[]; rows: boolean; part: boolean } {
  let hits = named(pool, name);
  if (place !== undefined) hits = places.ordered(hits, place);
  if (hits.length === 0) {
    const rows = cellParts(pool, name);
    return { list: rows, rows: rows.length > 0, part: rows.length > 0 };
  }
  // named gives the targets by their own names, or else rows by a cell's text, never both.
  return hits[0]!.first === true ? { list: oneEach(hits), rows: true, part: false } : { list: hits, rows: false, part: false };
}

/** The longest ready act offered with an `in`. */
const MAX_READY_ACT = 80;
/** Texts tried, at most, for the `in` of a ready act in each place. */
const MAX_READY_TEXTS = 16;

/**
 * The act that reaches `hit` alone, as a problem line offers it: with the
 * `in` of the innermost place it sits in that a text names, and `nth` when
 * that place holds several of the name; or else with `nth` alone. A row
 * named by a cell is reached by any target of that row, and `nth` counts
 * rows there, as the act counts them. Each act is offered only once it was
 * read back from its text and found, as the act itself would find it, to
 * reach `hit`; undefined when none was.
 */
function readyAct(act: Record<string, unknown>, hit: Target, all: Target[], places: Places, nthOnly = false): string | undefined {
  const { in: given, nth: _nth, ...base } = act;
  const reaches = (t: Target): boolean => (hit.first === true ? t.first === true && rowOf(t) === rowOf(hit) : t === hit);
  const offered = (w: Where): string | undefined => {
    const text = actText({ ...base, ...w });
    // An act that names a place is offered only short enough to leave room for another in its line; else nth says it.
    if (w.in !== undefined && text.length > MAX_READY_ACT) return undefined;
    let back: unknown;
    try {
      back = JSON.parse(text);
    } catch {
      return undefined;
    }
    if (!isObject(back)) return undefined;
    const name = typeof back['press'] === 'string' ? back['press'] : back['set'];
    const where = whereOf(back);
    if (typeof name !== 'string' || typeof where === 'string') return undefined;
    const r = pick(places, all, name, where);
    return 'hit' in r && reaches(r.hit) ? text : undefined;
  };
  const name = typeof act['press'] === 'string' ? act['press'] : String(act['set']);
  if (nthOnly) {
    const k = reached(places, all, name).list.findIndex(reaches);
    return k < 0 ? undefined : offered({ nth: k + 1 });
  }
  for (const p of [...hit.places].reverse()) {
    const inside = reached(places, all.filter((x) => x.places.includes(p)), name, p).list;
    const k = inside.findIndex(reaches);
    if (k < 0) continue;
    for (const t of places.textsFor(p).slice(0, MAX_READY_TEXTS)) {
      for (const form of new Set([readable(t), t])) {
        if (form === '') continue;
        const got = offered(inside.length === 1 ? { in: form } : { in: form, nth: k + 1 });
        if (got !== undefined) return got;
      }
    }
  }
  if (typeof given === 'string') {
    const r = pick(places, all, name, { in: given });
    const list = 'many' in r ? r.many : 'rows' in r ? r.rows : [];
    const k = list.findIndex(reaches);
    // A place named by a part of its text is offered by the whole text.
    const got = k < 0 ? undefined : offered({ in: r.shown ?? given, nth: k + 1 });
    if (got !== undefined) return got;
  }
  const k = reached(places, all, name).list.findIndex(reaches);
  return k < 0 ? undefined : offered({ nth: k + 1 });
}

/** The number `nth` gives `hit` among the targets the act names, once the act with it alone was read back and found to reach `hit`. */
function nthOf(act: Record<string, unknown>, hit: Target, all: Target[], places: Places): number | undefined {
  const text = readyAct(act, hit, all, places, true);
  if (text === undefined) return undefined;
  const back = JSON.parse(text) as Record<string, unknown>;
  return typeof back['nth'] === 'number' ? back['nth'] : undefined;
}

/** What a problem line says when no act that reaches one place alone could be offered: the act, written out, was too long to read back. */
const UNTOLD = 'They cannot be told apart by a text short enough to offer an act that reaches one alone; name it with a shorter text, a part of its own text that only it shows, or in with the key of its row or item.';

/** Whether an offer is the act given, told only by its `nth`: no text of the place's own names it. */
function byNumber(offer: string, name: string): boolean {
  try {
    const back: unknown = JSON.parse(offer);
    return isObject(back) && back['in'] === undefined && (back['press'] ?? back['set']) === name && typeof back['nth'] === 'number';
  } catch {
    return false;
  }
}

/** How a problem line starts the acts it offers. */
const SAY_WHICH = `${OFFERS}: `;
/** How it starts them when each is told only by its number, since no text short enough tells the targets apart. */
const SAY_WHICH_BY_NUMBER = `${OFFERS}, by number, since no text short enough to offer tells them apart: `;

/**
 * A problem line that offers ready acts: `head`, then `intro` and as many
 * of `offers` as fit in a problem line whole, from the first, with `more`
 * counting the targets no act is offered for, so that no act is ever cut;
 * the texts of the line are cut before they are quoted again when not one
 * act fits whole. When still not one fits: the numbers `nth` gives each
 * target (`nths`, read back as each act is) when every target has one, so
 * that the line says to give the act with them; else `UNTOLD`.
 */
function offering(head: string, offers: string[], more: (shown: number) => string, intro = SAY_WHICH, nths: (number | undefined)[] = []): string {
  if (offers.length === 0) return `${head}${untold(nths)}`;
  for (let k = offers.length; k > 0; k--) {
    const line = `${head}${intro}${offers.slice(0, k).join(', ')}${more(k)}`;
    if (line.length <= MAX_PROBLEM) return line;
  }
  return fitLine(`${head}${intro}${offers[0]!}${more(1)}`, MAX_PROBLEM, () => untold(nths));
}

/** What a line says when it offers no act: with the numbers of `nth` when every target has one, else `UNTOLD`. */
function untold(nths: (number | undefined)[]): string {
  const known = nths.filter((n): n is number => n !== undefined);
  if (known.length === 0 || known.length < nths.length) return UNTOLD;
  return `The act that reaches one alone is too long to offer here; give the same act with nth ${known.slice(0, -1).join(', ')}${known.length > 1 ? ` or ${known[known.length - 1]!}` : known[0]!} to say which.`;
}

/** Rows a problem line offers a ready act for, at most, and the longest text of a row it gives. */
const MAX_ROWS_OFFERED = 2;
const MAX_ROW_WORDS = 80;

/** A row in words, as a problem line or the line of an act gives it: its cells' texts as the screen prints them, around `part`. */
function rowWords(t: Target, part?: string): string {
  return `the ${t.item === true ? 'item' : 'row'} ${JSON.stringify(placeWords(t.row ?? t.name, part, MAX_ROW_WORDS))}`;
}

/**
 * The act that presses row `hit` alone, as a problem line offers it: by the
 * text of another of its cells, or by the text of the whole row, each only
 * once it was read back and found to press that row; or else as
 * `readyAct` gives it; undefined when no act was found to press it.
 */
function rowAct(act: Record<string, unknown>, hit: Target, all: Target[], places: Places): string | undefined {
  const { nth: _nth, press: given, ...base } = act;
  const same = (t: Target): boolean => rowOf(t) === rowOf(hit);
  const loose = readable(String(given)).toLowerCase();
  const names = [...all.filter((t) => same(t) && t.first === true && readable(t.name).toLowerCase() !== loose), ...all.filter((t) => same(t) && t.first !== true)].map((t) => t.name);
  for (const name of names) {
    if (readable(name).length > MAX_OFFERED) continue;
    const text = actText({ press: readable(name), ...base });
    let back: unknown;
    try {
      back = JSON.parse(text);
    } catch {
      continue;
    }
    if (!isObject(back) || typeof back['press'] !== 'string') continue;
    const where = whereOf(back);
    if (typeof where === 'string') continue;
    const r = pick(places, all, back['press'], where);
    if ('hit' in r && same(r.hit)) return text;
  }
  return readyAct(act, hit, all, places);
}

/** What a look holds while it runs, so that it can always be taken down. */
interface Held {
  host?: LookHost;
  /** How far the walk of the acts given had come, once it started. */
  walk?: Walk;
  apps: App[];
  presenters: LocalSession[];
  /** The definition being looked at, once it was read. */
  definition?: unknown;
  /** What was asked, every request the definition declares, as it stood before the sessions ended. */
  asked?: { list: AskedRequest[]; beyond: number; unasked: string[]; declinedByParent: string[] };
  /** The look's people, once the source was read. */
  people?: Person[];
  /** The keys of the requests that would have covered an operation refused for want of a permission. */
  refusedFor?: Set<string>;
  /** Set once the look is being taken down: a session that opens after that is ended at once. */
  ended?: boolean;
  /** What each expression of the app cost while the look ran it, and the app with its parts, to say where an expression is. */
  costs?: CostTally;
  tree?: LinkedTree;
}

/** Frames of an animation a look runs after its last screen, at most, and the most time they may take, in milliseconds. */
export const MAX_FRAMES = 12;
export const FRAMES_MS = 250;
/** Timers one frame lets fall due, at most. */
const DUE_PER_FRAME = 16;

/** Loads a session; one that arrives after the look ended (its time ran out while it loaded) is ended at once. */
function loadSession(held: Held, host: LookHost, definition: unknown, options: Parameters<LookHost['host']['load']>[1]): Promise<Awaited<ReturnType<LookHost['host']['load']>>> {
  const loading = host.host.load(definition, options);
  loading.then(
    (r) => {
      if (held.ended === true && r.ok) r.app.dispose().catch(() => {});
    },
    () => {},
  );
  return loading;
}

/**
 * How far a look's walk of the acts given had come: the acts given, those it
 * does (at most the setting maxActs), the act it last began (counted from 1;
 * 0 before the first) and how many were done with the screen after them read.
 */
export interface Walk {
  given: number;
  todo: number;
  started: number;
  done: number;
}

const actsWords = (n: number): string => (n === 1 ? '1 act' : `${n} acts`);
const screensWords = (n: number): string => (n === 1 ? '1 screen' : `${n} screens`);

/**
 * The note of a look that reached its time limit after the app had opened:
 * how many of the acts given were done, which one was under way and how many
 * were not tried, the screens it shows, and what to do to have every act
 * done. `ended` is how it ended: `stopped` by the look itself, `was stopped`
 * by its caller.
 */
export function timeUpWords(o: { timeoutMs: number; ended: 'stopped' | 'was stopped'; screens: number; show: 'all' | 'last'; walk?: Walk }): string {
  let words = `the look reached its time limit of ${o.timeoutMs} ms and ${o.ended}`;
  const w = o.walk;
  let short = false;
  if (w !== undefined && w.todo > 0) {
    const of = w.todo < w.given ? `the ${actsWords(w.todo)} it does of the ${w.given} given` : `the ${actsWords(w.todo)} given`;
    const left = w.todo - w.started;
    if (w.started === 0) words += ` before the first of ${of}, so none was tried`;
    else if (w.done >= w.todo) words += ` once ${w.todo === 1 ? 'the act given was' : `all ${of} were`} done`;
    else {
      words += ` after ${w.done} of ${of}${w.started > w.done ? `, during act ${w.started}` : ''}`;
      if (left > 0) words += `, so the last ${left === 1 ? 'act was' : `${left} acts were`} not tried`;
    }
    short = w.done < w.todo;
  }
  if (o.screens === 0) words += '; it read no screen by then';
  else if (o.show === 'last') words += `; it read ${screensWords(o.screens)} by then, and with show "last" it prints only the last of them whole`;
  else words += `; it shows the ${screensWords(o.screens)} it read by then`;
  if (short) words += o.timeoutMs < MAX_TIMEOUT_MS ? `; to have every act done, give fewer acts in one look, or a higher timeoutMs (at most ${MAX_TIMEOUT_MS})` : `; to have every act done, give fewer acts in one look (timeoutMs is at its most, ${MAX_TIMEOUT_MS})`;
  return words;
}

/** How much of the time limit starting the look took, as words to end a sentence with; empty when that is not known. */
export function startWords(started: unknown): string {
  return typeof started === 'number' && Number.isSafeInteger(started) && started >= 0 && started <= 10 * MAX_TIMEOUT_MS ? `; starting the look took ${started} ms of it` : '';
}

export async function runLook(source: LookSource, options: LookOptions | undefined, hooks: LookHooks = {}): Promise<LookResult> {
  const result: LookResult = { ok: false, asked: [], sections: [], screens: [], notes: [] };
  const notes = new Notes(result.notes);
  let o: Read;
  try {
    o = readOptions(options, notes);
  } catch (e) {
    result.failure = `The look could not start: ${fitted(messageOf(e), 600)}.`;
    notes.finish();
    return result;
  }
  const given: Record<string, unknown> = isObject(source) ? source : {};
  const names = new FileNames(given['definition'], given['registry']);
  notes.names = names;
  // Part of the time is kept for taking the host down, so the whole look ends within its limit.
  const reserve = Math.min(1000, Math.floor(o.timeoutMs / 5));
  const work = o.timeoutMs - reserve;
  const share = Math.max(50, Math.floor(work / 4));
  const deadline = new Deadline(hooks.endsAt === undefined ? work : Math.min(work, hooks.endsAt - reserve - Date.now()));
  const held: Held = { apps: [], presenters: [] };
  try {
    await open(source, o, hooks, held, result, notes, deadline, share);
  } catch (e) {
    if (e instanceof TimeUp) {
      const start = startWords(hooks.started);
      notes.add(result.ok ? timeUpWords({ timeoutMs: o.timeoutMs, ended: 'stopped', screens: result.screens.length, show: o.show, ...(held.walk === undefined ? {} : { walk: held.walk }) }) : `the look reached its time limit of ${o.timeoutMs} ms and stopped before the app had opened${start}`);
      if (!result.ok) result.failure = `The app did not open within the time limit of ${o.timeoutMs} ms${start}.`;
    } else if (result.ok) notes.add(`the look stopped because something went wrong: ${messageOf(e)}`);
    else result.failure = `The look could not open the app: ${fitted(names.words(messageOf(e)), 600)}`;
  } finally {
    deadline.clear();
    try {
      if (held.host !== undefined) {
        hooks.clock?.({ fired: held.host.moving.fired, ticks: held.host.moving.ticks });
        held.asked = askedOf(held);
        afterNotes(held.host, notes);
        notifyNotes(held, notes);
        clockNotes(held, notes);
        boundNotes(held, notes);
        if (held.costs !== undefined && held.tree !== undefined) {
          const costs = costWarnings(held.costs, held.tree);
          if (costs.length > 0) result.costs = costs;
        }
      }
    } catch {
      // What the app left in memory goes with the host.
    }
    await release(held, reserve);
  }
  if (held.host !== undefined) {
    const asked = held.asked ?? { list: held.host.asked, beyond: held.host.askedBeyond, unasked: [], declinedByParent: [] };
    result.asked = asked.list;
    if (asked.declinedByParent.length > 0) {
      const one = asked.declinedByParent.length === 1;
      notes.add(`the part's request${one ? '' : 's'} ${asked.declinedByParent.slice(0, MAX_UNASKED_NAMED).join(', ')}${asked.declinedByParent.length > MAX_UNASKED_NAMED ? ` and ${asked.declinedByParent.length - MAX_UNASKED_NAMED} more` : ''} ${one ? 'is' : 'are'} declined by this app with false in its parts, so nobody is ever asked for ${one ? 'it' : 'them'}`);
    }
    if (result.ok && asked.unasked.length > 0) {
      const refusedFor = held.refusedFor ?? new Set<string>();
      const named = (keys: string[]): string => `${keys.slice(0, MAX_UNASKED_NAMED).join(', ')}${keys.length > MAX_UNASKED_NAMED ? ` and ${keys.length - MAX_UNASKED_NAMED} more` : ''}`;
      const needed = asked.unasked.filter((k) => refusedFor.has(k));
      const unneeded = asked.unasked.filter((k) => !refusedFor.has(k));
      // A request nobody was asked that a rule or a schedule needed: what it did was refused, since only a person's act asks.
      if (needed.length > 0) {
        const one = needed.length === 1;
        notes.add(
          `the optional request${one ? '' : 's'} ${named(needed)} ${one ? 'was' : 'were'} never asked: a rule or a schedule needed ${one ? 'it' : 'them'} during this look and was refused; only something a person does brings the question`,
        );
      }
      if (unneeded.length > 0) {
        const one = unneeded.length === 1;
        notes.add(
          `the optional request${one ? '' : 's'} ${named(unneeded)} ${one ? 'was' : 'were'} never asked: nothing done in this look needed ${one ? 'it' : 'them'}; only something a person does brings the question; what a rule or a schedule would do with ${one ? 'it' : 'them'} is refused until then`,
        );
      }
    }
    if (asked.beyond > 0) notes.add(`the app declares ${asked.beyond} more requests than the ${result.asked.length} listed under asked`);
    for (const d of o.decline) if (!result.asked.some((a) => a.key === d)) notes.add(`decline names ${d}, which this app does not ask for`);
  }
  notes.finish();
  return fitResult(result, o.maxChars, o.show);
}

/**
 * Every request the definition declares, in the order the session lists
 * them, each with how the look answered it: `allowed` or `declined` when the
 * app asked for it, `not asked` when nothing needed it. When no session
 * opened, the requests are read from the definition itself.
 */
function askedOf(held: Held): { list: AskedRequest[]; beyond: number; unasked: string[]; declinedByParent: string[] } {
  const host = held.host!;
  const list: AskedRequest[] = [];
  let beyond = host.askedBeyond;
  const add = (a: AskedRequest): void => {
    if (list.some((x) => x.key === a.key)) return;
    if (list.length >= MAX_ASKED) beyond++;
    else list.push(a);
  };
  const wasAsked = (key: string): AskedRequest | undefined => host.asked.find((a) => a.key === clean(key, 200));
  // Optional requests nobody was asked, leaving out those given by use or contained, which nobody is ever asked.
  const unasked: string[] = [];
  const declinedByParent: string[] = [];
  const unanswered = (key: string, required: boolean, never: boolean): void => {
    const k = clean(key, 200);
    if (!required && !never && wasAsked(key) === undefined && !unasked.includes(k)) unasked.push(k);
  };
  // Every person's session lists the instance's requests and that person's own.
  let views: RequestView[] | undefined;
  for (const app of held.apps) {
    try {
      const list = app.grants();
      if (Array.isArray(list)) views = [...(views ?? []), ...list];
    } catch {
      // The other sessions list what this one would.
    }
  }
  if (Array.isArray(views)) {
    for (const v of views) {
      // A part's request that the app including it declines is never put to anyone: it is not among what the person is asked.
      if (v.status === 'declinedByParent') {
        const k = clean(v.key, 200);
        if (!declinedByParent.includes(k) && declinedByParent.length < MAX_ASKED) declinedByParent.push(k);
        continue;
      }
      unanswered(v.key, v.required === true, v.byUse === true || v.contained === true);
      add(
        wasAsked(v.key) ?? {
          key: clean(v.key, 200),
          required: v.required === true,
          text: [v.request === undefined ? '' : wording(v.request), v.byUse ? 'Given when it is used: choosing or using it is the consent, so nobody is asked.' : v.contained === true ? `Not asked: ${clean(v.notAsked ?? 'it stays inside the app', 200)}.` : ''].filter((x) => x !== '').join('\n'),
          answer: v.contained === true && v.status === 'held' ? 'given without asking' : 'not asked',
          ...(v.byUse ? { given: 'choosing or using it is the consent' } : v.contained === true ? { given: clean(v.notAsked ?? 'it stays inside the app', 200).replace(/[.\s]+$/u, '') } : {}),
        },
      );
    }
  } else {
    const grants = (held.definition as { grants?: unknown } | undefined)?.grants;
    for (const [name, g] of Object.entries(isObject(grants) ? grants : {})) {
      const reason = isObject(g) && typeof g['reason'] === 'string' ? g['reason'] : '';
      unanswered(name, !(isObject(g) && g['required'] === false), false);
      add(wasAsked(name) ?? { key: clean(name, 200), required: !(isObject(g) && g['required'] === false), text: reason === '' ? '' : `The app's reason, in its own words: ${said(reason, 600)}`, answer: 'not asked' });
    }
  }
  for (const a of host.asked) add(a);
  return { list, beyond, unasked, declinedByParent };
}

/**
 * The definition's stored entries, as `keeps` lists them: neither derived
 * nor read from a service (view state is a view's own, not the app's), each
 * with whom its value is kept for, in the definition's order.
 */
function keepsOf(definition: unknown): Pick<LookResult, 'keeps' | 'keepsBeyond'> {
  const state = isObject(definition) && isObject(definition['state']) ? definition['state'] : {};
  const keeps: NonNullable<LookResult['keeps']> = [];
  let beyond = 0;
  for (const [name, entry] of Object.entries(state)) {
    if (!isObject(entry) || entry['derive'] !== undefined || entry['source'] !== undefined) continue;
    if (keeps.length >= MAX_KEEPS) {
      beyond++;
      continue;
    }
    const scope = entry['scope'] === 'shared' || entry['scope'] === 'device' || entry['scope'] === 'session' ? entry['scope'] : 'user';
    const type = entry['type'];
    const list = typeof type === 'string' ? /\[\]\??$/.test(type.trim()) : isObject(type) && type['type'] === 'array';
    keeps.push({ name: clean(name, 200), scope, list });
  }
  return { keeps, ...(beyond > 0 ? { keepsBeyond: beyond } : {}) };
}

/**
 * Why the reference host would refuse the look's people before it starts,
 * in its words, or undefined when it would not: a role the app does not
 * declare (`checkPeople`), and a member's role the owner does not hold, as
 * for an app set up for the first time, which a look's always is
 * (`checkInstance` with no owner stored).
 */
function peopleRefused(src: LoadedSource): string | undefined {
  try {
    // The data directory is looked at only to tell a first run, and the look's own is never on disk: it is named in the app's folder.
    checkPeople({ ...src, dataDir: dirname(src.path) });
    const fresh = { appId: src.definition.id, instance: 'look', grants: { owner: () => undefined } } as unknown as AppData;
    checkInstance(src, fresh);
    return undefined;
  } catch (e) {
    return e instanceof HostError ? e.message : `The people could not be checked: ${messageOf(e)}`;
  }
}

/** Whether the definition reads an entry from a service. */
function hasSources(definition: unknown): boolean {
  const state = isObject(definition) && isObject(definition['state']) ? definition['state'] : {};
  return Object.values(state).some((e) => isObject(e) && e['source'] !== undefined);
}

/** How long the app may take to install and open while the sample's answers are held, at most, in ms. */
const HOLD_OPENING_MS = 1000;

/** Turns of the event loop a screen waits for while the sample's answers are held: until it has not changed for a while, and at most this many. */
const QUIET_TURNS = 10;
const MAX_HELD_TURNS = 200;

/**
 * Waits until the screen has not changed for `QUIET_TURNS` turns of the
 * event loop, at most `MAX_HELD_TURNS`: the app at rest but for the answers
 * held back, which `settled` would wait for.
 */
async function quiet(presenter: LocalSession): Promise<void> {
  let still = 0;
  const off = presenter.subscribe(() => {
    still = 0;
  });
  try {
    for (let i = 0; i < MAX_HELD_TURNS && still < QUIET_TURNS; i++) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      still++;
    }
  } finally {
    off();
  }
}

/** What draws as an error on a screen, and the presenter's diagnostics, each as one line. */
function issuesOf(surface: ResolvedSurface): string[] {
  return [...screenProblems(surface), ...surface.diagnostics.map((d) => `${token(d.code, 80)}: ${fitted(d.message, 300)}`)];
}

/** What could not be drawn on a frame of an animation: each prop, `when` or title that could not be evaluated, then what `screenProblems` names. */
function frameProblems(surface: ResolvedSurface): string[] {
  const failed = surface.diagnostics.filter((d) => d.code === 'view.expression').map((d) => `${token(d.code, 80)}${d.pointer === undefined ? '' : ` at ${token(d.pointer, 300)}`}: ${fitted(d.message, 300)}`);
  return [...failed, ...screenProblems(surface)];
}

/** Takes everything down, waiting at most `ms` for the sessions to end. */
async function release(held: Held, ms: number): Promise<void> {
  held.ended = true;
  const ending: Promise<unknown>[] = [];
  try {
    for (const p of held.presenters) ending.push(p.dispose());
  } catch {
    // Taken down below in any case.
  }
  for (const app of held.apps) {
    try {
      ending.push(app.dispose());
    } catch {
      // Taken down below in any case.
    }
  }
  await bounded(Promise.allSettled(ending), ms);
  held.host?.dispose();
}

/** The reads of a records capability whose fixed output a sample can give instead of the records. */
const RECORD_READS: readonly string[] = ['list', 'count', 'aggregate', 'get'];

/** Notes on the sample document's entries a look does not use, at most. */
const MAX_SAMPLE_NOTES = 8;

/** What a person is asked to do by an interactive operation, in the words of the notes on what the app asked. */
const INTERACTION_WORDS: Readonly<Record<string, string>> = { 'files:pick': 'choose files', 'files:save': 'save a file', 'media:capturePhoto': 'take a photo', 'media:captureAudio': 'make a recording', 'share:share': 'share something' };

/**
 * One note for each entry of the sample document a look does not use. A
 * sample answers every operation of a capability it names but those that
 * are the person's to complete (choosing or saving a file, a photo, a
 * recording, sharing, and any other interactive operation): a look answers
 * each of those as cancelled, as it answers every step of the host's own
 * interface, whatever the sample says. An entry for a capability the app
 * does not use, or for an operation its contract does not have, is never
 * asked for either.
 */
function sampleNotes(src: LoadedSource, notes: Notes): void {
  const doc = isObject(src.sample) ? (src.sample as Record<string, unknown>) : {};
  const bindings = treeBindings(src.linked);
  // Every capability that answers from a key: a part's from its dotted key when the sample has one, or else from its own alias,
  // which the app and its parts may each give a contract of their own.
  const byKey = new Map<string, (typeof bindings)[number][]>();
  const add = (key: string, b: (typeof bindings)[number]): void => {
    const list = byKey.get(key) ?? [];
    if (list.length < 64) list.push(b);
    byKey.set(key, list);
  };
  const documents: Record<string, unknown>[] = [doc];
  const people = doc['$person'];
  const everyone = isObject(people) ? Object.values(people).filter(isObject) : [];
  documents.push(...everyone.slice(0, MAX_PEOPLE));
  // As the host finds the key a part answers from: its dotted key when the document, or any person's, holds an object under it.
  const holds = (key: string): boolean => [doc, ...everyone].some((d) => Object.hasOwn(d, key) && isObject(d[key]));
  for (const b of bindings) {
    const dotted = [...b.path, b.alias].join('.');
    if (b.path.length > 0) add(dotted, b);
    if (b.path.length === 0 || !holds(dotted)) add(b.alias, b);
  }
  const said = new Set<string>();
  const say = (key: string, words: string): void => {
    if (said.has(key) || said.size >= MAX_SAMPLE_NOTES) return;
    said.add(key);
    notes.add(words);
  };
  for (const d of documents) {
    for (const [key, entry] of Object.entries(d).slice(0, 200)) {
      if (key.startsWith('$') || !isObject(entry)) continue;
      const name = token(key, 120);
      const answering = byKey.get(key);
      if (answering === undefined) {
        say(key, `the sample document answers for ${name}, which the app does not use, so a look never asks it`);
        continue;
      }
      // Reads of a records capability answered by a fixed output, which a look gives whatever they ask.
      const fixedReads: string[] = [];
      for (const op of Object.keys(entry).slice(0, 200)) {
        const at = token(`${key}.${op}`, 240);
        // The records a collection starts with answer every operation of a records capability.
        if (op === SAMPLE_RECORDS && answering.some((b) => b.contractId === `${CORE_CATALOG}:records`)) continue;
        // The operation as each capability that answers from this key declares it; one that some contract asks of a look is used.
        const found = answering.map((b) => ({ b, declared: Object.hasOwn(b.contract.interface.operations ?? {}, op) ? b.contract.interface.operations![op] : undefined })).filter((x) => x.declared !== undefined);
        const used = found.find((x) => x.declared!.interactive !== true);
        const b = (used ?? found[0])?.b;
        const declared = (used ?? found[0])?.declared;
        const contract = b === undefined ? '' : b.contractId.startsWith(`${CORE_CATALOG}:`) ? b.contractId.slice(CORE_CATALOG.length + 1) : b.contractId;
        if (declared === undefined) say(`${key}.${op}`, `the sample document answers ${at}, an operation the contract of ${name} does not have, so a look never asks it`);
        else if (declared.interactive === true) {
          const what = INTERACTION_WORDS[`${contract}:${op}`] ?? 'complete a step';
          const files = contract === 'files' && op === 'pick' ? '; and a file the look did not issue is refused' : '';
          say(`${key}.${op}`, `the sample document answers ${at}, which a look does not use: it asks the person to ${what}, and a look answers every such step as cancelled${files}`);
        } else if (contract === 'records' && RECORD_READS.includes(op)) fixedReads.push(at);
      }
      if (fixedReads.length > 0) {
        const outputs = fixedReads.length === 1 ? 'a fixed output' : 'fixed outputs';
        say(
          `${key}.${SAMPLE_RECORDS}`,
          `the sample document answers ${fixedReads.join(', ')} with ${outputs}, which come back the same whatever the filter, order or page asks, so narrowing, sorting and paging change nothing; give the records the collection holds as ${name}.${SAMPLE_RECORDS} instead, a list of records, and every read answers from them, as the guide topic "sample-data" shows`,
        );
      }
    }
  }
}

/** What the app did that left nothing behind, for the reader. */
function afterNotes(host: LookHost, notes: Notes): void {
  const words: Record<string, string> = { pickFiles: 'choose files', saveFile: 'save a file', capturePhoto: 'take a photo', captureAudio: 'make a recording', share: 'share something', operation: 'complete a step' };
  for (const [kind, n] of host.interactions) notes.add(`the app asked the person to ${words[kind] ?? kind}; a look answers every such step as cancelled`, n);
  for (const what of host.unreachable) notes.add(`${what} was called and failed as unreachable, since the sample document does not answer for it`);
}

/**
 * One note for each notification the app sent (its title and body, and to
 * whom it went when that was not the person looking), at most `MAX_SENT`
 * and a count of the rest, and one for each refused for want of a
 * permission, with the key of the request that would cover it.
 */
function notifyNotes(held: Held, notes: Notes): void {
  const host = held.host!;
  const people = held.people ?? [];
  const who = (id: string): string => {
    const p = people.find((x) => x.id === id);
    return p === undefined ? token(id, 64) : `${personName(p)} (${token(p.id, 64)})`;
  };
  for (const n of host.sent) {
    notes.add(`the app sent a notification titled ${JSON.stringify(n.title)}${n.body === undefined ? '' : `, saying ${JSON.stringify(n.body)}`}${n.to === n.looking ? '' : `, to ${who(n.to)}`}`);
  }
  if (host.sentCount > host.sent.length) notes.add(`and ${host.sentCount - host.sent.length} more notifications; the first ${host.sent.length} are listed`);
  if (host.sentCount > 0) notes.add(`a look keeps the ${host.sentCount === 1 ? 'notification' : `${host.sentCount} notifications`} in memory, and nobody received ${host.sentCount === 1 ? 'it' : 'them'}`);
  const owner = held.apps[0];
  if (owner === undefined) return;
  const grants = isObject(held.definition) && isObject(held.definition['grants']) ? held.definition['grants'] : {};
  let refused = 0;
  let listed = 0;
  let after: string | undefined;
  for (let page = 0; page < 8; page++) {
    let read: ReturnType<App['audit']>;
    try {
      read = owner.audit({ kind: ['operation'], limit: 500, ...(after === undefined ? {} : { after }) });
    } catch {
      return;
    }
    for (const r of read.records) {
      const rec = r as { outcome?: unknown; error?: { code?: unknown }; data?: unknown };
      const data = isObject(rec.data) ? rec.data : {};
      if (rec.outcome !== 'error' || rec.error?.code !== 'grant.denied') continue;
      if (Array.isArray(data['part']) && data['part'].length > 0) continue;
      const keys = Object.entries(grants)
        .filter(([, g]) => isObject(g) && g['capability'] === data['capability'])
        .map(([k]) => clean(k, 200))
        .slice(0, 4);
      // Any operation refused so: the note on requests never asked says what needed them.
      const covering = (held.refusedFor ??= new Set());
      for (const k of keys) if (covering.size < MAX_ASKED) covering.add(k);
      if (data['contract'] !== `${CORE_CATALOG}:notify`) continue;
      refused++;
      if (listed >= MAX_SENT) continue;
      listed++;
      const input = isObject(data['input']) ? data['input'] : {};
      const title = typeof input['title'] === 'string' ? `titled ${said(input['title'], 200)} ` : '';
      notes.add(`a notification ${title}was refused for want of a permission: ${keys.length === 0 ? 'the app declares no request for it' : `the request ${keys.map((k) => token(k, 200)).join(' or ')} would cover it`}`);
    }
    if (read.next === null) break;
    after = read.next;
  }
  if (refused > listed) notes.add(`and ${refused - listed} more notifications were refused for want of a permission`);
}

function counted(n: number, one: string, many: string, verbOne: string, verbMany: string): string {
  return `${n} ${n === 1 ? one : many} ${n === 1 ? verbOne : verbMany}`;
}

/**
 * One note for what waits on the clock when the look ends: flows in a state
 * left by a timed move, schedules that fall due later, wake-ups set. The
 * clock of a look does not move, so none of them comes.
 */
function clockNotes(held: Held, notes: Notes): void {
  const def = isObject(held.definition) ? held.definition : {};
  const viewer = held.apps[held.apps.length - 1];
  let timed = 0;
  if (viewer !== undefined && isObject(def['flows'])) {
    let flows: Record<string, unknown> = {};
    try {
      flows = viewer.snapshot().flows;
    } catch {
      flows = {};
    }
    for (const [name, flow] of Object.entries(def['flows'])) {
      const now = flows[name];
      const state = isObject(now) && typeof now['state'] === 'string' ? now['state'] : undefined;
      const states = isObject(flow) && isObject(flow['states']) ? flow['states'] : {};
      const at = state === undefined ? undefined : states[state];
      if (isObject(at) && isObject(at['after']) && Object.keys(at['after']).length > 0) timed++;
    }
  }
  let schedules = 0;
  for (const rule of Object.values(isObject(def['rules']) ? def['rules'] : {})) {
    const when = isObject(rule) ? rule['when'] : undefined;
    if (isObject(when) && (when['every'] !== undefined || when['at'] !== undefined)) schedules++;
  }
  for (const entry of Object.values(isObject(def['state']) ? def['state'] : {})) {
    const source = isObject(entry) ? entry['source'] : undefined;
    if (isObject(source) && isObject(source['refresh']) && source['refresh']['every'] !== undefined) schedules++;
  }
  const wakes = held.host?.providers.reference.scheduler?.pending().length ?? 0;
  const parts: string[] = [];
  if (timed > 0) parts.push(counted(timed, 'timed step', 'timed steps', 'is', 'are') + ' waiting');
  if (schedules > 0) parts.push(counted(schedules, 'schedule', 'schedules', 'falls', 'fall') + ' due later');
  if (wakes > 0) parts.push(counted(wakes, 'wake-up', 'wake-ups', 'was', 'were') + ' set');
  if (parts.length === 0) return;
  const listed = parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]!}`;
  notes.add(`${listed} when the look ended; the clock moves only by a wait act, such as { "wait": "P1D" }`);
}

/** Notes for the work the runtime stopped at one of its own bounds, as its audit log records them. */
function boundNotes(held: Held, notes: Notes): void {
  const owner = held.apps[0];
  if (owner === undefined) return;
  let cascades = 0;
  const modules: string[] = [];
  let after: string | undefined;
  for (let page = 0; page < 8; page++) {
    let read: ReturnType<App['audit']>;
    try {
      read = owner.audit({ kind: ['rule', 'code'], limit: 500, ...(after === undefined ? {} : { after }) });
    } catch {
      return;
    }
    for (const r of read.records) {
      const error = (r as { error?: { code?: unknown; message?: unknown } }).error;
      const count = typeof (r as { count?: unknown }).count === 'number' ? ((r as { count: number }).count) : 1;
      if (error?.code === 'rule.cascade') cascades += count;
      else if (error?.code === 'code.limit' && modules.length < 8) {
        const words = typeof error.message === 'string' ? said(error.message, 200) : 'a code module was stopped';
        if (!modules.includes(words)) modules.push(words);
      }
    }
    if (read.next === null) break;
    after = read.next;
  }
  if (cascades > 0) notes.add(`the runtime stopped rules ${cascades === 1 ? 'once' : `${cascades} times`} at its bound of ${MAX_CASCADE} levels of rules set off by one piece of work (rule.cascade); what they would have done was not done`);
  for (const m of modules) notes.add(`the runtime stopped a code module at its time or memory bound (code.limit): ${m}`);
}

/** An asset source over bytes kept by digest. */
function pictureMap(map: ReadonlyMap<string, Uint8Array>): AssetSource {
  return { get: (digest) => {
    const bytes = map.get(digest);
    return bytes instanceof Uint8Array ? { type: '', bytes } : undefined;
  } };
}

async function open(source: LookSource, o: Read, hooks: LookHooks, held: Held, result: LookResult, notes: Notes, deadline: Deadline, share: number): Promise<void> {
  const names = notes.names!;
  const s = isObject(source) ? source : ({} as Record<string, unknown>);
  let src: LoadedSource;
  try {
    src = await deadline.race(
      loadSource({
        definition: s['definition'] as string,
        ...(s['sample'] === undefined ? {} : { sample: s['sample'] as string | false }),
        ...(s['registry'] === undefined ? {} : { registry: s['registry'] as string[] }),
        people: o.people,
        // A look reads nothing outside the app's folder, and with `within` nothing outside the folder the caller keeps its apps in.
        confined: true,
        ...(s['within'] === undefined ? {} : { within: s['within'] as string }),
        ...(s['included'] === undefined ? {} : { included: s['included'] as unknown[] }),
        ...(typeof s['maxIncluded'] === 'number' ? { maxIncluded: s['maxIncluded'] } : {}),
        // Pictures the caller keeps apart from the definitions; the host checks each against its entry before it is used.
        ...(s['pictures'] instanceof Map ? { assetSource: pictureMap(s['pictures'] as ReadonlyMap<string, Uint8Array>) } : {}),
      }, { definitionBytes: o.maxDefinitionBytes }),
    );
  } catch (e) {
    if (e instanceof TimeUp) throw e;
    // What the load noted before it failed, such as an included definition it passed over, is often the cause.
    if (e instanceof HostError && Array.isArray(e.warnings)) for (const w of e.warnings.slice(0, MAX_NOTES)) notes.add(w);
    if (e instanceof HostError && e.code === 'host.definition' && e.diagnostics !== undefined) result.diagnostics = e.diagnostics;
    else result.failure = fitted(names.words(messageOf(e)), 1000);
    return;
  }
  const def = src.definition as { id?: unknown; version?: unknown; meta?: { name?: unknown }; surfaces?: { visual?: unknown } };
  result.app = { id: cutLine(def.id, MAX_APP_ID), name: cutLine(def.meta?.name, MAX_APP_NAME), version: cutLine(def.version, MAX_APP_VERSION) };
  Object.assign(result, keepsOf(src.definition));
  // The definition passed its checks; their warnings are listed, as `oad validate` lists them.
  const warnings = src.diagnostics.filter((d) => d.severity !== 'error');
  result.checks = { warnings: warnings.length };
  if (warnings.length > 0) {
    result.warnings = warnings.slice(0, MAX_WARNINGS).map((d) => ({ severity: d.severity, code: d.code, pointer: d.pointer ?? '', message: names.words(d.message) }));
    if (warnings.length > MAX_WARNINGS) notes.add(`the checks gave ${warnings.length} warnings; the first ${MAX_WARNINGS} are listed under warnings and ${warnings.length - MAX_WARNINGS} more are not`);
  }
  for (const w of src.warnings) notes.add(w);
  if (def.surfaces?.visual === undefined) {
    result.failure = 'The app declares no visual surface, so there is no screen to look at.';
    return;
  }
  // The people pass the reference host's own checks before anything is loaded, or the look fails in its words.
  const refused = peopleRefused(src);
  if (refused !== undefined) {
    result.failure = fitted(names.words(refused), 1000);
    return;
  }
  held.definition = src.definition;
  held.people = src.people;
  const tally = new CostTally();
  held.costs = tally;
  held.tree = src.linked as unknown as LinkedTree;
  const host = lookHost(src, { now: o.now, decline: o.decline, askOptional: o.allowOptional === 'at once' ? 'load' : 'later', costs: tally.add, ...(hooks.fetch === undefined ? {} : { fetch: hooks.fetch }) });
  held.host = host;
  for (const b of treeBindings(src.linked)) {
    if (unreachableInLook(b.contractId) && !host.providers.scripted.covers(b.alias, b.path)) {
      notes.add(`${[...b.path, b.alias].join('.')} reaches a service the sample document does not answer for, so every call to it fails as unreachable`);
    }
  }
  sampleNotes(src, notes);
  hooks.step?.('loaded');

  // An app that reads from a service is opened with the sample's answers held back, to read its first screen as it is before them.
  const sourced = hasSources(src.definition);
  if (sourced) host.gate.close();
  // A rule that runs as the app installs or opens may itself call what the sample answers, and the opening waits for it: the gate
  // cannot tell that call from a read of a sourced entry, so when the app has not opened within a short window while calls are
  // held, the gate opens, and the screen before the first answer is not read.
  let gateOpened = false;
  const holdMs = Math.max(50, Math.min(HOLD_OPENING_MS, Math.floor(share / 2)));
  const unheld = async <T>(work: Promise<T>): Promise<T> => {
    while (sourced && !gateOpened) {
      const r = await deadline.within(work, holdMs);
      if (r.done) return r.value;
      if (host.gate.held > 0) {
        gateOpened = true;
        host.gate.release();
      }
    }
    return deadline.race(work);
  };
  const owner = src.people[0]!;
  const loaded = await unheld(loadSession(held, host, src.definition, { principal: owner.principal, instance: 'look', device: 'browser', ...(owner.roles === undefined ? {} : { ownerRoles: owner.roles }), ...envOf(o, owner.id) }));
  if (!loaded.ok) {
    result.failure = loadWords(names.words(loadFailure(loaded).message), 1000);
    return;
  }
  held.apps.push(loaded.app);
  // Each person is admitted as the reference host admits them: the owner first, then the members with their roles.
  for (const p of src.people.slice(1)) {
    try {
      host.host.admit(loaded.app.ref, p.principal, { roles: p.roles ?? [] });
    } catch (e) {
      result.failure = `${personName(p)} could not be given access: ${fitted(messageOf(e), 400)}`;
      return;
    }
  }
  // The roles of an owner whose roles are not named: every role the app and its parts declare, as the host's directory gives them.
  const declared = declaredRoles(src.linked);
  const people: People = {
    list: src.people,
    given: o.peopleGiven,
    viewers: new Map(),
    declared,
    open: async (p) => {
      let app: App;
      if (p.id === owner.id) app = loaded.app;
      else {
        const r = await deadline.race(loadSession(held, host, src.definition, { principal: p.principal, instance: 'look', device: 'browser', ...envOf(o, p.id) }));
        if (!r.ok) return loadWords(names.words(loadFailure(r).message), 600);
        held.apps.push(r.app);
        app = r.app;
      }
      await deadline.race(app.open('visual'));
      const presenter = createSession(app, { registry: src.registry });
      held.presenters.push(presenter);
      const v: Viewer = { person: p, app, presenter };
      people.viewers.set(p.id, v);
      return v;
    },
    looking: (id) => {
      host.looking = id;
    },
    clock: host.moving,
    host,
    grants: isObject(src.definition) && isObject((src.definition as Record<string, unknown>)['grants']) ? ((src.definition as Record<string, unknown>)['grants'] as Record<string, unknown>) : {},
    apps: () => held.apps,
    // The look's host is always online: telling it so again refreshes every session's env.now and env.today, and nothing else.
    refresh: () => host.host.setEnvironment({ online: true }),
  };
  const first = await unheld(people.open(src.people.find((p) => p.id === o.as)!));
  if (typeof first === 'string') {
    result.failure = first;
    return;
  }
  const presenter = first.presenter;
  let before: { issues: string[]; from: string[] } | undefined;
  if (sourced && !gateOpened) {
    await quiet(presenter);
    if (host.gate.held > 0) before = { issues: issuesOf(presenter.current()), from: [...host.gate.from] };
    host.gate.release();
  }
  people.looking(first.person.id);
  result.person = personOf(first.person, declared);
  const shownIn = shownLanguageOf(src.definition, first.app, o.languages.get(first.person.id));
  if (shownIn !== undefined) result.language = shownIn;
  // The app's name as the person looked as reads it.
  if (result.app !== undefined && typeof def.meta?.name === 'string') result.app.name = cutLine(first.app.fixedText(def.meta.name), MAX_APP_NAME);
  result.clock = o.now;
  result.ok = true;
  hooks.step?.('opened');

  const report = (screen: LookScreen, previous?: LookScreen): void =>
    hooks.progress?.({
      ...(previous === undefined ? {} : { previous }),
      ...(result.app === undefined ? {} : { app: { ...result.app } }),
      ...(result.person === undefined ? {} : { person: { ...result.person } }),
      ...(result.keeps === undefined ? {} : { keeps: [...result.keeps] }),
      ...(result.keepsBeyond === undefined ? {} : { keepsBeyond: result.keepsBeyond }),
      ...(result.warnings === undefined ? {} : { warnings: [...result.warnings] }),
      ...(result.actsNotTried === undefined ? {} : { actsNotTried: result.actsNotTried }),
      ...(held.walk === undefined ? {} : { walk: { ...held.walk } }),
      ...(result.checks === undefined ? {} : { checks: { ...result.checks } }),
      ...(result.clock === undefined ? {} : { clock: result.clock }),
      ...(result.language === undefined ? {} : { language: { ...result.language } }),
      sections: [...result.sections], asked: askedOf(held).list, notes: [...result.notes], screen });
  const screens = new Screens(first, people, result, notes, o.maxChars, o.show, deadline, share, report, boundsOf(hooks.bounds));
  await screens.settle('opened');
  result.sections = sectionsListed(presenter.current());
  if (before !== undefined) {
    const after = issuesOf(presenter.current());
    const only = before.issues.filter((p) => !after.includes(p));
    if (only.length > 0) {
      const from = before.from.slice(0, 4).join(', ');
      notes.add(`before the first answer from ${from === '' ? 'the service' : from} arrived, the screen had ${only.length === 1 ? '1 problem' : `${only.length} problems`} that it does not have once answered; the first: ${only[0]}`);
    }
  }
  screens.shoot('opened', []);

  if (o.acts === undefined) {
    const { visit, beyond } = sectionsToVisit(presenter.current());
    for (const section of visit) {
      if (screens.stopped) break;
      if (section.current) continue;
      const after = `section ${said(section.label, 120)}`;
      hooks.step?.(after);
      const r = await deadline.race(presenter.chooseSection(section.key));
      await screens.settle(after);
      screens.shoot(after, r.ok ? [] : [`the section could not be chosen: ${refusal(r)}`]);
    }
    if (beyond > 0 && !screens.stopped) {
      notes.add(`${beyond === 1 ? '1 more section' : `${beyond} more sections`} offered for the items of a list ${beyond === 1 ? 'was' : 'were'} not visited: of the sections one repeated section offers, a look with no acts visits the first; { "section": ... } in acts goes to another`);
    }
    await framesAfter(screens, src.linked as unknown as LinkedTree, result);
    return;
  }
  if (o.acts.length > o.maxActs) notes.add(beyondActsWords(o.acts.length, o.maxActs));
  const acts = o.acts.slice(0, o.maxActs);
  const walk: Walk = { given: o.acts.length, todo: acts.length, started: 0, done: 0 };
  held.walk = walk;
  try {
    for (const [i, act] of acts.entries()) {
      if (screens.stopped) break;
      walk.started = i + 1;
      hooks.step?.(`act ${i + 1}`);
      const { after, problems, failed } = await screens.act(act);
      walk.done = i + 1;
      // An act that could not be done ends the walk: every later act would land on a screen other than the one it was written for.
      const left = failed === true ? acts.length - i - 1 : 0;
      if (left > 0) {
        result.actsNotTried = left;
        problems.splice(1, 0, notTriedWords(left));
      }
      screens.shoot(after, problems);
      if (failed === true) break;
    }
    await framesAfter(screens, src.linked as unknown as LinkedTree, result);
  } finally {
    if (screens.skipped > 0) {
      notes.add(
        `nobody is at a screen while the clock moves, so ${screens.skipped === 1 ? '1 timer' : `${screens.skipped} timers`} set to fall due during the waits did not run then: what they start runs only while someone has the app open, or with a permission to run unattended, which the app did not hold`,
      );
    }
  }
}

/**
 * What an act did: the act in words and its problem lines. `failed` when
 * the act could not be done as a person would do it (nothing or several of
 * the name, a control that is hidden, disabled or behind an open dialog, a
 * question waiting for its answer, a session that ended, a value the input
 * does not take, nowhere to go back to, a person, a section or a wait that
 * is not there or not accepted): the walk ends there. What the app itself
 * refused, in its own words (a press, a value, an answer), was done as a
 * person would do it: the refusal is the app's, and the walk goes on.
 */
interface Done {
  after: string;
  problems: string[];
  failed?: boolean;
}

/** The problem line that ends a walk: how many acts after the one that could not be done were not tried. */
function notTriedWords(n: number): string {
  return `the ${n === 1 ? '1 act' : `${n} acts`} after this one ${n === 1 ? 'was' : 'were'} not tried; correct this act and run again`;
}

/** The note for acts beyond the most a look does, at the setting `maxActs` in force. */
export function beyondActsWords(given: number, most: number): string {
  const left = given - most;
  return `a look does at most ${most} acts (the setting maxActs is ${most}, and --max-acts raises it), so the last ${left === 1 ? 'act' : `${left} acts`} of the ${given} given ${left === 1 ? 'was' : 'were'} not tried`;
}

/**
 * For an app with a rule on a timer of under a second, runs a few frames of
 * it after the last screen (`Screens.frames`) and puts what they showed in
 * the result. Nothing is printed of the screens these frames lead to.
 */
async function framesAfter(screens: Screens, tree: LinkedTree, result: LookResult): Promise<void> {
  if (screens.stopped) return;
  const rule = fastRules(tree)[0];
  if (rule === undefined) return;
  result.frames = await screens.frames(rule);
}

/** The screens of one look, and the acts that lead from one to the next. */
class Screens {
  stopped = false;
  private used = 0;
  /** Whose screen the acts are read on. */
  private viewer: Viewer;
  private readonly people: People;
  private readonly result: LookResult;
  private readonly notes: Notes;
  private readonly maxChars: number;
  private readonly show: 'all' | 'last';
  private readonly deadline: Deadline;
  private readonly share: number;
  private readonly report: (screen: LookScreen, previous?: LookScreen) => void;
  private readonly bounds: LookBounds;

  constructor(viewer: Viewer, people: People, result: LookResult, notes: Notes, maxChars: number, show: 'all' | 'last', deadline: Deadline, share: number, report: (screen: LookScreen, previous?: LookScreen) => void, bounds: LookBounds = LOOK_BOUNDS) {
    this.report = report;
    this.bounds = bounds;
    this.show = show;
    this.viewer = viewer;
    this.people = people;
    this.result = result;
    this.notes = notes;
    this.maxChars = maxChars;
    this.deadline = deadline;
    this.share = share;
  }

  private get presenter(): LocalSession {
    return this.viewer.presenter;
  }

  /** The inputs the person looking now worked on. */
  private get touched(): Map<string, Touch> {
    this.viewer.touched ??= new Map();
    return this.viewer.touched;
  }

  /** An event of the person looking now, waiting for the answer to the question it asked. */
  private get pending(): Promise<SessionResult> | undefined {
    return this.viewer.pending;
  }

  private set pending(run: Promise<SessionResult> | undefined) {
    this.viewer.pending = run;
  }

  /** Waits until the app has come to rest, at most a share of the time limit. A question waiting holds the app, so it is not waited for. */
  async settle(after: string): Promise<void> {
    if (this.presenter.current().questions.some((q) => q.kind === 'event')) return;
    const r = await this.deadline.within(this.presenter.settled(), this.share);
    if (!r.done) this.notes.add(`the app had not come to rest ${this.share} ms after ${after}; the screen shows it as it was then`);
  }

  /**
   * Lets what falls due on the look's clock come, one moment after another,
   * with the person at the screen, as an animation's timer would on a page:
   * at most `MAX_FRAMES` times, for at most `FRAMES_MS` milliseconds and at
   * most as far as `MAX_FRAMES` intervals of `rule`. After each, once the
   * app has come to rest, the screen is read for a part that could not be
   * drawn: a prop, a `when` or a title that could not be evaluated, a node
   * that shows an error or stands in for a control it could not draw.
   */
  async frames(rule: TimedRule): Promise<NonNullable<LookResult['frames']>> {
    const clock = this.people.clock;
    const started = Date.now();
    const furthest = clock.time + rule.ms * (MAX_FRAMES + 1);
    let ran = 0;
    let failed = 0;
    let first: string | undefined;
    while (ran < MAX_FRAMES && !this.stopped && !this.presenter.current().ended) {
      const left = FRAMES_MS - (Date.now() - started);
      const next = clock.nextThing();
      if (left <= 0 || next === undefined || next > furthest) break;
      clock.moveTo(Math.max(clock.time, next));
      clock.fireDue(DUE_PER_FRAME);
      const r = await this.deadline.within(this.presenter.settled(), left);
      if (!r.done) break;
      ran++;
      const problems = frameProblems(this.presenter.current());
      if (problems.length > 0) {
        failed++;
        first ??= problems[0];
      }
    }
    const name = rule.part.length === 0 ? rule.name : `${rule.part.join('.')}.${rule.name}`;
    return { rule: name, every: rule.every, ran, failed, ms: Date.now() - started, ...(first === undefined ? {} : { first }) };
  }

  /**
   * Why no act can be done on this screen now, as the presenter refuses
   * one: the session ended, or a question of an event waits for its answer
   * (then the problem line offers the answer). Undefined when acts can be
   * done. `done` says what was not done.
   */
  private blocked(done: string): string | undefined {
    const s = this.presenter.current();
    if (s.ended) return `the session has ended (${token(s.end?.reason ?? 'stopped', 40)}), so nothing more can be done on this screen; ${done}`;
    const q = s.questions.find((x) => x.kind === 'event');
    if (q !== undefined) return `a question is waiting for an answer${questionWords(s, q)}, and nothing else on the screen can be done until it is answered; ${done}. Answer it first with { "answer": "yes" } or { "answer": "no" }`;
    return undefined;
  }

  /** Why the control `name` cannot be reached now: it sits behind an open dialog. Undefined when it can be. */
  private behind(name: string, key: string, done: string): string | undefined {
    const d = dialogOver(this.presenter.current(), key);
    return d === undefined ? undefined : `${said(name, 120)} is behind ${dialogWords(d)}; nothing behind an open dialog can be reached until the dialog is closed, so ${done}`;
  }

  /**
   * Whether a refusal is the app's own: the runtime refused the event or the
   * write, and the presenter shows that failure at the node that raised it.
   * Every other refusal is the presenter's, and the act was not done.
   */
  private byApp(key: string, outcome: SessionResult): boolean {
    // The presenter's own refusal is never the app's, even in the very code and words of an error the app showed at the node before.
    if (outcome.ok || this.presenter.refusedHere(outcome)) return false;
    const n = drawn(this.presenter.current()).find((x) => x.key === key);
    return n !== undefined && n.error !== null && n.error.code === outcome.error.code && n.error.message === outcome.error.message;
  }

  /** Waits for rest after a request, unless the request itself did not come back within its share of time. */
  private async settleAfter(outcome: SessionResult | 'asked' | undefined, after: string): Promise<void> {
    if (outcome !== undefined) return this.settle(after);
    this.notes.add(`the app had not come to rest ${this.share} ms after ${after}; the screen shows it as it was then`);
  }

  /** Answers of the approver already said on a screen, and operations refused for want of a permission already said. */
  private decidedSeen = -1;
  /** The newest audit record of an operation read so far (empty when there was none); undefined before the first screen. */
  private deniedNewest: string | undefined;

  /**
   * One line for each request the act before this screen asked, saying of
   * whom and how the look answered it, and one for each request nobody was
   * there to ask (an operation it covers was refused, and it was never
   * asked): at most `LookBounds.permissionLines`, then how many more. What was
   * asked before the first screen is in the head of the text.
   */
  private permissionLines(): string[] {
    const host = this.people.host;
    const out: string[] = [];
    if (this.decidedSeen < 0) {
      // The first screen: what the opening asked is said under asked; what it needed of a request it did not ask is said here.
      this.decidedSeen = host.decided;
      const asked = new Set(host.asked.filter((a) => a.answer !== 'not asked').map((a) => a.key));
      for (const key of this.denied()) if (!asked.has(key)) out.push(fitLine(`permission: the request ${token(key, 200)} was not asked as the app opened, so what needed it then was refused`, MAX_PERMISSION_LINE));
      return out.slice(0, this.bounds.permissionLines);
    }
    const who = (id: string): string => {
      const p = this.people.list.find((x) => x.principal.id === id || x.id === id);
      return p === undefined ? (id === '' ? 'the person looking' : token(id, 64)) : `${personName(p)} (${token(p.id, 64)})`;
    };
    const fresh = host.decisions.slice(Math.min(this.decidedSeen, host.decisions.length));
    const beyond = Math.max(0, host.decided - this.decidedSeen - fresh.length);
    this.decidedSeen = host.decided;
    for (const d of fresh) out.push(fitLine(`permission: asked ${who(d.person)} for the request ${token(d.key, 200)}: ${d.answer === 'allowed' ? 'allowed' : 'declined, as the decline option says'}`, MAX_PERMISSION_LINE));
    const asked = new Set(host.asked.map((a) => a.key));
    for (const key of this.denied()) if (!asked.has(key)) out.push(fitLine(`permission: nobody was there to ask for the request ${token(key, 200)}, so what needed it was refused`, MAX_PERMISSION_LINE));
    const unique = [...new Set(out)];
    const more = unique.length - this.bounds.permissionLines + beyond;
    return [...unique.slice(0, this.bounds.permissionLines), ...(more > 0 ? [`permission: and ${more} more`] : [])];
  }

  /** The keys of the requests that cover each operation refused for want of a permission since the last screen, newest records first. */
  private denied(): string[] {
    const owner = this.people.apps()[0];
    if (owner === undefined) return [];
    // The log is followed by a cursor, the newest record already read: only records newer than it are read, newest first, at most the bound.
    const since = this.deniedNewest;
    const keys: string[] = [];
    let after: string | undefined;
    let read = 0;
    let newest: string | undefined;
    reading: while (read < this.bounds.deniedRead) {
      let page: ReturnType<App['audit']>;
      try {
        page = owner.audit({ kind: ['operation'], order: 'newest', limit: Math.min(DENIED_PAGE, this.bounds.deniedRead - read), ...(after === undefined ? {} : { after }) });
      } catch {
        break;
      }
      for (const r of page.records) {
        const rec = r as { id?: unknown; outcome?: unknown; error?: { code?: unknown }; data?: unknown };
        if (typeof rec.id !== 'string') continue;
        if (rec.id === since) break reading;
        newest ??= rec.id;
        if (rec.outcome !== 'error' || rec.error?.code !== 'grant.denied') continue;
        const data = isObject(rec.data) ? rec.data : {};
        for (const [k, g] of Object.entries(this.people.grants)) if (isObject(g) && g['capability'] === data['capability'] && !keys.includes(clean(k, 200))) keys.push(clean(k, 200));
      }
      read += page.records.length;
      if (page.next === null || page.records.length === 0) break;
      after = page.next;
    }
    // Records beyond the bound are passed over for good: a later screen never says what an earlier act met.
    if (newest !== undefined) this.deniedNewest = newest;
    else this.deniedNewest ??= '';
    return keys.slice(0, this.bounds.permissionLines + 1);
  }

  /** Reads the screen as it is now. */
  shoot(after: string, problems: string[]): void {
    // With show 'last', the screen before this one is no longer the last: only its short form is kept, here and by the caller.
    const previous = this.result.screens.length - 1;
    let short: LookScreen | undefined;
    if (this.show === 'last' && previous >= 0) {
      short = unprinted(this.result.screens[previous]!);
      this.result.screens[previous] = short;
    }
    const surface = this.presenter.current();
    const permissions = [...this.permissionLines(), ...(this.wakes === undefined ? [] : [this.wakes]), ...(this.declined ? [NOT_CONFIRMED] : [])];
    this.wakes = undefined;
    this.declined = false;
    // What the app said the act did is the first line of the screen it led to, on a line of its own.
    const saidLines = this.said === undefined ? [] : [fitLine(cleanText(this.said, MAX_CLEANED), MAX_LINE)];
    this.said = undefined;
    // The lines about permissions come after the questions and before the presenter's diagnostics, which end the screen's text.
    const rendered = cleanText(renderText(flatSurface(moneyShown(pageProblems(surface, this.touched), this.viewer.app.linked)), PAGE_HOST), MAX_CLEANED).replace(/\n+$/, '').split('\n').map((l) => fitLine(l, MAX_LINE));
    const at = rendered.indexOf('diagnostics:');
    let text = [...saidLines, ...(at < 0 ? [...rendered, ...permissions] : [...rendered.slice(0, at), ...permissions, ...rendered.slice(at)])].join('\n');
    const left = this.maxChars - this.used;
    let kept = left;
    if (this.show === 'last') {
      // With show 'last' this screen is printed whole only while it is the last, so it is kept up to the whole budget, and fitted
      // with the rest at the end, where the earlier screens' short forms get what it leaves; the walk is never stopped for them.
      kept = this.maxChars;
      text = fitText(text, kept);
    } else if (text.length > left) {
      text = fitText(text, Math.max(0, left));
      this.stopped = true;
      this.notes.add(`the screen text reached maxChars (${this.maxChars} characters in all) and was cut at screen ${this.result.screens.length + 1}; the look stopped there`);
    }
    const onScreen = drawn(surface);
    const all = [...problems, ...screenProblems(surface), ...this.missing.lines(onScreen, this.presenter.hostDiagnostics(), surface.design), ...this.covered.lines(onScreen, surface.design, shapesOf)];
    const shown = all.slice(0, MAX_PROBLEMS);
    if (all.length > MAX_PROBLEMS) shown.push(`and ${all.length - MAX_PROBLEMS} more problems`);
    // Problem lines count against the same budget; the whole result is fitted to it at the end.
    if (this.show === 'all') this.used += Math.min(text.length, Math.max(0, kept)) + shown.reduce((n, p) => n + p.length + 12, 0);
    const screen: LookScreen = { after: fitLine(clean(after, MAX_CLEANED), 300), text, problems: shown };
    const chosen = chosenSection(surface);
    if (chosen !== undefined) screen.section = chosen;
    this.result.screens.push(screen);
    this.report(screen, short);
  }

  async act(act: unknown): Promise<Done> {
    if (!isObject(act)) return { after: `the act ${actWords(act)}`, problems: ['an act is an object such as { "press": "Save" }; it was skipped'], failed: true };
    const keys = Object.keys(act);
    const has = (k: string): boolean => keys.includes(k);
    const only = (...allowed: string[]): boolean => keys.every((k) => allowed.includes(k));
    if (has('section') && typeof act['section'] === 'string' && keys.length === 1) return this.section(act['section']);
    if (has('press') && typeof act['press'] === 'string' && only('press', 'in', 'nth')) {
      const where = whereOf(act);
      if (typeof where === 'string') return { after: `press ${said(act['press'], 120)}`, problems: [where], failed: true };
      return this.press(act['press'], where);
    }
    if (has('set') && typeof act['set'] === 'string' && has('value') && only('set', 'value', 'in', 'nth')) {
      const where = whereOf(act);
      if (typeof where === 'string') return { after: `set ${said(act['set'], 120)} to ${valueWords(act['value'])}`, problems: [where], failed: true };
      return this.set(act['set'], act['value'], where);
    }
    if (has('select')) {
      const why = selectProblem(act);
      if (why !== undefined) return { after: `the act ${actWords(act)}`, problems: [`${why}; the act was skipped`], failed: true };
      return this.select(act['select'] as string, act['row'] as number, typeof act['nth'] === 'number' ? act['nth'] : undefined);
    }
    if (has('move')) {
      const why = moveProblem(act);
      if (why !== undefined) return { after: `the act ${actWords(act)}`, problems: [`${why}; the act was skipped`], failed: true };
      return this.move(act['move'] as string, act['row'] as number, typeof act['to'] === 'string' ? act['to'] : undefined, typeof act['at'] === 'number' ? act['at'] : undefined, typeof act['nth'] === 'number' ? act['nth'] : undefined);
    }
    if (has('paint')) {
      const plan = paintPlan(act);
      if (typeof plan === 'string') return { after: `the act ${actWords(act)}`, problems: [`${plan}; the act was skipped`], failed: true };
      return this.paint(plan);
    }
    if (has('back') && act['back'] === true && keys.length === 1) return this.back();
    if (has('answer') && (act['answer'] === 'yes' || act['answer'] === 'no') && keys.length === 1) return this.answer(act['answer'] === 'yes');
    if (has('as') && keys.length === 1) return this.as(act['as']);
    if (has('wait') && keys.length === 1) return this.wait(act['wait']);
    return { after: `the act ${actWords(act)}`, problems: [`it is not one of ${ACT_SHAPES}; it was skipped`], failed: true };
  }

  private async section(name: string): Promise<Done> {
    if (name.length > MAX_ACT_TEXT) return { after: `section ${said(name, 120)}`, problems: [`a section is named in at most ${MAX_ACT_TEXT} characters; nothing was chosen`], failed: true };
    const after = `section ${said(name, 120)}`;
    const blocked = this.blocked('nothing was chosen');
    if (blocked !== undefined) return { after, problems: [blocked], failed: true };
    const sections = (this.presenter.current().sections ?? []).map((s) => ({ name: s.label, view: s.view, key: s.key, id: sectionId(s) }));
    // By its id as the look lists it, then by its label, then by its view's name, which several sections may share.
    let hits = sections.filter((s) => s.key === name || s.id === name);
    if (hits.length === 0) hits = byName(sections, name);
    if (hits.length === 0) {
      hits = byName(
        sections.map((s) => ({ ...s, name: s.view })),
        name,
      );
    }
    if (hits.length !== 1) {
      const why = hits.length === 0 ? `no section is called ${said(name, 120)}; the sections are: ${namesListed(sections)}` : `${said(name, 120)} names ${hits.length} sections; nothing was chosen`;
      return { after, problems: [why], failed: true };
    }
    const r = await this.deadline.race(this.presenter.chooseSection(hits[0]!.key));
    await this.settle(after);
    return { after, problems: r.ok ? [] : [`the section could not be chosen: ${refusal(r)}`], failed: !r.ok };
  }

  /**
   * The one target an act names among `all`: by its name, inside the place
   * `in` names when given, the `nth` of those with that name when given. Or
   * the problem line that says why there is none, which gives a ready act
   * for each of the first two when the name fits several.
   */
  private choose(map: ScreenMap, all: Target[], name: string, where: Where, act: Record<string, unknown>, what: { things: string; done: string; verb: string }): { hit: Target; shown?: string; cell?: string } | string {
    const n = `${said(name, 120)}`;
    if (name.length > MAX_ACT_TEXT) return `a control is named in at most ${MAX_ACT_TEXT} characters; ${what.done}`;
    const places = new Places(map);
    const placeName = `${said(where.in ?? '', 120)}`;
    const r = pick(places, all, name, where);
    // A place named by a part of its text is given by its whole text.
    const at = where.in === undefined ? 'on this screen' : `in ${r.shown === undefined ? said(where.in, MAX_PLACE_WORDS) : JSON.stringify(placeWords(r.shown, where.in))}`;
    if ('hit' in r) return { hit: r.hit, ...(r.shown === undefined ? {} : { shown: r.shown }), ...(r.cell === undefined ? {} : { cell: r.cell }) };
    if ('rows' in r) {
      const offered: string[] = [];
      let numbered = 0;
      for (const row of r.rows.slice(0, MAX_ROWS_OFFERED)) {
        const ready = rowAct(act, row, all, places);
        if (ready === undefined) continue;
        offered.push(`${ready} for ${rowWords(row, r.part ? row.name : name)}`);
        if (byNumber(ready, name)) numbered++;
      }
      // Items of a list are named as rows are, in words of their own.
      const items = r.rows.every((t) => t.item === true);
      const head = items
        ? `${n} is ${r.part ? 'a part of a text' : 'a text'} shown in ${r.rows.length} items of a list ${at}, so it does not say which item is meant; ${what.done}. `
        : `${n} is ${r.part ? 'a part of the text of a cell' : 'the text of a cell'} in ${r.rows.length} rows ${at}, so it does not say which row is meant; ${what.done}. `;
      // Rows that no text of their own tells apart are offered by their number, and the words that start the acts say so.
      const byNumbers = offered.length > 0 && numbered === offered.length;
      const nths = r.rows.slice(0, MAX_ROWS_OFFERED).map((row) => nthOf(act, row, all, places));
      return offering(head, offered, (k) => (r.rows.length > k ? `, and ${r.rows.length - k} more ${items ? 'items' : 'rows'}` : ''), byNumbers ? SAY_WHICH_BY_NUMBER : SAY_WHICH, nths);
    }
    // Rows of a table that a text of `in` names: each offered as a row, with the act that reaches it.
    const asRows = (list: number[], why: string): string | undefined => {
      if (!list.every((p) => places.map.places[p]!.kind === 'row')) return undefined;
      const { in: _in, nth: _nth, ...base } = act;
      const offered: string[] = [];
      for (const p of list.slice(0, MAX_NAMES_LOOKED)) {
        if (offered.length >= MAX_ROWS_OFFERED) break;
        const t = places.nameFor(p);
        if (t === undefined) continue;
        const text = actText({ ...base, in: t });
        let back: unknown;
        try {
          back = JSON.parse(text);
        } catch {
          continue;
        }
        const where = isObject(back) ? whereOf(back) : 'none';
        if (typeof where === 'string') continue;
        const got = pick(places, all, name, where);
        if ('hit' in got && got.hit.places.includes(p)) offered.push(`${text} for the row ${JSON.stringify(placeWords(places.map.places[p]!.own.join(' | '), t, MAX_ROW_WORDS))}`);
      }
      if (offered.length === 0) return undefined;
      return offering(`${placeName} ${why} ${list.length} rows on this screen, so it does not say which row is meant; ${what.done}. `, offered, (k) => (list.length > k ? `, and ${list.length - k} more rows` : ''));
    };
    if ('parts' in r) {
      const rows = places.nested(r.parts) ? undefined : asRows(r.parts, 'is a part of the texts of');
      if (rows !== undefined) return rows;
      const names = places.namesFor(r.parts, 5);
      const nested = places.nested(r.parts) ? ', one inside another' : '';
      return `${placeName} is a part of the texts of ${r.parts.length} items, rows or groups on this screen${nested}, so it does not say which is meant; ${what.done}. ${names.length > 0 ? `Texts that name one of them: ${quoted(names)}` : unnamed(places, r.parts)}`;
    }
    if ('none' in r) {
      const every = places.map.places.map((_, i) => i);
      const names = places.namesFor(every, 5);
      return `no item, row or group on this screen shows ${placeName}; ${what.done}. ${names.length > 0 ? `Texts that name one: ${quoted(names)}` : places.longTexts(every) ? unnamed(places, every) : noNames(every.length, 'on this screen')}`;
    }
    if ('several' in r) {
      const found = r.several;
      if (r.nested) {
        // The text is shown by a place and by one inside it: it does not say which is meant.
        const ready: (string | undefined)[] = [];
        for (const p of found) {
          const first = places.ordered(named(all.filter((t) => t.places.includes(p)), name), p)[0];
          if (first !== undefined && ready.length < 2) ready.push(readyAct(act, first, all, places));
        }
        const which = found.length === 2 ? ['the outer one', 'the one inside it'] : ['the first', 'the second'];
        const listed = ready.flatMap((a, i) => (a === undefined ? [] : [`${a} for ${which[i]}`]));
        const head = `${placeName} fits ${found.length} items, rows or groups on this screen, one inside another, so it does not say which is meant; ${what.done}.`;
        return listed.length === 0 ? head : offering(`${head} `, listed, (k) => (found.length > k ? `, and ${found.length - k} more` : ''));
      }
      const rows = asRows(found, 'is shown by');
      if (rows !== undefined) return rows;
      const names = places.namesFor(found, 5);
      return `${placeName} fits ${found.length} items, rows or groups on this screen; ${what.done}. ${names.length > 0 ? `Texts that name one of them: ${quoted(names)}` : unnamed(places, found)}`;
    }
    if ('missing' in r) return `${what.verb === 'is an input' ? `no input called ${n} is` : `nothing called ${n} can be pressed`} ${at}; ${what.things}: ${namesListed(r.missing.filter((p) => p.first !== true))}`;
    if ('short' in r) {
      const count = r.byItem === true ? `is shown in ${r.short === 1 ? '1 item' : `${r.short} items`} of a list` : r.byRow === true ? `is shown by a cell in ${r.short === 1 ? '1 row' : `${r.short} rows`}` : `names ${r.short === 1 ? '1 thing' : `${r.short} things`}`;
      return `${n} ${count} ${at}, so there is no number ${where.nth}; ${what.done}`;
    }
    const hits = r.many;
    const ready = hits.slice(0, 2).map((hit) => readyAct(act, hit, all, places));
    const listed = ready.flatMap((a, i) => (a === undefined ? [] : [`${a} for the ${i === 0 ? 'first' : 'second'}`]));
    // The things are named as many as leave room for the acts, which are never cut.
    const nodes = hits.slice(0, 8).map((h) => nodeWords(h.node));
    let shown = nodes.length;
    const head = (): string => `${n} names ${hits.length} things ${at}${shown === 0 ? '' : ` (${nodes.slice(0, shown).join(', ')}${shown < nodes.length ? ', ...' : ''})`}; ${what.done}. `;
    const fits = (): boolean => `${head()}Say which: ${listed.join(', ')}`.length <= MAX_PROBLEM;
    while (shown > 0 && !fits()) shown--;
    // A target no act is offered for is counted; the numbers nth gives them are said when no act fits.
    const nths = hits.slice(0, 2).map((hit) => nthOf(act, hit, all, places));
    return offering(head(), listed, (k) => (hits.length > k ? `, and ${hits.length - k} more` : ''), SAY_WHICH, nths);
  }

  private async press(name: string, where: Where = {}): Promise<Done> {
    const map = mapScreen(this.presenter.current());
    const chosen = this.choose(map, map.pressables, name, where, { press: name, ...where }, { things: 'it offers', done: 'nothing was pressed', verb: 'can be pressed' });
    // A row named by a cell is given by the cell's whole text and by the row it is in.
    const hitRow = typeof chosen !== 'string' && chosen.hit.first === true ? chosen.hit : undefined;
    const pressed = hitRow === undefined || typeof chosen === 'string' ? said(name, 120) : JSON.stringify(placeWords(chosen.cell ?? name, name));
    const after = `press ${pressed}${hitRow === undefined ? '' : ` (${rowWords(hitRow, hitRow.name)})`}${whereWords(where, typeof chosen !== 'string' ? chosen.shown : undefined)}`;
    const blocked = this.blocked('nothing was pressed');
    if (blocked !== undefined) return { after, problems: [blocked], failed: true };
    if (typeof chosen === 'string') return { after, problems: [chosen], failed: true };
    const hit = chosen.hit;
    if (hit.node.disabled) return { after, problems: [`${said(name, 120)} is disabled; nothing was pressed`], failed: true };
    const behind = this.behind(name, hit.node.key, 'nothing was pressed');
    if (behind !== undefined) return { after, problems: [behind], failed: true };
    const problems: string[] = [];
    const run = this.presenter.event(hit.node.key, hit.event, hit.payload);
    const outcome = await this.untilAnswerOrQuestion(run);
    if (outcome === 'asked') this.pending = run;
    else if (outcome !== undefined && !outcome.ok) {
      // The app refusing the press in its own words is what a person would meet; any other refusal means it was not pressed.
      if (!this.byApp(hit.node.key, outcome)) {
        // A form that refuses to submit shows why at its inputs, as the page does; nothing was sent.
        const why = hit.event === 'submit' ? `${said(name, 120)} did not submit the form: ${refusal(outcome)}, and the screen shows the problems at its inputs; nothing was sent` : `${said(name, 120)} could not be pressed: ${refusal(outcome)}; nothing was done`;
        return { after, problems: [why], failed: true };
      }
      problems.push(`pressing ${said(name, 120)} was refused: ${refusal(outcome)}`);
    }
    // What the app says the press did, as the person is told it.
    if (outcome !== undefined && outcome !== 'asked' && outcome.ok) this.said = doneLine(outcome);
    await this.settleAfter(outcome, after);
    return { after, problems };
  }

  /**
   * The one node of the kinds `kinds` that `name` names on this screen, by
   * its accessible name as a person reads it; or the problem line that says
   * why there is none: no such name, a control of another kind, or several.
   */
  private namedOfKind(name: string, nth: number | undefined, kinds: string[], what: { one: string; none: string; many: string; done: string }): ViewNode | string {
    if (name.length > MAX_ACT_TEXT) return `a control is named in at most ${MAX_ACT_TEXT} characters; ${what.done}`;
    // In the order the screen prints them, which nth counts by.
    const printed: ViewNode[] = [];
    const visit = (n: ViewNode): void => {
      if (n.hidden) return;
      printed.push(n);
      for (const m of inside(n)) visit(m);
    };
    for (const v of this.presenter.current().views) if (v.root !== null) visit(v.root);
    const labelled = printed.filter((n) => n.accessibility.label !== null && n.accessibility.label !== '');
    const of = labelled.filter((n) => kinds.includes(shortControl(n.control))).map((n) => ({ name: n.accessibility.label!, node: n }));
    const hits = byName(of, name);
    if (nth !== undefined && hits.length > 0) return nth <= hits.length ? hits[nth - 1]!.node : `${said(name, 120)} names ${hits.length === 1 ? `1 of the ${what.many}` : `${hits.length} ${what.many}`} on this screen, so there is no number ${nth}; ${what.done}`;
    if (hits.length === 1) return hits[0]!.node;
    if (hits.length > 1) {
      const which = hits.slice(0, 2).map((h, k) => `"nth": ${k + 1} for the ${k === 0 ? 'first' : 'second'}, ${nodeWords(h.node)}`);
      return `${said(name, 120)} names ${hits.length} ${what.many} on this screen; ${what.done}. Say which with nth, counted in the order the look prints them: ${which.join(', ')}${hits.length > 2 ? `, and ${hits.length - 2} more` : ''}`;
    }
    const other = byName(labelled.filter((n) => !kinds.includes(shortControl(n.control))).map((n) => ({ name: n.accessibility.label!, node: n })), name)[0];
    const listed = `the ${what.many} on this screen are: ${namesListed(of)}`;
    if (other !== undefined) return `${said(name, 120)} names ${nodeWords(other.node)}, not ${what.one}; ${what.done}; ${listed}`;
    return `no ${what.none} called ${said(name, 120)} is on this screen; ${what.done}; ${listed}`;
  }

  /**
   * Selects row `row` (from 1) of the list or the table `name` names, as a
   * person's press on the row does: the same event with the row's position,
   * raised only where the page would raise it, on a list or a table that
   * takes a selection.
   */
  private async select(name: string, row: number, nth?: number): Promise<Done> {
    const after = `select row ${row} of ${said(name, 120)}${nth === undefined ? '' : ` number ${nth}`}`;
    const blocked = this.blocked('nothing was selected');
    if (blocked !== undefined) return { after, problems: [blocked], failed: true };
    const found = this.namedOfKind(name, nth, ['list', 'table'], { one: 'a list or a table', none: 'list or table', many: 'lists and tables', done: 'nothing was selected' });
    if (typeof found === 'string') return { after, problems: [found], failed: true };
    const node = found;
    if (node.disabled) return { after, problems: [`${said(name, 120)} is disabled; nothing was selected`], failed: true };
    const table = shortControl(node.control) === 'table';
    // As the page decides it: a list takes a selection when the app handles it; a table also when its selection is bound or multiple.
    const takes = node.events.includes('select') && (node.handled.includes('select') || (table && (node.writable['selected'] === 'bound' || node.props['selection'] === 'multiple')));
    if (!takes) return { after, problems: [`${said(name, 120)} does not take a selection: pressing one of its rows does nothing on the page; nothing was selected`], failed: true };
    const display = isObject(node.display) ? node.display : {};
    const positions = table ? (Array.isArray(display['rows']) ? (display['rows'] as unknown[]) : []).flatMap((r) => (isObject(r) && typeof r['index'] === 'number' && Number.isInteger(r['index']) ? [r['index']] : [])) : (node.slots['item'] ?? []).map((_, i) => i);
    if (row > positions.length) return { after, problems: [`no such row: ${said(name, 120)} shows ${positions.length === 1 ? '1 row' : `${positions.length} rows`} on this screen, so there is no row ${row}; nothing was selected`], failed: true };
    const behind = this.behind(name, node.key, 'nothing was selected');
    if (behind !== undefined) return { after, problems: [behind], failed: true };
    const problems: string[] = [];
    const run = this.presenter.event(node.key, 'select', { index: positions[row - 1]! });
    const outcome = await this.untilAnswerOrQuestion(run);
    if (outcome === 'asked') this.pending = run;
    else if (outcome !== undefined && !outcome.ok) {
      if (!this.byApp(node.key, outcome)) return { after, problems: [`row ${row} of ${said(name, 120)} could not be selected: ${refusal(outcome)}; nothing was done`], failed: true };
      problems.push(`selecting row ${row} of ${said(name, 120)} was refused: ${refusal(outcome)}`);
    }
    if (outcome !== undefined && outcome !== 'asked' && outcome.ok) this.said = doneLine(outcome);
    await this.settleAfter(outcome, after);
    return { after, problems };
  }

  /**
   * Moves item `row` (from 1) of the list `name` names to the list `to`
   * names, or elsewhere in its own list when `to` is left out, as the item's
   * Move menu on the page does: the page's own offer (`listMoveOffer`) says
   * which items have a Move control, which lists their menus name and which
   * lists a person puts in order, and the same event is raised, `move` on
   * the list the item lands in with the list it comes from, the item's id
   * and, for a list a person orders, the place it takes there: row `at`
   * (from 1) after the move, or the first row onto another list when `at`
   * is left out. A move that would leave the item where it stands is never
   * sent.
   */
  private async move(name: string, row: number, to: string | undefined, at: number | undefined, nth?: number): Promise<Done> {
    const after = `move row ${row} of ${said(name, 120)}${nth === undefined ? '' : ` number ${nth}`}${to === undefined ? '' : ` to ${said(to, 120)}`}${at === undefined ? '' : ` at row ${at}`}`;
    const blocked = this.blocked('nothing was moved');
    if (blocked !== undefined) return { after, problems: [blocked], failed: true };
    const found = this.namedOfKind(name, nth, ['list'], { one: 'a list', none: 'list', many: 'lists', done: 'nothing was moved' });
    if (typeof found === 'string') return { after, problems: [found], failed: true };
    const node = found;
    if (node.disabled) return { after, problems: [`${said(name, 120)} is disabled; nothing was moved`], failed: true };
    const behind = this.behind(name, node.key, 'nothing was moved');
    if (behind !== undefined) return { after, problems: [behind], failed: true };
    const offer = listMoveOffer(node);
    if (offer === null) {
      const movers = drawn(this.presenter.current()).filter((n) => !n.hidden && shortControl(n.control) === 'list' && listMoveOffer(n) !== null && n.accessibility.label !== null);
      const instead = movers.length === 0 ? 'no list on this screen lets a person move its items' : `the lists on this screen whose items can be moved are: ${namesListed(movers.map((n) => ({ name: n.accessibility.label! })))}`;
      return { after, problems: [`${said(name, 120)} does not let a person move its items: the page shows no Move control on them; nothing was moved; ${instead}`], failed: true };
    }
    const rows = (node.slots['item'] ?? []).length;
    if (row > rows) return { after, problems: [`no such row: ${said(name, 120)} shows ${rows === 1 ? '1 row' : `${rows} rows`} on this screen, so there is no row ${row}; nothing was moved`], failed: true };
    const item = offer.items.find((it) => it.position === row);
    if (item === undefined) {
      const movable = offer.items.map((it) => it.position);
      const rowsWords = movable.length === 0 ? 'none of its rows can be moved' : `the rows that can be moved are ${movable.slice(0, MAX_NAMES_LISTED).join(', ')}${movable.length > MAX_NAMES_LISTED ? ` and ${movable.length - MAX_NAMES_LISTED} more` : ''}`;
      return { after, problems: [`row ${row} of ${said(name, 120)} has no key of its own, so the page shows no Move control on it; nothing was moved; ${rowsWords}`], failed: true };
    }
    const menuWords = (): string => {
      const words = [...(offer.reorderable && rows > 1 ? [`another row of ${said(name, 120)} (leave out to, and give at)`] : []), ...offer.to.slice(0, MAX_NAMES_LISTED).map((t) => said(MOVE_WORDS.entry(readable(t.label)), 120))];
      return words.length === 0 ? 'nothing' : `${words.join(', ')}${offer.to.length > MAX_NAMES_LISTED ? ` and ${offer.to.length - MAX_NAMES_LISTED} more` : ''}`;
    };
    let target: { list: string; name: string; reorderable: boolean; rows: number };
    if (to === undefined) {
      // Elsewhere in its own list: only a list a person puts in order offers it.
      if (!offer.reorderable) return { after, problems: [`${said(name, 120)} is not a list a person puts in order, so its items stay where the app puts them; name the list it goes to with to; nothing was moved; the Move menu of row ${row} offers: ${menuWords()}`], failed: true };
      if (at === undefined) return { after, problems: [`to put row ${row} elsewhere in ${said(name, 120)}, give at: the row it takes, from 1 to ${rows}; nothing was moved`], failed: true };
      target = { list: node.key, name, reorderable: true, rows: rows - 1 };
    } else {
      const offered = offer.to.map((t) => ({ name: t.label, list: t.list, reorderable: t.reorderable }));
      const hits = byName(offered, to);
      if (hits.length !== 1) {
        const why = hits.length === 0 ? `the Move menu of row ${row} of ${said(name, 120)} names no list ${said(to, 120)}` : `${said(to, 120)} names ${hits.length} lists in the Move menu of row ${row} of ${said(name, 120)}`;
        return { after, problems: [`${why}; nothing was moved; the menu offers: ${menuWords()}`], failed: true };
      }
      const hit = hits[0]!;
      const there = drawn(this.presenter.current()).find((n) => n.key === hit.list);
      target = { list: hit.list, name: hit.name, reorderable: hit.reorderable, rows: (there?.slots['item'] ?? []).length };
    }
    // The place among the items of the list it lands in as they are without it: the row it takes there, less one.
    let index: number | undefined;
    if (!target.reorderable) {
      if (at !== undefined) return { after, problems: [`${said(target.name, 120)} is not a list a person puts in order: an item moved there stands where the app puts it, so a move onto it takes no at; leave out at; nothing was moved`], failed: true };
    } else {
      const most = target.rows + 1;
      if (at !== undefined && at > most) return { after, problems: [`there is no row ${at} for it in ${said(target.name, 120)}: after the move it can take row 1${most > 1 ? ` to ${most}` : ''}; nothing was moved`], failed: true };
      if (to === undefined && at === row) {
        const others = Array.from({ length: most }, (_, i) => i + 1).filter((r) => r !== row);
        return { after, problems: [`row ${row} of ${said(name, 120)} is at row ${row} already, so nothing would move; nothing was moved; it can take row ${others.length > 1 ? `${others.slice(0, -1).join(', ')} or ${others[others.length - 1]}` : others[0]}`], failed: true };
      }
      index = (at ?? 1) - 1;
    }
    const problems: string[] = [];
    const run = this.presenter.event(target.list, 'move', index === undefined ? { from: node.key, id: item.id } : { from: node.key, id: item.id, index });
    const outcome = await this.untilAnswerOrQuestion(run);
    if (outcome === 'asked') this.pending = run;
    else if (outcome !== undefined && !outcome.ok) {
      if (!this.byApp(target.list, outcome)) return { after, problems: [`row ${row} of ${said(name, 120)} could not be moved: ${refusal(outcome)}; nothing was done`], failed: true };
      problems.push(`moving row ${row} of ${said(name, 120)} ${to === undefined ? `to row ${at}` : `to ${said(target.name, 120)}`} was refused: ${refusal(outcome)}`);
    }
    if (outcome !== undefined && outcome !== 'asked' && outcome.ok) this.said = doneLine(outcome);
    await this.settleAfter(outcome, after);
    return { after, problems };
  }

  /**
   * Presses on the canvas a plan names, as a person's pointer does: at the
   * middle of each cell, pressed and released, or pressed at the first and
   * dragged through the others. Each event goes through the presenter as the
   * page sends it, with the id of the shape under the pointer, one after the
   * other once the one before has been answered.
   */
  private async paint(plan: PaintPlan): Promise<Done> {
    const named = plan.cells.slice(0, MAX_CELLS_NAMED).map(([c, r]) => `[${c}, ${r}]`).join(', ');
    const more = plan.cells.length - Math.min(plan.cells.length, MAX_CELLS_NAMED);
    const after = `paint ${plan.cells.length === 1 ? '1 cell' : `${plan.cells.length} cells`} of a grid of ${plan.columns} by ${plan.rows} on ${said(plan.name, 120)}${plan.nth === undefined ? '' : ` number ${plan.nth}`}${plan.drag ? ' in one drag' : ''}: ${named}${more > 0 ? ` and ${more} more` : ''}`;
    const blocked = this.blocked('nothing was painted');
    if (blocked !== undefined) return { after, problems: [blocked], failed: true };
    const found = this.namedOfKind(plan.name, plan.nth, ['canvas'], { one: 'a canvas', none: 'canvas', many: 'canvases', done: 'nothing was painted' });
    if (typeof found === 'string') return { after, problems: [found], failed: true };
    const key = found.key;
    if (found.disabled) return { after, problems: [`${said(plan.name, 120)} is disabled; nothing was painted`], failed: true };
    // As the page decides it: a canvas that the app takes no pointer on is a picture.
    if (!found.events.includes('pointer') || !found.handled.includes('pointer')) return { after, problems: [`this canvas cannot be painted on: the app takes no pointer on ${said(plan.name, 120)}, so the page shows it as a picture; nothing was painted`], failed: true };
    const behind = this.behind(plan.name, key, 'nothing was painted');
    if (behind !== undefined) return { after, problems: [behind], failed: true };
    const at = plan.cells.map(([c, r]) => ({ x: Number(((c + 0.5) / plan.columns).toFixed(4)), y: Number(((r + 0.5) / plan.rows).toFixed(4)) }));
    const events: { phase: 'down' | 'move' | 'up'; x: number; y: number }[] = plan.drag
      ? [{ phase: 'down', ...at[0]! }, ...at.slice(1).map((p) => ({ phase: 'move' as const, ...p })), { phase: 'up', ...at[at.length - 1]! }]
      : at.flatMap((p) => [{ phase: 'down' as const, ...p }, { phase: 'up' as const, ...p }]);
    const problems: string[] = [];
    let last: SessionResult | 'asked' | undefined;
    for (const [k, e] of events.entries()) {
      // The canvas as it is now: its scene follows what the events before did.
      const node = drawn(this.presenter.current()).find((n) => n.key === key);
      const left = `${events.length - k} of the ${events.length} pointer events were not sent`;
      if (node === undefined || node.disabled) {
        problems.push(`${said(plan.name, 120)} is ${node === undefined ? 'no longer on the screen' : 'disabled now'}; ${left}`);
        break;
      }
      const scene = Array.isArray(node.props['scene']) ? (node.props['scene'] as unknown[]) : [];
      const a = typeof node.props['aspect'] === 'number' && node.props['aspect'] >= 0.1 && node.props['aspect'] <= 10 ? node.props['aspect'] : 1;
      const run = this.presenter.event(key, 'pointer', { phase: e.phase, x: e.x, y: e.y, target: hitTest(scene, e.x, e.y, a, undefined, node.props['symbols']) });
      last = await this.untilAnswerOrQuestion(run);
      if (last === 'asked') {
        this.pending = run;
        if (k < events.length - 1) problems.push(`a question is waiting for an answer; ${events.length - k - 1} of the ${events.length} pointer events were not sent`);
        break;
      }
      if (last === undefined) {
        if (k < events.length - 1) problems.push(`the app had not answered a pointer event within its share of time; ${events.length - k - 1} of the ${events.length} pointer events were not sent`);
        break;
      }
      if (!last.ok) {
        if (!this.byApp(key, last)) return { after, problems: [...problems, `${said(plan.name, 120)} could not be painted on: ${refusal(last)}; ${left}`], failed: true };
        if (!problems.some((p) => p.startsWith('painting on '))) problems.push(`painting on ${said(plan.name, 120)} was refused: ${refusal(last)}`);
      } else {
        const line = doneLine(last);
        if (line !== undefined) this.said = line;
      }
    }
    await this.settleAfter(last, after);
    return { after, problems };
  }

  /** The event's answer, `'asked'` once it waits for a question at a control, or undefined when neither came within the share of time. */
  private async untilAnswerOrQuestion(run: Promise<SessionResult>): Promise<SessionResult | 'asked' | undefined> {
    let off: (() => void) | undefined;
    const asked = new Promise<'asked'>((resolve) => {
      const check = (s: ResolvedSurface): void => {
        if (s.questions.some((q) => q.kind === 'event')) resolve('asked');
      };
      off = this.presenter.subscribe(check);
      check(this.presenter.current());
    });
    try {
      const r = await this.deadline.within(Promise.race([run, asked]), this.share);
      return r.done ? r.value : undefined;
    } finally {
      off?.();
    }
  }

  private async set(name: string, value: unknown, where: Where = {}): Promise<Done> {
    let after = `set ${said(name, 120)}${whereWords(where)} to ${valueWords(value)}`;
    let json: string | undefined;
    try {
      json = JSON.stringify(value);
    } catch {
      json = undefined;
    }
    if (json === undefined || json.length > MAX_VALUE_JSON) return { after, problems: [`the value must be JSON data of at most ${MAX_VALUE_JSON} characters; nothing was written`], failed: true };
    const map = mapScreen(this.presenter.current());
    const chosen = this.choose(map, map.writables, name, where, { set: name, value, ...where }, { things: 'the inputs are', done: 'nothing was written', verb: 'is an input' });
    if (typeof chosen !== 'string' && chosen.shown !== undefined) after = `set ${said(name, 120)}${whereWords(where, chosen.shown)} to ${valueWords(value)}`;
    const blocked = this.blocked('nothing was written');
    if (blocked !== undefined) return { after, problems: [blocked], failed: true };
    if (typeof chosen === 'string') return { after, problems: [chosen], failed: true };
    const hit = chosen.hit;
    if (hit.node.disabled) return { after, problems: [`${said(name, 120)} is disabled; nothing was written`], failed: true };
    const behind = this.behind(name, hit.node.key, 'nothing was written');
    if (behind !== undefined) return { after, problems: [behind], failed: true };
    const taken = valueFor(hit.node, JSON.parse(json) as unknown);
    if (!taken.ok) return { after, problems: [`${said(name, 120)} did not take the value: ${taken.problem}; nothing was written`], failed: true };
    // A copy of plain data, in the form the control takes. The person worked on the input: the page shows its problems from now on,
    // except a slider's, which the page shows only for the app's own error or once its form tried to submit.
    if (shortControl(hit.node.control) !== 'slider') {
      const touch = this.touched.get(hit.node.key) ?? { sent: new Set<string>() };
      if (touch.sent.size > 50) touch.sent.clear();
      touch.sent.add(valueKey(taken.value));
      if (this.touched.size < this.bounds.touched || this.touched.has(hit.node.key)) this.touched.set(hit.node.key, touch);
    }
    const run = this.presenter.input(hit.node.key, 'value', taken.value);
    const outcome = await this.untilAnswerOrQuestion(run);
    const problems: string[] = [];
    if (outcome === 'asked') this.pending = run;
    else if (outcome !== undefined && !outcome.ok) {
      // A value the app refuses in its own words was written as a person would write it; one the input does not take was not.
      if (!this.byApp(hit.node.key, outcome)) return { after, problems: [`${said(name, 120)} did not take the value: ${refusal(outcome)}; nothing was written`], failed: true };
      problems.push(`setting ${said(name, 120)} to ${valueWords(value)} was refused: ${refusal(outcome)}`);
    }
    await this.settleAfter(outcome, after);
    return { after, problems };
  }

  /** The line about the wakes still pending, for the screen after a wait. */
  private wakes: string | undefined;
  /** Set when the person answered no to a confirmation, for the line that says so on the screen it led to. */
  private declined = false;
  /** What the app said the last act did (`said: "..."`), for the first line of the screen it led to. */
  private said: string | undefined;
  /** The lines about texts of a canvas under later shapes, each given once while it holds. */
  private readonly covered = new CoveredTexts();
  /** The lines about names of the design's tokens that controls give and the design lacks, each once for a control and its names. */
  private readonly missing = new MissingTokens();

  /** The wakes the app has set that are still pending, in one line: the next `MAX_WAKES_LISTED` by their moment, and how many more. */
  private pendingWakes(): string {
    let list: { key: string; at: string }[] = [];
    try {
      list = (this.people.host.providers.reference.scheduler?.pending() ?? []).map((w) => ({ key: String(w.key), at: String(w.at) }));
    } catch {
      list = [];
    }
    if (list.length === 0) return 'wakes pending: none';
    const next = [...list].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.key < b.key ? -1 : a.key > b.key ? 1 : 0)).slice(0, MAX_WAKES_LISTED);
    const more = list.length - next.length;
    return fitLine(`wakes pending: ${next.map((w) => `${said(w.key, 40)} at ${token(w.at, 40)}`).join(', ')}${more > 0 ? `, and ${more} more` : ''}`, MAX_PERMISSION_LINE);
  }

  /** All the waits of the look so far, in ms. */
  private waited = 0;
  /** Timers that would have fallen due during the waits, suspended because nobody was at a screen. */
  skipped = 0;

  /** Whether the app holds a permission to run unattended: a grant on a capability with the background trait. */
  private unattended(): boolean {
    for (const app of this.people.apps()) {
      try {
        if (app.grants().some((v) => v.status === 'held' && v.request?.traits.background === true)) return true;
      } catch {
        // Another session says it.
      }
    }
    return false;
  }

  /** Waits until every session of the app has come to rest, at most a share of the time limit. */
  private async idle(): Promise<void> {
    await this.deadline.within(Promise.all(this.people.apps().map((a) => a.settled())), this.share);
  }

  /**
   * Moves the clock forward by an ISO 8601 duration, with nobody at a
   * screen, and lets what falls due in between happen in order; then the
   * person looking is back, and their screen is read.
   */
  private async wait(duration: unknown): Promise<Done> {
    const clock = this.people.clock;
    const shape = 'wait must be an ISO 8601 duration such as PT2H, P1D or P1W';
    if (typeof duration !== 'string' || duration.length > 64) return { after: `the act ${actWords({ wait: duration })}`, problems: [`${shape}; the act was skipped`], failed: true };
    const after = `wait ${clean(duration, 64)}`;
    const ms = durationFrom(duration, clock.now());
    if (!Number.isFinite(ms) || ms <= 0) return { after, problems: [`${shape}, longer than nothing; the act was skipped`], failed: true };
    if (ms > MAX_WAIT_MS) return { after, problems: ['one wait is at most 366 days; the act was skipped'], failed: true };
    if (this.waited + ms > MAX_WAITS_MS) return { after, problems: [`the waits of a look are at most 5 years together, and ${Math.floor((MAX_WAITS_MS - this.waited) / DAY_MS)} days of them are left; the act was skipped`], failed: true };
    const from = clock.time;
    const target = from + ms;
    // Nobody is at a screen while the clock moves: what runs only while someone has the app open waits, as on the reference host.
    const set = [...clock.things()].filter(([, due]) => due <= target).map(([id]) => id);
    const viewers = [...this.people.viewers.values()];
    const problems: string[] = [];
    const surface = async (v: Viewer, open: boolean): Promise<void> => {
      try {
        await this.deadline.race(open ? v.app.open('visual') : v.app.close('visual'));
      } catch (e) {
        if (e instanceof TimeUp) throw e;
        problems.push(`the screen of ${personName(v.person)} could not be ${open ? 'opened again' : 'closed'} for the wait: ${fitted(messageOf(e), 300)}`);
      }
    };
    for (const v of viewers) await surface(v, false);
    await this.idle();
    const left = clock.things();
    // With a permission to run unattended, the app's own schedules stand in for those of someone's open screen.
    if (!this.unattended()) this.skipped += set.filter((id) => !left.has(id)).length;
    let came = 0;
    let more = false;
    try {
      for (let step = 0; clock.time < target && step < MAX_WAIT_STEPS; step++) {
        const next = clock.nextThing();
        const due = next !== undefined && next <= target ? next : undefined;
        if (due !== undefined && due <= clock.time && came >= MAX_DUE_PER_WAIT) {
          more = true;
          break;
        }
        // At most a day at a time, so that the time limit is looked at between steps.
        clock.moveTo(Math.max(clock.time, Math.min(due ?? target, clock.time + DAY_MS)));
        await this.idle();
        if (due !== undefined && clock.time >= due) {
          came += clock.fireDue(MAX_DUE_PER_WAIT - came);
          await this.idle();
        }
      }
      const next = clock.nextThing();
      if (!more && next !== undefined && next <= clock.time && came >= MAX_DUE_PER_WAIT) more = true;
    } catch (e) {
      if (e instanceof TimeUp) this.notes.add(`the time limit came during the ${after}; the clock had got to ${clock.now()}`);
      throw e;
    }
    this.waited += clock.time - from;
    if (more) this.notes.add(`during the ${after}, ${came} things fell due, the most one wait lets come; more were due, so the clock stopped at ${clock.now()}`);
    // The person is back at the screen, which shows the clock's time: each session's env is brought up to it at once, not at its next minute.
    for (const v of viewers) await surface(v, true);
    this.people.refresh();
    await this.idle();
    const words = `${after}, to ${clock.now()}`;
    await this.settle(words);
    this.wakes = this.pendingWakes();
    return { after: words, problems };
  }

  /** Goes on as another of the look's people: the acts after it are read on their screen. */
  private async as(id: unknown): Promise<Done> {
    const list = this.people.list;
    const ids = (): string => `${list.slice(0, MAX_NAMES_LISTED).map((p) => token(p.id, 64)).join(', ')}${list.length > MAX_NAMES_LISTED ? ` and ${list.length - MAX_NAMES_LISTED} more` : ''}`;
    if (typeof id !== 'string' || id === '' || id.length > MAX_ACT_TEXT) return { after: `the act ${actWords({ as: id })}`, problems: [`as must be the id of one of the look's people, at most ${MAX_ACT_TEXT} characters; the act was skipped`], failed: true };
    const after = `as ${said(id, 120)}`;
    // Going on as the person already looking changes nothing and is not wrong: the walk goes on.
    if (!this.people.given && id !== list[0]!.id) {
      const o = list[0]!;
      return { after, problems: [`this look has one person, its owner ${token(o.id, 64)} ${said(o.name, 80)}, so there is nobody else to look as; to look as someone else, give the look its people, the owner first: people: [{ id, name, roles }], such as people: [{ "id": "olu", "name": "Olu" }, { "id": "ana", "name": "Ana", "roles": [] }]`], failed: true };
    }
    const p = list.find((x) => x.id === id);
    if (p === undefined) return { after, problems: [`${said(id, 120)} is not one of the people of this look, who are: ${ids()}; the act was skipped`], failed: true };
    const who = personOf(p, this.people.declared);
    const words = `as ${token(who.id, 68)} ${said(who.name, 84)}, ${personWords(who)}`;
    let v = this.people.viewers.get(p.id);
    if (v === undefined) {
      if (this.people.viewers.size >= MAX_VIEWERS) return { after, problems: [`a look opens the screens of at most ${MAX_VIEWERS} people, and these are open: ${[...this.people.viewers.keys()].map((k) => token(k, 64)).join(', ')}; the act was skipped`], failed: true };
      const opened = await this.people.open(p);
      if (typeof opened === 'string') return { after: words, problems: [`the app did not open for ${personName(p)}: ${opened}`], failed: true };
      v = opened;
    }
    this.viewer = v;
    this.people.looking(v.person.id);
    await this.settle(words);
    return { after: words, problems: [] };
  }

  private async back(): Promise<Done> {
    const blocked = this.blocked('nothing was done');
    if (blocked !== undefined) return { after: 'back', problems: [blocked], failed: true };
    const r = await this.deadline.race(this.presenter.back());
    await this.settle('back');
    return { after: 'back', problems: r.ok ? [] : [`there was no going back: ${refusal(r)}`], failed: !r.ok };
  }

  private async answer(yes: boolean): Promise<Done> {
    const after = `answer ${yes ? 'yes' : 'no'}`;
    const questions = this.presenter.current().questions;
    const q = questions.find((x) => x.kind === 'event') ?? questions[0];
    // An answer with no question waiting is passed over and the walk goes on: the screen is as the acts before it left it.
    if (q === undefined) return { after, problems: ['no question is waiting for an answer'] };
    const r = await this.deadline.race(this.presenter.answer(q.id, yes));
    const problems = r.ok ? [] : [`the answer was refused: ${refusal(r)}`];
    const pending = this.pending;
    this.pending = undefined;
    if (r.ok && pending !== undefined) {
      const done = await this.deadline.within(pending, this.share);
      // A confirmation the person declined is what they meant to do, as the page takes it: a plain line, not a problem.
      if (done.done && !done.value.ok && !yes && done.value.error.code === DECLINED) this.declined = true;
      else if (done.done && !done.value.ok) problems.push(`the act that asked was refused: ${refusal(done.value)}`);
      // The act the answer let go on said what it did.
      else if (done.done && done.value.ok) this.said = doneLine(done.value);
    }
    await this.settle(after);
    // The app refusing what the answer let go on is the app's own doing; an answer the screen did not take ends the walk.
    return { after, problems, failed: !r.ok };
  }
}
