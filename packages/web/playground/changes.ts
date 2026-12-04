/**
 * One suggested change for each sample in the row over the app: a small,
 * real edit of the sample's definition that the visitor can have made for
 * them ("Change it for me") and undo.
 *
 * A change is kept as edits of the document's structure (the JSON Pointer of
 * a value and the value it becomes), never as line numbers: the lines shown
 * before the change and marked after it are computed from the text the
 * playground holds, and the text is changed in place, so that every other
 * line stays as it was written. A test applies each change to the sample's
 * file and requires the result to pass the check.
 */
import { lineStarts, placeOf, readJson } from './json.ts';

/** A value a change writes. */
export type EditValue = string | number | boolean | null;

/** One edit: the value at `at` becomes `to`; when the object holding it has no such member, the member is added after its last one. */
export interface Edit {
  at: string;
  to: EditValue;
}

/** Where the app shows a change: the nodes of its own views drawn from `at`, or, with `part`, the view of the part of that name. */
export interface ShownAt {
  at?: string;
  part?: string;
}

export interface Suggestion {
  /** What the change does, as the card names it. */
  title: string;
  /** Why it is worth trying, in a sentence or two. */
  why: string;
  /** What the app shows once it has started again, said after the change. */
  done: string;
  edits: readonly Edit[];
  /** Where the app shows it, for the ring drawn round it. */
  shows: readonly ShownAt[];
}

export const SUGGESTIONS: Readonly<Record<string, Suggestion>> = {
  'trip-savings': {
    title: 'Count the time left in weeks',
    why: 'The app already says what to put aside each week. Make the last figure match it: weeks to go, not days.',
    done: 'Days to go is now Weeks to go.',
    edits: [
      { at: '/surfaces/visual/views/home/body/children/0/children/3/props/label', to: 'Weeks to go' },
      { at: '/surfaces/visual/views/home/body/children/0/children/3/props/value', to: '=round(default(state.daysLeft, 0) / 7)' },
    ],
    shows: [{ at: '/surfaces/visual/views/home/body/children/0/children/3' }],
  },
  'book-club': {
    title: 'Count the book being read toward the goal',
    why: 'The year’s goal counts finished books only. One line decides what the goal card counts, and two sentences that say so change with it.',
    done: 'the goal card counts the book being read too.',
    edits: [
      { at: '/parts/goal/with/count', to: "=state.finished + size(state.books.filter(b, b.stage == 'reading'))" },
      { at: '/meta/description', to: "A club's reading list: the book being read now, the books up next and the books finished, with who picked each. Includes Goal, which counts the books finished and the one being read toward the club's goal for the year." },
      { at: '/surfaces/visual/views/books/body/children/1/props/message', to: 'The club has reached the number of books it set out to read, counting any being read now.' },
    ],
    shows: [{ part: 'goal' }],
  },
  'support-dashboard': {
    title: 'Show high priority in red, like urgent',
    why: 'Two lines give each priority badge its color, in the list and on an open ticket. High is amber today.',
    done: 'tickets of high priority now show in red.',
    edits: [
      { at: '/surfaces/visual/views/home/body/children/6/slots/cell/props/tone', to: "=column.field == 'status' ? default({'new': 'info', 'pending': 'warning', 'solved': 'success'}[value], 'neutral') : default({'urgent': 'danger', 'high': 'danger'}[value], 'neutral')" },
      { at: '/surfaces/visual/views/ticket/body/children/1/children/0/children/0/props/tone', to: "=default({'urgent': 'danger', 'high': 'danger'}[ticket.priority], 'neutral')" },
    ],
    // The table's cells are resolved for the painter as it draws them, so the host names the table, and the badge of a ticket opened beside it.
    shows: [{ at: '/surfaces/visual/views/home/body/children/6' }, { at: '/surfaces/visual/views/ticket/body/children/1/children/0/children/0' }],
  },
  'table-for-two': {
    title: 'Make the photo smaller',
    why: 'The photo fills the card, so the form starts below it. A medium photo brings the form up.',
    done: 'the photo is smaller and the form moved up.',
    edits: [{ at: '/surfaces/visual/views/home/body/children/0/props/size', to: 'medium' }],
    shows: [{ at: '/surfaces/visual/views/home/body/children/0' }],
  },
};

/** One line of a text: its number (from 1) and what it holds. */
export interface TextLine {
  line: number;
  text: string;
}

/** What a change does to a text: the text after it, the lines it rewrites in the text before, and the lines it rewrote or added in the text after. */
export interface Applied {
  text: string;
  /** The lines of the text before that the change rewrites. */
  before: TextLine[];
  /** How many lines it adds. */
  added: number;
  /** The lines of the text after that it rewrote, numbered as they are there. */
  changed: number[];
  /** The lines it added, numbered as they are in the text after. */
  fresh: number[];
}

function lastToken(pointer: string): { parent: string; key: string } {
  const at = pointer.lastIndexOf('/');
  return { parent: pointer.slice(0, at), key: pointer.slice(at + 1).replace(/~1/g, '/').replace(/~0/g, '~') };
}

function escapeToken(key: string): string {
  return key.replace(/~/g, '~0').replace(/\//g, '~1');
}

function linesOf(starts: readonly number[], from: number, to: number): number[] {
  const a = placeOf(starts, from).line;
  const b = placeOf(starts, Math.max(from, to - 1)).line;
  const out: number[] = [];
  for (let i = a; i <= b; i++) out.push(i + 1);
  return out;
}

/** The place of one edit in a text: the span it replaces, or where a member is added and how. */
interface Placed {
  from: number;
  to: number;
  insert: string;
  /** The lines (from 1) of the text that the edit rewrites. */
  rewrites: number[];
  /** Whether it adds a line of its own. */
  addsLine: boolean;
}

function place(text: string, edit: Edit): Placed {
  const reading = readJson(text);
  if (reading.error !== undefined) throw new Error('the text is not JSON');
  const starts = lineStarts(text);
  const span = reading.spans.get(edit.at);
  const value = JSON.stringify(edit.to);
  if (span !== undefined) {
    return { from: span.start, to: span.end, insert: value, rewrites: linesOf(starts, span.name ?? span.start, span.end), addsLine: false };
  }
  const { parent, key } = lastToken(edit.at);
  const holder = reading.spans.get(parent);
  if (holder === undefined || text[holder.start] !== '{') throw new Error(`nothing in the text holds ${edit.at}`);
  const keys = Object.keys(JSON.parse(text.slice(holder.start, holder.end)) as Record<string, unknown>);
  const last = keys.length === 0 ? undefined : reading.spans.get(`${parent}/${escapeToken(keys[keys.length - 1] as string)}`);
  if (last?.name === undefined) throw new Error(`the object at ${parent} has no member to follow`);
  const lineStart = starts[placeOf(starts, last.name).line] as number;
  const before = text.slice(lineStart, last.name);
  // A member on a line of its own is followed by one on a line of its own, indented as it is; one written inline is followed inline.
  const own = /^[ \t]*$/.test(before) && placeOf(starts, holder.start).line < placeOf(starts, last.name).line;
  const member = `${JSON.stringify(key)}: ${value}`;
  return { from: last.end, to: last.end, insert: own ? `,\n${before}${member}` : `, ${member}`, rewrites: linesOf(starts, last.end - 1, last.end), addsLine: own };
}

/** Applies a change to a text, in place: every line the change does not touch stays as it was written. Throws when the text does not hold what the change edits. */
export function applySuggestion(text: string, s: Suggestion): Applied {
  const firstPlaces = s.edits.map((e) => place(text, e));
  const before = [...new Set(firstPlaces.flatMap((p) => p.rewrites))].sort((a, b) => a - b);
  // Each edit is placed in the text the edits before it left, so that the offsets always fit.
  let out = text;
  for (const e of s.edits) {
    const p = place(out, e);
    out = out.slice(0, p.from) + p.insert + out.slice(p.to);
  }
  const starts = lineStarts(out);
  const reading = readJson(out);
  const changed = new Set<number>();
  const fresh = new Set<number>();
  s.edits.forEach((e, i) => {
    const span = reading.spans.get(e.at);
    if (span === undefined) return;
    const lines = linesOf(starts, span.name ?? span.start, span.end);
    if (firstPlaces[i]?.addsLine === true) {
      for (const l of lines) fresh.add(l);
      // The member before it gained a comma.
      changed.add((lines[0] as number) - 1);
    } else for (const l of lines) changed.add(l);
  });
  const allLines = text.split('\n');
  return {
    text: out,
    before: before.map((line) => ({ line, text: allLines[line - 1] ?? '' })),
    added: firstPlaces.filter((p) => p.addsLine).length,
    changed: [...changed].filter((l) => !fresh.has(l)).sort((a, b) => a - b),
    fresh: [...fresh].sort((a, b) => a - b),
  };
}

function listed(numbers: readonly number[]): string {
  const n = numbers.map(String);
  if (n.length <= 1) return n.join('');
  return `${n.slice(0, -1).join(', ')} and ${n[n.length - 1]}`;
}

/** The heading of the lines a change rewrites, as the card shows them before it: "Line 319 of the file, as it is now". */
export function beforeWords(a: Applied): string {
  const lines = a.before.map((l) => l.line);
  const head = lines.length === 1 ? `Line ${listed(lines)} of the file, as it is now` : `Lines ${listed(lines)} of the file, as they are now`;
  if (a.added === 0) return head;
  return `${head}; ${a.added === 1 ? 'a line is added after it' : `${a.added} lines are added`}`;
}

/** What changed, said after the change: "Line 187 changed and line 188 is new". */
export function afterWords(a: Applied): string {
  const changed = a.changed.length === 0 ? '' : `${a.changed.length === 1 ? 'Line' : 'Lines'} ${listed(a.changed)} changed`;
  const fresh = a.fresh.length === 0 ? '' : `${a.fresh.length === 1 ? 'line' : 'lines'} ${listed(a.fresh)} ${a.fresh.length === 1 ? 'is' : 'are'} new`;
  if (changed === '') return fresh.charAt(0).toUpperCase() + fresh.slice(1);
  return fresh === '' ? changed : `${changed} and ${fresh}`;
}
