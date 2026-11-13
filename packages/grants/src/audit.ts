/**
 * The audit trail behind "inspectable by any user": an append-only log of
 * what an app did, who caused it and what it led to.
 *
 * Retention is bounded. When the log is full the oldest record is evicted.
 * A record that some retained record still names as its `cause` is replaced
 * by a tombstone that keeps its identity, time, app, kind, principal and
 * outcome but drops its `data` and `error`. Tombstone chains are collapsed
 * so that a retained record reaches the oldest known cause in at most two
 * tombstone steps; a tombstone's `omitted` counts the evicted records that
 * were skipped. The number of tombstones is therefore at most twice the
 * maximum record count.
 */

import type { AppRef, PrincipalKind } from './model.ts';
import { canonicalDateTime, toMs } from './time.ts';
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

export const AUDIT_KINDS = [
  'action',
  'operation',
  'egress',
  'code',
  'rule',
  'flow',
  'state',
  'grant.issue',
  'grant.delegate',
  'grant.deny',
  'grant.revoke',
  'access',
  'lifecycle',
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
  version: 1;
  entries: AuditEntry[];
}

export interface AuditLogOptions {
  /** Returns the current UTC datetime. */
  now(): string;
  /** Returns a new, unique record id. */
  newId(): string;
  /** Records retained before the oldest is evicted. Default 10000. */
  maxRecords?: number;
}

/** Where the grant store writes its own records. `AuditLog` implements it. */
export interface AuditSink {
  append(input: AuditInput): unknown;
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

/** An append-only, bounded audit log. */
export class AuditLog implements AuditSink {
  private readonly now: () => string;
  private readonly newId: () => string;
  private readonly maxRecords: number;
  private slots = new Map<string, Slot>();
  private children = new Map<string, Set<string>>();
  /** Ids of retained records, oldest first, from `head`. */
  private order: string[] = [];
  private head = 0;
  private seq = 0;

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

  /** Number of retained records (tombstones excluded). */
  get size(): number {
    return this.order.length - this.head;
  }

  /** Number of tombstones kept for retained records' cause chains. */
  get tombstones(): number {
    return this.slots.size - this.size;
  }

  /** Appends a record and returns it. Throws `AuditError` for a malformed record. */
  append(input: AuditInput): AuditRecord {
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
    const at = canonicalDateTime(this.now());
    if (at === undefined) auditFail('the clock did not return a UTC datetime');
    record.at = at;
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
    while (this.size > this.maxRecords) this.evictOldest();
    return record;
  }

  private insert(entry: AuditEntry): void {
    this.slots.set(entry.id, { entry, seq: this.seq++ });
    if (!isTombstone(entry)) this.order.push(entry.id);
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
    const kinds = filter.kind === undefined ? undefined : typeof filter.kind === 'string' ? [filter.kind] : filter.kind;
    const fromAt = filter.from === undefined ? undefined : canonicalDateTime(filter.from);
    const toAt = filter.to === undefined ? undefined : canonicalDateTime(filter.to);
    if ((filter.from !== undefined && fromAt === undefined) || (filter.to !== undefined && toAt === undefined)) {
      throw new AuditError('from and to must be UTC datetimes');
    }
    const fromMs = fromAt === undefined ? undefined : toMs(fromAt);
    const toMsBound = toAt === undefined ? undefined : toMs(toAt);
    const out: AuditRecord[] = [];
    for (let i = this.head; i < this.order.length; i++) {
      const slot = this.slots.get(this.order[i] as string);
      if (slot === undefined || isTombstone(slot.entry)) continue;
      const r = slot.entry;
      if (filter.app !== undefined) {
        if (r.app === null) continue;
        if (filter.app.id !== undefined && r.app.id !== filter.app.id) continue;
        if (filter.app.instance !== undefined && r.app.instance !== filter.app.instance) continue;
      }
      if (kinds !== undefined && !kinds.includes(r.kind)) continue;
      if (filter.principal !== undefined && !principalMatches(r.principal, filter.principal)) continue;
      if (filter.outcome !== undefined && r.outcome !== filter.outcome) continue;
      if (filter.cause !== undefined && r.cause !== filter.cause) continue;
      if (fromMs !== undefined || toMsBound !== undefined) {
        const ms = toMs(r.at);
        if (fromMs !== undefined && ms < fromMs) continue;
        if (toMsBound !== undefined && ms >= toMsBound) continue;
      }
      out.push(r);
    }
    return out;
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
    return { format: 'oad-audit', version: 1, entries };
  }

  /**
   * Replaces the log's contents with a snapshot after checking it: known
   * shapes only, unique ids, every cause earlier in the log and in the same
   * app, tombstones only before retained records and only where something
   * refers to them, and collapsed tombstone chains. Throws `AuditError` and
   * leaves the log unchanged if any check fails. Records beyond this log's
   * `maxRecords` are evicted after loading.
   */
  restore(snapshot: unknown): void {
    if (!isPlainObject(snapshot)) auditFail('an audit snapshot must be an object');
    onlyKeysAudit(snapshot, ['format', 'version', 'entries'], 'audit snapshot');
    if (own(snapshot, 'format') !== 'oad-audit' || own(snapshot, 'version') !== 1) auditFail('not an oad-audit version 1 snapshot');
    const raw = own(snapshot, 'entries');
    if (!Array.isArray(raw)) auditFail('entries must be an array');
    const entries: AuditEntry[] = [];
    const byId = new Map<string, AuditEntry>();
    const referenced = new Set<string>();
    let seenRecord = false;
    for (const item of raw) {
      const entry = readEntry(item);
      if (byId.has(entry.id)) auditFail(`duplicate id ${JSON.stringify(entry.id)}`);
      if (isTombstone(entry)) {
        if (seenRecord) auditFail('a tombstone appears after a retained record');
      } else {
        seenRecord = true;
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
    this.seq = 0;
    for (const e of entries) this.insert(deepFreeze(e));
    while (this.size > this.maxRecords) this.evictOldest();
  }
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
  onlyKeysAudit(v, ['id', 'at', 'app', 'kind', 'principal', 'surface', 'cause', 'data', 'outcome', 'error'], 'audit record');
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
