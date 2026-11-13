/**
 * The `App` interface over a kernel and one of its nodes. Renderers, agent
 * adapters and hosts use only this. Every entry point that changes anything
 * becomes a unit on the kernel's queue and never throws: failures come back
 * as an `ActionResult` with a code from the core error list.
 */
import { parsePath } from '@openappdefinition/expr';
import type { Definition, Linked } from '@openappdefinition/core';
import type { AppRef, Principal } from '@openappdefinition/grants';
import { RuntimeError, toAppError } from './errors.ts';
import type { AppError, RuntimeDiagnostic } from './errors.ts';
import type { Kernel, UnitOutcome } from './kernel.ts';
import type { AppNode } from './node.ts';
import { normalizePrincipal } from './principal.ts';
import { buildScope, evalGuard, evalValue, principalJson } from './scope.ts';
import { Layer } from './state.ts';
import { admitAction, allowHolds, askConfirmation, confirmKey, execSteps, recordable, runAction, writePath } from './steps.ts';
import type { Admitted, Caller, Taint } from './steps.ts';
import { REDACTED } from './audit.ts';
import type {
  ActionResult,
  App,
  DispatchContext,
  EvalResult,
  EvalScope,
  InvokeContext,
  ResolutionReport,
  Snapshot,
  Surface,
} from './types.ts';
import { define, isObject, messageOf, own } from './util.ts';
import { fileRefsIn } from './filerefs.ts';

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

export class AppImpl implements App {
  readonly ref: AppRef;
  readonly path: string[];
  readonly definition: Definition;
  readonly linked: Linked;
  readonly report: ResolutionReport;
  readonly parts: Record<string, App>;
  private readonly k: Kernel;
  private readonly node: AppNode;
  private readonly served: Surface[];

  constructor(kernel: Kernel, node: AppNode, reportFor: (node: AppNode) => ResolutionReport, served: Surface[]) {
    this.k = kernel;
    this.node = node;
    this.ref = Object.freeze({ ...kernel.app });
    this.path = [...node.path];
    this.definition = node.model.definition;
    this.linked = node.model.linked;
    this.report = reportFor(node);
    this.served = served;
    const parts: Record<string, App> = {};
    for (const [name, child] of node.children) define(parts, name, new AppImpl(kernel, child, reportFor, served));
    this.parts = Object.freeze(parts);
  }

  // Lifecycle

  async open(surface: Surface): Promise<void> {
    // A surface this host does not serve is never active. A host may open a served surface for an
    // app that declares none, which is how a headless app is run while someone uses it.
    if (!SURFACES.includes(surface) || this.k.disposed || !this.served.includes(surface)) return;
    const k = this.k;
    const wasClosed = k.open.size === 0;
    const wasActive = k.isActive();
    k.open.add(surface);
    // Becoming active: what reads env is brought up to date before anything else, firing nothing.
    if (!wasActive && k.isActive()) k.settleEnv();
    k.timers.resync();
    if (!wasClosed) return;
    const rec = k.auditor.record({ kind: 'lifecycle', principal: k.principal, surface, cause: k.loadRecord, data: { event: 'open' } });
    const done = k.fireLifecycle('open', rec);
    k.refreshOnOpen(rec);
    await done;
  }

  async close(surface: Surface): Promise<void> {
    const k = this.k;
    if (!k.open.has(surface) || k.disposed) return;
    k.open.delete(surface);
    // Closing the last person's surface stops timed work even while an agent stays connected.
    k.timers.resync();
    if (k.open.size > 0) return;
    const rec = k.auditor.record({ kind: 'lifecycle', principal: k.principal, surface, cause: k.loadRecord, data: { event: 'close' } });
    const done = k.fireLifecycle('close', rec);
    await done;
  }

  async dispose(): Promise<void> {
    if (this.node.path.length > 0) return;
    await this.k.dispose();
  }

  settled(): Promise<void> {
    return this.k.queue.settled();
  }

  diagnostics(): RuntimeDiagnostic[] {
    return this.k.diagnostics();
  }

  // Reading

  snapshot(): Snapshot {
    return this.k.snapshot(this.node) as Snapshot;
  }

  subscribe(listener: (change: { changed: string[] }) => void): () => void {
    return this.k.onChange(this.node, listener);
  }

  onEvent(listener: (event: { name: string; payload: unknown }) => void): () => void {
    return this.k.onEvent(this.node, listener);
  }

  read(resource: string, ctx: { principal: Principal }): { ok: true; value: unknown } | { ok: false; error: AppError } {
    const refuse = (code: string, message: string): { ok: false; error: AppError } => ({ ok: false, error: { code, message } });
    const principal = normalizePrincipal(ctx?.principal);
    if (principal === undefined) return refuse('action.forbidden', 'the principal must have an id and a kind');
    if (principal.kind === 'agent') {
      if (!this.agentMayRead(resource, principal)) return { ok: false, error: { ...AGENT_RESOURCE_REFUSAL } };
      if (this.node.path.length === 0) {
        const auth = this.k.grants.authorizeResource({ app: this.k.app, principal, resource });
        if (!auth.allowed) return refuse(auth.code, auth.reason);
      }
      return { ok: true, value: own(this.node.committed.values, resource) ?? null };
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
    return { ok: true, value: own(this.node.committed.values, resource) ?? null };
  }

  /**
   * The agent surface's resources (core.md section 12.1): every entry that
   * is not sensitive, or exactly those in `include`, then less `exclude`.
   */
  private agentExposesResource(resource: string): boolean {
    const agent = this.definition.surfaces?.agent;
    if (agent === undefined || !this.served.includes('agent')) return false;
    const entry = this.node.model.entries.get(resource);
    if (entry === undefined) return false;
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
    const p = scope?.principal === undefined ? undefined : normalizePrincipal(scope.principal);
    const surface = SURFACES.includes(scope?.surface as Surface) ? (scope!.surface as Surface) : null;
    const env = surface === null ? this.k.env : Object.freeze({ ...this.k.env, surface });
    const parts: Parameters<typeof buildScope>[2] = { env, user: p === undefined ? this.k.user : principalJson(this.withRoles(p)) };
    if (isObject(scope?.locals)) parts.locals = scope.locals;
    if (scope?.view !== undefined || this.definition.surfaces?.visual !== undefined) parts.view = scope?.view ?? {};
    if (withEvent || scope?.event !== undefined) parts.event = scope?.event ?? null;
    return buildScope(this.k.view([]), this.node, parts, this.k.capabilities(this.node));
  }

  evaluate(value: unknown, scope?: EvalScope): unknown {
    const r = this.tryEvaluate(value, scope);
    return r.ok ? r.value : null;
  }

  tryEvaluate(value: unknown, scope?: EvalScope): EvalResult {
    try {
      return { ok: true, value: evalValue(this.node, value, this.scopeFor(scope, false)) };
    } catch (e) {
      const error = toAppError(e, 'expression.error');
      this.k.diag(this.node, `a value could not be evaluated: ${error.message}`, error.code);
      return { ok: false, error: { code: error.code, message: error.message } };
    }
  }

  test(expression: string, scope?: EvalScope): boolean {
    if (typeof expression !== 'string') return false;
    try {
      return evalGuard(this.node, expression, this.scopeFor(scope, false), (m) => this.k.diag(this.node, m, 'expression.error'));
    } catch (e) {
      this.k.diag(this.node, messageOf(e), 'expression.error');
      return false;
    }
  }

  egress(url: string): { allowed: boolean; code?: string; record: string } {
    try {
      const r = this.k.gate.egress(this.node, url, this.k.env, this.k.principal, this.k.isHostReference);
      return r.allowed ? { allowed: true, record: r.record } : { allowed: false, code: r.code ?? 'egress.denied', record: r.record };
    } catch {
      return { allowed: false, code: 'egress.denied', record: '' };
    }
  }

  // Changing

  /** The loading principal keeps the roles it was given at load. */
  private withRoles(p: Principal): Principal {
    if (p.roles.length === 0 && p.id === this.k.principal.id && p.kind === this.k.principal.kind) return { ...p, roles: [...this.k.principal.roles] };
    return p;
  }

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

  private finish(out: UnitOutcome, record: string, principal: Principal | null, surface: Surface | null, data: Record<string, unknown>, taint: Taint, withOutput = true): ActionResult {
    const k = this.k;
    const payload: Record<string, unknown> = { ...data, phase: 'result' };
    if (withOutput && out.ok && out.output !== undefined && out.output !== null) payload['output'] = taint.on ? REDACTED : out.output;
    const final = k.auditor.record({ kind: 'action', principal, surface, cause: record, data: payload, ...(out.ok ? {} : { error: recordable(out.error, taint) }) });
    const id = final || record;
    if (!withOutput) return out.ok ? { ok: true, record: id } : { ok: false, error: out.error, record: id };
    return out.ok ? { ok: true, output: out.output ?? null, record: id } : { ok: false, error: out.error, record: id };
  }

  /**
   * The visual surface is for a person at the device. A handler or binding
   * is reachable only from a person on the visual surface of an app that
   * declares one, on a host that serves it.
   */
  private visualCaller(ctx: InvokeContext | undefined): { principal: Principal } | { error: AppError } {
    const p = normalizePrincipal(ctx?.principal);
    if (p === undefined) return { error: { code: 'action.forbidden', message: 'the caller must have an id and a kind' } };
    if (ctx?.surface !== 'visual') return { error: { code: 'action.forbidden', message: 'handlers and bindings belong to the visual surface' } };
    if (!this.served.includes('visual') || this.definition.surfaces?.visual === undefined) return { error: { code: 'action.forbidden', message: 'the app has no visual surface on this host' } };
    if (p.kind !== 'person') return { error: { code: 'action.forbidden', message: 'only a person uses the visual surface; agents use invoke and read' } };
    return { principal: this.withRoles(p) };
  }

  /**
   * An invocation from outside the definition. Before anything is queued:
   * exposure and access are checked (which uses the access), the input is
   * validated and, for an action marked `confirm`, the caller is asked. So a
   * pending answer never holds up other work, and a refusal queues nothing.
   * The `allow` guard is evaluated when the action runs, against the state
   * of that moment. Before asking, it is also tried against committed state
   * so a person is not asked about a call that cannot run; when it does not
   * hold then, nobody is asked yet and the work is queued unconfirmed, so
   * work queued earlier can still make it hold, and the confirmation is then
   * asked when the action runs.
   */
  async invoke(action: string, input: unknown, ctx: InvokeContext): Promise<ActionResult> {
    const k = this.k;
    const p = normalizePrincipal(ctx?.principal);
    const surface: Surface | null = SURFACES.includes(ctx?.surface as Surface) ? (ctx.surface as Surface) : null;
    const data = { action: typeof action === 'string' ? action.slice(0, 2048) : null, part: this.path };
    if (p === undefined) {
      const record = k.auditor.record({ kind: 'action', surface, data, error: { code: 'action.forbidden', message: 'the caller must have an id and a kind' } });
      return { ok: false, error: { code: 'action.forbidden', message: 'the caller must have an id and a kind' }, record };
    }
    const principal = this.withRoles(p);
    const refuse = (error: AppError): ActionResult => {
      const record = k.auditor.record({ kind: 'action', principal, surface, data, error });
      return { ok: false, error, record };
    };
    if (k.disposed) return refuse({ code: 'action.failed', message: 'the app has been disposed' });
    if (principal.kind === 'agent') {
      if (!this.agentMayInvoke(action, principal)) return refuse({ ...AGENT_ACTION_REFUSAL });
    } else {
      const exposed = typeof action === 'string' ? this.exposure(action, surface) : 'the action must be a name';
      if (exposed !== undefined) return refuse({ code: 'action.forbidden', message: exposed });
    }
    const caller: Caller = { principal, surface, ...(typeof ctx.confirm === 'function' ? { confirm: ctx.confirm } : {}) };
    let record = '';
    const taint: Taint = { on: false };
    let admitted: Admitted;
    try {
      admitted = admitAction(k, this.node, action, input, {
        principal,
        surface,
        cause: '',
        taint,
        external: true,
        caller,
        onRecord: (id) => {
          record = id;
        },
      });
    } catch (e) {
      return this.finish({ ok: false, error: toAppError(e) }, record, principal, surface, { action, part: this.path }, taint);
    }
    if (principal.kind === 'agent' && !this.fileRefsAccepted(admitted, principal)) {
      return this.finish({ ok: false, error: { ...FOREIGN_FILE_REF } }, record, principal, surface, { action, part: this.path }, taint);
    }
    let confirmed = false;
    if (admitted.action.confirm === true) {
      const now = { view: k.view([]), env: { ...k.env, surface }, principal, user: principalJson(principal), caller, surface, unit: { steps: 0, confirmed: new Set<string>(), navigations: null }, taint };
      if (typeof caller.confirm !== 'function' || allowHolds(k, this.node, admitted, now)) {
        try {
          await askConfirmation(k, caller, this.node, action, admitted.action, admitted.input);
          confirmed = true;
        } catch (e) {
          return this.finish({ ok: false, error: toAppError(e) }, record, principal, surface, { action, part: this.path }, taint);
        }
      }
    }
    const out = await k.serial(
      async (c) => {
        if (confirmed) c.unit.confirmed.add(confirmKey(this.node, action));
        const txn = new Layer();
        const view = k.view([c.layer, txn]);
        const r = await runAction(k, this.node, action, input, {
          view,
          env: { ...c.env, surface },
          principal,
          user: principalJson(principal),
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
      () => record,
    );
    return this.finish(out, record, principal, surface, { action, part: this.path }, taint);
  }

  /**
   * Runs one of this definition's visual handlers, named by the JSON Pointer
   * of the value under a node's `on/<event>`. The steps always come from the
   * definition; the caller supplies only data for the scope.
   */
  async dispatch(pointer: string, ctx: DispatchContext): Promise<ActionResult> {
    const k = this.k;
    const data = { handler: typeof pointer === 'string' ? pointer.slice(0, 2048) : null, part: this.path };
    const who = this.visualCaller(ctx);
    const handler = typeof pointer === 'string' ? this.node.model.handlers.get(pointer) : undefined;
    const refusal = 'error' in who ? who.error : handler === undefined ? { code: 'action.forbidden', message: `${JSON.stringify(pointer)} is not a visual handler of ${this.node.label}` } : undefined;
    if (refusal !== undefined) {
      const principal = 'principal' in who ? who.principal : normalizePrincipal(ctx?.principal) ?? null;
      const record = k.auditor.record({ kind: 'action', principal, surface: ctx?.surface ?? null, data, error: refusal });
      return { ok: false, error: refusal, record };
    }
    const principal = (who as { principal: Principal }).principal;
    const surface: Surface = 'visual';
    const record = k.auditor.record({ kind: 'action', principal, surface, data: { ...data, phase: 'invoke' } });
    const navigations: { target: string; input: unknown }[] = [];
    const taint: Taint = { on: false };
    const out = await k.serial(
      async (c) => {
        if (!k.holdsAccess(principal, this.node.path.length > 0)) throw new RuntimeError('grant.denied', 'the caller holds no access to this app');
        c.unit.navigations = navigations;
        const txn = new Layer();
        const view = k.view([c.layer, txn]);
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
      () => record,
    );
    const result = this.finish(out, record, principal, surface, data, taint, false);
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
   * from the definition.
   */
  async write(pointer: string, value: unknown, ctx: InvokeContext): Promise<ActionResult> {
    const k = this.k;
    const data = { bind: typeof pointer === 'string' ? pointer.slice(0, 2048) : null, part: this.path };
    const who = this.visualCaller(ctx);
    const bind = typeof pointer === 'string' ? this.node.model.binds.get(pointer) : undefined;
    const refusal = 'error' in who ? who.error : bind === undefined ? { code: 'action.forbidden', message: `${JSON.stringify(pointer)} is not a binding of ${this.node.label}` } : undefined;
    if (refusal !== undefined) {
      const principal = 'principal' in who ? who.principal : normalizePrincipal(ctx?.principal) ?? null;
      const record = k.auditor.record({ kind: 'state', principal, surface: ctx?.surface ?? null, data, error: refusal });
      return { ok: false, error: refusal, record };
    }
    const principal = (who as { principal: Principal }).principal;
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
      async (c) => {
        if (entry === undefined) throw new RuntimeError('state.readonly', `${path} is not stored state`);
        if (this.node.path.length > 0) {
          if (!k.holdsAccess(principal, true)) throw new RuntimeError('grant.denied', 'writing a part directly needs full access to the app');
        } else {
          const auth = k.grants.authorizeResource({ app: k.app, principal, resource: entry, ...(record === '' ? {} : { cause: record }) });
          if (!auth.allowed) throw new RuntimeError(auth.code, auth.reason);
        }
        const txn = new Layer();
        const view = k.view([c.layer, txn]);
        const frame = k.callerFrame(c, this.node, view, record, { principal, surface }, {}, false);
        writePath(frame, path, () => value);
        k.commit(c, txn, 0, record);
        return { ok: true };
      },
      () => record,
    );
    const final = k.auditor.record({ kind: 'state', principal, surface, cause: record, data: { ...data, phase: 'result' }, ...(out.ok ? {} : { error: recordable(out.error, taint) }) });
    return out.ok ? { ok: true, record: final || record } : { ok: false, error: out.error, record: final || record };
  }
}
