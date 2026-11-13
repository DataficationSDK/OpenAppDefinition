/**
 * Assembling a runtime `Host` for one app read from disk: providers chosen
 * by `providersFor` (scripted from the sample document, reference providers
 * otherwise, one shared file store), the worker-backed code runner, and the
 * data directory's storage, grant store and audit log.
 */
import { randomUUID } from 'node:crypto';
import { FileStore, providersFor } from '@openappdefinition/providers';
import type { ProviderSet, ProvidersForOptions } from '@openappdefinition/providers';
import { Host, SystemClock } from '@openappdefinition/runtime';
import type { App, Approver, Clock, HostConfig, LoadResult } from '@openappdefinition/runtime';
import { createNodeCodeRunner } from './code-runner.ts';
import type { AppData } from './data.ts';
import { HostError } from './errors.ts';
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
}

export interface Assembled {
  host: Host;
  providers: ProviderSet;
  files: FileStore;
  /** Stops the code worker. */
  dispose(): void;
}

const VERSION = '0.1.0';

/** Builds the runtime host for a loaded source and its data directory. */
export function assembleHost(source: LoadedSource, data: AppData, options: AssembleOptions): Assembled {
  const clock = options.clock ?? new SystemClock();
  const files = new FileStore({ clock });
  const providers = providersFor(source.linked, { ...options.providers, clock, newId: () => randomUUID(), files, ...(source.sample === undefined ? {} : { sample: source.sample }) });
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
  const host = new Host({
    registry: source.registry,
    providers: providers.providers,
    approver: options.approver,
    storage: data.storage,
    codeRunner: runner,
    clock,
    grants: data.grants,
    audit: data.audit,
    // A reference counts only for the instance it was issued to.
    isHostReference: (value, ctx) => typeof value === 'string' && ctx?.app !== undefined && files.resolve(value, ctx.app) !== undefined,
    env: { ...(timeZone === undefined ? {} : { timezone: timeZone }), ...(locale === undefined ? {} : { locale }), host: { name: 'oad-host', version: VERSION } },
    ...(options.controls === undefined ? {} : { controls: options.controls }),
    ...(options.confirmTimeoutMs === undefined ? {} : { confirmTimeoutMs: options.confirmTimeoutMs }),
  });
  return {
    host,
    providers,
    files,
    dispose() {
      runner.dispose();
    },
  };
}

/** Loads the instance kept in the data directory for the person. */
export async function loadInstance(assembled: Assembled, source: LoadedSource, data: AppData): Promise<LoadResult> {
  return assembled.host.load(source.definition, { principal: source.person, instance: data.instance });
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
