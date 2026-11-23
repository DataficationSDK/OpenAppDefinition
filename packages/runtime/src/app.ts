/**
 * The `App` interface: one session's handle on an instance and one of its
 * nodes. Renderers, agent adapters and hosts use only this. Every read
 * through a handle is made for the session's principal with the session's
 * values; every invocation acts as that principal. Every entry point that
 * changes anything becomes a unit on the instance's queue and never throws:
 * failures come back as an `ActionResult` with a code from the core error
 * list.
 */
import { parsePath } from '@openappdefinition/expr';
import type { Definition, Linked } from '@openappdefinition/core';
import type { AppRef, Decision, IssuedGrant, Principal, PrincipalRef } from '@openappdefinition/grants';
import { RuntimeError, notImplemented, toAppError } from './errors.ts';
import type { AppError, RuntimeDiagnostic } from './errors.ts';
import type { Instance, UnitOutcome } from './instance.ts';
import type { AppNode } from './node.ts';
import { normalizePrincipal } from './principal.ts';
import { approvalFor, approves, issueAnswer, recordDecline, statusOf } from './requests.ts';
import type { RequestInfo } from './requests.ts';
import { buildScope, evalGuard, evalValue } from './scope.ts';
import type { Session } from './session.ts';
import { Layer } from './state.ts';
import { admitAction, allowHolds, askConfirmation, confirmKey, execSteps, newUnit, recordable, runAction, writePath } from './steps.ts';
import type { Admitted, Caller, Origin, Taint } from './steps.ts';
import { REDACTED } from './audit.ts';
import type {
  ActionResult,
  AnswerResult,
  App,
  AskResult,
  DelegationSpec,
  DispatchContext,
  EvalResult,
  EvalScope,
  InvokeContext,
  RequestView,
  ResolutionReport,
  SessionEnvironmentPatch,
  SessionInfo,
  Snapshot,
  Surface,
} from './types.ts';
import { deepFreeze, define, isObject, messageOf, own } from './util.ts';
import { fileRefsIn } from './filerefs.ts';
import { withTimeout } from './clock.ts';

const SURFACES: Surface[] = ['visual', 'voice', 'agent'];

/**
 * What an agent is told when it may not use an action or read a resource,
 * whatever the reason (core.md section 12.1): the name is unknown, the
 * action is internal, the agent surface does not expose it, or the agent's
 * access does not cover it. The same code and text in every case, so a
 * refusal never tells an agent whether a name exists.
 */
export const AGENT_ACTION_REFUSAL: AppError = Object.freeze({ code: 'action.forbidden', message: 'this action is not available to the agent' });
export const AGENT_RESOURCE_REFUSAL: AppError = Object.freeze({ code: 'action.forbidden', message: 'this resource is not available to the agent' });

/** The refusal of an agent's input holding a file reference the host did not issue. It says no more than that. */
export const FOREIGN_FILE_REF: AppError = Object.freeze({ code: 'action.invalidInput', message: 'a file reference in the input is not one this host issued' });

/** What a session whose principal no longer holds access is told, whatever it asks. */
export const ACCESS_ENDED: AppError = Object.freeze({ code: 'grant.denied', message: 'this session has ended: its principal no longer holds access to the app' });
/** What a session that ended is told. */
export const SESSION_ENDED: AppError = Object.freeze({ code: 'action.failed', message: 'the session has ended' });

function refuseAnswer(code: string, message: string): AnswerResult {
  return { ok: false, error: { code, message } };
}

export class AppImpl implements App {
  readonly ref: AppRef;
  readonly path: string[];
  readonly definition: Definition;
  readonly linked: Linked;
  readonly report: ResolutionReport;
  readonly parts: Record<string, App>;
  readonly session: SessionInfo;
  private readonly k: Instance;
  private readonly s: Session;
  private readonly node: AppNode;
  private readonly served: Surface[];

  constructor(instance: Instance, session: Session, node: AppNode, reportFor: (node: AppNode) => ResolutionReport, served: Surface[]) {
    this.k = instance;
    this.s = session;
    this.node = node;
    this.ref = Object.freeze({ ...instance.app });
    this.path = [...node.path];
    this.definition = node.model.definition;
    this.linked = node.model.linked;
    this.report = reportFor(node);
    this.served = served;
    this.session = deepFreeze({
      id: session.id,
      principal: { ...session.principal },
      person: session.person === null ? null : { ...session.person },
      device: session.device,
      owner: session.place.isPerson && session.place.owner.id === instance.owner.id && instance.owner.kind === 'person',
    }) as SessionInfo;
    const parts: Record<string, App> = {};
    for (const [name, child] of node.children) define(parts, name, new AppImpl(instance, session, child, reportFor, served));
    this.parts = Object.freeze(parts);
  }

  private get principal(): Principal {
    return this.s.principal;
  }

  /**
   * Why the session can no longer be used, or undefined while it goes on.
   * A session whose principal lost access ends here (core section 6.4).
   */
  private gone(): AppError | undefined {
    if (!this.k.disposed && this.k.check(this.s)) return undefined;
    return this.s.lostAccess ? { ...ACCESS_ENDED } : { ...SESSION_ENDED };
  }

  // Lifecycle

  async open(surface: Surface): Promise<void> {
    // A surface this host does not serve is never active. A host may open a served surface for an
    // app that declares none, which is how a headless app is run while someone uses it.
    if (!SURFACES.includes(surface) || this.gone() !== undefined || !this.served.includes(surface)) return;
    const k = this.k;
    const s = this.s;
    const wasClosed = s.open.size === 0;
    s.open.add(surface);
    k.timers.resync();
    if (!wasClosed) return;
    // `open` runs when the session's first surface opens.
    const rec = k.auditor.record({ kind: 'lifecycle', principal: s.principal, surface, cause: s.loadRecord, data: { event: 'open' } });
    const done = k.fireLifecycle('open', s, rec);
    k.refreshOnOpen(s, rec);
    await done;
  }

  async close(surface: Surface): Promise<void> {
    const k = this.k;
    const s = this.s;
    if (!s.open.has(surface) || this.gone() !== undefined) return;
    s.open.delete(surface);
    // Closing the last person's surface stops timed work even while an agent stays connected.
    k.timers.resync();
    if (s.open.size > 0) return;
    const rec = k.auditor.record({ kind: 'lifecycle', principal: s.principal, surface, cause: s.loadRecord, data: { event: 'close' } });
    await k.fireLifecycle('close', s, rec);
  }

  async dispose(): Promise<void> {
    if (this.node.path.length > 0) return;
    // The waits of the work this session started end first, so nothing it started holds up its ending.
    try {
      this.s.stopWaits.abort(new RuntimeError('action.failed', 'the session is ending'));
    } catch {
      // A listener that throws while aborting does not stop the ending.
    }
    // A session that ends with a surface open closes it first, so its `close` rules run at its place.
    if (this.gone() === undefined) for (const surface of [...this.s.open]) await this.close(surface);
    await this.k.endSession(this.s);
  }

  settled(): Promise<void> {
    return this.k.queue.settled();
  }

  diagnostics(): RuntimeDiagnostic[] {
    return this.k.diagnostics();
  }

  setEnvironment(patch: SessionEnvironmentPatch): void {
    if (!isObject(patch) || this.gone() !== undefined) return;
    this.k.setSessionEnvironment(this.s, patch);
  }

  // Reading

  snapshot(): Snapshot {
    if (this.gone() !== undefined) return deepFreeze({ state: {}, sources: {}, flows: {}, capabilities: {}, grants: {}, parts: {}, env: this.s.env });
    const full = this.k.snapshot(this.node, this.s) as unknown as Snapshot;
    if (this.principal.kind !== 'agent') return full;
    // An agent sees only what `read` would give it: the resources the agent surface exposes and its access covers.
    const state: Record<string, unknown> = {};
    const sources: Record<string, unknown> = {};
    for (const name of Object.keys(full.state)) {
      if (!this.agentSees(name)) continue;
      define(state, name, full.state[name]);
      if (Object.hasOwn(full.sources, name)) define(sources, name, full.sources[name]);
    }
    return deepFreeze({ state, sources, flows: {}, capabilities: {}, grants: {}, parts: {}, env: full.env });
  }

  /** Whether an agent's snapshot shows an entry: as `read` would allow it, and on a part only when the agent surface exposes it as `part.name`. */
  private agentSees(name: string): boolean {
    if (!this.agentMayRead(name, this.principal)) return false;
    if (this.node.path.length === 0) return true;
    const root = this.k.root.model.definition.surfaces?.agent;
    const include = root?.resources?.include;
    return this.served.includes('agent') && Array.isArray(include) && include.includes(`${this.path.join('.')}.${name}`);
  }

  subscribe(listener: (change: { changed: string[] }) => void): () => void {
    if (this.gone() !== undefined) return () => {};
    this.countListener();
    let set = this.s.changeListeners.get(this.node);
    if (set === undefined) {
      set = new Set();
      this.s.changeListeners.set(this.node, set);
    }
    set.add(listener);
    // What the listener is told about is measured from now.
    this.k.changesFor(this.s, this.node);
    for (const child of this.node.children.values()) if (!this.s.seen.has(child)) this.k.changesFor(this.s, child);
    return this.release(set, listener);
  }

  /** Counts a listener against the session's bound; throws when the session holds as many as it may. */
  private countListener(): void {
    if (this.s.listeners >= this.k.maxListeners) throw new RangeError(`a session holds at most ${this.k.maxListeners} listeners`);
    this.s.listeners++;
  }

  private release<T>(set: Set<T>, listener: T): () => void {
    let done = false;
    return () => {
      if (done) return;
      done = true;
      if (set.delete(listener) && this.s.listeners > 0) this.s.listeners--;
    };
  }

  onEvent(listener: (event: { name: string; payload: unknown }) => void): () => void {
    if (this.gone() !== undefined) return () => {};
    this.countListener();
    let set = this.s.eventListeners.get(this.node);
    if (set === undefined) {
      set = new Set();
      this.s.eventListeners.set(this.node, set);
    }
    set.add(listener);
    return this.release(set, listener);
  }

  /** The node's committed state as the session's principal sees it. */
  private values(): Readonly<Record<string, unknown>> {
    return this.k.committed(this.node, this.s.place, this.k.reader(this.principal), this.s.env).values;
  }

  read(resource: string): { ok: true; value: unknown } | { ok: false; error: AppError } {
    const refuse = (code: string, message: string): { ok: false; error: AppError } => ({ ok: false, error: { code, message } });
    const ended = this.gone();
    if (ended !== undefined) return { ok: false, error: ended };
    const principal = this.principal;
    if (principal.kind === 'agent') {
      if (!this.agentMayRead(resource, principal)) return { ok: false, error: { ...AGENT_RESOURCE_REFUSAL } };
      if (this.node.path.length === 0) {
        const auth = this.k.grants.authorizeResource({ app: this.k.app, principal, resource });
        if (!auth.allowed) return { ok: false, error: { ...AGENT_RESOURCE_REFUSAL } };
      }
      return { ok: true, value: own(this.values(), resource) ?? null };
    }
    const entry = typeof resource === 'string' ? this.node.model.entries.get(resource) : undefined;
    if (entry === undefined) return refuse('action.forbidden', `there is no resource ${String(resource)}`);
    if (this.node.path.length > 0) {
      if (!this.node.model.exportedState.includes(resource)) return refuse('action.forbidden', `${resource} is not exported by ${this.node.label}`);
      if (!this.k.holdsAccess(principal, true)) return refuse('grant.denied', 'reading a part directly needs full access to the app');
    } else {
      const auth = this.k.grants.authorizeResource({ app: this.k.app, principal, resource });
      if (!auth.allowed) return refuse(auth.code, auth.reason);
    }
    return { ok: true, value: own(this.values(), resource) ?? null };
  }

  /**
   * The agent surface's resources (core.md section 12.1): every entry that
   * is neither sensitive nor internal, or exactly those in `include`, then
   * less `exclude`.
   */
  private agentExposesResource(resource: string): boolean {
    const agent = this.definition.surfaces?.agent;
    if (agent === undefined || !this.served.includes('agent')) return false;
    const entry = this.node.model.entries.get(resource);
    if (entry === undefined) return false;
    if (own(own(this.definition.state, resource), 'internal') === true) return false;
    const include = agent.resources?.include;
    const exclude = agent.resources?.exclude ?? [];
    const included = Array.isArray(include) ? include.includes(resource) : !entry.sensitive;
    return included && !(Array.isArray(exclude) && exclude.includes(resource));
  }

  /** The agent surface's tools: every action that is not internal, or exactly those in `include`, then less `exclude`. */
  private agentExposesTool(action: string): boolean {
    const agent = this.definition.surfaces?.agent;
    if (agent === undefined || !this.served.includes('agent')) return false;
    const a = this.node.model.actions.get(action);
    if (a === undefined || a.internal === true) return false;
    const include = agent.tools?.include;
    const exclude = agent.tools?.exclude ?? [];
    const included = Array.isArray(include) ? include.includes(action) : true;
    return included && !(Array.isArray(exclude) && exclude.includes(action));
  }

  /**
   * Whether an agent may read a resource: the agent surface exposes it (for
   * a part, the part exports it) and the agent's access covers it (for a
   * part, full access). Every other case is refused alike.
   */
  private agentMayRead(resource: unknown, principal: Principal): boolean {
    if (typeof resource !== 'string' || !this.node.model.entries.has(resource)) return false;
    if (this.node.path.length > 0) return this.node.model.exportedState.includes(resource) && this.k.holdsAccess(principal, true);
    return this.agentExposesResource(resource) && this.k.accessCovers(principal, 'resource', resource);
  }

  /** As `agentMayRead`, for invoking an action. An agent is held to the agent surface whatever surface it names. */
  private agentMayInvoke(action: unknown, principal: Principal): boolean {
    if (typeof action !== 'string') return false;
    const a = this.node.model.actions.get(action);
    if (a === undefined || a.internal === true) return false;
    if (this.node.path.length > 0) return this.node.model.exportedActions.has(action) && this.k.holdsAccess(principal, true);
    return this.agentExposesTool(action) && this.k.accessCovers(principal, 'action', action);
  }

  /**
   * Whether every core `FileRef` in an agent's validated input is one the
   * host issued, as `HostConfig.fileRefs.accepts` says. Without the hook,
   * an agent's input may hold no file reference at all.
   */
  private fileRefsAccepted(admitted: Admitted, principal: Principal): boolean {
    const refs = fileRefsIn(this.node.model.linked, admitted.action.input, admitted.input);
    if (refs.length === 0) return true;
    const hook = this.k.fileRefs;
    if (hook === undefined) return false;
    for (const ref of refs) {
      const uri = ref['uri'];
      const id = ref['id'];
      const shown: { uri: string; id?: string } = { uri: typeof uri === 'string' ? uri : '' };
      if (typeof id === 'string') shown.id = id;
      let ok = false;
      try {
        ok = hook.accepts(Object.freeze(shown), principal) === true;
      } catch {
        ok = false;
      }
      if (!ok) return false;
    }
    return true;
  }

  private scopeFor(scope: EvalScope | undefined, withEvent: boolean): Record<string, unknown> {
    const surface = SURFACES.includes(scope?.surface as Surface) ? (scope!.surface as Surface) : null;
    const env = surface === null ? this.s.env : Object.freeze({ ...this.s.env, surface });
    const reader = this.k.reader(this.principal);
    const parts: Parameters<typeof buildScope>[2] = { env, user: reader.user(this.node), grants: this.k.grantsRoot(this.node, this.principal) };
    if (isObject(scope?.locals)) parts.locals = scope.locals;
    if (scope?.view !== undefined || this.definition.surfaces?.visual !== undefined) parts.view = scope?.view ?? {};
    if (withEvent || scope?.event !== undefined) parts.event = scope?.event ?? null;
    return buildScope(this.k.view(this.s.place, reader, this.s.env), this.node, parts, this.k.capabilities(this.node));
  }

  evaluate(value: unknown, scope?: EvalScope): unknown {
    const r = this.tryEvaluate(value, scope);
    return r.ok ? r.value : null;
  }

  tryEvaluate(value: unknown, scope?: EvalScope): EvalResult {
    const ended = this.gone();
    if (ended !== undefined) return { ok: false, error: ended };
    // An agent uses tools, resources and events, and nothing else.
    if (this.principal.kind === 'agent') return { ok: false, error: { ...AGENT_RESOURCE_REFUSAL } };
    try {
      return { ok: true, value: evalValue(this.node, value, this.scopeFor(scope, false)) };
    } catch (e) {
      const error = toAppError(e, 'expression.error');
      this.k.diag(this.node, `a value could not be evaluated: ${error.message}`, error.code);
      return { ok: false, error: { code: error.code, message: error.message } };
    }
  }

  test(expression: string, scope?: EvalScope): boolean {
    if (typeof expression !== 'string' || this.gone() !== undefined || this.principal.kind === 'agent') return false;
    try {
      return evalGuard(this.node, expression, this.scopeFor(scope, false), (m) => this.k.diag(this.node, m, 'expression.error'));
    } catch (e) {
      this.k.diag(this.node, messageOf(e), 'expression.error');
      return false;
    }
  }

  egress(url: string): { allowed: boolean; code?: string; record: string } {
    if (this.gone() !== undefined) return { allowed: false, code: 'egress.denied', record: '' };
    try {
      const r = this.k.gate.egress(this.node, url, this.s.env, this.principal, this.k.isHostReference);
      return r.allowed ? { allowed: true, record: r.record } : { allowed: false, code: r.code ?? 'egress.denied', record: r.record };
    } catch {
      return { allowed: false, code: 'egress.denied', record: '' };
    }
  }

  // Changing

  private exposure(action: string, surface: Surface | null): string | undefined {
    const s = this.definition.surfaces;
    if (this.node.path.length > 0) return this.node.model.exportedActions.has(action) ? undefined : `${action} is not exported by ${this.node.label}`;
    if (surface === null) return undefined;
    if (!this.served.includes(surface) || s?.[surface] === undefined) return `the app has no ${surface} surface on this host`;
    if (surface === 'agent') {
      const tools = s.agent?.tools;
      if (tools?.include !== undefined && !tools.include.includes(action)) return `${action} is not a tool of the agent surface`;
      if (tools?.exclude?.includes(action) === true) return `${action} is not a tool of the agent surface`;
    }
    if (surface === 'voice') {
      const intents = Object.values(s.voice?.intents ?? {});
      if (!intents.some((i) => isObject(i) && i.action === action)) return `${action} is not reachable by voice`;
    }
    return undefined;
  }

  private finish(out: UnitOutcome, record: string, surface: Surface | null, data: Record<string, unknown>, taint: Taint, withOutput = true): ActionResult {
    const k = this.k;
    const payload: Record<string, unknown> = { ...data, phase: 'result' };
    if (withOutput && out.ok && out.output !== undefined && out.output !== null) payload['output'] = taint.on ? REDACTED : out.output;
    const final = k.auditor.record({ kind: 'action', principal: this.principal, surface, cause: record, data: payload, ...(out.ok ? {} : { error: recordable(out.error, taint) }) });
    const id = final || record;
    if (!withOutput) return out.ok ? { ok: true, record: id } : { ok: false, error: out.error, record: id };
    return out.ok ? { ok: true, output: out.output ?? null, record: id } : { ok: false, error: out.error, record: id };
  }

  /** The person's own surface the work starts from, when it is a person's visual or voice surface. */
  private origin(surface: Surface | null): Origin | null {
    if (this.principal.kind !== 'person' || (surface !== 'visual' && surface !== 'voice')) return null;
    return { session: this.s, surface };
  }

  /**
   * The visual surface is for a person at the device. A handler or binding
   * is reachable only from a person's session on the visual surface of an
   * app that declares one, on a host that serves it.
   */
  private visualCaller(ctx: InvokeContext | undefined): AppError | undefined {
    const ended = this.gone();
    if (ended !== undefined) return ended;
    if (ctx?.surface !== 'visual') return { code: 'action.forbidden', message: 'handlers and bindings belong to the visual surface' };
    if (!this.served.includes('visual') || this.definition.surfaces?.visual === undefined) return { code: 'action.forbidden', message: 'the app has no visual surface on this host' };
    if (this.principal.kind !== 'person') return { code: 'action.forbidden', message: 'only a person uses the visual surface; agents use invoke and read' };
    return undefined;
  }

  /**
   * An invocation from outside the definition, as the session's principal.
   * Before anything is queued: exposure and access are checked (which uses
   * the access), the input is validated and, for an action marked
   * `confirm`, the caller is asked. So a pending answer never holds up other
   * work, and a refusal queues nothing.
   */
  async invoke(action: string, input: unknown, ctx: InvokeContext = { surface: null }): Promise<ActionResult> {
    return this.bounded(this.principal.kind === 'agent' ? 'agent' : (ctx?.surface ?? null), 'action', () => this.invokeTaken(action, input, ctx));
  }

  /**
   * Runs one piece of work of the session within the bounds on work waiting:
   * per session and per instance. Beyond them the work is refused at once,
   * before its input is read or anything is queued.
   */
  private async bounded(surface: Surface | null, kind: 'action' | 'handler' | 'state', work: () => Promise<ActionResult>): Promise<ActionResult> {
    const ended = this.gone();
    if (ended !== undefined) return { ok: false, error: ended, record: this.k.auditor.record({ kind, principal: this.principal, surface, data: { part: this.path }, error: ended }) };
    if (this.s.pending >= this.k.maxQueuedPerSession || this.k.pending >= this.k.maxQueued) {
      const error = { code: 'action.failed', message: 'too much work of this app is waiting already; try again when it has finished' };
      return { ok: false, error, record: this.k.auditor.record({ kind, principal: this.principal, surface, data: { part: this.path }, error }) };
    }
    this.s.pending++;
    this.k.pending++;
    try {
      return await work();
    } finally {
      this.s.pending--;
      this.k.pending--;
    }
  }

  private async invokeTaken(action: string, input: unknown, ctx: InvokeContext): Promise<ActionResult> {
    const k = this.k;
    const principal = this.principal;
    const surface: Surface | null = principal.kind === 'agent' ? 'agent' : SURFACES.includes(ctx?.surface as Surface) ? (ctx.surface as Surface) : null;
    const data = { action: typeof action === 'string' ? action.slice(0, 2048) : null, part: this.path };
    const refuse = (error: AppError): ActionResult => {
      const record = k.auditor.record({ kind: 'action', principal, surface, data, error });
      return { ok: false, error, record };
    };
    const ended = this.gone();
    if (ended !== undefined) return refuse(ended);
    if (principal.kind === 'agent') {
      if (!this.agentMayInvoke(action, principal)) return refuse({ ...AGENT_ACTION_REFUSAL });
    } else {
      const exposed = typeof action === 'string' ? this.exposure(action, surface) : 'the action must be a name';
      if (exposed !== undefined) return refuse({ code: 'action.forbidden', message: exposed });
    }
    const caller: Caller = { principal, surface, ...(typeof ctx?.confirm === 'function' ? { confirm: ctx.confirm } : {}) };
    const origin = this.origin(surface);
    let record = '';
    const taint: Taint = { on: false };
    let admitted: Admitted;
    const unit = newUnit();
    try {
      admitted = admitAction(k, this.node, action, input, {
        principal,
        surface,
        cause: '',
        taint,
        external: true,
        caller,
        patterns: unit.patterns,
        onRecord: (id) => {
          record = id;
        },
      });
    } catch (e) {
      return this.finish({ ok: false, error: toAppError(e) }, record, surface, { action, part: this.path }, taint);
    }
    if (principal.kind === 'agent' && !this.fileRefsAccepted(admitted, principal)) {
      return this.finish({ ok: false, error: { ...FOREIGN_FILE_REF } }, record, surface, { action, part: this.path }, taint);
    }
    let confirmed = false;
    if (isObject(admitted.action.confirm)) {
      try {
        notImplemented('confirm with a message');
      } catch (e) {
        return this.finish({ ok: false, error: toAppError(e) }, record, surface, { action, part: this.path }, taint);
      }
    }
    if (admitted.action.confirm === true) {
      const reader = k.reader(principal);
      const now = { view: k.view(this.s.place, reader, this.s.env), env: { ...this.s.env, surface }, principal, place: this.s.place, origin, caller, surface, unit, taint };
      if (typeof caller.confirm !== 'function' || allowHolds(k, this.node, admitted, now)) {
        try {
          await askConfirmation(k, caller, this.node, action, admitted.action, admitted.input, this.s.stopWaits.signal);
          confirmed = true;
        } catch (e) {
          return this.finish({ ok: false, error: toAppError(e) }, record, surface, { action, part: this.path }, taint);
        }
      }
    }
    const out = await k.serial(
      this.s.place,
      async (c) => {
        c.unit.stop = this.s.stopWaits.signal;
        if (confirmed) c.unit.confirmed.add(confirmKey(this.node, action));
        const txn = new Layer();
        const view = k.view(c.place, k.reader(principal), c.env, [c.layer, txn]);
        const r = await runAction(k, this.node, action, input, {
          view,
          env: deepFreeze({ ...c.env, surface }),
          principal,
          place: c.place,
          origin,
          caller,
          surface,
          cause: '',
          unit: c.unit,
          taint,
          external: true,
          deferResult: true,
          admitted,
        });
        while (view.layers.length > 2) view.pop();
        k.commit(c, txn, 0, r.record);
        return { ok: true, output: r.output };
      },
      { origin, cause: () => record },
    );
    return this.finish(out, record, surface, { action, part: this.path }, taint);
  }

  /**
   * Runs one of this definition's visual handlers, named by the JSON Pointer
   * of the value under a node's `on/<event>`. The steps always come from the
   * definition; the caller supplies only data for the scope.
   */
  async dispatch(pointer: string, ctx: DispatchContext): Promise<ActionResult> {
    return this.bounded(ctx?.surface ?? null, 'handler', () => this.dispatchTaken(pointer, ctx));
  }

  private async dispatchTaken(pointer: string, ctx: DispatchContext): Promise<ActionResult> {
    const k = this.k;
    const principal = this.principal;
    const data = { handler: typeof pointer === 'string' ? pointer.slice(0, 2048) : null, part: this.path };
    const handler = typeof pointer === 'string' ? this.node.model.handlers.get(pointer) : undefined;
    const refusal = this.visualCaller(ctx) ?? (handler === undefined ? { code: 'action.forbidden', message: `${JSON.stringify(pointer)} is not a visual handler of ${this.node.label}` } : undefined);
    if (refusal !== undefined) {
      const record = k.auditor.record({ kind: 'handler', principal, surface: ctx?.surface ?? null, data, error: refusal });
      return { ok: false, error: refusal, record };
    }
    const surface: Surface = 'visual';
    const origin = this.origin(surface);
    const record = k.auditor.record({ kind: 'handler', principal, surface, data: { ...data, phase: 'invoke' } });
    const navigations: { target: string; input: unknown }[] = [];
    const taint: Taint = { on: false };
    const out = await k.serial(
      this.s.place,
      async (c) => {
        if (!k.holdsAccess(principal, this.node.path.length > 0)) throw new RuntimeError('grant.denied', 'the caller holds no access to this app');
        c.unit.stop = this.s.stopWaits.signal;
        c.unit.navigations = navigations;
        const txn = new Layer();
        const view = k.view(c.place, k.reader(principal), c.env, [c.layer, txn]);
        const caller: Caller = { principal, surface, ...(typeof ctx.confirm === 'function' ? { confirm: ctx.confirm } : {}) };
        const roots: { event: unknown; view?: unknown } = { event: ctx.event ?? null };
        roots.view = isObject(ctx.view) ? ctx.view : {};
        const frame = k.callerFrame(c, this.node, view, record, caller, roots, true);
        frame.taint = taint;
        if (isObject(ctx.locals)) frame.locals = { ...ctx.locals };
        await execSteps(frame, handler!.steps);
        while (view.layers.length > 2) view.pop();
        k.commit(c, txn, 0, record);
        return { ok: true };
      },
      { origin, cause: () => record },
    );
    const final = k.auditor.record({ kind: 'handler', principal, surface, cause: record, data: { ...data, phase: 'result' }, ...(out.ok ? {} : { error: recordable(out.error, taint) }) });
    const result: ActionResult = out.ok ? { ok: true, record: final || record } : { ok: false, error: out.error, record: final || record };
    if (result.ok && typeof ctx.navigate === 'function') {
      for (const n of navigations) {
        try {
          ctx.navigate(n.target, n.input);
        } catch {
          // A renderer that fails to navigate does not undo the work.
        }
      }
    }
    return result;
  }

  /**
   * A two-way binding or a control output writing stored state, named by the
   * JSON Pointer of an entry of a node's `bind` map. The state path comes
   * from the definition. A binding never writes `shared` state.
   */
  async write(pointer: string, value: unknown, ctx: InvokeContext): Promise<ActionResult> {
    return this.bounded(ctx?.surface ?? null, 'state', () => this.writeTaken(pointer, value, ctx));
  }

  private async writeTaken(pointer: string, value: unknown, ctx: InvokeContext): Promise<ActionResult> {
    const k = this.k;
    const principal = this.principal;
    const data = { bind: typeof pointer === 'string' ? pointer.slice(0, 2048) : null, part: this.path };
    const bind = typeof pointer === 'string' ? this.node.model.binds.get(pointer) : undefined;
    const refusal = this.visualCaller(ctx) ?? (bind === undefined ? { code: 'action.forbidden', message: `${JSON.stringify(pointer)} is not a binding of ${this.node.label}` } : undefined);
    if (refusal !== undefined) {
      const record = k.auditor.record({ kind: 'state', principal, surface: ctx?.surface ?? null, data, error: refusal });
      return { ok: false, error: refusal, record };
    }
    const surface: Surface = 'visual';
    const path = bind!.path;
    const record = k.auditor.record({ kind: 'state', principal, surface, data: { ...data, phase: 'invoke' } });
    let segs: string[] = [];
    try {
      segs = parsePath(path);
    } catch {
      segs = [];
    }
    const entry = segs[0] === 'state' ? segs[1] : undefined;
    const taint: Taint = { on: entry !== undefined && this.node.model.sensitiveClosure.has(entry) };
    const out = await k.serial(
      this.s.place,
      async (c) => {
        if (entry === undefined) {
          if (path.startsWith('view.') || path.includes('[')) writePath(k.callerFrame(c, this.node, c.view, record, { principal, surface }, {}, false), path, () => value);
          throw new RuntimeError('state.readonly', `${path} is not stored state`);
        }
        // Shared state changes only through actions (core section 8.1).
        if (this.node.model.entries.get(entry)?.scope === 'shared') throw new RuntimeError('state.readonly', `state.${entry} is shared and is changed only by actions`);
        if (this.node.path.length > 0) {
          if (!k.holdsAccess(principal, true)) throw new RuntimeError('grant.denied', 'writing a part directly needs full access to the app');
        } else {
          const auth = k.grants.authorizeResource({ app: k.app, principal, resource: entry, ...(record === '' ? {} : { cause: record }) });
          if (!auth.allowed) throw new RuntimeError(auth.code, auth.reason);
        }
        const txn = new Layer();
        const view = k.view(c.place, k.reader(principal), c.env, [c.layer, txn]);
        const frame = k.callerFrame(c, this.node, view, record, { principal, surface }, {}, false);
        writePath(frame, path, () => value);
        k.commit(c, txn, 0, record);
        return { ok: true };
      },
      { cause: () => record },
    );
    const final = k.auditor.record({ kind: 'state', principal, surface, cause: record, data: { ...data, phase: 'result' }, ...(out.ok ? {} : { error: recordable(out.error, taint) }) });
    return out.ok ? { ok: true, record: final || record } : { ok: false, error: out.error, record: final || record };
  }

  // Grants

  /** The requests of this app's definition and the parts below it. */
  private infos(): RequestInfo[] {
    const below = new Set(this.node.all());
    return this.k.requests.filter((i) => below.has(i.node));
  }

  private info(key: string): RequestInfo | undefined {
    return typeof key === 'string' ? this.infos().find((i) => i.key === key) : undefined;
  }

  /** Whether the session's principal answers a request: its person for a personal one, the owner for the instance's. Only a person answers in the host's own interface. */
  private answers(info: RequestInfo): boolean {
    if (this.principal.kind !== 'person' || this.gone() !== undefined) return false;
    if (info.personal) return true;
    return this.principal.id === this.k.owner.id && this.k.owner.kind === 'person';
  }

  private askedOf(info: RequestInfo): PrincipalRef & { name?: string } {
    if (info.personal) return { id: this.principal.id, kind: this.principal.kind, ...(typeof this.principal.name === 'string' ? { name: this.principal.name } : {}) };
    return { id: this.k.owner.id, kind: this.k.owner.kind, name: this.k.ownerName };
  }

  grants(): RequestView[] {
    if (this.gone() !== undefined) return [];
    return this.infos().map((info) => {
      let status: RequestView['status'];
      try {
        status = statusOf(this.k.grants, this.k.app, info, this.principal);
      } catch {
        status = 'unanswered';
      }
      const view: RequestView = { key: info.key, name: info.name, part: [...info.part], personal: info.personal, required: info.required, byUse: info.byUse, status, answerable: info.status === 'declared' && this.answers(info) };
      if (info.status === 'declared') view.request = approvalFor(this.k.grants, this.k.app, info, this.askedOf(info), this.k.replaced);
      return deepFreeze(view);
    });
  }

  async ask(keys?: string[]): Promise<AskResult> {
    const result: AskResult = { asked: [], held: [], declined: [] };
    const approver = this.k.approver;
    if (approver === undefined || this.gone() !== undefined) return result;
    const wanted = Array.isArray(keys) ? new Set(keys.filter((x) => typeof x === 'string')) : undefined;
    const infos = this.infos().filter((i) => {
      if (i.status !== 'declared' || i.byUse || !this.answers(i)) return false;
      if (wanted !== undefined && !wanted.has(i.key)) return false;
      // One question per request and answerer at a time.
      if (this.k.isAsking(i, this.principal)) return false;
      try {
        // A request whose decline stands is never asked again.
        return statusOf(this.k.grants, this.k.app, i, this.principal) === 'unanswered';
      } catch {
        return false;
      }
    });
    if (infos.length === 0) return result;
    const requests = infos.map((i) => approvalFor(this.k.grants, this.k.app, i, this.askedOf(i), this.k.replaced));
    result.asked = infos.map((i) => i.key);
    const work = (async (): Promise<void> => {
      let decisions: unknown;
      try {
        const def = this.k.root.model.definition;
        const meta = { name: String(def.meta?.name ?? ''), description: String(def.meta?.description ?? '') };
        const answer = Promise.resolve().then(() => approver.decide(requests, { app: { ...this.k.app }, principal: this.principal, meta, moment: 'ask' }));
        decisions = await withTimeout(this.k.clock, this.k.askTimeoutMs, answer, () => new Error('no answer in time'));
      } catch {
        return;
      }
      // An answer that arrives after the session ended, or its access was taken, is not used.
      if (this.gone() !== undefined) return;
      for (const info of infos) {
        const d = own(decisions, info.key);
        if (d === false) {
          if (recordDecline(this.k.grants, this.k.app, info, this.principal, true, this.s.loadRecord) !== '' || statusOf(this.k.grants, this.k.app, info, this.principal) === 'declined') result.declined.push(info.key);
        } else if (approves(d)) {
          const r = issueAnswer(this.k.grants, this.k.app, info, d, this.principal, undefined, this.s.loadRecord);
          if ('grant' in r) result.held.push(info.key);
        }
      }
      this.k.grantsChanged();
    })();
    // While these are at the approver, nothing puts them again: a call that needs one waits for this answer.
    for (const info of infos) this.k.markAsking(info, this.principal, work);
    await work;
    return result;
  }

  allow(key: string, decision: Decision = {}): AnswerResult {
    const info = this.info(key);
    if (info === undefined || info.status !== 'declared') return refuseAnswer('grant.denied', 'there is no such request to answer');
    if (!this.answers(info)) return refuseAnswer('grant.denied', info.personal ? 'only the person it is for answers a personal request' : 'only the owner answers a request of the instance');
    if (!approves(decision)) return refuseAnswer('grant.denied', 'to decline a request, use decline');
    const r = issueAnswer(this.k.grants, this.k.app, info, decision, this.principal, undefined, this.s.loadRecord);
    this.k.grantsChanged();
    return 'grant' in r ? { ok: true, grant: r.grant } : refuseAnswer('grant.denied', r.error);
  }

  decline(key: string): AnswerResult {
    const info = this.info(key);
    if (info === undefined || info.status !== 'declared') return refuseAnswer('grant.denied', 'there is no such request to answer');
    if (!this.answers(info)) return refuseAnswer('grant.denied', info.personal ? 'only the person it is for answers a personal request' : 'only the owner answers a request of the instance');
    recordDecline(this.k.grants, this.k.app, info, this.principal, true, this.s.loadRecord);
    this.k.grantsChanged();
    return statusOf(this.k.grants, this.k.app, info, this.principal) === 'declined' ? { ok: true } : refuseAnswer('grant.denied', 'the decline could not be recorded');
  }

  revoke(key: string, person?: PrincipalRef): AnswerResult {
    const info = this.info(key);
    if (info === undefined || info.status !== 'declared') return refuseAnswer('grant.denied', 'there is no such request');
    if (this.principal.kind !== 'person' || this.gone() !== undefined) return refuseAnswer('grant.denied', 'a person revokes a grant in the host\'s own interface');
    const target = info.personal ? (person ?? { id: this.principal.id, kind: 'person' as const }) : undefined;
    const own_ = target === undefined || (target.kind === 'person' && target.id === this.principal.id);
    if (this.answers(info) && own_) {
      // The one entitled to answer revokes by declining: the answer is replaced and the decline stands.
      if (statusOf(this.k.grants, this.k.app, info, this.principal) !== 'held') return refuseAnswer('grant.denied', 'no grant for this request is in force');
      recordDecline(this.k.grants, this.k.app, info, this.principal, true, this.s.loadRecord);
      this.k.grantsChanged();
      return statusOf(this.k.grants, this.k.app, info, this.principal) === 'declined' ? { ok: true } : refuseAnswer('grant.denied', 'the grant could not be revoked');
    }
    // The owner revokes a member's personal grant with the store's revocation, which leaves it declined.
    const isOwner = this.principal.id === this.k.owner.id && this.k.owner.kind === 'person';
    if (!info.personal || !isOwner || target === undefined) return refuseAnswer('grant.denied', 'only the owner, or the person it is for, revokes this grant');
    let grants: IssuedGrant[] = [];
    try {
      grants = this.k.grants.list({ app: this.k.app, request: info.name, part: info.part, person: target.id, valid: true }).filter((g) => g.kind === 'capability');
    } catch {
      grants = [];
    }
    if (grants.length === 0) return refuseAnswer('grant.denied', 'no grant for this request is in force for that person');
    try {
      for (const g of grants) this.k.grants.revoke(g.id, this.principal, this.s.loadRecord === '' ? {} : { cause: this.s.loadRecord });
    } catch (e) {
      return refuseAnswer('grant.denied', messageOf(e));
    }
    this.k.grantsChanged();
    return { ok: true };
  }

  delegate(agent: Principal, spec: DelegationSpec = {}): AnswerResult {
    const to = normalizePrincipal(agent);
    if (to === undefined || to.kind !== 'agent') return refuseAnswer('grant.denied', 'access is delegated to an agent');
    if (this.principal.kind !== 'person' || this.gone() !== undefined) return refuseAnswer('grant.denied', 'a person delegates their own access');
    let parent: IssuedGrant | undefined;
    try {
      parent = this.k.grants.list({ kind: 'access', app: this.k.app, holder: this.principal.id, valid: true }).find((g) => g.holder.kind === 'person');
    } catch {
      parent = undefined;
    }
    if (parent === undefined) return refuseAnswer('grant.denied', 'the person holds no access to delegate');
    const narrowing: Record<string, unknown> = { roles: Array.isArray(spec.roles) ? [...spec.roles] : [] };
    if (spec.actions !== undefined) narrowing['actions'] = spec.actions;
    if (spec.resources !== undefined) narrowing['resources'] = spec.resources;
    if (typeof spec.expiresAt === 'string') narrowing['expiresAt'] = spec.expiresAt;
    if (typeof spec.duration === 'string') narrowing['duration'] = spec.duration;
    try {
      const grant = this.k.grants.delegate(parent.id, to, narrowing, this.principal, this.s.loadRecord === '' ? {} : { cause: this.s.loadRecord });
      return { ok: true, grant };
    } catch (e) {
      return refuseAnswer('grant.denied', messageOf(e));
    }
  }

  undelegate(agent: Principal): AnswerResult {
    const to = normalizePrincipal(agent);
    if (to === undefined || this.principal.kind !== 'person' || this.gone() !== undefined) return refuseAnswer('grant.denied', 'a person takes back what they gave an agent');
    try {
      const mine = new Set(this.k.grants.list({ kind: 'access', app: this.k.app, holder: this.principal.id, valid: true }).filter((g) => g.holder.kind === 'person').map((g) => g.id));
      const theirs = this.k.grants.list({ kind: 'access', app: this.k.app, holder: to.id, valid: true }).filter((g) => g.holder.kind === to.kind && g.parent !== undefined && mine.has(g.parent));
      if (theirs.length === 0) return refuseAnswer('grant.denied', 'the person gave this agent no access');
      for (const g of theirs) this.k.grants.revoke(g.id, this.principal, this.s.loadRecord === '' ? {} : { cause: this.s.loadRecord });
      // The agent's sessions end at once.
      this.k.grantsChanged();
      return { ok: true };
    } catch (e) {
      return refuseAnswer('grant.denied', messageOf(e));
    }
  }
}
