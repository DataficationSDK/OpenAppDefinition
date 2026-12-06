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
import { LOOK_TIME_ZONE, MAX_LINE, clean, cleanLine } from './look-clean.ts';
import { shownInLine } from './languages.ts';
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
/**
 * A text the app holds (or one an act or an option gives), inside the
 * look's own words: cleaned and cut to `max`, then quoted as JSON, so that
 * nothing in it can end its own quotation and go on in the look's voice.
 */
export function said(value: unknown, max: number): string {
  return JSON.stringify(clean(value, max));
}

/** The words the look starts its own lines with, and those of the screen's text: a key that is one of them is quoted. */
const LINE_WORDS = new Set(['app', 'checks', 'costs', 'frames', 'not', 'looking', 'clock', 'diagnostics', 'warnings', 'asked', 'sections', 'keeps', 'screen', 'screens', 'notes', 'problem', 'permission', 'wakes', 'question', 'session', 'and', 'view', 'design', 'error']);

/**
 * A word such as a key, an id or a code: as it is when it holds only
 * letters, digits and `_ . : - # @ / + $ ~`, does not end with `:` and is
 * not a word the look starts a line with; else quoted as `said` quotes it.
 * A value the look cut holds its mark, ` [cut]`, so it is quoted too: the
 * mark is never printed bare after a word the look did not cut.
 */
export function token(value: unknown, max: number): string {
  const t = clean(value, max);
  return /^[A-Za-z0-9_.:\-#@/+$~]+$/.test(t) && !t.endsWith(':') && !LINE_WORDS.has(t) && !/^-+$/.test(t) ? t : JSON.stringify(t);
}

export function personWords(p: NonNullable<LookResult['person']>): string {
  const beyond = typeof p.rolesBeyond === 'number' && Number.isSafeInteger(p.rolesBeyond) && p.rolesBeyond > 0 ? p.rolesBeyond : 0;
  const roles = p.roles.length === 0 ? '' : `${p.roles.map((r) => token(r, MAX_ROLE_NAME + 4)).join(', ')}${beyond > 0 ? ` and ${beyond} more` : ''}`;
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
/** The largest the setting `maxActs` may be, and so the most acts a look does; `look.ts` gives it out. */
export const MAX_ACTS_CEILING = 1000;
/** The smallest budget a look takes, in characters. */
export const MIN_MAX_CHARS = 2000;

const MARK = ' [cut]';
/** Room kept for the note that says what was left out. */
const RESERVE = 300;

/**
 * A raw text (one with no JSON string or object in it) at most `max`
 * characters long, marked `[cut]` when it was cut. A finished line of the
 * look is shortened by `fitLine` instead.
 */
export function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  let kept = text.slice(0, Math.max(0, max - MARK.length));
  if (/[\uD800-\uDBFF]$/.test(kept)) kept = kept.slice(0, -1);
  return kept + MARK;
}

/** A piece of a finished line: the look's own words, a JSON string (a text quoted), or a JSON object (a ready act). */
type Piece = { kind: 'words' | 'string' | 'object'; text: string };

/** Where the JSON string that starts at `i` ends (the index after its closing quotation mark), or -1. */
function stringEnd(line: string, i: number): number {
  for (let j = i + 1; j < line.length; j++) {
    const c = line[j];
    if (c === '\\') j++;
    else if (c === '"') return j + 1;
  }
  return -1;
}

/** Where the JSON object that starts at `i` ends (the index after its closing brace), or -1. */
function objectEnd(line: string, i: number): number {
  let depth = 0;
  for (let j = i; j < line.length; j++) {
    const c = line[j];
    if (c === '"') {
      const e = stringEnd(line, j);
      if (e < 0) return -1;
      j = e - 1;
    } else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return j + 1;
  }
  return -1;
}

function parses(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** A finished line in pieces: each JSON string and each JSON object outside them is a piece of its own, the rest is words. */
export function piecesOf(line: string): Piece[] {
  const out: Piece[] = [];
  let words = '';
  const flush = (): void => {
    if (words !== '') out.push({ kind: 'words', text: words });
    words = '';
  };
  for (let i = 0; i < line.length; ) {
    const c = line[i]!;
    if (c === '"') {
      const e = stringEnd(line, i);
      if (e > 0 && typeof parses(line.slice(i, e)) === 'string') {
        flush();
        out.push({ kind: 'string', text: line.slice(i, e) });
        i = e;
        continue;
      }
    } else if (c === '{') {
      const e = objectEnd(line, i);
      const back = e > 0 ? parses(line.slice(i, e)) : undefined;
      if (back !== null && typeof back === 'object') {
        flush();
        out.push({ kind: 'object', text: line.slice(i, e) });
        i = e;
        continue;
      }
    }
    words += c;
    i++;
  }
  flush();
  return out;
}

/** The shortest a quoted text is made when a line is built again shorter, quotation marks included. */
const SHORTEST_QUOTED = 14;

/** A quoted text built again from its text cut to fit `room` characters, quotation marks included; undefined when not even a short one fits. */
function shorterQuoted(quoted: string, room: number): string | undefined {
  const raw = JSON.parse(quoted) as string;
  const chars = [...raw];
  let lo = 1;
  let hi = chars.length - 1;
  let best: string | undefined;
  while (lo <= hi) {
    const k = (lo + hi) >> 1;
    const q = JSON.stringify(`${chars.slice(0, k).join('')}...`);
    if (q.length <= room) {
      best = q;
      lo = k + 1;
    } else hi = k - 1;
  }
  return best;
}

/** Pieces with their quoted texts built again shorter, the longest first and none below `SHORTEST_QUOTED`, until they fit `max` or none can be shorter. */
function shorterTexts(pieces: Piece[], max: number): Piece[] {
  const out = pieces.map((p) => ({ ...p }));
  let total = out.reduce((n, p) => n + p.text.length, 0);
  while (total > max) {
    let at = -1;
    for (const [k, p] of out.entries()) if (p.kind === 'string' && p.text.length > SHORTEST_QUOTED && (at < 0 || p.text.length > out[at]!.text.length)) at = k;
    if (at < 0) break;
    const p = out[at]!;
    const q = shorterQuoted(p.text, Math.max(SHORTEST_QUOTED, p.text.length - (total - max)));
    if (q === undefined || q.length >= p.text.length) break;
    total -= p.text.length - q.length;
    p.text = q;
  }
  return out;
}

/** The pieces in order while they fit `max` with the mark after them: words cut anywhere, a quoted text built again shorter, an object never cut. */
function cutPieces(pieces: Piece[], max: number): string {
  const room = Math.max(0, max - MARK.length);
  let out = '';
  for (const p of pieces) {
    if (out.length + p.text.length <= room) {
      out += p.text;
      continue;
    }
    const left = room - out.length;
    if (p.kind === 'words') {
      let kept = p.text.slice(0, left);
      if (/[\uD800-\uDBFF]$/.test(kept)) kept = kept.slice(0, -1);
      out += kept;
    } else if (p.kind === 'string' && left >= SHORTEST_QUOTED) out += shorterQuoted(p.text, left) ?? '';
    break;
  }
  return `${out.trimEnd()}${MARK}`;
}

/** Words that start a part of a problem line that offers ready acts: what follows them up to the first act is its introduction. */
export const OFFERS = 'Say which';
/** The end of a line that counts the targets no act is offered for, as `offering` and `fitLine` write it. */
const MORE = /, and (\d+) more( rows| items)?$/;

/**
 * A line that offers ready acts, at most `max` long: its acts kept whole
 * from the first, those left out counted at its end; when not one fits,
 * its texts built again shorter; when still not one fits, the part that
 * offers is said to be left out (in `words`, when given). Undefined when
 * the line offers none.
 */
function fitOffers(pieces: Piece[], max: number, words?: () => string): string | undefined {
  const at = pieces.findIndex((p) => p.kind === 'words' && p.text.includes(OFFERS));
  if (at < 0) return undefined;
  const firstAct = pieces.findIndex((p, k) => k > at && p.kind === 'object');
  if (firstAct < 0) return undefined;
  const split = pieces[at]!.text.indexOf(OFFERS);
  const head: Piece[] = [...pieces.slice(0, at), { kind: 'words', text: pieces[at]!.text.slice(0, split) }];
  const intro = [{ kind: 'words', text: pieces[at]!.text.slice(split) }, ...pieces.slice(at + 1, firstAct)].map((p) => p.text).join('');
  // Each offer: an act and the words after it, up to the comma before the next act.
  const items: Piece[][] = [];
  for (const p of pieces.slice(firstAct)) {
    if (p.kind === 'object') items.push([]);
    items[items.length - 1]!.push({ ...p });
  }
  for (const item of items.slice(0, -1)) {
    const end = item[item.length - 1]!;
    if (end.kind === 'words') end.text = end.text.replace(/, $/, '');
  }
  const last = items[items.length - 1]!;
  const end = last[last.length - 1]!;
  const counted = end.kind === 'words' ? MORE.exec(end.text) : null;
  const before = counted === null ? 0 : Number(counted[1]);
  const unit = counted === null ? '' : (counted[2] ?? '');
  if (counted !== null) end.text = end.text.slice(0, counted.index);
  const more = (k: number): string => {
    const n = before + items.length - k;
    return n > 0 ? `, and ${n} more${unit}` : '';
  };
  const join = (list: Piece[]): string => list.map((p) => p.text).join('');
  // The acts kept whole, as many as fit: first with every text whole, then with the texts of the head and of what each act is for built again shorter.
  for (let k = items.length; k > 0; k--) {
    const kept = items.slice(0, k);
    const line = `${join(head)}${intro}${kept.map(join).join(', ')}${more(k)}`;
    if (line.length <= max) return line;
    const fixed = intro.length + more(k).length + 2 * (k - 1);
    const texts = shorterTexts([...head, ...kept.flat()], max - fixed);
    let i = head.length;
    const shorter = `${join(texts.slice(0, head.length))}${intro}${kept.map((item) => join(texts.slice(i, (i += item.length)))).join(', ')}${more(k)}`;
    if (shorter.length <= max) return shorter;
  }
  const gone = words !== undefined ? words() : `${before + items.length === 1 ? 'The act that says which is' : 'The acts that say which are'} left out to keep the look within maxChars.`;
  const room = max - gone.length;
  const whole = join(head);
  const kept = whole.length <= room ? whole : `${cutPieces(shorterTexts(head, room - 1), room - 1)} `;
  return kept.length + gone.length <= max ? `${kept}${gone}` : cutPieces(shorterTexts(head, max), max);
}

/**
 * A finished line of the look at most `max` characters long, built again
 * shorter when it is longer: a line that offers ready acts keeps them whole
 * and counts those it leaves out; any other line has its quoted texts cut
 * before they are quoted again, and then what does not fit is left out at a
 * place outside every quoted text and act, marked `[cut]`. No cut falls
 * inside a JSON string or a ready act. `gone` gives the words that stand
 * for the acts when not one fits.
 */
export function fitLine(line: string, max: number, gone?: () => string): string {
  if (line.length <= max) return line;
  const pieces = piecesOf(line);
  const offered = fitOffers(pieces, max, gone);
  if (offered !== undefined) return offered;
  const shorter = shorterTexts(pieces, max);
  const text = shorter.map((p) => p.text).join('');
  return text.length <= max ? text : cutPieces(shorter, max);
}

/**
 * A text of several lines at most `max` characters long: its lines kept
 * whole from the first, the one that reaches `max` fitted as `fitLine` fits
 * it when enough of it is left, then a line `[cut]`.
 */
export function fitText(text: string, max: number): string {
  if (text.length <= max) return text;
  const room = Math.max(0, max - '\n[cut]'.length);
  const kept: string[] = [];
  let used = 0;
  for (const l of text.split('\n')) {
    if (used + l.length > room) {
      const part = room - used;
      if (part > 20) kept.push(fitLine(l, part));
      break;
    }
    kept.push(l);
    used += l.length + 1;
  }
  return [...kept, '[cut]'].join('\n');
}

/** The longest text cleaned before a line of the look is fitted; a longer one is cut by the cleaning. */
export const MAX_CLEANED = 100_000;

/** A text of several lines, each cleaned and fitted to `MAX_LINE`, with its indentation kept. */
function lines(text: string): string[] {
  return text === '' ? [] : text.split(/\r\n|\n|\r/).map((l) => fitLine(cleanLine(l, MAX_CLEANED), MAX_LINE));
}

/** One line from any value: cleaned, with every line end turned into a space, and fitted to `max` as `fitLine` fits it. */
export function fitted(value: unknown, max = MAX_LINE): string {
  return fitLine(clean(value, MAX_CLEANED), max);
}

const one = fitted;

function record(d: unknown): Record<string, unknown> {
  return d !== null && typeof d === 'object' ? (d as Record<string, unknown>) : {};
}

function text(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

/**
 * A diagnostic of the checks as a line: its severity, code and pointer, and
 * its message quoted as a JSON string, since the checks' words carry the
 * definition's own values (a key, a prop's value, an address). A pointer
 * that is not a plain path is quoted too.
 */
/** The severities the checks give. */
const SEVERITIES = new Set(['error', 'warning', 'info']);

export function diagnosticLine(d: unknown): string {
  const r = record(d);
  const at = text(r['pointer']) === '' ? '(the document)' : token(text(r['pointer']), 304);
  const severity = text(r['severity']) || 'error';
  return one(`${SEVERITIES.has(severity) ? severity : JSON.stringify(severity)} ${token(text(r['code']), 124)} at ${at}: ${JSON.stringify(text(r['message']))}`);
}

/** How many warnings the checks gave, in words. */
function warningWords(n: number): string {
  return n === 0 ? 'no warnings' : n === 1 ? '1 warning' : `${n} warnings`;
}

function headLines(r: LookResult): string[] {
  const out: string[] = [];
  if (r.app !== undefined) out.push(one(`app ${token(text(r.app.id), MAX_APP_ID + 4)} ${token(text(r.app.version), MAX_APP_VERSION + 4)} ${said(text(r.app.name), MAX_APP_NAME + 4)}`));
  if (r.checks !== undefined) out.push(`checks: passed, ${warningWords(r.checks.warnings)}`);
  if (!r.ok) out.push(one(`not opened: ${r.failure ?? 'the definition does not pass its checks'}`));
  if (r.person !== undefined) out.push(one(`looking as: ${token(text(r.person.id), MAX_PERSON_ID + 4)} ${said(text(r.person.name), MAX_PERSON_NAME + 4)}, ${personWords(r.person)}`));
  if (r.clock !== undefined) out.push(one(`clock: ${text(r.clock)}, time zone ${LOOK_TIME_ZONE}, moved only by a wait act`));
  if (r.language !== undefined) out.push(one(shownInLine({ language: r.language.language, direction: r.language.direction, locale: r.language.locale, languages: r.language.languages, dflt: r.language.default, ...(r.language.person === undefined ? {} : { person: r.language.person }) })));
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

/** The longest line about an expression's cost, and the longest line about the frames of an animation. */
export const MAX_COST_LINE = 900;

/** The expressions near or over their budget, each on a line of its own. */
function costLines(r: LookResult): string[] {
  const list = Array.isArray(r.costs) ? r.costs : [];
  return list.length === 0 ? [] : ['costs:', ...list.map((c) => `  ${one(c, MAX_COST_LINE)}`)];
}

/** The frames of an animation the look ran after its last screen, in one line, when some had a part that could not be drawn. */
export function framesLine(f: NonNullable<LookResult['frames']>): string | undefined {
  if (!(f.failed > 0)) return undefined;
  const ran = `${f.ran} ${f.ran === 1 ? 'frame' : 'frames'}`;
  return one(
    `frames: after the last screen the look let the rule ${token(f.rule, 64)} fall due ${f.ran === 1 ? 'once' : `${f.ran} times`} (every ${token(f.every, 24)}, ${f.ms} ms), and ${f.failed} of the ${ran} had a part that could not be drawn${f.first === undefined ? '' : `; the first: ${f.first}`}`,
    MAX_COST_LINE,
  );
}

function frameLines(r: LookResult): string[] {
  const line = r.frames === undefined ? undefined : framesLine(r.frames);
  return line === undefined ? [] : [line];
}

/** The least room a line of the host's account of a request is built again shorter into, rather than left out. */
const SHORTEST_ACCOUNT_LINE = 60;

/**
 * A text of several lines within `max` characters: its lines kept whole
 * from the first; the one that does not fit built again shorter as
 * `fitLine` builds it when room enough is left for it; and a line that
 * counts those left out.
 */
function wholeLines(text: string, max: number): string {
  const all = lines(text);
  const kept: string[] = [];
  // Room for the line that counts what is left out, at its longest.
  const reserve = moreLines(all.length).length + 1;
  let used = 0;
  for (const [k, l] of all.entries()) {
    const last = k === all.length - 1;
    if (used + l.length <= max - (last ? 0 : reserve)) {
      kept.push(l);
      used += l.length + 1;
      continue;
    }
    const room = max - used - (last ? 0 : reserve);
    if (room >= SHORTEST_ACCOUNT_LINE) {
      kept.push(fitLine(l, room));
      if (!last) kept.push(moreLines(all.length - k - 1));
    } else kept.push(moreLines(all.length - k));
    break;
  }
  return kept.join('\n');
}

/** The line that counts the lines of the host's account of a request left out. */
function moreLines(n: number): string {
  return `(${n} more ${n === 1 ? 'line' : 'lines'} of what the host says of this request ${n === 1 ? 'is' : 'are'} left out)`;
}

function askedLines(a: LookResult['asked'][number]): string[] {
  return [`  ${token(a.key, 400)} (${a.required ? 'required' : 'optional'}): ${one(a.answer, 40)}`, ...lines(text(a.text)).map((l) => `    ${l}`)];
}

/** What was asked; for a look that did not open and lists nothing, no line, since what the app would ask may not be known. */
function allAskedLines(r: LookResult): string[] {
  if (r.asked.length === 0) return r.ok ? ['asked: nothing'] : [];
  return ['asked:', ...r.asked.flatMap(askedLines)];
}

/** A count of things waiting in a section, as a result may give it: a whole number above zero, else none. */
function countOf(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : undefined;
}

/** One section in words: its id, its label, and how many things waited in it as the app opened. */
function sectionWords(s: LookResult['sections'][number]): string {
  const count = countOf(s.count);
  return `${token(text(s.id), 204)} ${said(text(s.label), 204)}${count === undefined ? '' : ` (count ${count} when opened)`}`;
}

/**
 * The sections in one line, in order: each by its id, its label and its
 * count; the sections of one group in square brackets after the word group
 * and the group's heading, so that where a group ends is plain.
 */
function sectionLines(r: LookResult): string[] {
  if (!r.ok) return [];
  const beyond = typeof r.sectionsBeyond === 'number' && Number.isSafeInteger(r.sectionsBeyond) && r.sectionsBeyond > 0 ? r.sectionsBeyond : 0;
  const parts: string[] = [];
  for (let i = 0; i < r.sections.length; ) {
    const group = r.sections[i]!.group;
    if (typeof group !== 'string') {
      parts.push(sectionWords(r.sections[i]!));
      i++;
      continue;
    }
    const inner: string[] = [];
    for (; i < r.sections.length && r.sections[i]!.group === group; i++) inner.push(sectionWords(r.sections[i]!));
    parts.push(`group ${said(group, 204)} [${inner.join(', ')}]`);
  }
  const words = r.sections.length === 0 ? (beyond === 0 ? 'none' : `${beyond} not listed`) : `${parts.join(', ')}${beyond > 0 ? ` and ${beyond} more` : ''}`;
  return [one(`sections: ${words}`, Number.MAX_SAFE_INTEGER)];
}

/** Which main section a screen shows as chosen, in words after its line: nothing when the app has none. */
function chosenWords(s: LookScreen): string {
  if (s.section === undefined) return '';
  return typeof s.section === 'string' ? ` [section ${token(s.section, 204)} chosen]` : ' [no section chosen]';
}

/** A screen's own line: its number, what led to it, and the section chosen on it. */
function screenHead(s: LookScreen, n: number): string {
  return one(`screen ${n}: ${text(s.after)}${chosenWords(s)}`);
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
  return ['keeps:', ...list.map((k) => `  ${token(k.name, 200)}: ${keptWords(k)}`), ...(beyond > 0 ? [`  and ${beyond} more`] : [])];
}

/** A line of a screen's text, kept from reading as one of the look's problem lines. */
function screenLine(l: string): string {
  return l.startsWith('problem:') ? `  | ${l}` : `  ${l}`;
}

function screenLines(s: LookScreen, n: number): string[] {
  return [screenHead(s, n), ...lines(text(s.text)).map(screenLine), ...s.problems.map((p) => `  problem: ${one(p)}`)];
}

/** The largest screen number a result gives. */
const MAX_SCREEN_NUMBER = 100_000;

/** A screen's number: the one it gives when that comes after the screen before it, else one more than that one. */
function numberOf(s: LookScreen, previous: number): number {
  const n = s.number;
  return typeof n === 'number' && Number.isSafeInteger(n) && n > previous && n <= MAX_SCREEN_NUMBER ? n : previous + 1;
}

/** The line that stands for screens left out of the text, from `from` to `to`. */
export function leftOutWords(from: number, to: number): string {
  return from === to ? `(screen ${from} is left out to keep the look within maxChars)` : `(screens ${from} to ${to} are left out, ${to - from + 1} in all, to keep the look within maxChars)`;
}

/** Every screen's lines, each under its number, with one line where screens were left out. */
function allScreenLines(r: LookResult): string[] {
  const out: string[] = [];
  let previous = 0;
  for (const s of r.screens) {
    const n = numberOf(s, previous);
    if (n > previous + 1) out.push(leftOutWords(previous + 1, n - 1));
    out.push(...screenLines(s, n));
    previous = n;
  }
  return out;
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
  return [...headLines(r), ...diagnosticLines(r), ...warningLines(r), ...costLines(r), ...frameLines(r), ...allAskedLines(r), ...sectionLines(r), ...keepsLines(r), ...allScreenLines(r), ...noteLines(r)];
}

/** The line a screen's tree is given as when only the last screen is printed whole. */
export const NOT_PRINTED = '(not printed: with show "last", only the last screen is printed whole)';
/** The line a screen's tree is given as when the budget leaves no room for any of it. */
export const NOT_PRINTED_BUDGET = '(not printed: no room was left for it within maxChars)';

/** Lines a short form keeps, at most: questions, and diagnostics of the presenter; and the longest kept line. */
const MAX_SHORT_QUESTIONS = 4;
const MAX_SHORT_DIAGNOSTICS = 8;
const MAX_SHORT_LINE = 500;

/**
 * A screen that is not the last, as it is given when only the last is
 * printed whole: what led to it, its problem lines, and in place of its
 * tree one line, then what a reader must not miss of the screen's text:
 * that the session ended, each question waiting for its answer, and the
 * presenter's diagnostics. These are lines of the presenter's own: the only
 * ones of a screen's text that start with `session ended` or `question `,
 * and the block from a line `diagnostics:` to the end. Each is cut at
 * `MAX_SHORT_LINE` characters, and at most `MAX_SHORT_QUESTIONS` questions
 * and `MAX_SHORT_DIAGNOSTICS` diagnostics are kept, with a count of the
 * rest. Giving the short form of a short form changes nothing.
 */
export function unprinted(s: LookScreen): LookScreen {
  const all = text(s.text).split('\n');
  const at = all.indexOf('diagnostics:');
  const before = at < 0 ? all : all.slice(0, at);
  const ended = before.filter((l) => l.startsWith('session ended')).slice(0, 1).map((l) => fitLine(l, 100));
  // The look's own lines about the permissions the act asked, already bounded.
  const permissions = before.filter((l) => l.startsWith('permission: ') || l.startsWith('wakes pending: ') || l.startsWith('not confirmed: ')).slice(0, 8).map((l) => fitLine(l, MAX_SHORT_LINE));
  // What the app said the act did: the look's own line, the first of the screen's text, or of a short form after its first line.
  const first = before[0] === NOT_PRINTED ? before[1] : before[0];
  const saidLines = first !== undefined && /^said(?: \(host's words\))?: "/.test(first) ? [fitLine(first, MAX_SHORT_LINE)] : [];
  const asked = before.filter((l) => l.startsWith('question '));
  // A short form already counts the questions it left out in a line of its own.
  const more = before.map((l) => /^and (\d+) more questions$/.exec(l)).reduce((n, m) => n + (m === null ? 0 : Number(m[1])), 0);
  const questions = asked.slice(0, MAX_SHORT_QUESTIONS).map((l) => fitLine(l, MAX_SHORT_LINE));
  const left = Math.max(0, asked.length - MAX_SHORT_QUESTIONS) + more;
  if (left > 0) questions.push(`and ${left} more questions`);
  const block = at < 0 ? [] : all.slice(at + 1);
  // A short form already counts the diagnostics it left out in its last line.
  const counted = /^ {2}and (\d+) more$/.exec(block[block.length - 1] ?? '');
  const listed = counted === null ? block : block.slice(0, -1);
  const beyond = Math.max(0, listed.length - MAX_SHORT_DIAGNOSTICS) + (counted === null ? 0 : Number(counted[1]));
  const diagnostics = at < 0 ? [] : ['diagnostics:', ...listed.slice(0, MAX_SHORT_DIAGNOSTICS).map((l) => fitLine(l, MAX_SHORT_LINE)), ...(beyond > 0 ? [`  and ${beyond} more`] : [])];
  const out: LookScreen = { after: s.after, text: [NOT_PRINTED, ...saidLines, ...ended, ...questions, ...permissions, ...diagnostics].join('\n'), problems: s.problems };
  if (s.number !== undefined) out.number = s.number;
  if (s.section !== undefined) out.section = s.section;
  return out;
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
  const given = (Array.isArray(r.notes) ? r.notes : []).map((n) => one(n, MAX_NOTE));
  const own: string[] = [];
  const notes = {
    includes: (n: string): boolean => given.includes(n) || own.includes(n),
    push: (n: string): void => void own.push(n),
  };
  const out: LookResult = { ok: r.ok === true, asked: [], sections: [], screens: [], notes: given };
  if (r.app !== undefined) out.app = { id: cutLine(r.app.id, MAX_APP_ID), name: cutLine(r.app.name, MAX_APP_NAME), version: cutLine(r.app.version, MAX_APP_VERSION) };
  if (r.failure !== undefined) out.failure = one(r.failure, MAX_FAILURE);
  if (r.checks !== null && typeof r.checks === 'object') {
    const n = r.checks.warnings;
    out.checks = { warnings: typeof n === 'number' && Number.isSafeInteger(n) && n > 0 ? n : 0 };
  }
  if (r.clock !== undefined) out.clock = cutLine(r.clock, MAX_CLOCK);
  if (r.language !== null && typeof r.language === 'object') {
    const l = r.language;
    const tags = (v: unknown, max: number): string[] => (Array.isArray(v) ? v.slice(0, max).map((x) => cutLine(x, 40)) : []);
    out.language = {
      language: cutLine(l.language, 40),
      direction: l.direction === 'rtl' ? 'rtl' : 'ltr',
      locale: cutLine(l.locale, 40),
      languages: tags(l.languages, 64),
      default: cutLine(l.default, 40),
      ...(l.person === undefined ? {} : { person: tags(l.person, 16) }),
    };
  }
  if (r.person !== undefined) out.person = boundedPerson(r.person);
  if (Array.isArray(r.diagnostics)) {
    out.diagnostics = r.diagnostics.slice(0, MAX_DIAGNOSTICS).map((d) => {
      const x = record(d);
      return { severity: one(x['severity'], 16), code: one(x['code'], 120), pointer: one(x['pointer'], 300), message: one(x['message'], MAX_DIAGNOSTIC_MESSAGE) };
    });
    if (r.diagnostics.length > MAX_DIAGNOSTICS) {
      const note = `the checks gave ${r.diagnostics.length} diagnostics; the first ${MAX_DIAGNOSTICS} are listed and ${r.diagnostics.length - MAX_DIAGNOSTICS} more are not`;
      if (!notes.includes(note)) notes.push(note);
    }
  }
  if (Array.isArray(r.warnings)) {
    out.warnings = r.warnings.slice(0, MAX_WARNINGS).map((d) => {
      const x = record(d);
      return { severity: one(x['severity'], 16), code: one(x['code'], 120), pointer: one(x['pointer'], 300), message: one(x['message'], MAX_DIAGNOSTIC_MESSAGE) };
    });
  }
  if (Array.isArray(r.costs) && r.costs.length > 0) out.costs = r.costs.slice(0, 11).map((c) => one(c, MAX_COST_LINE));
  if (r.frames !== null && typeof r.frames === 'object') {
    const f = r.frames;
    const count = (n: unknown): number => (typeof n === 'number' && Number.isSafeInteger(n) && n > 0 ? n : 0);
    out.frames = { rule: cutLine(f.rule, 64), every: cutLine(f.every, 24), ran: count(f.ran), failed: count(f.failed), ms: count(f.ms), ...(f.first === undefined ? {} : { first: one(f.first, 600) }) };
  }
  const askedShare = Math.floor(maxChars / 3);
  let used = 0;
  let left = 0;
  for (const a of Array.isArray(r.asked) ? r.asked : []) {
    const item = { key: cutLine(a.key, 200), required: a.required === true, text: wholeLines(text(a.text), MAX_ASKED_TEXT), answer: a.answer, ...(typeof a.given === 'string' ? { given: cutLine(a.given, 200) } : {}) };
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
  out.sections = (Array.isArray(r.sections) ? r.sections : []).map((s) => {
    const count = countOf(s.count);
    return { id: cutLine(s.id, 200), label: cutLine(s.label, 200), ...(typeof s.group === 'string' ? { group: cutLine(s.group, 200) } : {}), ...(count === undefined ? {} : { count }) };
  });
  if (typeof r.sectionsBeyond === 'number' && Number.isSafeInteger(r.sectionsBeyond) && r.sectionsBeyond > 0) out.sectionsBeyond = r.sectionsBeyond;
  if (Array.isArray(r.keeps)) {
    const scopes = ['shared', 'user', 'device', 'session'] as const;
    out.keeps = r.keeps.slice(0, MAX_KEEPS).map((k) => ({ name: one(k.name, 200), scope: scopes.find((x) => x === k.scope) ?? 'user', list: k.list === true }));
    const beyond = (typeof r.keepsBeyond === 'number' && Number.isSafeInteger(r.keepsBeyond) && r.keepsBeyond > 0 ? r.keepsBeyond : 0) + Math.max(0, r.keeps.length - MAX_KEEPS);
    if (beyond > 0) out.keepsBeyond = beyond;
  }
  if (typeof r.actsNotTried === 'number' && Number.isSafeInteger(r.actsNotTried) && r.actsNotTried > 0) out.actsNotTried = Math.min(r.actsNotTried, MAX_ACTS_CEILING);
  let previous = 0;
  out.screens = (Array.isArray(r.screens) ? r.screens : []).map((s) => {
    const n = numberOf(s, previous);
    const screen: LookScreen = {
      after: one(s.after, 300),
      text: lines(text(s.text)).join('\n'),
      problems: (Array.isArray(s.problems) ? s.problems : []).map((p) => one(p, MAX_PROBLEM)),
    };
    if (n !== previous + 1) screen.number = n;
    if (s.section === null) screen.section = null;
    else if (s.section !== undefined) screen.section = cutLine(s.section, 200);
    previous = n;
    return screen;
  });
  return { r: out, own };
}

/** Problem lines of the last screen kept to the end: the act's own and the one that says how many acts were not tried. */
const ENDING_PROBLEMS = 2;
/** The shortest a kept problem line is cut to, and the least room a problem line is cut into. */
const SHORTEST_PROBLEM = 160;

/**
 * The least room the last screen takes when its line and its problem lines
 * are kept to the end (always with show "last", and with show "all" when it
 * has problem lines): its line, the line in place of its tree, its first
 * `ENDING_PROBLEMS` problem lines cut to `SHORTEST_PROBLEM`, and the line
 * for screens left out before it.
 */
function endingSize(list: LookScreen[], show: 'all' | 'last'): number {
  const last = list[list.length - 1];
  if (last === undefined || (show === 'all' && last.problems.length === 0)) return 0;
  const n = list.length;
  return size([screenHead(last, n), `  ${NOT_PRINTED_BUDGET}`, ...last.problems.slice(0, ENDING_PROBLEMS).map((p) => `  problem: ${fitLine(p, SHORTEST_PROBLEM)}`)]) + (n > 1 ? size([leftOutWords(1, n - 1)]) : 0);
}

/** Counts what was left out, for the note that says it. */
type Count = (n: number, one: string, many: string) => void;

/**
 * Screen `s` (number `n`) within `room`: its line, then its problem lines,
 * the first ones first and each cut to what is left when it does not fit
 * whole (the first `ENDING_PROBLEMS` always, cut to `SHORTEST_PROBLEM` at
 * the least), then as much of its tree as is left, cut with `[cut]`, or one
 * line in place of it when none is. Undefined when not even its line fits,
 * unless it `must` be kept: then its line and its first problem lines, each
 * at its shortest, are kept even beyond `room`, and the last guard of
 * `fitResult` makes room for them by taking what comes before them.
 */
function fitScreen(s: LookScreen, n: number, room: number, gone: string[], count: Count, must = false): { screen: LookScreen; size: number } | undefined {
  const head = size([screenHead(s, n)]);
  const marker = size([`  ${NOT_PRINTED_BUDGET}`]);
  if (head + marker > room && !must) return undefined;
  let used = head + marker;
  const problems: string[] = [];
  // Room kept for the ending problem lines still to come, each at its shortest.
  const later = (k: number): number => size(s.problems.slice(k + 1, ENDING_PROBLEMS).map((p) => `  problem: ${fitLine(p, SHORTEST_PROBLEM)}`));
  for (const [k, p] of s.problems.entries()) {
    const w = size([`  problem: ${p}`]);
    if (used + w + later(k) <= room) {
      problems.push(p);
      used += w;
      continue;
    }
    const left = room - used - later(k) - size(['  problem: ']);
    if (k < ENDING_PROBLEMS && (must || left >= Math.min(SHORTEST_PROBLEM, p.length))) {
      const c = fitLine(p, Math.max(left, SHORTEST_PROBLEM));
      problems.push(c);
      used += size([`  problem: ${c}`]);
      continue;
    }
    break;
  }
  if (problems.length < s.problems.length) count(s.problems.length - problems.length, `problem line of screen ${n}`, `problem lines of screen ${n}`);
  if (problems.some((p, k) => p !== s.problems[k])) gone.push(`the end of a problem line of screen ${n}`);
  // The tree takes what is left: the marker's room is the tree's own once a line of it fits.
  const treeRoom = room - used + marker - size(['  [cut]']);
  const all = lines(s.text);
  const kept: string[] = [];
  let t = 0;
  for (const l of all) {
    const w = screenLine(l).length + 1;
    if (t + w > treeRoom) {
      const part = treeRoom - t - 5;
      if (part > 20) kept.push(fitLine(l, part));
      break;
    }
    t += w;
    kept.push(l);
  }
  const whole = kept.length === all.length && (all.length === 0 || kept[kept.length - 1] === all[all.length - 1]);
  const text = whole ? s.text : kept.length === 0 ? NOT_PRINTED_BUDGET : [...kept, '[cut]'].join('\n');
  if (!whole) gone.push(kept.length === 0 ? `the tree of screen ${n}` : `the rest of screen ${n}`);
  const screen: LookScreen = { after: s.after, text, problems };
  if (s.number !== undefined) screen.number = s.number;
  if (s.section !== undefined) screen.section = s.section;
  return { screen, size: size(screenLines(screen, n)) };
}

/** The screens with a number only where screens before them were left out. */
function tidyNumbers(screens: LookScreen[]): LookScreen[] {
  let previous = 0;
  return screens.map((s) => {
    const n = numberOf(s, previous);
    const { number: _n, ...rest } = s;
    const out: LookScreen = n === previous + 1 ? rest : { ...rest, number: n };
    previous = n;
    return out;
  });
}

/** Drops one screen that is not the last: with show "last" the oldest, else the latest before the last. The last keeps its number. */
function dropEarlier(screens: LookScreen[], show: 'all' | 'last'): void {
  let previous = 0;
  const numbers = screens.map((s) => (previous = numberOf(s, previous)));
  const at = show === 'last' ? 0 : screens.length - 2;
  screens.splice(at, 1);
  numbers.splice(at, 1);
  for (const [k, s] of screens.entries()) screens[k] = { ...s, number: numbers[k]! };
}

/**
 * The screens within `room`. The last screen's line and its problem lines
 * are the last thing the budget takes: room for them is set aside first.
 * With show "last" the last screen is fitted first, its tree included, and
 * the earlier screens (short forms by then) get what is left, the oldest
 * left out first. With show "all" the screens are fitted in order; the one
 * that reaches the budget has its tree cut and its problem lines kept, the
 * screens after it are left out, and the last one keeps its line and its
 * problem lines when it has any. Every screen keeps its number, and a line
 * stands where screens were left out.
 */
function fitScreens(list: LookScreen[], room: number, show: 'all' | 'last', gone: string[], count: Count): LookScreen[] {
  if (list.length === 0) return [];
  let previous = 0;
  const numbers = list.map((s) => (previous = numberOf(s, previous)));
  const total = numbers[numbers.length - 1]!;
  const numbered = (s: LookScreen, k: number): LookScreen => ({ ...s, number: numbers[k]! });
  const gap = (from: number, to: number): number => (to >= from ? size([leftOutWords(from, to)]) : 0);
  const L = list.length - 1;
  const lastOf = (r: number, quiet = false): { screen: LookScreen; size: number } | undefined => fitScreen(numbered(list[L]!, L), total, r, quiet ? [] : gone, quiet ? () => {} : count, true);
  if (show === 'last' || L === 0) {
    const last = lastOf(room - gap(1, total - 1));
    if (last === undefined) {
      count(list.length, 'screen', 'screens');
      return [];
    }
    const left = room - last.size;
    // The earlier screens, newest first, while they fit with the line for those left out before them.
    let first = L;
    let used = 0;
    for (let k = L - 1; k >= 0; k--) {
      const n = size(screenLines(list[k]!, numbers[k]!));
      if (used + n + gap(1, numbers[k]! - 1) > left) break;
      used += n;
      first = k;
    }
    if (first > 0) count(first, 'earlier screen', 'earlier screens');
    return [...list.slice(first, L).map((s, k) => numbered(s, first + k)), last.screen];
  }
  const ending = list[L]!.problems.length > 0 ? lastOf(room, true) : undefined;
  const reserve = ending === undefined ? 0 : size([screenHead(list[L]!, total), `  ${NOT_PRINTED_BUDGET}`, ...ending.screen.problems.map((p) => `  problem: ${p}`)]) + gap(1, total - 1);
  const out: LookScreen[] = [];
  let left = room;
  for (let k = 0; k <= L; k++) {
    const s = numbered(list[k]!, k);
    const n = size(screenLines(s, numbers[k]!));
    if (k === L) {
      const fitted = lastOf(left);
      if (fitted !== undefined) out.push(fitted.screen);
      else count(1, 'screen', 'screens');
      return out;
    }
    if (n + reserve <= left) {
      out.push(s);
      left -= n;
      continue;
    }
    // This screen reaches the budget: its tree is cut and its problem lines are kept, and the screens after it are left out.
    const fitted = fitScreen(s, numbers[k]!, left - reserve, gone, count);
    if (fitted !== undefined) {
      out.push(fitted.screen);
      left -= fitted.size;
    } else count(1, 'screen', 'screens');
    const dropped = L - k - 1 + (ending === undefined ? 1 : 0);
    if (dropped > 0) count(dropped, 'later screen', 'later screens');
    if (ending !== undefined) {
      const last = lastOf(left);
      if (last !== undefined) out.push(last.screen);
    }
    return out;
  }
  return out;
}

/**
 * The result within `maxChars`: `lookLines(result)` joined with line ends
 * is at most that long. When it would be longer, the notes keep at most a
 * quarter of the budget and the diagnostics what is left, and the screens
 * are fitted as `fitScreens` says: a screen's tree is cut before its
 * problem lines, and the last screen's line and its first problem lines
 * are the last thing the budget takes. One note says what was left out.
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
  // The last screen's line and its first problem lines come before the warnings, the diagnostics, the sections and the keeps.
  const ending = endingSize(r.screens, show);
  room -= ending;
  // What an expression cost and the frames of an animation come before the warnings of the checks: they say what the person would see fail.
  room -= size(frameLines(r));
  if (Array.isArray(r.costs) && r.costs.length > 0) {
    const kept: string[] = [];
    let n = size(['costs:']);
    for (const c of r.costs) {
      const l = size([`  ${c}`]);
      if (n + l > room) break;
      n += l;
      kept.push(c);
    }
    count(r.costs.length - kept.length, 'line about costs', 'lines about costs');
    r.costs = kept;
    room -= kept.length === 0 ? 0 : n;
  }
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
  room += ending;
  r.screens = fitScreens(r.screens, room, show, gone, count);
  if (gone.length > 0) r.notes.push(cut(`to keep the look within maxChars (${maxChars} characters in all), these were left out: ${gone.join(', ')}`, RESERVE - 10));
  // A last guard, whatever the shares gave: the last screen's line and its first problem lines go last, and the notes about what was cut stay.
  const fixed = own.length + (gone.length > 0 ? 1 : 0);
  while (size(lookLines(r)) > maxChars) {
    const last = r.screens[r.screens.length - 1];
    if (r.screens.length > 1 && (show === 'last' || last!.problems.length > 0)) dropEarlier(r.screens, show);
    else if (r.screens.length > 1) r.screens.pop();
    else if (r.notes.length > fixed) r.notes.splice(r.notes.length - fixed - 1, 1);
    else if (Array.isArray(r.diagnostics) && r.diagnostics.length > 0) r.diagnostics.pop();
    else if (Array.isArray(r.warnings) && r.warnings.length > 0) r.warnings.pop();
    else if (Array.isArray(r.costs) && r.costs.length > 1) r.costs.pop();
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
    else if (last !== undefined && last.text !== NOT_PRINTED_BUDGET) r.screens[0] = { ...last, text: NOT_PRINTED_BUDGET };
    else if (last !== undefined && last.problems.length > ENDING_PROBLEMS) r.screens[0] = { ...last, problems: last.problems.slice(0, ENDING_PROBLEMS) };
    else if (r.notes.length > 0) r.notes.pop();
    // The head lines are bounded so that they fit the smallest budget; a result built elsewhere with a smaller one loses these too.
    else if (r.failure !== undefined && r.failure.length > 200) r.failure = fitLine(r.failure, 200);
    else if (r.person !== undefined && r.person.roles.length > 0) r.person = { ...r.person, rolesBeyond: (r.person.rolesBeyond ?? 0) + r.person.roles.length, roles: [] };
    else if (last !== undefined && last.problems.some((p) => p.length > SHORTEST_PROBLEM)) r.screens[0] = { ...last, problems: last.problems.map((p) => fitLine(p, SHORTEST_PROBLEM)) };
    else if (r.asked.length > 0) r.asked.pop();
    else if (Array.isArray(r.costs) && r.costs.length > 0) r.costs.pop();
    else if (r.frames !== undefined && r.frames.first !== undefined && r.frames.first.length > SHORTEST_PROBLEM) r.frames = { ...r.frames, first: fitLine(r.frames.first, SHORTEST_PROBLEM) };
    else if (last !== undefined) r.screens.pop();
    else break;
  }
  r.screens = tidyNumbers(r.screens);
  return r;
}
