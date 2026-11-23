/**
 * The single gate for every outside effect: capability operations, capability
 * events, code runs and egress. Each path resolves what is asked for from the
 * contract, asks the grant store, does the work, checks what came back and
 * records the outcome. Nothing a provider or a code runner does can throw
 * past the gate: every failure becomes a `RuntimeError` with a code from the
 * core error list.
 */
import { catalogContext, definitionTypeContext, originOf } from '@openappdefinition/core';
import type { CapabilityEvent, CodeModule, Operation, PatternBudget, TypeContext } from '@openappdefinition/core';
import type { AppRef, AuthorizationResult, GrantStore, Principal } from '@openappdefinition/grants';
import type { Auditor } from './audit.ts';
import { REDACTED } from './audit.ts';
import type { Clock } from './clock.ts';
import { withTimeout } from './clock.ts';
import { RuntimeError } from './errors.ts';
import { WITHHELD } from './steps.ts';
import type { Origin } from './steps.ts';
import { typeProblem, validateFields } from './fields.ts';
import type { AppNode, Binding } from './node.ts';
import type { Place } from './place.ts';
import { textDigest } from './requests.ts';
import { personJson } from './scope.ts';
import type { CodeRunner, HostReferenceContext, Surface } from './types.ts';
import { define, isObject, messageOf, own, toJson } from './util.ts';
import { EffectRecords, ONCE_UNREADABLE } from './once.ts';
import type { EffectCall } from './once.ts';

export { withTimeout };

/** A call refused for want of a grant, which a request might still cover. */
export interface SeekGrant {
  node: AppNode;
  alias: string;
  operation: string;
  scope: string;
  principal: Principal;
  origin: Origin | null;
  cause: string;
  /** Aborted when the session whose handle started the work is ending. */
  stop?: AbortSignal;
}

export interface GateHost {
  readonly app: AppRef;
  readonly grants: GrantStore;
  readonly auditor: Auditor;
  readonly clock: Clock;
  readonly timeoutMs: number;
  readonly codeRunner: CodeRunner | undefined;
  /** Whether the person (or the principal standing in) of a place has an active surface. */
  personActive(placeKey: string): boolean;
  /**
   * A call was refused for want of a grant: issues a request given by use
   * that covers it, or holds the call while the person entitled asks
   * (core section 6, "When a request is asked"). Resolves true when a grant
   * that may cover the call was issued; never rejects.
   */
  seekGrant(seek: SeekGrant): Promise<boolean>;
  /** Whether work at a place, started from `origin`, may go on: its instance runs and its session goes on. */
  workAlive(place: Place, origin: Origin | null): boolean;
  /** Signals aborted when work at a place, started from `origin`, must end: the instance stops or a session ends. */
  stopSignals(place: Place, origin: Origin | null): AbortSignal[];
  /** The instance's records of effects that happen once (core section 8.3). */
  readonly effects: EffectRecords;
  /** Whose share of the instance a principal's work counts against, as the queue counts it. */
  shareOfPrincipal(principal: Principal): string;
}

/** The refusal of work whose session ended or whose instance stopped while it waited. */
export const WORK_ENDED = 'the work was stopped: its session ended or the app stopped while it waited';

export interface CallOptions {
  /** The principal acting (core section 6.4.4): checked by the grant store and seen by the provider. */
  principal: Principal;
  /** Whose values the work reads and writes. */
  place: Place;
  /** The person's surface that started the work, when one did. */
  origin: Origin | null;
  surface: Surface | null;
  cause: string;
  env: Record<string, unknown>;
  /** Record the input as redacted (it may carry sensitive state). */
  redactInput: boolean;
  /** Record the output as redacted. */
  redactOutput?: boolean;
  /** For a sourced entry, its name. */
  source?: string;
  /** The pattern budget of the work making the call. */
  patterns?: PatternBudget;
  /** Aborted when the session whose handle started the work is ending. */
  stop?: AbortSignal;
  /**
   * The step's `once` key (core section 8.3), already checked to be a
   * string of 1 to 200 code points. `tainted` is told when a repeated call
   * returns an output that was computed from sensitive values.
   */
  once?: { key: string; tainted: () => void };
}

function catalogCtx(node: AppNode, b: Binding): TypeContext | undefined {
  return b.catalog === undefined ? undefined : catalogContext(node.model.linked, b.catalog);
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
    const ctx = catalogCtx(node, b);
    if (ctx === undefined) return fail('capability.unavailable', `the catalog of ${alias} is not resolved`);
    let input: Record<string, unknown>;
    try {
      const checked = validateFields(ctx, op.input, toJson(rawInput ?? {}), opts.patterns);
      if (!checked.ok) return fail('capability.failed', `the input of ${ref} does not match the contract: ${checked.message}`);
      input = checked.value;
    } catch (e) {
      if (e instanceof RuntimeError) throw e;
      return fail('capability.failed', `the input of ${ref} is not data: ${messageOf(e)}`);
    }
    const recordedInput = opts.redactInput ? REDACTED : input;
    // An interactive operation is asked of the acting principal's person, on an active surface of theirs.
    if (op.interactive === true && !this.host.personActive(opts.place.key)) {
      return fail('capability.unavailable', `${ref} asks a person for something and needs an open surface of theirs`, { input: recordedInput });
    }
    // An effect that happens once: a record under the call's identity decides whether the provider is called at all.
    let effect: EffectCall | undefined;
    if (opts.once !== undefined) {
      const personal = b.traits.includes('personal');
      const person = personal ? (personJson(opts.principal)?.id ?? null) : null;
      try {
        effect = await this.host.effects.begin({ part: [...node.path], alias, operation: opName, key: opts.once.key, person }, EffectRecords.digestOf(input), this.host.shareOfPrincipal(opts.principal));
      } catch (e) {
        // Whether it was done already cannot be told: nothing is called.
        return fail('capability.failed', e instanceof RuntimeError ? e.message : ONCE_UNREADABLE, { input: recordedInput });
      }
    }
    try {
      return await this.callOnce(node, ref, alias, opName, op, b, ctx, input, recordedInput, base, opts, effect, fail);
    } finally {
      effect?.release();
    }
  }

  private async callOnce(
    node: AppNode,
    ref: string,
    alias: string,
    opName: string,
    op: Operation,
    b: Binding,
    ctx: TypeContext,
    input: Record<string, unknown>,
    recordedInput: unknown,
    base: Record<string, unknown>,
    opts: CallOptions,
    effect: EffectCall | undefined,
    fail: (code: string, message: string, extra?: Record<string, unknown>) => never,
  ): Promise<unknown> {
    if (effect?.lookup.kind === 'mismatch') {
      return fail('capability.onceMismatch', `${ref} was already done under this once key with a different input`, { input: recordedInput });
    }
    const repeat = effect?.lookup.kind === 'repeat' ? effect.lookup : undefined;
    const authorize = (): AuthorizationResult =>
      repeat !== undefined
        ? // A repeat still needs a grant that covers it, and does not count against its rate: the store's
          // unmetered check, with the same candidates and conditions as an operation's (the operation's name
          // stands for the event's).
          this.host.grants.authorizeEvent({
            app: this.host.app,
            principal: opts.principal,
            capability: alias,
            event: opName,
            scope: op.scope,
            payload: input,
            env: opts.env,
            part: node.path,
            contract: b.contractId,
          })
        : this.host.grants.authorizeOperation({
        app: this.host.app,
        principal: opts.principal,
        capability: alias,
        operation: opName,
        scope: op.scope,
        input,
        env: opts.env,
        part: node.path,
        contract: b.contractId,
        ...(opts.cause === '' ? {} : { cause: opts.cause }),
      });
    let auth = authorize();
    // No grant covers the call: a request given by use is issued, or the person entitled is asked while the call waits.
    if (!auth.allowed && auth.code !== 'grant.rateLimited') {
      const issued = await this.host.seekGrant({ node, alias, operation: opName, scope: op.scope, principal: opts.principal, origin: opts.origin, cause: opts.cause, ...(opts.stop === undefined ? {} : { stop: opts.stop }) });
      // Nothing is called once the session that started the work ended, or the instance stopped, during the wait.
      if (!this.host.workAlive(opts.place, opts.origin)) return fail('action.failed', WORK_ENDED, { input: recordedInput });
      if (issued) auth = authorize();
    }
    // The message never names a grant; the record keeps the id of the grant that came closest.
    if (!auth.allowed) {
      const reason = repeat !== undefined ? `no permission this app holds covers ${ref}` : auth.reason;
      return fail(auth.code, reason, { input: recordedInput, ...(auth.grantId === undefined ? {} : { grant: auth.grantId }) });
    }
    base['grant'] = auth.grant.id;
    base['provider'] = b.provider?.id ?? null;
    if (repeat !== undefined) {
      // The recorded output, recorded in the audit log as repeated; protected as the original was.
      if (repeat.tainted) opts.once?.tainted();
      this.host.auditor.record({
        kind: 'operation',
        principal: opts.principal,
        surface: opts.surface,
        cause: opts.cause,
        data: { ...base, input: recordedInput, repeated: true, ...(repeat.tainted || opts.redactOutput === true ? { output: REDACTED } : {}) },
      });
      return repeat.output;
    }
    // A full table of records younger than 30 days fails the call before the provider is called.
    if (effect !== undefined && !(await effect.room())) {
      return fail('capability.failed', `${ref} cannot be done once more: this app keeps as many records of such effects as it may`, { input: recordedInput });
    }
    if (!this.host.workAlive(opts.place, opts.origin)) return fail('action.failed', WORK_ENDED, { input: recordedInput });
    const controller = new AbortController();
    const instance = b.instance!;
    const person = personJson(opts.principal);
    const callCtx = { principal: opts.principal, person, signal: controller.signal, ...(opts.once === undefined ? {} : { once: opts.once.key }) };
    // The provider's answer, as data that matches the contract, within the call's time limit.
    const answer = async (work: Promise<unknown>): Promise<unknown> => {
      let raw: unknown;
      try {
        raw = await withTimeout(this.host.clock, this.host.timeoutMs, work, () => {
          controller.abort(new RuntimeError('capability.failed', 'the call timed out'));
          return new RuntimeError('capability.failed', `${ref} did not answer within ${this.host.timeoutMs} ms`);
        });
      } catch (e) {
        throw new RuntimeError('capability.failed', e instanceof RuntimeError ? e.message : `${ref} failed: ${messageOf(e)}`);
      }
      let output: unknown;
      try {
        output = raw === undefined ? null : toJson(raw);
      } catch (e) {
        throw new RuntimeError('capability.failed', `${ref} returned something that is not data: ${messageOf(e)}`);
      }
      if (op.output !== undefined) {
        const problem = typeProblem(ctx, op.output, output, opts.patterns);
        if (problem !== undefined) throw new RuntimeError('capability.failed', `${ref} returned a value that does not match the contract (${problem})`);
      }
      return output;
    };
    const stops = [...this.host.stopSignals(opts.place, opts.origin), ...(opts.stop === undefined ? [] : [opts.stop])];
    let stop!: () => void;
    let output: unknown;
    if (effect !== undefined) {
      // Under `once`, the provider's outcome is followed to its end whatever becomes of the work that made the call
      // (its session ends, the instance stops or is replaced): the identity stays in progress until the provider
      // settles or the time limit passes, and a success is recorded whenever it arrives. Only the step is abandoned.
      const tainted = opts.redactInput || opts.redactOutput === true;
      const followed = answer(Promise.resolve().then(() => instance.call(opName, input, callCtx))).then(async (out) => {
        await effect.record(out, tainted);
        return out;
      });
      effect.follow(followed);
      const ended = new Promise<never>((_, reject) => {
        stop = () => reject(new RuntimeError('action.failed', WORK_ENDED));
      });
      for (const sig of stops) {
        if (sig.aborted) stop();
        else sig.addEventListener('abort', stop, { once: true });
      }
      try {
        output = await Promise.race([followed, ended]);
      } catch (e) {
        const code = e instanceof RuntimeError && e.code === 'action.failed' ? 'action.failed' : 'capability.failed';
        return fail(code, e instanceof RuntimeError ? e.message : `${ref} failed: ${messageOf(e)}`, { input: recordedInput });
      } finally {
        for (const sig of stops) sig.removeEventListener('abort', stop);
      }
    } else {
      this.inFlight.add(controller);
      stop = (): void => controller.abort(new RuntimeError('action.failed', WORK_ENDED));
      for (const sig of stops) {
        if (sig.aborted) stop();
        else sig.addEventListener('abort', stop, { once: true });
      }
      try {
        const called = Promise.resolve().then(() => instance.call(opName, input, callCtx));
        // An abort (dispose) ends the wait even when the provider ignores its signal.
        const aborted = new Promise<never>((_, reject) => {
          controller.signal.addEventListener('abort', () => reject(new RuntimeError('capability.failed', `${ref} was cancelled: ${messageOf(controller.signal.reason)}`)), { once: true });
        });
        output = await answer(Promise.race([called, aborted]));
      } catch (e) {
        return fail('capability.failed', e instanceof RuntimeError ? e.message : `${ref} failed: ${messageOf(e)}`, { input: recordedInput });
      } finally {
        this.inFlight.delete(controller);
        for (const sig of stops) sig.removeEventListener('abort', stop);
      }
    }
    // An answer that arrives after the work ended is not used.
    if (!this.host.workAlive(opts.place, opts.origin)) return fail('action.failed', WORK_ENDED, { input: recordedInput });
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
   * `principal` is who the event is delivered for: the person it concerns
   * on a personal capability, otherwise the app acting for a place, or null.
   */
  admitEvent(node: AppNode, alias: string, eventName: string, rawPayload: unknown, principal: Principal | null, env: Record<string, unknown>, patterns?: PatternBudget): { payload: unknown; record: string } | undefined {
    const b = node.bindings.get(alias);
    const data: Record<string, unknown> = { capability: alias, event: eventName, part: node.path };
    if (b === undefined || b.contract === undefined || b.catalog === undefined) return undefined;
    const ev = own(own(b.contract.interface, 'events'), eventName) as CapabilityEvent | undefined;
    if (!isObject(ev)) return undefined;
    data['scope'] = ev.scope;
    data['contract'] = b.contractId;
    let payload: Record<string, unknown>;
    try {
      const checked = validateFields(catalogContext(node.model.linked, b.catalog), ev.payload, toJson(rawPayload ?? {}), patterns);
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
    const auth = this.host.grants.authorizeEvent({ app: this.host.app, principal, capability: alias, event: eventName, scope: ev.scope, payload, env, part: node.path, contract: b.contractId });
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
  async runCode(node: AppNode, name: string, rawInput: unknown, opts: { principal: Principal; place: Place; origin: Origin | null; surface: Surface | null; cause: string; redact?: boolean; patterns?: PatternBudget }): Promise<unknown> {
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
    // The text about to run is checked against the text the grant was issued for (core section 6, rule 2).
    const auth = this.host.grants.authorizeCode({ app: this.host.app, module: name, digest: textDigest(source), part: node.path, ...(opts.cause === '' ? {} : { cause: opts.cause }) });
    if (!auth.allowed) {
      if (auth.grantId !== undefined) data['grant'] = auth.grantId;
      return fail(auth.code, auth.reason);
    }
    data['grant'] = auth.grant.id;
    const tctx = definitionTypeContext(node.model.linked);
    let input: Record<string, unknown>;
    try {
      const checked = validateFields(tctx, mod.input, toJson(rawInput ?? {}), opts.patterns);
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
    if (!this.host.workAlive(opts.place, opts.origin)) return fail('action.failed', WORK_ENDED);
    let output: unknown;
    try {
      output = raw === undefined ? null : toJson(raw);
    } catch (e) {
      return fail('code.failed', `${name} returned something that is not data: ${messageOf(e)}`);
    }
    if (mod.output !== undefined) {
      const problem = typeProblem(tctx, mod.output, output, opts.patterns);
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
    // The read operations of this node's egress capabilities, with their scopes, are what may permit a fetch.
    const reads: { operation: string; scope: string }[] = [];
    const seen = new Set<string>();
    for (const b of node.bindings.values()) {
      if (!b.traits.includes('egress') || b.contract === undefined) continue;
      for (const [operation, op] of Object.entries(b.contract.interface.operations ?? {})) {
        const k = `${operation}\u0000${op.scope}`;
        if (op.effect !== 'read' || seen.has(k)) continue;
        seen.add(k);
        reads.push({ operation, scope: op.scope });
      }
    }
    if (reads.length === 0) return refuse('no capability of this app permits fetching remote content');
    const r = this.host.grants.authorizeEgress({ app: this.host.app, principal, origin, path, ...(query === undefined ? {} : { query }), env, reads, part: node.path });
    if (r.allowed) {
      data['grant'] = r.grant.id;
      const record = this.host.auditor.record({ kind: 'egress', principal, data });
      return { allowed: true, record };
    }
    return refuse(r.reason);
  }
}
