/**
 * What changed since an agent last asked, for a chat product that calls
 * tools but does not listen for the adapter's notifications. The adapter
 * keeps, for one connection, the names of the state entries that changed,
 * the events that happened and the agent's own calls that failed, each with
 * a number in one sequence; a marker names a point in that sequence.
 *
 * Only names, counts, the host's codes and times are kept and given, never
 * a value: an entry's name when it fits the pattern of an exposed name, an
 * event's when it fits the pattern of an agent event, a tool's when it fits
 * the pattern the adapter makes tool names by, a code only when it is one
 * the host itself gives, and a time only when it is a UTC date and time.
 * What the agent may read is decided by the adapter's own view at the
 * moment of each change and again at the moment of each answer.
 *
 * The marker is made here and is short: the connection's own random tag
 * and a number. A marker that is not of that shape, is of another
 * connection, is ahead of the sequence or is older than what is kept is
 * answered with a fixed text that says to read again from the start; a
 * first question, without a marker, after more has happened than is kept,
 * with a second fixed text that says so. Every answer is bounded by what is
 * kept, which is bounded.
 */
import { ERROR_CODES } from '@openappdefinition/runtime';

/**
 * The tool that tells what changed since a marker. Its name has an
 * underscore, which no tool the adapter makes from an action name can have.
 */
export const CHANGES_TOOL = 'host_changes';
/** The agent's failed calls kept for one connection, the newest. */
export const MAX_CHANGE_FAILURES = 100;
/** Names of entries kept, at most: more than a definition can expose. */
export const MAX_CHANGE_ENTRIES = 10_000;
/** The most items each list of an answer holds; the rest are counted. */
export const MAX_CHANGES_LISTED = 50;
/** The longest marker taken. */
export const MAX_MARKER_LENGTH = 64;

/** A name of the format (common.schema.json, `$defs/name`), as a part of a larger pattern. */
const NAME = '(?!(?:true|false|null|in)(?![a-zA-Z0-9]))[a-z][a-zA-Z0-9]*';
/** A readable entry's name: a name, or part.name (definition.schema.json, `$defs/exposedName`). */
export const ENTRY_NAME = new RegExp(`^${NAME}(?:\\.${NAME})?$`);
/** An event agents may observe (definition.schema.json, `$defs/agentSurface`, `events.include` items). */
export const EVENT_NAME = /^(?:flow:(?!(?:true|false|null|in)$)[a-z][a-zA-Z0-9]*|(?!(?:true|false|null|in)(?![a-zA-Z0-9]))[a-z][a-zA-Z0-9]*(?:\.(?!(?:true|false|null|in)$)[a-z][a-zA-Z0-9]*)?)$/;
/** A tool name the adapter makes from an action name: the names of its part path and the action, joined with hyphens. */
export const TOOL_NAME = new RegExp(`^${NAME}(?:-${NAME})*$`);
/** A UTC date and time (common.schema.json, `$defs/datetime`). */
const DATETIME = /^[0-9]{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12][0-9]|3[01])T(?:[01][0-9]|2[0-3]):[0-5][0-9]:(?:[0-5][0-9]|60)(?:\.[0-9]+)?Z$/;
const HOST_CODES: ReadonlySet<string> = new Set(ERROR_CODES);
const MARKER = /^c1\.([0-9a-f]{16})\.(0|[1-9][0-9]{0,14})$/;
const MAX_NAME = 256;

/** The fixed answer to a marker that cannot be answered. */
export const RESET_NOTE =
  'This marker is unknown, too old or of another connection, so what changed since it cannot be told. Read again from the start through the resources and tools you have, then ask with the marker given here.';

/** The fixed answer to a first question, without a marker, when more has happened on the connection than is kept. */
export const START_RESET_NOTE =
  'More has happened on this connection than is kept, so what changed since its start cannot be told in full. Read from the start through the resources and tools you have, then ask with the marker given here.';

export type ChangesAnswer =
  | { marker: string; reset: true; note: string }
  | {
      marker: string;
      changed: { entry: string; at: string | null }[];
      changedMore: number;
      events: { event: string; count: number; last: string | null }[];
      eventsMore: number;
      failed: { tool: string; code: string | null; count: number; last: string | null }[];
      failedMore: number;
      /** Failed calls of a tool this connection does not offer, whose name is not given. */
      failedUnnamed: number;
    };

function timeOf(at: unknown): string | null {
  return typeof at === 'string' && at.length <= 64 && DATETIME.test(at) ? at : null;
}

function fits(pattern: RegExp, name: unknown): name is string {
  return typeof name === 'string' && name.length <= MAX_NAME && pattern.test(name);
}

function randomTag(): string {
  const bytes = new Uint8Array(8);
  globalThis.crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** One connection's record of what changed, bounded, with nothing in it but names, codes and times. */
export class ChangeLedger {
  private readonly tag: string;
  private readonly maxEvents: number;
  private tick = 0;
  /** The number of the newest item no longer kept: a marker before it is too old. */
  private floor = 0;
  private readonly entries = new Map<string, { tick: number; at: string | null }>();
  private readonly events: { tick: number; name: string; at: string | null }[] = [];
  private readonly failures: { tick: number; tool: string | undefined; code: string | null; at: string | null }[] = [];

  constructor(maxEvents: number, tag: string = randomTag()) {
    this.maxEvents = maxEvents;
    this.tag = tag;
  }

  /** A readable entry changed. A name that does not fit is not kept. */
  entryChanged(name: unknown, at: unknown): void {
    if (!fits(ENTRY_NAME, name)) return;
    if (!this.entries.has(name) && this.entries.size >= MAX_CHANGE_ENTRIES) return;
    this.entries.delete(name);
    this.entries.set(name, { tick: ++this.tick, at: timeOf(at) });
  }

  /** An event the agent may observe happened. */
  event(name: unknown, at: unknown): void {
    if (!fits(EVENT_NAME, name)) return;
    this.events.push({ tick: ++this.tick, name, at: timeOf(at) });
    while (this.events.length > this.maxEvents) this.floor = Math.max(this.floor, this.events.shift()!.tick);
  }

  /** A call of the agent failed: of `tool`, when it is a tool the connection offers, with the code it was answered with. */
  failed(tool: string | undefined, code: unknown, at: unknown): void {
    this.failures.push({ tick: ++this.tick, tool: fits(TOOL_NAME, tool) || tool === 'host_add_file' ? tool : undefined, code: typeof code === 'string' && HOST_CODES.has(code) ? code : null, at: timeOf(at) });
    while (this.failures.length > MAX_CHANGE_FAILURES) this.floor = Math.max(this.floor, this.failures.shift()!.tick);
  }

  /** The marker of this moment. */
  marker(): string {
    return `c1.${this.tag}.${this.tick}`;
  }

  /**
   * What changed after `since` (from the start of the connection when it is
   * undefined): the entries for which `readable` is true now, the events
   * when `events` is true, and the agent's failed calls; or a fixed
   * answer when the marker cannot be answered, or when no marker is given
   * and some of what happened since the start is no longer kept.
   */
  since(since: unknown, readable: (entry: string) => boolean, events: boolean): ChangesAnswer {
    const marker = this.marker();
    let from = 0;
    if (since !== undefined) {
      const m = typeof since === 'string' && since.length <= MAX_MARKER_LENGTH ? MARKER.exec(since) : null;
      const n = m === null ? NaN : Number(m[2]);
      if (m === null || m[1] !== this.tag || !Number.isSafeInteger(n) || n > this.tick) return { marker, reset: true, note: RESET_NOTE };
      from = n;
    }
    if (from < this.floor) return { marker, reset: true, note: since === undefined ? START_RESET_NOTE : RESET_NOTE };
    const changed = [...this.entries.entries()].filter(([name, c]) => c.tick > from && readable(name)).sort((a, b) => a[1].tick - b[1].tick);
    const byEvent = new Map<string, { count: number; last: string | null; tick: number }>();
    if (events) {
      for (const e of this.events) {
        if (e.tick <= from) continue;
        const g = byEvent.get(e.name) ?? { count: 0, last: null, tick: 0 };
        g.count++;
        g.last = e.at ?? g.last;
        g.tick = e.tick;
        byEvent.set(e.name, g);
      }
    }
    const byCall = new Map<string, { tool: string; code: string | null; count: number; last: string | null; tick: number }>();
    let unnamed = 0;
    for (const f of this.failures) {
      if (f.tick <= from) continue;
      if (f.tool === undefined) {
        unnamed++;
        continue;
      }
      const key = JSON.stringify([f.tool, f.code]);
      const g = byCall.get(key) ?? { tool: f.tool, code: f.code, count: 0, last: null, tick: 0 };
      g.count++;
      g.last = f.at ?? g.last;
      g.tick = f.tick;
      byCall.set(key, g);
    }
    const eventList = [...byEvent.entries()].sort((a, b) => a[1].tick - b[1].tick);
    const callList = [...byCall.values()].sort((a, b) => a.tick - b.tick);
    const newest = <T>(list: T[]): T[] => list.slice(Math.max(0, list.length - MAX_CHANGES_LISTED));
    return {
      marker,
      changed: newest(changed).map(([entry, c]) => ({ entry, at: c.at })),
      changedMore: Math.max(0, changed.length - MAX_CHANGES_LISTED),
      events: newest(eventList).map(([event, g]) => ({ event, count: g.count, last: g.last })),
      eventsMore: Math.max(0, eventList.length - MAX_CHANGES_LISTED),
      failed: newest(callList).map((g) => ({ tool: g.tool, code: g.code, count: g.count, last: g.last })),
      failedMore: Math.max(0, callList.length - MAX_CHANGES_LISTED),
      failedUnnamed: unnamed,
    };
  }
}
