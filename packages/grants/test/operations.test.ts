import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { GrantError, attenuateRequest } from '../src/index.ts';
import type { AuthorizationResult, GrantRequest, IssuedGrant } from '../src/index.ts';
import { APP, CONTRACT, HTTP, READ_SAVINGS, agent, alice, ctx, harness, installed, op } from './helpers.ts';

function allowed(r: AuthorizationResult): void {
  assert.equal(r.allowed, true, r.allowed ? '' : r.reason);
}

function denied(r: AuthorizationResult, code = 'grant.denied'): void {
  assert.equal(r.allowed, false, 'expected a refusal');
  if (!r.allowed) assert.equal(r.code, code);
}

function throwsReason(fn: () => unknown, reason: string): void {
  assert.throws(fn, (e: unknown) => e instanceof GrantError && e.reason === reason, `expected ${reason}`);
}

const appPrincipal = { id: APP.instance, kind: 'app' as const };

/** One scope, `directory.read`, covers `find` and `manager`; the request names only `manager`. */
const PEOPLE = 'org.openappdefinition.core:directory';
const LOOK_UP: GrantRequest = { capability: 'people', scopes: ['directory.read'], operations: ['manager'], reason: 'Find the manager who approves each request.' };
const people = (operation: string, extra: Record<string, unknown> = {}) =>
  op('directory.read', { capability: 'people', operation, contract: PEOPLE, ...extra });
const peopleCtx = () => ctx({ request: 'lookUpManagers', contract: PEOPLE });

describe('operations on a request', () => {
  it('limit the grant to the operations named, within its scopes', () => {
    const h = installed();
    const g = h.store.issue(LOOK_UP, {}, peopleCtx());
    assert.deepEqual(g.operations, ['manager']);
    allowed(h.store.authorizeOperation(people('manager')));
    const r = h.store.authorizeOperation(people('find'));
    denied(r);
    if (!r.allowed) assert.equal(r.reason, 'the permission this app holds for people does not include find');
    denied(h.store.authorizeOperation(people('manager', { scope: 'directory.write' })));
  });

  it('a request without a list covers every operation within its scopes', () => {
    const h = installed();
    h.store.issue({ ...LOOK_UP, operations: undefined }, {}, peopleCtx());
    allowed(h.store.authorizeOperation(people('manager')));
    allowed(h.store.authorizeOperation(people('find')));
  });

  it('an approver may shorten the list, or add one where the request had none, and never lengthen it', () => {
    const h = installed();
    const two = { ...LOOK_UP, operations: ['manager', 'find'] };
    const g = h.store.issue(two, { operations: ['manager'] }, peopleCtx());
    assert.deepEqual(g.operations, ['manager']);
    denied(h.store.authorizeOperation(people('find')));
    throwsReason(() => h.store.issue(LOOK_UP, { operations: ['manager', 'find'] }, peopleCtx()), 'widen');
    throwsReason(() => h.store.issue(LOOK_UP, { operations: ['find'] }, peopleCtx()), 'widen');
    const h2 = installed();
    const narrowed = h2.store.issue({ ...LOOK_UP, operations: undefined }, { operations: ['find'] }, peopleCtx());
    assert.deepEqual(narrowed.operations, ['find']);
    denied(h2.store.authorizeOperation(people('manager')));
  });

  it('are validated: a non-empty list of distinct names, and never on a code request', () => {
    const h = installed();
    for (const operations of [[], ['manager', 'manager'], ['Manager'], ['a.b'], 'manager', [1]]) {
      throwsReason(() => h.store.issue({ ...LOOK_UP, operations } as never, {}, peopleCtx()), 'invalid');
      throwsReason(() => h.store.issue(LOOK_UP, { operations } as never, peopleCtx()), 'invalid');
    }
    throwsReason(() => attenuateRequest({ code: 'x', reason: 'y', operations: ['a'] } as never, undefined), 'invalid');
    throwsReason(() => attenuateRequest({ code: 'x', reason: 'y' }, { operations: ['a'] }), 'invalid');
  });

  it('a parent may shorten a part\'s list and never lengthen it', () => {
    const two = { ...LOOK_UP, operations: ['manager', 'find'] };
    assert.deepEqual(attenuateRequest(two, { operations: ['find'] })?.operations, ['find']);
    assert.deepEqual(attenuateRequest(two, undefined)?.operations, ['manager', 'find']);
    assert.deepEqual(attenuateRequest({ ...LOOK_UP, operations: undefined }, { operations: ['find'] })?.operations, ['find']);
    throwsReason(() => attenuateRequest(LOOK_UP, { operations: ['manager', 'find'] }), 'widen');
    throwsReason(() => attenuateRequest(LOOK_UP, { operations: ['find'] }), 'widen');
    // An attenuated request stays an upper bound for the approver.
    const attenuated = attenuateRequest(two, { operations: ['manager'] }) as GrantRequest;
    const h = installed();
    throwsReason(() => h.store.issue(attenuated, { operations: ['manager', 'find'] }, peopleCtx()), 'widen');
  });

  it('a grant carrying a list is not delegated, so the list cannot be changed that way', () => {
    const h = installed();
    const g = h.store.issue({ ...LOOK_UP, operations: ['manager', 'find'] }, {}, peopleCtx());
    for (const narrowing of [{}, { operations: ['find'] }, { operations: ['find', 'manager', 'remove'] }]) {
      throwsReason(() => h.store.delegate(g.id, appPrincipal, narrowing as never, appPrincipal), 'forbidden');
    }
  });

  it('a new answer replaces the list in force, and may narrow it', () => {
    const h = installed();
    const wide = h.store.issue({ ...LOOK_UP, operations: ['manager', 'find'] }, {}, peopleCtx());
    allowed(h.store.authorizeOperation(people('find')));
    const narrow = h.store.issue({ ...LOOK_UP, operations: ['manager', 'find'] }, { operations: ['manager'] }, peopleCtx());
    assert.equal(h.store.get(wide.id), undefined);
    assert.deepEqual(narrow.operations, ['manager']);
    denied(h.store.authorizeOperation(people('find')));
  });

  it('the check must name the operation', () => {
    const h = installed();
    h.store.issue({ ...LOOK_UP, operations: undefined }, {}, peopleCtx());
    const { operation: _o, ...without } = people('find');
    denied(h.store.authorizeOperation(without as never));
    denied(h.store.authorizeOperation(people('Find')));
    denied(h.store.authorizeOperation(people('')));
  });

  it('a grant approved by an agent under authority keeps the list', () => {
    const h = installed();
    const bot = agent('bot', alice);
    const auth = h.store.grantAuthority(bot, { contract: PEOPLE, scopes: ['directory.read'] }, alice);
    const g = h.store.issue(LOOK_UP, {}, ctx({ request: 'lookUpManagers', contract: PEOPLE, issuer: bot, authority: auth.id }));
    assert.deepEqual(g.operations, ['manager']);
    denied(h.store.authorizeOperation(people('find')));
    allowed(h.store.authorizeOperation(people('manager')));
  });
});

describe('operations and events', () => {
  const event = (name: string, payload: unknown = {}, extra: Record<string, unknown> = {}) => ({
    app: APP, principal: alice, capability: 'people', event: name, scope: 'directory.read', contract: PEOPLE, payload, env: {}, ...extra,
  });

  it('a grant whose request lists operations delivers only the events it names', () => {
    const h = installed();
    h.store.issue({ ...LOOK_UP, operations: ['manager', 'managerChanged'] }, {}, peopleCtx());
    allowed(h.store.authorizeEvent(event('managerChanged')));
    const r = h.store.authorizeEvent(event('personAdded'));
    denied(r);
    if (!r.allowed) assert.match(r.reason, /does not include the event personAdded/);
  });

  it('scope, list and where narrow delivery together; delivery is not a use', () => {
    const h = installed();
    h.store.issue({ ...LOOK_UP, operations: ['managerChanged'], where: "input.team == 'ops'", rate: { count: 1, per: 'P1D' } }, {}, peopleCtx());
    for (let i = 0; i < 5; i++) allowed(h.store.authorizeEvent(event('managerChanged', { team: 'ops' })));
    denied(h.store.authorizeEvent(event('managerChanged', { team: 'sales' })));
    denied(h.store.authorizeEvent(event('managerChanged', {})));
    denied(h.store.authorizeEvent(event('managerChanged', { team: 'ops' }, { scope: 'directory.write' })));
    denied(h.store.authorizeEvent(event('other', { team: 'ops' })));
  });
});

describe('egress and operations', () => {
  const TILES: GrantRequest = { capability: 'tiles', scopes: ['http.read'], reason: 'Map tiles' };
  const tilesCtx = () => ctx({ request: 'tiles', contract: HTTP, origin: 'https://tiles.example.com' });
  const READS = [{ operation: 'get', scope: 'http.read' }];
  const egress = (extra: Record<string, unknown> = {}) => ({ app: APP, principal: alice, origin: 'https://tiles.example.com', path: '/1/2/3.png', reads: READS, env: {}, ...extra });

  it('a grant without operations permits egress through a read scope, as before', () => {
    const h = installed();
    h.store.issue(TILES, {}, tilesCtx());
    allowed(h.store.authorizeEgress(egress()));
  });

  it('a grant whose request lists operations permits egress only if the list names a read operation', () => {
    const h = installed();
    h.store.issue({ ...TILES, operations: ['post'] }, {}, tilesCtx());
    const r = h.store.authorizeEgress(egress());
    denied(r);
    if (!r.allowed) assert.match(r.reason, /does not include an operation that reads/);
    const h2 = installed();
    h2.store.issue({ ...TILES, operations: ['post', 'get'] }, {}, tilesCtx());
    allowed(h2.store.authorizeEgress(egress()));
  });

  it('a narrowing that drops the read operation stops egress', () => {
    const h = installed();
    const g = h.store.issue({ ...TILES, operations: ['get', 'post'] }, { operations: ['post'] }, tilesCtx());
    assert.deepEqual(g.operations, ['post']);
    denied(h.store.authorizeEgress(egress()));
  });

  it('the read operation must be one the whole chain names under one scope', () => {
    const h2 = installed();
    const g2 = h2.store.issue({ ...TILES, scopes: ['http.read', 'http.head'], operations: ['get', 'head'] }, { scopes: ['http.head'], operations: ['get'] }, tilesCtx());
    assert.deepEqual(g2.scopes, ['http.head']);
    // get is read under http.read, which the grant no longer holds; head is under http.head, which it does not name.
    denied(h2.store.authorizeEgress(egress({ reads: [{ operation: 'get', scope: 'http.read' }, { operation: 'head', scope: 'http.head' }] })));
  });

  it('the check must carry the read operations; it cannot leave them out', () => {
    const h = installed();
    h.store.issue(TILES, {}, tilesCtx());
    const { reads: _r, ...without } = egress();
    for (const bad of [without, egress({ reads: [] }), egress({ reads: ['get'] }), egress({ reads: [{ operation: 'get' }] }), egress({ reads: [{ operation: 'get', scope: 'http.read', effect: 'read' }] }), egress({ scope: 'http.read' })]) {
      denied(h.store.authorizeEgress(bad as never));
    }
    const { principal: _p, ...noPrincipal } = egress();
    denied(h.store.authorizeEgress(noPrincipal as never));
  });
});

describe('adversarial: operations', () => {
  it('cannot be widened through issue, attenuation, delegation or restore', () => {
    const h = installed();
    throwsReason(() => h.store.issue(LOOK_UP, { operations: ['manager', 'find'] }, peopleCtx()), 'widen');
    throwsReason(() => attenuateRequest(LOOK_UP, { operations: ['find'] }), 'widen');
    const g = h.store.issue(LOOK_UP, {}, peopleCtx());
    throwsReason(() => h.store.delegate(g.id, appPrincipal, { operations: ['manager', 'find'] } as never, appPrincipal), 'forbidden');
    // Under authority: the agent's grant keeps the request's list.
    const bot = agent('bot', alice);
    const auth = h.store.grantAuthority(bot, { contract: PEOPLE, scopes: ['directory.read'] }, alice);
    throwsReason(() => h.store.issue(LOOK_UP, { operations: ['manager', 'find'] }, ctx({ request: 'search', contract: PEOPLE, issuer: bot, authority: auth.id })), 'widen');
    // A restored grant with a malformed list is refused.
    const snap = JSON.parse(JSON.stringify(h.store.snapshot()));
    const copy = JSON.parse(JSON.stringify(snap));
    copy.grants.find((x: IssuedGrant) => x.id === g.id).operations = [];
    throwsReason(() => harness().store.restore(copy), 'tampered');
  });

  it('name matching is exact', () => {
    const h = installed();
    h.store.issue(LOOK_UP, {}, peopleCtx());
    for (const name of ['managers', 'manage', 'managerX', 'mAnager']) denied(h.store.authorizeOperation(people(name)));
    denied(h.store.authorizeOperation(people('manager', { capability: 'bank', contract: CONTRACT })));
  });

  it('a list on one request does not narrow or widen another request on the same capability', () => {
    const h = installed();
    h.store.issue(LOOK_UP, {}, peopleCtx());
    h.store.issue({ ...LOOK_UP, operations: ['find'] }, {}, ctx({ request: 'search', contract: PEOPLE }));
    allowed(h.store.authorizeOperation(people('manager')));
    allowed(h.store.authorizeOperation(people('find')));
    denied(h.store.authorizeOperation(people('remove')));
    void READ_SAVINGS;
  });
});
