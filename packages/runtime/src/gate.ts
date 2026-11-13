/**
 * The single gate for every outside effect: capability operations, capability
 * events, code runs and egress. Each path resolves what is asked for from the
 * contract, asks the grant store, does the work, checks what came back and
 * records the outcome. Nothing a provider or a code runner does can throw
 * past the gate: every failure becomes a `RuntimeError` with a code from the
 * core error list.
 */
import { catalogTypeContext, definitionTypeContext, originOf } from '@openappdefinition/core';
import type { CapabilityEvent, CodeModule, Operation } from '@openappdefinition/core';
import type { AppRef, GrantStore, Principal } from '@openappdefinition/grants';
import type { Auditor } from './audit.ts';
import { REDACTED } from './audit.ts';
import type { Clock } from './clock.ts';
import { withTimeout } from './clock.ts';
import { RuntimeError } from './errors.ts';
import { WITHHELD } from './steps.ts';
import { typeProblem, validateFields } from './fields.ts';
import type { AppNode, Binding } from './node.ts';
import type { CodeRunner, HostReferenceContext, Surface } from './types.ts';
import { define, isObject, messageOf, own, toJson } from './util.ts';

export { withTimeout };

export interface GateHost {
  readonly app: AppRef;
  readonly grants: GrantStore;
  readonly auditor: Auditor;
  readonly clock: Clock;
  readonly timeoutMs: number;
  readonly codeRunner: CodeRunner | undefined;
  anySurfaceOpen(): boolean;
}

export interface CallOptions {
  /** The principal the provider sees: the acting user, or the app acting for the user. */
  principal: Principal;
  surface: Surface | null;
  cause: string;
  env: Record<string, unknown>;
  /** Record the input as redacted (it may carry sensitive state). */
  redactInput: boolean;
  /** Record the output as redacted. */
  redactOutput?: boolean;
  /** For a sourced entry, its name. */
  source?: string;
}

function catalogCtx(b: Binding): ReturnType<typeof catalogTypeContext> | undefined {
  return b.catalog === undefined ? undefined : catalogTypeContext(b.catalog);
}

export class Gate {
  private readonly host: GateHost;
  /** Provider calls in flight, aborted when the app is disposed. */
  private readonly inFlight = new Set<AbortController>();

  /** Aborts every provider call in flight. */
  abortAll(reason: string): void {
    for (const c of [...this.inFlight]) {
      try {
        c.abort(new RuntimeError('capability.failed', reason));
      } catch {
        // A listener that throws while aborting does not stop the others.
      }
    }
    this.inFlight.clear();
  }

  constructor(host: GateHost) {
    this.host = host;
  }

  /** Runs `alias.operation` for a node. Resolves with the validated output. */
  async call(node: AppNode, ref: string, rawInput: unknown, opts: CallOptions): Promise<unknown> {
    const [alias = '', opName = ''] = ref.split('.');
    const base: Record<string, unknown> = { capability: alias, operation: opName, part: node.path };
    if (opts.source !== undefined) base['source'] = opts.source;
    const fail = (code: string, message: string, extra: Record<string, unknown> = {}): never => {
      this.host.auditor.record({
        kind: 'operation',
        principal: opts.principal,
        surface: opts.surface,
        cause: opts.cause,
        data: { ...base, ...extra },
        error: { code, message: opts.redactInput ? WITHHELD : message },
      });
      throw new RuntimeError(code, message);
    };
    const b = node.bindings.get(alias);
    if (b === undefined || !b.available || b.instance === undefined || b.contract === undefined) {
      return fail('capability.unavailable', `the capability ${alias} is not available${b?.note === undefined ? '' : `: ${b.note}`}`);
    }
    const op = own(own(b.contract.interface, 'operations'), opName) as Operation | undefined;
    if (!isObject(op)) return fail('capability.unavailable', `the contract of ${alias} has no operation ${opName}`);
    base['contract'] = b.contractId;
    base['scope'] = op.scope;
    const ctx = catalogCtx(b);
    if (ctx === undefined) return fail('capability.unavailable', `the catalog of ${alias} is not resolved`);
    let input: Record<string, unknown>;
    try {
      const checked = validateFields(ctx, op.input, toJson(rawInput ?? {}));
      if (!checked.ok) return fail('capability.failed', `the input of ${ref} does not match the contract: ${checked.message}`);
      input = checked.value;
    } catch (e) {
      if (e instanceof RuntimeError) throw e;
      return fail('capability.failed', `the input of ${ref} is not data: ${messageOf(e)}`);
    }
    const recordedInput = opts.redactInput ? REDACTED : input;
    if (op.interactive === true && !this.host.anySurfaceOpen()) {
      return fail('capability.unavailable', `${ref} asks a person for something and needs an open surface`, { input: recordedInput });
    }
    const auth = this.host.grants.authorizeOperation({
      app: this.host.app,
      capability: alias,
      scope: op.scope,
      input,
      env: opts.env,
      part: node.path,
      contract: b.contractId,
      ...(opts.cause === '' ? {} : { cause: opts.cause }),
    });
    // The message never names a grant; the record keeps the id of the grant that came closest.
    if (!auth.allowed) return fail(auth.code, auth.reason, { input: recordedInput, ...(auth.grantId === undefined ? {} : { grant: auth.grantId }) });
    base['grant'] = auth.grant.id;
    base['provider'] = b.provider?.id ?? null;
    let raw: unknown;
    const controller = new AbortController();
    this.inFlight.add(controller);
    try {
      const instance = b.instance;
      const called = Promise.resolve().then(() => instance.call(opName, input, { principal: opts.principal, signal: controller.signal }));
      // An abort (dispose) ends the wait even when the provider ignores its signal.
      const aborted = new Promise<never>((_, reject) => {
        controller.signal.addEventListener('abort', () => reject(new RuntimeError('capability.failed', `${ref} was cancelled: ${messageOf(controller.signal.reason)}`)), { once: true });
      });
      const work = Promise.race([called, aborted]);
      raw = await withTimeout(this.host.clock, this.host.timeoutMs, work, () => {
        controller.abort(new RuntimeError('capability.failed', 'the call timed out'));
        return new RuntimeError('capability.failed', `${ref} did not answer within ${this.host.timeoutMs} ms`);
      });
    } catch (e) {
      return fail('capability.failed', e instanceof RuntimeError ? e.message : `${ref} failed: ${messageOf(e)}`, { input: recordedInput });
    } finally {
      this.inFlight.delete(controller);
    }
    let output: unknown;
    try {
      output = raw === undefined ? null : toJson(raw);
    } catch (e) {
      return fail('capability.failed', `${ref} returned something that is not data: ${messageOf(e)}`, { input: recordedInput });
    }
    if (op.output !== undefined) {
      const problem = typeProblem(ctx, op.output, output);
      if (problem !== undefined) return fail('capability.failed', `${ref} returned a value that does not match the contract (${problem})`, { input: recordedInput });
    }
    this.host.auditor.record({
      kind: 'operation',
      principal: opts.principal,
      surface: opts.surface,
      cause: opts.cause,
      data: { ...base, input: recordedInput, ...(opts.redactOutput === true ? { output: REDACTED } : {}) },
    });
    return output;
  }

  /** Subscriptions whose events were withheld for lack of any covering grant, already recorded once. */
  private readonly uncoveredRecorded = new Set<string>();

  /**
   * Checks a capability event before delivery (core section 6, rule 1).
   * Returns the validated payload and the record of the delivery, or
   * undefined when the event must not be delivered: the payload does not
   * match the contract, no valid grant covers the event's scope, or a
   * grant condition is not true for the payload. A withheld event is the
   * host filtering, so a condition that is not true leaves no record, and a
   * missing grant is recorded at most once per subscription until an event
   * is delivered again. Delivery does not count against a grant's rate.
   */
  admitEvent(node: AppNode, alias: string, eventName: string, rawPayload: unknown, principal: Principal, env: Record<string, unknown>): { payload: unknown; record: string } | undefined {
    const b = node.bindings.get(alias);
    const data: Record<string, unknown> = { capability: alias, event: eventName, part: node.path };
    if (b === undefined || b.contract === undefined || b.catalog === undefined) return undefined;
    const ev = own(own(b.contract.interface, 'events'), eventName) as CapabilityEvent | undefined;
    if (!isObject(ev)) return undefined;
    data['scope'] = ev.scope;
    data['contract'] = b.contractId;
    let payload: Record<string, unknown>;
    try {
      const checked = validateFields(catalogTypeContext(b.catalog), ev.payload, toJson(rawPayload ?? {}));
      if (!checked.ok) {
        this.host.auditor.record({ kind: 'operation', principal, data, error: { code: 'capability.failed', message: `the payload of ${alias}.${eventName} does not match the contract: ${checked.message}` } });
        return undefined;
      }
      payload = checked.value;
    } catch (e) {
      this.host.auditor.record({ kind: 'operation', principal, data, error: { code: 'capability.failed', message: `the payload of ${alias}.${eventName} is not data: ${messageOf(e)}` } });
      return undefined;
    }
    const subscription = `${node.path.join('.')}|${alias}.${eventName}`;
    const auth = this.host.grants.authorizeEvent({ app: this.host.app, capability: alias, scope: ev.scope, payload, env, part: node.path, contract: b.contractId });
    if (!auth.allowed) {
      // Only to choose whether to record: a refusal with no covering grant at all is worth one record;
      // a condition that is not true for this payload is ordinary filtering.
      const covered = this.host.grants
        .list({ kind: 'capability', app: this.host.app, capability: alias, part: node.path, valid: true })
        .some((g) => g.contract === b.contractId && (g.scopes ?? []).includes(ev.scope));
      if (!covered && !this.uncoveredRecorded.has(subscription)) {
        this.uncoveredRecorded.add(subscription);
        this.host.auditor.record({ kind: 'operation', principal, data, error: { code: auth.code, message: `${alias}.${eventName} events are not delivered: ${auth.reason}` } });
      }
      return undefined;
    }
    this.uncoveredRecorded.delete(subscription);
    data['grant'] = auth.grant.id;
    const record = this.host.auditor.record({ kind: 'operation', principal, data });
    return { payload, record };
  }

  /** Runs a code module of a node. Resolves with the validated output. */
  async runCode(node: AppNode, name: string, rawInput: unknown, opts: { principal: Principal; surface: Surface | null; cause: string; redact?: boolean }): Promise<unknown> {
    const data: Record<string, unknown> = { module: name, part: node.path };
    const fail = (code: string, message: string): never => {
      this.host.auditor.record({ kind: 'code', principal: opts.principal, surface: opts.surface, cause: opts.cause, data, error: { code, message: opts.redact === true ? WITHHELD : message } });
      throw new RuntimeError(code, message);
    };
    const mod = own(node.model.definition.code, name) as CodeModule | undefined;
    if (!isObject(mod)) return fail('code.unsupported', `no code module ${name}`);
    const issue = node.codeIssues.get(name);
    if (issue !== undefined) return fail(issue.code, issue.message);
    const runner = this.host.codeRunner;
    const source = own(mod, 'source');
    if (runner === undefined || typeof source !== 'string') return fail('code.unsupported', `this host cannot run the code module ${name}`);
    const auth = this.host.grants.authorizeCode({ app: this.host.app, module: name, part: node.path, ...(opts.cause === '' ? {} : { cause: opts.cause }) });
    if (!auth.allowed) {
      if (auth.grantId !== undefined) data['grant'] = auth.grantId;
      return fail(auth.code, auth.reason);
    }
    data['grant'] = auth.grant.id;
    const tctx = definitionTypeContext(node.model.linked);
    let input: Record<string, unknown>;
    try {
      const checked = validateFields(tctx, mod.input, toJson(rawInput ?? {}));
      if (!checked.ok) return fail('code.failed', `the input of ${name} does not match its declaration: ${checked.message}`);
      input = checked.value;
    } catch (e) {
      if (e instanceof RuntimeError) throw e;
      return fail('code.failed', `the input of ${name} is not data: ${messageOf(e)}`);
    }
    const limits = { timeMs: mod.limits?.timeMs ?? 100, memoryMb: mod.limits?.memoryMb ?? 32 };
    let raw: unknown;
    try {
      const work = Promise.resolve().then(() => runner.run({ runtime: 'js', source }, input, limits));
      raw = await withTimeout(this.host.clock, limits.timeMs + 1000, work, () => new RuntimeError('code.limit', `${name} ran longer than ${limits.timeMs} ms`));
    } catch (e) {
      const code = own(e, 'code');
      const known = code === 'code.limit' || code === 'code.failed' || code === 'code.unsupported' ? code : 'code.failed';
      const detail = own(e, 'detail');
      return fail(known, `${name}: ${messageOf(e)}${typeof detail === 'string' ? ` (${detail})` : ''}`);
    }
    let output: unknown;
    try {
      output = raw === undefined ? null : toJson(raw);
    } catch (e) {
      return fail('code.failed', `${name} returned something that is not data: ${messageOf(e)}`);
    }
    if (mod.output !== undefined) {
      const problem = typeProblem(tctx, mod.output, output);
      if (problem !== undefined) return fail('code.failed', `${name} returned a value that does not match its declared output (${problem})`);
    }
    this.host.auditor.record({ kind: 'code', principal: opts.principal, surface: opts.surface, cause: opts.cause, data });
    return output;
  }

  /**
   * Core section 6.3: may the host load this value of a `remote` prop? An
   * absolute http or https URL is a remote address and needs a grant on an
   * egress capability whose origin matches. Any other value must be a
   * reference the host itself issued to this app (`isHostReference`, told
   * the app and the part path whose view loads the value); loading that is
   * not egress. Everything else is refused with `egress.denied`.
   */
  egress(
    node: AppNode,
    url: string,
    env: Record<string, unknown>,
    principal: Principal | null,
    isHostReference: (value: string, ctx: HostReferenceContext) => boolean,
  ): { allowed: boolean; code?: string; record: string } {
    const data: Record<string, unknown> = { url: typeof url === 'string' ? url.slice(0, 2048) : null, part: node.path };
    const refuse = (message: string): { allowed: false; code: string; record: string } => {
      const record = this.host.auditor.record({ kind: 'egress', principal, data, error: { code: 'egress.denied', message } });
      return { allowed: false, code: 'egress.denied', record };
    };
    if (typeof url !== 'string') return refuse('the value is not a string');
    const origin = /^https?:\/\//i.test(url) ? originOf(url) : undefined;
    if (origin === undefined) {
      let issued = false;
      try {
        issued = isHostReference(url, { app: { id: this.host.app.id, instance: this.host.app.instance }, part: [...node.path] }) === true;
      } catch {
        issued = false;
      }
      if (issued) {
        // Content the host already holds is not egress; the decision is still recorded.
        const record = this.host.auditor.record({ kind: 'egress', principal, data: { ...data, hostReference: true } });
        return { allowed: true, record };
      }
      return refuse('the value is neither an http or https address nor a reference this host issued');
    }
    let path = '/';
    let query: Record<string, string> | undefined;
    try {
      const u = new URL(url);
      path = u.pathname === '' ? '/' : u.pathname;
      const q: Record<string, string> = {};
      let any = false;
      u.searchParams.forEach((v, k) => {
        define(q, k, v);
        any = true;
      });
      if (any) query = q;
    } catch {
      return refuse('the address cannot be parsed');
    }
    data['origin'] = origin;
    // The read scopes of this node's egress capabilities are the scopes that permit a fetch.
    const scopes = new Set<string>();
    for (const b of node.bindings.values()) {
      if (!b.traits.includes('egress') || b.contract === undefined) continue;
      for (const op of Object.values(b.contract.interface.operations ?? {})) if (op.effect === 'read') scopes.add(op.scope);
    }
    if (scopes.size === 0) return refuse('no capability of this app permits fetching remote content');
    let last: { code: string; reason: string } | undefined;
    for (const scope of scopes) {
      const r = this.host.grants.authorizeEgress({ app: this.host.app, origin, path, ...(query === undefined ? {} : { query }), env, scope, part: node.path });
      if (r.allowed) {
        data['grant'] = r.grant.id;
        const record = this.host.auditor.record({ kind: 'egress', principal, data });
        return { allowed: true, record };
      }
      last = { code: r.code, reason: r.reason };
    }
    return refuse(last?.reason ?? 'no grant permits this request');
  }
}
