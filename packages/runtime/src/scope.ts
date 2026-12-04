/**
 * Expression scopes (core section 3.4) and contained evaluation. Every
 * expression the runtime evaluates goes through here, so errors are mapped
 * the same way everywhere: a guard that fails counts as not true and leaves a
 * diagnostic; anything else that fails throws a `RuntimeError` with code
 * `expression.error`.
 */
import { evaluate, evaluateValue } from '@openappdefinition/expr';
import type { Questions, Texts } from '@openappdefinition/expr';
import { personOf } from '@openappdefinition/grants';
import type { Principal } from '@openappdefinition/grants';
import { RuntimeError, toAppError } from './errors.ts';
import { envForDefinition, textsFor } from './language.ts';
import type { AppNode } from './node.ts';
import type { RandomSource } from './random.ts';
import type { View } from './state.ts';
import { deepFreeze, define } from './util.ts';

/** `user.person` of a principal, or null when it acts for no person or cannot be read. */
export function personJson(p: Principal): { id: string; name: string } | null {
  try {
    return personOf(p);
  } catch {
    return null;
  }
}

/**
 * The JSON form of a principal as expressions see it in `user` (core section
 * 6.1): `{ id, kind, name, roles, onBehalfOf, person }`. `roles` are the
 * roles the principal holds in the instance, which the caller looks up;
 * a principal it acts on behalf of lends it nothing, so the principals of
 * `onBehalfOf` show no roles. `as` gives the app principal the id and name
 * of the definition whose work is running (a part's own inside a part).
 */
export function principalJson(p: Principal, roles: readonly string[] = [], as?: { id: string; name: string }, depth = 0): Record<string, unknown> {
  const behalf = p.onBehalfOf !== null && p.onBehalfOf !== undefined && depth < 16 ? principalJson(p.onBehalfOf, [], undefined, depth + 1) : null;
  const id = as?.id ?? String(p.id);
  const name = as !== undefined ? as.name : typeof p.name === 'string' ? p.name : null;
  return deepFreeze({ id, kind: String(p.kind), name, roles: [...roles].filter((r) => typeof r === 'string'), onBehalfOf: behalf, person: personJson(p) });
}

export function capabilitiesRoot(node: AppNode): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [alias, b] of node.bindings) define(out, alias, { available: b.available });
  return deepFreeze(out);
}

export function sourcesRoot(view: View, node: AppNode): Record<string, unknown> {
  return view.sources(node) as Record<string, unknown>;
}

export function flowsRoot(view: View, node: AppNode): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, f] of node.model.flows) {
    if (f.collection !== undefined) continue;
    define(out, name, { state: view.flowState(node, name) ?? f.initial });
  }
  return out;
}

export interface ScopeParts {
  env: Record<string, unknown>;
  user: Record<string, unknown>;
  /** `grants.<name>`: `{ held, declined }` of each request of the node, for the principal acting. */
  grants: Record<string, unknown>;
  input?: unknown;
  /** The output of the action a voice intent ran, for its `reply`. */
  output?: unknown;
  event?: unknown;
  view?: unknown;
  error?: unknown;
  item?: unknown;
  index?: number;
  locals?: Record<string, unknown>;
  /** The state root to use instead of the view's (while derived entries are being computed). */
  state?: Readonly<Record<string, unknown>>;
}

/** The environment a node's expressions see: the session's, with the node's own language fields. */
export function envOf(node: AppNode, env: Record<string, unknown>): Record<string, unknown> {
  return envForDefinition(node.model.definition, env) as Record<string, unknown>;
}

/** The roots present wherever `state` is, plus whatever the position adds. */
export function buildScope(view: View, node: AppNode, parts: ScopeParts, capabilities: Record<string, unknown>): Record<string, unknown> {
  const s: Record<string, unknown> = {};
  if (parts.locals !== undefined) for (const k of Object.keys(parts.locals)) define(s, k, parts.locals[k]);
  // A part shows its own language: its `env.language`, `env.direction` and `env.locale` are its own.
  define(s, 'env', envOf(node, parts.env));
  define(s, 'state', parts.state ?? view.state(node));
  define(s, 'sources', sourcesRoot(view, node));
  define(s, 'capabilities', capabilities);
  define(s, 'flows', flowsRoot(view, node));
  define(s, 'parts', view.parts(node));
  define(s, 'grants', parts.grants);
  define(s, 'user', parts.user);
  if ('input' in parts) define(s, 'input', parts.input ?? null);
  if ('output' in parts) define(s, 'output', parts.output ?? null);
  if ('event' in parts) define(s, 'event', parts.event ?? null);
  if ('view' in parts) define(s, 'view', parts.view ?? {});
  if ('error' in parts) define(s, 'error', parts.error ?? null);
  if ('item' in parts) define(s, 'item', parts.item ?? null);
  if (parts.index !== undefined) define(s, 'index', parts.index);
  return s;
}

/**
 * What an evaluation may use beyond its scope: `random()` and `uuid()` in
 * step expressions, and the answers to `can()` and `canSend()` wherever
 * `user` is a root, except in `derive` and in the guards those questions
 * evaluate (core section 8.4). Without them those functions fail. The texts
 * that answer `t()` are never given here: every evaluation of a definition
 * with `localization` is given them, from the node and the `env` of its
 * scope (`textsOf`).
 */
export interface EvalUse {
  effects?: RandomSource | undefined;
  questions?: Questions | undefined;
}

/** The provider that answers `t()` in a scope of a node: the node's table in the language of the scope's `env`. */
export function textsOf(node: AppNode, scope: Record<string, unknown>): Texts | undefined {
  return textsFor(node.model.definition, scope['env']);
}

type Options = { effects?: RandomSource; questions?: Questions; texts?: Texts; onCost?: (cost: number, pointer?: string) => void };

/** `what` is an always-expression's source, or the dynamic value whose expressions are evaluated: what a host that asks is told the cost of. */
function options(node: AppNode, scope: Record<string, unknown>, use: EvalUse, what: { source: string } | { value: unknown }): Options {
  const o: Options = {};
  if (use.effects !== undefined) o.effects = use.effects;
  if (use.questions !== undefined) o.questions = use.questions;
  const texts = textsOf(node, scope);
  if (texts !== undefined) o.texts = texts;
  const costs = node.costs;
  if (costs !== undefined) {
    o.onCost = (cost, pointer) => {
      const source = 'source' in what ? what.source : sourceAt(what.value, pointer ?? '');
      if (source === undefined) return;
      try {
        costs({ source, dynamic: !('source' in what), part: node.path, cost });
      } catch {
        // What the host does with a cost changes nothing for the evaluation.
      }
    };
  }
  return o;
}

/** The source of the expression at `pointer` in a dynamic value, without its `=`, or undefined. */
function sourceAt(value: unknown, pointer: string): string | undefined {
  let at = value;
  if (pointer !== '') {
    for (const raw of pointer.slice(1).split('/')) {
      const key = raw.replace(/~1/g, '/').replace(/~0/g, '~');
      if (Array.isArray(at)) at = at[Number(key)];
      else if (at !== null && typeof at === 'object' && Object.hasOwn(at, key)) at = (at as Record<string, unknown>)[key];
      else return undefined;
    }
  }
  return typeof at === 'string' && at.startsWith('=') ? at.slice(1) : undefined;
}

/** Evaluates an always-expression. Throws `RuntimeError` (`expression.error` or `expression.syntax`). */
export function evalExpr(node: AppNode, source: string, scope: Record<string, unknown>, use: EvalUse = {}): unknown {
  try {
    const expr = node.model.compiler.expr(source);
    return evaluate(expr, scope, options(node, scope, use, { source }));
  } catch (e) {
    const err = toAppError(e, 'expression.error');
    throw new RuntimeError(err.code, err.message);
  }
}

/** Evaluates a dynamic value. Throws `RuntimeError`. */
export function evalValue(node: AppNode, value: unknown, scope: Record<string, unknown>, use: EvalUse = {}): unknown {
  if (value === undefined) return null;
  try {
    const compiled = node.model.compiler.value(value);
    return evaluateValue(compiled, scope, options(node, scope, use, { value }));
  } catch (e) {
    const err = toAppError(e, 'expression.error');
    throw new RuntimeError(err.code, err.message);
  }
}

/**
 * Evaluates a guard. Only exactly `true` passes. A failure, or a value that
 * is not a boolean, counts as not true and is reported through `onProblem`.
 */
export function evalGuard(node: AppNode, source: string, scope: Record<string, unknown>, onProblem: (message: string) => void, questions?: Questions): boolean {
  try {
    const v = evalExpr(node, source, scope, { questions });
    if (typeof v !== 'boolean') {
      onProblem(`the guard ${JSON.stringify(source)} produced a ${v === null ? 'null' : Array.isArray(v) ? 'list' : typeof v}, not a boolean`);
      return false;
    }
    return v;
  } catch (e) {
    onProblem(`the guard ${JSON.stringify(source)} failed: ${e instanceof Error ? e.message : String(e)}`);
    return false;
  }
}
