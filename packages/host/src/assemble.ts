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
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { FileStore, controlProviders, providersFor, schedulerProvider } from '@openappdefinition/providers';
import type { ControlledAnswer, InteractionHost, ProviderControl, ProviderSet, ProvidersForOptions } from '@openappdefinition/providers';
import type { AgentFileRef, AgentFiles } from '@openappdefinition/mcp';
import { Host, SystemClock } from '@openappdefinition/runtime';
import type { App, AppRef, Approver, Clock, HostConfig, LoadResult, Principal, Surface } from '@openappdefinition/runtime';
import { createNodeCodeRunner } from './code-runner.ts';
import type { AppData } from './data.ts';
import { HostError, messageOf } from './errors.ts';
import type { LoadedSource } from './source.ts';
import { MAX_DEVICES } from './source.ts';
import { hostPlace, languagesOf, samePlace } from './place.ts';
import type { Place } from './place.ts';
import { terminalText } from './text.ts';
import { WaitingUploads, membersShare } from './uploads.ts';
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
  /** The host's own time zone and language: its environment's, and a session's for every field its page did not say. */
  readonly place: Place;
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

  setTimer(fn: () => void, delayMs: number, purpose?: string): unknown {
    if (this.stopped) return undefined;
    const box: { handle?: unknown } = {};
    box.handle = this.inner.setTimer(
      () => {
        this.timers.delete(box);
        if (!this.stopped) fn();
      },
      delayMs,
      purpose,
    );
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

/**
 * The people of the host's directory: everyone the host was started with,
 * with their id, their name and their roles as the host admits them. A
 * member holds the roles given, or none; the owner holds the roles named,
 * or those held since the app was set up in the data directory, or else
 * every role the app declares. The list is that of the start.
 */
function directoryPeople(source: LoadedSource, data: AppData): { id: string; name: string; roles: string[] }[] {
  const declared = declaredRoles(source.linked);
  let ownerRoles = declared;
  const owner = source.people[0];
  if (owner?.roles !== undefined) ownerRoles = [...owner.roles];
  else {
    try {
      const ref = { id: data.appId, instance: data.instance };
      const stored = data.grants.owner(ref);
      if (stored !== undefined) {
        const access = data.grants.list({ kind: 'access', app: ref, holder: stored.id, valid: true }).find((g) => g.holder.kind === 'person' && g.holder.id === stored.id && g.issuer.id === stored.id);
        const held = access?.roles;
        if (held !== undefined && held !== '*') ownerRoles = [...held].sort();
      }
    } catch {
      // A data directory that cannot say leaves the owner with every role, as for a first set up.
    }
  }
  return source.people.map((p) => ({ id: p.id, name: p.name, roles: p.owner ? ownerRoles : [...(p.roles ?? [])] }));
}

/** Builds the runtime host for a loaded source and its data directory. */
export function assembleHost(source: LoadedSource, data: AppData, options: AssembleOptions): Assembled {
  const clock = new StoppableClock(options.clock ?? new SystemClock());
  // File ids and uris are unguessable: the store's own ids carry 128 random bits.
  // The members' share holds for every file a member causes, whichever way it enters the store.
  const files: FileStore = new FileStore({ clock, check: membersShare(() => files, source.people[0]?.id ?? source.person.id) });
  data.files.attach(files, () => data.changed());
  const people = options.people;
  // The people directory lists the people the host was started with, unless the caller gives its own.
  const ownDirectory = options.providers?.directory === undefined;
  // Listing them in the directory does not widen whom a notification may reach: without `people`, only the sender, as before.
  const notify =
    people !== undefined ? { canNotify: (to: string, from: { id: string }) => to === from.id || people().includes(to) } : ownDirectory ? { canNotify: (to: string, from: { id: string }) => to === from.id } : {};
  const providers = providersFor(source.linked, {
    ...options.providers,
    ...(ownDirectory ? { directory: { people: directoryPeople(source, data) } } : {}),
    // This host keeps every notification and shows it on the pages of the person it is for, unless the caller delivers them itself.
    notify: { ...notify, ...(options.providers?.notify?.deliver === undefined ? { shownInside: true } : {}), ...options.providers?.notify },
    clock,
    newId: () => randomUUID(),
    files,
    ...(options.interactions === undefined ? {} : { interactions: options.interactions }),
    ...(source.sample === undefined ? {} : { sample: source.sample }),
  });
  try {
    // An example's records and the wakes it set survive a restart.
    data.keepRecords(providers.records);
    if (providers.reference.scheduler !== undefined) {
      // A scheduler of the same options, never connected, says whether a wakes file would be restored.
      const probe = schedulerProvider({ ...options.providers?.scheduler, clock });
      const fits = (snapshot: unknown): boolean => {
        try {
          probe.restore(snapshot);
          return true;
        } catch {
          return false;
        }
      };
      data.keepWakes(providers.reference.scheduler, { fits });
    }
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
  // The machine's zone and language: the host's own environment, and every session's unless its page says its own place.
  const place = hostPlace(source.languages);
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
    env: { timezone: place.timezone, locale: place.locale, ...(place.languages === undefined ? {} : { languages: [...place.languages] }), online, host: { name: 'oad-host', version: VERSION } },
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
    place,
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
      // Handed over for that person: an agent of a member is held to the members' share by the store's check.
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

/**
 * Loads a person's session on the instance kept in the data directory, on
 * one of their devices. For the owner, the roles given for them (`roles`, or
 * the first person's `roles`) are the roles they are given when the app is
 * first set up here; left out, they hold every role the app declares. On an
 * instance that exists, `checkInstance` has refused roles that differ.
 * `place` is the time zone and language the session runs in, when its page
 * said them (see place.ts); left out, or where it is the host's own, the
 * session has the host's.
 */
export async function loadInstance(assembled: Assembled, source: LoadedSource, data: AppData, options: { principal?: Principal; device?: string; allow?: string[]; ownerRoles?: string[]; place?: Place } = {}): Promise<LoadResult> {
  const principal = options.principal ?? source.person;
  const owner = source.people[0];
  const ownerRoles = options.ownerRoles ?? (owner !== undefined && principal.kind === 'person' && principal.id === owner.id ? owner.roles : undefined);
  // The session's own place, for each field where it is not the host's.
  const own = assembled.place;
  const at = options.place;
  const env = at === undefined || samePlace(at, own) ? undefined : placeEnv(at, own);
  return assembled.host.load(source.definition, {
    principal,
    instance: data.instance,
    ...(options.device === undefined ? {} : { device: options.device }),
    ...(options.allow === undefined ? {} : { allow: options.allow }),
    ...(ownerRoles === undefined ? {} : { ownerRoles }),
    ...(env === undefined ? {} : { env }),
  });
}

/**
 * The session's own environment for a place: each field where it is not the
 * host's. A page that said its locale alone has the person's languages
 * `[locale]`, so the host's own languages do not stand for them.
 */
export function placeEnv(at: Place, own: Place): { timezone?: string; locale?: string; languages?: string[]; language?: string } {
  const languages = languagesOf(at);
  const ownLanguages = languagesOf(own);
  const sameLanguages = languages.length === ownLanguages.length && languages.every((l, i) => l === ownLanguages[i]);
  return {
    ...(at.timezone === own.timezone ? {} : { timezone: at.timezone }),
    ...(at.locale === own.locale ? {} : { locale: at.locale }),
    ...(sameLanguages || (at.languages === undefined && own.languages === undefined) ? {} : { languages }),
    ...(at.language === undefined ? {} : { language: at.language }),
  };
}

/**
 * The environment of an agent's session: no person reads its texts, so it
 * has no languages of a person, and an app with `localization` is in its
 * default language there whatever the languages of the host, its pages or
 * the machine are. An app without `localization` is unchanged.
 */
export const AGENT_ENV: Readonly<{ languages: string[] }> = Object.freeze({ languages: Object.freeze([]) as unknown as string[] });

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

/** How long closing waits for work that is running, by default. */
export const DEFAULT_CLOSE_MS = 5_000;

/** Reads `timeouts.closeMs`: a whole number of milliseconds, 5000 when absent. */
export function closeMsOf(timeouts: { closeMs?: unknown } | undefined): number {
  const v = timeouts?.closeMs;
  if (v === undefined) return DEFAULT_CLOSE_MS;
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0 || v > 2_147_483_647) throw new HostError('host.options', 'timeouts.closeMs must be a whole number of milliseconds.');
  return v;
}

/**
 * Waits, as a host closes, until the runtime has no work running, at most
 * `closeMs` on the host's clock. When the limit passes first, says so in one
 * line and keeps the wakes from then on as while work runs, so a wake whose
 * work did not finish fires again at the next start.
 */
export async function settleWork(assembled: Assembled, data: AppData, closeMs: number, log: (line: string) => void): Promise<void> {
  if (await assembled.settle(closeMs)) return;
  log(`work the app was doing was cut short after ${closeMs} ms; a wake whose work did not finish fires again at the next start`);
  data.freezeWakes();
}

export function sameRoles(a: readonly string[] | undefined, b: readonly string[]): boolean {
  if (a === undefined || a.length !== b.length) return false;
  const s = [...a].sort();
  return [...b].sort().every((x, i) => x === s[i]);
}

/** Every role the definition and its parts declare, sorted. */
function declaredRoles(linked: LoadedSource['linked']): string[] {
  const out = new Set<string>();
  const visit = (l: LoadedSource['linked'], depth: number): void => {
    const roles = (l.definition as { roles?: unknown }).roles;
    if (roles !== null && typeof roles === 'object') for (const name of Object.keys(roles)) out.add(name);
    if (depth < 16) for (const part of Object.values(l.parts ?? {})) visit(part, depth + 1);
  };
  visit(linked, 0);
  return [...out].sort();
}

function listed(names: readonly string[]): string {
  return names.length === 0 ? 'none' : names.join(', ');
}

/**
 * The roles given, checked against the app before anything is opened,
 * listened on, written or asked: every role is one the app declares, and,
 * when the app is not set up in the data directory yet, a member's roles are
 * among the owner's, since a member's access is given from the owner's own
 * (the owner holds every declared role unless their roles are named). For
 * an instance that exists, `checkInstance` checks the people against what
 * is stored once the data directory is open.
 */
export function checkPeople(source: LoadedSource): void {
  const declared = declaredRoles(source.linked);
  for (const p of source.people) {
    for (const role of p.roles ?? []) {
      if (!declared.includes(role)) {
        // Worded so that it reads correctly whatever the owner is called (the short form calls them You).
        const words = p.owner
          ? `The role ${terminalText(role, 80)}, given to the owner, ${terminalText(p.name, 80)}, is not one this app declares.`
          : `${terminalText(p.name, 80)} is given the role ${terminalText(role, 80)}, which this app does not declare.`;
        throw new HostError('host.options', `${words} It declares: ${listed(declared)}.`);
      }
    }
  }
  if (!existsSync(join(source.dataDir, 'apps', source.linked.definition.id, 'index.json'))) checkFirstRun(source);
}

/** A member's roles are among those the owner is given for the first set up. */
function checkFirstRun(source: LoadedSource): void {
  const people = source.people;
  const first = people[0]!;
  const ownerRoles = first.roles ?? declaredRoles(source.linked);
  for (const p of people.slice(1)) {
    const missing = (p.roles ?? []).find((r) => !ownerRoles.includes(r));
    if (missing !== undefined) {
      throw new HostError(
        'host.options',
        `${terminalText(p.name, 80)} is given the role ${terminalText(missing, 80)}, which the owner, ${terminalText(first.name, 80)}, does not hold: a member's roles come from the owner's. Leave the owner's roles out so that the owner holds every role, or give the owner ${terminalText(missing, 80)} too.`,
      );
    }
  }
}

/**
 * The people given, checked against the instance the data directory already
 * holds, before anything listens, is written or is asked: whoever set the
 * app up here stays its owner; the owner's roles were set then and do not
 * change; and a member's roles are among those the owner really holds.
 */
export function checkInstance(source: LoadedSource, data: AppData): void {
  const ref = { id: data.appId, instance: data.instance };
  const stored = data.grants.owner(ref);
  // Nobody set the app up here yet: the people are checked as for a first run.
  if (stored === undefined) return checkFirstRun(source);
  const people = source.people;
  const first = people[0]!;
  if (stored.id !== first.id) {
    throw new HostError(
      'host.options',
      `This app was set up in this data directory by ${terminalText(stored.id, 80)}, who stays its owner: whoever set an app up here owns it for as long as its data is kept. Name ${terminalText(stored.id, 80)} first among the people, or use another data directory.`,
    );
  }
  const declared = declaredRoles(source.linked);
  const access = data.grants.list({ kind: 'access', app: ref, holder: stored.id, valid: true }).find((g) => g.holder.kind === 'person' && g.holder.id === stored.id && g.issuer.id === stored.id);
  const held = access?.roles;
  const ownerRoles = held === '*' || held === undefined ? declared : [...held].sort();
  const words = held === '*' || held === undefined ? 'every role the app declares' : ownerRoles.length === 0 ? 'no roles' : `the roles ${listed(ownerRoles)}`;
  if (first.roles !== undefined && !sameRoles(first.roles, ownerRoles)) {
    throw new HostError(
      'host.options',
      `The owner, ${terminalText(first.name, 80)}, holds ${words}. An owner's roles were set when the app was first set up here and do not change. Leave the owner's roles out, or give exactly those.`,
    );
  }
  for (const p of people.slice(1)) {
    const missing = (p.roles ?? []).find((r) => !ownerRoles.includes(r));
    if (missing !== undefined) {
      throw new HostError(
        'host.options',
        `${terminalText(p.name, 80)} is given the role ${terminalText(missing, 80)}, which the owner, ${terminalText(first.name, 80)}, does not hold: a member's roles come from the owner's, and the owner's were set when the app was first set up here. Give ${terminalText(p.name, 80)} only roles among: ${listed(ownerRoles)}.`,
      );
    }
  }
}

/**
 * The parts whose definition came with the file rather than from where the
 * host finds definitions (`Linked.carried`), by their path joined with
 * dots. An id in a file is a claim of the file: wherever the host shows a
 * person what such a part is, or an approver the requests it makes, it says
 * that the part comes with the file.
 */
export function carriedParts(linked: LoadedSource['linked']): Set<string> {
  const out = new Set<string>();
  const visit = (l: LoadedSource['linked'], path: string[], depth: number): void => {
    if (depth > 16) return;
    for (const [name, part] of Object.entries(l.parts ?? {})) {
      const at = [...path, name];
      if (part.carried === true) out.add(at.join('.'));
      visit(part, at, depth + 1);
    }
  };
  visit(linked, [], 0);
  return out;
}

/** Requests as the page is given them: each asked by a part that came with the file says so (`partCarried`). */
export function markCarried<T extends { part?: unknown }>(requests: readonly T[], carried: ReadonlySet<string>): (T | (T & { partCarried: true }))[] {
  if (carried.size === 0) return [...requests];
  return requests.map((r) => (Array.isArray(r.part) && r.part.length > 0 && carried.has(r.part.join('.')) ? { ...r, partCarried: true as const } : r));
}
