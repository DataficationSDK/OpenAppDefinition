/**
 * The step executor and invocation (core section 8). Runs steps against a
 * `View`, so every write lands in the current transaction layer and later
 * steps see it. Nested `run` steps push a savepoint layer that is merged on
 * success and dropped on failure. Failures are `RuntimeError`s carrying a
 * code from the core error list; `onError` and `orElse` handle them for
 * `call`, `run` and `code`.
 *
 * An invocation passes the checks of "Invoking an action" in order, however
 * the action is reached: the action exists, is not internal unless run from
 * the definition's own steps, and the caller's access covers it; its input;
 * `allow`; `require`; confirmation; then the steps. When a confirmation's
 * answer arrives, the first four are checked again.
 */
import { evaluateSelectors, hasSelectors, parsePath } from '@openappdefinition/expr';
import type { Questions, ResolvedSegment } from '@openappdefinition/expr';
import type { Action, ViewStateEntry } from '@openappdefinition/core';
import type { AppRef, GrantStore, Principal } from '@openappdefinition/grants';
import type { Auditor } from './audit.ts';
import { REDACTED, redactFields } from './audit.ts';
import type { Clock } from './clock.ts';
import { withTimeout } from './clock.ts';
import { ActionRefusal, CONFIRM_WORDS, REFUSED_WORDS, RuntimeError, actionRefusal, errorLabel, labelError, toAppError } from './errors.ts';
import { CLEAN, CLEAN_ENV, CLEAN_FIELDS, entryLabel, fieldLabel, fieldsFrom, fieldsOfValue, isClean, join, labelOfExpr, labelOfValue, labelledInput, readableLabel, viewLabel } from './labels.ts';
import type { Fields, Label, LabelEnv } from './labels.ts';
import type { AppError } from './errors.ts';
import { typeProblem, validateFields } from './fields.ts';
import { sendEvent } from './flows.ts';
import { applyWrite, checkFlows, freezeWrite, writeProblem } from './write.ts';
import type { AddedKeys, WriteCost, WriteOp } from './write.ts';
export { readAt } from './write.ts';
import type { CallOptions, Gate } from './gate.ts';
import type { AppNode } from './node.ts';
import type { Place } from './place.ts';
import { QuestionCache, questionsFor } from './questions.ts';
import type { RandomSource } from './random.ts';
import { buildScope, evalExpr, evalGuard, evalValue, personJson, textsOf } from './scope.ts';
import { placeText, settingOf } from './language.ts';
import { placeLanguage } from './requests.ts';
import type { PersonLanguages } from './language.ts';
import { Layer } from './state.ts';
import type { View } from './state.ts';
import { normalizePrincipal } from './principal.ts';
import type { ConfirmMessage, ConfirmPrompt, Navigation, Surface } from './types.ts';
import { deepEqual, deepFreeze, define, getAt, hasOwn, isObject, messageOf, own, toJson } from './util.ts';
import { PatternBudget, definitionTypeContext, doneMessageText } from '@openappdefinition/core';

/** What the executor needs from the session it runs in. */
export interface Runtime {
  readonly app: AppRef;
  readonly grants: GrantStore;
  readonly gate: Gate;
  readonly auditor: Auditor;
  readonly random: RandomSource;
  readonly maxSteps: number;
  /** Most values one outermost unit's writes may convert, check, compare and copy (see `write.ts`). */
  readonly maxWriteWork: number;
  readonly clock: Clock;
  /** Longest wait for a confirmation, in ms; a missing answer is a refusal. */
  readonly confirmTimeoutMs: number;
  capabilities(node: AppNode): Record<string, unknown>;
  diag(node: AppNode, message: string, code?: string): void;
  /** Whether a dynamic value (or, with `expression`, an expression) reads sensitive state of the node, directly or through derived state. */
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
  /** Signals aborted when work at a place, started from `origin`, must end. */
  stopSignals(place: Place, origin: Origin | null): AbortSignal[];
  /** Asks for a sourced entry to be read again for the person of a place (a `refresh` step of the unit); does not wait. */
  refresh(node: AppNode, name: string, place: Place, cause: string, unit: UnitState): void;
  /** Where a call the unit's steps make stands in its cascade (core section 9): the unit's level and the record of the work that started the cascade. */
  callChain(unit: UnitState, cause: string): { level: number; root: string };
  /**
   * How the person of a calling principal is asked to confirm an
   * invocation, or undefined when nobody can be asked (core section 8,
   * "Confirmation"). Never anyone but that person.
   */
  confirmer(caller: Caller): Confirmer | undefined;
  /** Who reads a question put to a person: the languages of a session of theirs, else the host's. */
  readingOf(personId: string): PersonLanguages;
}

/** Puts a confirmation to a person. Resolves true only for a clear yes. */
export type Confirmer = (prompt: ConfirmPrompt, signal: AbortSignal) => Promise<boolean>;

/**
 * A session's own surface that started a piece of work. For a person's
 * visual or voice surface, the work may hold a call for the answer to a
 * request only while this surface is still active (core section 6, "When a
 * request is asked"). As the starter of a cascade (`UnitState.starter`) it
 * may also be an agent's session, with `surface` `agent`: its person is
 * asked, on a surface of their own.
 */
export interface Origin {
  session: { readonly id: string; readonly principal: Principal; isActive(): boolean; live(): boolean; readonly disposed: boolean; readonly ended: AbortController };
  surface: Surface;
}

/** A person or agent who started the outermost unit, for confirmation. */
export interface Caller {
  principal: Principal;
  surface: Surface | null;
  /** The callback the person's surface gave; used only for a person's own invocation. */
  confirm?: (prompt: ConfirmPrompt, signal: AbortSignal) => Promise<boolean>;
}

/** Shared by every frame of one outermost unit. */
export interface UnitState {
  steps: number;
  /** What the unit's writes did so far, counted as `write.ts` says. */
  writes: number;
  navigations: Navigation[] | null;
  /**
   * For a visual handler: where the `done` message of an action its own
   * `run` steps ran is kept, the last one said replacing the one before.
   */
  said?: { done?: DoneWords };
  /** The `navigate` steps of an embedded part view's handler, which do nothing. */
  ignoredNavigations?: Navigation[];
  /** One pattern budget for every value checked in the unit. */
  patterns: PatternBudget;
  /** `user` of each node and principal, looked up once per unit. */
  users: Map<string, Record<string, unknown>>;
  /** `grants` of each node and principal, looked up once per unit and forgotten when an answer changes. */
  grants: Map<string, Record<string, unknown>>;
  /** Aborted when the session whose handle started the work is ending: the work's waits end. */
  stop?: AbortSignal;
  /** Answers to `can` and `canSend` while the state they were given for is unchanged. */
  questions?: { view: View; generation: number; who: string; cache: QuestionCache };
  /**
   * How many levels below the work that started its cascade the steps now
   * running are (core section 9): a rule's level while its steps run, the
   * level of a read for the unit of its result, 0 otherwise. A `refresh`
   * step asks for a read one level deeper.
   */
  depth: number;
  /**
   * The session whose own act started the cascade the unit belongs to: a
   * person's active visual or voice surface, or an agent's call. Every call
   * of the cascade, whatever step makes it and at any depth, may hold for
   * the answer to an unanswered request as that act would (core section 6,
   * "When a request is asked"). Nothing else follows from it: not the
   * principal acting, not confirmation, not `env.surface`, not the cause.
   */
  starter?: Origin | undefined;
  /**
   * Whether the work has changed anything yet: written to stored state,
   * sent a flow event, raised an app event, or called an operation whose
   * effect is not `read`. Writes to a visual handler's view state do not
   * count. Until it has, a wait on a person suspends the work (`suspend`).
   */
  changed: boolean;
  /**
   * Present while the steps of work a person or an agent started run (an
   * invocation, a visual handler), and never while its rules run. Ends the
   * unit with nothing to commit, so other work on the instance goes on,
   * while `take` waits on a person outside it; then continues the work in a
   * new unit with what `take` gave (`Instance.suspendWork`). Only for work
   * that has changed nothing (`mayWait`).
   */
  suspend?: Suspend;
  /**
   * The checks 1, 3 and 4 of every action the steps now running are inside,
   * outermost first. When work continues after a wait on a person, each is
   * made again against the state as it is then.
   */
  inside: (() => void)[];
  /**
   * Set once the work continued after a wait on a person: the environment
   * of the unit it continues in, which every frame of the work sees
   * (`envOf`), and the environment made from it for each frame's own.
   */
  env?: Record<string, unknown>;
  envs?: WeakMap<object, Record<string, unknown>>;
}

/**
 * Waits on a person without holding the instance: the unit ends with
 * nothing to commit while `take` runs, and the work continues in a new unit
 * with what `take` gave, or its failure.
 */
export type Suspend = <T>(take: () => Promise<T>) => Promise<T>;

/** A fresh unit state. */
export function newUnit(): UnitState {
  return { steps: 0, writes: 0, navigations: null, patterns: new PatternBudget(), users: new Map(), grants: new Map(), depth: 0, changed: false, inside: [] };
}

/**
 * Whether the work running may wait on a person now: it is the work a
 * person or an agent started (not a rule, a flow's steps or a timer), and
 * it has changed nothing yet. Work that may not wait never holds the
 * instance for a person: an interactive call fails with
 * `capability.unavailable` and a confirmation with `action.declined`.
 */
export function mayWait(unit: UnitState): boolean {
  return unit.suspend !== undefined && unit.depth === 0 && !unit.changed;
}

/**
 * The environment a frame's expressions see. Once the work continued after
 * a wait on a person, that is the environment of the unit it continues in
 * (`env.now` is the time of continuing), with the frame's own `surface` and
 * `invocation`.
 */
export function envOf(frame: Pick<Frame, 'env' | 'unit'>): Record<string, unknown> {
  const now = frame.unit.env;
  if (now === undefined || frame.env === now) return frame.env;
  const envs = (frame.unit.envs ??= new WeakMap());
  let e = envs.get(frame.env);
  if (e === undefined) {
    e = deepFreeze({ ...now, surface: frame.env['surface'] ?? null, invocation: frame.env['invocation'] ?? null });
    envs.set(frame.env, e);
  }
  return e;
}

/** The element a collection flow's steps work on: written through to the collection. */
export interface FlowItem {
  kind: 'flow';
  flow: string;
  key: unknown;
}

export type ItemRef = { kind: 'value'; value: unknown } | FlowItem;

/**
 * The state of one visit of a view (core section 12.2), as a visual
 * handler's steps read and write it. The presenter holds it; a handler works
 * on a copy and returns it only when it succeeds.
 */
export interface ViewStateCell {
  view: string;
  /** The view's state entries as declared. */
  entries: Record<string, ViewStateEntry>;
  /** The view's input values. */
  inputs: Record<string, unknown>;
  /** The current value of each view state entry. Replaced, never changed in place. */
  values: Record<string, unknown>;
}

/** The message recorded in place of an error message computed from a sensitive value. */
export const WITHHELD = 'the message is withheld because it was computed from sensitive values';

/**
 * An error as it may be recorded (core section 7.3): its message is
 * withheld when it was computed from a sensitive value (its label, or
 * `extra`), and recorded in full otherwise.
 */
export function recordable(error: AppError, extra: Label = CLEAN): AppError {
  return isClean(errorLabel(error)) && isClean(extra) ? error : { code: error.code, message: WITHHELD };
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
  roots: { input?: unknown; event?: unknown; view?: unknown; error?: unknown; output?: unknown };
  locals: Record<string, unknown>;
  item?: ItemRef;
  index?: number;
  cause: string;
  unit: UnitState;
  /** What the names in scope were computed from that is sensitive (see `labels.ts`). */
  labels: LabelEnv;
  /** True for the steps of a visual handler: `run` steps there are external invocations. */
  handler: boolean;
  /** The steps run inside an action whose confirmation was obtained: an action with `confirm` they run is not asked about again. */
  confirmed: boolean;
  /** The view state of a visual handler's view, read and written as `view.<name>`. */
  viewState?: ViewStateCell;
}

export type StepsOutcome = { returned: false } | { returned: true; value: unknown; label: Label };

/** A failure no `onError` or `orElse` handles: the work ends with it. */
export class EndsWork extends RuntimeError {}

/** A failure no `onError` may catch: the unit exceeded a host limit. */
export class LimitError extends EndsWork {}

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

/** `view` as a handler sees it: the view's inputs and its view state. */
export function viewRoot(cell: ViewStateCell): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(cell.inputs)) define(out, k, cell.inputs[k]);
  for (const k of Object.keys(cell.entries)) define(out, k, hasOwn(cell.values, k) ? cell.values[k] : null);
  return out;
}

export function scopeOf(frame: Frame): Record<string, unknown> {
  const parts: Parameters<typeof buildScope>[2] = {
    env: envOf(frame),
    user: frame.rt.userOf(frame.node, frame.principal, frame.unit),
    grants: frame.rt.grantsOf(frame.node, frame.principal, frame.unit),
    locals: frame.locals,
  };
  if ('input' in frame.roots) parts.input = frame.roots.input;
  if ('event' in frame.roots) parts.event = frame.roots.event;
  if (frame.viewState !== undefined) parts.view = viewRoot(frame.viewState);
  else if ('view' in frame.roots) parts.view = frame.roots.view;
  if ('error' in frame.roots) parts.error = frame.roots.error;
  if ('output' in frame.roots) parts.output = frame.roots.output;
  if (frame.item !== undefined) {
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

/**
 * The answers to `can` and `canSend` for the principal acting in a frame,
 * against the state the frame sees. Answers are kept while that state, the
 * principal, the place and the surface do not change.
 */
export function questionsOf(frame: Frame): Questions {
  const u = frame.unit;
  // Never served to another principal, place or surface: a rule's frame acts as the app, an action's as the caller.
  const env = envOf(frame);
  const who = JSON.stringify([frame.principal, frame.place.key, env['surface'] ?? null]);
  if (u.questions === undefined || u.questions.view !== frame.view || u.questions.generation !== frame.view.generation || u.questions.who !== who) {
    u.questions = { view: frame.view, generation: frame.view.generation, who, cache: new QuestionCache() };
  }
  return questionsFor({
    node: frame.node,
    view: frame.view,
    env,
    user: (n) => frame.rt.userOf(n, frame.principal, u),
    grants: (n) => frame.rt.grantsOf(n, frame.principal, u),
    capabilities: (n) => frame.rt.capabilities(n),
    patterns: u.patterns,
    cache: u.questions.cache,
  });
}

/** Evaluates a dynamic value; an error it fails with carries the label of everything the value reads. */
function value(frame: Frame, v: unknown): unknown {
  try {
    return evalValue(frame.node, v, scopeOf(frame), { effects: frame.rt.random, questions: questionsOf(frame) });
  } catch (e) {
    throw labelError(e, labelOfValue(frame.node, v, frame.labels, true));
  }
}

/** What a dynamic value is computed from that is sensitive, in a frame. */
function labelOf(frame: Frame, v: unknown): Label {
  return labelOfValue(frame.node, v, frame.labels);
}

/** What the selectors of a path read that is sensitive. */
export function selectorLabel(frame: Frame, path: string): Label {
  try {
    const segs = frame.node.model.compiler.path(path);
    return join(...segs.map((x) => (typeof x === 'string' ? CLEAN : labelOfExpr(frame.node, x.expr, frame.labels, true))));
  } catch {
    return readableLabel(frame.node);
  }
}

/** What the value at the root of a write target is computed from: the entry written, `item`, or view state. */
function targetLabel(frame: Frame, path: string): Label {
  const [root, name] = path.split(/[.[]/, 2);
  if (root === 'state') return entryLabel(frame.node, name);
  if (root === 'item') return join(frame.labels.item, Object.hasOwn(frame.labels.locals, 'item') ? frame.labels.locals['item'] : undefined);
  if (root === 'view') return viewLabel(frame.labels.view, name);
  return CLEAN;
}

/** Writes through a path; a failure carries the label of the value written and of the selectors. */
function write(frame: Frame, path: string, op: WriteOp, label: Label): void {
  try {
    writePath(frame, path, op);
  } catch (e) {
    throw labelError(e, join(label, selectorLabel(frame, path)));
  }
}

/**
 * A condition. `ask: false` for the guards `can` and `canSend` evaluate
 * (an action's `allow` and `require`), where they would ask themselves.
 */
function guard(frame: Frame, source: string, extra?: Partial<Frame>, ask = true): boolean {
  const f = extra === undefined ? frame : { ...frame, ...extra };
  return evalGuard(f.node, source, scopeOf(f), (m) => frame.rt.diag(frame.node, m, 'expression.error'), ask ? questionsOf(f) : undefined);
}

function invalid(message: string): never {
  throw new RuntimeError('state.invalidValue', message);
}

/**
 * A value bound to a local name: copied as plain data within the copy
 * limits and frozen, so a chain of `let` steps cannot build a value larger
 * than those limits however its values refer to each other.
 */
function local(v: unknown, what: string): unknown {
  try {
    return deepFreeze(toJson(v));
  } catch (e) {
    throw new RuntimeError('action.failed', `${what} is not data that can be kept: ${messageOf(e)}`);
  }
}

/** Number of code points of a string, counted only up to `max + 1`. */
function codePoints(s: string, max: number): number {
  let n = 0;
  for (const _ of s) if (++n > max) break;
  return n;
}

// Paths

/**
 * A path resolved for writing: its root, and the names and selectors after
 * it, with each selector's expression evaluated in the scope of the step or
 * binding that holds the path (left to right, each with its own budget).
 */
function resolvePath(frame: Frame, path: string): ResolvedSegment[] {
  let segs;
  try {
    segs = frame.node.model.compiler.path(path);
  } catch (e) {
    throw new RuntimeError('expression.syntax', `${JSON.stringify(path)} is not a path: ${messageOf(e)}`);
  }
  if (!hasSelectors(segs)) return segs as string[];
  try {
    const scope = scopeOf(frame);
    const texts = textsOf(frame.node, scope);
    return evaluateSelectors(segs, scope, { questions: questionsOf(frame), ...(texts === undefined ? {} : { texts }) });
  } catch (e) {
    const err = toAppError(e, 'expression.error');
    throw new RuntimeError(err.code, `a selector in ${path} could not be evaluated: ${err.message}`);
  }
}

/** The names of a resolved path before its first selector. */
function namesBefore(segs: readonly ResolvedSegment[]): string[] {
  const out: string[] = [];
  for (const s of segs) {
    if (typeof s !== 'string') break;
    out.push(s);
  }
  return out;
}

/** The counter of what the unit's writes do, failing the unit beyond `maxWriteWork`. */
export function writeCost(rt: Pick<Runtime, 'maxWriteWork'>, unit: UnitState): WriteCost {
  return {
    add(n: number) {
      unit.writes += n;
      if (unit.writes > rt.maxWriteWork) throw new LimitError('action.failed', `the work wrote more than ${rt.maxWriteWork} values`);
    },
  };
}

export interface WriteOptions {
  /** The flow's own write of one element's state field, as a transition takes it. */
  flowOwn?: { flow: string; key: unknown };
}

/**
 * Writes to a path (core section 8.1, "Write targets"): `state.<stored>...`;
 * in a collection flow's steps, `item...`, written through to the element;
 * in a visual handler, `view.<state entry>...`. A path may select list
 * elements with selectors. See `write.ts` for what a write costs.
 */
export function writePath(frame: Frame, path: string, op: WriteOp, opts: WriteOptions = {}): void {
  const segs = resolvePath(frame, path);
  const node = frame.node;
  if (segs[0] === 'state') {
    const name = segs[1];
    const entry = typeof name === 'string' ? node.model.entries.get(name) : undefined;
    if (typeof name !== 'string' || entry === undefined || entry.kind !== 'stored') throw new RuntimeError('state.readonly', `${path} is not stored state`);
    // Shared state changes only through actions, so every change passes an `allow` (core section 8.1).
    if (frame.handler && entry.scope === 'shared') throw new RuntimeError('state.readonly', `state.${name} is shared and is changed only by actions; run an action from the handler`);
    const rest = segs.slice(2);
    if (node.isDriven([name, ...namesBefore(rest)])) throw new RuntimeError('state.readonly', `${path} is an input driven by the parent app`);
    commitEntry(frame, name, rest, op, path, opts);
    return;
  }
  if (segs[0] === 'item' && frame.item?.kind === 'flow') {
    const found = flowElement(frame, frame.item);
    const c = node.model.flows.get(frame.item.flow)?.collection;
    if (found === undefined || c === undefined) throw new RuntimeError('action.failed', `the ${frame.item.flow} instance is no longer in its collection`);
    // The element, found by its key as the flow finds it: a write through `item` is a write into that element.
    const rest: ResolvedSegment[] = [...c.path, { field: c.key, value: own(found.element, c.key) }, ...segs.slice(1)];
    commitEntry(frame, found.entry, rest, op, path, opts);
    return;
  }
  if (segs[0] === 'view' && frame.viewState !== undefined) {
    writeViewState(frame, frame.viewState, segs, op, path);
    return;
  }
  throw new RuntimeError('state.readonly', `${path} is not a write target here`);
}

/** A write to view state: only a declared entry of the view, and only a value of its type. */
export function writeViewState(frame: Pick<Frame, 'node' | 'unit' | 'rt'>, cell: ViewStateCell, segs: readonly ResolvedSegment[], op: WriteOp, path: string): void {
  const name = segs[1];
  const entry = typeof name === 'string' ? own(cell.entries, name) : undefined;
  if (typeof name !== 'string' || !isObject(entry)) throw new RuntimeError('state.readonly', `${path} is not view state of the view ${cell.view}`);
  const cost = writeCost(frame.rt, frame.unit);
  const rest = segs.slice(2);
  const applied = applyWrite(hasOwn(cell.values, name) ? cell.values[name] : null, rest, op, path, cost);
  const problem = writeProblem(frame.node, (entry as unknown as ViewStateEntry).type, rest, applied, op, frame.unit.patterns, cost);
  if (problem !== undefined) invalid(`the value for ${path} does not match the type of view.${name} (${problem})`);
  freezeWrite(applied);
  const values: Record<string, unknown> = {};
  for (const k of Object.keys(cell.values)) define(values, k, cell.values[k]);
  define(values, name, applied.root);
  cell.values = values;
}

function commitEntry(frame: Frame, name: string, rest: ResolvedSegment[], op: WriteOp, path: string, opts: WriteOptions): void {
  const entry = frame.node.model.entries.get(name)!;
  const cost = writeCost(frame.rt, frame.unit);
  const before = frame.view.raw(frame.node, name);
  const applied = applyWrite(before, rest, op, path, cost);
  const own_ = opts.flowOwn;
  const ownKey = own_ === undefined ? undefined : JSON.stringify(own_.key ?? null);
  const added: AddedKeys = new Map();
  const flows = checkFlows(frame.node, name, before, rest, applied, op, own_ === undefined ? undefined : (flow, key) => flow === own_.flow && key === ownKey, cost, added);
  if (flows !== undefined) throw new RuntimeError('flow.fieldWrite', `${path}: ${flows.problem}`);
  const problem = writeProblem(frame.node, entry.type, rest, applied, op, frame.unit.patterns, cost);
  if (problem !== undefined) invalid(`the value for ${path} does not match the type of state.${name} (${problem})`);
  freezeWrite(applied);
  frame.unit.changed = true;
  // The record of the change names the work whose step wrote it, such as a nested action.
  frame.view.write(frame.node, name, applied.root, frame.cause, added);
}

function count(frame: Frame): void {
  if (++frame.unit.steps > frame.rt.maxSteps) throw new LimitError('action.failed', `the work ran more than ${frame.rt.maxSteps} steps`);
}

/** Runs a list of steps. Locals bound by `as` and `let` are visible to the steps after them in this list. */
export async function execSteps(frame: Frame, steps: unknown): Promise<StepsOutcome> {
  if (!Array.isArray(steps)) return { returned: false };
  let locals = frame.locals;
  let labels = frame.labels;
  for (const step of steps) {
    const f: Frame = locals === frame.locals ? frame : { ...frame, locals, labels };
    const r = await execStep(f, step);
    if (r.kind === 'return') return { returned: true, value: r.value, label: r.label };
    if (r.kind === 'bind') {
      // Copying the names in scope costs their number, which the definition bounds; the values are shared.
      locals = { ...locals };
      define(locals, r.name, r.value);
      const named = { ...labels.locals };
      define(named, r.name, r.label);
      labels = { ...labels, locals: named };
    }
  }
  return { returned: false };
}

type StepResult = { kind: 'next' } | { kind: 'return'; value: unknown; label: Label } | { kind: 'bind'; name: string; value: unknown; label: Label };

const NEXT: StepResult = { kind: 'next' };

/** Steps a visual handler never runs, at any depth: every outside effect, flow event and app event starts in an action (core section 12.2). */
const NOT_IN_HANDLERS = ['call', 'code', 'send', 'emit', 'return'] as const;

async function execStep(frame: Frame, step: unknown): Promise<StepResult> {
  count(frame);
  if (!isObject(step)) throw new RuntimeError('action.failed', 'a step is not an object');
  if (frame.handler) {
    const kind = NOT_IN_HANDLERS.find((k) => k in step);
    if (kind !== undefined) throw new RuntimeError('action.failed', `a visual handler may not hold a ${kind} step; it runs an action that holds it instead`);
  }
  if ('set' in step) {
    write(frame, String(step['set']), { kind: 'set', value: value(frame, step['to']) }, labelOf(frame, step['to']));
    return NEXT;
  }
  if ('append' in step) {
    write(frame, String(step['append']), { kind: 'append', value: value(frame, step['value']) }, labelOf(frame, step['value']));
    return NEXT;
  }
  if ('remove' in step) {
    const where = String(step['where']);
    // In `where`, `item` and `index` are the element under test; a failing `where` counts as false.
    // Each element's `where` is evaluated as a step's expressions are, and counts as a step.
    write(frame, String(step['remove']), {
      kind: 'remove',
      keep: (el, i) => {
        count(frame);
        return !guard(frame, where, { item: { kind: 'value', value: el }, index: i });
      },
    }, CLEAN);
    return NEXT;
  }
  if ('patch' in step) {
    const path = String(step['patch']);
    const where = step['where'];
    if (typeof where === 'string') {
      // `item` and `index` in `where` and `with` are the element being patched, computed from what holds it.
      const labels: LabelEnv = { ...frame.labels, item: targetLabel(frame, path) };
      write(frame, path, {
        kind: 'mergeWhere',
        pick: (el, i) => {
          count(frame);
          const at: Partial<Frame> = { item: { kind: 'value', value: el }, index: i };
          if (!guard(frame, where, at)) return undefined;
          const w = value({ ...frame, ...at, labels }, step['with']);
          if (!isObject(w)) invalid(`the patch for ${path} is not an object`);
          return w;
        },
      }, labelOfValue(frame.node, step['with'], labels));
    } else {
      const w = value(frame, step['with']);
      if (!isObject(w)) invalid(`the patch for ${path} is not an object`);
      write(frame, path, { kind: 'merge', with: w }, labelOf(frame, step['with']));
    }
    return NEXT;
  }
  if ('let' in step) {
    const name = String(step['let']);
    return { kind: 'bind', name, value: local(value(frame, step['to']), `the value of ${name}`), label: labelOf(frame, step['to']) };
  }
  if ('call' in step || 'run' in step || 'code' in step) return guarded(frame, step);
  if ('refresh' in step) {
    refreshStep(frame, String(step['refresh']));
    return NEXT;
  }
  if ('send' in step) {
    const payload = step['with'] === undefined ? null : value(frame, step['with']);
    const key = step['key'] === undefined ? undefined : value(frame, step['key']);
    // A transition changes the flow, and its steps run after that change: none of them waits on a person.
    frame.unit.changed = true;
    await sendEvent(frame, String(step['to']), String(step['send']), key, payload, { payload: fieldsOfValue(frame.node, step['with'], frame.labels), key: labelOf(frame, step['key']) });
    return NEXT;
  }
  if ('emit' in step) {
    const payload = step['with'] === undefined ? null : value(frame, step['with']);
    frame.unit.changed = true;
    frame.view.raise({ node: frame.node, name: String(step['emit']), payload, cause: frame.cause, labels: fieldsOfValue(frame.node, step['with'], frame.labels) });
    return NEXT;
  }
  if ('if' in step) {
    const ok = guard(frame, String(step['if']));
    const r = await execSteps(frame, ok ? step['then'] : step['else']);
    return r.returned ? { kind: 'return', value: r.value, label: r.label } : NEXT;
  }
  if ('each' in step) {
    let list: unknown;
    try {
      list = evalExpr(frame.node, String(step['each']), scopeOf(frame), { effects: frame.rt.random, questions: questionsOf(frame) });
    } catch (e) {
      throw labelError(e, labelOfExpr(frame.node, String(step['each']), frame.labels, true));
    }
    // Each element, and a name bound to it, is computed from the list.
    const itemLabel = labelOfExpr(frame.node, String(step['each']), frame.labels);
    if (!Array.isArray(list)) throw new RuntimeError('expression.error', `type: each needs a list, got ${list === null ? 'null' : typeof list}`);
    const as = typeof step['as'] === 'string' ? step['as'] : undefined;
    const indexAs = typeof step['indexAs'] === 'string' ? step['indexAs'] : undefined;
    for (let i = 0; i < list.length; i++) {
      // `item` hides an outer `item` unless `as` names the element; `index` likewise unless `indexAs` names the position.
      const f: Frame = indexAs === undefined ? { ...frame, index: i } : { ...frame };
      if (as === undefined) {
        f.item = { kind: 'value', value: list[i] };
        f.labels = { ...frame.labels, item: itemLabel };
      }
      if (as !== undefined || indexAs !== undefined) f.locals = { ...frame.locals };
      if (as !== undefined) {
        define(f.locals, as, list[i]);
        const named = { ...frame.labels.locals };
        define(named, as, itemLabel);
        f.labels = { ...frame.labels, locals: named };
      }
      if (indexAs !== undefined) define(f.locals, indexAs, i);
      const r = await execSteps(f, step['do']);
      if (r.returned) return { kind: 'return', value: r.value, label: r.label };
    }
    return NEXT;
  }
  if ('return' in step) return { kind: 'return', value: value(frame, step['return']), label: labelOf(frame, step['return']) };
  if ('fail' in step) {
    let message: string;
    let by: 'app' | 'host' = 'app';
    let label = labelOf(frame, step['message']);
    try {
      const m = value(frame, step['message']);
      message = typeof m === 'string' ? m : JSON.stringify(m);
    } catch (e) {
      message = `(the message could not be evaluated: ${messageOf(e)})`;
      by = 'host';
      label = errorLabel(e);
    }
    throw labelError(new RuntimeError(String(step['fail']), message, by), label);
  }
  if ('navigate' in step) {
    if (!frame.handler || frame.unit.navigations === null) throw new RuntimeError('action.failed', 'navigate is only available in visual handlers');
    const target = String(step['navigate']);
    const input = target === 'back' ? null : step['with'] === undefined ? {} : value(frame, step['with']);
    // An embedded part view cannot change the app's view: its navigation does nothing.
    if (frame.node.path.length > 0) {
      frame.rt.diag(frame.node, `a handler of ${frame.node.label} asked to navigate to ${target}; an embedded view does not navigate`, 'view.navigate');
      (frame.unit.ignoredNavigations ??= []).push({ target, input });
      return NEXT;
    }
    frame.unit.navigations.push({ target, input });
    return NEXT;
  }
  throw new RuntimeError('action.failed', 'a step has no known kind');
}

/** A `refresh` step: the acting person's value of a sourced entry is read again, after this work; nothing waits for it. */
function refreshStep(frame: Frame, path: string): void {
  let segs: string[];
  try {
    segs = parsePath(path);
  } catch (e) {
    throw new RuntimeError('expression.syntax', `${JSON.stringify(path)} is not a path: ${messageOf(e)}`);
  }
  const name = segs[1];
  const entry = segs[0] === 'state' && segs.length === 2 && name !== undefined ? frame.node.model.entries.get(name) : undefined;
  if (entry === undefined || entry.kind !== 'sourced') throw new RuntimeError('action.failed', `${path} is not a sourced entry, so it cannot be refreshed`);
  frame.rt.refresh(frame.node, entry.name, frame.place, frame.cause, frame.unit);
}

/** `call`, `run` and `code`, with `onError` and `orElse` (core section 8.1, "Failures"). */
async function guarded(frame: Frame, step: Record<string, unknown>): Promise<StepResult> {
  const as = typeof step['as'] === 'string' ? step['as'] : undefined;
  const onError = Array.isArray(step['onError']) ? step['onError'] : undefined;
  const orElse = hasOwn(step, 'orElse');
  let out: unknown;
  // What the step's input was computed from: a `call` or `code` output, and a failure of either, carries it.
  let inLabel: Label = CLEAN;
  let outLabel: Label = CLEAN;
  try {
    const input = step['with'] === undefined ? {} : value(frame, step['with']);
    // Each field of the input is recorded in full unless it was computed from a sensitive value.
    const inFields = 'call' in step || 'code' in step ? fieldsOfValue(frame.node, step['with'], frame.labels) : CLEAN_FIELDS;
    inLabel = fieldLabel(inFields, undefined);
    if ('call' in step) {
      let once: string | undefined;
      if (hasOwn(step, 'once')) {
        const key = value(frame, step['once']);
        const n = typeof key === 'string' ? codePoints(key, 200) : 0;
        // A key that is not a string of 1 to 200 code points fails the step; the operation is not called.
        if (typeof key !== 'string' || n < 1 || n > 200) throw new RuntimeError('capability.failed', `the once key of ${String(step['call'])} must be a string of 1 to 200 characters`);
        once = key;
      }
      const ref = String(step['call']);
      const op = frame.rt.gate.operationOf(frame.node, ref);
      // Whether the work may still wait on a person, decided before the call itself counts as a change.
      const wait = mayWait(frame.unit);
      if (op !== undefined && op.effect !== 'read') frame.unit.changed = true;
      const opts: CallOptions = {
        principal: frame.principal,
        place: frame.place,
        origin: frame.origin,
        starter: frame.unit.starter ?? null,
        surface: frame.surface,
        cause: frame.cause,
        env: envOf(frame),
        inputLabels: inFields,
        patterns: frame.unit.patterns,
        chain: frame.rt.callChain(frame.unit, frame.cause),
        held: true,
        ...(wait ? { suspend: frame.unit.suspend! } : {}),
        ...(frame.unit.stop === undefined ? {} : { stop: frame.unit.stop }),
        ...(once === undefined
          ? {}
          : {
              once: {
                key: once,
                // A recorded output that was computed from sensitive values is protected as the original was.
                tainted: () => {
                  outLabel = join(outLabel, readableLabel(frame.node));
                },
              },
            }),
      };
      if (op?.interactive === true && wait) {
        // The person's step is taken while the work holds nothing; the work continues with what they gave.
        const { suspend: _, ...outside } = opts;
        out = await frame.unit.suspend!(() => frame.rt.gate.call(frame.node, ref, input, { ...outside, held: false }));
      } else {
        out = await frame.rt.gate.call(frame.node, ref, input, opts);
      }
      outLabel = join(outLabel, inLabel);
    } else if ('code' in step) {
      out = await frame.rt.gate.runCode(frame.node, String(step['code']), input, { principal: frame.principal, place: frame.place, origin: frame.origin, surface: frame.surface, cause: frame.cause, inputLabels: inFields, patterns: frame.unit.patterns });
      outLabel = inLabel;
    } else {
      const r = await runStep(frame, String(step['run']), input, fieldsOfValue(frame.node, step['with'], frame.labels));
      out = local(r.output, `the output of ${String(step['run'])}`);
      outLabel = r.label;
    }
  } catch (e) {
    labelError(e, join(inLabel, outLabel));
    if (e instanceof EndsWork || (onError === undefined && !orElse)) throw e;
    // Work whose session ended, or whose app stopped, is not carried on by handling its failure.
    if (frame.unit.stop?.aborted === true || !frame.rt.workAlive(frame.place, frame.origin)) throw e;
    const error: AppError = toAppError(e);
    const f: Frame = { ...frame, roots: { ...frame.roots, error }, labels: { ...frame.labels, error: errorLabel(error) } };
    // The `onError` steps run first; a failure inside them fails the action.
    if (onError !== undefined) {
      const r = await execSteps(f, onError);
      if (r.returned) return { kind: 'return', value: r.value, label: r.label };
    }
    // Then `as` is `orElse`, evaluated with `error` in scope, or null without it.
    const fallback = orElse ? local(value(f, step['orElse']), 'the value of orElse') : null;
    return as === undefined ? NEXT : { kind: 'bind', name: as, value: fallback, label: orElse ? labelOf(f, step['orElse']) : CLEAN };
  }
  return as === undefined ? NEXT : { kind: 'bind', name: as, value: out, label: outLabel };
}

async function runStep(frame: Frame, target: string, input: unknown, inputLabels: Fields): Promise<{ output: unknown; label: Label }> {
  const dot = target.indexOf('.');
  let node = frame.node;
  let name = target;
  if (dot >= 0) {
    const child = node.children.get(target.slice(0, dot));
    name = target.slice(dot + 1);
    if (child === undefined || !child.model.exportedActions.has(name)) {
      // From a handler, a run is the person's own invocation and is refused as any other is.
      if (frame.handler) throw actionRefusal();
      throw new RuntimeError('action.failed', `${target} is not an exported action of a part`);
    }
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
    inputLabels,
    external: frame.handler,
    fromHandler: frame.handler,
    confirmed: frame.confirmed,
    // A handler's run of its own definition's action is the person's own invocation, which hears what was done; a part's action gives its output only.
    saysDone: frame.handler && dot < 0 && frame.unit.said !== undefined,
  });
  if (r.done !== undefined && frame.unit.said !== undefined) frame.unit.said.done = r.done;
  return { output: r.output, label: r.label };
}

export interface RunOptions {
  view: View;
  /** The environment the action sees: `env.surface` and `env.invocation` of the outermost invocation. */
  env: Record<string, unknown>;
  principal: Principal;
  place: Place;
  origin: Origin | null;
  caller: Caller | null;
  surface: Surface | null;
  cause: string;
  unit: UnitState;
  /** What the fields of the input were computed from that is sensitive (a `run` step's `with`); nothing when not given. */
  inputLabels?: Fields;
  /** Called from outside the definition (a surface, an agent, a visual handler): access is checked and `internal` actions are refused unless from a handler. */
  external: boolean;
  /** The caller is a visual handler of this definition, which may run internal actions. */
  fromHandler?: boolean;
  /**
   * Confirmation is not asked: it was obtained for this invocation before
   * it was queued, or the action is run by the steps of an action whose
   * confirmation was obtained.
   */
  confirmed?: boolean;
  /** Leave the result record to the caller, which knows the final outcome after rules run. */
  deferResult?: boolean;
  /** Receives the id of the invocation record as soon as it is written. */
  onRecord?: (id: string) => void;
  /**
   * The invocation is from outside, by whoever hears what was done: its
   * `done` message is evaluated once its steps succeed. Never set for an
   * action that another action, a rule or a flow runs.
   */
  saysDone?: boolean;
  /**
   * The invocation was already admitted (`admitAction`) before it was
   * queued: its record is written, access was used and the input is
   * validated. Access is checked again, without using it, in case it ended
   * while the invocation waited.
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
  /** What the output was computed from that is sensitive. */
  label: Label;
  /** The action's `done` message, for an invocation that says it (`RunOptions.saysDone`) and has one. */
  done?: DoneWords;
}

/** A `done` message as evaluated: the cleaned text, and what it was computed from that is sensitive. */
export interface DoneWords {
  text: string;
  label: Label;
}

/**
 * The `done` message of an action whose steps succeeded (core section 8,
 * "Saying it was done"): evaluated once, with the roots `allow` sees, the
 * state as the steps left it and `output`, without effects. One that cannot
 * be evaluated, is not text or is empty once cleaned is no message, and the
 * runtime reports it as a failing expression; the action has still succeeded.
 */
function doneWords(frame: Frame, name: string, action: Action, output: unknown, outputLabel: Label): DoneWords | undefined {
  const message = isObject(action.done) ? own(action.done, 'message') : undefined;
  if (message === undefined) return undefined;
  // `output` is read as a name whose label is the output's, so a message that reads it carries what the output was computed from.
  const f: Frame = { ...frame, roots: { ...frame.roots, output }, labels: { ...frame.labels, locals: { ...frame.labels.locals, output: outputLabel } } };
  let v: unknown;
  try {
    v = evalValue(f.node, message, scopeOf(f), { questions: questionsOf(f) });
  } catch (e) {
    frame.rt.diag(frame.node, `the done message of ${name} could not be evaluated, so nothing was said: ${messageOf(e)}`, 'expression.error');
    return undefined;
  }
  const text = doneMessageText(v);
  if (text === undefined) {
    frame.rt.diag(frame.node, `the done message of ${name} is ${typeof v === 'string' ? 'empty' : 'not text'}, so nothing was said`, 'expression.error');
    return undefined;
  }
  return { text, label: labelOfValue(f.node, message, f.labels) };
}

function recordedInput(node: AppNode, name: string, input: unknown): unknown {
  const fields = node.model.sensitiveInputs.get(name);
  return fields === undefined ? input : redactFields(input, fields);
}

/**
 * The name access gives an action by (core section 6.1), or undefined for an
 * action access cannot name: the root's actions that are not `internal`, and
 * an action a part of the root exports, as `part.action`.
 */
function accessName(node: AppNode, name: string, action: Action): string | undefined {
  if (action.internal === true) return undefined;
  if (node.path.length === 0) return name;
  if (node.path.length === 1 && node.model.exportedActions.has(name)) return `${node.path[0]}.${name}`;
  return undefined;
}

/**
 * Check 1 for a caller from outside the definition, without using the
 * access: the action exists, is not `internal` (unless run from the
 * definition's own visual handler), and the caller holds access to it where
 * access names it. An action access cannot name is reached only from the
 * visual handlers of the definition that holds it (or from the parts it
 * holds), by a principal that holds access to the instance.
 */
function checkOne(rt: Runtime, node: AppNode, name: string, action: Action | undefined, o: Pick<RunOptions, 'external' | 'fromHandler' | 'caller'>): string | null | false {
  if (!isObject(action)) return false;
  if (!o.external) return null;
  const caller = o.caller;
  if (caller === null) return false;
  const named = accessName(node, name, action);
  if (named === undefined) return o.fromHandler === true && rt.holdsAccess(caller.principal, false) ? null : false;
  return rt.accessCovers(caller.principal, 'action', named) ? named : false;
}

/**
 * Makes checks 1 and 2 of an invocation and writes the invocation record:
 * check 1 first, so that its refusal records nothing that tells whether the
 * name exists (the caller records the name as given, with no input); then
 * the record, the use of the access, and the input validated with defaults
 * applied. Throws `RuntimeError`.
 */
export function admitAction(rt: Runtime, node: AppNode, name: string, rawInput: unknown, o: Pick<RunOptions, 'principal' | 'surface' | 'cause' | 'inputLabels' | 'external' | 'fromHandler' | 'caller' | 'onRecord'> & { patterns: PatternBudget }): Admitted {
  const found = own(node.model.definition.actions, name) as Action | undefined;
  const named = checkOne(rt, node, name, found, o);
  if (named === false) throw actionRefusal();
  const action = found as Action;
  const invoke = rt.auditor.record({
    kind: 'action',
    principal: o.principal,
    surface: o.surface,
    cause: o.cause,
    data: { action: name, part: node.path, phase: 'invoke', input: labelledInput(recordedInput(node, name, rawInput), o.inputLabels ?? CLEAN_FIELDS) },
  });
  o.onRecord?.(invoke);
  if (named !== null && o.caller !== null) {
    // The use of the access, recorded as caused by the invocation.
    const auth = rt.grants.authorizeAction({ app: rt.app, principal: o.caller.principal, action: named, ...(invoke === '' ? {} : { cause: invoke }) });
    if (!auth.allowed) throw actionRefusal();
  }
  let input: Record<string, unknown>;
  // The message of a refusal names fields of the input and locates values in it: it carries what the input was computed from.
  const inputLabel = fieldLabel(o.inputLabels ?? CLEAN_FIELDS, undefined);
  try {
    const checked = validateFields(definitionTypeContext(node.model.linked), action.input, toJson(rawInput ?? {}), o.patterns);
    if (!checked.ok) throw labelError(new RuntimeError('action.invalidInput', `${name}: ${checked.message}`), inputLabel);
    input = checked.value;
  } catch (e) {
    if (e instanceof RuntimeError) throw e;
    throw labelError(new RuntimeError('action.invalidInput', `${name}: the input is not data (${messageOf(e)})`), inputLabel);
  }
  return { action, input, record: invoke };
}

/** Whether an action asks for confirmation. */
export function asksConfirmation(action: Action): boolean {
  return action.confirm === true || isObject(action.confirm);
}

/** Check 1 again, without using the access: it may have ended while the invocation waited. */
function accessHolds(rt: Runtime, node: AppNode, name: string, o: Pick<RunOptions, 'external' | 'fromHandler' | 'caller'>): boolean {
  return checkOne(rt, node, name, own(node.model.definition.actions, name) as Action | undefined, o) !== false;
}

/**
 * Checks 3 and 4: `allow`, then each `require` entry in order. A failing
 * guard counts as not true. The refusal for `allow` never carries the
 * guard's text; the refusal for `require` carries the entry's message, or
 * the host's words when it cannot be evaluated. What an agent is told of a
 * message computed from a sensitive value is decided where the result
 * leaves for it (`App.invoke`).
 */
function checkGuards(frame: Frame, name: string, action: Action): void {
  if (typeof action.allow === 'string' && !guard(frame, action.allow, undefined, false)) throw new RuntimeError('action.forbidden', `${name} is not allowed`);
  if (!Array.isArray(action.require)) return;
  for (const entry of action.require) {
    const that = own(entry, 'that');
    if (typeof that === 'string' && guard(frame, that, undefined, false)) continue;
    const message = own(entry, 'message');
    const m = words(frame, message, REFUSED_WORDS);
    throw labelError(new RuntimeError('action.refused', m.text, m.by), m.by === 'app' ? labelOf(frame, message) : CLEAN);
  }
}

/** An app's message (a `require` entry's or a confirmation's), evaluated with the roots `allow` sees. */
function words(frame: Frame, message: unknown, fallback: string): ConfirmMessage {
  const host: ConfirmMessage = { text: fallback, by: 'host' };
  if (message === undefined) return host;
  try {
    const v = value(frame, message);
    if (typeof v === 'string' && v !== '') return { text: v, by: 'app' };
    if (typeof v === 'number' || typeof v === 'boolean') return { text: String(v), by: 'app' };
    return host;
  } catch {
    return host;
  }
}

/** A frame for an action's checks and steps. */
function actionFrame(rt: Runtime, node: AppNode, input: unknown, record: string, o: Pick<RunOptions, 'view' | 'env' | 'principal' | 'place' | 'origin' | 'caller' | 'surface' | 'unit' | 'inputLabels'>): Frame {
  return {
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
    cause: record,
    unit: o.unit,
    labels: { ...CLEAN_ENV, input: o.inputLabels ?? CLEAN_FIELDS },
    handler: false,
    confirmed: false,
  };
}

/**
 * Checks 3 and 4 of an admitted invocation against the given view, without
 * failing, and the confirmation message to show. Used before asking for a
 * confirmation ahead of the work, so a person is not asked about a call
 * that cannot run; all four are checked again when the action runs.
 */
export function precheck(rt: Runtime, node: AppNode, admitted: Admitted, o: Pick<RunOptions, 'view' | 'env' | 'principal' | 'place' | 'origin' | 'caller' | 'surface' | 'unit' | 'inputLabels'>): { holds: boolean; message?: ConfirmMessage } {
  const frame = actionFrame(rt, node, admitted.input, admitted.record, o);
  const action = admitted.action;
  try {
    checkGuards(frame, '', action);
  } catch {
    return { holds: false };
  }
  return isObject(action.confirm) ? { holds: true, message: words(frame, own(action.confirm, 'message'), CONFIRM_WORDS) } : { holds: true };
}

/**
 * Asks the person of the caller to confirm an invocation (core section 8,
 * "Confirmation") and waits at most `rt.confirmTimeoutMs`. Asked of nobody
 * else: an agent's person, never the agent; with no person, or nobody who
 * can be asked, the answer is no. The wait ends when the work's session
 * ends or the app stops. Throws `action.declined` unless the answer is
 * exactly `true`.
 */
export async function askConfirmation(
  rt: Runtime,
  caller: Caller | null,
  where: { place: Place; origin: Origin | null; stop?: AbortSignal | undefined },
  node: AppNode,
  name: string,
  action: Action,
  input: unknown,
  message: ConfirmMessage | undefined,
): Promise<void> {
  const declined = (): RuntimeError => new RuntimeError('action.declined', `${name} was not confirmed`);
  // Work no person or agent invoked (a rule, a flow's steps) has nobody to ask.
  if (caller === null) throw declined();
  const ask = rt.confirmer(caller);
  const who = normalizePrincipal(caller.principal);
  if (ask === undefined || who === undefined) throw declined();
  let shown: unknown;
  try {
    shown = toJson(input);
  } catch {
    shown = null;
  }
  // The action's description in the language the app is shown to the person asked.
  const language = settingOf(node.model.definition, rt.readingOf(personJson(caller.principal)?.id ?? who.id)).language;
  const description = String(placeText(node.model.definition, action.description ?? '', language));
  const written = placeLanguage(node.model.definition, action.description ?? '', language);
  const prompt: ConfirmPrompt = deepFreeze({ action: name, part: [...node.path], description, ...(written === undefined ? {} : { language: written }), input: shown, principal: who, ...(message === undefined ? {} : { message: { ...message } }) });
  const controller = new AbortController();
  const signals = [...rt.stopSignals(where.place, where.origin), ...(where.stop === undefined ? [] : [where.stop])];
  let yes = false;
  const onStop = (): void => controller.abort(new RuntimeError('action.failed', 'the work ended'));
  try {
    for (const s of signals) {
      if (s.aborted) onStop();
      else s.addEventListener('abort', onStop, { once: true });
    }
    const answer = Promise.resolve().then(() => ask(prompt, controller.signal));
    // The wait also ends when the session that asks is ending, or the app stops.
    const ended = new Promise<boolean>((resolve) => {
      if (controller.signal.aborted) resolve(false);
      else controller.signal.addEventListener('abort', () => resolve(false), { once: true });
    });
    yes = (await withTimeout(rt.clock, rt.confirmTimeoutMs, Promise.race([answer, ended]), () => new Error('no answer in time'))) === true;
  } catch {
    yes = false;
  } finally {
    for (const s of signals) s.removeEventListener('abort', onStop);
    if (!controller.signal.aborted) controller.abort(new RuntimeError('action.failed', 'the answer is no longer wanted'));
  }
  if (!yes) throw declined();
}

/** Runs an action in its own savepoint. Throws `RuntimeError`; on failure nothing it wrote remains. */
export async function runAction(rt: Runtime, node: AppNode, name: string, rawInput: unknown, o: RunOptions): Promise<RunResult> {
  let invoke = o.admitted?.record ?? '';
  const finish = (error?: AppError, output?: unknown, refused = false, label: Label = CLEAN): void => {
    // A refusal of check 1 writes no record of the action, so none tells whether the name exists.
    if (o.deferResult === true || (refused && invoke === '')) return;
    const data: Record<string, unknown> = { action: name, part: node.path, phase: 'result' };
    if (error === undefined && output !== undefined && output !== null) data['output'] = isClean(label) ? output : REDACTED;
    rt.auditor.record({ kind: 'action', principal: o.principal, surface: o.surface, cause: invoke, data, ...(error === undefined ? {} : { error: recordable(error) }) });
  };
  let pushed = false;
  let inside: (() => void) | undefined;
  try {
    // 1 and 2: the action and the caller's access, and the input.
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
      if (!accessHolds(rt, node, name, o)) throw actionRefusal();
    }
    const { action, input } = admitted;
    const frame = actionFrame(rt, node, input, invoke, o);
    // 3 and 4: `allow` and `require`.
    checkGuards(frame, name, action);
    // Made again when the work continues after a wait on a person; a failure then ends the work, whatever handles failures.
    inside = () => {
      try {
        if (!accessHolds(rt, node, name, o)) throw actionRefusal();
        checkGuards(frame, name, action);
      } catch (e) {
        const err = toAppError(e);
        throw labelError(new EndsWork(err.code, err.message, err.by ?? 'host'), errorLabel(e));
      }
    };
    o.unit.inside.push(inside);
    // 5: confirmation, unless it was obtained already.
    if (asksConfirmation(action) && o.confirmed !== true) {
      const message = isObject(action.confirm) ? words(frame, own(action.confirm, 'message'), CONFIRM_WORDS) : undefined;
      // Asked while the work holds nothing; when the answer arrives, checks 1 to 4 of this action and of every
      // action it is inside are made again. Work that changed something, or a rule's or a flow's, asks nobody.
      if (!mayWait(o.unit)) {
        rt.diag(node, `${name} asks for confirmation, which work asks only before it changes anything and never in a rule or a flow; nobody was asked`, 'action.declined');
        throw new RuntimeError('action.declined', `${name} was not confirmed`);
      }
      await o.unit.suspend!(() => askConfirmation(rt, o.caller, { place: o.place, origin: o.origin, stop: o.unit.stop }, node, name, action, input, message));
    }
    // 6: the steps. An action with confirm that they run is not asked about again.
    frame.confirmed = o.confirmed === true || asksConfirmation(action);
    o.view.push(new Layer());
    pushed = true;
    const r = await execSteps(frame, action.steps);
    const output = r.returned ? r.value : null;
    const label = r.returned ? r.label : CLEAN;
    if (r.returned && action.output !== undefined) {
      const problem = typeProblem(node.model.linked, action.output, output, o.unit.patterns);
      if (problem !== undefined) throw labelError(new RuntimeError('action.failed', `${name} returned a value that does not match its output type (${problem})`), label);
    }
    // What the action says once done, with the state as its steps left it; said only if the work it belongs to commits.
    const done = o.saysDone === true ? doneWords(frame, name, action, output, label) : undefined;
    o.view.raise({ node, name: `action:${name}`, payload: { input, output }, cause: invoke, labels: fieldsFrom({ input: fieldLabel(o.inputLabels ?? CLEAN_FIELDS, undefined), output: label }) });
    const layer = o.view.pop()!;
    pushed = false;
    layer.mergeInto(o.view.top);
    o.view.touch();
    finish(undefined, output, false, label);
    return { output, record: invoke, input, label, ...(done === undefined ? {} : { done }) };
  } catch (e) {
    if (pushed) o.view.pop();
    const err = toAppError(e);
    finish(err, undefined, e instanceof ActionRefusal);
    if (e instanceof RuntimeError) throw e;
    throw labelError(new RuntimeError(err.code, err.message), errorLabel(err));
  } finally {
    if (inside !== undefined) {
      const at = o.unit.inside.lastIndexOf(inside);
      if (at >= 0) o.unit.inside.splice(at, 1);
    }
  }
}
