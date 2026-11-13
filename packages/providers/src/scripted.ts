/**
 * Scripted providers: capability providers that answer from a sample
 * document instead of a real service, for demos, tests and the examples.
 *
 * A sample document maps a capability alias to its operations' outputs:
 * `{ "<alias>": { "<operation>": <output> } }`. Every call answers with a
 * fresh deep copy of the output, so nothing an app does to a result changes
 * the sample.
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
import { capabilityContract, catalogTypeContext, validateValue } from '@openappdefinition/core';
import type { CapabilityContract, Catalog, Linked } from '@openappdefinition/core';
import type { AppRef, CapabilityProvider, Principal, ProviderInstance } from '@openappdefinition/runtime';
import { FileStore, checkFileName, checkMediaType } from './files.ts';
import type { FileContent } from './files.ts';
import { mentionsFileRef, placeholderSvg, replaceFileRefs } from './filerefs.ts';
import { Connection, Ring, hasOwn, isObject, limitOption, plainJson, readConnect, readSignal, throwIfAborted, untilAborted } from './util.ts';
import type { IdSource } from './util.ts';

/** `{ "<alias>": { "<operation>": <output> } }`. */
export type SampleDocument = Record<string, Record<string, unknown>>;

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
  /** Prefix of provider ids. Default `org.openappdefinition.providers.scripted`. */
  idPrefix?: string;
  /** The store issued file references go into. Default: a store of the scripted providers' own. */
  store?: FileStore;
  /** Id source for that default store. */
  newId?: IdSource;
  /** Content for file references in samples, keyed by the sample reference's `uri` (or `id`). */
  files?: Record<string, { bytes: Uint8Array | string; mediaType: string }>;
}

export interface Scripted {
  /** One provider per capability contract (and catalog version) the tree uses. */
  readonly providers: CapabilityProvider[];
  /** The file store that file references in sample outputs are issued from. */
  readonly store: FileStore;
  /** Calls made so far, oldest first, optionally for one alias (or dotted part key) or operation. */
  calls(filter?: { alias?: string; operation?: string }): ScriptedCall[];
  clearCalls(): void;
  /**
   * Pushes a capability event to every live connection made under `alias`,
   * or, for a dotted key such as `savings.bank`, to the connections of that
   * part only. Returns how many listeners heard it. Throws when the
   * capability's contract has no such event.
   */
  emit(alias: string, event: string, payload: unknown): number;
  /** Sets or, with undefined, removes the handler for one operation. */
  handle(alias: string, operation: string, handler: ScriptedHandler | undefined): void;
  /** The provider for a contract, if the tree uses it. */
  providerFor(contractId: string, version?: string): CapabilityProvider | undefined;
  /** Whether calls under this alias (in this part) are answered by a sample or a handler. */
  covers(alias: string, part?: string[]): boolean;
}

interface Live {
  alias: string;
  part: string[];
  app: AppRef;
  conn: Connection;
  listeners: Map<string, Set<(payload: unknown) => void>>;
}

function slug(text: string): string {
  return text.replace(/[^A-Za-z0-9.-]+/g, '-');
}

function dotted(part: string[], alias: string): string {
  return [...part, alias].join('.');
}

export function scriptedProviders(linked: Linked, sample: unknown = {}, options: ScriptedOptions = {}): Scripted {
  const samples: SampleDocument = isObject(sample) ? (plainJson(sample, 'the sample document') as SampleDocument) : {};
  const handlers = new Map<string, ScriptedHandler>(Object.entries(options.handlers ?? {}));
  const record = new Ring<ScriptedCall>(limitOption(options.maxCalls, 'maxCalls', 1000));
  const prefix = options.idPrefix ?? 'org.openappdefinition.providers.scripted';
  const store = options.store ?? new FileStore(options.newId === undefined ? {} : { newId: options.newId });
  const fileContent = new Map<string, { bytes: Uint8Array | string; mediaType: string }>(Object.entries(options.files ?? {}));
  const bindings = treeBindings(linked);
  const live: Live[] = [];
  const groups = new Map<string, { contractId: string; version: string; contract: CapabilityContract; provider: CapabilityProvider }>();

  const hasSamples = (key: string): boolean => hasOwn(samples, key) && isObject(samples[key]);
  const hasHandlers = (key: string): boolean => [...handlers.keys()].some((k) => k.startsWith(`${key}.`) && !k.slice(key.length + 1).includes('.'));

  /** The key a connection answers from: its dotted part key when the document has one, else its alias. */
  const keyFor = (alias: string, part: string[]): string => {
    if (part.length > 0) {
      const key = dotted(part, alias);
      if (hasSamples(key) || hasHandlers(key)) return key;
    }
    return alias;
  };

  /** Replaces sample file references with ones the store issued to `app`. */
  const issueFiles = (app: AppRef, ref: Record<string, unknown>): unknown => {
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
    return store.add(content, app);
  };

  const makeProvider = (contractId: string, version: string, contract: CapabilityContract, catalog: Catalog): CapabilityProvider => ({
    // A second catalog version of the same contract gets the version in its id, so ids stay unique.
    id: [...groups.values()].some((g) => g.contractId === contractId) ? `${prefix}.${slug(contractId)}.${slug(version)}` : `${prefix}.${slug(contractId)}`,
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
      return {
        async call(operation, input, callCtx) {
          me.conn.check();
          const signal = readSignal(callCtx);
          throwIfAborted(signal);
          const principal = (isObject(callCtx) ? callCtx['principal'] : undefined) as Principal;
          const entry: ScriptedCall = { alias, part: [...part], operation: String(operation), app: { ...app }, input: safeCopy(input), principal: safeCopy(principal) as Principal, ok: false };
          record.push(entry);
          if (typeof operation !== 'string' || !hasOwn(operations, operation)) throw new Error(`the contract of ${alias} has no operation ${JSON.stringify(String(operation).slice(0, 64))}`);
          const key = keyFor(alias, part);
          const handler = handlers.get(`${key}.${operation}`) ?? (key === alias ? undefined : handlers.get(`${alias}.${operation}`));
          let out: unknown;
          if (handler !== undefined) {
            const copy = (isObject(input) ? plainJson(input, 'the input') : {}) as Record<string, unknown>;
            out = await untilAborted(Promise.resolve().then(() => handler(copy, { alias, part: [...part], operation, app: { ...app }, config: safeCopy(config), principal, signal })), signal);
            throwIfAborted(signal);
            entry.ok = true;
            return out === undefined ? null : structuredClone(out);
          }
          const s = sampleFor(samples, key, operation);
          if (!s.found) throw new Error(`no sample output for ${key}.${operation}`);
          out = s.value === undefined ? null : structuredClone(s.value);
          const declared = operations[operation]!.output;
          if (declared !== undefined && mentionsFileRef(catalog, declared)) out = replaceFileRefs(catalog, declared, out, (ref) => issueFiles(app, ref));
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
      };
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
        .filter((c) => (filter?.alias === undefined || addressed(filter.alias, c)) && (filter?.operation === undefined || c.operation === filter.operation))
        .map((c) => structuredClone(c));
    },
    clearCalls: () => record.clear(),
    emit(alias, event, payload) {
      const known = bindings.some((b) => addressed(alias, { alias: b.alias, part: b.path }) && hasOwn(b.contract.interface.events ?? {}, event));
      if (!known) throw new Error(`the capability ${alias} has no event ${event}`);
      let heard = 0;
      for (const l of [...live]) {
        if (!addressed(alias, l) || l.conn.disposed) continue;
        for (const listener of [...(l.listeners.get(event) ?? [])]) {
          heard++;
          try {
            listener(structuredClone(payload));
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
  };
}

function sampleFor(samples: SampleDocument, key: string, operation: string): { found: boolean; value?: unknown } {
  const entry = hasOwn(samples, key) ? samples[key] : undefined;
  if (!isObject(entry) || !hasOwn(entry, operation)) return { found: false };
  return { found: true, value: entry[operation] };
}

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
 * conform to the operation's output type.
 */
export function validateSample(linked: Linked, sample: unknown): SampleProblem[] {
  if (!isObject(sample)) return [{ path: '', message: 'the sample document must be an object' }];
  const problems: SampleProblem[] = [];
  const bindings = treeBindings(linked);
  for (const alias of Object.keys(sample)) {
    const entry = sample[alias];
    const matches = alias.includes('.') ? bindings.filter((b) => b.path.length > 0 && dotted(b.path, b.alias) === alias) : bindings.filter((b) => b.alias === alias);
    if (matches.length === 0) {
      const hint = alias.includes('.') ? '; a dotted key names a part capability its parent does not map, as <part>.<alias>' : '';
      problems.push({ path: alias, message: `the definition declares no capability ${alias} that a provider is connected for${hint}` });
      continue;
    }
    if (!isObject(entry)) {
      problems.push({ path: alias, message: 'the samples of a capability must be an object of operation outputs' });
      continue;
    }
    for (const op of Object.keys(entry)) {
      for (const b of matches) {
        const where = b.path.length === 0 ? '' : ` (in part ${b.path.join('.')})`;
        const operation = b.contract.interface.operations?.[op];
        if (!isObject(operation) || !hasOwn(b.contract.interface.operations ?? {}, op)) {
          problems.push({ path: `${alias}.${op}`, message: `the contract ${b.contractId}${where} has no operation ${op}` });
          continue;
        }
        if (operation.output === undefined) continue;
        const issues = validateValue(catalogTypeContext(b.catalog), operation.output, entry[op]);
        if (issues.length > 0) {
          const i = issues[0]!;
          problems.push({ path: `${alias}.${op}`, message: `the output does not match ${typeof operation.output === 'string' ? operation.output : 'the output type'}${where}: ${i.pointer === '' ? '' : `${i.pointer}: `}${i.message}` });
        }
      }
    }
  }
  return problems;
}
