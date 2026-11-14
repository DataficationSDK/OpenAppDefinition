import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ExprEvalError, evaluate, parse } from '../src/index.ts';
import type { CanRequest, CanSendRequest, QuestionContext, Questions } from '../src/index.ts';

function evalError(fn: () => unknown): ExprEvalError {
  try {
    fn();
  } catch (e) {
    if (e instanceof ExprEvalError) return e;
    throw e;
  }
  throw new Error('expected ExprEvalError');
}

/** A small host: actions with an `allow` guard and `require` conditions, and flows with transitions. */
function host(): Questions & { calls: unknown[] } {
  const actions: Record<string, { allow?: string; require: string[] }> = {
    approve: { allow: "'manager' in user.roles", require: ['input.id != null', 'state.open'] },
    free: { require: [] },
    broken: { allow: 'state.nope.deeper', require: [] },
    heavy: { allow: 'size(state.xs.map(x, x)) > 0', require: [] },
  };
  const flows: Record<string, { state: string; on: Record<string, { if?: string; allow?: string }[]> }> = {
    order: { state: 'open', on: { ship: [{ if: 'false' }, { allow: 'event == null && user.id == "u1"' }] } },
  };
  const calls: unknown[] = [];
  return {
    calls,
    can(request: CanRequest, ctx: QuestionContext): boolean {
      calls.push(request);
      const a = actions[request.action];
      if (!a) return false;
      const scope = { ...ctx.scope, input: request.input };
      if (a.allow !== undefined && !ctx.test(a.allow, scope)) return false;
      for (const r of a.require) if (!ctx.test(r, scope)) return false;
      return true;
    },
    canSend(request: CanSendRequest, ctx: QuestionContext): boolean {
      calls.push(request);
      const f = flows[request.flow];
      if (!f) return false;
      const scope = { ...ctx.scope, event: null };
      for (const t of f.on[request.event] ?? []) {
        if (t.if !== undefined && !ctx.test(t.if, scope)) continue;
        return t.allow === undefined ? true : ctx.test(t.allow, scope);
      }
      return false;
    },
  };
}

const scope = { user: { id: 'u1', roles: ['manager'] }, state: { open: true, xs: Array.from({ length: 100 }, (_, i) => i) } };

describe('can and canSend', () => {
  it('ask the provider and return its answer', () => {
    const questions = host();
    assert.equal(evaluate("can('approve', {id: 1})", scope, { questions }), true);
    assert.equal(evaluate("can('approve', {id: null})", scope, { questions }), false);
    assert.equal(evaluate("can('approve', {id: 1})", { ...scope, user: { id: 'u2', roles: [] } }, { questions }), false);
    assert.equal(evaluate("can('free')", scope, { questions }), true);
    assert.equal(evaluate("canSend('order', 'ship')", scope, { questions }), true);
    assert.equal(evaluate("canSend('order', 'cancel')", scope, { questions }), false);
  });

  it('give the provider the request as written', () => {
    const questions = host();
    evaluate("[can('free'), can('approve', {id: 2}), canSend('order', 'ship'), canSend('order', 'ship', null), canSend('order', 'ship', 'k1')]", scope, { questions });
    assert.deepEqual(questions.calls, [
      { action: 'free', input: {} },
      { action: 'approve', input: { id: 2 } },
      { flow: 'order', event: 'ship' },
      { flow: 'order', event: 'ship', key: null },
      { flow: 'order', event: 'ship', key: 'k1' },
    ]);
    assert.equal('key' in (questions.calls[2] as object), false);
    assert.equal('key' in (questions.calls[3] as object), true);
  });

  it('fail with effect when the host provides no answers', () => {
    assert.equal(evalError(() => evaluate("can('free')", scope)).subcode, 'effect');
    assert.equal(evalError(() => evaluate("canSend('order', 'ship')", scope)).subcode, 'effect');
  });

  it('fail with effect when the provider answers with something other than a boolean', () => {
    const questions: Questions = { can: () => 'yes' as unknown as boolean, canSend: () => 1 as unknown as boolean };
    assert.equal(evalError(() => evaluate("can('free')", scope, { questions })).subcode, 'effect');
    assert.equal(evalError(() => evaluate("canSend('order', 'ship')", scope, { questions })).subcode, 'effect');
  });

  it('need a map as input', () => {
    assert.equal(evalError(() => evaluate("can('free', [1])", scope, { questions: host() })).subcode, 'type');
  });

  it('treat a guard that fails with an error as not true', () => {
    assert.equal(evaluate("can('broken')", scope, { questions: host() }), false);
  });

  it('do not allow effects or further questions inside guards', () => {
    let inner: unknown;
    const questions: Questions = {
      can: (_r, ctx) => {
        inner = (() => {
          try {
            return ctx.evaluate("can('x')", {});
          } catch (e) {
            return e;
          }
        })();
        return ctx.test('random() < 2', {});
      },
      canSend: () => false,
    };
    const effects = { random: () => 0.5, uuid: () => '00000000-0000-4000-8000-000000000000' };
    assert.equal(evaluate("can('x')", {}, { questions, effects }), false);
    assert.ok(inner instanceof ExprEvalError);
    assert.equal(inner.subcode, 'effect');
  });

  it('charge the deep size of the input and the guards to the calling budget', () => {
    let seen = -1;
    const questions: Questions = {
      can: (_r, ctx) => {
        seen = ctx.remaining();
        return true;
      },
      canSend: () => true,
    };
    // can 1 + 'a' 1 + map 1 + list 1 + three literals 3 = 7 nodes; one key; deep size 1 + 3 = 4.
    evaluate("can('a', {k: [1, 2, 3]})", {}, { questions, budget: 100 });
    assert.equal(seen, 100 - 7 - 1 - 4);
    assert.equal(evaluate("can('a', {k: [1, 2, 3]})", {}, { questions, budget: 12 }), true);
    assert.equal(evalError(() => evaluate("can('a', {k: [1, 2, 3]})", {}, { questions, budget: 11 })).subcode, 'budget');

    const guarded: Questions = { can: (_r, ctx) => ctx.test('1 + 2 == 3', {}), canSend: () => true };
    // can 1 + 'a' 1 = 2; the guard costs 5 nodes.
    assert.equal(evaluate("can('a')", {}, { questions: guarded, budget: 7 }), true);
    assert.equal(evalError(() => evaluate("can('a')", {}, { questions: guarded, budget: 6 })).subcode, 'budget');
  });

  it('fail the calling evaluation when its budget runs out inside a guard', () => {
    const questions = host();
    const err = evalError(() => evaluate("can('heavy')", scope, { questions, budget: 150 }));
    assert.equal(err.subcode, 'budget');
    assert.equal(evaluate("can('heavy')", scope, { questions, budget: 1000 }), true);
  });

  it('fail with budget even when the provider swallows the failure', () => {
    const questions: Questions = {
      can: (_r, ctx) => {
        try {
          ctx.test('size(xs.map(x, x)) > 0', { xs: Array.from({ length: 1000 }, (_, i) => i) });
        } catch {
          // A careless provider.
        }
        return true;
      },
      canSend: () => true,
    };
    assert.equal(evalError(() => evaluate("can('a')", {}, { questions, budget: 100 })).subcode, 'budget');
  });

  it('let the provider charge other work it does for the caller', () => {
    const questions: Questions = {
      can: (_r, ctx) => {
        ctx.charge(50);
        return true;
      },
      canSend: () => true,
    };
    assert.equal(evaluate("can('a')", {}, { questions, budget: 52 }), true);
    assert.equal(evalError(() => evaluate("can('a')", {}, { questions, budget: 51 })).subcode, 'budget');
  });

  it('pass the calling scope to the provider without copying it', () => {
    let given: unknown;
    const questions: Questions = {
      can: (_r, ctx) => {
        given = ctx.scope;
        return true;
      },
      canSend: () => true,
    };
    evaluate("can('a')", scope, { questions });
    assert.equal(given, scope);
  });

  it('accept parsed guards', () => {
    const tree = parse('state.open');
    const questions: Questions = { can: (_r, ctx) => ctx.test(tree, ctx.scope as Record<string, unknown>), canSend: () => true };
    assert.equal(evaluate("can('a')", scope, { questions }), true);
  });
});
