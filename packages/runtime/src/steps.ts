/**
 * The step executor (core section 8). Runs steps against a `View`, so every
 * write lands in the current transaction layer and later steps see it.
 * Nested `run` steps push a savepoint layer that is merged on success and
 * dropped on failure. Failures are `RuntimeError`s carrying a code from the
 * core error list; `onError` catches them for `call`, `run` and `code`.
 */
import { parsePath, setPath } from '@openappdefinition/expr';
import type { Action } from '@openappdefinition/core';
import type { AppRef, GrantStore, Principal } from '@openappdefinition/grants';
import type { Auditor } from './audit.ts';
import { REDACTED, redactFields } from './audit.ts';
import type { Clock } from './clock.ts';
import { withTimeout } from './clock.ts';
import { RuntimeError, notImplemented, toAppError } from './errors.ts';
import type { AppError } from './errors.ts';
import { typeProblem, validateFields } from './fields.ts';
import { sendEvent } from './flows.ts';
import type { Gate } from './gate.ts';
import type { AppNode } from './node.ts';
import type { Place } from './place.ts';
import type { RandomSource } from './random.ts';
import { buildScope, evalExpr, evalGuard, evalValue } from './scope.ts';
import { Layer } from './state.ts';
import type { View } from './state.ts';
import { normalizePrincipal } from './principal.ts';
import type { ConfirmPrompt, Surface } from './types.ts';
import { deepFreeze, define, getAt, hasOwn, isObject, messageOf, own, toJson } from './util.ts';
import { PatternBudget, definitionTypeContext } from '@openappdefinition/core';

/** What the executor needs from the session it runs in. */
export interface Runtime {
  readonly app: AppRef;
  readonly grants: GrantStore;
  readonly gate: Gate;
  readonly auditor: Auditor;
  readonly random: RandomSource;
  readonly maxSteps: number;
  readonly clock: Clock;
  /** Longest wait for a confirmation, in ms; a missing answer is a refusal. */
  readonly confirmTimeoutMs: number;
  capabilities(node: AppNode): Record<string, unknown>;
  diag(node: AppNode, message: string, code?: string): void;
  /** Whether a dynamic value (or, with `expression`, an expression) reads sensitive state of the node, directly or through derived state. */
  taints(node: AppNode, value: unknown, expression?: boolean): boolean;
  /** Whether the principal holds some valid access to the app (used for parts and handlers). */
  holdsAccess(principal: Principal, full: boolean): boolean;
  /** Whether the principal's valid access covers an action or a resource, without using it. */
  accessCovers(principal: Principal, what: 'action' | 'resource', name: string): boolean;
  /** `user` as expressions of a node see the principal (core sections 6.1 and 6.4.4). */
  userOf(node: AppNode, principal: Principal, unit: UnitState): Record<string, unknown>;
  /** `grants` as expressions of a node see it for the principal acting (core section 6). */
  grantsOf(node: AppNode, principal: Principal, unit: UnitState): Record<string, unknown>;
  /** Whether work at a place, started from `origin`, may go on after a wait. */
  workAlive(place: Place, origin: Origin | null): boolean;
}

/**
 * A person's own surface that started a piece of work: the work may hold a
 * call for the answer to a request only while this surface is still active
 * (core section 6, "When a request is asked").
 */
export interface Origin {
  session: { readonly id: string; readonly principal: Principal; isActive(): boolean; live(): boolean; readonly disposed: boolean; readonly ended: AbortController };
  surface: Surface;
}

/** A person or agent who started the outermost unit, for confirmation. */
export interface Caller {
  principal: Principal;
  surface: Surface | null;
  confirm?: (prompt: ConfirmPrompt) => Promise<boolean>;
}

/** Shared by every frame of one outermost unit. */
export interface UnitState {
  steps: number;
  confirmed: Set<string>;
  navigations: { target: string; input: unknown }[] | null;
  /** One pattern budget for every value checked in the unit. */
  patterns: PatternBudget;
  /** `user` of each node and principal, looked up once per unit. */
  users: Map<string, Record<string, unknown>>;
  /** `grants` of each node and principal, looked up once per unit and forgotten when an answer changes. */
  grants: Map<string, Record<string, unknown>>;
  /** Aborted when the session whose handle started the work is ending: the work's waits end. */
  stop?: AbortSignal;
}

/** A fresh unit state. */
export function newUnit(): UnitState {
  return { steps: 0, confirmed: new Set(), navigations: null, patterns: new PatternBudget(), users: new Map(), grants: new Map() };
}

/** The element a collection flow's steps work on: written through to the collection. */
export interface FlowItem {
  kind: 'flow';
  flow: string;
  key: unknown;
}

export type ItemRef = { kind: 'value'; value: unknown } | FlowItem;

/**
 * Whether the work in progress has read sensitive state. Once set it stays
 * set for the rest of the work, so anything produced afterwards (outputs,
 * call inputs, error messages, event payloads) is treated as possibly
 * carrying a sensitive value and is redacted in audit records. Nested runs
 * share their caller's flag.
 */
export interface Taint {
  on: boolean;
}

/** The message recorded in place of an error message that may carry a sensitive value. */
export const WITHHELD = 'the message is withheld because this work reads sensitive values';

/** An error as it may be recorded: its message is withheld when the work read sensitive state. */
export function recordable(error: AppError, taint: Taint): AppError {
  return taint.on ? { code: error.code, message: WITHHELD } : error;
}

export interface Frame {
  rt: Runtime;
  node: AppNode;
  view: View;
  env: Record<string, unknown>;
  /**
   * The acting principal (core section 6.4.4): what grant checks name,
   * providers see and audit records hold. `user` in expressions is derived
   * from it for each node.
   */
  principal: Principal;
  /** Whose values the work reads and writes. */
  place: Place;
  /** The person's surface that started the work, when one did. */
  origin: Origin | null;
  caller: Caller | null;
  surface: Surface | null;
  roots: { input?: unknown; event?: unknown; view?: unknown; error?: unknown };
  locals: Record<string, unknown>;
  item?: ItemRef;
  index?: number;
  cause: string;
  unit: UnitState;
  taint: Taint;
  /** True for the steps of a visual handler: `run` steps there are external invocations. */
  handler: boolean;
}

export type StepsOutcome = { returned: false } | { returned: true; value: unknown };

/** A failure no `onError` may catch: the unit exceeded a host limit. */
export class LimitError extends RuntimeError {}

export function flowElement(frame: Frame, ref: FlowItem): { list: unknown[]; index: number; element: unknown; entry: string; path: string[] } | undefined {
  const flow = frame.node.model.flows.get(ref.flow);
  const c = flow?.collection;
  if (c === undefined) return undefined;
  const entryValue = frame.view.state(frame.node)[c.entry];
  const list = c.path.length === 0 ? entryValue : getAt(entryValue, c.path);
  if (!Array.isArray(list)) return undefined;
  const keyJson = JSON.stringify(ref.key);
  for (let i = 0; i < list.length; i++) {
    const el = list[i];
    if (isObject(el) && JSON.stringify(own(el, c.key)) === keyJson) return { list, index: i, element: el, entry: c.entry, path: c.path };
  }
  return undefined;
}

export function scopeOf(frame: Frame): Record<string, unknown> {
  const parts: Parameters<typeof buildScope>[2] = {
    env: frame.env,
    user: frame.rt.userOf(frame.node, frame.principal, frame.unit),
    grants: frame.rt.grantsOf(frame.node, frame.principal, frame.unit),
    locals: frame.locals,
  };
  if ('input' in frame.roots) parts.input = frame.roots.input;
  if ('event' in frame.roots) parts.event = frame.roots.event;
  if ('view' in frame.roots) parts.view = frame.roots.view;
  if ('error' in frame.roots) parts.error = frame.roots.error;
  if (frame.item !== undefined) {
    if (frame.item.kind === 'flow') {
      const entry = frame.node.model.flows.get(frame.item.flow)?.collection?.entry;
      if (entry !== undefined && frame.node.model.sensitiveClosure.has(entry)) frame.taint.on = true;
    }
    if (frame.item.kind === 'value') parts.item = frame.item.value;
    else parts.item = flowElement(frame, frame.item)?.element ?? null;
  }
  if (frame.index !== undefined) parts.index = frame.index;
  else if (frame.item?.kind === 'flow') {
    const found = flowElement(frame, frame.item);
    if (found !== undefined) parts.index = found.index;
  }
  return buildScope(frame.view, frame.node, parts, frame.rt.capabilities(frame.node));
}

function value(frame: Frame, v: unknown): unknown {
  if (frame.rt.taints(frame.node, v)) frame.taint.on = true;
  return evalValue(frame.node, v, scopeOf(frame), frame.rt.random);
}

function guard(frame: Frame, source: string, extra?: Partial<Frame>): boolean {
  if (frame.rt.taints(frame.node, source, true)) frame.taint.on = true;
  const f = extra === undefined ? frame : { ...frame, ...extra };
  return evalGuard(f.node, source, scopeOf(f), (m) => frame.rt.diag(frame.node, m, 'expression.error'));
}

function invalid(message: string): never {
  throw new RuntimeError('state.invalidValue', message);
}

/** Writes `next(current)` to a path: `state.<stored>...` or, in a collection flow, `item...`. */
export function writePath(frame: Frame, path: string, next: (current: unknown) => unknown): void {
  if (typeof path === 'string' && path.includes('[')) notImplemented('a path that selects a list element');
  if (typeof path === 'string' && (path === 'view' || path.startsWith('view.'))) notImplemented('view state');
  let segs: string[];
  try {
    segs = parsePath(path);
  } catch (e) {
    throw new RuntimeError('state.readonly', `${JSON.stringify(path)} is not a writable path: ${messageOf(e)}`);
  }
  const node = frame.node;
  const update = (base: unknown, rest: string[]): unknown => {
    if (rest.length === 0) return next(base ?? null);
    const cur = getAt(base, rest);
    try {
      return setPath(base ?? null, rest, next(cur ?? null));
    } catch (e) {
      if (e instanceof RuntimeError) throw e;
      return invalid(`cannot write ${path}: ${messageOf(e)}`);
    }
  };
  if (segs[0] === 'state') {
    const name = segs[1] ?? '';
    const entry = node.model.entries.get(name);
    if (entry === undefined || entry.kind !== 'stored') throw new RuntimeError('state.readonly', `${path} is not stored state`);
    const rest = segs.slice(2);
    if (node.isDriven([name, ...rest])) throw new RuntimeError('state.readonly', `${path} is an input driven by the parent app`);
    const updated = update(frame.view.raw(node, name), rest);
    commitEntry(frame, name, updated, path);
    return;
  }
  if (segs[0] === 'item' && frame.item?.kind === 'flow') {
    const found = flowElement(frame, frame.item);
    if (found === undefined) throw new RuntimeError('action.failed', `the ${frame.item.flow} instance is no longer in its collection`);
    const updatedEl = update(found.element, segs.slice(1));
    const list = [...found.list];
    list[found.index] = updatedEl;
    const entryValue = frame.view.raw(node, found.entry);
    let updatedEntry: unknown;
    try {
      updatedEntry = found.path.length === 0 ? list : setPath(entryValue, found.path, list);
    } catch (e) {
      return invalid(`cannot write ${path}: ${messageOf(e)}`);
    }
    commitEntry(frame, found.entry, updatedEntry, path);
    return;
  }
  throw new RuntimeError('state.readonly', `${path} is not a write target here`);
}

function commitEntry(frame: Frame, name: string, value: unknown, path: string): void {
  const entry = frame.node.model.entries.get(name)!;
  let data: unknown;
  try {
    data = toJson(value);
  } catch (e) {
    return invalid(`the value for ${path} is not data: ${messageOf(e)}`);
  }
  const problem = typeProblem(frame.node.model.linked, entry.type, data, frame.unit.patterns);
  if (problem !== undefined) invalid(`the value for ${path} does not match the type of state.${name} (${problem})`);
  // The record of the change names the work whose step wrote it, such as a nested action.
  frame.view.write(frame.node, name, data, frame.cause);
}

function asList(v: unknown, what: string): unknown[] {
  if (v === null || v === undefined) return [];
  if (!Array.isArray(v)) return invalid(`${what} is not a list`);
  return v;
}

function merged(base: unknown, patch: Record<string, unknown>, what: string): Record<string, unknown> {
  if (base !== null && base !== undefined && !isObject(base)) return invalid(`${what} is not an object`);
  const out: Record<string, unknown> = {};
  if (isObject(base)) for (const k of Object.keys(base)) define(out, k, base[k]);
  for (const k of Object.keys(patch)) define(out, k, patch[k]);
  return out;
}

function count(frame: Frame): void {
  if (++frame.unit.steps > frame.rt.maxSteps) throw new LimitError('action.failed', `the work ran more than ${frame.rt.maxSteps} steps`);
}

/** Runs a list of steps. Locals bound by `as` are visible to the steps after them in this list. */
export async function execSteps(frame: Frame, steps: unknown): Promise<StepsOutcome> {
  if (!Array.isArray(steps)) return { returned: false };
  let locals = frame.locals;
  for (const step of steps) {
    const f: Frame = locals === frame.locals ? frame : { ...frame, locals };
    const r = await execStep(f, step);
    if (r.kind === 'return') return { returned: true, value: r.value };
    if (r.kind === 'bind') {
      locals = { ...locals };
      define(locals, r.name, r.value);
    }
  }
  return { returned: false };
}

type StepResult = { kind: 'next' } | { kind: 'return'; value: unknown } | { kind: 'bind'; name: string; value: unknown };

const NEXT: StepResult = { kind: 'next' };

async function execStep(frame: Frame, step: unknown): Promise<StepResult> {
  count(frame);
  if (!isObject(step)) throw new RuntimeError('action.failed', 'a step is not an object');
  if ('set' in step) {
    const v = value(frame, step['to']);
    writePath(frame, String(step['set']), () => v);
    return NEXT;
  }
  if ('append' in step) {
    const v = value(frame, step['value']);
    const path = String(step['append']);
    writePath(frame, path, (cur) => [...asList(cur, path), v]);
    return NEXT;
  }
  if ('remove' in step) {
    const path = String(step['remove']);
    const where = String(step['where']);
    writePath(frame, path, (cur) => asList(cur, path).filter((el, i) => !guard(frame, where, { item: { kind: 'value', value: el }, index: i })));
    return NEXT;
  }
  if ('patch' in step) {
    const path = String(step['patch']);
    const w = value(frame, step['with']);
    if (!isObject(w)) invalid(`the patch for ${path} is not an object`);
    const where = step['where'];
    if (typeof where === 'string') {
      writePath(frame, path, (cur) =>
        asList(cur, path).map((el, i) => (guard(frame, where, { item: { kind: 'value', value: el }, index: i }) ? merged(el, w, `an element of ${path}`) : el)),
      );
    } else {
      writePath(frame, path, (cur) => merged(cur, w, path));
    }
    return NEXT;
  }
  if ('call' in step || 'run' in step || 'code' in step) return guarded(frame, step);
  if ('let' in step) notImplemented('the let step');
  if ('refresh' in step) notImplemented('the refresh step');
  if ('send' in step) {
    const payload = step['with'] === undefined ? null : value(frame, step['with']);
    const key = step['key'] === undefined ? undefined : value(frame, step['key']);
    await sendEvent(frame, String(step['to']), String(step['send']), key, payload);
    return NEXT;
  }
  if ('emit' in step) {
    const payload = step['with'] === undefined ? null : value(frame, step['with']);
    frame.view.raise({ node: frame.node, name: String(step['emit']), payload, cause: frame.cause, tainted: frame.taint.on });
    return NEXT;
  }
  if ('if' in step) {
    const ok = guard(frame, String(step['if']));
    const r = await execSteps(frame, ok ? step['then'] : step['else']);
    return r.returned ? { kind: 'return', value: r.value } : NEXT;
  }
  if ('each' in step) {
    if (frame.rt.taints(frame.node, String(step['each']), true)) frame.taint.on = true;
    const list = evalExpr(frame.node, String(step['each']), scopeOf(frame), frame.rt.random);
    if (!Array.isArray(list)) throw new RuntimeError('expression.error', `type: each needs a list, got ${list === null ? 'null' : typeof list}`);
    const as = typeof step['as'] === 'string' ? step['as'] : undefined;
    const indexAs = typeof step['indexAs'] === 'string' ? step['indexAs'] : undefined;
    for (let i = 0; i < list.length; i++) {
      const f: Frame = indexAs === undefined ? { ...frame, index: i } : { ...frame };
      if (as === undefined) f.item = { kind: 'value', value: list[i] };
      if (as !== undefined || indexAs !== undefined) f.locals = { ...frame.locals };
      if (as !== undefined) define(f.locals, as, list[i]);
      if (indexAs !== undefined) define(f.locals, indexAs, i);
      const r = await execSteps(f, step['do']);
      if (r.returned) return { kind: 'return', value: r.value };
    }
    return NEXT;
  }
  if ('return' in step) return { kind: 'return', value: value(frame, step['return']) };
  if ('fail' in step) {
    let message: string;
    try {
      const m = value(frame, step['message']);
      message = typeof m === 'string' ? m : JSON.stringify(m);
    } catch (e) {
      message = `(the message could not be evaluated: ${messageOf(e)})`;
    }
    throw new RuntimeError(String(step['fail']), message);
  }
  if ('navigate' in step) {
    if (!frame.handler || frame.unit.navigations === null) throw new RuntimeError('action.failed', 'navigate is only available in visual handlers');
    const input = step['with'] === undefined ? {} : value(frame, step['with']);
    frame.unit.navigations.push({ target: String(step['navigate']), input });
    return NEXT;
  }
  throw new RuntimeError('action.failed', 'a step has no known kind');
}

/** `call`, `run` and `code`, with `onError`. */
async function guarded(frame: Frame, step: Record<string, unknown>): Promise<StepResult> {
  if (hasOwn(step, 'orElse')) notImplemented('orElse');
  if ('call' in step && hasOwn(step, 'once')) notImplemented('once on a call step');
  const as = typeof step['as'] === 'string' ? step['as'] : undefined;
  let out: unknown;
  try {
    const input = step['with'] === undefined ? {} : value(frame, step['with']);
    if ('call' in step) {
      out = await frame.rt.gate.call(frame.node, String(step['call']), input, {
        principal: frame.principal,
        place: frame.place,
        origin: frame.origin,
        surface: frame.surface,
        cause: frame.cause,
        env: frame.env,
        redactInput: frame.taint.on,
        patterns: frame.unit.patterns,
        ...(frame.unit.stop === undefined ? {} : { stop: frame.unit.stop }),
      });
    } else if ('code' in step) {
      out = await frame.rt.gate.runCode(frame.node, String(step['code']), input, { principal: frame.principal, place: frame.place, origin: frame.origin, surface: frame.surface, cause: frame.cause, redact: frame.taint.on, patterns: frame.unit.patterns });
    } else {
      out = await runStep(frame, String(step['run']), input);
    }
  } catch (e) {
    if (e instanceof LimitError || !Array.isArray(step['onError'])) throw e;
    const err: AppError = toAppError(e);
    const r = await execSteps({ ...frame, roots: { ...frame.roots, error: err } }, step['onError']);
    if (r.returned) return { kind: 'return', value: r.value };
    return as === undefined ? NEXT : { kind: 'bind', name: as, value: null };
  }
  return as === undefined ? NEXT : { kind: 'bind', name: as, value: out };
}

async function runStep(frame: Frame, target: string, input: unknown): Promise<unknown> {
  const dot = target.indexOf('.');
  let node = frame.node;
  let name = target;
  if (dot >= 0) {
    const child = node.children.get(target.slice(0, dot));
    name = target.slice(dot + 1);
    if (child === undefined || !child.model.exportedActions.has(name)) throw new RuntimeError('action.failed', `${target} is not an exported action of a part`);
    node = child;
  }
  const r = await runAction(frame.rt, node, name, input, {
    view: frame.view,
    env: frame.env,
    principal: frame.principal,
    place: frame.place,
    origin: frame.origin,
    caller: frame.caller,
    surface: frame.surface,
    cause: frame.cause,
    unit: frame.unit,
    taint: frame.taint,
    external: frame.handler,
    fromHandler: frame.handler,
  });
  return r.output;
}

export interface RunOptions {
  view: View;
  env: Record<string, unknown>;
  principal: Principal;
  place: Place;
  origin: Origin | null;
  caller: Caller | null;
  surface: Surface | null;
  cause: string;
  unit: UnitState;
  /** Shared with the caller: what this action reads taints the caller's later records too. */
  taint: Taint;
  /** Called from outside the definition (a surface, an agent, a visual handler): access is checked and `internal` actions are refused unless from a handler. */
  external: boolean;
  /** The caller is a visual handler of this definition, which may run internal actions. */
  fromHandler?: boolean;
  /** Leave the result record to the caller, which knows the final outcome after rules run. */
  deferResult?: boolean;
  /** Receives the id of the invocation record as soon as it is written. */
  onRecord?: (id: string) => void;
  /**
   * The invocation was already admitted (`admitAction`) before it was
   * queued: its record is written, access was used, the input is validated
   * and any confirmation was given. Access is checked again, without using
   * it, in case it ended while the invocation waited.
   */
  admitted?: Admitted;
}

/** An invocation that passed the checks made before it runs. */
export interface Admitted {
  action: Action;
  /** The input after validation and defaults. */
  input: Record<string, unknown>;
  /** The invocation record. */
  record: string;
}

export interface RunResult {
  output: unknown;
  /** The invocation record. */
  record: string;
  /** Action input after validation and defaults. */
  input: unknown;
}

function recordedInput(node: AppNode, name: string, input: unknown): unknown {
  const fields = node.model.sensitiveInputs.get(name);
  return fields === undefined ? input : redactFields(input, fields);
}

/**
 * Writes the invocation record and makes the checks an invocation passes
 * before it runs: the action exists, and for a caller from outside the
 * definition it is not `internal` (unless from a visual handler) and the
 * caller's access covers it, which uses the access. Then validates the
 * input. Throws `RuntimeError`.
 */
export function admitAction(rt: Runtime, node: AppNode, name: string, rawInput: unknown, o: Pick<RunOptions, 'principal' | 'surface' | 'cause' | 'taint' | 'external' | 'fromHandler' | 'caller' | 'onRecord'> & { patterns: PatternBudget }): Admitted {
  const action = own(node.model.definition.actions, name) as Action | undefined;
  const invoke = rt.auditor.record({
    kind: 'action',
    principal: o.principal,
    surface: o.surface,
    cause: o.cause,
    data: { action: name, part: node.path, phase: 'invoke', input: !isObject(action) || o.taint.on ? REDACTED : recordedInput(node, name, rawInput) },
  });
  o.onRecord?.(invoke);
  if (!isObject(action)) throw new RuntimeError('action.forbidden', `${node.label} has no action ${name}`);
  if (o.external) {
    if (action.internal === true && o.fromHandler !== true) throw new RuntimeError('action.forbidden', `${name} is internal to the app`);
    const caller = o.caller;
    if (caller === null) throw new RuntimeError('action.forbidden', 'no caller');
    if (node.path.length === 0) {
      const auth = rt.grants.authorizeAction({ app: rt.app, principal: caller.principal, action: name, ...(invoke === '' ? {} : { cause: invoke }) });
      if (!auth.allowed) throw new RuntimeError(auth.code, auth.reason);
    } else if (!rt.holdsAccess(caller.principal, true)) {
      throw new RuntimeError('grant.denied', `using ${node.label} directly needs full access to the app`);
    }
  }
  let input: Record<string, unknown>;
  try {
    const checked = validateFields(definitionTypeContext(node.model.linked), action.input, toJson(rawInput ?? {}), o.patterns);
    if (!checked.ok) throw new RuntimeError('action.invalidInput', `${name}: ${checked.message}`);
    input = checked.value;
  } catch (e) {
    if (e instanceof RuntimeError) throw e;
    throw new RuntimeError('action.invalidInput', `${name}: the input is not data (${messageOf(e)})`);
  }
  return { action, input, record: invoke };
}

/** The key under which a confirmation is remembered for the rest of the work. */
export function confirmKey(node: AppNode, name: string): string {
  return `${node.path.join('.')}/${name}`;
}

/**
 * Asks the caller to confirm an action and waits at most
 * `rt.confirmTimeoutMs`. The callback belongs to the host, which shows the
 * person the input; the runtime records no prompt. Throws
 * `action.forbidden` unless the answer is exactly `true`.
 */
export async function askConfirmation(rt: Runtime, caller: Caller, node: AppNode, name: string, action: Action, input: unknown, stop?: AbortSignal): Promise<void> {
  const ask = caller.confirm;
  if (typeof ask !== 'function') throw new RuntimeError('action.forbidden', `${name} needs confirmation from a person, and the caller cannot ask for it`);
  let shown: unknown;
  try {
    shown = toJson(input);
  } catch {
    shown = null;
  }
  const who = normalizePrincipal(caller.principal);
  if (who === undefined) throw new RuntimeError('action.forbidden', `${name} needs confirmation, and the caller cannot be named`);
  const prompt: ConfirmPrompt = deepFreeze({ action: name, description: String(action.description ?? ''), input: shown, principal: who });
  let yes = false;
  try {
    const answer = Promise.resolve().then(() => ask(prompt));
    // The wait also ends when the session that asks is ending.
    const ended = new Promise<boolean>((resolve) => {
      if (stop === undefined) return;
      if (stop.aborted) resolve(false);
      else stop.addEventListener('abort', () => resolve(false), { once: true });
    });
    yes = (await withTimeout(rt.clock, rt.confirmTimeoutMs, Promise.race([answer, ended]), () => new Error('no answer in time'))) === true;
  } catch {
    yes = false;
  }
  if (!yes) throw new RuntimeError('action.forbidden', `${name} was not confirmed`);
}

/**
 * Whether an admitted action's `allow` holds now, against the given view.
 * Used before asking for a confirmation, so a person is not asked about a
 * call that cannot run; the guard is evaluated again when the action runs.
 * Problems are not reported here, since the run reports them.
 */
export function allowHolds(rt: Runtime, node: AppNode, admitted: Admitted, o: Pick<RunOptions, 'view' | 'env' | 'principal' | 'place' | 'origin' | 'caller' | 'surface' | 'unit' | 'taint'>): boolean {
  const allow = admitted.action.allow;
  if (typeof allow !== 'string') return true;
  const frame: Frame = {
    rt,
    node,
    view: o.view,
    env: o.env,
    principal: o.principal,
    place: o.place,
    origin: o.origin,
    caller: o.caller,
    surface: o.surface,
    roots: { input: admitted.input },
    locals: {},
    cause: admitted.record,
    unit: o.unit,
    taint: o.taint,
    handler: false,
  };
  if (rt.taints(node, allow, true)) o.taint.on = true;
  return evalGuard(node, allow, scopeOf(frame), () => {});
}

/** Runs an action in its own savepoint. Throws `RuntimeError`; on failure nothing it wrote remains. */
export async function runAction(rt: Runtime, node: AppNode, name: string, rawInput: unknown, o: RunOptions): Promise<RunResult> {
  let invoke = o.admitted?.record ?? '';
  const finish = (error?: AppError, output?: unknown): void => {
    if (o.deferResult === true) return;
    const data: Record<string, unknown> = { action: name, part: node.path, phase: 'result' };
    if (error === undefined && output !== undefined && output !== null) data['output'] = o.taint.on ? REDACTED : output;
    rt.auditor.record({ kind: 'action', principal: o.principal, surface: o.surface, cause: invoke, data, ...(error === undefined ? {} : { error: recordable(error, o.taint) }) });
  };
  let pushed = false;
  try {
    let admitted = o.admitted;
    if (admitted === undefined) {
      admitted = admitAction(rt, node, name, rawInput, {
        ...o,
        patterns: o.unit.patterns,
        onRecord: (id) => {
          invoke = id;
          o.onRecord?.(id);
        },
      });
    } else {
      o.onRecord?.(invoke);
      // Access may have ended while the invocation waited for its turn.
      const caller = o.caller;
      if (o.external && caller !== null) {
        const still = node.path.length === 0 ? rt.accessCovers(caller.principal, 'action', name) : rt.holdsAccess(caller.principal, true);
        if (!still) throw new RuntimeError('grant.denied', `the caller's access to ${name} ended before it ran`);
      }
    }
    const { action, input } = admitted;
    const frame: Frame = {
      rt,
      node,
      view: o.view,
      env: o.env,
      principal: o.principal,
      place: o.place,
      origin: o.origin,
      caller: o.caller,
      surface: o.surface,
      roots: { input },
      locals: {},
      cause: invoke,
      unit: o.unit,
      taint: o.taint,
      handler: false,
    };
    // The refusal never carries the guard's text, which may describe state the caller cannot see.
    if (typeof action.allow === 'string' && !guard(frame, action.allow)) throw new RuntimeError('action.forbidden', `${name} is not allowed`);
    if (hasOwn(action, 'require')) notImplemented('require on an action');
    if (isObject(action.confirm)) notImplemented('confirm with a message');
    if (action.confirm === true && o.caller !== null) {
      // Reached inside other work: asked here, where the input is known. An approval given before
      // the invocation was queued is remembered under the same key.
      const key = confirmKey(node, name);
      if (!o.unit.confirmed.has(key)) {
        await askConfirmation(rt, o.caller, node, name, action, input, o.unit.stop);
        // The work does not go on once its session ended or the app stopped during the wait.
        if (!rt.workAlive(o.place, o.origin)) throw new RuntimeError('action.failed', 'the work was stopped: its session ended or the app stopped while it waited');
        o.unit.confirmed.add(key);
      }
    }
    o.view.push(new Layer());
    pushed = true;
    const r = await execSteps(frame, action.steps);
    const output = r.returned ? r.value : null;
    if (r.returned && action.output !== undefined) {
      const problem = typeProblem(node.model.linked, action.output, output, o.unit.patterns);
      if (problem !== undefined) throw new RuntimeError('action.failed', `${name} returned a value that does not match its output type (${problem})`);
    }
    o.view.raise({ node, name: `action:${name}`, payload: { input, output }, cause: invoke, tainted: o.taint.on });
    const layer = o.view.pop()!;
    pushed = false;
    layer.mergeInto(o.view.top);
    o.view.touch();
    finish(undefined, output);
    return { output, record: invoke, input };
  } catch (e) {
    if (pushed) o.view.pop();
    const err = toAppError(e);
    finish(err);
    if (e instanceof RuntimeError) throw e;
    throw new RuntimeError(err.code, err.message);
  }
}
