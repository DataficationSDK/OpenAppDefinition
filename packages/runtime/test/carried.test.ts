import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AuditLog, GrantStore } from '@openappdefinition/grants';
import { definitionDigestSync } from '@openappdefinition/core';
import { ManualClock, MemoryStorage } from '../src/index.ts';
import type { ApprovalRequest, ReportItem } from '../src/index.ts';
import { CORE, FakeProvider, TEST, alice, approver, def, makeHost, readJson, repo, testRegistry } from './helpers.ts';

/**
 * Parts whose definitions come with the file: what the resolution report
 * says of them, that the app holds its definitions without `included`, and
 * that a carried part of another digest is an update of the instance, as a
 * part found anywhere else would be (core sections 4 and 6.4.1).
 */

const BANK = 'org.openappdefinition.test:bank';

/** A part on the test bank that asks to read savings, with the reason given. */
function savings(reason = 'Read savings.') {
  return def({
    capabilities: { bank: { contract: 't:bank', description: 'Bank.' } },
    grants: { readSavings: { capability: 'bank', scopes: ['transactions.read'], reason } },
  }, 'com.example.carried-savings');
}

function brand() {
  const base = readJson(`${repo}/catalogs/core/default.oaddesign.json`) as Record<string, unknown>;
  return { ...base, id: 'com.example.carried-brand', version: '1.0.0', meta: { name: 'Brand', description: 'A design system carried in the file.' } };
}

/** An app with one part, `kid`, whose definition it carries when `carried` is given; the app itself asks to read the bank. A fresh copy, so no two members share an object. */
function app(carried?: unknown[], design = false) {
  return JSON.parse(JSON.stringify({
    ...def({
      uses: {
        catalogs: { core: CORE, t: TEST },
        definitions: { kid: { id: 'com.example.carried-savings', version: '^1.0.0' } },
        ...(design ? { design: { id: 'com.example.carried-brand', version: '^1.0.0' } } : {}),
      },
      capabilities: { bank: { contract: 't:bank', description: 'Bank.' } },
      grants: { readBank: { capability: 'bank', scopes: ['transactions.read'], reason: 'Read.' } },
      parts: { kid: { definition: 'kid', capabilities: { bank: 'bank' } } },
    }),
    ...(carried === undefined ? {} : { included: carried }),
  })) as Record<string, unknown>;
}

function bankProvider(): FakeProvider {
  return new FakeProvider('com.example.bank', BANK, { listTransactions: () => [] });
}

/** A host that keeps its grants, audit and storage between loads of the instance `home`. */
function world() {
  const clock = new ManualClock('2026-03-02T09:00:00Z');
  const storage = new MemoryStorage();
  let n = 0;
  const audit = new AuditLog({ now: () => clock.now(), newId: () => `r${++n}` });
  const grants = new GrantStore({ now: () => clock.now(), newId: () => `g${++n}`, audit });
  return { clock, storage, audit, grants };
}

async function loadIn(w: ReturnType<typeof world>, definition: unknown, principal = alice, extra: unknown[] = []) {
  const seen: ApprovalRequest[][] = [];
  const { host } = makeHost({ registry: testRegistry(extra), clock: w.clock, storage: w.storage, audit: w.audit, grants: w.grants, approver: approver({}, seen), providers: [bankProvider()] });
  const r = await host.load(definition, { principal, instance: 'home' });
  if (r.ok) await r.app.settled();
  return { host, r, asked: seen.flat() };
}

const itemOf = (items: ReportItem[], kind: string, name: string): ReportItem | undefined => items.find((i) => i.kind === kind && i.name === name);

test('the report says that a part and a design system came with the file, and says nothing of the kind otherwise', async () => {
  const carried = await loadIn(world(), app([savings(), brand()], true));
  assert.ok(carried.r.ok, carried.r.ok ? '' : carried.r.error.message);
  assert.deepEqual(itemOf(carried.r.report.items, 'part', 'kid'), {
    kind: 'part', name: 'kid', pointer: '/parts/kid', status: 'satisfied', note: 'carried in the file',
    detail: { id: 'com.example.carried-savings', version: '1.0.0', carried: true },
  });
  assert.deepEqual(itemOf(carried.r.report.items, 'design', 'com.example.carried-brand'), {
    kind: 'design', name: 'com.example.carried-brand', pointer: '/uses/design', status: 'satisfied', note: 'carried in the file',
  });
  // The app holds its definitions without the carried copies, as it holds them without the bytes of pictures.
  assert.equal(Object.hasOwn(carried.r.app.definition, 'included'), false);
  assert.equal(Object.hasOwn(carried.r.app.linked.definition, 'included'), false);
  assert.equal(carried.r.app.linked.parts['kid']!.carried, true);

  const found = await loadIn(world(), app(undefined, true), alice, [savings(), brand()]);
  assert.ok(found.r.ok);
  assert.deepEqual(itemOf(found.r.report.items, 'part', 'kid'), {
    kind: 'part', name: 'kid', pointer: '/parts/kid', status: 'satisfied', detail: { id: 'com.example.carried-savings', version: '1.0.0' },
  });
  assert.equal(itemOf(found.r.report.items, 'design', 'com.example.carried-brand')!.note, undefined);
});

test('a carried part with a missing capability says both in one note', async () => {
  const { host } = makeHost({ providers: [] });
  const r = await host.load(app([savings()]), { principal: alice });
  assert.equal(r.ok, false);
  assert.equal(itemOf(r.report.items, 'part', 'kid')?.note, 'carried in the file; a capability the part requires is missing');
});

test('the same app with another carried copy of a part is an update: only the owner makes it, and a changed request is asked again', async () => {
  const w = world();
  const first = await loadIn(w, app([savings()]));
  assert.ok(first.r.ok);
  assert.deepEqual(first.asked.map((r) => [r.part.join('.'), r.name, r.carried]).sort(), [['', 'readBank', undefined], ['kid', 'readSavings', true]]);
  await first.r.app.dispose();

  // Another copy of the part under the same id and version: the app's own digest does not change, since it leaves included out.
  const changed = app([savings('Read your savings to show progress.')]);
  assert.equal(definitionDigestSync(changed), definitionDigestSync(app([savings()])));
  assert.notEqual(definitionDigestSync(savings('Read your savings to show progress.')), definitionDigestSync(savings()));

  // Loading the same file again is no update and asks nothing.
  const again = await loadIn(w, app([savings()]));
  assert.ok(again.r.ok);
  assert.equal(again.asked.length, 0);
  await again.r.app.dispose();

  // A member who presents the other copy is refused, as for any change of the definition.
  const bob = { id: 'bob', kind: 'person' as const, name: 'Bob', roles: [], onBehalfOf: null };
  const member = makeHost({ registry: testRegistry(), clock: w.clock, storage: w.storage, audit: w.audit, grants: w.grants, providers: [bankProvider()] }).host;
  member.admit({ id: 'com.example.test', instance: 'home' }, bob, { actions: [] });
  const refused = await member.load(changed, { principal: bob, instance: 'home' });
  assert.equal(refused.ok ? '' : refused.error.code, 'instance.forbidden');

  // The owner's load is an update: recorded as one, and the part's changed request is asked again.
  const updated = await loadIn(w, changed);
  assert.ok(updated.r.ok);
  assert.deepEqual(updated.asked.map((r) => [r.part.join('.'), r.name, r.replaces]), [['kid', 'readSavings', true]]);
  const update = w.audit.query({ app: { id: 'com.example.test', instance: 'home' }, kind: 'update' }).filter((r) => (r.data as Record<string, unknown>)['check'] === 'definition');
  assert.equal(update.length, 1);
  assert.equal(update[0]!.principal?.id, 'alice');
});

/**
 * When only a part changed: the update record names each part whose
 * definition changed, and a member is told at their next use, once, as
 * after a change of the app's own definition (core section 6.4.1).
 */

const HOME = { id: 'com.example.test', instance: 'home' };
const bob = { id: 'bob', kind: 'person' as const, name: 'Bob', roles: [], onBehalfOf: null };
const bobSeen = { app: HOME.id, instance: HOME.instance, scope: 'user' as const, person: 'person:bob', device: '', entry: '$seen' };

/** Loads the instance `home` as Bob, admitting him first when asked; returns what the load said changed. */
async function asBob(w: ReturnType<typeof world>, definition: unknown, extra: unknown[] = [], admit = false) {
  const { host } = makeHost({ registry: testRegistry(extra), clock: w.clock, storage: w.storage, audit: w.audit, grants: w.grants, providers: [bankProvider()] });
  if (admit) host.admit(HOME, bob, { actions: [] });
  const r = await host.load(definition, { principal: bob, instance: 'home' });
  assert.ok(r.ok, r.ok ? '' : r.error.message);
  await r.app.dispose();
  return r.changed;
}

/** The data of every update record of the definition, oldest first. */
function updates(w: ReturnType<typeof world>): Record<string, unknown>[] {
  return w.audit.query({ app: HOME, kind: 'update' }).map((r) => r.data as Record<string, unknown>).filter((d) => d['check'] === 'definition');
}

/** Alice installs `before`, Bob opens it, and Alice loads `after`: returns the one update record. */
async function updateTo(w: ReturnType<typeof world>, before: unknown, after: unknown, extraBefore: unknown[] = [], extraAfter: unknown[] = extraBefore) {
  const first = await loadIn(w, before, alice, extraBefore);
  assert.ok(first.r.ok, first.r.ok ? '' : first.r.error.message);
  await first.r.app.dispose();
  assert.equal(await asBob(w, before, extraBefore, true), undefined);
  const updated = await loadIn(w, after, alice, extraAfter);
  assert.ok(updated.r.ok, updated.r.ok ? '' : updated.r.error.message);
  // The owner who made the update is not told of it.
  assert.equal(updated.r.changed, undefined);
  await updated.r.app.dispose();
  const records = updates(w);
  assert.equal(records.length, 1);
  return records[0]!;
}

const KID = 'com.example.carried-savings';

test('an update that changes only a carried part names that part in its record, and a member is told once', async () => {
  const w = world();
  const old = savings();
  const fresh = savings('Read your savings to show progress.');
  const record = await updateTo(w, app([old]), app([fresh]));
  const digest = definitionDigestSync(app([old]));
  assert.deepEqual(record, {
    check: 'definition', fromVersion: '1.0.0', fromDigest: digest, toVersion: '1.0.0', toDigest: digest,
    parts: [{ part: ['kid'], fromId: KID, fromVersion: '1.0.0', fromDigest: definitionDigestSync(old), toId: KID, toVersion: '1.0.0', toDigest: definitionDigestSync(fresh) }],
    partsChanged: 1,
  });
  assert.deepEqual(await asBob(w, app([fresh])), { fromVersion: '1.0.0', toVersion: '1.0.0' });
  assert.equal(await asBob(w, app([fresh])), undefined);
});

test('a part found in the registry, and a part of a part, are named the same way', async () => {
  const w = world();
  const record = await updateTo(w, app(), app(), [savings()], [savings('Read your savings to show progress.')]);
  assert.deepEqual(record['parts'], [{
    part: ['kid'], fromId: KID, fromVersion: '1.0.0', fromDigest: definitionDigestSync(savings()),
    toId: KID, toVersion: '1.0.0', toDigest: definitionDigestSync(savings('Read your savings to show progress.')),
  }]);
  assert.deepEqual(await asBob(w, app(), [savings('Read your savings to show progress.')]), { fromVersion: '1.0.0', toVersion: '1.0.0' });
  assert.equal(await asBob(w, app(), [savings('Read your savings to show progress.')]), undefined);

  // The app includes a middle part, which includes `kid`: only the part of the part changes.
  const middle = def({
    uses: { catalogs: { core: CORE, t: TEST }, definitions: { kid: { id: KID, version: '^1.0.0' } } },
    capabilities: { bank: { contract: 't:bank', description: 'Bank.' } },
    parts: { kid: { definition: 'kid', capabilities: { bank: 'bank' } } },
  }, 'com.example.carried-middle');
  const outer = (kid: unknown) => JSON.parse(JSON.stringify({
    ...def({
      uses: { catalogs: { core: CORE, t: TEST }, definitions: { mid: { id: 'com.example.carried-middle', version: '^1.0.0' } } },
      capabilities: { bank: { contract: 't:bank', description: 'Bank.' } },
      parts: { mid: { definition: 'mid', capabilities: { bank: 'bank' } } },
    }),
    included: [middle, kid],
  })) as Record<string, unknown>;
  const nested = world();
  const deep = await updateTo(nested, outer(savings()), outer(savings('Read your savings to show progress.')));
  assert.equal(deep['partsChanged'], 1);
  assert.deepEqual((deep['parts'] as Record<string, unknown>[]).map((p) => [p['part'], p['fromDigest'], p['toDigest']]), [
    [['mid', 'kid'], definitionDigestSync(savings()), definitionDigestSync(savings('Read your savings to show progress.'))],
  ]);
  assert.deepEqual(await asBob(nested, outer(savings('Read your savings to show progress.'))), { fromVersion: '1.0.0', toVersion: '1.0.0' });
  assert.equal(await asBob(nested, outer(savings('Read your savings to show progress.'))), undefined);
});

test('a kept $seen that holds the app digest alone tells of nothing while that digest stands, and is kept again with the parts', async () => {
  const w = world();
  const first = await loadIn(w, app([savings()]));
  assert.ok(first.r.ok);
  await first.r.app.dispose();
  assert.equal(await asBob(w, app([savings()]), [], true), undefined);
  const kept = await w.storage.load(bobSeen);
  assert.equal(typeof (kept?.value as Record<string, unknown>)['parts'], 'string');
  // The entry as it was kept before parts were counted: the app's digest and version.
  const earlier = { digest: definitionDigestSync(app([savings()])), version: '1.0.0' };
  const writeEarlier = async (): Promise<void> => {
    const cur = await w.storage.load(bobSeen);
    assert.ok((await w.storage.save(bobSeen, earlier, cur?.version ?? null)).ok);
  };
  await writeEarlier();

  // The owner opens it again, unchanged: no update, Bob is not told of anything, and his entry now holds the parts.
  const again = await loadIn(w, app([savings()]));
  assert.ok(again.r.ok);
  await again.r.app.dispose();
  assert.equal(await asBob(w, app([savings()])), undefined);
  assert.equal(typeof ((await w.storage.load(bobSeen))?.value as Record<string, unknown>)['parts'], 'string');

  // The entry without parts again, then an update that changes only the part: such an entry cannot say which parts
  // Bob saw, so he is not told; it is kept again with the parts, and the next change of a part is told.
  await writeEarlier();
  const changed = app([savings('Read your savings to show progress.')]);
  const updated = await loadIn(w, changed);
  assert.ok(updated.r.ok);
  await updated.r.app.dispose();
  assert.equal(updates(w).length, 1);
  assert.equal(await asBob(w, changed), undefined);
  const once = app([savings('Read your savings to draw the bar.')]);
  const later = await loadIn(w, once);
  assert.ok(later.r.ok);
  await later.r.app.dispose();
  assert.deepEqual(await asBob(w, once), { fromVersion: '1.0.0', toVersion: '1.0.0' });
  assert.equal(await asBob(w, once), undefined);
});

test('an update that changes many parts at once names the first 32 by path and counts them all', async () => {
  const many = (copy: unknown) => {
    const parts: Record<string, unknown> = {};
    for (let i = 0; i < 40; i++) parts[`p${String(i).padStart(2, '0')}`] = { definition: 'kid', capabilities: { bank: 'bank' } };
    const a = app([copy]);
    a['parts'] = parts;
    return a;
  };
  const w = world();
  const record = await updateTo(w, many(savings()), many(savings('Read your savings to show progress.')));
  assert.equal(record['partsChanged'], 40);
  const listed = record['parts'] as Record<string, unknown>[];
  assert.equal(listed.length, 32);
  assert.deepEqual(listed.map((p) => (p['part'] as string[]).join('.')), Array.from({ length: 32 }, (_, i) => `p${String(i).padStart(2, '0')}`));
  assert.equal(JSON.stringify(record).length < 16_000, true);
});
