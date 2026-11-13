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
import { execSteps, recordable, runAction, writePath } from './steps.ts';
import type { Caller, Taint } from './steps.ts';
import { REDACTED } from './audit.ts';
import type {
  ActionResult,
  App,
  DispatchContext,
  EvalScope,
  InvokeContext,
  ResolutionReport,
  Snapshot,
  Surface,
} from './types.ts';
import { define, isObject, messageOf, own } from './util.ts';

const SURFACES: Surface[] = ['visual', 'voice', 'agent'];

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

  constructor(kernel: Kernel, node: AppNode, report: ResolutionReport, served: Surface[]) {
    this.k = kernel;
    this.node = node;
    this.ref = Object.freeze({ ...kernel.app });
    this.path = [...node.path];
    this.definition = node.model.definition;
    this.linked = node.model.linked;
    this.report = report;
    this.served = served;
    const parts: Record<string, App> = {};
    for (const [name, child] of node.children) define(parts, name, new AppImpl(kernel, child, report, served));
    this.parts = Object.freeze(parts);
  }

  // Lifecycle

  async open(surface: Surface): Promise<void> {
    // A surface this host does not serve is never active. A host may open a served surface for an
    // app that declares none, which is how a headless app is run while someone uses it.
    if (!SURFACES.includes(surface) || this.k.disposed || !this.served.includes(surface)) return;
    const k = this.k;
    const wasClosed = k.open.size === 0;
    k.open.add(surface);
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
    if (k.open.size > 0) return;
    const rec = k.auditor.record({ kind: 'lifecycle', principal: k.principal, surface, cause: k.loadRecord, data: { event: 'close' } });
    const done = k.fireLifecycle('close', rec);
    k.timers.resync();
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
    const entry = this.node.model.entries.get(resource);
    if (entry === undefined) return refuse('action.forbidden', `there is no resource ${resource}`);
    if (this.node.path.length > 0) {
      if (!this.node.model.exportedState.includes(resource)) return refuse('action.forbidden', `${resource} is not exported by ${this.node.label}`);
      if (!this.k.holdsAccess(principal, true)) return refuse('grant.denied', 'reading a part directly needs full access to the app');
    } else {
      if (principal.kind === 'agent') {
        const agent = this.definition.surfaces?.agent;
        if (agent === undefined || !this.served.includes('agent')) return refuse('action.forbidden', 'the app has no agent surface');
        const include = agent.resources?.include;
        const exclude = agent.resources?.exclude ?? [];
        if (include !== undefined ? !include.includes(resource) : entry.sensitive || exclude.includes(resource)) {
          return refuse('action.forbidden', `${resource} is not a resource of the agent surface`);
        }
      }
      const auth = this.k.grants.authorizeResource({ app: this.k.app, principal, resource });
      if (!auth.allowed) return refuse(auth.code, auth.reason);
    }
    return { ok: true, value: own(this.node.committed.values, resource) ?? null };
  }

  private scopeFor(scope: EvalScope | undefined, withEvent: boolean): Record<string, unknown> {
    const p = scope?.principal === undefined ? undefined : normalizePrincipal(scope.principal);
    const parts: Parameters<typeof buildScope>[2] = { env: this.k.env, user: p === undefined ? this.k.user : principalJson(this.withRoles(p)) };
    if (isObject(scope?.locals)) parts.locals = scope.locals;
    if (scope?.view !== undefined || this.definition.surfaces?.visual !== undefined) parts.view = scope?.view ?? {};
    if (withEvent || scope?.event !== undefined) parts.event = scope?.event ?? null;
    return buildScope(this.k.view([]), this.node, parts, this.k.capabilities(this.node));
  }

  evaluate(value: unknown, scope?: EvalScope): unknown {
    try {
      return evalValue(this.node, value, this.scopeFor(scope, false));
    } catch (e) {
      this.k.diag(this.node, `a value could not be evaluated: ${messageOf(e)}`, toAppError(e, 'expression.error').code);
      return null;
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

  async invoke(action: string, input: unknown, ctx: InvokeContext): Promise<ActionResult> {
    const k = this.k;
    const p = normalizePrincipal(ctx?.principal);
    const surface: Surface | null = SURFACES.includes(ctx?.surface as Surface) ? (ctx.surface as Surface) : null;
    if (p === undefined) {
      const record = k.auditor.record({ kind: 'action', surface, data: { action: String(action), part: this.path }, error: { code: 'action.forbidden', message: 'the caller must have an id and a kind' } });
      return { ok: false, error: { code: 'action.forbidden', message: 'the caller must have an id and a kind' }, record };
    }
    const principal = this.withRoles(p);
    const exposed = typeof action === 'string' ? this.exposure(action, surface) : 'the action must be a name';
    if (exposed !== undefined) {
      const error = { code: 'action.forbidden', message: exposed };
      const record = k.auditor.record({ kind: 'action', principal, surface, data: { action: String(action), part: this.path }, error });
      return { ok: false, error, record };
    }
    const caller: Caller = { principal, surface, ...(typeof ctx.confirm === 'function' ? { confirm: ctx.confirm } : {}) };
    let record = '';
    const taint: Taint = { on: false };
    const out = await k.serial(
      async (c) => {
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
          onRecord: (id) => {
            record = id;
          },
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
