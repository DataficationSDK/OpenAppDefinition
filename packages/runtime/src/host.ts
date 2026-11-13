/**
 * A host: the registry, providers, approver, storage, code runner, clock,
 * randomness and the grant store and audit log every app it loads shares.
 */
import { AuditLog, GrantStore } from '@openappdefinition/grants';
import { SystemClock } from './clock.ts';
import type { Clock } from './clock.ts';
import { SystemRandom } from './random.ts';
import type { RandomSource } from './random.ts';
import { loadApp } from './resolution.ts';
import type { HostServices } from './resolution.ts';
import { MemoryStorage } from './storage.ts';
import type { StateStorage } from './storage.ts';
import type { HostConfig, LoadOptions, LoadResult } from './types.ts';
import { messageOf } from './util.ts';

export class Host {
  readonly grants: GrantStore;
  readonly audit: AuditLog;
  readonly clock: Clock;
  readonly random: RandomSource;
  readonly storage: StateStorage;
  private readonly config: HostConfig;

  constructor(config: HostConfig) {
    if (config === null || typeof config !== 'object' || config.registry === undefined) throw new TypeError('Host needs a registry');
    this.config = config;
    this.clock = config.clock ?? new SystemClock();
    this.random = config.random ?? new SystemRandom();
    this.storage = config.storage ?? new MemoryStorage();
    this.audit = config.audit ?? new AuditLog({ now: () => this.clock.now(), newId: () => this.random.uuid() });
    this.grants = config.grants ?? new GrantStore({ now: () => this.clock.now(), newId: () => this.random.uuid(), audit: this.audit });
  }

  /** Loads a definition as an app instance for a principal. Never throws. */
  async load(definition: unknown, options: LoadOptions): Promise<LoadResult> {
    const services: HostServices = { config: this.config, clock: this.clock, random: this.random, grants: this.grants, audit: this.audit, storage: this.storage };
    try {
      return await loadApp(services, definition, options);
    } catch (e) {
      return { ok: false, report: { ok: false, items: [] }, diagnostics: [], error: { code: 'resolution.failed', message: `the app could not be loaded: ${messageOf(e)}` } };
    }
  }
}
