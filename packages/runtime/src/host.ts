/**
 * A host: the registry, providers, approver, storage, code runner, clock,
 * randomness, and the grant store and audit log every instance it runs
 * shares. It keeps one running instance per definition id and instance
 * name; each `load` opens a session on it.
 */
import { AuditLog, GrantStore } from '@openappdefinition/grants';
import type { AppRef, IssuedGrant, Principal, PrincipalRef } from '@openappdefinition/grants';
import { SystemClock } from './clock.ts';
import type { Clock } from './clock.ts';
import type { Instance } from './instance.ts';
import { normalizePrincipal } from './principal.ts';
import { SystemRandom } from './random.ts';
import type { RandomSource } from './random.ts';
import { loadApp, markDefault, memberActions, replaceAccess, resumeApp, wholeMarks } from './resolution.ts';
import type { HostServices } from './resolution.ts';
import { MemoryStorage } from './storage.ts';
import type { StateStorage } from './storage.ts';
import type { AdmitSpec, EnvConfig, EnvironmentPatch, HostConfig, LoadOptions, LoadResult, ResumeResult } from './types.ts';
import { messageOf } from './util.ts';
import type { EffectRecords } from './once.ts';

export class Host {
  readonly grants: GrantStore;
  readonly audit: AuditLog;
  readonly clock: Clock;
  readonly random: RandomSource;
  readonly storage: StateStorage;
  private readonly config: HostConfig;
  /** The host's own environment; `setEnvironment` changes it. A copy of `config.env`. */
  private readonly env: EnvConfig;
  private readonly instances = new Map<string, Instance>();
  private readonly locks = new Map<string, Promise<unknown>>();
  private readonly resuming = new Set<string>();
  private readonly defaults = new Map<string, Set<string>>();
  private readonly effects = new Map<string, EffectRecords>();
  private readonly grantChanges = new Map<string, Map<string, number[]>>();

  constructor(config: HostConfig) {
    if (config === null || typeof config !== 'object' || config.registry === undefined) throw new TypeError('Host needs a registry');
    this.config = config;
    this.clock = config.clock ?? new SystemClock();
    this.random = config.random ?? new SystemRandom();
    this.storage = config.storage ?? new MemoryStorage();
    this.audit = config.audit ?? new AuditLog({ now: () => this.clock.now(), newId: () => this.random.uuid() });
    this.grants = config.grants ?? new GrantStore({ now: () => this.clock.now(), newId: () => this.random.uuid(), audit: this.audit });
    this.env = { ...(config.env ?? {}) };
  }

  private services(): HostServices {
    return { config: this.config, clock: this.clock, random: this.random, grants: this.grants, audit: this.audit, storage: this.storage, env: this.env, instances: this.instances, locks: this.locks, resuming: this.resuming, defaults: this.defaults, effects: this.effects, grantChanges: this.grantChanges };
  }

  /**
   * Changes the host's environment (`online` is `env.online`): work with no
   * session sees it, and so does every session that did not set the field
   * itself. What reads the environment is brought up to date at once; it
   * sets work off only in active sessions, or, with none, under a
   * `background` grant (core section 6.4.4).
   */
  setEnvironment(patch: EnvironmentPatch): void {
    if (patch === null || typeof patch !== 'object') return;
    const online = (patch as { online?: unknown }).online;
    if (typeof online !== 'boolean') return;
    this.env.online = online;
    for (const i of [...this.instances.values()]) {
      if (i.disposed) continue;
      i.setHostEnvironment({ online });
    }
  }

  /**
   * Loads a definition: finds or creates the instance of its id and
   * `options.instance`, and opens a session on it for `options.principal`.
   * Never throws.
   */
  async load(definition: unknown, options: LoadOptions): Promise<LoadResult> {
    try {
      return await loadApp(this.services(), definition, options);
    } catch (e) {
      return { ok: false, report: { ok: false, items: [] }, diagnostics: [], error: { code: 'resolution.failed', message: `the app could not be loaded: ${messageOf(e)}` } };
    }
  }

  /**
   * Starts an installed instance with no session, as a host does when it
   * starts for each instance that holds a grant on a capability with the
   * `background` trait: built from storage, its providers bound and its
   * timers running, with nobody asked anything. It runs until a session
   * opens and ends, or its `background` grant is revoked or runs out with
   * no session open. Refused for an instance not installed here, one that
   * runs a definition of another digest (only its owner's load updates it),
   * one that holds no such grant, and beyond `HostConfig.maxUnattended`.
   * Returns nothing that can act on the instance. Never throws.
   */
  async resume(definition: unknown, instance: string): Promise<ResumeResult> {
    try {
      return await resumeApp(this.services(), definition, instance);
    } catch (e) {
      return { ok: false, error: { code: 'resolution.failed', message: `the app instance could not be started: ${messageOf(e)}`, by: 'host' } };
    }
  }

  /** The running instance of an app, when it runs on this host. */
  private running(ref: AppRef): Instance | undefined {
    const i = this.instances.get(JSON.stringify([ref?.id, ref?.instance]));
    return i === undefined || i.disposed ? undefined : i;
  }

  /**
   * Gives a person (or, by host policy, an agent acting for no person)
   * access to an instance and roles in it, as host policy decides who
   * joins (core section 6.4). The owner gives it, through the grant store.
   * The default is what the text gives a member: every action that is not
   * `internal`, the actions its parts export (as `part.action`), every
   * resource and no role; `actions` must be given when
   * the instance is not running here. A member admitted with the default
   * holds the default of the definition the instance runs after an update.
   * A limit on resources binds agents only: a person who holds access sees
   * what the surfaces show, so a `resources` limit for a person is refused.
   * Access the owner gave before is replaced only once the new access is
   * given, and what the principal delegated from it is kept as far as the
   * new access covers it, so this also changes a member's roles. Throws a
   * `GrantError` when the store refuses (and then nothing changed), or a
   * `TypeError` for the owner or a resources limit on a person.
   */
  admit(ref: AppRef, person: Principal | PrincipalRef, spec: AdmitSpec = {}): IssuedGrant {
    const owner = this.grants.owner(ref);
    if (owner === undefined) throw new TypeError('the app instance is not installed');
    const to = normalizePrincipal({ roles: [], onBehalfOf: null, ...person });
    if (to === undefined || to.kind === 'app') throw new TypeError('access is given to a person or an agent');
    if (to.kind === owner.kind && to.id === owner.id) throw new TypeError('the owner holds every action already');
    const running = this.running(ref);
    const actions = spec.actions ?? (running === undefined ? undefined : memberActions(running));
    if (actions === undefined) throw new TypeError('the app instance is not running here: name the actions to give');
    if (to.kind === 'person' && spec.resources !== undefined && spec.resources !== '*') throw new TypeError('a person who holds access sees what the surfaces show: a limit on resources binds agents only');
    const ownerPrincipal: Principal = { id: owner.id, kind: owner.kind, roles: [], onBehalfOf: null };
    const grant = replaceAccess(this.grants, ref, ownerPrincipal, to, { actions, resources: spec.resources ?? '*', roles: spec.roles ?? [], ...(spec.expiresAt === undefined ? {} : { expiresAt: spec.expiresAt }) }, '', wholeMarks(this.services(), { id: ref.id, instance: ref.instance }));
    // Only access given as the default follows a later update; access given with a list keeps that list.
    if (spec.actions === undefined) markDefault(this.services(), { id: ref.id, instance: ref.instance }, grant.id);
    running?.grantsChanged();
    return grant;
  }

  /**
   * Takes away the access the owner gave a person or agent, with everything
   * delegated from it. Their sessions, and their agents' sessions, end at
   * once. Returns the ids of the grants revoked.
   */
  dismiss(ref: AppRef, person: Principal | PrincipalRef): string[] {
    const owner = this.grants.owner(ref);
    if (owner === undefined) return [];
    const ownerPrincipal: Principal = { id: owner.id, kind: owner.kind, roles: [], onBehalfOf: null };
    const out: string[] = [];
    const revoke = (): void => {
      for (const g of this.grants.list({ kind: 'access', app: ref, holder: person.id, valid: true })) {
        if (g.holder.kind !== person.kind || g.holder.id === owner.id) continue;
        out.push(...this.grants.revoke(g.id, ownerPrincipal));
      }
    };
    const running = this.running(ref);
    if (running === undefined) revoke();
    else running.dismissing(revoke);
    running?.grantsChanged();
    return out;
  }
}
