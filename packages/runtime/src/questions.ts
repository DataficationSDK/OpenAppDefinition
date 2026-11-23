/**
 * Asking in advance (core section 8.4): the answers to `can(action, input?)`
 * and `canSend(flow, event, key?)` the expression engine asks the host for.
 *
 * Both are answered for the principal acting where the expression is
 * evaluated, against the state that expression sees (the pending writes of
 * the work evaluating it included). Neither runs steps, asks for
 * confirmation, considers grants or the caller's access, nor writes an
 * audit record. The guards they evaluate are evaluated through the
 * question context, so their cost is charged to the asking expression's
 * budget, and without a question provider of their own, so a guard can
 * never ask itself.
 *
 * Answers are kept for one evaluation pass (`QuestionCache`): a view with a
 * thousand rows that each ask the same question evaluates its guards once,
 * and the elements of a collection flow are indexed by key once per pass,
 * so a `canSend` for each row is linear in the collection, not quadratic.
 */
import { definitionTypeContext } from '@openappdefinition/core';
import type { Action, PatternBudget } from '@openappdefinition/core';
import type { CanRequest, CanSendRequest, QuestionContext, Questions } from '@openappdefinition/expr';
import { transitionsOf } from './compile.ts';
import { validateFields } from './fields.ts';
import type { AppNode } from './node.ts';
import { buildScope } from './scope.ts';
import type { ScopeParts } from './scope.ts';
import type { View } from './state.ts';
import { getAt, isObject, own, toJson } from './util.ts';

/** Most answers one pass keeps; beyond it the pass starts over. */
const MAX_ANSWERS = 4096;

/** Answers and indexes kept for one evaluation pass. */
export class QuestionCache {
  readonly answers = new Map<string, boolean>();
  /** For each flow (by node path and name), its collection's elements by key. */
  readonly elements = new Map<string, Map<string, { element: Record<string, unknown>; index: number }>>();

  remember(key: string, answer: boolean): boolean {
    if (this.answers.size >= MAX_ANSWERS) this.answers.clear();
    this.answers.set(key, answer);
    return answer;
  }
}

/** Who asks, and the state they see. */
export interface Asker {
  /** The definition whose expression asks. */
  node: AppNode;
  view: View;
  env: Record<string, unknown>;
  /** `user` as a node's expressions see the principal acting. */
  user(node: AppNode): Record<string, unknown>;
  /** `grants` as a node's expressions see the principal acting. */
  grants(node: AppNode): Record<string, unknown>;
  capabilities(node: AppNode): Record<string, unknown>;
  patterns?: PatternBudget | undefined;
  cache: QuestionCache;
}

function scopeFor(a: Asker, node: AppNode, extra: Partial<ScopeParts>): Record<string, unknown> {
  return buildScope(a.view, node, { env: a.env, user: a.user(node), grants: a.grants(node), ...extra }, a.capabilities(node));
}

/** The action a question names, as a `run` step names it: one of this definition, or `part.action` exported by a part. */
function actionOf(node: AppNode, name: string): { node: AppNode; action: Action } | undefined {
  const dot = name.indexOf('.');
  let target = node;
  let actionName = name;
  if (dot >= 0) {
    const child = node.children.get(name.slice(0, dot));
    actionName = name.slice(dot + 1);
    if (child === undefined || !child.model.exportedActions.has(actionName)) return undefined;
    target = child;
  }
  const action = target.model.actions.get(actionName);
  return action === undefined ? undefined : { node: target, action };
}

/** The question provider for one asker. */
export function questionsFor(a: Asker): Questions {
  return {
    can(request: CanRequest, ctx: QuestionContext): boolean {
      let inputKey: string;
      try {
        inputKey = JSON.stringify(request.input);
      } catch {
        return false;
      }
      const key = JSON.stringify(['can', a.node.path, request.action, inputKey]);
      const hit = a.cache.answers.get(key);
      if (hit !== undefined) return hit;
      const found = actionOf(a.node, request.action);
      if (found === undefined) return a.cache.remember(key, false);
      const { node, action } = found;
      // 1. The input, validated with defaults applied as an invocation validates it.
      let input: Record<string, unknown>;
      try {
        const checked = validateFields(definitionTypeContext(node.model.linked), action.input, toJson(request.input), a.patterns);
        if (!checked.ok) return a.cache.remember(key, false);
        input = checked.value;
      } catch {
        return a.cache.remember(key, false);
      }
      const scope = scopeFor(a, node, { input });
      // 2. `allow`; 3. each `require` entry in order. A guard that fails counts as not true.
      if (typeof action.allow === 'string' && !ctx.test(node.model.compiler.expr(action.allow), scope)) return a.cache.remember(key, false);
      for (const entry of Array.isArray(action.require) ? action.require : []) {
        const that = own(entry, 'that');
        if (typeof that !== 'string' || !ctx.test(node.model.compiler.expr(that), scope)) return a.cache.remember(key, false);
      }
      return a.cache.remember(key, true);
    },

    canSend(request: CanSendRequest, ctx: QuestionContext): boolean {
      const node = a.node;
      let keyJson = '';
      if ('key' in request) {
        try {
          keyJson = JSON.stringify(request.key ?? null);
        } catch {
          return false;
        }
      }
      const cacheKey = JSON.stringify(['canSend', node.path, request.flow, request.event, 'key' in request, keyJson]);
      const hit = a.cache.answers.get(cacheKey);
      if (hit !== undefined) return hit;
      const flow = node.model.flows.get(request.flow);
      if (flow === undefined) return a.cache.remember(cacheKey, false);
      const c = flow.collection;
      // The key is given exactly when the flow is a collection flow.
      if ((c !== undefined) !== ('key' in request)) return a.cache.remember(cacheKey, false);
      let stateName: string;
      const extra: Partial<ScopeParts> = { event: null };
      if (c === undefined) {
        stateName = a.view.flowState(node, flow.name) ?? flow.initial;
      } else {
        const index = elementsOf(a, ctx, node, flow.name, c);
        const found = index.get(keyJson);
        if (found === undefined) return a.cache.remember(cacheKey, false);
        const s = own(found.element, c.field);
        stateName = typeof s === 'string' ? s : flow.initial;
        extra.item = found.element;
        extra.index = found.index;
      }
      const state = own(flow.states, stateName);
      if (!isObject(state) || state['final'] === true) return a.cache.remember(cacheKey, false);
      const scope = scopeFor(a, node, extra);
      // The first transition whose `if` is absent or true is the one a send would take.
      for (const t of transitionsOf(state, request.event)) {
        if (typeof t.if === 'string' && !ctx.test(node.model.compiler.expr(t.if), scope)) continue;
        const answer = typeof t.allow !== 'string' || ctx.test(node.model.compiler.expr(t.allow), scope);
        return a.cache.remember(cacheKey, answer);
      }
      return a.cache.remember(cacheKey, false);
    },
  };
}

/** The elements of a flow's collection by key (the first of each key), built once per pass. */
function elementsOf(
  a: Asker,
  ctx: QuestionContext,
  node: AppNode,
  flow: string,
  c: { entry: string; path: string[]; key: string },
): Map<string, { element: Record<string, unknown>; index: number }> {
  const id = JSON.stringify([node.path, flow]);
  let index = a.cache.elements.get(id);
  if (index !== undefined) return index;
  index = new Map();
  const value = a.view.state(node)[c.entry];
  const list = c.path.length === 0 ? value : getAt(value, c.path);
  if (Array.isArray(list)) {
    // Indexing is work done for the asking expression, charged to its budget.
    ctx.charge(list.length);
    for (let i = 0; i < list.length; i++) {
      const el = list[i];
      if (!isObject(el)) continue;
      let k: string;
      try {
        k = JSON.stringify(own(el, c.key) ?? null);
      } catch {
        continue;
      }
      if (!index.has(k)) index.set(k, { element: el, index: i });
    }
  }
  a.cache.elements.set(id, index);
  return index;
}
