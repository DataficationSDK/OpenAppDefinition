/**
 * Demonstration providers: provider code for contracts outside the core
 * catalog, written as any host would write a provider for a vendor's
 * contract, that keeps what it is given and answers each operation truly.
 * This package has one for each of the two contracts its examples define
 * (`com.example.finance:accounts` and `com.example.expenses:claims`); each
 * starts from data it is given (in a sample document, under `$demo`), keeps
 * its data for the app instance in a record store, and changes it with time
 * on the host's clock.
 *
 * This module holds what the two share: where the data is kept, reading an
 * operation's input against the contract, changes that fall due later, and
 * events.
 */
import { catalogTypeContext, validateValue } from '@openappdefinition/core';
import type { Catalog, CapabilityContract, TypeContext, TypeRef } from '@openappdefinition/core';
import { SystemClock } from '@openappdefinition/runtime';
import type { AppRef, CapabilityProvider, Clock, EventContext, ProviderInstance } from '@openappdefinition/runtime';
import { daysToMove } from './dates.ts';
import { RecordStore } from './records.ts';
import type { CollectionOwner, RecordValue } from './records.ts';
import { Connection, OnceLogs, SAMPLE_NOT_ASKED, clockMs, containedScopes, durationMs, fail, guarded, hasOwn, instanceKey, isObject, isoFromMs, jsonSize, plainJson, providerName, readConnect, readPerson, readSignal, throwIfAborted } from './util.ts';
import type { Field } from '@openappdefinition/core';

/** The key under a capability's alias in a sample document that holds the starting data of its demonstration provider. */
export const SAMPLE_DEMO = '$demo';

/** The name a demonstration provider gives itself when the host gives it none. */
export const DEMO_PROVIDER_NAME = 'A demonstration service, not a real one';

/** One problem with a demonstration provider's starting data: where, relative to the data itself (empty for the whole), and what. */
export interface DemoProblem {
  at: string;
  message: string;
}

/** Starting data found for a call: for everyone, or the person's own (`own`), whose data is then kept apart. */
export interface DemoSeed {
  seed: unknown;
  own: boolean;
}

export interface DemoOptions {
  /** The catalog of the contract, as the app links it: inputs, outputs and the starting data are read against its types. */
  catalog: Catalog;
  /** The starting data for everyone. */
  seed?: unknown;
  /** Starting data of the people who have their own, by person id; each such person's data is kept apart. */
  people?: Record<string, unknown>;
  /**
   * Instead of `seed` and `people`: the starting data of a connection's key
   * for a person (or for nobody in particular), or undefined for none.
   */
  seedFor?: (key: string, person: string | null) => DemoSeed | undefined;
  /** The key a connection's data is kept under, from its alias and part path. Default: the alias. */
  keyFor?: (alias: string, part: string[]) => string;
  /** The store the data is kept in, per app instance. Default: a store of the provider's own. */
  store?: RecordStore;
  /** The clock of filing, posting and every change that falls due. Default: real time. */
  clock?: Clock;
  /** The day the starting data's dates were written for: they move to today by whole weeks when the data is first kept. */
  asOf?: string;
  /**
   * The time zone (an IANA name) whose calendar dates a booking that falls
   * due is dated in. Default: the time zone of the environment the provider
   * runs in, so that a transaction booked now is dated today where the
   * person is.
   */
  timeZone?: string;
  id?: string;
  /** The name a person is shown for this provider when asked for a permission. Default: "A demonstration service, not a real one". */
  name?: string;
}

export interface DemoProvider extends CapabilityProvider {
  readonly store: RecordStore;
  /** Connects at once: the starting data for everyone is kept from the first connection. */
  connect(config: unknown, ctx: unknown): ProviderInstance;
}

/** A demonstration provider for one contract, as `providersFor` and `validateSample` find it. */
export interface DemoKind {
  /** `<catalogId>:<contractName>`. */
  contract: string;
  /** The major version of the catalog it implements. */
  major: number;
  /** What the starting data holds, in a few words, for messages. */
  holds: string;
  /** Problems with starting data, checked against the contract's catalog. */
  seedProblems(seed: unknown, catalog: Catalog): DemoProblem[];
  provider(options: DemoOptions): DemoProvider;
}

/** A change that falls due later: when (ms on the host's clock) and what, by a reference of the provider's own. */
export interface Due {
  at: number;
  ref: string;
}

/** An event a change raises, and the person it concerns, if any. */
export interface Announce {
  event: string;
  payload: unknown;
  person?: string | null;
}

/** The records of one kept data set, and its bookkeeping. */
export interface DemoData {
  readonly ctx: TypeContext;
  readonly contract: CapabilityContract;
  /** The record with this id, or null. */
  get(id: string): RecordValue | null;
  /** Writes a record with this id, whole. */
  put(record: RecordValue): void;
  remove(id: string): void;
  /** Every record of one kind, in the order they were kept. */
  all(kind: string): RecordValue[];
  /** The provider's own bookkeeping, kept with the data. */
  meta: Record<string, unknown>;
  /** Adds a change that falls due later. */
  schedule(due: Due): void;
  /** The person whose own data this is, or null for everyone's. */
  readonly person: string | null;
}

/** What one demonstration provider does, given the shared parts. */
export interface DemoSpec {
  contract: string;
  idSuffix: string;
  operations: readonly string[];
  events: readonly string[];
  seedProblems(seed: unknown, ctx: TypeContext): DemoProblem[];
  /** The records a data set starts with, its dates moved by `days`, at `now`; and the changes that fall due later. */
  start(seed: Record<string, unknown>, ctx: TypeContext, now: number, days: number): { records: RecordValue[]; meta: Record<string, unknown>; due: Due[] };
  call(operation: string, input: Record<string, unknown>, data: DemoData, now: number, caller: { person: string | null; ctx: unknown; app: AppRef; once: OnceLogs; identity: unknown[] }): Promise<unknown> | unknown;
  /** Makes one change that fell due; returns the events it raises. `day` gives the calendar date of an instant. */
  due(ref: string, data: DemoData, at: number, day: (ms: number) => string): Announce[];
}

/** Most bytes of starting data, as JSON. */
export const MAX_SEED_BYTES = 512 * 1024;
/** Most changes waiting to fall due in one data set. */
const MAX_DUE = 2000;
/** Longest delay a change may wait. */
export const MAX_DELAY_MS = 366 * 86_400_000;
/** The start of the names of the record collections the demonstration providers keep their data in, which no app may name. */
export const DEMO_COLLECTION_PREFIX = 'demo:';
const COLLECTION_PREFIX = DEMO_COLLECTION_PREFIX;
/** How long a change the store refused waits before it is tried again. */
const RETRY_MS = 60_000;
const META = 'meta';

/** A short stable hash of a text, for a collection name that would be too long. */
function hashOf(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x5bd1e995) >>> 0;
  }
  return h1.toString(36) + h2.toString(36);
}

function collectionName(contract: string, key: string, person: string | null): string {
  const plain = `${COLLECTION_PREFIX}${contract}:${key}${person === null ? '' : `@${person}`}`;
  return plain.length <= 200 && !/[\u0000-\u001f\u007f]/.test(plain) ? plain : `${COLLECTION_PREFIX}${contract}:#${hashOf(plain)}`;
}

/**
 * The input of an operation as the contract defines it: an object of its
 * declared fields only, each of its declared type, required ones present,
 * defaults filled in. Anything else fails closed.
 */
export function readOperationInput(ctx: TypeContext, contract: CapabilityContract, operation: string, input: unknown): Record<string, unknown> {
  const fields = (contract.interface.operations?.[operation]?.input ?? {}) as Record<string, Field>;
  if (input !== undefined && input !== null && !isObject(input)) fail(`the input of ${operation} must be an object`);
  const given = (isObject(input) ? plainJson(input, 'the input') : {}) as Record<string, unknown>;
  for (const name of Object.keys(given)) {
    if (!hasOwn(fields, name)) fail(`${operation} takes no input ${JSON.stringify(name.slice(0, 64))}`);
  }
  const out: Record<string, unknown> = {};
  for (const [name, field] of Object.entries(fields)) {
    if (!hasOwn(given, name) || given[name] === undefined) {
      if (hasOwn(field as object, 'default')) out[name] = structuredClone(field.default);
      else if (field.required !== false) fail(`${operation} needs ${name}`);
      continue;
    }
    const issues = validateValue(ctx, field.type as TypeRef, given[name]);
    if (issues.length > 0) fail(`${name}${issues[0]!.pointer === '' ? '' : issues[0]!.pointer}: ${issues[0]!.message}`);
    out[name] = given[name];
  }
  return out;
}

/** Problems with a delay: an ISO 8601 duration longer than nothing and at most a year. */
export function delayProblem(value: unknown): string | undefined {
  const ms = durationMs(value);
  if (!Number.isFinite(ms) || ms <= 0) return 'a delay is an ISO 8601 duration longer than nothing, such as "PT2M" or "P1D"';
  if (ms > MAX_DELAY_MS) return 'a delay is at most a year';
  return undefined;
}

/** The common checks of starting data: a plain object of the given keys, within the size limit. */
export function seedShape(seed: unknown, keys: readonly string[], required: readonly string[], example: string): DemoProblem[] {
  if (!isObject(seed)) return [{ at: '', message: `the starting data must be an object such as ${example}` }];
  try {
    plainJson(seed, 'the starting data');
  } catch {
    return [{ at: '', message: 'the starting data must be plain JSON data' }];
  }
  const problems: DemoProblem[] = [];
  const size = jsonSize(seed);
  if (size > MAX_SEED_BYTES) problems.push({ at: '', message: `the starting data may take at most ${MAX_SEED_BYTES} bytes as JSON, and this takes ${size}; give less` });
  for (const k of Object.keys(seed)) if (!keys.includes(k)) problems.push({ at: k, message: `the starting data holds only ${keys.join(', ')}; remove ${k}` });
  for (const k of required) if (!hasOwn(seed, k)) problems.push({ at: '', message: `the starting data needs ${k}` });
  return problems;
}

/** Checks a list of the starting data: a list of at most `max` items, each conforming to `type`. */
export function listProblems(ctx: TypeContext, list: unknown, at: string, type: TypeRef, max: number, what: string): DemoProblem[] {
  if (!Array.isArray(list)) return [{ at, message: `${at} must be a list of ${what}` }];
  if (list.length > max) return [{ at, message: `${at} holds at most ${max} ${what}, and this one has ${list.length}; give fewer` }];
  const problems: DemoProblem[] = [];
  list.forEach((item, i) => {
    const issues = validateValue(ctx, type, item);
    if (issues.length > 0) problems.push({ at: `${at}.${i}${issues[0]!.pointer === '' ? '' : issues[0]!.pointer.replace(/\//g, '.')}`, message: issues[0]!.message });
  });
  return problems;
}

/** Problems with ids: each text of 1 to 200 characters, each once. */
export function idProblems(list: unknown[], at: string, idOf: (item: unknown) => unknown, seen = new Map<string, string>()): DemoProblem[] {
  const problems: DemoProblem[] = [];
  list.forEach((item, i) => {
    const id = idOf(item);
    if (typeof id !== 'string') return;
    if (id.length === 0 || id.length > 200 || /[\u0000-\u001f\u007f]/.test(id)) problems.push({ at: `${at}.${i}.id`, message: 'an id is text of 1 to 200 characters with no line breaks' });
    else if (seen.has(id)) problems.push({ at: `${at}.${i}.id`, message: `the id ${JSON.stringify(id)} is the id of ${seen.get(id)} already; each needs an id of its own` });
    else seen.set(id, `${at}.${i}`);
  });
  return problems;
}

/** Builds a demonstration provider from what it does. */
export function demoProvider(spec: DemoSpec, options: DemoOptions): DemoProvider {
  const catalog = options.catalog;
  if (!isObject(catalog)) throw new TypeError('a demonstration provider needs the catalog of its contract');
  const name = spec.contract.slice(spec.contract.indexOf(':') + 1);
  const contract = catalog.contracts?.[name] as CapabilityContract | undefined;
  if (catalog.id !== spec.contract.slice(0, spec.contract.indexOf(':')) || contract === undefined || contract.kind !== 'capability') {
    throw new TypeError(`the catalog given is not the one of ${spec.contract}`);
  }
  for (const op of spec.operations) if (!hasOwn(contract.interface.operations ?? {}, op)) throw new TypeError(`the catalog's ${spec.contract} has no operation ${op}`);
  const ctx = catalogTypeContext(catalog);
  const store = options.store ?? new RecordStore();
  const clock = options.clock ?? new SystemClock();
  const once = new OnceLogs(() => clockMs(clock));
  const keyFor = options.keyFor ?? ((alias: string) => alias);
  const people = isObject(options.people) ? options.people : {};
  const seedFor =
    options.seedFor ??
    ((_key: string, person: string | null): DemoSeed | undefined => {
      if (person !== null && hasOwn(people, person)) return { seed: people[person], own: true };
      return options.seed === undefined ? undefined : { seed: options.seed, own: false };
    });
  /** The last call waiting on each data set. */
  const queues = new Map<string, Promise<unknown>>();
  const serially = <T>(k: string, work: () => Promise<T>): Promise<T> => {
    const before = queues.get(k) ?? Promise.resolve();
    const run = before.then(work, work);
    const tail = run.catch(() => {});
    queues.set(k, tail);
    void tail.then(() => {
      if (queues.get(k) === tail) queues.delete(k);
    });
    return run;
  };
  /** Listeners by instance and key, then by event. */
  const listeners = new Map<string, Map<string, Set<(payload: unknown, about?: EventContext) => void>>>();
  const listenersOf = (app: AppRef, key: string): Map<string, Set<(payload: unknown, about?: EventContext) => void>> => {
    const k = JSON.stringify([instanceKey(app), key]);
    let m = listeners.get(k);
    if (m === undefined) {
      m = new Map();
      listeners.set(k, m);
    }
    return m;
  };

  const announce = (app: AppRef, key: string, said: Announce[]): void => {
    if (said.length === 0) return;
    const byEvent = listenersOf(app, key);
    queueMicrotask(() => {
      for (const a of said) {
        for (const l of [...(byEvent.get(a.event) ?? [])]) {
          try {
            if (typeof a.person === 'string') l(structuredClone(a.payload), { person: { id: a.person } });
            else l(structuredClone(a.payload));
          } catch {
            // A failing listener does not stop delivery to the others.
          }
        }
      }
    });
  };

  const handle = (owner: CollectionOwner, collection: string, person: string | null): DemoData => {
    const metaRecord = store.get(collection, META, owner);
    const meta = (metaRecord ?? { id: META, kind: 'meta' }) as Record<string, unknown>;
    const data: DemoData = {
      ctx,
      contract,
      person,
      get: (id) => store.get(collection, id, owner),
      put: (record) => {
        if (store.get(collection, record.id, owner) === null) store.seed(collection, [record], owner);
        else {
          const { id, ...fields } = record;
          store.update(collection, id, fields, owner);
        }
      },
      remove: (id) => {
        store.delete(collection, id, owner);
      },
      all: (kind) => {
        const out: RecordValue[] = [];
        let cursor: string | null = null;
        for (let i = 0; i < 100; i++) {
          const page = store.list(collection, { filter: [{ field: 'kind', op: 'eq', value: kind }], limit: 500, ...(cursor === null ? {} : { cursor }) }, owner);
          out.push(...page.items);
          cursor = page.next;
          if (cursor === null) break;
        }
        return out;
      },
      meta,
      schedule: (due) => {
        const list = Array.isArray(meta['due']) ? (meta['due'] as { at: string; ref: string }[]) : [];
        if (list.length >= MAX_DUE) fail(`this demonstration service has ${MAX_DUE} changes waiting already; wait for some to happen first`);
        list.push({ at: isoFromMs(due.at), ref: due.ref });
        meta['due'] = list;
      },
    };
    return data;
  };

  const saveMeta = (owner: CollectionOwner, collection: string, meta: Record<string, unknown>): void => {
    const record = { ...meta, id: META, kind: 'meta' } as RecordValue;
    if (store.get(collection, META, owner) === null) store.seed(collection, [record], owner);
    else {
      const { id: _id, ...fields } = record;
      store.update(collection, META, fields, owner);
    }
  };

  /** Fills a data set the store does not hold yet with its starting data. */
  const fill = (owner: CollectionOwner, collection: string, key: string, person: string | null, seed: unknown, now: number): void => {
    if (store.has(collection, owner)) return;
    const problem = spec.seedProblems(seed, ctx)[0];
    if (problem !== undefined) fail(`the starting data of ${key} cannot be used: ${problem.at === '' ? '' : `${problem.at}: `}${problem.message}`);
    const days = daysToMove(options.asOf, isoFromMs(now));
    const started = spec.start(plainJson(seed, 'the starting data') as Record<string, unknown>, ctx, now, days);
    const meta = { ...started.meta, id: META, kind: 'meta', key, person, firstAt: isoFromMs(now), due: started.due.map((d) => ({ at: isoFromMs(d.at), ref: d.ref })) } as RecordValue;
    try {
      store.seed(collection, [meta, ...started.records], owner);
    } catch (e) {
      fail(`the starting data of ${key} could not be kept: ${e instanceof Error ? e.message.slice(0, 300) : 'it was refused'}`);
    }
  };

  /** Makes every change of a data set that has fallen due by `now`, oldest first, and raises their events. */
  const runDue = (app: AppRef, owner: CollectionOwner, collection: string, person: string | null, now: number): void => {
    const data = handle(owner, collection, person);
    const list = Array.isArray(data.meta['due']) ? (data.meta['due'] as { at: string; ref: string }[]) : [];
    const ready = list.filter((d) => Date.parse(d.at) <= now).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    if (ready.length === 0) return;
    const said: Announce[] = [];
    const refused: { at: string; ref: string }[] = [];
    for (const d of ready) {
      try {
        // A change whose record is gone makes nothing and raises nothing.
        said.push(...spec.due(d.ref, data, Date.parse(d.at), (ms) => dayOf(ms, options.timeZone)));
      } catch {
        // The store refused it: it stays waiting and is tried again.
        refused.push(d);
      }
    }
    data.meta['due'] = [...list.filter((d) => !ready.includes(d)), ...refused];
    saveMeta(owner, collection, data.meta);
    announce(app, typeof data.meta['key'] === 'string' ? data.meta['key'] : '', said);
  };

  /** The data sets of an instance kept by this provider. */
  const setsOf = (app: AppRef): { collection: string; person: string | null }[] => {
    const prefix = `${COLLECTION_PREFIX}${spec.contract}:`;
    return store
      .names()
      .filter((n) => n.owner !== null && n.owner.id === app.id && n.owner.instance === app.instance && n.name.startsWith(prefix))
      .map((n) => {
        const meta = store.get(n.name, META, n.owner);
        return { collection: n.name, person: typeof meta?.['person'] === 'string' ? (meta['person'] as string) : null };
      });
  };

  const nextDue = (app: AppRef): number | undefined => {
    const owner = { id: app.id, instance: app.instance };
    let first: number | undefined;
    for (const s of setsOf(app)) {
      const due = store.get(s.collection, META, owner)?.['due'];
      if (!Array.isArray(due)) continue;
      for (const d of due as { at: string }[]) {
        const at = Date.parse(d.at);
        if (Number.isFinite(at) && (first === undefined || at < first)) first = at;
      }
    }
    return first;
  };

  return {
    id: options.id ?? `org.openappdefinition.providers.demo.${spec.idSuffix}`,
    name: providerName(options.name, DEMO_PROVIDER_NAME),
    contract: spec.contract,
    version: catalog.version,
    pricing: { model: 'free' },
    store,
    connect(_config: unknown, connectCtx: unknown): ProviderInstance {
      const { app, alias, part } = readConnect(connectCtx);
      const owner: CollectionOwner = { id: app.id, instance: app.instance };
      const key = keyFor(alias, [...part]);
      const conn = new Connection();
      const ownListeners: { event: string; fn: (payload: unknown, about?: EventContext) => void }[] = [];
      let timer: unknown;
      const disarm = (): void => {
        if (timer !== undefined) clock.clearTimer(timer);
        timer = undefined;
      };
      /**
       * Makes what has fallen due in every data set of the instance. A data set
       * a call is working on is caught up after that call, in turn, so the two
       * never write its bookkeeping over each other; the promise says when.
       */
      const catchUp = (): Promise<void> | undefined => {
        const now = clockMs(clock);
        const waiting: Promise<unknown>[] = [];
        for (const s of setsOf(app)) {
          const k = JSON.stringify([instanceKey(app), s.collection]);
          if (queues.has(k)) waiting.push(serially(k, async () => runDue(app, owner, s.collection, s.person, clockMs(clock))).catch(() => {}));
          else {
            try {
              runDue(app, owner, s.collection, s.person, now);
            } catch {
              // A store that refuses a change leaves it waiting.
            }
          }
        }
        return waiting.length === 0 ? undefined : Promise.all(waiting).then(() => undefined);
      };
      const arm = (): void => {
        disarm();
        if (conn.disposed) return;
        const at = nextDue(app);
        if (at === undefined) return;
        // A change still waiting right after a catch up was refused by the store: it is tried again a minute later.
        const delay = at - clockMs(clock);
        timer = clock.setTimer(
          () => {
            timer = undefined;
            if (conn.disposed) return;
            const later = catchUp();
            if (later === undefined) arm();
            else void later.then(arm);
          },
          delay > 0 ? delay : RETRY_MS,
          `demo:${spec.contract}:${key}`,
        );
      };
      // Everyone's data is kept from the first connection, so a delay counted from it starts then.
      const everyone = seedFor(key, null);
      if (everyone !== undefined && !everyone.own) fill(owner, collectionName(spec.contract, key, null), key, null, everyone.seed, clockMs(clock));
      const first = catchUp();
      if (first === undefined) arm();
      else void first.then(arm);
      conn.onDispose(() => {
        disarm();
        const byEvent = listenersOf(app, key);
        for (const l of ownListeners) byEvent.get(l.event)?.delete(l.fn);
      });
      return guarded({
        // Its data is made for the demonstration and is nobody's; nothing it does leaves the app.
        contained: containedScopes(Object.keys(contract.interface.scopes ?? {}), SAMPLE_NOT_ASKED),
        async call(operation: string, input: unknown, callCtx: unknown) {
          conn.check();
          throwIfAborted(readSignal(callCtx));
          if (typeof operation !== 'string' || !spec.operations.includes(operation)) fail(`${spec.contract} has no operation ${JSON.stringify(String(operation).slice(0, 64))}`);
          const person = readPerson(callCtx)?.id ?? null;
          const found = seedFor(key, person);
          if (found === undefined) fail(`there is no starting data for ${key}${person === null ? '' : ` for ${person}`}; give it under ${SAMPLE_DEMO}`);
          const setPerson = found.own ? person : null;
          const collection = collectionName(spec.contract, key, setPerson);
          // Calls on one data set run one at a time, so each reads what the one before it kept.
          return serially(JSON.stringify([instanceKey(app), collection]), async () => {
            const now = clockMs(clock);
            fill(owner, collection, key, setPerson, found.seed, now);
            runDue(app, owner, collection, setPerson, now);
            const v = readOperationInput(ctx, contract, operation, input);
            const data = handle(owner, collection, setPerson);
            const out = await spec.call(operation, v, data, now, { person, ctx: callCtx, app, once, identity: [part, alias, operation, setPerson] });
            saveMeta(owner, collection, data.meta);
            arm();
            return out === undefined ? null : structuredClone(out);
          });
        },
        subscribe(event: string, listener: (payload: unknown, about?: EventContext) => void) {
          if (typeof event !== 'string' || !spec.events.includes(event) || typeof listener !== 'function' || conn.disposed) return () => {};
          const byEvent = listenersOf(app, key);
          let set = byEvent.get(event);
          if (set === undefined) {
            set = new Set();
            byEvent.set(event, set);
          }
          const s = set;
          s.add(listener);
          ownListeners.push({ event, fn: listener });
          return () => {
            s.delete(listener);
          };
        },
        dispose: () => conn.dispose(),
      });
    },
  };
}

/** A whole amount of money, kept to the cent. */
export function cents(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * The calendar date of an instant in a time zone (an IANA name), or in the
 * time zone of the environment the provider runs in when none is given: the
 * person's browser in a page, the host's computer in a desktop host. UTC when
 * the zone is not known.
 */
export function dayOf(ms: number, timeZone?: string): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', { ...(timeZone === undefined ? {} : { timeZone }), year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(ms));
    const part = (type: string): string | undefined => parts.find((p) => p.type === type)?.value;
    const day = `${part('year')}-${part('month')}-${part('day')}`;
    if (/^\d{4}-\d{2}-\d{2}$/.test(day)) return day;
  } catch {
    // An unknown zone, or no Intl: the UTC date.
  }
  return isoFromMs(ms).slice(0, 10);
}
