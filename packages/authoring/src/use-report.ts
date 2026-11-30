/**
 * The use report: what happened when a draft was used for real, for the
 * model that wrote it. It is made from one record alone, the audit log the
 * host keeps in the draft's data folder for the app these tools run for the
 * person (in the chat and in the person's browser), and it records nothing
 * of its own about what a person does. A look runs in memory and never
 * reaches that log.
 *
 * Everything the report and its one-line note say is written here: fixed
 * sentences, the host's own error codes, counts, times and versions, and
 * names the format limits to the pattern of a name (an action's name, a
 * permission request's key, a part's name), each checked against that
 * pattern before it is printed. A name, a code, a time or a version that
 * does not fit is counted, never printed. No label, message, error text,
 * value or person's id from the record reaches the text.
 *
 * The log is read from disk, so the report is the same whichever process
 * answers: its sealed snapshot is read within a bound in bytes, checked
 * against its seal with the key beside it, and scanned within a bound in
 * records and in time; a record that is not of the shape the host writes is
 * skipped and counted. What the model has been shown is kept in a small
 * file of the drafts folder, written in one step under a lock of its own,
 * and only ever moved forward.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { ERROR_CODES } from '@openappdefinition/runtime';
import { MAX_DOCUMENT_BYTES } from './drafts.ts';
import type { Drafts } from './drafts.ts';
import { entryKind, readBounded, readBytesBounded, writeAtomic } from './drafts-files.ts';
import { takeLock } from './drafts-lock.ts';

/** The tool that gives the use report. */
export const USE_REPORT_TOOL = 'read_use_report';
/** The largest record of use read, in bytes; a larger one is not read, and the report says so. */
export const MAX_USE_RECORD_BYTES = 32 * 1024 * 1024;
/** The most records of the log scanned for one report: the newest ones. */
export const MAX_USE_ENTRIES = 50_000;
/** The longest one scan of the log may take, in milliseconds; a scan that reaches it stops, and the report says it was read in part. */
export const MAX_USE_SCAN_MS = 2000;
/** The longest use report, in characters. */
export const MAX_USE_REPORT_CHARS = 16_000;
/** The most lines each list of the report holds; the rest are counted. */
export const MAX_USE_LIST = 40;
/** The longest name, version or time printed, in characters. */
export const MAX_USE_NAME = 64;

/** The file of the drafts folder that keeps what the model was last shown of a draft's use; no draft name starts with a dot. */
export function shownFile(folder: string, name: string): string {
  return join(folder, `.${name}.use-shown.json`);
}

/** The lock the shown file is written under. */
function shownLock(folder: string, name: string): string {
  return join(folder, `.${name}.use.lock`);
}

/** The name pattern of the format (common.schema.json, `$defs/name`): the keys of actions, grants and parts. */
const NAME = /^(?!(?:true|false|null|in)$)[a-z][a-zA-Z0-9]*$/;
/** A semantic version (common.schema.json, `$defs/semver`): the version of a definition. */
const SEMVER = /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-(?:0|[1-9][0-9]*|[0-9]*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9][0-9]*|[0-9]*[a-zA-Z-][0-9a-zA-Z-]*))*)?(?:\+[0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*)?$/;
/** An app id (common.schema.json, `$defs/reverseDnsId`), as the host names an app's data folder by it. */
const APP_ID = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;
/** A time as the log writes it (common.schema.json, `$defs/datetime`). */
const DATETIME = /^[0-9]{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12][0-9]|3[01])T(?:[01][0-9]|2[0-3]):[0-5][0-9]:(?:[0-5][0-9]|60)(?:\.[0-9]+)?Z$/;
/** The codes the host itself gives a failure; a `fail` step's code is the app's own and is never printed. */
const HOST_CODES: ReadonlySet<string> = new Set(ERROR_CODES);
/** The kinds of record the host writes; a record of another kind is not of its shape. */
const KINDS: ReadonlySet<string> = new Set(['action', 'operation', 'event', 'egress', 'code', 'rule', 'flow', 'handler', 'timer', 'state', 'lifecycle', 'update', 'access', 'grant.issue', 'grant.delegate', 'grant.deny', 'grant.revoke']);
/** Stands for a version the record does not name in a form that can be printed. */
const UNNAMED = '';
/** Stands for a code of the app's own. */
const OWN = '';
const SHOWN_FORMAT = 'oad-use-shown';
const MAX_SHOWN_BYTES = 64 * 1024;
const MAX_SHOWN_IDS = 64;
const MAX_KEY_BYTES = 1024;

/** A thing that went wrong in use: a failed action or a declined permission request. */
interface Problem {
  id: string;
  at: string;
  version: string;
}

interface Group {
  count: number;
  last: string;
  /** The versions it happened in, by the order they were last seen in, newest last. */
  versions: Map<string, string>;
}

interface VersionUse {
  runs: number;
  failed: number;
  /** When it was last started, or its first record when no start of it is kept. */
  seen: string;
  /** The place of that record among the records read: of two versions seen at the same time, the later place is the newer. */
  place: number;
}

/** What the record of a draft's use says, as far as it can be printed. */
export interface UseSummary {
  instance: string | undefined;
  /** The time of the first record of the app that was read. */
  begins: string | undefined;
  runs: number;
  failed: number;
  firstRun: string | undefined;
  lastRun: string | undefined;
  people: number;
  /** Failed actions, by name and code (the code `OWN` for the app's own). */
  failures: Map<string, Map<string, Group>>;
  /** Failures whose action the record names in no form that can be printed. */
  unnamedFailures: number;
  /** Declined permission requests, by key. */
  declines: Map<string, Group>;
  /** Declines whose request the record names in no form that can be printed. */
  unnamedDeclines: number;
  /** The actions of the app itself (not of its parts) that ran, or began to. */
  ran: Set<string>;
  /** How many times one of the page's handlers ran to its end: a press, a pick or a move a person made that the app handles, with or without an action. */
  handlers: number;
  versions: Map<string, VersionUse>;
  problems: Problem[];
  /** Records that are not of the shape the host writes. */
  skipped: number;
  /** Names, versions and times that do not fit their pattern, counted where they would have been printed. */
  unprintable: number;
  /** Failures with a code of the app's own. */
  ownCodes: number;
  /** Older records are no longer in the log, or were not read. */
  dropped: boolean;
  /** The scan stopped at its time bound. */
  partial: boolean;
}

export type UseRead =
  | { state: 'none' }
  | { state: 'unreadable'; why: 'too-large' | 'link' | 'damaged' | 'unsealed' }
  | { state: 'read'; summary: UseSummary };

/** What the model was last shown of a draft's use: the newest problem shown, by its time, and the problems of that time. */
export interface Shown {
  instance: string;
  at: string;
  ids: string[];
}

function plain(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function own(o: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(o, key) ? o[key] : undefined;
}

/** A time that can be printed, or undefined. */
function timeOf(v: unknown): string | undefined {
  return typeof v === 'string' && v.length <= MAX_USE_NAME && DATETIME.test(v) ? v : undefined;
}

/** A name of the format that can be printed, or undefined. */
function nameOf(v: unknown): string | undefined {
  return typeof v === 'string' && v.length <= MAX_USE_NAME && NAME.test(v) ? v : undefined;
}

/** A version that can be printed, or undefined. */
export function versionOf(v: unknown): string | undefined {
  return typeof v === 'string' && v.length <= MAX_USE_NAME && SEMVER.test(v) ? v : undefined;
}

/** Whether a string is an app id the host names a data folder by. */
export function isAppId(v: unknown): v is string {
  return typeof v === 'string' && v.length <= 255 && APP_ID.test(v);
}

/**
 * A name of something in a part path: the part names and the name joined
 * with dots, each a name of the format; undefined when any is not, or the
 * whole is longer than a printed name may be. `inApp` is true for the app's
 * own (an empty part path).
 */
function pathName(data: Record<string, unknown>, key: string): { name: string; inApp: boolean } | undefined {
  const name = nameOf(own(data, key));
  if (name === undefined) return undefined;
  const part = own(data, 'part');
  if (part === undefined) return { name, inApp: true };
  if (!Array.isArray(part) || part.length > 8) return undefined;
  const segments: string[] = [];
  for (const p of part) {
    const n = nameOf(p);
    if (n === undefined) return undefined;
    segments.push(n);
  }
  const whole = [...segments, name].join('.');
  return whole.length <= MAX_USE_NAME * 2 ? { name: whole, inApp: segments.length === 0 } : undefined;
}

/** The person a principal is or acts for, by id, never printed; undefined for the app's own work. */
function personOf(p: unknown, depth = 0): string | undefined {
  if (!plain(p) || depth > 4) return undefined;
  const kind = own(p, 'kind');
  const id = own(p, 'id');
  if (kind === 'person' && typeof id === 'string' && id.length <= 256) return id;
  return personOf(own(p, 'onBehalfOf'), depth + 1);
}

function emptySummary(): UseSummary {
  return {
    instance: undefined,
    begins: undefined,
    runs: 0,
    failed: 0,
    firstRun: undefined,
    lastRun: undefined,
    people: 0,
    failures: new Map(),
    unnamedFailures: 0,
    declines: new Map(),
    unnamedDeclines: 0,
    ran: new Set(),
    handlers: 0,
    versions: new Map(),
    problems: [],
    skipped: 0,
    unprintable: 0,
    ownCodes: 0,
    dropped: false,
    partial: false,
  };
}

function addTo(group: Group | undefined, at: string, version: string): Group {
  const g = group ?? { count: 0, last: at, versions: new Map<string, string>() };
  g.count++;
  if (at > g.last) g.last = at;
  g.versions.delete(version);
  g.versions.set(version, at);
  return g;
}

/**
 * Scans the entries of an audit snapshot for one app, oldest first, within
 * `MAX_USE_ENTRIES` and `deadline`. Nothing in an entry is used but what is
 * checked here.
 */
export function summarize(entries: readonly unknown[], appId: string, deadline: number, now: () => number = Date.now): UseSummary {
  const s = emptySummary();
  const people = new Set<string>();
  let start = 0;
  if (entries.length > MAX_USE_ENTRIES) {
    start = entries.length - MAX_USE_ENTRIES;
    s.dropped = true;
  }
  let version = UNNAMED;
  const versionAt = (at: string, place: number): VersionUse => {
    let v = s.versions.get(version);
    if (v === undefined) {
      v = { runs: 0, failed: 0, seen: at, place };
      s.versions.set(version, v);
    }
    return v;
  };
  for (let i = start; i < entries.length; i++) {
    if ((i - start) % 256 === 255 && now() > deadline) {
      s.partial = true;
      break;
    }
    const e = entries[i];
    if (!plain(e)) {
      s.skipped++;
      continue;
    }
    const id = own(e, 'id');
    const at = timeOf(own(e, 'at'));
    const kind = own(e, 'kind');
    const outcome = own(e, 'outcome');
    const app = own(e, 'app');
    if (typeof id !== 'string' || id.length === 0 || id.length > 256 || at === undefined || typeof kind !== 'string' || !KINDS.has(kind) || (outcome !== 'ok' && outcome !== 'error') || (app !== null && !plain(app))) {
      s.skipped++;
      continue;
    }
    // A record of the host itself, or of another app, says nothing of this one.
    if (app === null || own(app, 'id') !== appId) continue;
    const instance = own(app, 'instance');
    if (typeof instance === 'string' && instance.length <= 256) s.instance = instance;
    s.begins ??= at;
    if (own(e, 'evicted') === true) {
      s.dropped = true;
      continue;
    }
    const data = own(e, 'data');
    if (kind === 'lifecycle' || kind === 'update') {
      if (!plain(data)) continue;
      const named = kind === 'lifecycle' ? (own(data, 'event') === 'load' ? own(data, 'version') : undefined) : own(data, 'toVersion');
      if (named === undefined) continue;
      const v = versionOf(named);
      if (v === undefined) s.unprintable++;
      version = v ?? UNNAMED;
      const use = versionAt(at, i);
      if (at >= use.seen) {
        use.seen = at;
        use.place = i;
      }
      continue;
    }
    if (kind === 'handler') {
      // A handler's steps may run no action at all (a list that keeps the order a person gave it, for one): its runs are counted, and nothing of it is named.
      if (plain(data) && own(data, 'phase') === 'result') {
        s.handlers++;
        const person = personOf(own(e, 'principal'));
        if (person !== undefined) people.add(person);
      }
      continue;
    }
    if (kind === 'action') {
      if (!plain(data)) {
        s.skipped++;
        continue;
      }
      const phase = own(data, 'phase');
      const named = pathName(data, 'action');
      if (named?.inApp === true) s.ran.add(named.name);
      if (phase === 'invoke') continue;
      if (named === undefined && own(data, 'action') !== undefined) s.unprintable++;
      s.runs++;
      s.firstRun ??= at;
      s.lastRun = at;
      const person = personOf(own(e, 'principal'));
      if (person !== undefined) people.add(person);
      const use = versionAt(at, i);
      use.runs++;
      if (outcome !== 'error') continue;
      s.failed++;
      use.failed++;
      s.problems.push({ id, at, version });
      const error = own(e, 'error');
      const code = plain(error) ? own(error, 'code') : undefined;
      const known = typeof code === 'string' && HOST_CODES.has(code) ? code : OWN;
      if (known === OWN) s.ownCodes++;
      if (named === undefined) {
        s.unnamedFailures++;
        continue;
      }
      let byCode = s.failures.get(named.name);
      if (byCode === undefined) {
        byCode = new Map();
        s.failures.set(named.name, byCode);
      }
      byCode.set(known, addTo(byCode.get(known), at, version));
      continue;
    }
    if (kind === 'grant.deny') {
      // A decline a person answered: the host writes one with the decision, and marks one nobody answered.
      if (!plain(data) || outcome !== 'ok' || own(data, 'decision') !== 'declined' || own(data, 'answered') === false) continue;
      s.problems.push({ id, at, version });
      const named = pathName(data, 'request');
      if (named === undefined) {
        s.unprintable++;
        s.unnamedDeclines++;
        continue;
      }
      s.declines.set(named.name, addTo(s.declines.get(named.name), at, version));
    }
  }
  s.people = people.size;
  return s;
}

/** Reads the sealing key the host keeps beside its data, or undefined. */
async function sealKey(data: string): Promise<Buffer | undefined> {
  let text: string | undefined;
  try {
    text = await readBounded(join(data, 'seal.key'), MAX_KEY_BYTES, 'The sealing key');
  } catch {
    return undefined;
  }
  const t = text?.trim();
  if (t === undefined || !/^[A-Za-z0-9_-]{43}$/.test(t)) return undefined;
  const bytes = Buffer.from(t, 'base64url');
  return bytes.byteLength === 32 ? bytes : undefined;
}

/** The text of a sealed snapshot whose seal holds under `key`, or undefined. */
function opened(sealed: unknown, key: Buffer): string | undefined {
  if (!plain(sealed) || own(sealed, 'format') !== 'oad-sealed' || own(sealed, 'version') !== 1) return undefined;
  const text = own(sealed, 'text');
  const mac = own(sealed, 'mac');
  const sequence = own(sealed, 'sequence');
  if (typeof text !== 'string' || typeof mac !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(mac)) return undefined;
  if (sequence !== undefined && !(typeof sequence === 'number' && Number.isSafeInteger(sequence) && sequence >= 0)) return undefined;
  const tag = Buffer.from(mac, 'base64url');
  const expected = createHmac('sha256', key)
    .update(`oad-sealed/1\n${sequence === undefined ? '-' : String(sequence)}\n`, 'utf8')
    .update(text, 'utf8')
    .digest();
  return tag.byteLength === expected.byteLength && timingSafeEqual(tag, expected) ? text : undefined;
}

/** The record of use of the app `appId` in the host's data folder `data`, read within its bounds. */
export async function readUse(data: string, appId: string, now: () => number = Date.now): Promise<UseRead> {
  if (!isAppId(appId)) return { state: 'none' };
  // Every folder on the way is the folder itself: a link could lead to another app's record.
  for (const folder of [data, join(data, 'apps'), join(data, 'apps', appId)]) {
    const kind = await entryKind(folder);
    if (kind === 'missing') return { state: 'none' };
    if (kind !== 'folder') return { state: 'unreadable', why: 'link' };
  }
  let bytes: Buffer | undefined;
  try {
    bytes = await readBytesBounded(join(data, 'apps', appId, 'audit.json'), MAX_USE_RECORD_BYTES, 'The record of use');
  } catch (e) {
    const code = (e as { code?: unknown }).code;
    return { state: 'unreadable', why: code === 'too-large' ? 'too-large' : code === 'link' ? 'link' : 'damaged' };
  }
  if (bytes === undefined) return { state: 'none' };
  const deadline = now() + MAX_USE_SCAN_MS;
  let sealed: unknown;
  try {
    sealed = JSON.parse(bytes.toString('utf8'));
  } catch {
    return { state: 'unreadable', why: 'damaged' };
  }
  const key = await sealKey(data);
  if (key === undefined) return { state: 'unreadable', why: 'unsealed' };
  const text = opened(sealed, key);
  if (text === undefined) return { state: 'unreadable', why: 'unsealed' };
  let snapshot: unknown;
  try {
    snapshot = JSON.parse(text);
  } catch {
    return { state: 'unreadable', why: 'damaged' };
  }
  if (!plain(snapshot) || own(snapshot, 'format') !== 'oad-audit' || !Array.isArray(own(snapshot, 'entries'))) return { state: 'unreadable', why: 'damaged' };
  return { state: 'read', summary: summarize(own(snapshot, 'entries') as unknown[], appId, deadline, now) };
}

/** The app id and the app's own actions, from a draft's definition as it is on disk; undefined when it cannot be read. */
async function definitionOf(path: string): Promise<{ id: string; actions: string[] } | undefined> {
  let text: string | undefined;
  try {
    text = await readBounded(path, MAX_DOCUMENT_BYTES, 'The definition');
  } catch {
    return undefined;
  }
  if (text === undefined) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!plain(value) || !isAppId(own(value, 'id'))) return undefined;
  const actions = own(value, 'actions');
  // The names are printed only as names of the format; the others are counted where they are listed.
  return { id: own(value, 'id') as string, actions: plain(actions) ? Object.keys(actions) : [] };
}

/** Reads the shown file of a draft; undefined when there is none or it is not of its shape. */
export async function readShown(folder: string, name: string): Promise<Shown | undefined> {
  let text: string | undefined;
  try {
    text = await readBounded(shownFile(folder, name), MAX_SHOWN_BYTES, 'The record of what was shown');
  } catch {
    return undefined;
  }
  if (text === undefined) return undefined;
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!plain(v) || own(v, 'format') !== SHOWN_FORMAT || own(v, 'version') !== 1) return undefined;
  const instance = own(v, 'instance');
  const at = timeOf(own(v, 'at'));
  const ids = own(v, 'ids');
  if (typeof instance !== 'string' || instance.length > 256 || at === undefined || !Array.isArray(ids) || ids.length > MAX_SHOWN_IDS || !ids.every((i) => typeof i === 'string' && i.length <= 256)) return undefined;
  return { instance, at, ids: ids as string[] };
}

/** Whether a problem is newer than what was shown. */
function unshown(p: Problem, shown: Shown | undefined, instance: string | undefined): boolean {
  if (shown === undefined || shown.instance !== instance) return true;
  return p.at > shown.at || (p.at === shown.at && !shown.ids.includes(p.id));
}

/** What a report that shows `summary` has shown: the newest problem time and the problems of that time. */
function shownBy(summary: UseSummary): Shown | undefined {
  if (summary.instance === undefined || summary.problems.length === 0) return undefined;
  let at = '';
  for (const p of summary.problems) if (p.at > at) at = p.at;
  const ids = summary.problems.filter((p) => p.at === at).map((p) => p.id).slice(0, MAX_SHOWN_IDS);
  return { instance: summary.instance, at, ids };
}

/**
 * Records that a report showed `summary`, moving the shown file forward
 * only: a file that already holds a later time, from another process, is
 * kept. Written under the file's own lock; when the lock cannot be had in
 * time nothing is written, and the note is given once more.
 */
export async function markShown(folder: string, name: string, summary: UseSummary): Promise<void> {
  const next = shownBy(summary);
  if (next === undefined) return;
  const lock = await takeLock(shownLock(folder, name));
  if (!lock.ok) return;
  try {
    const before = await readShown(folder, name);
    let kept = next;
    if (before !== undefined && before.instance === next.instance) {
      if (before.at > next.at) kept = before;
      else if (before.at === next.at) kept = { ...next, ids: [...new Set([...before.ids, ...next.ids])].slice(0, MAX_SHOWN_IDS) };
    }
    await writeAtomic(shownFile(folder, name), `${JSON.stringify({ format: SHOWN_FORMAT, version: 1, ...kept })}\n`);
  } catch {
    // What was shown is a convenience: when it cannot be written, the note is given again.
  } finally {
    await lock.release();
  }
}

/** One record read for each path: its file's identity and what was read, so that a record that did not change is not read again. */
const cache = new Map<string, { stamp: string; read: UseRead }>();
const MAX_CACHED = 16;

/** The record of use of a draft, read from disk: from the cache while neither the record nor its key changed. */
export async function useOf(drafts: Drafts, name: string, now: () => number = Date.now): Promise<{ read: UseRead; actions: string[] } | undefined> {
  const files = drafts.files(name);
  const definition = await definitionOf(files.definition);
  if (definition === undefined) return undefined;
  const record = join(files.data, 'apps', definition.id, 'audit.json');
  let stamp: string;
  try {
    const [a, k] = await Promise.all([stat(record, { bigint: true }), stat(join(files.data, 'seal.key'), { bigint: true }).catch(() => undefined)]);
    stamp = `${a.ino}:${a.size}:${a.mtimeNs}:${a.ctimeNs}:${k?.ino ?? ''}:${k?.mtimeNs ?? ''}`;
  } catch {
    stamp = 'missing';
  }
  const hit = cache.get(record);
  if (hit !== undefined && hit.stamp === stamp && stamp !== 'missing') return { read: hit.read, actions: definition.actions };
  const read = stamp === 'missing' ? ({ state: 'none' } as const) : await readUse(files.data, definition.id, now);
  cache.delete(record);
  if (stamp !== 'missing') cache.set(record, { stamp, read });
  while (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value as string);
  return { read, actions: definition.actions };
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

function times(n: number): string {
  return n === 1 ? 'once' : `${n} times`;
}

/** The versions of a group, newest first, as printed. */
function versionWords(g: Group): string {
  const list = [...g.versions.keys()].reverse();
  const named = list.filter((v) => v !== UNNAMED);
  const words = named.length === 0 ? 'in a version the record does not name' : `in ${named.length === 1 ? 'version' : 'versions'} ${named.join(', ')}`;
  return named.length < list.length && named.length > 0 ? `${words} and a version the record does not name` : words;
}

/**
 * The one line that ends the result of a tool about a draft while the model
 * has not been shown something that went wrong in use; undefined when there
 * is nothing it has not been shown.
 */
export function useLine(read: UseRead, shown: Shown | undefined): string | undefined {
  if (read.state !== 'read') return undefined;
  const s = read.summary;
  const fresh = s.problems.filter((p) => unshown(p, shown, s.instance));
  if (fresh.length === 0) return undefined;
  let first = fresh[0]!;
  for (const p of fresh) if (p.at < first.at) first = p;
  const since = first.version === UNNAMED ? 'since a version the record does not name' : `since version ${first.version}`;
  return `In real use, ${plural(fresh.length, 'thing', 'things')} went wrong (failed actions or declined permissions) ${since} that you have not been shown; ${USE_REPORT_TOOL} tells which.`;
}

/** The use report of a draft as text, at most `MAX_USE_REPORT_CHARS` long. */
export function useReportText(name: string, read: UseRead, actions: readonly string[], shown: Shown | undefined): string {
  const head = `Use report of "${name}": what happened when it was used for real, in the chat or in the person's browser, as the host's record of it says; a look is not counted. It gives the host's codes, counts, times and versions, and the names of actions and permission requests; never what a person typed or what the app says.`;
  if (read.state === 'none') return `${head}\n"${name}" has not been used: the host holds no record of its use.`;
  if (read.state === 'unreadable') {
    const why =
      read.why === 'too-large'
        ? `the record is larger than the ${MAX_USE_RECORD_BYTES} bytes this report reads`
        : read.why === 'link'
          ? 'a folder or file on its way is a symbolic link, which these tools do not follow'
          : read.why === 'unsealed'
            ? 'it did not pass its seal check: it was changed outside the host, or its key is missing'
            : 'it is damaged';
    return `${head}\nThe record of use of "${name}" could not be read, since ${why}; nothing is reported from it.`;
  }
  const s = read.summary;
  if (s.runs === 0 && s.problems.length === 0 && s.handlers === 0) {
    return `${head}\n"${name}" has not been used: no action ran in use${s.begins === undefined ? '' : ` since the record begins, at ${s.begins}`}, and no permission request was declined.`;
  }
  const lines = [head];
  const fresh = s.problems.filter((p) => unshown(p, shown, s.instance)).length;
  const told = s.problems.length === 0 ? '' : fresh === s.problems.length ? ' You have not been shown any of what went wrong before.' : fresh === 0 ? ' You have been shown all of what went wrong before.' : ` ${fresh} of what went wrong you have not been shown before.`;
  lines.push(
    `In all, ${plural(s.runs, 'action', 'actions')} ran in use${s.firstRun === undefined ? '' : `, from ${s.firstRun} to ${s.lastRun}`}, by ${plural(s.people, 'person', 'people')}: ${s.failed} failed. ${plural(s.problems.length - s.failed, 'permission request was', 'permission requests were')} declined.${told}`,
  );
  if (s.handlers > 0) lines.push(`The page's handlers ran ${s.handlers === 1 ? 'once' : `${s.handlers} times`} in use: what a person pressed, picked or moved that the app handles, with or without an action.`);
  const versions = [...s.versions.entries()].filter(([, v]) => v.runs > 0).sort((a, b) => (a[1].seen < b[1].seen ? 1 : a[1].seen > b[1].seen ? -1 : b[1].place - a[1].place));
  if (versions.length > 0) {
    lines.push('', 'Actions that ran, by version, newest first:');
    for (const [v, use] of versions.slice(0, MAX_USE_LIST)) lines.push(`- ${v === UNNAMED ? 'a version the record does not name' : `version ${v}`}: ${use.runs} ran, ${use.failed === 0 ? 'none failed' : `${use.failed} failed`}`);
    if (versions.length > MAX_USE_LIST) lines.push(`- and ${versions.length - MAX_USE_LIST} more versions`);
  }
  const failures: { name: string; code: string; g: Group }[] = [];
  for (const [action, byCode] of s.failures) for (const [code, g] of byCode) failures.push({ name: action, code, g });
  failures.sort((a, b) => (a.g.last < b.g.last ? 1 : a.g.last > b.g.last ? -1 : 0));
  if (failures.length > 0 || s.unnamedFailures > 0) {
    lines.push('', 'Actions that failed, the latest first: the action, the host\'s code, how many times, in which versions, when last:');
    for (const f of failures.slice(0, MAX_USE_LIST)) lines.push(`- ${f.name}: ${f.code === OWN ? 'a code of the app\'s own, from a fail step' : f.code}, ${times(f.g.count)}, ${versionWords(f.g)}, last at ${f.g.last}`);
    if (failures.length > MAX_USE_LIST) lines.push(`- and ${failures.length - MAX_USE_LIST} more`);
    if (s.unnamedFailures > 0) lines.push(`- ${plural(s.unnamedFailures, 'failure of an action', 'failures of actions')} the record names in no form that can be printed`);
  }
  if (failures.some((f) => f.code === 'action.declined')) {
    lines.push('action.declined means the action asks for a confirmation and it was not given: the person said no, did not answer in time, or nobody could be asked. The record does not tell these apart.');
  }
  const declines = [...s.declines.entries()].sort((a, b) => (a[1].last < b[1].last ? 1 : a[1].last > b[1].last ? -1 : 0));
  if (declines.length > 0 || s.unnamedDeclines > 0) {
    lines.push('', 'Permission requests the person declined, by key, the latest first:');
    for (const [key, g] of declines.slice(0, MAX_USE_LIST)) lines.push(`- ${key}: ${times(g.count)}, ${versionWords(g)}, last at ${g.last}`);
    if (declines.length > MAX_USE_LIST) lines.push(`- and ${declines.length - MAX_USE_LIST} more`);
    if (s.unnamedDeclines > 0) lines.push(`- ${plural(s.unnamedDeclines, 'decline of a request', 'declines of requests')} the record names in no form that can be printed`);
  }
  const offered = actions.filter((a) => nameOf(a) !== undefined);
  const never = offered.filter((a) => !s.ran.has(a));
  const unnamedOffered = actions.length - offered.length;
  if (never.length > 0) {
    const shownNames = never.slice(0, MAX_USE_LIST);
    lines.push('', `Actions the app offers that never ran in use${s.dropped || s.partial ? ' in the records read' : ''}: ${shownNames.join(', ')}${never.length > shownNames.length ? `, and ${never.length - shownNames.length} more` : ''}.`);
  }
  const notes: string[] = [];
  if (s.dropped) notes.push('The host keeps the newest records of ordinary use only, and older ones are no longer there or were not read, so use before then is not counted.');
  if (s.partial) notes.push(`The record was read in part: its scan reached the bound of ${MAX_USE_SCAN_MS} ms.`);
  if (s.skipped > 0) notes.push(`${plural(s.skipped, 'record was', 'records were')} skipped as not of the shape the host writes.`);
  const unprintable = s.unprintable + unnamedOffered;
  if (unprintable > 0) notes.push(`${plural(unprintable, 'name or version was', 'names or versions were')} left out since ${unprintable === 1 ? 'it does' : 'they do'} not fit the pattern the format gives ${unprintable === 1 ? 'it' : 'them'}.`);
  if (s.ownCodes > 0) notes.push('A code of the app\'s own is not printed: the host prints only its own codes.');
  if (notes.length > 0) lines.push('', ...notes);
  const text = lines.join('\n');
  if (text.length <= MAX_USE_REPORT_CHARS) return text;
  const mark = `\n[cut at ${MAX_USE_REPORT_CHARS} characters; the counts above are whole]`;
  return `${text.slice(0, MAX_USE_REPORT_CHARS - mark.length)}${mark}`;
}
