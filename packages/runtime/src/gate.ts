/**
 * The single gate for every outside effect: capability operations, capability
 * events, code runs and egress. Each path resolves what is asked for from the
 * contract, asks the grant store, does the work, checks what came back and
 * records the outcome. Nothing a provider or a code runner does can throw
 * past the gate: every failure becomes a `RuntimeError` with a code from the
 * core error list.
 */
import { catalogContext, definitionTypeContext, looksLikeAssetRef, originOf, parseAssetRef } from '@openappdefinition/core';
import type { CapabilityEvent, CodeModule, Operation, PatternBudget, TypeContext } from '@openappdefinition/core';
import type { AppRef, AuthorizationResult, GrantStore, OperationCheck, Principal } from '@openappdefinition/grants';
import type { Auditor } from './audit.ts';
import { REDACTED } from './audit.ts';
import { CLEAN_FIELDS, fieldLabel, isClean, labelledInput } from './labels.ts';
import type { Fields } from './labels.ts';
import type { Clock } from './clock.ts';
import { withTimeout } from './clock.ts';
import { RatePutOff, RuntimeError } from './errors.ts';
import { addDuration, msFromIso } from './time.ts';
import { WITHHELD } from './steps.ts';
import type { Origin, Suspend } from './steps.ts';
import { typeProblem, validateFields } from './fields.ts';
import type { AppNode, Binding } from './node.ts';
import type { Place } from './place.ts';
import { textDigest } from './requests.ts';
import { personJson } from './scope.ts';
import { MAX_ABOUT_BYTES } from './types.ts';
import type { CodeRunner, EventContext, HostReferenceContext, ProviderInstance, Surface } from './types.ts';
import { DEFAULT_COPY_LIMITS, define, isObject, messageOf, own, toJson } from './util.ts';
import { EffectRecords, ONCE_UNREADABLE } from './once.ts';
import type { EffectCall } from './once.ts';

/** The most memory a code module may be given, whatever its `limits` ask (core section 11: a host MAY cap them). */
export const MAX_CODE_MEMORY_MB = 256;

export { withTimeout };

/** The longest a call of an interactive operation waits by default, in ms (`HostConfig.interactiveTimeoutMs`). */
export const DEFAULT_INTERACTIVE_TIMEOUT_MS = 600_000;

/** A call refused for want of a grant, which a request might still cover. */
export interface SeekGrant {
  node: AppNode;
  alias: string;
  operation: string;
  scope: string;
  principal: Principal;
  /** The session whose own act started the cascade the call runs in, when one did (`UnitState.starter`). */
  starter: Origin | null;
  cause: string;
  /** Aborted when the session whose handle started the work is ending. */
  stop?: AbortSignal;
  /** The wait for an answer ends after this many ms even though the question stays open: the call holds the instance. */
  holdMs?: number;
  /** Puts the questions while the work holds nothing: the work may wait on a person (`mayWait`). */
  suspend?: Suspend;
}

export interface GateHost {
  readonly app: AppRef;
  readonly grants: GrantStore;
  readonly auditor: Auditor;
  readonly clock: Clock;
  /** The time limit of a provider call (`HostConfig.callTimeoutMs`). */
  readonly timeoutMs: number;
  /** The time limit of a call of an interactive operation, which waits on the person (`HostConfig.interactiveTimeoutMs`). */
  readonly interactiveTimeoutMs: number;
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
  /**
   * A code module was refused for want of a grant: issues its request again
   * without asking when it is contained and neither held nor declined.
   * Returns true when a grant was issued; never throws.
   */
  seekCode(node: AppNode, module: string, cause: string): boolean;
  /** Whether work at a place, started from `origin`, may go on: its instance runs and its session goes on. */
  workAlive(place: Place, origin: Origin | null): boolean;
  /** Signals aborted when work at a place, started from `origin`, must end: the instance stops or a session ends. */
  stopSignals(place: Place, origin: Origin | null): AbortSignal[];
  /** The instance's records of effects that happen once (core section 8.3). */
  readonly effects: EffectRecords;
  /** Aborted when the instance stops: a call under `once` stops saving its claim again. */
  readonly stopped: AbortController;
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
  /**
   * The session whose own act started the cascade the call runs in, when
   * one did: who may be asked for an unanswered request that would cover
   * the call. Nothing else follows from it.
   */
  starter?: Origin | null;
  surface: Surface | null;
  cause: string;
  env: Record<string, unknown>;
  /** What each field of the input was computed from that is sensitive: such a field is recorded redacted, and an error message withheld. */
  inputLabels: Fields;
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
  /**
   * A call the grant's `rate` does not allow now is put off rather than
   * failed (a read of a sourced entry): it throws `RatePutOff` and records
   * nothing, since nothing was done.
   */
  putOffRate?: boolean;
  /** Where the call stands in its cascade: how many levels below the work that started it, and that work's record. Level 0 when absent. */
  chain?: { level: number; root: string };
  /**
   * The call is made by work that holds the instance. Such work never waits
   * on a person: an `interactive` operation fails with
   * `capability.unavailable`, and the answer to a request asked at the call
   * is waited for no longer than the limit of a call (`timeoutMs`); the
   * question stays open, and its answer serves the next try.
   */
  held?: boolean;
  /**
   * The work may wait on a person now (`mayWait`): a request asked at the
   * call is asked while the work holds nothing, and the work continues with
   * the answer.
   */
  suspend?: Suspend;
}

/** Where a call in flight stands in its cascade. */
export interface CallChain {
  level: number;
  root: string;
}

/**
 * `CallContext.about`: whom the work of a call belongs to (the person, or
 * the principal acting for no person that stands in a person's place), the
 * part path of the definition whose steps made it and, when given, where
 * the call stands in its cascade. Names are left out when they would take
 * it over `MAX_ABOUT_BYTES`.
 */
export function aboutOf(node: AppNode, place: Place, cascade?: EventContext['cascade']): EventContext {
  const make = (named: boolean): EventContext => {
    const name = named ? { name: place.name } : {};
    const at = cascade === undefined ? {} : { cascade: { ...cascade } };
    return place.isPerson
      ? { person: { id: place.owner.id, ...name }, from: [...node.path], ...at }
      : { standIn: { id: place.owner.id, kind: place.owner.kind, ...name }, from: [...node.path], ...at };
  };
  const full = make(true);
  return new TextEncoder().encode(JSON.stringify(full)).length <= MAX_ABOUT_BYTES ? full : make(false);
}

/** The code a failed provider call ends with: the work ended, the provider said it is unavailable here, or it failed. */
function carried(e: unknown): string {
  return e instanceof RuntimeError && (e.code === 'action.failed' || e.code === 'capability.unavailable') ? e.code : 'capability.failed';
}

function catalogCtx(node: AppNode, b: Binding): TypeContext | undefined {
  return b.catalog === undefined ? undefined : catalogContext(node.model.linked, b.catalog);
}

/** A call under `once` whose claim on its identity was taken over before its provider was called. */
class ClaimLost extends Error {}

/** Most times one call under `once` loses its claim before the provider is called and looks again, before it fails closed. */
const MAX_CLAIM_LOSSES = 4;

export class Gate {
  private readonly host: GateHost;
  /** Provider calls in flight, aborted when the app is disposed. */
  private readonly inFlight = new Set<AbortController>();
  /** Where each provider call in flight stands in its cascade, by the connection it was made on, until the runtime stops waiting for it. */
  private readonly calling = new Map<ProviderInstance, CallChain[]>();

  /**
   * The deepest in its cascade of the calls in flight on a connection, or
   * undefined when none is: an event the provider delivers with no `about`
   * of a call while calls are in flight is taken to follow from them.
   */
  deepestCall(instance: ProviderInstance): CallChain | undefined {
    let deepest: CallChain | undefined;
    for (const c of this.calling.get(instance) ?? []) if (deepest === undefined || c.level > deepest.level) deepest = c;
    return deepest;
  }

  /** Counts a call as in flight on its connection until `settled` settles. */
  private track(instance: ProviderInstance, chain: CallChain, settled: Promise<unknown>): void {
    let list = this.calling.get(instance);
    if (list === undefined) {
      list = [];
      this.calling.set(instance, list);
    }
    list.push(chain);
    const done = (): void => {
      const now = this.calling.get(instance);
      if (now === undefined) return;
      const i = now.indexOf(chain);
      if (i >= 0) now.splice(i, 1);
      if (now.length === 0) this.calling.delete(instance);
    };
    settled.then(done, done);
  }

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

  /** Whether `alias.operation` of a node waits on a person (`interactive`), and its effect; undefined when it is not bound. */
  operationOf(node: AppNode, ref: string): { interactive: boolean; effect: string } | undefined {
    const [alias = '', opName = ''] = ref.split('.');
    const b = node.bindings.get(alias);
    if (b === undefined || b.contract === undefined) return undefined;
    const op = own(own(b.contract.interface, 'operations'), opName);
    if (!isObject(op)) return undefined;
    return { interactive: own(op, 'interactive') === true, effect: String(own(op, 'effect')) };
  }

  /** Runs `alias.operation` for a node. Resolves with the validated output. */
  async call(node: AppNode, ref: string, rawInput: unknown, opts: CallOptions): Promise<unknown> {
    const [alias = '', opName = ''] = ref.split('.');
    const base: Record<string, unknown> = { capability: alias, operation: opName, part: node.path };
    if (opts.source !== undefined) base['source'] = opts.source;
    // A message may quote any part of the input, so it is withheld when any field was computed from a sensitive value.
    const redactInput = !isClean(fieldLabel(opts.inputLabels, undefined));
    const fail = (code: string, message: string, extra: Record<string, unknown> = {}): never => {
      this.host.auditor.record({
        kind: 'operation',
        principal: opts.principal,
        surface: opts.surface,
        cause: opts.cause,
        data: { ...base, ...extra },
        error: { code, message: redactInput ? WITHHELD : message },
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
    const recordedInput = labelledInput(input, opts.inputLabels);
    // Work never holds the instance while it waits on a person: only work that has changed nothing yet, and that a
    // person or an agent started, takes a person's step, while it holds nothing.
    if (op.interactive === true && opts.held === true) {
      return fail('capability.unavailable', `${ref} asks a person for something, which work does only before it changes anything, and never in a rule or a flow`, { input: recordedInput });
    }
    // An interactive operation is asked of the acting principal's person, on an active surface of theirs.
    if (op.interactive === true && !this.host.personActive(opts.place.key)) {
      return fail('capability.unavailable', `${ref} asks a person for something and needs an open surface of theirs`, { input: recordedInput });
    }
    // An effect that happens once: a record under the call's identity decides whether the provider is called at all.
    // A call whose claim on the identity was lost before the provider was called looks at the record again.
    for (let attempt = 0; ; attempt++) {
      let effect: EffectCall | undefined;
      if (opts.once !== undefined) {
        const personal = b.traits.includes('personal');
        const person = personal ? (personJson(opts.principal)?.id ?? null) : null;
        try {
          effect = await this.host.effects.begin({ part: [...node.path], alias, operation: opName, key: opts.once.key, person }, EffectRecords.digestOf(input), this.host.shareOfPrincipal(opts.principal), this.host.stopped.signal);
        } catch (e) {
          // Whether it was done already cannot be told: nothing is called.
          return fail('capability.failed', e instanceof RuntimeError ? e.message : ONCE_UNREADABLE, { input: recordedInput });
        }
      }
      try {
        return await this.callOnce(node, ref, alias, opName, op, b, ctx, input, recordedInput, base, opts, effect, fail);
      } catch (e) {
        if (!(e instanceof ClaimLost)) throw e;
        // Storage kept changing under the identity: whether it was done cannot be told, so nothing is called.
        if (attempt + 1 >= MAX_CLAIM_LOSSES) return fail('capability.failed', ONCE_UNREADABLE, { input: recordedInput });
      } finally {
        effect?.release();
      }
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
        : this.host.grants.authorizeOperation(operationCheck());
    const operationCheck = (): OperationCheck => ({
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
      // Asked while the work holds nothing when it may wait on a person; otherwise waited for no longer than a call.
      const issued = await this.host.seekGrant({
        node,
        alias,
        operation: opName,
        scope: op.scope,
        principal: opts.principal,
        starter: opts.starter ?? null,
        cause: opts.cause,
        ...(opts.stop === undefined ? {} : { stop: opts.stop }),
        ...(opts.suspend !== undefined ? { suspend: opts.suspend } : opts.held === true ? { holdMs: this.host.timeoutMs } : {}),
      });
      // Nothing is called once the session that started the work ended, or the instance stopped, during the wait.
      if (!this.host.workAlive(opts.place, opts.origin)) return fail('action.failed', WORK_ENDED, { input: recordedInput });
      if (issued) auth = authorize();
    }
    if (!auth.allowed && auth.code === 'grant.rateLimited' && opts.putOffRate === true) {
      // Put off until the store says the rate allows the call; tried again once when it says it allows it now.
      let allows = this.host.grants.rateAllowsAt(operationCheck());
      if (allows.when === 'now') {
        auth = authorize();
        if (!auth.allowed && auth.code === 'grant.rateLimited') {
          allows = this.host.grants.rateAllowsAt(operationCheck());
          // A store that still refuses what it says it allows now is waited on until every use counted now has stopped counting.
          if (allows.when === 'now') allows = { when: 'later', at: this.rateFreeAt(auth.grantId) };
        }
      }
      if (!auth.allowed && auth.code === 'grant.rateLimited') {
        if (allows.when === 'later') throw new RatePutOff(allows.at);
        if (allows.when === 'never') auth = { allowed: false, code: allows.code, reason: allows.reason, ...(allows.grantId === undefined ? {} : { grantId: allows.grantId }) };
      }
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
    // The claim on the identity is saved again, with a fresh time, immediately before the provider is called: asking a
    // person and reserving a place may have outlasted it, and a call never goes on under a claim it no longer holds.
    if (effect !== undefined) {
      let held: boolean;
      try {
        held = await effect.hold();
      } catch (e) {
        return fail('capability.failed', e instanceof RuntimeError ? e.message : ONCE_UNREADABLE, { input: recordedInput });
      }
      if (!held) throw new ClaimLost();
      if (!this.host.workAlive(opts.place, opts.origin)) return fail('action.failed', WORK_ENDED, { input: recordedInput });
    }
    const controller = new AbortController();
    const instance = b.instance!;
    const person = personJson(opts.principal);
    // Where the call stands in its cascade travels in `about`, so that an event that follows from it is a level of that cascade.
    const chain: CallChain = { level: opts.chain?.level ?? 0, root: opts.chain?.root ?? opts.cause };
    const callCtx = { principal: opts.principal, person, signal: controller.signal, about: aboutOf(node, opts.place, { ...chain, at: this.host.clock.now() }), ...(opts.once === undefined ? {} : { once: opts.once.key }) };
    // The provider's answer, as data that matches the contract, within the call's time limit: a step the person
    // takes has a limit of its own, since it waits on them and not on the provider alone.
    const limitMs = op.interactive === true ? this.host.interactiveTimeoutMs : this.host.timeoutMs;
    const answer = async (work: Promise<unknown>): Promise<unknown> => {
      let raw: unknown;
      try {
        raw = await withTimeout(this.host.clock, limitMs, work, () => {
          controller.abort(new RuntimeError('capability.failed', 'the call timed out'));
          return new RuntimeError('capability.failed', `${ref} did not answer within ${limitMs} ms`);
        });
      } catch (e) {
        // A provider that cannot carry the operation out on this host says so with `capability.unavailable`; every other failure is `capability.failed`.
        if (!(e instanceof RuntimeError) && own(e, 'code') === 'capability.unavailable') throw new RuntimeError('capability.unavailable', `${ref} cannot be done on this host: ${messageOf(e)}`);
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
      const tainted = !isClean(fieldLabel(opts.inputLabels, undefined)) || opts.redactOutput === true;
      const followed = answer(Promise.resolve().then(() => instance.call(opName, input, callCtx))).then(async (out) => {
        await effect.record(out, tainted);
        return out;
      });
      effect.follow(followed);
      this.track(instance, chain, followed);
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
        return fail(carried(e), e instanceof RuntimeError ? e.message : `${ref} failed: ${messageOf(e)}`, { input: recordedInput });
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
        const answered = answer(Promise.race([called, aborted]));
        this.track(instance, chain, answered);
        output = await answered;
      } catch (e) {
        return fail(carried(e), e instanceof RuntimeError ? e.message : `${ref} failed: ${messageOf(e)}`, { input: recordedInput });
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

  /**
   * The moment by which every use counted now against the rates of a grant
   * and the grants it derives from has stopped counting: now plus the
   * longest `per` among them; one minute when no rate is found. Used only
   * when the store refuses a use it says its rate allows now, so that such
   * a read waits rather than being tried again at once without end.
   */
  private rateFreeAt(grantId: string | undefined): string {
    const now = this.host.clock.now();
    let latest: string | undefined;
    for (const g of grantId === undefined ? [] : this.host.grants.chain(grantId)) {
      const per = g.rate?.per;
      const at = per === undefined ? undefined : addDuration(now, per);
      if (at !== undefined && (latest === undefined || msFromIso(at) > msFromIso(latest))) latest = at;
    }
    return latest ?? addDuration(now, 'PT1M') ?? now;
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
        this.host.auditor.record({ kind: 'event', principal, data, error: { code: 'capability.failed', message: `the payload of ${alias}.${eventName} does not match the contract: ${checked.message}` } });
        return undefined;
      }
      payload = checked.value;
    } catch (e) {
      this.host.auditor.record({ kind: 'event', principal, data, error: { code: 'capability.failed', message: `the payload of ${alias}.${eventName} is not data: ${messageOf(e)}` } });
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
        this.host.auditor.record({ kind: 'event', principal, data, error: { code: auth.code, message: `${alias}.${eventName} events are not delivered: ${auth.reason}` } });
      }
      return undefined;
    }
    this.uncoveredRecorded.delete(subscription);
    data['grant'] = auth.grant.id;
    const record = this.host.auditor.record({ kind: 'event', principal, data });
    return { payload, record };
  }

  /** Runs a code module of a node. Resolves with the validated output. */
  async runCode(node: AppNode, name: string, rawInput: unknown, opts: { principal: Principal; place: Place; origin: Origin | null; surface: Surface | null; cause: string; inputLabels?: Fields; patterns?: PatternBudget }): Promise<unknown> {
    const data: Record<string, unknown> = { module: name, part: node.path };
    const labels = opts.inputLabels ?? CLEAN_FIELDS;
    const redact = !isClean(fieldLabel(labels, undefined));
    const fail = (code: string, message: string): never => {
      this.host.auditor.record({ kind: 'code', principal: opts.principal, surface: opts.surface, cause: opts.cause, data, error: { code, message: redact ? WITHHELD : message } });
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
    const codeCheck = { app: this.host.app, module: name, digest: textDigest(source), part: node.path, ...(opts.cause === '' ? {} : { cause: opts.cause }) };
    let auth = this.host.grants.authorizeCode(codeCheck);
    // A contained request whose grant ran out is issued again, without asking, and the module checked once more.
    if (!auth.allowed && auth.code !== 'grant.rateLimited' && this.host.seekCode(node, name, opts.cause)) auth = this.host.grants.authorizeCode(codeCheck);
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
    // The module's limits (core section 11: 100 ms and 32 MB unless it asks otherwise), capped by the host.
    const limits = { timeMs: Math.min(mod.limits?.timeMs ?? 100, this.host.timeoutMs), memoryMb: Math.min(mod.limits?.memoryMb ?? 32, MAX_CODE_MEMORY_MB) };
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
      // A result is plain JSON data: `undefined` is not, at the top as anywhere inside it.
      if (raw === undefined) throw new Error('the value is undefined, which is not JSON data');
      output = toJson(raw, DEFAULT_COPY_LIMITS, true);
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
   * asset reference (`asset:<name>`) is decided here alone: it is allowed
   * when the definition of the node that draws it (a part's own definition,
   * never its parent's) has an asset of that name, and refused otherwise.
   * Loading an asset is not egress: no grant is asked or looked up, and the
   * value is never passed to `isHostReference`. The decision is recorded with
   * `asset: true`. An absolute http or https URL is a remote address and
   * needs a grant on an egress capability whose origin matches. Any other
   * value must be a reference the host itself issued to this app
   * (`isHostReference`, told the app and the part path whose view loads the
   * value); loading that is not egress. Everything else is refused with
   * `egress.denied`.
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
    const assetName = parseAssetRef(url);
    if (assetName !== undefined) {
      const assets = node.model.definition.assets;
      if (isObject(assets) && Object.hasOwn(assets, assetName) && isObject(assets[assetName])) {
        const record = this.host.auditor.record({ kind: 'egress', principal, data: { ...data, asset: true } });
        return { allowed: true, record };
      }
      const record = this.host.auditor.record({ kind: 'egress', principal, data: { ...data, asset: true }, error: { code: 'egress.denied', message: `the app carries no picture named ${assetName}` } });
      return { allowed: false, code: 'egress.denied', record };
    }
    // `asset:` followed by something that is not an asset name refers to no asset and is never a host reference.
    if (looksLikeAssetRef(url)) return refuse('the value starts with asset: but what follows is not an asset name');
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
