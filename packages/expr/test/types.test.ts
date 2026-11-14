import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import {
  ANY,
  BOOLEAN,
  FUNCTION_NAMES,
  NULL,
  NUMBER,
  STRING,
  TYPED_FUNCTION_NAMES,
  checkExpression,
  checkPath,
  checkValue,
  createTypeContext,
  describeType,
  isCompatible,
  jsonType,
  listOf,
  mapOf,
  mapOfRest,
  parse,
  parsePath,
  sameType,
  typeFromRef,
  union,
  unionAll,
} from '../src/index.ts';
import type { MapType, StaticType, TypedCall } from '../src/index.ts';

const types: Record<string, unknown> = {
  Transaction: {
    type: 'object',
    properties: { id: { type: 'string' }, amount: { type: 'number' }, date: { type: 'string', format: 'date' }, memo: { type: 'string' } },
    additionalProperties: false,
  },
  Node: {
    type: 'object',
    properties: { name: { type: 'string' }, children: { type: 'array', items: { $ref: '#/types/Node' } }, parent: 'Node?' },
    additionalProperties: false,
  },
  Loop1: 'Loop2',
  Loop2: { $ref: 'Loop1' },
  Alias: 'Transaction[]',
};
const catalog: Record<string, unknown> = {
  'finance:Account': { type: 'object', properties: { owner: { type: 'string' } }, additionalProperties: false },
};

function resolver(calls?: string[]): (ref: string) => unknown {
  return (ref) => {
    calls?.push(ref);
    if (ref.startsWith('#/types/')) return types[ref.slice(8)];
    if (Object.prototype.hasOwnProperty.call(catalog, ref)) return catalog[ref];
    return types[ref];
  };
}

function codes(expr: string, scope: Record<string, StaticType>): string[] {
  return checkExpression(parse(expr), scope).problems.map((p) => p.code);
}

describe('types from type references', () => {
  it('resolves type names, catalog types and $ref', () => {
    const ctx = createTypeContext(resolver());
    const tx = ctx.fromRef('Transaction') as MapType;
    assert.equal(tx.kind, 'map');
    assert.equal(tx.closed, true);
    assert.deepEqual(tx.names(), ['id', 'amount', 'date', 'memo']);
    assert.equal(tx.member('amount'), NUMBER);
    assert.equal(tx.member('date'), STRING);
    assert.equal(tx.member('nope'), undefined);
    assert.equal(ctx.fromRef({ $ref: '#/types/Transaction' }), tx, 'the same type object for the same schema');
    assert.equal((ctx.fromRef('finance:Account') as MapType).member('owner'), STRING);
    assert.equal(ctx.fromRef('Alias').kind, 'list');
    assert.ok(sameType(ctx.fromRef('Alias'), listOf(tx)));
    assert.equal(ctx.fromRef('Unknown'), ANY);
  });

  it('expands a type that refers to itself only as far as it is read', () => {
    const calls: string[] = [];
    const ctx = createTypeContext(resolver(calls));
    const node = ctx.fromRef('Node') as MapType;
    assert.deepEqual(calls, ['Node']);
    const r = checkExpression(parse('n.children[0].children[0].parent.parent.name + 1'), { n: node });
    assert.deepEqual(r.problems.map((p) => p.code), ['expression.typeMismatch']);
    assert.ok(calls.length <= 3, `resolved ${calls.join(', ')}`);
    assert.deepEqual(codes('n.children[0].parent.nmae', { n: node }), ['expression.unknownMember']);
    assert.ok(isCompatible(node, node));
    assert.ok(isCompatible(node, createTypeContext(resolver()).fromRef('Node')), 'compatible across contexts');
    assert.ok(sameType(node, createTypeContext(resolver()).fromRef('Node')));
    assert.match(describeType(node), /children: list<\{/);
  });

  it('gives any for references that loop without structure', () => {
    assert.equal(typeFromRef('Loop1', resolver()), ANY);
  });

  it('survives a resolver that throws', () => {
    assert.equal(typeFromRef('X', () => {
      throw new Error('boom');
    }), ANY);
  });

  it('builds the closed map type of a field map', () => {
    const ctx = createTypeContext(resolver());
    const input = ctx.fieldMap({ amount: { type: 'number' }, memo: { type: 'string', required: false }, tx: { type: 'Transaction' } });
    assert.equal(input.closed, true);
    assert.deepEqual(codes('input.amount + input.memo', { input }), ['expression.typeMismatch']);
    assert.deepEqual(codes('input.tx.amont', { input }), ['expression.unknownMember']);
    assert.deepEqual(codes('input.extra', { input }), ['expression.unknownMember']);
  });
});

describe('JSON and dynamic values', () => {
  it('types a JSON value', () => {
    assert.ok(sameType(jsonType({ a: [1, 2], b: null }), mapOf({ a: listOf(NUMBER), b: NULL })));
    assert.ok(sameType(jsonType([]), listOf(ANY)));
    assert.ok(sameType(jsonType([1, 'x']), listOf(ANY)));
  });

  it('types a dynamic value and reports problems with their pointer', () => {
    const scope = { state: mapOf({ goal: NUMBER }) };
    const r = checkValue({ total: '=state.goal * 2', label: '==literal', items: ['=state.goal', 1], 'a/b': '=state.gaol' }, scope);
    assert.ok(sameType(r.type, mapOf({ total: NUMBER, label: STRING, items: listOf(NUMBER), 'a/b': ANY })));
    assert.deepEqual(r.problems.map((p) => [p.code, p.pointer]), [['expression.unknownMember', '/a~1b']]);
    assert.equal(checkValue('=1 +', scope).type, ANY, 'an expression that does not parse is not typed');
  });
});

describe('checking expressions', () => {
  it('reports the member, the path and the position of an unknown member', () => {
    const state = mapOf({ goal: NUMBER, deposits: listOf(mapOf({ amount: NUMBER })) });
    const r = checkExpression(parse('state.gaol + state.deposits[0].amont'), { state });
    assert.equal(r.problems.length, 2);
    const [a, b] = r.problems;
    assert.equal(a?.code, 'expression.unknownMember');
    assert.equal(a?.member, 'gaol');
    assert.deepEqual(a?.path, ['state']);
    assert.equal(a?.pos, 5);
    assert.match(a?.message ?? '', /gaol/);
    assert.equal(b?.member, 'amont');
    assert.equal(b?.path, undefined, 'an index that is not a string literal ends the static path');
  });

  it('names what was wrong in type mismatches', () => {
    const r = checkExpression(parse("size(1) + 'x'"), {});
    assert.match(r.problems[0]?.message ?? '', /size\(\)/);
    assert.match(r.problems[1]?.message ?? '', /'\+'/);
  });

  it('accepts a scope given as a map or a function', () => {
    const state = mapOf({ goal: NUMBER });
    assert.deepEqual(checkExpression(parse('state.x'), new Map([['state', state]])).problems.length, 1);
    assert.deepEqual(checkExpression(parse('state.x'), (n) => (n === 'state' ? state : undefined)).problems.length, 1);
    assert.deepEqual(checkExpression(parse('state.x')).problems.length, 0);
  });

  it('gives every builtin function a signature', () => {
    assert.deepEqual([...TYPED_FUNCTION_NAMES].sort(), [...FUNCTION_NAMES].sort());
  });
});

describe('paths', () => {
  const ctx = createTypeContext(resolver());
  const state = mapOf({
    deposits: listOf(ctx.fromRef('Transaction')),
    goal: NUMBER,
    open: mapOfRest(listOf(mapOf({ id: STRING }, ANY))),
  });

  it('types names and selectors', () => {
    const r = checkPath(parsePath('state.deposits[id=input.id].amount', { selectors: true }), { state });
    assert.deepEqual(r.problems, []);
    assert.equal(r.type, NUMBER);
  });

  it('reports a selector on a value that is not a list', () => {
    const r = checkPath(parsePath('state.goal[id=1]', { selectors: true }), { state });
    assert.deepEqual(r.problems.map((p) => [p.code, p.segment]), [['write.notList', 2]]);
  });

  it('reports a selector field that the element type does not name', () => {
    const r = checkPath(parsePath('state.deposits[key=1].amount', { selectors: true }), { state });
    assert.deepEqual(r.problems.map((p) => [p.code, p.member, p.segment]), [['expression.unknownMember', 'key', 2]]);
  });

  it('reports unknown names with the path of their map', () => {
    const r = checkPath(parsePath('state.deposits[id=1].amont', { selectors: true }), { state });
    assert.deepEqual(r.problems.map((p) => [p.code, p.member, p.segment]), [['expression.unknownMember', 'amont', 3]]);
    const s = checkPath(parsePath('state.gaol'), { state });
    assert.deepEqual(s.problems.map((p) => [p.code, p.member, p.path, p.segment]), [['expression.unknownMember', 'gaol', ['state'], 1]]);
  });

  it('checks the selector expressions', () => {
    const r = checkPath(parsePath("state.deposits[id=1 + 'a'].amount", { selectors: true }), { state });
    assert.deepEqual(r.problems.map((p) => [p.code, p.segment, p.pos]), [['expression.typeMismatch', 2, 2]]);
  });

  it('passes through open maps and unknown roots', () => {
    assert.deepEqual(checkPath(parsePath('state.open.anything[id=1].id', { selectors: true }), { state }).problems, []);
    assert.equal(checkPath(parsePath('view.x.y'), { state }).type, ANY);
  });
});

describe('compatibility and union', () => {
  it('follows the rules for compatible types', () => {
    assert.ok(isCompatible(NUMBER, NUMBER));
    assert.ok(!isCompatible(NUMBER, STRING));
    assert.ok(isCompatible(ANY, STRING));
    assert.ok(isCompatible(NULL, STRING));
    assert.ok(isCompatible(STRING, ANY));
    assert.ok(!isCompatible(listOf(NUMBER), NUMBER));
    assert.ok(!isCompatible(listOf(NUMBER), listOf(STRING)));
    assert.ok(isCompatible(listOf(ANY), listOf(STRING)));
    const declared = mapOf({ a: NUMBER, b: STRING });
    assert.ok(isCompatible(mapOf({ a: NUMBER }), declared), 'members are not required');
    assert.ok(!isCompatible(mapOf({ a: STRING }), declared));
    assert.ok(!isCompatible(mapOf({ c: NUMBER }), declared), 'a closed declared type names every member');
    assert.ok(isCompatible(mapOf({ c: NUMBER }), mapOfRest(NUMBER)));
    assert.ok(!isCompatible(mapOf({ c: STRING }), mapOfRest(NUMBER)));
    assert.ok(isCompatible(mapOfRest(STRING), declared), 'the rest of an open value type is not compared');
    const ctx = createTypeContext(resolver());
    assert.ok(isCompatible(typeFromRef('number'), typeFromRef('integer')));
    assert.ok(isCompatible(STRING, typeFromRef('date')));
    assert.ok(!isCompatible(ctx.fromRef('Transaction[]'), NUMBER));
  });

  it('takes unions', () => {
    assert.equal(union(NUMBER, NUMBER), NUMBER);
    assert.equal(union(NULL, BOOLEAN), BOOLEAN);
    assert.equal(union(ANY, NUMBER), ANY);
    assert.equal(union(NUMBER, STRING), ANY);
    assert.equal(union(listOf(NUMBER), NUMBER), ANY);
    assert.ok(sameType(union(listOf(NUMBER), listOf(NULL)), listOf(NUMBER)));
    const u = union(mapOf({ a: NUMBER }), mapOfRest(STRING)) as MapType;
    assert.equal(u.closed, false);
    assert.equal(u.member('a'), ANY);
    assert.equal(u.rest, STRING);
  });

  it('describes types for messages', () => {
    assert.equal(describeType(listOf(NUMBER)), 'list<number>');
    assert.equal(describeType(mapOf({ a: NUMBER })), '{a: number}');
    assert.equal(describeType(mapOfRest(STRING)), 'map<string>');
  });
});

describe('types that refer to themselves, in unions', () => {
  const schemas: Record<string, unknown> = {
    Node: { type: 'object', properties: { left: 'Node', right: 'Node', v: 'number' }, additionalProperties: false },
    Twin: { type: 'object', properties: { left: 'Twin', right: 'Twin', v: 'number' }, additionalProperties: false },
    Third: { type: 'object', properties: { left: 'Third', right: 'Third', mid: 'Third', v: 'number' }, additionalProperties: false },
    Ping: { type: 'object', properties: { next: 'Pong', v: 'number' }, additionalProperties: false },
    Pong: { type: 'object', properties: { next: 'Ping', v: 'number' }, additionalProperties: false },
  };
  // Five types whose members point at one another in a rotating pattern, so
  // that unions of them reach many different subsets.
  for (let i = 0; i < 5; i++) {
    const props: Record<string, unknown> = { v: 'number' };
    for (let j = 0; j < 5; j++) props[`m${j}`] = `R${(i + j) % 5}`;
    schemas[`R${i}`] = { type: 'object', properties: props, additionalProperties: false };
  }
  const ctx = createTypeContext((ref) => schemas[ref.replace('#/types/', '')]);
  const t = (name: string): StaticType => ctx.fromRef(name);

  // A guard against a blow-up only: each case takes a few milliseconds on a
  // quiet machine; what bounds the work is that unions are shared objects.
  const GUARD_MS = 10_000;

  function timed<T>(fn: () => T): { value: T; ms: number } {
    const start = process.hrtime.bigint();
    const value = fn();
    return { value, ms: Number(process.hrtime.bigint() - start) / 1e6 };
  }

  it('gives the same union object for the same parts, in any order', () => {
    assert.equal(union(t('Node'), t('Twin')), union(t('Node'), t('Twin')));
    assert.equal(union(t('Node'), t('Twin')), union(t('Twin'), t('Node')));
    const u = union(t('Node'), t('Twin')) as MapType;
    assert.equal(u.member('left'), u);
    const a = listOf(NUMBER);
    const b = listOf(STRING);
    assert.equal(union(a, b), union(b, a));
  });

  it('compares a union of two types of the same shape, coming back to the same union', () => {
    const u = union(t('Node'), t('Twin'));
    // Every member read of the union returns the union itself, so a comparison meets a pair it has seen.
    const um = u as MapType;
    assert.equal(um.member('left'), u);
    assert.equal(um.member('right'), u);
    const r = timed(() => [isCompatible(u, t('Node')), isCompatible(t('Node'), u), sameType(u, union(t('Twin'), t('Node'))), isCompatible(t('Node'), t('Twin'))]);
    assert.deepEqual(r.value, [true, true, true, true]);
    assert.ok(r.ms < GUARD_MS, `${r.ms} ms`);
  });

  it('compares unions of several types that refer to themselves and to one another', () => {
    const r = timed(() => {
      const u = unionAll([t('Node'), t('Twin'), t('Third')]);
      const pp = union(t('Ping'), t('Pong'));
      return [isCompatible(u, t('Node')), isCompatible(pp, t('Ping')), sameType(pp, union(t('Pong'), t('Ping'))), isCompatible(u, t('Third'))];
    });
    assert.deepEqual(r.value, [false, true, true, true]);
    assert.ok(r.ms < GUARD_MS, `${r.ms} ms`);
  });

  it('stays bounded on unions that reach many subsets of types', () => {
    const r = timed(() => {
      const u = unionAll([t('R0'), t('R2')]);
      return [isCompatible(u, t('R1')), sameType(u, unionAll([t('R2'), t('R0')])), isCompatible(unionAll([t('R0'), t('R1'), t('R3')]), t('R4'))];
    });
    assert.deepEqual(r.value, [true, true, true]);
    // Reading members from a union of two of the rotating types reaches at
    // most the 31 non-empty sets of the five types, each one object.
    const reached = new Set<StaticType>();
    let frontier: StaticType[] = [unionAll([t('R0'), t('R2')])];
    while (frontier.length > 0) {
      const next: StaticType[] = [];
      for (const x of frontier) {
        if (reached.has(x) || x.kind !== 'map') continue;
        reached.add(x);
        for (const n of x.names()) if (n !== 'v') next.push(x.member(n) as StaticType);
      }
      frontier = next;
    }
    assert.ok(reached.size <= 31, `${reached.size} distinct types reached`);
    assert.ok(r.ms < GUARD_MS, `${r.ms} ms`);
  });

  it('checks an expression that reads through a union as deep as the source allows, meeting the same union at every step', () => {
    const scope = { state: ctx.fieldMap({ a: { type: 'Node' }, b: { type: 'Twin' } }), c: BOOLEAN };
    const deep = `(c ? state.a : state.b)${'.left'.repeat(90)}.v + 1`;
    const r = timed(() => checkExpression(parse(deep), scope));
    assert.deepEqual(r.value.problems, []);
    assert.equal(r.value.type, NUMBER);
    const wrong = timed(() => checkExpression(parse(`(c ? state.a : state.b)${'.right'.repeat(90)}.w`), scope));
    assert.deepEqual(wrong.value.problems.map((p) => p.code), ['expression.unknownMember']);
    assert.ok(r.ms + wrong.ms < GUARD_MS, `${r.ms + wrong.ms} ms`);
    const value = timed(() => checkValue({ x: `=(c ? state.a : state.b)${'.left'.repeat(85)}`, y: ['=state.a', '=state.b'] }, scope));
    assert.equal(value.value.problems.length, 0);
    assert.ok(isCompatible(value.value.type, mapOf({ x: t('Node'), y: listOf(t('Twin')) })));
    assert.ok(value.ms < GUARD_MS, `${value.ms} ms`);
    const path = timed(() => checkPath(parsePath(`state.a${'.left'.repeat(500)}.v`), scope));
    assert.equal(path.value.type, NUMBER);
    assert.ok(path.ms < GUARD_MS, `${path.ms} ms`);
    let walk: StaticType = union(t('Node'), t('Twin'));
    const seen = new Set<StaticType>();
    for (let i = 0; i < 500; i++) {
      seen.add(walk);
      walk = (walk as MapType).member(i % 2 === 0 ? 'left' : 'right') as StaticType;
    }
    assert.equal(seen.size, 1);
  });
});

describe('the onCall hook', () => {
  const items = listOf(mapOf({ qty: NUMBER, label: STRING }));
  const state = mapOf({ items, note: STRING });

  function calls(run: (onCall: (c: TypedCall) => void) => void): TypedCall[] {
    const seen: TypedCall[] = [];
    run((c) => seen.push(c));
    return seen;
  }

  it('gives the types of the arguments with list-macro variables bound', () => {
    const seen = calls((onCall) => checkExpression(parse("state.items.filter(i, can('act', {label: i.qty}))"), { state }, { onCall }));
    assert.equal(seen.length, 1);
    const [call] = seen;
    assert.equal(call?.name, 'can');
    assert.equal(call?.pos, 22);
    assert.equal(call?.args.length, 2);
    assert.equal(call?.types[0], STRING);
    const input = call?.types[1] as MapType;
    assert.equal(input.kind, 'map');
    assert.equal(input.closed, true);
    assert.equal(input.member('label'), NUMBER);
  });

  it('gives the types of the arguments with let names bound', () => {
    const seen = calls((onCall) => checkExpression(parse("let(x, 1, can('act', {n: x}))"), {}, { onCall }));
    assert.equal(seen.length, 1);
    assert.equal((seen[0]?.types[1] as MapType).member('n'), NUMBER);
  });

  it('is called once per call, in source order, for nested and repeated calls', () => {
    const expr = parse("size(lower(state.note)) + size(state.items) + state.items.map(i, abs(i.qty)).size() + nope(can('a'))");
    const seen = calls((onCall) => checkExpression(expr, { state }, { onCall }));
    assert.deepEqual(
      seen.map((c) => c.name),
      ['size', 'lower', 'size', 'abs', 'nope', 'can'],
    );
    assert.deepEqual(seen.map((c) => c.types.map((t) => t.kind)), [['string'], ['string'], ['list'], ['number'], ['boolean'], ['string']]);
    const sorted = [...seen].sort((a, b) => a.pos - b.pos);
    assert.deepEqual(seen, sorted);
  });

  it('is not called for method calls, list macros, has, default or let', () => {
    const seen = calls((onCall) => checkExpression(parse("state.note.size() + default(state.note, 'x').size() + let(y, 1, y) + (has(state.note) ? 1 : 0)"), { state }, { onCall }));
    assert.deepEqual(seen, []);
  });

  it('reaches calls inside path selectors, with their segment', () => {
    const path = parsePath("state.items[label=lower(x)].qty[n=can('a', {v: 1})]", { selectors: true });
    const seen = calls((onCall) => checkPath(path, { state, x: STRING }, { onCall }));
    assert.deepEqual(seen.map((c) => [c.name, c.segment, c.pos]), [['lower', 2, 0], ['can', 4, 0]]);
    assert.equal(seen[0]?.types[0], STRING);
  });

  it('reaches calls inside nested dynamic values, with their pointer', () => {
    const seen = calls((onCall) =>
      checkValue({ b: ["=state.items.map(i, can('act', {label: i.qty}))"], a: { 'x/y': '=upper(state.note)' }, c: 'plain' }, { state }, { onCall }),
    );
    assert.deepEqual(seen.map((c) => [c.name, c.pointer, c.pos]), [['upper', '/a/x~1y', 0], ['can', '/b/0', 19]]);
    assert.equal((seen[1]?.types[1] as MapType).member('label'), NUMBER);
  });

  it('lets an exception from the hook propagate', () => {
    assert.throws(
      () =>
        checkExpression(parse("can('a')"), {}, {
          onCall: () => {
            throw new Error('stop');
          },
        }),
      /stop/,
    );
  });

  it('changes no result or problem on the type vectors', () => {
    const vectors = JSON.parse(readFileSync(new URL('../../../conformance/0.2/expressions/types.json', import.meta.url), 'utf8')) as {
      expr: string;
      types: Record<string, unknown>;
    }[];
    let hooked = 0;
    for (const v of vectors) {
      const ctx = createTypeContext();
      const scope = new Map(Object.entries(v.types).map(([k, ref]) => [k, ctx.fromRef(ref)] as const));
      const tree = parse(v.expr);
      const plain = checkExpression(tree, scope);
      const withHook = checkExpression(tree, scope, { onCall: () => hooked++ });
      assert.deepEqual(withHook.problems, plain.problems, v.expr);
      assert.ok(sameType(withHook.type, plain.type), v.expr);
    }
    assert.ok(hooked > 50, `${hooked} calls seen`);
  });
});
