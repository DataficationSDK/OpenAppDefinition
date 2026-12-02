/**
 * Scripted providers: capability providers that answer from a sample
 * document instead of a real service, for demos, tests and the examples.
 *
 * A sample document maps a capability alias to its operations' outputs:
 * `{ "<alias>": { "<operation>": <output> } }`. Every call answers with a
 * fresh deep copy of the output, so nothing an app does to a result changes
 * the sample. Answers for one person go under `"$person"`:
 * `{ "$person": { "<person id>": { "<alias>": { "<operation>": <output> } } } }`.
 * A call made for that person answers from there first; an answer given
 * outside `$person` applies to everyone.
 *
 * A capability of `core:records` may instead give the records its
 * collection starts with: `{ "<alias>": { "$records": [ { ... }, ... ] } }`.
 * Such an alias holds no outputs: `providersFor` answers every operation of
 * it with the reference records provider, from a collection filled with
 * those records, so reads follow what is asked and writes are kept. These
 * providers on their own do not answer it.
 *
 * A capability of `core:directory` may likewise give the people of its
 * directory: `{ "<alias>": { "$people": [ { "id", "name", "roles", "manager" } ] } }`.
 * `providersFor` answers it with the reference directory provider over
 * those people, so `manager` names each person's own manager.
 *
 * A capability of a contract that has a demonstration provider (see
 * `demo.ts`) may instead give that provider's starting data:
 * `{ "<alias>": { "$demo": { ... } } }`, for everyone or, under
 * `$person`, for one person. `providersFor` answers such an alias with the
 * demonstration provider; these providers on their own do not.
 *
 * Dates: a document may give, at its top level, `"$asOf": "<date>"`, the
 * day its dates were written for. Each answer given here is then moved, as
 * it is given, by the whole weeks from that day to today on the clock: every
 * value its declared output type reads as a date or a date-time (see
 * `dates.ts`).
 *
 * Interactive operations are put to the person first, through the
 * `interactions` option, as the reference providers do: the sample (or
 * handler) answers only when the person completes the interaction, a
 * cancel gives the contract's answer for a cancel, and with no interaction
 * host the call fails with `capability.unavailable`.
 *
 * Aliases and parts: the runtime connects a provider under the alias the
 * capability has in the definition that declares it, with the part path of
 * that definition. A part capability that its parent maps onto one of its
 * own shares the parent's connection, so it answers from the parent alias's
 * samples. A part capability that is not mapped answers from the dotted key
 * of its part path and alias (`savings.bank`) when the document has one,
 * and otherwise from the samples of its own alias. A host that does not pass
 * a part path gets the alias rule only.
 *
 * File references: when an operation's declared output is or contains the
 * core FileRef type, each file reference in the sample output is replaced by
 * one the shared file store issued, given to the calling app instance, so
 * the host can show it. Its content comes from the `files` option, keyed by
 * the sample's `uri` (or its `id` when it has no `uri`); without an entry, an
 * image gets a small SVG showing the file name and anything else is empty.
 */
import { capabilityContract, catalogTypeContext, fixedText, validateValue } from '@openappdefinition/core';
import type { CapabilityContract, Catalog, Linked } from '@openappdefinition/core';
import { SystemClock } from '@openappdefinition/runtime';
import type { AppRef, CapabilityProvider, Clock, EventContext, PersonRef, Principal, ProviderInstance } from '@openappdefinition/runtime';
import { SAMPLE_AS_OF, asOfProblem, daysToMove, moveDates } from './dates.ts';
import { SAMPLE_DEMO } from './demo.ts';
import { DEMO_KINDS, demoKindFor } from './demos.ts';

/** The contracts that have a demonstration provider. */
const DEMO_CONTRACTS = DEMO_KINDS.map((k) => k.contract);
import { FILE_KINDS, FileStore, checkFileName, checkMediaType } from './files.ts';
import type { FileContent, FileKind, FileRef } from './files.ts';
import { mentionsFileRef, placeholderSvg, replaceFileRefs } from './filerefs.ts';
import { RECORD_STORE_DEFAULTS, isRecordId } from './records.ts';
import { peopleProblems } from './directory.ts';
import { askPerson } from './interactions.ts';
import type { Interaction, InteractionHost } from './interactions.ts';
import { guarded, BoundedLog, CORE_CATALOG, Connection, DEFAULT_PROVIDER_NAMES, ProviderError, SAMPLE_NOT_ASKED, containedScopes, jsonSize, durationMs, fail, hasOwn, isObject, limitOption, plainJson, providerName, readConnect, readOnce, readPerson, readSignal, throwIfAborted, untilAborted } from './util.ts';

/**
 * `{ "<alias>": { "<operation>": <output> } }`, with answers for one person
 * under `"$person"`: `{ "$person": { "<person id>": { "<alias>": { ... } } } }`.
 */
export type SampleDocument = Record<string, Record<string, unknown>>;

/** The records contract, whose capabilities a sample may give records for. */
const RECORDS_CONTRACT = `${CORE_CATALOG}:records`;

/** The key of a sample document that holds answers for one person. */
export const PERSON_SAMPLES = '$person';

/** The key under the alias of a `core:records` capability that holds the records its collection starts with. */
export const SAMPLE_RECORDS = '$records';

/** The directory contract, whose capabilities a sample may give people for. */
const DIRECTORY_CONTRACT = `${CORE_CATALOG}:directory`;

/** The key under the alias of a `core:directory` capability that holds the people of its directory. */
export const SAMPLE_PEOPLE = '$people';

/** One capability binding a definition tree makes the host connect. */
export interface TreeBinding {
  /** Part path of the declaring definition; `[]` for the root. */
  path: string[];
  alias: string;
  /** `<catalogId>:<contractName>`. */
  contractId: string;
  catalog: Catalog;
  contract: CapabilityContract;
}

/**
 * The capabilities of a definition and its included parts that the host
 * connects a provider for: every root capability, and every part capability
 * its parent does not map onto one of its own.
 */
export function treeBindings(linked: Linked): TreeBinding[] {
  const out: TreeBinding[] = [];
  const visit = (node: Linked, path: string[], mapped: Record<string, unknown>, depth: number): void => {
    if (depth > 16) return;
    for (const alias of Object.keys(node.definition.capabilities ?? {})) {
      if (typeof mapped[alias] === 'string') continue;
      const m = capabilityContract(node, alias);
      if (m === undefined) continue;
      out.push({ path, alias, contractId: `${m.catalog.id}:${m.name}`, catalog: m.catalog, contract: m.contract });
    }
    for (const [name, child] of Object.entries(node.parts ?? {})) {
      const part = node.definition.parts?.[name] as { capabilities?: Record<string, unknown> } | undefined;
      visit(child, [...path, name], isObject(part?.capabilities) ? part.capabilities : {}, depth + 1);
    }
  };
  visit(linked, [], {}, 0);
  return out;
}

export interface ScriptedContext {
  alias: string;
  /** Part path of the connection, as the host gave it; `[]` for the root or when the host does not say. */
  part: string[];
  operation: string;
  app: AppRef;
  config: unknown;
  principal: Principal;
  /** The person the call is made for, or null. */
  person: PersonRef | null;
  /** The call's `once` key, when it has one. */
  once?: string;
  signal: AbortSignal | undefined;
}

/** Answers one operation in place of its sample. May be async; its result is copied. */
export type ScriptedHandler = (input: Record<string, unknown>, ctx: ScriptedContext) => unknown;

export interface ScriptedCall {
  alias: string;
  part: string[];
  operation: string;
  app: AppRef;
  input: unknown;
  principal: Principal;
  /** The person the call was made for, or null. */
  person: PersonRef | null;
  /** The call's `once` key, when it had one. */
  once?: string;
  /** Whether the call answered (from a handler or a sample) or failed. */
  ok: boolean;
}

export interface ScriptedOptions {
  /**
   * Handlers by `<key>.<operation>`, where the key is an alias or a dotted
   * part key such as `savings.bank`. They take precedence over samples.
   */
  handlers?: Record<string, ScriptedHandler>;
  /** Most calls kept in the record; older ones are dropped. Default 1000. */
  maxCalls?: number;
  /** Most bytes the record of calls keeps; older calls are dropped. An input larger than 64 KiB is recorded as null. Default 8 MiB. */
  maxCallBytes?: number;
  /** Prefix of provider ids. Default `org.openappdefinition.providers.scripted`. */
  idPrefix?: string;
  /**
   * The name a person is shown for these providers when asked for a
   * permission: plain text, at most 80 characters. Default "Sample data, not
   * a real service", so that a person deciding knows that what answers is
   * not the service the capability stands for.
   */
  name?: string;
  /** The store issued file references go into. Default: a store of the scripted providers' own. */
  store?: FileStore;
  /** Content for file references in samples, keyed by the sample reference's `uri` (or `id`). */
  files?: Record<string, { bytes: Uint8Array | string; mediaType: string }>;
  /**
   * The host's interface in which the person completes an interactive
   * operation. Without it, every interactive operation fails with
   * `capability.unavailable`.
   */
  interactions?: InteractionHost;
  /** The clock a sample's dates are moved to today by, when the document gives `$asOf`. Default: real time. */
  clock?: Clock;
}

export interface Scripted {
  /** One provider per capability contract (and catalog version) the tree uses. */
  readonly providers: CapabilityProvider[];
  /** The file store that file references in sample outputs are issued from. */
  readonly store: FileStore;
  /** Calls made so far, oldest first, optionally for one alias (or dotted part key), operation or person. */
  calls(filter?: { alias?: string; operation?: string; person?: string }): ScriptedCall[];
  clearCalls(): void;
  /**
   * Pushes a capability event to every live connection made under `alias`,
   * or, for a dotted key such as `savings.bank`, to the connections of that
   * part only. Returns how many listeners heard it. Throws when the
   * capability's contract has no such event. `about` names the person the
   * event concerns; an event of a personal capability needs one.
   */
  emit(alias: string, event: string, payload: unknown, about?: EventContext): number;
  /** Sets or, with undefined, removes the handler for one operation. */
  handle(alias: string, operation: string, handler: ScriptedHandler | undefined): void;
  /** The provider for a contract, if the tree uses it. */
  providerFor(contractId: string, version?: string): CapabilityProvider | undefined;
  /** Whether calls under this alias (in this part) are answered by a sample or a handler, for anyone or for some person. */
  covers(alias: string, part?: string[]): boolean;
  /**
   * The records the collection under this alias (in this part) starts with,
   * as a fresh copy, when the sample gives them under `$records`; otherwise
   * undefined. A value that is not a list is given as it is, for the record
   * store to refuse.
   */
  records(alias: string, part?: string[]): unknown;
  /**
   * The people of the directory under this alias (in this part), as a fresh
   * copy, when the sample gives them under `$people`; otherwise undefined.
   */
  people(alias: string, part?: string[]): unknown;
  /** The key a connection under this alias (in this part) answers from: its dotted part key when the document has one, else the alias. */
  keyFor(alias: string, part?: string[]): string;
  /** Whether the document gives starting data under `$demo` for the key of this alias (in this part), for anyone or for some person. */
  givesDemo(alias: string, part?: string[]): boolean;
  /**
   * The starting data under `$demo` for a key (as `keyFor` gives it) and a
   * person: the person's own (`own`) when the document has it under
   * `$person`, else everyone's; undefined when there is none.
   */
  demo(key: string, person: string | null): { seed: unknown; own: boolean } | undefined;
  /** The document's `$asOf`, when it gives one. */
  readonly asOf: string | undefined;
}

interface Live {
  alias: string;
  part: string[];
  app: AppRef;
  conn: Connection;
  listeners: Map<string, Set<(payload: unknown, about?: EventContext) => void>>;
}

/** The interaction an interactive operation puts to the person, and what it answers when they cancel. */
function interactionFor(contractId: string, operation: string, input: Record<string, unknown>): { interaction: Interaction; cancelled: () => unknown } {
  const name = contractId.startsWith(`${CORE_CATALOG}:`) ? contractId.slice(CORE_CATALOG.length + 1) : undefined;
  const text = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
  if (name === 'files' && operation === 'pick') {
    const accept = Array.isArray(input['accept']) ? (input['accept'].filter((k) => (FILE_KINDS as readonly unknown[]).includes(k)) as FileKind[]) : ['any' as FileKind];
    return { interaction: { kind: 'pickFiles', accept: accept.length === 0 ? ['any'] : accept, multiple: input['multiple'] === true }, cancelled: () => [] };
  }
  if (name === 'files' && operation === 'save') {
    const bytes = (() => {
      try {
        return new TextEncoder().encode(typeof input['content'] === 'string' ? input['content'] : JSON.stringify(input['content'] ?? null));
      } catch {
        return new Uint8Array(0);
      }
    })();
    return { interaction: { kind: 'saveFile', name: text(input['name']) ?? 'file', mediaType: text(input['mediaType']) ?? 'application/octet-stream', size: bytes.byteLength, bytes }, cancelled: () => null };
  }
  if (name === 'media' && operation === 'capturePhoto') {
    const f = input['facing'];
    return { interaction: { kind: 'capturePhoto', facing: f === 'front' || f === 'back' ? f : 'any' }, cancelled: () => null };
  }
  if (name === 'media' && operation === 'captureAudio') {
    const ms = input['maxDuration'] === undefined ? Number.NaN : durationMs(input['maxDuration']);
    return { interaction: Number.isFinite(ms) && ms > 0 ? { kind: 'captureAudio', maxDurationMs: ms } : { kind: 'captureAudio' }, cancelled: () => null };
  }
  if (name === 'share' && operation === 'send') {
    const share: Interaction = { kind: 'share' };
    if (text(input['title']) !== undefined) share.title = text(input['title'])!;
    if (text(input['text']) !== undefined) share.text = text(input['text'])!;
    if (text(input['url']) !== undefined) share.url = text(input['url'])!;
    if (Array.isArray(input['files'])) share.files = input['files'] as FileRef[];
    return { interaction: share, cancelled: () => false };
  }
  return {
    interaction: { kind: 'operation', contract: contractId, operation, input },
    cancelled: () => fail('the person did not complete it'),
  };
}

function slug(text: string): string {
  return text.replace(/[^A-Za-z0-9.-]+/g, '-');
}

function dotted(part: string[], alias: string): string {
  return [...part, alias].join('.');
}

export function scriptedProviders(linked: Linked, sample: unknown = {}, options: ScriptedOptions = {}): Scripted {
  const doc: SampleDocument = isObject(sample) ? (plainJson(sample, 'the sample document') as SampleDocument) : {};
  const samples: SampleDocument = {};
  for (const [k, v] of Object.entries(doc)) if (!k.startsWith('$')) samples[k] = v;
  /** Samples for one person, by person id. */
  const perPerson = new Map<string, SampleDocument>();
  const byPerson = doc[PERSON_SAMPLES];
  if (isObject(byPerson)) for (const [id, d] of Object.entries(byPerson)) if (isObject(d)) perPerson.set(id, d as SampleDocument);
  // The same for every session: a name written as a reference (`=t('key')`) is the default language's text.
  const appName = typeof linked.definition.meta?.name === 'string' ? fixedText(linked.definition, linked.definition.meta.name, null) : undefined;
  const handlers = new Map<string, ScriptedHandler>(Object.entries(options.handlers ?? {}));
  const asOf = typeof doc[SAMPLE_AS_OF] === 'string' && asOfProblem(doc[SAMPLE_AS_OF]) === undefined ? (doc[SAMPLE_AS_OF] as unknown as string) : undefined;
  const clock = options.clock ?? new SystemClock();
  const record = new BoundedLog<ScriptedCall>(limitOption(options.maxCalls, 'maxCalls', 1000), limitOption(options.maxCallBytes, 'maxCallBytes', 8 * 1024 * 1024));
  const prefix = options.idPrefix ?? 'org.openappdefinition.providers.scripted';
  const name = providerName(options.name, DEFAULT_PROVIDER_NAMES.sample);
  const store = options.store ?? new FileStore();
  const fileContent = new Map<string, { bytes: Uint8Array | string; mediaType: string }>(Object.entries(options.files ?? {}));
  const bindings = treeBindings(linked);
  const live: Live[] = [];
  const groups = new Map<string, { contractId: string; version: string; contract: CapabilityContract; provider: CapabilityProvider }>();

  const hasSamples = (key: string): boolean => (hasOwn(samples, key) && isObject(samples[key])) || [...perPerson.values()].some((d) => hasOwn(d, key) && isObject(d[key]));
  const hasHandlers = (key: string): boolean => [...handlers.keys()].some((k) => k.startsWith(`${key}.`) && !k.slice(key.length + 1).includes('.'));
  /** Whether the sample gives the records the collection under this key starts with; they are for everyone, never for one person. */
  const givesRecords = (key: string): boolean => hasOwn(samples, key) && isObject(samples[key]) && hasOwn(samples[key], SAMPLE_RECORDS);
  /** Whether the sample gives the people of the directory under this key; they are for everyone, never for one person. */
  const givesPeople = (key: string): boolean => hasOwn(samples, key) && isObject(samples[key]) && hasOwn(samples[key], SAMPLE_PEOPLE);
  /** Whether the document gives starting data under `$demo` for this key, for anyone or for some person. */
  const givesDemo = (key: string): boolean => [samples, ...perPerson.values()].some((d) => hasOwn(d, key) && isObject(d[key]) && hasOwn(d[key], SAMPLE_DEMO));

  /** The key a connection answers from: its dotted part key when the document has one, else its alias. */
  const keyFor = (alias: string, part: string[]): string => {
    if (part.length > 0) {
      const key = dotted(part, alias);
      if (hasSamples(key) || hasHandlers(key)) return key;
    }
    return alias;
  };

  /** Replaces sample file references with ones the store issued to `app`, handed over for `person`. */
  const issueFiles = (app: AppRef, person: PersonRef | null, ref: Record<string, unknown>): unknown => {
    const sampleKey = typeof ref['uri'] === 'string' ? ref['uri'] : typeof ref['id'] === 'string' ? ref['id'] : undefined;
    let name = 'file';
    try {
      name = checkFileName(ref['name']);
    } catch {
      name = 'file';
    }
    let sampleType: string | undefined;
    try {
      sampleType = checkMediaType(ref['mediaType']);
    } catch {
      sampleType = undefined;
    }
    const given = sampleKey !== undefined && fileContent.has(sampleKey) ? fileContent.get(sampleKey)! : undefined;
    let content: FileContent;
    if (given !== undefined) content = { name, mediaType: given.mediaType, bytes: given.bytes };
    else if (sampleType?.startsWith('image/') === true) content = { name, mediaType: 'image/svg+xml', bytes: placeholderSvg(name) };
    else content = { name, mediaType: sampleType ?? 'application/octet-stream', bytes: '' };
    return store.add(content, app, { person, via: 'sample' });
  };

  const makeProvider = (contractId: string, version: string, contract: CapabilityContract, catalog: Catalog): CapabilityProvider => ({
    // A second catalog version of the same contract gets the version in its id, so ids stay unique.
    id: [...groups.values()].some((g) => g.contractId === contractId) ? `${prefix}.${slug(contractId)}.${slug(version)}` : `${prefix}.${slug(contractId)}`,
    name,
    contract: contractId,
    version,
    pricing: { model: 'free' },
    connect(config: unknown, ctx: unknown): ProviderInstance {
      const { app, alias, part } = readConnect(ctx);
      const me: Live = { alias, part, app, conn: new Connection(), listeners: new Map() };
      live.push(me);
      me.conn.onDispose(() => {
        me.listeners.clear();
        const i = live.indexOf(me);
        if (i >= 0) live.splice(i, 1);
      });
      const operations = contract.interface.operations ?? {};
      const events = contract.interface.events ?? {};
      // Answered from the sample alone, nothing leaves the app; a handler is the host's own code and promises nothing.
      const handled = hasHandlers(keyFor(alias, part)) || hasHandlers(alias);
      return guarded({
        ...(handled ? {} : { contained: containedScopes(Object.keys(contract.interface.scopes ?? {}), SAMPLE_NOT_ASKED) }),
        async call(operation, input, callCtx) {
          me.conn.check();
          const signal = readSignal(callCtx);
          throwIfAborted(signal);
          const principal = (isObject(callCtx) ? callCtx['principal'] : undefined) as Principal;
          const person = readPerson(callCtx);
          const onceKey = readOnce(callCtx);
          const inputCopy = safeCopy(input);
          const entry: ScriptedCall = { alias, part: [...part], operation: String(operation).slice(0, 200), app: { ...app }, input: jsonSize(inputCopy) > MAX_RECORDED_INPUT ? null : inputCopy, principal: safeCopy(principal) as Principal, person, ok: false };
          if (onceKey !== undefined) entry.once = onceKey;
          record.push(entry, jsonSize(entry) + 64);
          if (typeof operation !== 'string' || !hasOwn(operations, operation)) fail(`the contract of ${alias} has no operation ${JSON.stringify(String(operation).slice(0, 64))}`);
          const key = keyFor(alias, part);
          const handler = handlers.get(`${key}.${operation}`) ?? (key === alias ? undefined : handlers.get(`${alias}.${operation}`));
          const copy = (isObject(input) ? plainJson(input, 'the input') : {}) as Record<string, unknown>;
          // An interactive operation is the person's to complete; nothing answers it before they do.
          if (operations[operation]!.interactive === true) {
            const asked = interactionFor(contractId, operation, copy);
            const at = { app, alias, part, ...(appName === undefined ? {} : { appName }) };
            const result = await askPerson(options.interactions, asked.interaction, at, principal, person, signal);
            me.conn.check();
            if (!result.done) {
              const cancelled = asked.cancelled();
              entry.ok = true;
              return cancelled;
            }
          }
          let out: unknown;
          if (handler !== undefined) {
            const hctx: ScriptedContext = { alias, part: [...part], operation, app: { ...app }, config: safeCopy(config), principal, person, signal };
            if (onceKey !== undefined) hctx.once = onceKey;
            try {
              out = await untilAborted(Promise.resolve().then(() => handler(copy, hctx)), signal);
            } catch (e) {
              // A handler is the host's own code, standing in for a service: its message is passed on as the service's.
              if (e instanceof ProviderError) throw e;
              fail(e instanceof Error && typeof e.message === 'string' ? e.message.slice(0, 2000) : 'the scripted answer failed');
            }
            throwIfAborted(signal);
            entry.ok = true;
            return out === undefined ? null : structuredClone(out);
          }
          const s = sampleFor(samples, perPerson, person, key, operation);
          if (!s.found && givesRecords(key)) fail(`${key} gives the records its collection starts with, which only a records provider answers from`);
          if (!s.found && givesPeople(key)) fail(`${key} gives the people of its directory, which only a directory provider answers from`);
          if (!s.found && givesDemo(key)) fail(`${key} gives starting data under ${SAMPLE_DEMO}, which only a demonstration provider answers from`);
          if (!s.found) fail(`no sample output for ${key}.${operation}`);
          out = s.value === undefined ? null : structuredClone(s.value);
          const declared = operations[operation]!.output;
          // A sample written for an earlier day is moved to today each time it is given.
          if (declared !== undefined && asOf !== undefined) out = moveDates(catalogTypeContext(catalog), declared, out, daysToMove(asOf, clock.now()));
          if (declared !== undefined && mentionsFileRef(catalog, declared)) out = replaceFileRefs(catalog, declared, out, (ref) => issueFiles(app, person, ref));
          entry.ok = true;
          return out;
        },
        subscribe(event, listener) {
          if (typeof event !== 'string' || !hasOwn(events, event) || typeof listener !== 'function' || me.conn.disposed) return () => {};
          let set = me.listeners.get(event);
          if (set === undefined) {
            set = new Set();
            me.listeners.set(event, set);
          }
          const s = set;
          s.add(listener);
          return () => {
            s.delete(listener);
          };
        },
        dispose: () => me.conn.dispose(),
      });
    },
  });

  for (const b of bindings) {
    const key = `${b.contractId}@${b.catalog.version}`;
    if (groups.has(key)) continue;
    groups.set(key, { contractId: b.contractId, version: b.catalog.version, contract: b.contract, provider: makeProvider(b.contractId, b.catalog.version, b.contract, b.catalog) });
  }

  /** Whether a connection is addressed by an alias or a dotted part key. */
  const addressed = (target: string, l: { alias: string; part: string[] }): boolean => (target.includes('.') ? dotted(l.part, l.alias) === target : l.alias === target);

  return {
    providers: [...groups.values()].map((g) => g.provider),
    store,
    calls(filter) {
      return record
        .list()
        .filter(
          (c) =>
            (filter?.alias === undefined || addressed(filter.alias, c)) &&
            (filter?.operation === undefined || c.operation === filter.operation) &&
            (filter?.person === undefined || c.person?.id === filter.person),
        )
        .map((c) => structuredClone(c));
    },
    clearCalls: () => record.clear(),
    emit(alias, event, payload, about) {
      const known = bindings.some((b) => addressed(alias, { alias: b.alias, part: b.path }) && hasOwn(b.contract.interface.events ?? {}, event));
      if (!known) throw new Error(`the capability ${alias} has no event ${event}`);
      let heard = 0;
      for (const l of [...live]) {
        if (!addressed(alias, l) || l.conn.disposed) continue;
        for (const listener of [...(l.listeners.get(event) ?? [])]) {
          heard++;
          try {
            listener(structuredClone(payload), about === undefined ? undefined : structuredClone(about));
          } catch {
            // A failing listener does not stop delivery to the others.
          }
        }
      }
      return heard;
    },
    handle(alias, operation, handler) {
      if (handler === undefined) handlers.delete(`${alias}.${operation}`);
      else handlers.set(`${alias}.${operation}`, handler);
    },
    providerFor(contractId, version) {
      for (const g of groups.values()) if (g.contractId === contractId && (version === undefined || g.version === version)) return g.provider;
      return undefined;
    },
    covers(alias, part = []) {
      const key = keyFor(alias, part);
      return hasSamples(key) || hasHandlers(key);
    },
    records(alias, part = []) {
      const key = keyFor(alias, part);
      return givesRecords(key) ? structuredClone(samples[key]![SAMPLE_RECORDS]) : undefined;
    },
    people(alias, part = []) {
      const key = keyFor(alias, part);
      return givesPeople(key) ? structuredClone(samples[key]![SAMPLE_PEOPLE]) : undefined;
    },
    keyFor: (alias, part = []) => keyFor(alias, part),
    givesDemo: (alias, part = []) => givesDemo(keyFor(alias, part)),
    demo(key, person) {
      const own = person === null ? undefined : perPerson.get(person)?.[key];
      if (isObject(own) && hasOwn(own, SAMPLE_DEMO)) return { seed: structuredClone(own[SAMPLE_DEMO]), own: true };
      const all = samples[key];
      return isObject(all) && hasOwn(all, SAMPLE_DEMO) ? { seed: structuredClone(all[SAMPLE_DEMO]), own: false } : undefined;
    },
    asOf,
  };
}

/** The sample for a call: the person's own when the document has one, else the one for everyone. */
function sampleFor(samples: SampleDocument, perPerson: Map<string, SampleDocument>, person: PersonRef | null, key: string, operation: string): { found: boolean; value?: unknown } {
  const from = (doc: SampleDocument | undefined): { found: boolean; value?: unknown } => {
    const entry = doc !== undefined && hasOwn(doc, key) ? doc[key] : undefined;
    if (!isObject(entry) || !hasOwn(entry, operation)) return { found: false };
    return { found: true, value: entry[operation] };
  };
  if (person !== null) {
    const own = from(perPerson.get(person.id));
    if (own.found) return own;
  }
  return from(samples);
}

/** Largest call input kept in the record of calls, as JSON text. */
const MAX_RECORDED_INPUT = 64 * 1024;

function safeCopy(value: unknown): unknown {
  try {
    return plainJson(value, 'the value');
  } catch {
    return null;
  }
}

/** One problem `validateSample` found. */
export interface SampleProblem {
  /** `<alias>` or `<alias>.<operation>`, or empty for the document itself. */
  path: string;
  message: string;
}

/**
 * Checks a sample document against a definition: every key must be an
 * alias that the definition or an unmapped part capability declares, or the
 * dotted key (`savings.bank`) of an unmapped part capability; every
 * operation must be in that capability's contract; and every output must
 * conform to the operation's output type. Answers for one person, under
 * `$person`, are checked the same way. `$records`, `$people` and `$demo`
 * are checked as their providers describe them, `$asOf` must be a date, and
 * the document may hold no other key that starts with `$`. A key is matched by its name in a map built once
 * from the bindings, so the work grows with the keys plus the bindings, not
 * with their product; `work.steps` counts the bindings put in the map and
 * the keys looked up in it.
 */
export function validateSample(linked: Linked, sample: unknown, work?: { steps: number }): SampleProblem[] {
  if (!isObject(sample)) return [{ path: '', message: 'the sample document must be an object' }];
  // The same limits as scriptedProviders: a document it would refuse is reported here, and nothing deeper is walked.
  let doc: Record<string, unknown>;
  try {
    doc = plainJson(sample, 'the sample document') as Record<string, unknown>;
  } catch (e) {
    return [{ path: '', message: e instanceof ProviderError ? e.message : 'the sample document is not plain data' }];
  }
  const problems: SampleProblem[] = [];
  // Each binding under its alias, and a binding of a part also under its dotted key, in the order of the bindings.
  const byAlias = new Map<string, TreeBinding[]>();
  const byDotted = new Map<string, TreeBinding[]>();
  const put = (map: Map<string, TreeBinding[]>, key: string, b: TreeBinding): void => {
    const list = map.get(key);
    if (list === undefined) map.set(key, [b]);
    else list.push(b);
  };
  for (const b of treeBindings(linked)) {
    if (work !== undefined) work.steps++;
    put(byAlias, b.alias, b);
    if (b.path.length > 0) put(byDotted, dotted(b.path, b.alias), b);
  }
  const doc0 = doc;
  /** The records an alias's collection starts with: for a records capability only, for everyone, with nothing beside them, and within what a store holds. */
  const checkRecords = (entry: Record<string, unknown>, path: string, alias: string, matches: TreeBinding[], personal: boolean): void => {
    const at = `${path}.${SAMPLE_RECORDS}`;
    if (personal) {
      problems.push({ path: at, message: `records are not personal: every person of the app reads the same collection, so give them under ${alias}.${SAMPLE_RECORDS} at the top level of the document` });
      return;
    }
    const other = matches.find((b) => b.contractId !== RECORDS_CONTRACT);
    if (other !== undefined) {
      const where = other.path.length === 0 ? '' : ` (in part ${other.path.join('.')})`;
      problems.push({ path: at, message: `only a capability of ${RECORDS_CONTRACT} holds records under ${SAMPLE_RECORDS}; ${path} is a capability of ${other.contractId}${where}, so give the outputs of its operations instead` });
      return;
    }
    for (const op of Object.keys(entry)) {
      if (op !== SAMPLE_RECORDS) problems.push({ path: `${path}.${op}`, message: `${path} gives its records under ${SAMPLE_RECORDS}, and those records answer every operation, ${op} too; remove this output` });
    }
    const list = entry[SAMPLE_RECORDS];
    if (!Array.isArray(list)) {
      problems.push({ path: at, message: `${SAMPLE_RECORDS} must be a list of records, each an object of its fields, such as [{ "id": "T-1", "subject": "..." }]` });
      return;
    }
    const limits = RECORD_STORE_DEFAULTS;
    if (list.length > limits.maxRecords) {
      problems.push({ path: at, message: `a collection holds at most ${limits.maxRecords} records, and this list has ${list.length}; give fewer` });
      return;
    }
    const seen = new Map<string, number>();
    let bytes = 0;
    list.forEach((r, i) => {
      if (work !== undefined) work.steps++;
      if (!isObject(r)) {
        problems.push({ path: `${at}.${i}`, message: 'each record must be an object of its fields' });
        return;
      }
      const size = jsonSize(r);
      bytes += size;
      if (size > limits.maxRecordBytes) problems.push({ path: `${at}.${i}`, message: `a record may take at most ${limits.maxRecordBytes} bytes as JSON, and this one takes ${size}` });
      if (!hasOwn(r, 'id')) return;
      const id = r['id'];
      if (!isRecordId(id)) {
        problems.push({ path: `${at}.${i}.id`, message: 'a record id must be text of 1 to 256 characters with no line breaks or other control characters; leave it out to have one given' });
        return;
      }
      const first = seen.get(id);
      if (first !== undefined) problems.push({ path: `${at}.${i}.id`, message: `the id ${JSON.stringify(id.slice(0, 64))} is the id of record ${first} already; each record needs an id of its own` });
      else seen.set(id, i);
    });
    if (bytes > limits.maxCollectionBytes) problems.push({ path: at, message: `a collection holds at most ${limits.maxCollectionBytes} bytes of records as JSON, and these take ${bytes}; give fewer or smaller records` });
  };
  /** The people of a directory: for a directory capability only, for everyone, with nothing beside them, and within the limits of a sample directory. */
  const checkPeople = (entry: Record<string, unknown>, path: string, alias: string, matches: TreeBinding[], personal: boolean): void => {
    const at = `${path}.${SAMPLE_PEOPLE}`;
    if (personal) {
      problems.push({ path: at, message: `a directory is the organization's: every person of the app reads the same people, so give them under ${alias}.${SAMPLE_PEOPLE} at the top level of the document` });
      return;
    }
    const other = matches.find((b) => b.contractId !== DIRECTORY_CONTRACT);
    if (other !== undefined) {
      const where = other.path.length === 0 ? '' : ` (in part ${other.path.join('.')})`;
      problems.push({ path: at, message: `only a capability of ${DIRECTORY_CONTRACT} lists people under ${SAMPLE_PEOPLE}; ${path} is a capability of ${other.contractId}${where}, so give the outputs of its operations instead` });
      return;
    }
    for (const op of Object.keys(entry)) {
      if (op !== SAMPLE_PEOPLE) problems.push({ path: `${path}.${op}`, message: `${path} gives its people under ${SAMPLE_PEOPLE}, and those people answer every operation, ${op} too; remove this output` });
    }
    const list = entry[SAMPLE_PEOPLE];
    if (work !== undefined && Array.isArray(list)) work.steps += list.length;
    for (const p of peopleProblems(list)) problems.push({ path: p.at === '' ? at : `${at}.${p.at}`, message: p.message });
  };
  /** The starting data of a demonstration provider: for a contract that has one, with nothing beside it, as that provider describes it. */
  const checkDemo = (entry: Record<string, unknown>, path: string, matches: TreeBinding[]): void => {
    const at = `${path}.${SAMPLE_DEMO}`;
    for (const op of Object.keys(entry)) {
      if (op !== SAMPLE_DEMO) problems.push({ path: `${path}.${op}`, message: `${path} gives its starting data under ${SAMPLE_DEMO}, and the demonstration provider answers every operation, ${op} too; remove this output` });
    }
    const done = new Set<string>();
    for (const b of matches) {
      const key = `${b.contractId}@${b.catalog.version}`;
      if (done.has(key)) continue;
      done.add(key);
      const kind = demoKindFor(b.contractId, b.catalog.version);
      if (kind === undefined) {
        const where = b.path.length === 0 ? '' : ` (in part ${b.path.join('.')})`;
        problems.push({ path: at, message: `${SAMPLE_DEMO} exists only for the contracts the examples define (${DEMO_CONTRACTS.join(' and ')}), which have demonstration providers; ${path} is a capability of ${b.contractId}${where}, so give the outputs of its operations instead` });
        continue;
      }
      if (work !== undefined) work.steps++;
      for (const p of kind.seedProblems(entry[SAMPLE_DEMO], b.catalog)) problems.push({ path: p.at === '' ? at : `${at}.${p.at}`, message: p.message });
    }
  };
  const checkDocument = (doc: Record<string, unknown>, prefix: string): void => {
    for (const alias of Object.keys(doc)) {
      const path = `${prefix}${alias}`;
      if (alias.startsWith('$')) {
        if (prefix === '' && alias === PERSON_SAMPLES) continue;
        if (alias === SAMPLE_AS_OF) {
          const problem = prefix === '' ? asOfProblem(doc[alias]) : `the day a sample's dates were written for is the whole document's: give ${SAMPLE_AS_OF} at its top level`;
          if (problem !== undefined) problems.push({ path, message: problem });
          continue;
        }
        problems.push({ path, message: prefix === '' ? `a sample document has no section ${alias}; answers for one person go under ${PERSON_SAMPLES}` : 'answers for one person cannot hold another section' });
        continue;
      }
      const entry = doc[alias];
      if (work !== undefined) work.steps++;
      const matches = (alias.includes('.') ? byDotted.get(alias) : byAlias.get(alias)) ?? [];
      if (matches.length === 0) {
        const hint = alias.includes('.') ? '; a dotted key names a part capability its parent does not map, as <part>.<alias>' : '';
        problems.push({ path, message: `the definition declares no capability ${alias} that a provider is connected for${hint}` });
        continue;
      }
      if (!isObject(entry)) {
        problems.push({ path, message: 'the samples of a capability must be an object of operation outputs' });
        continue;
      }
      if (hasOwn(entry, SAMPLE_RECORDS)) {
        checkRecords(entry, path, alias, matches, prefix !== '');
        continue;
      }
      if (hasOwn(entry, SAMPLE_PEOPLE)) {
        checkPeople(entry, path, alias, matches, prefix !== '');
        continue;
      }
      if (hasOwn(entry, SAMPLE_DEMO)) {
        checkDemo(entry, path, matches);
        continue;
      }
      // Outputs for one person of a capability whose starting data the document gives for everyone are never used: the demonstration provider answers.
      if (prefix !== '' && isObject(doc0[alias]) && hasOwn(doc0[alias], SAMPLE_DEMO)) {
        for (const op of Object.keys(entry)) problems.push({ path: `${path}.${op}`, message: `${alias} gives its starting data under ${SAMPLE_DEMO}, so the demonstration provider answers every operation and these answers are never used; give this person their own starting data under ${SAMPLE_DEMO} instead` });
        continue;
      }
      // Outputs for one person of a capability whose records the document gives are never used: the records answer everyone.
      if (prefix !== '' && isObject(doc0[alias]) && hasOwn(doc0[alias], SAMPLE_RECORDS)) {
        for (const op of Object.keys(entry)) problems.push({ path: `${path}.${op}`, message: `${alias} gives its records under ${SAMPLE_RECORDS} for everyone, so the records answer every operation and answers for one person are never used; remove them` });
        continue;
      }
      // The same for a directory whose people the document gives.
      if (prefix !== '' && isObject(doc0[alias]) && hasOwn(doc0[alias], SAMPLE_PEOPLE)) {
        for (const op of Object.keys(entry)) problems.push({ path: `${path}.${op}`, message: `${alias} gives its people under ${SAMPLE_PEOPLE} for everyone, so the people answer every operation and answers for one person are never used; remove them` });
        continue;
      }
      for (const op of Object.keys(entry)) {
        for (const b of matches) {
          const where = b.path.length === 0 ? '' : ` (in part ${b.path.join('.')})`;
          const operation = b.contract.interface.operations?.[op];
          if (!isObject(operation) || !hasOwn(b.contract.interface.operations ?? {}, op)) {
            const hint =
              op.startsWith('$') && b.contractId === RECORDS_CONTRACT
                ? `; the records a collection starts with go under ${SAMPLE_RECORDS}`
                : op.startsWith('$') && b.contractId === DIRECTORY_CONTRACT
                  ? `; the people of a directory go under ${SAMPLE_PEOPLE}`
                  : op.startsWith('$') && demoKindFor(b.contractId, b.catalog.version) !== undefined
                    ? `; the starting data of its demonstration provider goes under ${SAMPLE_DEMO}`
                    : '';
            problems.push({ path: `${path}.${op}`, message: `the contract ${b.contractId}${where} has no operation ${op}${hint}` });
            continue;
          }
          if (operation.output === undefined) continue;
          const issues = validateValue(catalogTypeContext(b.catalog), operation.output, entry[op]);
          if (issues.length > 0) {
            const i = issues[0]!;
            problems.push({ path: `${path}.${op}`, message: `the output does not match ${typeof operation.output === 'string' ? operation.output : 'the output type'}${where}: ${i.pointer === '' ? '' : `${i.pointer}: `}${i.message}` });
          }
        }
      }
    }
  };
  checkDocument(doc, '');
  const byPerson = doc[PERSON_SAMPLES];
  if (byPerson !== undefined) {
    if (!isObject(byPerson)) problems.push({ path: PERSON_SAMPLES, message: 'answers for one person must be an object keyed by person id' });
    else {
      for (const [id, doc] of Object.entries(byPerson)) {
        if (id === '' || id.length > 256) problems.push({ path: `${PERSON_SAMPLES}.${id}`, message: 'a person id must be 1 to 256 characters' });
        else if (!isObject(doc)) problems.push({ path: `${PERSON_SAMPLES}.${id}`, message: 'the answers for a person must be a sample document' });
        else checkDocument(doc, `${PERSON_SAMPLES}.${id}.`);
      }
    }
  }
  return problems;
}
