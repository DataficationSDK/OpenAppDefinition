/**
 * Grant `where` conditions: expressions over `input` and `env` that must
 * evaluate to exactly `true` for a use to be permitted.
 *
 * No message produced here quotes the text of a condition: a refusal may
 * reach a person or an agent who must not learn how a permission is
 * narrowed.
 */

import { MAX_SOURCE_LENGTH, evaluate, freeIdentifiers, functionsUsed, parse } from '@openappdefinition/expr';
import { fail } from './errors.ts';
import type { GrantErrorReason } from './errors.ts';

/** The only roots a `where` may read. */
export const WHERE_ROOTS: readonly string[] = ['input', 'env'];

/** Most conditions one grant carries, its ancestors' included. */
export const MAX_CONDITIONS = 32;

/** Longest condition, in Unicode code points: the expression package's own limit. */
export const MAX_CONDITION_LENGTH = MAX_SOURCE_LENGTH;
const EFFECTFUL: readonly string[] = ['random', 'uuid'];

/**
 * Checks that `source` is a well-formed `where`: a non-empty expression that
 * parses, reads only `input` and `env`, and calls no effectful function.
 * Returns the source unchanged.
 */
export function checkWhere(source: unknown, what: string, reason: GrantErrorReason = 'invalid'): string {
  if (typeof source !== 'string' || source.length === 0) fail(reason, `${what} must be a non-empty expression`);
  if (source.startsWith('=')) fail(reason, `${what} is always an expression and must not start with '='`);
  if (source.length > MAX_CONDITION_LENGTH && [...source].length > MAX_CONDITION_LENGTH) fail(reason, `${what} is longer than ${MAX_CONDITION_LENGTH} characters`);
  let tree;
  try {
    tree = parse(source);
  } catch {
    fail(reason, `${what} is not a valid expression`);
  }
  for (const id of freeIdentifiers(tree)) {
    if (!WHERE_ROOTS.includes(id)) fail(reason, `${what} reads ${JSON.stringify(id)}; a grant condition may read only input and env`);
  }
  for (const fn of functionsUsed(tree)) {
    if (EFFECTFUL.includes(fn)) fail(reason, `${what} calls ${fn}(), which is not allowed in a grant condition`);
  }
  return source;
}

/**
 * Combines two conditions by logical and. Each operand is checked on its
 * own first, so text in one cannot escape its parentheses and change the
 * meaning of the other. Throws when the combination exceeds the expression
 * limits.
 */
export function combineWhere(a: string | undefined, b: string | undefined, what: string): string | undefined {
  if (a === undefined) return b === undefined ? undefined : checkWhere(b, what);
  checkWhere(a, what);
  if (b === undefined) return a;
  checkWhere(b, what);
  const combined = `(${a}) && (${b})`;
  let tree;
  try {
    tree = parse(combined);
  } catch {
    fail('invalid', `${what}: the combined condition exceeds the expression limits`);
  }
  if (tree.kind !== 'binary' || tree.op !== '&&') fail('invalid', `${what}: the combined condition did not parse as a conjunction`);
  return combined;
}

export type WhereOutcome = { ok: true } | { ok: false; reason: string };

/**
 * Evaluates every condition with `{ input, env }` in scope, the default
 * budget and no effects provider. Anything other than exactly `true`,
 * including any error, is a refusal. `input` is evaluated as given: callers
 * pass the operation input after the contract's defaults are applied.
 */
export function whereHolds(sources: readonly string[], input: unknown, env: unknown): WhereOutcome {
  for (const source of sources) {
    let value: unknown;
    try {
      value = evaluate(source, { input, env });
    } catch (e) {
      const sub = typeof e === 'object' && e !== null && 'subcode' in e ? ` (${String((e as { subcode: unknown }).subcode)})` : '';
      return { ok: false, reason: `a grant condition failed to evaluate${sub}` };
    }
    if (value !== true) return { ok: false, reason: 'a grant condition is not true' };
  }
  return { ok: true };
}
