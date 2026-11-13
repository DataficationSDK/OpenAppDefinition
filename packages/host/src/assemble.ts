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
import type { ControlledAnswer, ProviderControl, ProviderSet, ProvidersForOptions } from '@openappdefinition/providers';
import type { AgentFileRef, AgentFiles } from '@openappdefinition/mcp';
import { Host, SystemClock } from '@openappdefinition/runtime';
import type { App, AppRef, Approver, Clock, HostConfig, LoadResult, Principal, Surface } from '@openappdefinition/runtime';
import { createNodeCodeRunner } from './code-runner.ts';
import type { AppData } from './data.ts';
import { HostError, messageOf } from './errors.ts';
import type { LoadedSource } from './source.ts';

export interface AssembleOptions {
  approver: Approver;
  /** What the painter can draw; see `HostConfig.controls`. */
  controls?: HostConfig['controls'];
  /** Longest wait for a confirmation answer, in ms. */
  confirmTimeoutMs?: number;
  /** Options passed on to `providersFor`, beside the sample and the stores. */
  providers?: Omit<ProvidersForOptions, 'sample' | 'files' | 'clock'>;
  clock?: Clock;
  /**
   * The surfaces this host serves, so the resolution report says which
   * declared surfaces are missing. See `servedSurfaces`. Default: the
   * runtime's (all three).
   */
  surfaces?: Surface[];
  /** Whether the host starts with a network connection (`env.online`). Default true. */
  online?: boolean;
}

/** A file reference as the runtime's `fileRefs` hook receives it. */
export interface FileRefLike {
  uri: string;
  id?: string;
}

/**
 * Which file references each agent was given, so an agent's input may name
 * only files it received from this instance: in a tool's output, in a
 * resource it read, or for a file it handed to the host. The runtime asks
 * `accepts` for every value of an agent's input typed as a file reference.
 * What an agent was given is remembered while the host runs.
 */
export class AgentFileRefs {
  private readonly files: FileStore;
  private readonly app: () => AppRef | undefined;
  private readonly given = new Map<string, Set<string>>();
  private static readonly MAX_PER_AGENT = 10_000;

  constructor(files: FileStore, app: () => AppRef | undefined) {
    this.files = files;
    this.app = app;
  }

  /** The store's reference behind `ref`, when the file belongs to this instance. */
  private own(ref: unknown): { id: string; uri: string } | undefined {
    const app = this.app();
    if (app === undefined || ref === null || typeof ref !== 'object') return undefined;
    const r = ref as { uri?: unknown; id?: unknown };
    if (typeof r.uri === 'string' && r.uri !== '') {
      const f = this.files.refForUri(r.uri, app);
      if (f === undefined || f.uri === undefined || (r.id !== undefined && r.id !== f.id)) return undefined;
      return { id: f.id, uri: f.uri };
    }
    if (typeof r.id === 'string') {
      const f = this.files.refFor({ id: r.id }, app);
      return f === undefined || f.uri === undefined ? undefined : { id: f.id, uri: f.uri };
    }
    return undefined;
  }

  /** Records that `agent` received `ref`. Returns false when it is not a file of this instance. */
  give(agent: Principal, ref: unknown): boolean {
    if (agent === null || typeof agent !== 'object' || agent.kind !== 'agent' || typeof agent.id !== 'string') return false;
    const f = this.own(ref);
    if (f === undefined) return false;
    let set = this.given.get(agent.id);
    if (set === undefined) {
      set = new Set();
      this.given.set(agent.id, set);
    }
    if (set.size >= AgentFileRefs.MAX_PER_AGENT && !set.has(f.uri)) set.delete(set.values().next().value as string);
    set.add(f.uri);
    return true;
  }

  /**
   * The runtime's check of a file reference in a principal's input: a file of
   * this instance, and, for an agent, one it was given.
   */
  accepts(ref: FileRefLike, principal: Principal): boolean {
    const f = this.own(ref);
    if (f === undefined) return false;
    if (principal === null || typeof principal !== 'object') return false;
    if (principal.kind !== 'agent') return true;
    return this.given.get(principal.id)?.has(f.uri) === true;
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
  /** Sets the app whose files agents may be given. */
  attach(app: App): void;
  /** Stops the code worker. */
  dispose(): void;
}

const VERSION = '0.1.0';

/** The surfaces a host serves for a definition: visual when it declares one and the host draws it, agent when an agent endpoint is offered, never voice. */
export function servedSurfaces(source: LoadedSource, serve: { visual: boolean; agent: boolean }): Surface[] {
  const declared = (source.definition as { surfaces?: Record<string, unknown> }).surfaces ?? {};
  const out: Surface[] = [];
  if (serve.visual && declared['visual'] !== undefined) out.push('visual');
  if (serve.agent && declared['agent'] !== undefined) out.push('agent');
  return out;
}

/** Builds the runtime host for a loaded source and its data directory. */
export function assembleHost(source: LoadedSource, data: AppData, options: AssembleOptions): Assembled {
  const clock = options.clock ?? new SystemClock();
  // File ids and uris are unguessable: the store's own ids carry 128 random bits.
  const files = new FileStore({ clock });
  data.files.attach(files, () => data.changed());
  const providers = providersFor(source.linked, { ...options.providers, clock, newId: () => randomUUID(), files, ...(source.sample === undefined ? {} : { sample: source.sample }) });
  let online = options.online !== false;
  let control: ProviderControl;
  try {
    control = controlProviders(source.linked, providers.providers, { online: () => online, without: source.without });
  } catch (e) {
    data.files.detach();
    throw new HostError('host.options', `${messageOf(e)}.`, { cause: e });
  }
  let app: App | undefined;
  const agentFiles = new AgentFileRefs(files, () => app?.ref);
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
  const config: HostConfig = {
    registry: source.registry,
    providers: control.providers,
    approver: options.approver,
    storage: data.storage,
    codeRunner: runner,
    clock,
    grants: data.grants,
    audit: data.audit,
    // A reference counts only for the instance it was issued to.
    isHostReference: (value, ctx) => typeof value === 'string' && ctx?.app !== undefined && files.resolve(value, ctx.app) !== undefined,
    // A file reference in an agent's input must be one this instance gave that agent.
    fileRefs: { accepts: (ref, principal) => agentFiles.accepts(ref, principal) },
    env: { ...(timeZone === undefined ? {} : { timezone: timeZone }), ...(locale === undefined ? {} : { locale }), online, host: { name: 'oad-host', version: VERSION } },
    ...(options.surfaces === undefined ? {} : { surfaces: [...options.surfaces] }),
    ...(options.controls === undefined ? {} : { controls: options.controls }),
    ...(options.confirmTimeoutMs === undefined ? {} : { confirmTimeoutMs: options.confirmTimeoutMs }),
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
    attach(loaded) {
      app = loaded;
    },
    dispose() {
      runner.dispose();
    },
  };
}

/** Largest file an agent may hand over through the agent endpoint, in bytes. Its base64 text fits in the endpoint's 1 MiB request bound. */
export const AGENT_FILE_BYTES = 512 * 1024;

/**
 * What the MCP adapter is given for one agent: the file references it
 * receives are remembered as given to it, and a file it hands over is kept
 * in the file store for this instance and given to it.
 */
export function agentFiles(assembled: Assembled, app: App, agent: Principal, log: (line: string) => void): AgentFiles {
  return {
    given: (ref) => {
      assembled.agentFiles.give(agent, ref);
    },
    add: (file) => {
      const ref = assembled.files.add({ name: file.name, mediaType: file.mediaType, bytes: file.bytes }, app.ref);
      assembled.agentFiles.give(agent, ref);
      log('the agent handed over a file');
      return ref as AgentFileRef;
    },
    maxBytes: Math.min(AGENT_FILE_BYTES, assembled.files.maxFileBytes),
  };
}

/** Loads the instance kept in the data directory for the person. */
export async function loadInstance(assembled: Assembled, source: LoadedSource, data: AppData): Promise<LoadResult> {
  const result = await assembled.host.load(source.definition, { principal: source.person, instance: data.instance });
  if (result.ok) assembled.attach(result.app);
  return result;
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

/** Closes surfaces that were opened and disposes the app, ignoring failures. */
export async function shutDown(app: App | undefined, surfaces: readonly ('visual' | 'agent' | 'voice')[]): Promise<void> {
  if (app === undefined) return;
  for (const s of surfaces) await app.close(s).catch(() => {});
  await app.dispose().catch(() => {});
}
