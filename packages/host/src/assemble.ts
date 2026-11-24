/**
 * Assembling a runtime `Host` for one app read from disk: providers chosen
 * by `providersFor` (scripted from the sample document, reference providers
 * otherwise, one shared file store kept in the data directory), wrapped so
 * the host can steer them (`controlProviders`: capabilities left unbound,
 * going offline, delivering an event, replacing an answer), the
 * worker-backed code runner, and the data directory's storage, grant store
 * and audit log.
 */
import { randomUUID } from 'node:crypto';
import { FileStore, controlProviders, providersFor } from '@openappdefinition/providers';
import type { ControlledAnswer, InteractionHost, ProviderControl, ProviderSet, ProvidersForOptions } from '@openappdefinition/providers';
import type { AgentFileRef, AgentFiles } from '@openappdefinition/mcp';
import { Host, SystemClock } from '@openappdefinition/runtime';
import type { App, AppRef, Approver, Clock, HostConfig, LoadResult, Principal, Surface } from '@openappdefinition/runtime';
import { createNodeCodeRunner } from './code-runner.ts';
import type { AppData } from './data.ts';
import { HostError, messageOf } from './errors.ts';
import type { LoadedSource } from './source.ts';
import { MAX_DEVICES } from './source.ts';
import { WaitingUploads } from './uploads.ts';
import { WorkInFlight, watchedProviders, watchedRunner } from './work.ts';

export interface AssembleOptions {
  approver: Approver;
  /** How a person completes an interactive operation: the host's own interface (see `pageInteractions`). Without it such operations fail with `capability.unavailable`. */
  interactions?: InteractionHost;
  /** What the painter can draw; see `HostConfig.controls`. */
  controls?: HostConfig['controls'];
  /** Options passed on to `providersFor`, beside the sample, the stores and the interaction host. */
  providers?: Omit<ProvidersForOptions, 'sample' | 'files' | 'clock' | 'interactions'>;
  clock?: Clock;
  /**
   * The surfaces this host serves, so the resolution report says which
   * declared surfaces are missing. See `servedSurfaces`. Default: the
   * runtime's (all three).
   */
  surfaces?: Surface[];
  /** Whether the host starts with a network connection (`env.online`). Default true. */
  online?: boolean;
  /**
   * Values for capability configuration the definition leaves out, by the
   * capability's alias (a part's as `part.alias`) and field: `{ 'http.baseUrl': 'https://...' }`.
   * The runtime checks each against the contract and reports it as supplied by the host.
   */
  config?: Readonly<Record<string, unknown>>;
  /** The ids of the people of the instance, whom a notification may be sent to. Default: the sender only. */
  people?: () => readonly string[];
  /** Bounds the runtime leaves to the host; see "Bounds" in the README. */
  bounds?: HostBounds;
  /** When optional requests are asked: `later` (the default), when the person's own act first needs one, or `load`. */
  askOptional?: 'load' | 'later';
  /** Uploads waiting for something to take them (see `WaitingUploads`): how long one waits (default 600000 ms) and how many and how many bytes one person may have waiting (default 8 and 16 MiB). */
  uploads?: { timeoutMs?: number; maxFiles?: number; maxBytes?: number; log?: (line: string) => void };
  /** Agent sessions the host serves at once (default 4), so that a person on every device with an agent beside them stays within the runtime's sessions per person. */
  agentSessions?: number;
}

/** The runtime's bounds a host decides. Every one keeps the runtime's default unless given. */
export type HostBounds = Pick<HostConfig, 'maxGrantChangesPerPerson' | 'maxUnattended' | 'maxEffectRecordsPerPerson' | 'maxEffectBytesPerPerson' | 'maxSessions' | 'maxSessionsPerPerson' | 'maxPeople'>;

/** A file reference as the runtime's `fileRefs` hook receives it. */
export interface FileRefLike {
  uri: string;
  id?: string;
}

/**
 * Which file references each agent was given on each instance, so an
 * agent's input may name only files it received there: in a tool's output,
 * in a resource it read, or for a file it handed to the host. The runtime
 * asks `accepts` for every value of an agent's input typed as a file
 * reference, with the instance the call is made on. What an agent was given
 * is remembered while the host runs.
 */
export class AgentFileRefs {
  private readonly files: FileStore;
  private readonly given = new Map<string, Set<string>>();
  private static readonly MAX_PER_AGENT = 10_000;
  private static readonly MAX_HOLDERS = 1_000;
  private readonly uploads: WaitingUploads | undefined;

  /** `uploads`, when given, learns of every waiting upload a person or their agent offers in an input, which takes it. */
  constructor(files: FileStore, uploads?: WaitingUploads) {
    this.files = files;
    this.uploads = uploads;
  }

  private static keyOf(app: AppRef, agent: string): string {
    return JSON.stringify([app.id, app.instance, agent]);
  }

  /** The store's reference behind `ref`, when the file was issued to `app`. */
  private own(ref: unknown, app: AppRef): { id: string; uri: string } | undefined {
    if (ref === null || typeof ref !== 'object' || app === null || typeof app !== 'object') return undefined;
    const r = ref as { uri?: unknown; id?: unknown };
    if (typeof r.uri !== 'string' || r.uri === '') return undefined;
    const f = this.files.refForUri(r.uri, app);
    if (f === undefined || f.uri === undefined || (r.id !== undefined && r.id !== f.id)) return undefined;
    return { id: f.id, uri: f.uri };
  }

  /** Records that the agent of `holder` received `ref` on its instance. Returns false when it is not a file of that instance. */
  give(holder: { app: AppRef; agent: Principal }, ref: unknown): boolean {
    const agent = holder?.agent;
    if (agent === null || typeof agent !== 'object' || agent.kind !== 'agent' || typeof agent.id !== 'string') return false;
    const f = this.own(ref, holder.app);
    if (f === undefined) return false;
    const key = AgentFileRefs.keyOf(holder.app, agent.id);
    let set = this.given.get(key);
    if (set === undefined) {
      if (this.given.size >= AgentFileRefs.MAX_HOLDERS) this.given.delete(this.given.keys().next().value as string);
      set = new Set();
      this.given.set(key, set);
    }
    if (set.size >= AgentFileRefs.MAX_PER_AGENT && !set.has(f.uri)) set.delete(set.values().next().value as string);
    set.add(f.uri);
    return true;
  }

  /**
   * The runtime's check of a file reference in an agent's input: one the
   * file store issued to the instance the call is made on (`FileStore.accepts`)
   * and that this agent was given there.
   */
  accepts(ref: FileRefLike, principal: Principal, app: AppRef): boolean {
    if (principal === null || typeof principal !== 'object' || app === null || typeof app !== 'object') return false;
    if (!this.files.accepts(ref, principal, app)) return false;
    if (principal.kind !== 'agent') {
      this.taken(ref, principal.kind === 'person' ? principal.id : undefined);
      return true;
    }
    const f = this.own(ref, app);
    const ok = f !== undefined && this.given.get(AgentFileRefs.keyOf(app, principal.id))?.has(f.uri) === true;
    if (ok) this.taken(ref, principal.onBehalfOf?.kind === 'person' ? principal.onBehalfOf.id : undefined);
    return ok;
  }

  /** An upload of `person` offered in an input is taken: it is kept from now on. */
  private taken(ref: FileRefLike, person: string | undefined): void {
    if (this.uploads !== undefined && person !== undefined && typeof ref.uri === 'string') this.uploads.takeUri(ref.uri, person);
  }
}

export interface Assembled {
  host: Host;
  providers: ProviderSet;
  files: FileStore;
  /** The providers as the host steers them. */
  control: ProviderControl;
  /** File references given to agents, and the runtime's check of an agent's file references. */
  agentFiles: AgentFileRefs;
  /** Whether the host has a network connection now. */
  readonly online: boolean;
  /**
   * Changes whether the host has a network connection: the providers that
   * reach a network fail or work again, and `env.online` changes for the
   * running app at once.
   */
  setOnline(online: boolean): void;
  /** Delivers an event of a capability as its provider would; see `ProviderControl.deliver`. */
  deliver(key: string, event: string, payload: unknown): number;
  /** Replaces the answer of one operation from now on; see `ProviderControl.answer`. */
  answer(key: string, operation: string, answer: ControlledAnswer | undefined): void;
  /** Stops the code worker and every timer of the runtime and the providers. */
  dispose(): void;
  /** Uploads that nothing took yet. */
  uploads: WaitingUploads;
  /**
   * Waits until the runtime has no work running or waiting (see work.ts),
   * at most `limitMs` on the host's clock. Resolves true when it has none,
   * false when the limit passed first. Call it before `dispose`.
   */
  settle(limitMs: number): Promise<boolean>;
}

const VERSION = '0.2.0';

/** The surfaces a host serves for a definition: visual when it declares one and the host draws it, agent when an agent endpoint is offered, never voice. */
export function servedSurfaces(source: LoadedSource, serve: { visual: boolean; agent: boolean }): Surface[] {
  const declared = (source.definition as { surfaces?: Record<string, unknown> }).surfaces ?? {};
  const out: Surface[] = [];
  if (serve.visual && declared['visual'] !== undefined) out.push('visual');
  if (serve.agent && declared['agent'] !== undefined) out.push('agent');
  return out;
}

/** The capability configuration the host supplies, checked for shape: keys `alias.field` (a part's `part.alias.field`), plain JSON values. */
export function readConfig(config: unknown): Record<string, unknown> {
  if (config === undefined) return {};
  if (config === null || typeof config !== 'object' || Array.isArray(config)) throw new HostError('host.options', 'config must map alias.field to a value, such as { "http.baseUrl": "https://example.com" }.');
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(config)) {
    if (!/^[a-z][a-zA-Z0-9]*(?:\.[a-z][a-zA-Z0-9]*){1,17}$/.test(key)) throw new HostError('host.options', `config names ${JSON.stringify(key.slice(0, 80))}, which is not alias.field (or part.alias.field for a part's capability).`);
    let text: string | undefined;
    try {
      text = JSON.stringify(value);
    } catch {
      text = undefined;
    }
    if (text === undefined || text.length > 64 * 1024) throw new HostError('host.options', `config ${key} must be a JSON value of at most 64 KiB.`);
    out[key] = JSON.parse(text) as unknown;
  }
  return out;
}

/**
 * The clock the runtime and the providers are given: the host's own, whose
 * timers all end when the host stops. An instance that runs with nobody
 * present keeps its timers (schedules, wakes, expiries) until then; nothing
 * in the runtime stops it when the process is about to end, so the host does.
 */
export class StoppableClock implements Clock {
  private readonly inner: Clock;
  private readonly timers = new Set<unknown>();
  private stopped = false;

  constructor(inner: Clock) {
    this.inner = inner;
  }

  now(): string {
    return this.inner.now();
  }

  setTimer(fn: () => void, delayMs: number): unknown {
    if (this.stopped) return undefined;
    const box: { handle?: unknown } = {};
    box.handle = this.inner.setTimer(() => {
      this.timers.delete(box);
      if (!this.stopped) fn();
    }, delayMs);
    this.timers.add(box);
    return box;
  }

  clearTimer(handle: unknown): void {
    if (handle === undefined || !this.timers.has(handle)) return;
    this.timers.delete(handle);
    this.inner.clearTimer((handle as { handle?: unknown }).handle);
  }

  /** Ends every timer and sets no more. */
  stop(): void {
    this.stopped = true;
    for (const box of this.timers) this.inner.clearTimer((box as { handle?: unknown }).handle);
    this.timers.clear();
  }
}

/** Builds the runtime host for a loaded source and its data directory. */
export function assembleHost(source: LoadedSource, data: AppData, options: AssembleOptions): Assembled {
  const clock = new StoppableClock(options.clock ?? new SystemClock());
  // File ids and uris are unguessable: the store's own ids carry 128 random bits.
  const files = new FileStore({ clock });
  data.files.attach(files, () => data.changed());
  const people = options.people;
  const notify = people === undefined ? {} : { canNotify: (to: string, from: { id: string }) => to === from.id || people().includes(to) };
  const providers = providersFor(source.linked, {
    ...options.providers,
    notify: { ...notify, ...options.providers?.notify },
    clock,
    newId: () => randomUUID(),
    files,
    ...(options.interactions === undefined ? {} : { interactions: options.interactions }),
    ...(source.sample === undefined ? {} : { sample: source.sample }),
  });
  try {
    // An example's records and the wakes it set survive a restart.
    data.keepRecords(providers.records);
    if (providers.reference.scheduler !== undefined) data.keepWakes(providers.reference.scheduler);
  } catch (e) {
    data.files.detach();
    throw e;
  }
  let online = options.online !== false;
  let control: ProviderControl;
  try {
    control = controlProviders(source.linked, providers.providers, { online: () => online, without: source.without });
  } catch (e) {
    data.files.detach();
    throw new HostError('host.options', `${messageOf(e)}.`, { cause: e });
  }
  // Uploads still waiting when the process last ended go now that the start can no longer be refused.
  const uploads = new WaitingUploads({
    store: files,
    folder: data.files,
    clock,
    owner: source.people[0]?.id ?? source.person.id,
    timeoutMs: options.uploads?.timeoutMs ?? 600_000,
    ...(options.uploads?.maxFiles === undefined ? {} : { maxFiles: options.uploads.maxFiles }),
    ...(options.uploads?.maxBytes === undefined ? {} : { maxBytes: options.uploads.maxBytes }),
    log: options.uploads?.log ?? (() => {}),
  });
  data.files.removeStale();
  // An upload a stored value or a kept record names is taken.
  data.storage.onSave((text) => uploads.takeNamedIn(text));
  data.onKept((text) => uploads.takeNamedIn(text));
  const agentFiles = new AgentFileRefs(files, uploads);
  // What the runtime does through the code runner and the providers, so closing can wait for it and a wake that fired is kept until its work is done.
  const work = new WorkInFlight();
  data.holdWakesWhile(() => work.busy);
  const runner = createNodeCodeRunner();
  let timeZone: string | undefined;
  let locale: string | undefined;
  try {
    const resolved = new Intl.DateTimeFormat().resolvedOptions();
    timeZone = resolved.timeZone;
    locale = resolved.locale;
  } catch {
    // The runtime's defaults apply.
  }
  const supplied = options.config ?? {};
  const config: HostConfig = {
    registry: source.registry,
    providers: watchedProviders(control.providers, work),
    approver: options.approver,
    storage: data.storage,
    codeRunner: watchedRunner(runner, work),
    clock,
    grants: data.grants,
    audit: data.audit,
    // A reference counts only for the instance it was issued to.
    isHostReference: (value, ctx) => typeof value === 'string' && ctx?.app !== undefined && files.resolve(value, ctx.app) !== undefined,
    // The file store decides for the instance the call is made on; an agent may also name only what it was given there.
    fileRefs: { accepts: (ref, principal, app) => agentFiles.accepts(ref, principal, app) },
    // Configuration the definition leaves out, as the person who runs the host gave it. Never a currency or anything else guessed.
    config: (ctx) => {
      const key = [...ctx.part, ctx.alias, ctx.field].join('.');
      return Object.hasOwn(supplied, key) ? supplied[key] : undefined;
    },
    env: { ...(timeZone === undefined ? {} : { timezone: timeZone }), ...(locale === undefined ? {} : { locale }), online, host: { name: 'oad-host', version: VERSION } },
    ...(options.surfaces === undefined ? {} : { surfaces: [...options.surfaces] }),
    ...(options.controls === undefined ? {} : { controls: options.controls }),
    // A person on every device they may have, with as many agent sessions beside them as the host serves.
    maxSessionsPerPerson: MAX_DEVICES + (options.agentSessions ?? 4),
    ...(options.bounds ?? {}),
    ...(options.askOptional === undefined ? {} : { askOptional: options.askOptional }),
  };
  const host = new Host(config);
  return {
    host,
    providers,
    files,
    control,
    agentFiles,
    get online() {
      return online;
    },
    setOnline(next) {
      if (typeof next !== 'boolean') throw new HostError('host.options', 'online must be true or false.');
      online = next;
      // The runtime refreshes `env.online` and what reads it at once.
      host.setEnvironment({ online: next });
    },
    deliver(key, event, payload) {
      try {
        return control.deliver(key, event, payload);
      } catch (e) {
        throw new HostError('host.options', `${messageOf(e)}.`, { cause: e });
      }
    },
    answer(key, operation, answer) {
      try {
        control.answer(key, operation, answer);
      } catch (e) {
        throw new HostError('host.options', `${messageOf(e)}.`, { cause: e });
      }
    },
    dispose() {
      clock.stop();
      runner.dispose();
    },
    uploads,
    settle(limitMs) {
      return new Promise<boolean>((resolve) => {
        let done = false;
        const timer = clock.setTimer(() => {
          if (done) return;
          done = true;
          resolve(false);
        }, limitMs);
        void work.quiet().then(() => {
          if (done) return;
          done = true;
          clock.clearTimer(timer);
          resolve(true);
        });
      });
    },
  };
}

/** Largest file an agent may hand over through the agent endpoint, in bytes. Its base64 text fits in the endpoint's 1 MiB request bound. */
export const AGENT_FILE_BYTES = 512 * 1024;

/**
 * What the MCP adapter is given: the file references an agent receives are
 * remembered as given to that agent on that instance, and a file it hands
 * over is kept in the file store for that instance and given to it.
 */
export function agentFiles(assembled: Assembled, log: (line: string) => void): AgentFiles {
  return {
    given: (ref, holder) => {
      assembled.agentFiles.give(holder, ref);
    },
    add: (file, holder) => {
      const person = holder.agent.onBehalfOf?.kind === 'person' ? holder.agent.onBehalfOf.id : null;
      // An agent of a member hands files over within the members' share, as the member's own uploads are.
      if (person !== null) assembled.uploads.checkShare(person, holder.app, file.bytes.byteLength);
      const ref = assembled.files.add({ name: file.name, mediaType: file.mediaType, bytes: file.bytes }, holder.app, { person, via: 'host' });
      const r = ref as unknown as Record<string, unknown>;
      if (typeof r['uri'] !== 'string' || typeof r['id'] !== 'string' || typeof r['name'] !== 'string' || typeof r['mediaType'] !== 'string') {
        // A reference the adapter would refuse: nothing is kept for it.
        assembled.files.delete(String(r['id']));
        throw new Error('the file could not be kept');
      }
      assembled.agentFiles.give(holder, ref);
      log('the agent handed over a file');
      return ref as AgentFileRef;
    },
    maxBytes: Math.min(AGENT_FILE_BYTES, assembled.files.maxFileBytes),
  };
}

/** Loads a person's session on the instance kept in the data directory, on one of their devices. */
export async function loadInstance(assembled: Assembled, source: LoadedSource, data: AppData, options: { principal?: Principal; device?: string; allow?: string[]; ownerRoles?: string[] } = {}): Promise<LoadResult> {
  return assembled.host.load(source.definition, {
    principal: options.principal ?? source.person,
    instance: data.instance,
    ...(options.device === undefined ? {} : { device: options.device }),
    ...(options.allow === undefined ? {} : { allow: options.allow }),
    ...(options.ownerRoles === undefined ? {} : { ownerRoles: options.ownerRoles }),
  });
}

/** The keys of the grant requests a failed load was missing, as the report names them. */
export function missingRequired(result: LoadResult): string[] {
  return result.report.items
    .filter((i) => i.kind === 'grant' && i.name !== 'access' && i.status === 'missing' && (i.detail as { required?: unknown } | undefined)?.required === true)
    .map((i) => i.name);
}

/** Turns a failed load into a `HostError`. */
export function loadFailure(result: Extract<LoadResult, { ok: false }>): HostError {
  const details = result.report.items.filter((i) => i.status === 'missing' && i.note !== undefined).map((i) => `  ${i.kind} ${i.name}: ${i.note}`);
  return new HostError('host.load', `The app could not be loaded: ${result.error.message}${details.length > 0 ? `\n${details.slice(0, 20).join('\n')}` : ''}`, { diagnostics: result.diagnostics });
}
