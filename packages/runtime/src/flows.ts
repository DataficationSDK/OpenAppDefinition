/**
 * Flows (core section 10). A singleton flow keeps its current state in the
 * node's flow states; a collection flow keeps it in a field of each element
 * of a stored list. A transition runs in the transaction of whatever caused
 * it: source `exit`, transition `do`, the state change, target `enter`, then
 * the app event `flow:<name>`. When each instance entered its state is kept
 * as flow bookkeeping, which drives `after` timers and survives reloads.
 */
import type { Transition } from '@openappdefinition/core';
import { transitionsOf } from './compile.ts';
import type { FlowModel } from './compile.ts';
import { REDACTED } from './audit.ts';
import { RuntimeError, labelError, toAppError } from './errors.ts';
import { evalGuard } from './scope.ts';
import { envOf, execSteps, flowElement, recordable, scopeOf, writePath } from './steps.ts';
import { CLEAN, CLEAN_ENV, CLEAN_FIELDS, entryLabel, fieldsFrom, isClean, join } from './labels.ts';
import type { Fields, Label } from './labels.ts';
import type { Frame, FlowItem } from './steps.ts';
import { isObject, own } from './util.ts';

/** The bookkeeping key of a flow instance: `''` for a singleton, the JSON of the element key otherwise. */
export function instanceKey(key: unknown): string {
  return key === undefined ? '' : JSON.stringify(key);
}

/** The current state of an instance, or undefined when the collection has no such element. */
export function currentState(frame: Frame, flow: FlowModel, key: unknown): string | undefined {
  if (flow.collection === undefined) return frame.view.flowState(frame.node, flow.name) ?? flow.initial;
  const found = flowElement(frame, { kind: 'flow', flow: flow.name, key });
  if (found === undefined) return undefined;
  const s = own(found.element, flow.collection.field);
  return typeof s === 'string' ? s : flow.initial;
}

/** What a flow event carries: the labels of its payload and of its key (see `labels.ts`). */
export interface FlowLabels {
  payload: Fields;
  key: Label;
}

const NO_LABELS: FlowLabels = { payload: CLEAN_FIELDS, key: CLEAN };

function flowFrame(frame: Frame, flow: FlowModel, key: unknown, payload: unknown, cause: string, labels: FlowLabels): Frame {
  // The element of a collection flow is computed from its collection, which may be sensitive.
  const item = flow.collection === undefined ? CLEAN : entryLabel(frame.node, flow.collection.entry);
  const f: Frame = { ...frame, roots: { event: payload }, locals: {}, cause, labels: { ...CLEAN_ENV, event: labels.payload, item } };
  delete f.item;
  delete f.index;
  // A flow's steps are not a visual handler's, and never see `view`.
  delete f.viewState;
  f.handler = false;
  if (flow.collection !== undefined) f.item = { kind: 'flow', flow: flow.name, key } satisfies FlowItem;
  return f;
}

/** A `send` step: picks the transition for `event` and takes it, or fails. */
export async function sendEvent(frame: Frame, flowName: string, event: string, key: unknown, payload: unknown, labels: FlowLabels = NO_LABELS): Promise<void> {
  const flow = frame.node.model.flows.get(flowName);
  if (flow === undefined) throw new RuntimeError('flow.noTransition', `no flow ${flowName}`);
  if (flow.collection === undefined) key = undefined;
  const from = currentState(frame, flow, key);
  if (from === undefined) throw labelError(new RuntimeError('flow.noTransition', `${flowName} has no instance with key ${JSON.stringify(key)}`), labels.key);
  const state = own(flow.states, from);
  if (!isObject(state) || state['final'] === true) throw new RuntimeError('flow.noTransition', `${flowName} is in ${from}, which takes no events`);
  const f = flowFrame(frame, flow, key, payload, frame.cause, labels);
  const problem = (m: string): void => frame.rt.diag(frame.node, m, 'expression.error');
  let chosen: Transition | undefined;
  for (const t of transitionsOf(state, event)) {
    if (typeof t.if !== 'string' || evalGuard(frame.node, t.if, scopeOf(f), problem)) {
      chosen = t;
      break;
    }
  }
  if (chosen === undefined) throw new RuntimeError('flow.noTransition', `${flowName} in ${from} has no transition for ${event}`);
  if (typeof chosen.allow === 'string' && !evalGuard(frame.node, chosen.allow, scopeOf(f), problem)) {
    throw new RuntimeError('flow.forbidden', `${flowName}: ${event} is not allowed in ${from}`);
  }
  await takeTransition(frame, flow, key, from, chosen, event, payload, labels);
}

/** Failures already recorded as a failed transition, so the timer that took it does not record them again. */
const recordedFailures = new WeakSet<object>();

/** Whether `e` is the failure of a transition, already recorded with its error. */
export function transitionFailed(e: unknown): boolean {
  return typeof e === 'object' && e !== null && recordedFailures.has(e);
}

/**
 * Takes a chosen transition. `event` is null for an `after` timer. The
 * `flow` record is written once the transition has succeeded (its steps,
 * `enter` included, name the work that caused it); a failed one is recorded
 * with its error.
 */
export async function takeTransition(frame: Frame, flow: FlowModel, key: unknown, from: string, t: Transition, event: string | null, payload: unknown, labels: FlowLabels = NO_LABELS): Promise<void> {
  const to = String(t.to);
  // The key is recorded in full unless it was computed from a sensitive value: the send's key, or the key of an element of a sensitive collection.
  const keyLabel = join(labels.key, event === null && flow.collection !== undefined ? entryLabel(frame.node, flow.collection.entry) : CLEAN);
  const data = (): Record<string, unknown> => ({ flow: flow.name, part: frame.node.path, from, to, event, key: isClean(keyLabel) ? (key ?? null) : REDACTED });
  const f = flowFrame(frame, flow, key, payload, frame.cause, labels);
  const ik = instanceKey(key);
  const enteredAt = String(envOf(frame)['now']);
  try {
    await execSteps(f, own(own(flow.states, from), 'exit'));
    await execSteps(f, t.do);
    if (flow.collection === undefined) {
      frame.view.setFlow(frame.node, flow.name, to, frame.cause);
    } else {
      // The flow's own write of the element's state field: the only write of it that is allowed.
      writePath(f, `item.${flow.collection.field}`, { kind: 'set', value: to }, { flowOwn: { flow: flow.name, key } });
    }
    frame.view.setFlowMeta(frame.node, flow.name, ik, { state: to, enteredAt });
    await execSteps(f, own(own(flow.states, to), 'enter'));
  } catch (e) {
    if (!transitionFailed(e)) {
      frame.rt.auditor.record({ kind: 'flow', principal: frame.principal, surface: frame.surface, cause: frame.cause, data: data(), error: recordable(toAppError(e)) });
      if (typeof e === 'object' && e !== null) recordedFailures.add(e);
    }
    throw e;
  }
  const record = frame.rt.auditor.record({ kind: 'flow', principal: frame.principal, surface: frame.surface, cause: frame.cause, data: data() });
  // The bookkeeping remembers this transition, so an `after` timer that later leaves the state names it as its cause,
  // unless the `enter` steps moved the instance on again.
  const meta = frame.view.flowMeta(frame.node, flow.name, ik);
  if (record !== '' && meta !== undefined && meta.state === to && meta.enteredAt === enteredAt && meta.cause === undefined) {
    frame.view.setFlowMeta(frame.node, flow.name, ik, { state: to, enteredAt, cause: record });
  }
  frame.view.raise({ node: frame.node, name: `flow:${flow.name}`, payload: { from, to, event, key: key ?? null }, cause: record === '' ? frame.cause : record, labels: fieldsFrom({ key: keyLabel }) });
}

/**
 * An `after` timer fell due. Takes the transition when the instance is still
 * in `stateName` since `enteredAt`. A false `if` leaves it where it is; a
 * false `allow` is `flow.forbidden`.
 */
export async function afterElapsed(frame: Frame, flow: FlowModel, key: unknown, stateName: string, enteredAt: string, duration: string): Promise<boolean> {
  const current = currentState(frame, flow, key);
  if (current !== stateName) return false;
  const meta = frame.view.flowMeta(frame.node, flow.name, instanceKey(key));
  if (meta !== undefined && meta.enteredAt !== enteredAt) return false;
  const t = own(own(own(flow.states, stateName), 'after'), duration) as Transition | undefined;
  if (!isObject(t)) return false;
  const f = flowFrame(frame, flow, key, null, frame.cause, NO_LABELS);
  const problem = (m: string): void => frame.rt.diag(frame.node, m, 'expression.error');
  if (typeof t.if === 'string' && !evalGuard(frame.node, t.if, scopeOf(f), problem)) return false;
  if (typeof t.allow === 'string' && !evalGuard(frame.node, t.allow, scopeOf(f), problem)) {
    throw new RuntimeError('flow.forbidden', `${flow.name}: the ${duration} timer is not allowed to leave ${stateName}`);
  }
  await takeTransition(frame, flow, key, stateName, t, null, null);
  return true;
}
