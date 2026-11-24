/**
 * Everything a look returns is inside one budget of characters. The result
 * as one text (`lookLines`, joined by `lookText`) is at most `maxChars`
 * long, and the result itself is bounded the same way, since a caller may
 * print its fields: at most `MAX_DIAGNOSTICS` diagnostics, each message cut
 * at `MAX_DIAGNOSTIC_MESSAGE` characters, each request of what was asked cut
 * at `MAX_ASKED_TEXT` characters and all of them at a third of the budget,
 * and the notes at a quarter. What is cut is marked `[cut]`, and a note
 * says what was left out. Every string is cleaned for a terminal as it is
 * put into the result.
 */
import { clean, cleanLine } from './look-clean.ts';
import type { LookResult, LookScreen } from './look.ts';

/** Roles named for a person, at most, and the longest name of one; the rest are counted. */
export const MAX_ROLES_NAMED = 5;
export const MAX_ROLE_NAME = 40;
/** The longest id and name of the person looking, as the text gives them. */
export const MAX_PERSON_ID = 64;
export const MAX_PERSON_NAME = 80;
/** The longest id, version and name of the app, as the text gives them: the app line is at most 300 characters. */
export const MAX_APP_ID = 120;
export const MAX_APP_VERSION = 40;
export const MAX_APP_NAME = 120;
/** The longest moment of the clock line. */
export const MAX_CLOCK = 64;
/** The longest reason the app did not open. */
export const MAX_FAILURE = 1000;

/** A value as one cleaned line of at most `max` characters, marked `[cut]` when it was cut. */
export function cutLine(value: unknown, max: number): string {
  return cut(clean(value, Math.max(max, 4000)), max);
}

/** Whose screen this is, in words: the owner or a member, and the roles they hold (at most `MAX_ROLES_NAMED`, then how many more). */
export function personWords(p: NonNullable<LookResult['person']>): string {
  const beyond = typeof p.rolesBeyond === 'number' && Number.isSafeInteger(p.rolesBeyond) && p.rolesBeyond > 0 ? p.rolesBeyond : 0;
  const roles = p.roles.length === 0 ? '' : `${p.roles.join(', ')}${beyond > 0 ? ` and ${beyond} more` : ''}`;
  if (p.owner && p.everyRole) return `the owner, who holds every role${roles === '' ? '' : `: ${roles}`}`;
  return `${p.owner ? 'the owner' : 'a member'} ${roles === '' ? 'with no roles' : `with the roles ${roles}`}`;
}

/** Who is looking, as the result gives it: the id, the name and each role cut, at most `MAX_ROLES_NAMED` roles and a count of the rest. */
export function boundedPerson(p: { id: unknown; name: unknown; owner: unknown; roles: unknown; everyRole: unknown; rolesBeyond?: unknown }): NonNullable<LookResult['person']> {
  const all = Array.isArray(p.roles) ? p.roles : [];
  const given = typeof p.rolesBeyond === 'number' && Number.isSafeInteger(p.rolesBeyond) && p.rolesBeyond > 0 ? p.rolesBeyond : 0;
  const beyond = Math.min(Number.MAX_SAFE_INTEGER, given + Math.max(0, all.length - MAX_ROLES_NAMED));
  return {
    id: cutLine(p.id, MAX_PERSON_ID),
    name: cutLine(p.name, MAX_PERSON_NAME),
    owner: p.owner === true,
    roles: all.slice(0, MAX_ROLES_NAMED).map((x) => cutLine(x, MAX_ROLE_NAME)),
    everyRole: p.everyRole === true,
    ...(beyond > 0 ? { rolesBeyond: beyond } : {}),
  };
}

export const MAX_DIAGNOSTICS = 50;
/** Warnings of the checks listed, at most. */
export const MAX_WARNINGS = 20;
export const MAX_DIAGNOSTIC_MESSAGE = 500;
export const MAX_ASKED_TEXT = 600;
export const MAX_NOTE = 600;
export const MAX_PROBLEM = 500;
/** Stored entries listed under keeps, at most. */
export const MAX_KEEPS = 30;
/** The largest count of acts not tried a result gives: a look does at most 40 acts. */
const MAX_ACTS_NOT_TRIED = 40;
/** The smallest budget a look takes, in characters. */
export const MIN_MAX_CHARS = 2000;

const MARK = ' [cut]';
/** Room kept for the note that says what was left out. */
const RESERVE = 300;

/** `text` at most `max` characters long, marked `[cut]` when it was cut. */
export function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  let kept = text.slice(0, Math.max(0, max - MARK.length));
  if (/[\uD800-\uDBFF]$/.test(kept)) kept = kept.slice(0, -1);
  return kept + MARK;
}

/** A text of several lines, each cleaned, with its indentation kept. */
function lines(text: string): string[] {
  return text === '' ? [] : text.split(/\r\n|\n|\r/).map((l) => cleanLine(l));
}

/** One line from any value: cleaned, with every line end turned into a space. */
function one(value: unknown, max = 4000): string {
  return clean(value, max);
}

function record(d: unknown): Record<string, unknown> {
  return d !== null && typeof d === 'object' ? (d as Record<string, unknown>) : {};
}

function text(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

export function diagnosticLine(d: unknown): string {
  const r = record(d);
  const at = text(r['pointer']) === '' ? '(the document)' : text(r['pointer']);
  return one(`${text(r['severity']) || 'error'} ${text(r['code'])} at ${at}: ${text(r['message'])}`);
}

/** How many warnings the checks gave, in words. */
function warningWords(n: number): string {
  return n === 0 ? 'no warnings' : n === 1 ? '1 warning' : `${n} warnings`;
}

function headLines(r: LookResult): string[] {
  const out: string[] = [];
  if (r.app !== undefined) out.push(one(`app ${text(r.app.id)} ${text(r.app.version)} "${text(r.app.name)}"`));
  if (r.checks !== undefined) out.push(`checks: passed, ${warningWords(r.checks.warnings)}`);
  if (!r.ok) out.push(one(`not opened: ${r.failure ?? 'the definition does not pass its checks'}`));
  if (r.person !== undefined) out.push(one(`looking as: ${text(r.person.id)} "${text(r.person.name)}", ${personWords(r.person)}`));
  if (r.clock !== undefined) out.push(one(`clock: ${text(r.clock)}, moved only by a wait act`));
  return out;
}

function diagnosticLines(r: LookResult): string[] {
  const list = !r.ok && Array.isArray(r.diagnostics) ? r.diagnostics : [];
  return list.length === 0 ? [] : ['diagnostics:', ...list.map((d) => `  ${diagnosticLine(d)}`)];
}

function warningLines(r: LookResult): string[] {
  const list = Array.isArray(r.warnings) ? r.warnings : [];
  return list.length === 0 ? [] : ['warnings:', ...list.map((d) => `  ${diagnosticLine(d)}`)];
}

function askedLines(a: LookResult['asked'][number]): string[] {
  return [`  ${one(a.key, 400)} (${a.required ? 'required' : 'optional'}): ${one(a.answer, 40)}`, ...lines(text(a.text)).map((l) => `    ${l}`)];
}

/** What was asked; for a look that did not open and lists nothing, no line, since what the app would ask may not be known. */
function allAskedLines(r: LookResult): string[] {
  if (r.asked.length === 0) return r.ok ? ['asked: nothing'] : [];
  return ['asked:', ...r.asked.flatMap(askedLines)];
}

function sectionLines(r: LookResult): string[] {
  if (!r.ok) return [];
  const beyond = typeof r.sectionsBeyond === 'number' && Number.isSafeInteger(r.sectionsBeyond) && r.sectionsBeyond > 0 ? r.sectionsBeyond : 0;
  const listed = r.sections.map((s) => `${text(s.id)} "${text(s.label)}"`).join(', ');
  const words = r.sections.length === 0 ? (beyond === 0 ? 'none' : `${beyond} not listed`) : `${listed}${beyond > 0 ? ` and ${beyond} more` : ''}`;
  return [one(`sections: ${words}`, Number.MAX_SAFE_INTEGER)];
}

/** What an entry the app keeps is, in plain words. */
export function keptWords(k: NonNullable<LookResult['keeps']>[number]): string {
  switch (k.scope) {
    case 'shared':
      return `one ${k.list ? 'list' : 'value'} for everyone`;
    case 'device':
      return 'each person has their own on each device';
    case 'session':
      return 'kept for the session only, gone when it ends';
    default:
      return 'each person has their own';
  }
}

function keepsLines(r: LookResult): string[] {
  const list = Array.isArray(r.keeps) ? r.keeps : [];
  const beyond = typeof r.keepsBeyond === 'number' && r.keepsBeyond > 0 ? r.keepsBeyond : 0;
  if (list.length === 0 && beyond === 0) return [];
  return ['keeps:', ...list.map((k) => `  ${one(k.name, 200)}: ${keptWords(k)}`), ...(beyond > 0 ? [`  and ${beyond} more`] : [])];
}

/** A line of a screen's text, kept from reading as one of the look's problem lines. */
function screenLine(l: string): string {
  return l.startsWith('problem:') ? `  | ${l}` : `  ${l}`;
}

function screenLines(s: LookScreen, i: number): string[] {
  return [one(`screen ${i + 1}: ${text(s.after)}`), ...lines(text(s.text)).map(screenLine), ...s.problems.map((p) => `  problem: ${one(p)}`)];
}

function noteLines(r: LookResult): string[] {
  return r.notes.length === 0 ? [] : ['notes:', ...r.notes.map((n) => `  - ${one(n)}`)];
}

/**
 * The result as lines: the app, why it did not open and the diagnostics,
 * what was asked, the sections, each screen with its problem lines, the
 * notes. Every line is the look's own: a value from the definition or the
 * sample is cleaned to one line, or, for a screen's text and a request's
 * words, put under an indentation of its own.
 */
export function lookLines(r: LookResult): string[] {
  return [...headLines(r), ...diagnosticLines(r), ...warningLines(r), ...allAskedLines(r), ...sectionLines(r), ...keepsLines(r), ...r.screens.flatMap((s, i) => screenLines(s, i)), ...noteLines(r)];
}

/** The line a screen's tree is given as when only the last screen is printed whole. */
export const NOT_PRINTED = '(not printed: with show "last", only the last screen is printed whole)';

/**
 * A screen that is not the last, as it is given when only the last is
 * printed whole: what led to it, its questions, its problem lines, and one
 * line in place of its tree. A question is a line of the presenter's own,
 * the only one of a screen's text that starts with `question `.
 */
export function unprinted(s: LookScreen): LookScreen {
  const questions = text(s.text).split('\n').filter((l) => l.startsWith('question '));
  return { after: s.after, text: [NOT_PRINTED, ...questions].join('\n'), problems: s.problems };
}

/** The result with every screen but the last given as `unprinted` does. */
function lastOnly(r: LookResult): LookResult {
  if (!Array.isArray(r.screens)) return r;
  return { ...r, screens: r.screens.map((s, i) => (i < r.screens.length - 1 ? unprinted(s) : s)) };
}

/** The characters `list` takes in the text: each line and its line end. */
function size(list: string[]): number {
  let n = 0;
  for (const l of list) n += l.length + 1;
  return n;
}

/** The result with every field cleaned and bounded on its own, and the notes for what was cut (`own`), kept apart from the look's. */
function normalized(r: LookResult, maxChars: number): { r: LookResult; own: string[] } {
  const given = (Array.isArray(r.notes) ? r.notes : []).map((n) => cut(one(n), MAX_NOTE));
  const own: string[] = [];
  const notes = {
    includes: (n: string): boolean => given.includes(n) || own.includes(n),
    push: (n: string): void => void own.push(n),
  };
  const out: LookResult = { ok: r.ok === true, asked: [], sections: [], screens: [], notes: given };
  if (r.app !== undefined) out.app = { id: cutLine(r.app.id, MAX_APP_ID), name: cutLine(r.app.name, MAX_APP_NAME), version: cutLine(r.app.version, MAX_APP_VERSION) };
  if (r.failure !== undefined) out.failure = cutLine(r.failure, MAX_FAILURE);
  if (r.checks !== null && typeof r.checks === 'object') {
    const n = r.checks.warnings;
    out.checks = { warnings: typeof n === 'number' && Number.isSafeInteger(n) && n > 0 ? n : 0 };
  }
  if (r.clock !== undefined) out.clock = cutLine(r.clock, MAX_CLOCK);
  if (r.person !== undefined) out.person = boundedPerson(r.person);
  if (Array.isArray(r.diagnostics)) {
    out.diagnostics = r.diagnostics.slice(0, MAX_DIAGNOSTICS).map((d) => {
      const x = record(d);
      return { severity: one(x['severity'], 16), code: one(x['code'], 120), pointer: cut(one(x['pointer']), 300), message: cut(one(x['message']), MAX_DIAGNOSTIC_MESSAGE) };
    });
    if (r.diagnostics.length > MAX_DIAGNOSTICS) {
      const note = `the checks gave ${r.diagnostics.length} diagnostics; the first ${MAX_DIAGNOSTICS} are listed and ${r.diagnostics.length - MAX_DIAGNOSTICS} more are not`;
      if (!notes.includes(note)) notes.push(note);
    }
  }
  if (Array.isArray(r.warnings)) {
    out.warnings = r.warnings.slice(0, MAX_WARNINGS).map((d) => {
      const x = record(d);
      return { severity: one(x['severity'], 16), code: one(x['code'], 120), pointer: cut(one(x['pointer']), 300), message: cut(one(x['message']), MAX_DIAGNOSTIC_MESSAGE) };
    });
  }
  const askedShare = Math.floor(maxChars / 3);
  let used = 0;
  let left = 0;
  for (const a of Array.isArray(r.asked) ? r.asked : []) {
    const item = { key: cutLine(a.key, 200), required: a.required === true, text: lines(cut(text(a.text), MAX_ASKED_TEXT)).join('\n'), answer: a.answer };
    let n = size(askedLines(item));
    // The first request is always listed, without its words when they do not fit, so that `asked: nothing` is never said of an app that asks.
    if (out.asked.length === 0 && n > askedShare) {
      item.text = '';
      n = size(askedLines(item));
    }
    if (left > 0 || used + n > askedShare) {
      left++;
      continue;
    }
    used += n;
    out.asked.push(item);
  }
  if (left > 0) {
    const note = `${left} more requests of the app are not listed under asked, to keep what was asked within a third of maxChars`;
    if (!notes.includes(note)) notes.push(note);
  }
  out.sections = (Array.isArray(r.sections) ? r.sections : []).map((s) => ({ id: cutLine(s.id, 200), label: cutLine(s.label, 200) }));
  if (typeof r.sectionsBeyond === 'number' && Number.isSafeInteger(r.sectionsBeyond) && r.sectionsBeyond > 0) out.sectionsBeyond = r.sectionsBeyond;
  if (Array.isArray(r.keeps)) {
    const scopes = ['shared', 'user', 'device', 'session'] as const;
    out.keeps = r.keeps.slice(0, MAX_KEEPS).map((k) => ({ name: one(k.name, 200), scope: scopes.find((x) => x === k.scope) ?? 'user', list: k.list === true }));
    const beyond = (typeof r.keepsBeyond === 'number' && Number.isSafeInteger(r.keepsBeyond) && r.keepsBeyond > 0 ? r.keepsBeyond : 0) + Math.max(0, r.keeps.length - MAX_KEEPS);
    if (beyond > 0) out.keepsBeyond = beyond;
  }
  if (typeof r.actsNotTried === 'number' && Number.isSafeInteger(r.actsNotTried) && r.actsNotTried > 0) out.actsNotTried = Math.min(r.actsNotTried, MAX_ACTS_NOT_TRIED);
  out.screens = (Array.isArray(r.screens) ? r.screens : []).map((s) => ({
    after: one(s.after, 300),
    text: lines(text(s.text)).join('\n'),
    problems: (Array.isArray(s.problems) ? s.problems : []).map((p) => cut(one(p), MAX_PROBLEM)),
  }));
  return { r: out, own };
}

/**
 * The result within `maxChars`: `lookLines(result)` joined with line ends
 * is at most that long. When it would be longer, what comes last is left
 * out first: screens after the one that reaches the budget, then the rest
 * of that screen's text and its problem lines; the notes keep at most a
 * quarter of the budget and the diagnostics what is left. One note says
 * what was left out.
 */
export function fitResult(result: LookResult, maxChars: number, show: 'all' | 'last' = 'all'): LookResult {
  const { r, own } = normalized(show === 'last' ? lastOnly(result) : result, maxChars);
  if (size(lookLines({ ...r, notes: [...r.notes, ...own] })) <= maxChars) {
    r.notes.push(...own);
    return r;
  }
  const gone: string[] = [];
  const count = (n: number, one: string, many: string): void => {
    if (n > 0) gone.push(`${n} ${n === 1 ? one : many}`);
  };
  // The notes keep at most a quarter of the budget, the notes about what was cut first.
  const ownSize = size(own.map((n) => `  - ${n}`));
  const noteShare = Math.floor(maxChars / 4) - RESERVE - ownSize;
  if (size(noteLines(r)) > noteShare) {
    const kept: string[] = [];
    for (const n of r.notes) {
      if (size(noteLines({ ...r, notes: [...kept, n] })) > noteShare) break;
      kept.push(n);
    }
    count(r.notes.length - kept.length, 'note', 'notes');
    r.notes = kept;
  }
  r.notes.push(...own);
  let room = maxChars - RESERVE - size(headLines(r)) - size(allAskedLines(r)) - size(noteLines(r)) - (r.notes.length === 0 ? size(['notes:']) : 0);
  if (Array.isArray(r.warnings) && r.warnings.length > 0) {
    const kept: NonNullable<LookResult['warnings']> = [];
    let n = size(['warnings:']);
    for (const d of r.warnings) {
      const l = size([`  ${diagnosticLine(d)}`]);
      if (n + l > room) break;
      n += l;
      kept.push(d);
    }
    count(r.warnings.length - kept.length, 'warning', 'warnings');
    r.warnings = kept;
    room -= kept.length === 0 ? 0 : n;
  }
  if (Array.isArray(r.diagnostics) && r.diagnostics.length > 0) {
    const kept: unknown[] = [];
    let n = size(['diagnostics:']);
    for (const d of r.diagnostics) {
      const l = size([`  ${diagnosticLine(d)}`]);
      if (n + l > room) break;
      n += l;
      kept.push(d);
    }
    count(r.diagnostics.length - kept.length, 'diagnostic', 'diagnostics');
    r.diagnostics = kept;
    room -= kept.length === 0 ? 0 : n;
  }
  if (r.ok && size(sectionLines(r)) > room) {
    const all = r.sections;
    r.sections = [];
    for (const s of all) {
      if (size(sectionLines({ ...r, sections: [...r.sections, s] })) > room) break;
      r.sections.push(s);
    }
    count(all.length - r.sections.length, 'section', 'sections');
    r.sectionsBeyond = (r.sectionsBeyond ?? 0) + all.length - r.sections.length;
  }
  room -= size(sectionLines(r));
  if (size(keepsLines(r)) > room && Array.isArray(r.keeps)) {
    const all = r.keeps;
    r.keeps = [];
    for (const k of all) {
      if (size(keepsLines({ ...r, keeps: [...r.keeps, k], keepsBeyond: (r.keepsBeyond ?? 0) + 1 })) > room) break;
      r.keeps.push(k);
    }
    r.keepsBeyond = (r.keepsBeyond ?? 0) + all.length - r.keeps.length;
  }
  room -= size(keepsLines(r));
  const screens: LookScreen[] = [];
  for (const [i, s] of r.screens.entries()) {
    const n = size(screenLines(s, i));
    if (n <= room) {
      screens.push(s);
      room -= n;
      continue;
    }
    // This screen reaches the budget: its text is cut there, and its problem lines and every later screen are left out.
    const head = size([one(`screen ${i + 1}: ${s.after}`)]);
    const textRoom = room - head - size(['  [cut]']);
    if (textRoom > 0) {
      const kept: string[] = [];
      let used = 0;
      for (const l of lines(s.text)) {
        const w = screenLine(l).length + 1;
        if (used + w > textRoom) {
          const part = textRoom - used - 5;
          if (part > 20) kept.push(cut(l, part));
          break;
        }
        used += w;
        kept.push(l);
      }
      screens.push({ after: s.after, text: [...kept, '[cut]'].join('\n'), problems: [] });
      gone.push(`the rest of screen ${i + 1}`);
      count(s.problems.length, 'problem line', 'problem lines');
      count(r.screens.length - i - 1, 'later screen', 'later screens');
    } else count(r.screens.length - i, 'screen', 'screens');
    break;
  }
  r.screens = screens;
  if (gone.length > 0) r.notes.push(cut(`to keep the look within maxChars (${maxChars} characters in all), these were left out: ${gone.join(', ')}`, RESERVE - 10));
  // A last guard, whatever the shares gave: what comes last goes first, and the notes about what was cut stay.
  const fixed = own.length + (gone.length > 0 ? 1 : 0);
  while (size(lookLines(r)) > maxChars) {
    if (r.screens.length > 0) r.screens.pop();
    else if (r.notes.length > fixed) r.notes.splice(r.notes.length - fixed - 1, 1);
    else if (Array.isArray(r.diagnostics) && r.diagnostics.length > 0) r.diagnostics.pop();
    else if (Array.isArray(r.warnings) && r.warnings.length > 0) r.warnings.pop();
    else if (r.asked.length > 1) r.asked.pop();
    else if (r.asked.length === 1 && r.asked[0]!.text !== '') r.asked[0] = { ...r.asked[0]!, text: '' };
    else if (Array.isArray(r.keeps) && r.keeps.length > 0) {
      r.keeps.pop();
      r.keepsBeyond = (r.keepsBeyond ?? 0) + 1;
    } else if ((r.keepsBeyond ?? 0) > 0) delete r.keepsBeyond;
    else if (r.sections.length > 0) {
      r.sections.pop();
      r.sectionsBeyond = (r.sectionsBeyond ?? 0) + 1;
    }
    else if (r.notes.length > 0) r.notes.pop();
    // The head lines are bounded so that they fit the smallest budget; a result built elsewhere with a smaller one loses these too.
    else if (r.failure !== undefined && r.failure.length > 200) r.failure = cut(r.failure, 200);
    else if (r.person !== undefined && r.person.roles.length > 0) r.person = { ...r.person, rolesBeyond: (r.person.rolesBeyond ?? 0) + r.person.roles.length, roles: [] };
    else if (r.asked.length > 0) r.asked.pop();
    else break;
  }
  return r;
}
