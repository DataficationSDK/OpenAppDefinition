/**
 * The audit trail of core section 15: an append-only log of what an app
 * instance did, who caused it and what it led to.
 *
 * Retention is bounded. Records of grants (issue, delegation, revocation,
 * access given, and declines a person answered) and of updates are kept
 * for the life of the log; see `keptForLife`. Every other record is
 * ordinary: when more than `maxRecords` ordinary records are held, the
 * oldest is evicted, so a principal that provokes refusals in a loop can
 * never make the log grow without bound. An evicted record that some
 * retained record still names as its `cause` is replaced by a tombstone
 * that keeps its identity, time, app, kind, principal and outcome but drops
 * its `data` and `error`. Tombstone chains are collapsed so that a retained
 * record reaches the oldest known cause in at most two tombstone steps; a
 * tombstone's `omitted` counts the evicted records that were skipped.
 *
 * Records can be coalesced as they are appended (`append` with
 * `coalesce`): `every` firings under a minute apart become one `timer`
 * record per minute with a `count`, and successive writes from one binding
 * become one `state` record. The caller decides when to coalesce.
 *
 * `readFor` gives a reader the records it may see, already reduced: in full
 * or in outline, as decided by `OUTLINE_FIELDS`.
 */

import type { AppRef, PrincipalKind } from './model.ts';
import { addDuration, canonicalDateTime, isPositiveDuration, parseDuration, toMs } from './time.ts';
import {
  PRINCIPAL_KINDS,
  cloneJson,
  deepFreeze,
  isId,
  isPlainObject,
  onlyKeys,
  own,
  readAppRef,
  sameApp,
} from './validate.ts';

/** Every record kind of core section 15. The list is closed. */
export const AUDIT_KINDS = [
  'action',
  'operation',
  'event',
  'egress',
  'code',
  'rule',
  'flow',
  'handler',
  'timer',
  'state',
  'lifecycle',
  'update',
  'access',
  'grant.issue',
  'grant.delegate',
  'grant.deny',
  'grant.revoke',
] as const;

export type AuditKind = (typeof AUDIT_KINDS)[number];
export type AuditOutcome = 'ok' | 'error';
export type AuditSurface = 'visual' | 'voice' | 'agent';

/** The acting principal as recorded: identity and the chain it acts for. */
export interface AuditPrincipal {
  id: string;
  kind: PrincipalKind;
  name?: string;
  onBehalfOf?: AuditPrincipal;
}

/** What a caller supplies to `append`. The log assigns `id` and `at`. */
export interface AuditInput {
  /** The app instance, or `null` for an event that belongs to no single app (such as issuing an authority grant). */
  app: AppRef | null;
  kind: AuditKind;
  principal?: AuditPrincipal | { id: string; kind: PrincipalKind; name?: string; onBehalfOf?: unknown } | null;
  surface?: AuditSurface | null;
  /** Id of the record that led to this one. It must be in the log and belong to the same app. */
  cause?: string;
  /** Any JSON value. Copied on append; redact sensitive values first (see `redact`). */
  data?: unknown;
  outcome: AuditOutcome;
  error?: { code: string; message: string };
}

export interface AuditRecord {
  id: string;
  at: string;
  app: AppRef | null;
  kind: AuditKind;
  principal?: AuditPrincipal;
  surface?: AuditSurface | null;
  cause?: string;
  data: unknown;
  outcome: AuditOutcome;
  error?: { code: string; message: string };
  /** For a coalesced record: how many occurrences it stands for (1 or more). */
  count?: number;
  /** For a coalesced record that stands for more than one occurrence: when the last happened. */
  until?: string;
}

/**
 * A record given in outline (core section 15): what happened, when, and to
 * which action, rule, flow or operation, without inputs, outputs, messages
 * or who acted. `data` holds only the members `OUTLINE_FIELDS` names for
 * the record's kind.
 */
export interface AuditOutline {
  id: string;
  outline: true;
  at: string;
  app: AppRef | null;
  kind: AuditKind;
  cause?: string;
  data: Record<string, unknown>;
  outcome: AuditOutcome;
  /** The error's code, without its message. */
  error?: { code: string };
  count?: number;
  until?: string;
}

/** What `readFor` gives: a record in full, or in outline. */
export type AuditView = AuditRecord | AuditOutline;

/**
 * Who reads the audit log of an instance, as `GrantStore.auditReader`
 * determines it: the owner, a member (any other person who holds access)
 * or an agent, and whether it holds full access, as the caller decided.
 */
export interface AuditReader {
  /** The one instance whose log this reader reads. */
  app: AppRef;
  id: string;
  kind: PrincipalKind;
  standing: 'owner' | 'member' | 'agent';
  fullAccess: boolean;
}

/** Options of `append`. */
export interface AppendOptions {
  /**
   * Coalesce this record into the open record of the same `key` when that
   * record is still retained, has the same app, kind, principal, surface,
   * cause, outcome and error, and was first appended less than `within` (an
   * ISO 8601 duration) before now. The open record then takes this record's
   * data, its `count` grows by one and `until` becomes now; its id stays the
   * same. Otherwise a new record is appended with `count: 1` and becomes the
   * open record for `key`. Use one key per `every` rule and session with
   * `within: "PT1M"` for timer firings under a minute apart, and one key per
   * binding while a person types for `state` writes.
   */
  coalesce?: { key: string; within: string };
}

/** What remains of an evicted record that a retained record still depends on. */
export interface AuditTombstone {
  id: string;
  evicted: true;
  at: string;
  app: AppRef | null;
  kind: AuditKind;
  principal?: AuditPrincipal;
  outcome: AuditOutcome;
  cause?: string;
  /** Evicted records skipped between this tombstone and its `cause`. */
  omitted?: number;
}

export type AuditEntry = AuditRecord | AuditTombstone;

export interface AuditFilter {
  app?: Partial<AppRef>;
  kind?: AuditKind | readonly AuditKind[];
  /** Matches the acting principal's id, or any principal it acts on behalf of. */
  principal?: string;
  /** Inclusive lower bound on `at`. */
  from?: string;
  /** Exclusive upper bound on `at`. */
  to?: string;
  outcome?: AuditOutcome;
  /** Records directly caused by this id. */
  cause?: string;
}

export interface AuditSnapshot {
  format: 'oad-audit';
  version: 2;
  entries: AuditEntry[];
}

export interface AuditLogOptions {
  /** Returns the current UTC datetime. */
  now(): string;
  /** Returns a new, unique record id. */
  newId(): string;
  /**
   * Ordinary records retained before the oldest is evicted. Default 10000.
   * Records kept for the life of the instance do not count. A host that
   * keeps 90 days of records sizes this to its traffic.
   */
  maxRecords?: number;
}

/** Where the grant store writes its own records. `AuditLog` implements it. */
export interface AuditSink {
  append(input: AuditInput): unknown;
}

const LIFE_KINDS: readonly AuditKind[] = ['update', 'access', 'grant.issue', 'grant.delegate', 'grant.revoke'];

/**
 * Whether a record is kept for the life of its instance (core section 15):
 * an instance's records of updates and of grants (access given, issue,
 * delegation, revocation), and among `grant.deny` records only decisions
 * on requests, that is declines a person entitled to answer gave
 * (`decision: "declined"` without `answered: false`). Refused operations,
 * refused attempts to issue or delegate, declines recorded because nobody
 * entitled was present, and every record that belongs to no instance
 * (`app: null`, such as giving authority) are ordinary records.
 */
export function keptForLife(record: { app: AppRef | null; kind: AuditKind; data: unknown }): boolean {
  if (record.app === null) return false;
  if (LIFE_KINDS.includes(record.kind)) return true;
  if (record.kind !== 'grant.deny' || !isPlainObject(record.data)) return false;
  return own(record.data, 'decision') === 'declined' && own(record.data, 'answered') !== false;
}

/**
 * Which members of a record's `data` an outline keeps, per kind. Only
 * values that are short strings, numbers, booleans, `null` or short lists
 * of short strings are kept (and the short lists of entries
 * `OUTLINE_ENTRIES` names, each entry cut down to such values), so no
 * input, output or message can pass through a name listed here.
 */
export const OUTLINE_FIELDS: Readonly<Record<AuditKind, readonly string[]>> = {
  action: ['action', 'part', 'phase'],
  operation: ['capability', 'operation', 'part', 'phase', 'repeated'],
  event: ['capability', 'event', 'part', 'dropped'],
  egress: ['origin', 'part'],
  code: ['module', 'part'],
  rule: ['rule', 'source', 'part', 'phase', 'depth'],
  flow: ['flow', 'part', 'from', 'to', 'transition', 'after'],
  handler: ['handler', 'part'],
  timer: ['rule', 'flow', 'source', 'part', 'every', 'after'],
  state: ['bind', 'entry', 'part', 'discarded', 'offline'],
  lifecycle: ['event', 'phase', 'definition', 'version', 'request', 'part'],
  update: ['check', 'requests', 'fromVersion', 'fromDigest', 'toVersion', 'toDigest', 'parts', 'partsChanged'],
  access: ['check'],
  'grant.issue': ['check', 'request', 'part', 'personal', 'capability', 'module', 'byUse', 'contained'],
  'grant.delegate': ['check', 'request', 'part'],
  'grant.deny': ['check', 'request', 'part', 'personal', 'capability', 'operation', 'scope', 'module', 'action', 'resource', 'decision', 'answered'],
  'grant.revoke': ['request', 'part', 'withdrawn', 'forgotten', 'replaced', 'declined'],
};

/**
 * Members of `OUTLINE_FIELDS` that hold a list of entries rather than one
 * value, per kind, with the members an outline keeps of each entry. The
 * list is kept only when it is short and every entry holds each of those
 * members as a value an outline keeps; each entry is then cut down to them.
 *
 * Of the parts an update changed, an outline keeps each part's path, as
 * `part` names a part in every other kind: an update says which parts of
 * the app changed as it says which version the app went to. The `id`,
 * version and digest each part resolved to before and after stay in the
 * full record: for a part carried in the app's file they are what the file
 * claims, and an outline says what happened and where, not what a part
 * claims to be.
 */
const OUTLINE_ENTRIES: Readonly<Partial<Record<AuditKind, Readonly<Record<string, readonly string[]>>>>> = {
  update: { parts: ['part'] },
};

const OUTLINE_STRING = 256;
const OUTLINE_LIST = 32;
const MAX_COALESCE_KEY = 512;

function outlineValue(v: unknown): boolean {
  if (v === null || typeof v === 'boolean') return true;
  if (typeof v === 'number') return Number.isFinite(v);
  if (typeof v === 'string') return v.length <= OUTLINE_STRING;
  return Array.isArray(v) && v.length <= OUTLINE_LIST && v.every((x) => typeof x === 'string' && x.length <= OUTLINE_STRING);
}

/** A list of entries cut down to `keep` in each, or undefined when it is not one an outline keeps. */
function outlineEntries(v: unknown, keep: readonly string[]): Record<string, unknown>[] | undefined {
  if (!Array.isArray(v) || v.length > OUTLINE_LIST) return undefined;
  const out: Record<string, unknown>[] = [];
  for (const entry of v) {
    if (!isPlainObject(entry)) return undefined;
    const cut: Record<string, unknown> = {};
    for (const key of keep) {
      const x = own(entry, key);
      if (x === undefined || !outlineValue(x)) return undefined;
      cut[key] = Array.isArray(x) ? [...x] : x;
    }
    out.push(cut);
  }
  return out;
}

/** The outline of a record (core section 15). */
export function outline(r: AuditRecord): AuditOutline {
  const data: Record<string, unknown> = {};
  if (isPlainObject(r.data)) {
    const entries = OUTLINE_ENTRIES[r.kind];
    for (const key of OUTLINE_FIELDS[r.kind]) {
      const v = own(r.data, key);
      if (v === undefined) continue;
      if (entries !== undefined && Object.hasOwn(entries, key)) {
        const list = outlineEntries(v, entries[key] as readonly string[]);
        if (list !== undefined) data[key] = list;
      } else if (outlineValue(v)) data[key] = Array.isArray(v) ? [...v] : v;
    }
  }
  const out: AuditOutline = { id: r.id, outline: true, at: r.at, app: r.app, kind: r.kind, data, outcome: r.outcome };
  if (r.cause !== undefined) out.cause = r.cause;
  if (r.error !== undefined) out.error = { code: r.error.code };
  if (r.count !== undefined) out.count = r.count;
  if (r.until !== undefined) out.until = r.until;
  return deepFreeze(out);
}

const MAX_PRINCIPAL_DEPTH = 16;

export class AuditError extends TypeError {
  constructor(message: string) {
    super(message);
    this.name = 'AuditError';
  }
}

function auditFail(message: string): never {
  throw new AuditError(message);
}

function readAuditPrincipal(v: unknown, strict: boolean, depth = 0, seen: Set<unknown> = new Set()): AuditPrincipal {
  if (depth >= MAX_PRINCIPAL_DEPTH) auditFail('principal acts on behalf of too many principals');
  if (!isPlainObject(v)) auditFail('principal must be an object');
  if (seen.has(v)) auditFail('principal onBehalfOf forms a cycle');
  seen.add(v);
  if (strict) onlyKeysAudit(v, ['id', 'kind', 'name', 'onBehalfOf'], 'principal');
  const id = own(v, 'id');
  const kind = own(v, 'kind');
  if (!isId(id) || !PRINCIPAL_KINDS.includes(kind as PrincipalKind)) auditFail('principal needs an id and a kind of person, agent or app');
  const out: AuditPrincipal = { id, kind: kind as PrincipalKind };
  const name = own(v, 'name');
  if (name !== undefined) {
    if (typeof name !== 'string' || name.length > 4096) auditFail('principal name must be a string');
    out.name = name;
  }
  const behalf = own(v, 'onBehalfOf');
  if (behalf !== undefined && behalf !== null) out.onBehalfOf = readAuditPrincipal(behalf, strict, depth + 1, seen);
  return out;
}

function onlyKeysAudit(o: Record<string, unknown>, allowed: readonly string[], what: string): void {
  try {
    onlyKeys(o, allowed, what);
  } catch (e) {
    auditFail(e instanceof Error ? e.message : String(e));
  }
}

function readApp(v: unknown): AppRef | null {
  if (v === null) return null;
  try {
    return readAppRef(v, 'app');
  } catch (e) {
    return auditFail(e instanceof Error ? e.message : String(e));
  }
}

function readKind(v: unknown): AuditKind {
  if (!(AUDIT_KINDS as readonly unknown[]).includes(v)) auditFail(`unknown audit kind ${JSON.stringify(v)}`);
  return v as AuditKind;
}

function readOutcome(v: unknown): AuditOutcome {
  if (v !== 'ok' && v !== 'error') auditFail('outcome must be ok or error');
  return v;
}

function readSurface(v: unknown): AuditSurface | null {
  if (v !== null && v !== 'visual' && v !== 'voice' && v !== 'agent') auditFail('surface must be visual, voice, agent or null');
  return v;
}

function readError(v: unknown): { code: string; message: string } {
  if (!isPlainObject(v)) auditFail('error must be an object');
  onlyKeysAudit(v, ['code', 'message'], 'error');
  const code = own(v, 'code');
  const message = own(v, 'message');
  if (typeof code !== 'string' || code.length === 0 || code.length > 256) auditFail('error.code must be a non-empty string');
  if (typeof message !== 'string' || message.length > 65536) auditFail('error.message must be a string');
  return { code, message };
}

function readAt(v: unknown): string {
  const at = canonicalDateTime(v);
  if (at === undefined || at !== v) auditFail('at must be a canonical UTC datetime');
  return at;
}

function isTombstone(e: AuditEntry): e is AuditTombstone {
  return (e as AuditTombstone).evicted === true;
}

interface Slot {
  entry: AuditEntry;
  seq: number;
}

function principalMatches(p: AuditPrincipal | undefined, id: string): boolean {
  for (let q = p; q !== undefined; q = q.onBehalfOf) if (q.id === id) return true;
  return false;
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

function readReader(v: unknown): AuditReader {
  if (!isPlainObject(v)) auditFail('a reader must be an object');
  onlyKeysAudit(v, ['app', 'id', 'kind', 'standing', 'fullAccess'], 'reader');
  const app = readApp(own(v, 'app'));
  if (app === null) auditFail('a reader is made for one app instance');
  const id = own(v, 'id');
  const kind = own(v, 'kind');
  const standing = own(v, 'standing');
  const fullAccess = own(v, 'fullAccess');
  if (!isId(id)) auditFail('a reader needs an id');
  if (kind !== 'person' && kind !== 'agent') auditFail('a reader is a person or an agent');
  if (standing !== 'owner' && standing !== 'member' && standing !== 'agent') auditFail('a reader is the owner, a member or an agent');
  if ((standing === 'agent') !== (kind === 'agent')) auditFail('a reader is an agent exactly when its standing is agent');
  if (typeof fullAccess !== 'boolean') auditFail('a reader says whether it holds full access');
  return { app, id, kind, standing, fullAccess };
}

function isOwnRecord(e: AuditEntry, reader: AuditReader): boolean {
  return e.principal !== undefined && e.principal.id === reader.id && e.principal.kind === reader.kind;
}

/** The members of the `data` of a record of an answer to a request. */
const ANSWER_KEYS = ['check', 'request', 'part', 'personal', 'capability', 'module', 'person'] as const;

/**
 * Whether a record is one the grant store writes for an act of the
 * principal it names: delegating access or authority, revoking a grant
 * (withdrawing a delegation, and the answers an answer replaces), answering
 * or declining a request, and the refusal of any of those. The store fills
 * these from the fields of the act and nothing else, so the principal that
 * acted may read them in full whatever caused the act. Told by the record's
 * kind, outcome and the members of its `data`, every one of which must be
 * one the store writes for that act; anything else, a tombstone included,
 * is not such a record.
 */
function isGrantAct(e: AuditEntry): boolean {
  if (isTombstone(e) || !isPlainObject(e.data)) return false;
  const d = e.data;
  const only = (allowed: readonly string[]): boolean => Object.keys(d).every((k) => allowed.includes(k));
  const check = own(d, 'check');
  if (e.outcome === 'error') {
    return e.kind === 'grant.deny' && (check === 'delegate' || check === 'revoke' || check === 'issue' || check === 'decline') && only(['check', 'request', 'part']);
  }
  switch (e.kind) {
    case 'grant.delegate':
      return check === 'delegate' && only(['check', 'holder', 'grant', 'parent']);
    case 'grant.issue':
      return check === 'issue' && only([...ANSWER_KEYS, 'byUse', 'contained', 'replaces', 'grant']);
    case 'grant.deny':
      return check === 'issue' && own(d, 'decision') === 'declined' && only([...ANSWER_KEYS, 'decision', 'answered', 'replaces']);
    case 'grant.revoke':
      return check === undefined && typeof own(d, 'grant') === 'string' && only(['request', 'part', 'person', 'grant', 'descendants', 'declined', 'replaced']);
    default:
      return false;
  }
}

/**
 * Whether a record was made for a person reading the log, as the record
 * says: its principal is the reader, or an agent or the app acting for the
 * reader, that is, a chain whose first person, at its end, is the reader.
 * A record with no principal was made for nobody in particular. The chain
 * is bounded when the record is appended.
 */
function madeFor(e: AuditEntry, reader: AuditReader): boolean {
  if (reader.kind !== 'person') return false;
  for (let q = e.principal; q !== undefined; q = q.onBehalfOf) {
    if (q.kind === 'person') return q.id === reader.id && q.onBehalfOf === undefined;
  }
  return false;
}

/** An append-only, bounded audit log. */
export class AuditLog implements AuditSink {
  private readonly now: () => string;
  private readonly newId: () => string;
  private readonly maxRecords: number;
  /** Every record and tombstone, in append order (a tombstone takes its record's place). */
  private slots = new Map<string, Slot>();
  private children = new Map<string, Set<string>>();
  /** Ids of retained ordinary records, oldest first, from `head`. */
  private order: string[] = [];
  private head = 0;
  private lifeCount = 0;
  private seq = 0;
  /** Coalescing key to the open record and when it was first appended. */
  private open = new Map<string, { id: string; firstAt: string }>();
  private openKeyOf = new Map<string, string>();

  constructor(options: AuditLogOptions) {
    if (!isPlainObject(options) || typeof options.now !== 'function' || typeof options.newId !== 'function') {
      throw new TypeError('AuditLog needs now() and newId()');
    }
    const max = options.maxRecords ?? 10_000;
    if (!Number.isSafeInteger(max) || max < 1) throw new TypeError('maxRecords must be a positive integer');
    this.now = options.now;
    this.newId = options.newId;
    this.maxRecords = max;
  }

  /** Number of retained records (tombstones excluded), those kept for life included. */
  get size(): number {
    return this.order.length - this.head + this.lifeCount;
  }

  /** Number of retained records kept for the life of the instance. */
  get keptSize(): number {
    return this.lifeCount;
  }

  /** Number of tombstones kept for retained records' cause chains. */
  get tombstones(): number {
    return this.slots.size - this.size;
  }

  private get ordinary(): number {
    return this.order.length - this.head;
  }

  /**
   * Appends a record and returns it, or, when `options.coalesce` applies,
   * the open record it was folded into. Throws `AuditError` for a
   * malformed record.
   */
  append(input: AuditInput, options?: AppendOptions): AuditRecord {
    if (!isPlainObject(input)) auditFail('an audit record must be an object');
    onlyKeysAudit(input, ['app', 'kind', 'principal', 'surface', 'cause', 'data', 'outcome', 'error'], 'audit record');
    const app = readApp(own(input, 'app'));
    const kind = readKind(own(input, 'kind'));
    const outcome = readOutcome(own(input, 'outcome'));
    const record: AuditRecord = { id: '', at: '', app, kind, data: null, outcome };
    const principal = own(input, 'principal');
    if (principal !== undefined && principal !== null) record.principal = readAuditPrincipal(principal, false);
    const surface = own(input, 'surface');
    if (surface !== undefined) record.surface = readSurface(surface);
    const cause = own(input, 'cause');
    if (cause !== undefined) {
      if (!isId(cause)) auditFail('cause must be a record id');
      const c = this.slots.get(cause);
      if (c === undefined) auditFail(`cause ${JSON.stringify(cause)} is not in the log`);
      if (!sameApp(c.entry.app ?? undefined, app ?? undefined)) auditFail('cause belongs to a different app');
      record.cause = cause;
    }
    const error = own(input, 'error');
    if (outcome === 'error') {
      if (error === undefined) auditFail('an error outcome needs an error');
      record.error = readError(error);
    } else if (error !== undefined) {
      auditFail('an ok outcome must not carry an error');
    }
    try {
      record.data = cloneJson(own(input, 'data') ?? null);
    } catch (e) {
      auditFail(`data is not JSON: ${e instanceof Error ? e.message : String(e)}`);
    }
    const coalesce = readCoalesce(options);
    const at = canonicalDateTime(this.now());
    if (at === undefined) auditFail('the clock did not return a UTC datetime');
    record.at = at;

    // A record kept for life is never folded into another, nor another into it.
    if (coalesce !== undefined && !keptForLife(record)) {
      const merged = this.tryCoalesce(coalesce, record);
      if (merged !== undefined) return merged;
      record.count = 1;
    }

    let id: unknown;
    try {
      id = this.newId();
    } catch (e) {
      auditFail(`the id generator failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (!isId(id)) auditFail('the id generator returned an unusable id');
    if (this.slots.has(id)) auditFail(`the id generator returned ${JSON.stringify(id)}, which is already in use`);
    record.id = id;
    deepFreeze(record);
    this.insert(record);
    if (coalesce !== undefined && !keptForLife(record)) this.setOpen(coalesce.key, id, at);
    while (this.ordinary > this.maxRecords) this.evictOldest();
    return record;
  }

  private setOpen(key: string, id: string, firstAt: string): void {
    const previous = this.open.get(key);
    if (previous !== undefined) this.openKeyOf.delete(previous.id);
    const before = this.openKeyOf.get(id);
    if (before !== undefined) this.open.delete(before);
    this.open.set(key, { id, firstAt });
    this.openKeyOf.set(id, key);
  }

  private closeOpen(id: string): void {
    const key = this.openKeyOf.get(id);
    if (key === undefined) return;
    this.openKeyOf.delete(id);
    this.open.delete(key);
  }

  private tryCoalesce(c: { key: string; within: string }, record: AuditRecord): AuditRecord | undefined {
    const open = this.open.get(c.key);
    if (open === undefined) return undefined;
    const slot = this.slots.get(open.id);
    if (slot === undefined || isTombstone(slot.entry)) return undefined;
    const prev = slot.entry;
    const end = addDuration(open.firstAt, c.within);
    if (end === undefined || toMs(record.at) >= toMs(end) || toMs(record.at) < toMs(open.firstAt)) return undefined;
    if (
      keptForLife(prev) ||
      keptForLife(prev) !== keptForLife(record) ||
      !sameApp(prev.app ?? undefined, record.app ?? undefined) ||
      prev.kind !== record.kind ||
      prev.outcome !== record.outcome ||
      prev.cause !== record.cause ||
      (prev.surface ?? null) !== (record.surface ?? null) ||
      !sameJson(prev.principal, record.principal) ||
      !sameJson(prev.error, record.error)
    ) {
      return undefined;
    }
    const merged: AuditRecord = { ...prev, data: record.data, count: (prev.count ?? 1) + 1, until: record.at };
    deepFreeze(merged);
    this.slots.set(prev.id, { entry: merged, seq: slot.seq });
    return merged;
  }

  private insert(entry: AuditEntry): void {
    this.slots.set(entry.id, { entry, seq: this.seq++ });
    if (!isTombstone(entry)) {
      if (keptForLife(entry)) this.lifeCount++;
      else this.order.push(entry.id);
    }
    if (entry.cause !== undefined) this.link(entry.cause, entry.id);
  }

  private link(parent: string, child: string): void {
    let set = this.children.get(parent);
    if (set === undefined) {
      set = new Set();
      this.children.set(parent, set);
    }
    set.add(child);
  }

  private unlink(parent: string, child: string): void {
    const set = this.children.get(parent);
    if (set === undefined) return;
    set.delete(child);
    if (set.size === 0) this.children.delete(parent);
  }

  /** Removes tombstones that nothing refers to any more, following causes. */
  private dropIfUnreferenced(id: string | undefined): void {
    while (id !== undefined) {
      const slot = this.slots.get(id);
      if (slot === undefined || !isTombstone(slot.entry) || this.children.has(id)) return;
      this.slots.delete(id);
      const next = slot.entry.cause;
      if (next !== undefined) this.unlink(next, id);
      id = next;
    }
  }

  private evictOldest(): void {
    const id = this.order[this.head];
    if (id === undefined) return;
    this.order[this.head] = '';
    this.head++;
    if (this.head > 1024 && this.head * 2 > this.order.length) {
      this.order = this.order.slice(this.head);
      this.head = 0;
    }
    this.closeOpen(id);
    const slot = this.slots.get(id);
    if (slot === undefined || isTombstone(slot.entry)) return;
    const record = slot.entry;
    if (!this.children.has(id)) {
      this.slots.delete(id);
      if (record.cause !== undefined) {
        this.unlink(record.cause, id);
        this.dropIfUnreferenced(record.cause);
      }
      return;
    }
    const tomb: AuditTombstone = { id, evicted: true, at: record.at, app: record.app, kind: record.kind, outcome: record.outcome };
    if (record.principal !== undefined) tomb.principal = record.principal;
    if (record.cause !== undefined) {
      const c = this.slots.get(record.cause);
      if (c !== undefined && isTombstone(c.entry) && c.entry.cause !== undefined) {
        tomb.cause = c.entry.cause;
        tomb.omitted = 1 + (c.entry.omitted ?? 0);
        this.unlink(record.cause, id);
        this.link(c.entry.cause, id);
        this.dropIfUnreferenced(record.cause);
      } else {
        tomb.cause = record.cause;
      }
    }
    deepFreeze(tomb);
    this.slots.set(id, { entry: tomb, seq: slot.seq });
  }

  /** The record or tombstone with this id. */
  get(id: string): AuditEntry | undefined {
    return this.slots.get(id)?.entry;
  }

  /** Retained records matching the filter, oldest first. Tombstones are never returned. */
  query(filter: AuditFilter = {}): AuditRecord[] {
    const match = this.matcher(filter);
    const out: AuditRecord[] = [];
    for (const slot of this.slots.values()) {
      if (isTombstone(slot.entry)) continue;
      if (match(slot.entry)) out.push(slot.entry);
    }
    return out;
  }

  private matcher(filter: AuditFilter): (r: AuditRecord) => boolean {
    const kinds = filter.kind === undefined ? undefined : typeof filter.kind === 'string' ? [filter.kind] : filter.kind;
    const fromAt = filter.from === undefined ? undefined : canonicalDateTime(filter.from);
    const toAt = filter.to === undefined ? undefined : canonicalDateTime(filter.to);
    if ((filter.from !== undefined && fromAt === undefined) || (filter.to !== undefined && toAt === undefined)) {
      throw new AuditError('from and to must be UTC datetimes');
    }
    const fromMs = fromAt === undefined ? undefined : toMs(fromAt);
    const toMsBound = toAt === undefined ? undefined : toMs(toAt);
    return (r) => {
      if (filter.app !== undefined) {
        if (r.app === null) return false;
        if (filter.app.id !== undefined && r.app.id !== filter.app.id) return false;
        if (filter.app.instance !== undefined && r.app.instance !== filter.app.instance) return false;
      }
      if (kinds !== undefined && !kinds.includes(r.kind)) return false;
      if (filter.principal !== undefined && !principalMatches(r.principal, filter.principal)) return false;
      if (filter.outcome !== undefined && r.outcome !== filter.outcome) return false;
      if (filter.cause !== undefined && r.cause !== filter.cause) return false;
      if (fromMs !== undefined || toMsBound !== undefined) {
        const ms = toMs(r.at);
        if (fromMs !== undefined && ms < fromMs) return false;
        if (toMsBound !== undefined && ms >= toMsBound) return false;
      }
      return true;
    };
  }

  /**
   * How `reader` sees an entry (core section 15): `full`, `outline` or
   * `hidden`. The owner reads everything in full. A member reads in full
   * their own records and, of what those caused, the records made for the
   * member themselves (`madeFor`); every other record, what their
   * invocation caused for another person included, in outline. An agent
   * reads in full only its own invocations, whose input it supplied and
   * whose output it received: an own record with no cause, and an own
   * record of the same kind with `phase: "result"` caused directly by one;
   * and, whatever their cause, the records the grant store writes for its
   * own grant acts (`isGrantAct`), whose input came from it and whose
   * outcome went to it. It reads in outline every other record of its own and what those
   * caused and, with full access, every other record; it does not see the
   * rest. "Caused" is decided by walking the cause chain, tombstones
   * included. A record is a reader's own when its principal is exactly the
   * reader, not when the principal merely acts on the reader's behalf.
   */
  private visibility(e: AuditEntry, reader: AuditReader, memo: Map<string, boolean>): 'full' | 'outline' | 'hidden' {
    if (reader.standing === 'owner') return 'full';
    if (reader.standing === 'member') {
      if (isOwnRecord(e, reader)) return 'full';
      return madeFor(e, reader) && this.causedByOwn(e, reader, memo) ? 'full' : 'outline';
    }
    if (isOwnRecord(e, reader)) return this.isInvocation(e, reader) || isGrantAct(e) ? 'full' : 'outline';
    return this.causedByOwn(e, reader, memo) || reader.fullAccess ? 'outline' : 'hidden';
  }

  /**
   * Whether an agent's own record is one of its invocations: it has no
   * cause, or it is the result of such a record, of the same kind, with
   * `phase: "result"` and caused directly by it.
   */
  private isInvocation(e: AuditEntry, reader: AuditReader): boolean {
    if (e.cause === undefined) return true;
    if (isTombstone(e) || !isPlainObject(e.data) || own(e.data, 'phase') !== 'result') return false;
    const slot = this.slots.get(e.cause);
    if (slot === undefined) return false;
    const c = slot.entry;
    return c.cause === undefined && c.kind === e.kind && isOwnRecord(c, reader) && sameApp(c.app ?? undefined, reader.app);
  }

  private causedByOwn(e: AuditEntry, reader: AuditReader, memo: Map<string, boolean>): boolean {
    const walked: string[] = [];
    let result = false;
    const seen = new Set<string>([e.id]);
    let cur = e.cause;
    while (cur !== undefined && !seen.has(cur)) {
      seen.add(cur);
      const hit = memo.get(cur);
      if (hit !== undefined) {
        result = hit;
        break;
      }
      const slot = this.slots.get(cur);
      // A cause chain is never followed into another instance.
      if (slot === undefined || !sameApp(slot.entry.app ?? undefined, reader.app)) break;
      walked.push(cur);
      if (isOwnRecord(slot.entry, reader)) {
        result = true;
        break;
      }
      cur = slot.entry.cause;
    }
    // Every record walked through has the same answer for its own descendants.
    for (const id of walked) {
      const slot = this.slots.get(id) as Slot;
      memo.set(id, result || isOwnRecord(slot.entry, reader));
    }
    return result;
  }

  private reduce(e: AuditEntry, how: 'full' | 'outline'): AuditView | AuditTombstone {
    if (isTombstone(e)) {
      if (how === 'full' || e.principal === undefined) return e;
      const { principal: _drop, ...rest } = e;
      return deepFreeze(rest);
    }
    return how === 'full' ? e : outline(e);
  }

  /**
   * The retained records of one instance that `reader` may see, oldest
   * first, each in full or in outline as `visibility` decides. Build the
   * reader with `GrantStore.auditReader`; a principal without access to the
   * instance reads nothing. A `principal` filter matches only records given
   * in full, so an outline never reveals who acted. Throws `AuditError` for
   * a malformed reader or filter.
   */
  readFor(app: AppRef, reader: AuditReader, filter: Omit<AuditFilter, 'app'> = {}): AuditView[] {
    const appRef = readApp(app);
    if (appRef === null) auditFail('readFor needs an app instance');
    const who = readReader(reader);
    if (!sameApp(who.app, appRef)) auditFail('this reader was made for another app instance');
    const { principal, ...rest } = isPlainObject(filter) ? (filter as AuditFilter) : auditFail('filter must be an object');
    const match = this.matcher({ ...rest, app: appRef });
    const memo = new Map<string, boolean>();
    const out: AuditView[] = [];
    for (const slot of this.slots.values()) {
      const e = slot.entry;
      if (isTombstone(e) || !match(e)) continue;
      const how = this.visibility(e, who, memo);
      if (how === 'hidden') continue;
      if (principal !== undefined && (how !== 'full' || !principalMatches(e.principal, principal))) continue;
      out.push(this.reduce(e, how) as AuditView);
    }
    return out;
  }

  /**
   * The cause chain of a record as `reader` may see it, root first, ending
   * with the record itself; each entry in full or in outline, tombstones
   * without their principal when in outline. Empty when the record is not
   * in this instance's log or the reader may not see it.
   */
  whyFor(app: AppRef, id: string, reader: AuditReader): (AuditView | AuditTombstone)[] {
    const appRef = readApp(app);
    if (appRef === null) auditFail('whyFor needs an app instance');
    const who = readReader(reader);
    if (!sameApp(who.app, appRef)) auditFail('this reader was made for another app instance');
    const chain = this.why(id);
    const last = chain[chain.length - 1];
    if (last === undefined || !sameApp(last.app ?? undefined, appRef)) return [];
    const memo = new Map<string, boolean>();
    let out: (AuditView | AuditTombstone)[] = [];
    for (const e of chain) {
      const how = this.visibility(e, who, memo);
      // A link the reader may not see ends what it is shown of the chain above it.
      if (how === 'hidden') out = [];
      else out.push(this.reduce(e, how));
    }
    return this.visibility(last, who, memo) === 'hidden' ? [] : out;
  }

  /**
   * The cause chain of a record, root first, ending with the record itself.
   * Evicted links appear as tombstones; a tombstone with `omitted` stands
   * for that many further evicted records. Empty for an unknown id.
   */
  why(id: string): AuditEntry[] {
    const out: AuditEntry[] = [];
    const seen = new Set<string>();
    let cur: string | undefined = id;
    while (cur !== undefined && !seen.has(cur)) {
      seen.add(cur);
      const slot = this.slots.get(cur);
      if (slot === undefined) break;
      out.push(slot.entry);
      cur = slot.entry.cause;
    }
    return out.reverse();
  }

  /** Every entry this one caused, directly or transitively, oldest first. */
  effects(id: string): AuditEntry[] {
    const found = new Map<string, Slot>();
    const queue = [id];
    while (queue.length > 0) {
      const cur = queue.shift() as string;
      for (const child of this.children.get(cur) ?? []) {
        if (found.has(child) || child === id) continue;
        const slot = this.slots.get(child);
        if (slot === undefined) continue;
        found.set(child, slot);
        queue.push(child);
      }
    }
    return [...found.values()].sort((a, b) => a.seq - b.seq).map((s) => s.entry);
  }

  /** A JSON copy of the log, tombstones included, in append order. */
  snapshot(): AuditSnapshot {
    const entries = [...this.slots.values()].sort((a, b) => a.seq - b.seq).map((s) => cloneJson(s.entry) as AuditEntry);
    return { format: 'oad-audit', version: 2, entries };
  }

  /**
   * Replaces the log's contents with a snapshot after checking it: known
   * shapes only, unique ids, every cause earlier in the log and in the same
   * app, tombstones only before every retained ordinary record and only
   * where something refers to them, and collapsed tombstone chains. Only
   * `oad-audit` version 2 is read; an earlier version is refused, not
   * converted. Throws `AuditError` and leaves the log unchanged if any check
   * fails. Ordinary records beyond this log's `maxRecords` are evicted
   * after loading. Coalescing starts afresh.
   */
  restore(snapshot: unknown): void {
    if (!isPlainObject(snapshot)) auditFail('an audit snapshot must be an object');
    if (own(snapshot, 'format') !== 'oad-audit') auditFail('not an oad-audit snapshot');
    const version = own(snapshot, 'version');
    if (version !== 2) {
      auditFail(version === 1
        ? 'this is an oad-audit version 1 snapshot, written for OAD 0.1; this log reads version 2 only'
        : 'this log reads oad-audit version 2 snapshots only');
    }
    onlyKeysAudit(snapshot, ['format', 'version', 'entries'], 'audit snapshot');
    const raw = own(snapshot, 'entries');
    if (!Array.isArray(raw)) auditFail('entries must be an array');
    const entries: AuditEntry[] = [];
    const byId = new Map<string, AuditEntry>();
    const referenced = new Set<string>();
    let seenOrdinary = false;
    for (const item of raw) {
      const entry = readEntry(item);
      if (byId.has(entry.id)) auditFail(`duplicate id ${JSON.stringify(entry.id)}`);
      if (isTombstone(entry)) {
        if (seenOrdinary) auditFail('a tombstone appears after a retained record');
      } else if (!keptForLife(entry)) {
        seenOrdinary = true;
      }
      if (entry.cause !== undefined) {
        const c = byId.get(entry.cause);
        if (c === undefined) auditFail(`${JSON.stringify(entry.id)} names a cause that is not earlier in the log`);
        if (!sameApp(c.app ?? undefined, entry.app ?? undefined)) auditFail(`${JSON.stringify(entry.id)} names a cause in a different app`);
        if (isTombstone(entry) && isTombstone(c) && c.cause !== undefined) auditFail('a tombstone chain is not collapsed');
        referenced.add(entry.cause);
      }
      byId.set(entry.id, entry);
      entries.push(entry);
    }
    for (const e of entries) {
      if (isTombstone(e) && !referenced.has(e.id)) auditFail(`tombstone ${JSON.stringify(e.id)} is not referred to`);
    }
    this.slots = new Map();
    this.children = new Map();
    this.order = [];
    this.head = 0;
    this.lifeCount = 0;
    this.seq = 0;
    this.open = new Map();
    this.openKeyOf = new Map();
    for (const e of entries) this.insert(deepFreeze(e));
    while (this.ordinary > this.maxRecords) this.evictOldest();
  }
}

function readCoalesce(options: unknown): { key: string; within: string } | undefined {
  if (options === undefined) return undefined;
  if (!isPlainObject(options)) auditFail('append options must be an object');
  onlyKeysAudit(options, ['coalesce'], 'append options');
  const c = own(options, 'coalesce');
  if (c === undefined) return undefined;
  if (!isPlainObject(c)) auditFail('coalesce must be an object');
  onlyKeysAudit(c, ['key', 'within'], 'coalesce');
  const key = own(c, 'key');
  const within = own(c, 'within');
  if (typeof key !== 'string' || key.length === 0 || key.length > MAX_COALESCE_KEY) auditFail('coalesce.key must be a string of 1 to 512 characters');
  const parsed = parseDuration(within);
  if (parsed === undefined || !isPositiveDuration(parsed)) auditFail('coalesce.within must be a positive ISO 8601 duration');
  return { key, within: within as string };
}

function readEntry(v: unknown): AuditEntry {
  if (!isPlainObject(v)) auditFail('an audit entry must be an object');
  const id = own(v, 'id');
  if (!isId(id)) auditFail('an audit entry needs an id');
  const at = readAt(own(v, 'at'));
  const app = readApp(own(v, 'app'));
  const kind = readKind(own(v, 'kind'));
  const outcome = readOutcome(own(v, 'outcome'));
  const principal = own(v, 'principal');
  const cause = own(v, 'cause');
  if (cause !== undefined && !isId(cause)) auditFail('cause must be an id');
  if (own(v, 'evicted') !== undefined) {
    if (own(v, 'evicted') !== true) auditFail('evicted must be true');
    onlyKeysAudit(v, ['id', 'evicted', 'at', 'app', 'kind', 'principal', 'outcome', 'cause', 'omitted'], 'tombstone');
    const t: AuditTombstone = { id, evicted: true, at, app, kind, outcome };
    if (principal !== undefined) t.principal = readAuditPrincipal(principal, true);
    if (cause !== undefined) t.cause = cause as string;
    const omitted = own(v, 'omitted');
    if (omitted !== undefined) {
      if (!Number.isSafeInteger(omitted) || (omitted as number) < 1 || cause === undefined) auditFail('omitted must be a positive integer beside a cause');
      t.omitted = omitted as number;
    }
    return t;
  }
  onlyKeysAudit(v, ['id', 'at', 'app', 'kind', 'principal', 'surface', 'cause', 'data', 'outcome', 'error', 'count', 'until'], 'audit record');
  const r: AuditRecord = { id, at, app, kind, data: null, outcome };
  if (principal !== undefined) r.principal = readAuditPrincipal(principal, true);
  const surface = own(v, 'surface');
  if (surface !== undefined) r.surface = readSurface(surface);
  if (cause !== undefined) r.cause = cause as string;
  try {
    r.data = cloneJson(own(v, 'data') ?? null);
  } catch (e) {
    auditFail(`data is not JSON: ${e instanceof Error ? e.message : String(e)}`);
  }
  const error = own(v, 'error');
  if (outcome === 'error') {
    if (error === undefined) auditFail('an error outcome needs an error');
    r.error = readError(error);
  } else if (error !== undefined) {
    auditFail('an ok outcome must not carry an error');
  }
  const count = own(v, 'count');
  if (count !== undefined) {
    if (!Number.isSafeInteger(count) || (count as number) < 1) auditFail('count must be a positive integer');
    r.count = count as number;
  }
  const until = own(v, 'until');
  if (until !== undefined) {
    const u = readAt(until);
    if (r.count === undefined || r.count < 2 || toMs(u) < toMs(at)) auditFail('until belongs to a coalesced record and is not before at');
    r.until = u;
  }
  return r;
}

/** The value that replaces a redacted one. */
export const REDACTED = '[redacted]';

/**
 * Returns a copy of `value` in which the value at each sensitive path is
 * replaced by `REDACTED`, keeping every other member and the shape of
 * lists and maps. A path is a dotted string (`input.card.number`) or an
 * array of keys. Lists are transparent: a path that reaches a list applies
 * to every element. An empty path redacts the whole value. Absent members
 * stay absent. The input is never modified.
 */
export function redact(value: unknown, sensitivePaths: readonly (string | readonly string[])[]): unknown {
  const paths = sensitivePaths.map((p) => (typeof p === 'string' ? (p === '' ? [] : p.split('.')) : [...p]));
  return redactAt(cloneJson(value), paths);
}

function redactAt(value: unknown, paths: string[][]): unknown {
  if (paths.length === 0) return value;
  if (paths.some((p) => p.length === 0)) return REDACTED;
  if (Array.isArray(value)) return value.map((v) => redactAt(v, paths));
  if (!isPlainObject(value)) return value;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    const rest = paths.filter((p) => p[0] === key).map((p) => p.slice(1));
    Object.defineProperty(out, key, { value: redactAt(value[key], rest), enumerable: true, writable: true, configurable: true });
  }
  return out;
}
