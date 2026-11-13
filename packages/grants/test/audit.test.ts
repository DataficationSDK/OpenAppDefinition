import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AUDIT_KINDS, AuditError, AuditLog, REDACTED, redact } from '../src/index.ts';
import type { AuditInput } from '../src/index.ts';
import { APP, OTHER_APP, START, plus } from './helpers.ts';

function makeLog(maxRecords = 1000) {
  let t = START;
  let n = 0;
  const log = new AuditLog({ now: () => t, newId: () => `r${++n}`, maxRecords });
  return { log, tick: (d = 'PT1M') => (t = plus(t, d)) };
}

const base = (extra: Partial<AuditInput> = {}): AuditInput => ({ app: APP, kind: 'action', data: {}, outcome: 'ok', ...extra });

describe('AuditLog append', () => {
  it('assigns id and time and freezes the record', () => {
    const { log } = makeLog();
    const data = { amount: 5 };
    const r = log.append(base({ principal: { id: 'alice', kind: 'person' }, surface: 'visual', data }));
    assert.equal(r.id, 'r1');
    assert.equal(r.at, START);
    assert.ok(Object.isFrozen(r) && Object.isFrozen(r.data));
    data.amount = 99;
    assert.deepEqual(log.get('r1'), { ...r, data: { amount: 5 } });
  });

  it('accepts every documented kind and refuses others', () => {
    const { log } = makeLog();
    for (const kind of AUDIT_KINDS) log.append(base({ kind }));
    assert.throws(() => log.append(base({ kind: 'grant.forge' as never })), AuditError);
  });

  it('requires an error exactly when the outcome is an error', () => {
    const { log } = makeLog();
    assert.throws(() => log.append(base({ outcome: 'error' })), AuditError);
    assert.throws(() => log.append(base({ error: { code: 'x', message: 'y' } })), AuditError);
    const r = log.append(base({ outcome: 'error', error: { code: 'action.failed', message: 'boom' } }));
    assert.deepEqual(r.error, { code: 'action.failed', message: 'boom' });
  });

  it('refuses unknown causes, causes in another app, and malformed input', () => {
    const { log } = makeLog();
    const first = log.append(base());
    assert.throws(() => log.append(base({ cause: 'nope' })), AuditError);
    assert.throws(() => log.append(base({ app: OTHER_APP, cause: first.id })), AuditError);
    assert.throws(() => log.append(base({ data: { f: () => 1 } as never })), AuditError);
    assert.throws(() => log.append(base({ data: { n: Number.NaN } })), AuditError);
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    assert.throws(() => log.append(base({ data: cyclic })), AuditError);
    assert.throws(() => log.append({ ...base(), id: 'forged' } as never), AuditError);
    assert.throws(() => log.append(base({ surface: 'tv' as never })), AuditError);
  });

  it('refuses id collisions from a bad generator', () => {
    const log = new AuditLog({ now: () => START, newId: () => 'same' });
    log.append(base());
    assert.throws(() => log.append(base()), /already in use/);
    assert.equal(log.size, 1);
    const empty = new AuditLog({ now: () => START, newId: () => '' });
    assert.throws(() => empty.append(base()), AuditError);
    const broken = new AuditLog({ now: () => 'later', newId: () => 'x' });
    assert.throws(() => broken.append(base()), AuditError);
  });

  it('keeps __proto__ and constructor keys as plain data', () => {
    const { log } = makeLog();
    const data = JSON.parse('{"__proto__": {"polluted": true}, "constructor": {"prototype": 1}}');
    const r = log.append(base({ data }));
    assert.deepEqual(Object.keys(r.data as object), ['__proto__', 'constructor']);
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
    assert.equal(Object.getPrototypeOf(r.data), Object.prototype);
  });
});

describe('AuditLog query, why and effects', () => {
  function chain() {
    const m = makeLog();
    const action = m.log.append(base({ principal: { id: 'bot', kind: 'agent', onBehalfOf: { id: 'alice', kind: 'person' } }, surface: 'agent' }));
    m.tick();
    const op1 = m.log.append(base({ kind: 'operation', cause: action.id }));
    m.tick();
    const rule = m.log.append(base({ kind: 'rule', cause: op1.id }));
    m.tick();
    const op2 = m.log.append(base({ kind: 'operation', cause: rule.id, outcome: 'error', error: { code: 'capability.failed', message: 'x' } }));
    const other = m.log.append(base({ app: OTHER_APP }));
    return { ...m, action, op1, rule, op2, other };
  }

  it('filters by app, kind, principal, time and outcome', () => {
    const { log, action, op1, op2, rule, other } = chain();
    assert.equal(log.query().length, 5);
    assert.deepEqual(log.query({ app: { instance: APP.instance } }).map((r) => r.id), [action.id, op1.id, rule.id, op2.id]);
    assert.deepEqual(log.query({ kind: 'operation' }).map((r) => r.id), [op1.id, op2.id]);
    assert.deepEqual(log.query({ kind: ['rule', 'action'] }).map((r) => r.id), [action.id, rule.id, other.id]);
    assert.deepEqual(log.query({ principal: 'alice' }).map((r) => r.id), [action.id]);
    assert.deepEqual(log.query({ outcome: 'error' }).map((r) => r.id), [op2.id]);
    assert.deepEqual(log.query({ from: plus(START, 'PT1M'), to: plus(START, 'PT3M') }).map((r) => r.id), [op1.id, rule.id]);
    assert.deepEqual(log.query({ cause: op1.id }).map((r) => r.id), [rule.id]);
    assert.deepEqual(log.query({ app: { id: 'nope' } }), []);
    void other;
    assert.throws(() => log.query({ from: 'yesterday' }), AuditError);
  });

  it('walks the cause chain root first, and everything a record caused', () => {
    const { log, action, op1, rule, op2 } = chain();
    assert.deepEqual(log.why(op2.id).map((r) => r.id), [action.id, op1.id, rule.id, op2.id]);
    assert.deepEqual(log.why(action.id).map((r) => r.id), [action.id]);
    assert.deepEqual(log.why('nope'), []);
    assert.deepEqual(log.effects(action.id).map((r) => r.id), [op1.id, rule.id, op2.id]);
    assert.deepEqual(log.effects(op2.id), []);
  });
});

describe('AuditLog retention', () => {
  it('evicts the oldest records but keeps tombstones for causes still needed', () => {
    const { log, tick } = makeLog(3);
    const root = log.append(base({ principal: { id: 'alice', kind: 'person' } }));
    tick();
    const loose = log.append(base({ kind: 'state' }));
    tick();
    const a = log.append(base({ kind: 'rule', cause: root.id }));
    tick();
    const b = log.append(base({ kind: 'operation', cause: a.id }));
    tick();
    const c = log.append(base({ kind: 'operation', cause: b.id, data: { last: true } }));
    assert.equal(log.size, 3);
    assert.equal(log.get(loose.id), undefined);
    const why = log.why(c.id);
    assert.deepEqual(why.map((e) => e.id), [root.id, a.id, b.id, c.id]);
    const tomb = why[0] as { evicted?: boolean; data?: unknown; principal?: unknown; kind: string };
    assert.equal(tomb.evicted, true);
    assert.equal(tomb.data, undefined);
    assert.deepEqual(tomb.principal, { id: 'alice', kind: 'person' });
    assert.equal(tomb.kind, 'action');
    assert.deepEqual(log.query().map((r) => r.id), [a.id, b.id, c.id]);
  });

  it('collapses long evicted chains so tombstones stay bounded', () => {
    const { log } = makeLog(5);
    let prev = log.append(base());
    const root = prev.id;
    for (let i = 0; i < 500; i++) prev = log.append(base({ kind: 'rule', cause: prev.id }));
    assert.equal(log.size, 5);
    assert.ok(log.tombstones <= 10, `tombstones ${log.tombstones}`);
    const why = log.why(prev.id);
    assert.equal(why[0]?.id, root);
    assert.equal(why.length, 7);
    const skip = why[1] as { omitted?: number; evicted?: boolean };
    assert.equal(skip.evicted, true);
    assert.equal(skip.omitted, 495 - 1);
    assert.equal(log.effects(root).length, 6);
  });

  it('drops tombstones nothing refers to any more', () => {
    const { log } = makeLog(2);
    const root = log.append(base());
    log.append(base({ cause: root.id }));
    log.append(base());
    log.append(base());
    assert.equal(log.get(root.id), undefined);
    assert.equal(log.tombstones, 0);
  });
});

describe('AuditLog snapshot and restore', () => {
  it('round-trips, tombstones included', () => {
    const { log } = makeLog(2);
    const root = log.append(base());
    const a = log.append(base({ cause: root.id }));
    const b = log.append(base({ cause: a.id }));
    const snap = JSON.parse(JSON.stringify(log.snapshot()));
    const { log: other } = makeLog(2);
    other.restore(snap);
    assert.deepEqual(other.snapshot(), log.snapshot());
    assert.deepEqual(other.why(b.id).map((e) => e.id), [root.id, a.id, b.id]);
  });

  it('refuses tampered snapshots and leaves the log unchanged', () => {
    const { log } = makeLog();
    const root = log.append(base());
    log.append(base({ cause: root.id }));
    const good = log.snapshot();
    const { log: target } = makeLog();
    target.append(base());
    const bad = (edit: (s: { entries: Record<string, unknown>[] }) => void) => {
      const copy = JSON.parse(JSON.stringify(good));
      edit(copy);
      assert.throws(() => target.restore(copy), AuditError);
      assert.equal(target.size, 1);
    };
    bad((s) => s.entries.reverse());
    bad((s) => s.entries.push(s.entries[0] as Record<string, unknown>));
    bad((s) => ((s.entries[1] as Record<string, unknown>).cause = 'ghost'));
    bad((s) => ((s.entries[1] as Record<string, unknown>).app = OTHER_APP));
    bad((s) => ((s.entries[0] as Record<string, unknown>).kind = 'nope'));
    bad((s) => ((s.entries[0] as Record<string, unknown>).at = 'soon'));
    bad((s) => ((s.entries[0] as Record<string, unknown>).extra = 1));
    bad((s) => s.entries.push({ id: 't', evicted: true, at: START, app: APP, kind: 'action', outcome: 'ok' }));
    bad((s) => s.entries.unshift({ id: 't', evicted: true, at: START, app: APP, kind: 'action', outcome: 'ok' }));
  });

  it('evicts on restore when the snapshot holds more than the log allows', () => {
    const { log } = makeLog(10);
    for (let i = 0; i < 10; i++) log.append(base());
    const { log: small } = makeLog(3);
    small.restore(log.snapshot());
    assert.equal(small.size, 3);
  });
});

describe('redact', () => {
  it('replaces sensitive values and keeps structure', () => {
    const value = { input: { card: { number: '4111', name: 'A' }, amount: 5 }, state: { pin: 1234, items: [{ secret: 1, ok: 2 }, { ok: 3 }] } };
    const out = redact(value, ['input.card.number', ['state', 'pin'], 'state.items.secret', 'missing.path']);
    assert.deepEqual(out, {
      input: { card: { number: REDACTED, name: 'A' }, amount: 5 },
      state: { pin: REDACTED, items: [{ secret: REDACTED, ok: 2 }, { ok: 3 }] },
    });
    assert.equal(value.input.card.number, '4111');
  });

  it('redacts whole subtrees and the whole value', () => {
    assert.deepEqual(redact({ a: { b: { c: 1 } } }, ['a.b']), { a: { b: REDACTED } });
    assert.equal(redact({ a: 1 }, ['']), REDACTED);
  });

  it('handles __proto__ keys without pollution', () => {
    const value = JSON.parse('{"__proto__": {"x": 1}, "y": 2}');
    const out = redact(value, ['__proto__.x']) as Record<string, unknown>;
    assert.deepEqual(Object.keys(out), ['__proto__', 'y']);
    assert.deepEqual(Object.getOwnPropertyDescriptor(out, '__proto__')?.value, { x: REDACTED });
    assert.equal(({} as Record<string, unknown>).x, undefined);
  });
});
