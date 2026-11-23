/**
 * Effects that happen once (core.md section 8.3): a `call` with `once` takes
 * effect at most once per effect record, kept outside the transaction,
 * across failed actions and restarts, and bounded per instance.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CORE, FakeProvider, TEST, alice, assertNoSensitiveInAudit, bob, def, loadOk, makeHost, openSession, state, testRegistry, ticks } from './helpers.ts';
import { ManualClock, MemoryStorage } from '../src/index.ts';
import type { Principal } from '../src/index.ts';
import { EffectRecords } from '../src/once.ts';

const NONE = { surface: null } as const;
const VISUAL = { surface: 'visual' } as const;

function store(): FakeProvider {
  return new FakeProvider('com.example.kv', 'org.openappdefinition.test:lookup', { put: (i) => `stored ${String(i['value'])}`.length > 0 });
}

const app = (grant: Record<string, unknown> = {}, rated = true) =>
  def({
    capabilities: { kv: { contract: 't:lookup', description: 'Store.' }, vault: { contract: 't:vault', description: 'Vault.' } },
    grants: {
      kv: { capability: 'kv', scopes: ['lookup.write'], reason: 'Store.', ...(rated ? { rate: { count: 1, per: 'P1D' } } : {}), ...grant },
      vault: { capability: 'vault', scopes: ['vault.write'], reason: 'Keep.' },
    },
    state: { n: { type: 'integer', initial: 0 }, out: { type: 'any', initial: null } },
    actions: {
      file: {
        description: 'File a report.',
        input: { id: { type: 'string', description: 'i' }, value: { type: 'string', description: 'v', default: 'a' }, failAfter: { type: 'boolean', description: 'f', default: false } },
        steps: [
          { call: 'kv.put', with: { key: '=input.id', value: '=input.value' }, once: '=`report:${input.id}`', as: 'r' },
          { set: 'state.out', to: '=r' },
          { set: 'state.n', to: '=state.n + 1' },
          { if: 'input.failAfter', then: [{ fail: 'app.later', message: 'a later step failed' }] },
        ],
      },
      bad: { description: 'B.', input: { key: { type: 'any', description: 'k' } }, steps: [{ call: 'kv.put', with: { key: 'k', value: 'v' }, once: '=input.key' }] },
      keep: { description: 'K.', steps: [{ call: 'vault.stash', with: { value: 'x' }, once: 'stash' }] },
    },
    surfaces: { visual: { start: 'home', views: { home: { body: { control: 'core:text', props: { value: 'Hi' } } } } } },
  });

test('a repeat with equal input gives the recorded output without calling, is audited as repeated and is not counted against the rate', async () => {
  const kv = store();
  const { host } = makeHost({ providers: [kv, new FakeProvider('test.vault', 'org.openappdefinition.test:vault', { stash: () => true })] });
  const a = await loadOk(host, app(), alice, 'once');
  // A later step fails: the action's writes are discarded, the effect stays recorded.
  const first = await a.invoke('file', { id: 'r1', failAfter: true }, NONE);
  assert.equal(!first.ok && first.error.code, 'app.later');
  assert.equal(state(a)['n'], 0);
  assert.equal(kv.count('put'), 1);
  assert.equal(kv.calls[0]!.input['key'], 'r1');
  // The retry is safe: the provider is not called again, and the rate of one a day is not used up by it.
  const retry = await a.invoke('file', { id: 'r1' }, NONE);
  assert.ok(retry.ok, JSON.stringify(retry));
  assert.equal(kv.count('put'), 1);
  assert.equal(state(a)['out'], true);
  const repeated = host.audit.query({ kind: 'operation' }).filter((r) => (r.data as Record<string, unknown>)['repeated'] === true);
  assert.equal(repeated.length, 1);
  // A different input under the same key fails, and the provider is not called.
  const other = await a.invoke('file', { id: 'r1', value: 'b' }, NONE);
  assert.equal(!other.ok && other.error.code, 'capability.onceMismatch');
  assert.equal(kv.count('put'), 1);
  // The rate counts real calls only: a second new effect today is refused.
  const second = await a.invoke('file', { id: 'r2' }, NONE);
  assert.equal(!second.ok && second.error.code, 'grant.rateLimited');
});

test('the key reaches the provider only on a call with once; a bad key fails the step without calling', async () => {
  const seen: unknown[] = [];
  const kv = new FakeProvider('com.example.kv', 'org.openappdefinition.test:lookup', { put: (_i, c) => (seen.push('once' in c ? c.once : 'absent'), true) });
  const d = app({}, false);
  (d.actions as Record<string, unknown>)['plain'] = { description: 'P.', steps: [{ call: 'kv.put', with: { key: 'k', value: 'v' } }] };
  const { host } = makeHost({ providers: [kv, new FakeProvider('test.vault', 'org.openappdefinition.test:vault', { stash: () => true })] });
  const a = await loadOk(host, d, alice, 'keys');
  assert.ok((await a.invoke('file', { id: 'k1' }, NONE)).ok);
  assert.ok((await a.invoke('plain', {}, NONE)).ok);
  assert.deepEqual(seen, ['report:k1', 'absent']);
  for (const key of ['', 'x'.repeat(201), 7]) {
    const r = await a.invoke('bad', { key }, NONE);
    assert.equal(!r.ok && r.error.code, 'capability.failed', JSON.stringify(key));
  }
  assert.equal(kv.count('put'), 2);
  assert.ok((await a.invoke('bad', { key: '\u{1F600}'.repeat(200) }, NONE)).ok, '200 code points is a good key');
});

test('a personal capability keeps one record per person; a failed call is not recorded', async () => {
  let failing = true;
  const vault = new FakeProvider('test.vault', 'org.openappdefinition.test:vault', {
    stash: () => {
      if (failing) throw new Error('not now');
      return true;
    },
  });
  const { host } = makeHost({ providers: [store(), vault] });
  const a = await loadOk(host, app(), alice, 'p');
  const b = await openSession(host, a, bob);
  assert.equal((await a.invoke('keep', {}, NONE)).ok, false);
  failing = false;
  assert.ok((await a.invoke('keep', {}, NONE)).ok);
  assert.ok((await a.invoke('keep', {}, NONE)).ok);
  assert.ok((await b.invoke('keep', {}, NONE)).ok);
  assert.deepEqual(vault.calls.map((c) => c.person?.id), ['alice', 'alice', 'bob'], 'tried twice for Alice (the first failed), once for Bob');
});

test('records survive a restart of the instance and are bounded: a full table of records younger than 30 days fails closed', async () => {
  const clock = new ManualClock('2026-03-02T09:00:00Z');
  const storage = new MemoryStorage();
  const kv = store();
  const { host } = makeHost({ clock, storage, providers: [kv, new FakeProvider('test.vault', 'org.openappdefinition.test:vault', { stash: () => true })], maxEffectRecordsPerPerson: 2 });
  let a = await loadOk(host, app({}, false), alice, 'bound');
  assert.ok((await a.invoke('file', { id: 'one' }, NONE)).ok);
  await a.dispose();
  a = await loadOk(host, app({}, false), alice, 'bound');
  assert.ok((await a.invoke('file', { id: 'one' }, NONE)).ok);
  assert.equal(kv.count('put'), 1, 'the record outlived the instance');
  assert.ok((await a.invoke('file', { id: 'two' }, NONE)).ok);
  const full = await a.invoke('file', { id: 'three' }, NONE);
  assert.equal(!full.ok && full.error.code, 'capability.failed');
  assert.equal(kv.count('put'), 2, 'the provider is not called when the record cannot be kept');
  // After 30 days the oldest makes room.
  clock.advance(31 * 24 * 3_600_000);
  assert.ok((await a.invoke('file', { id: 'three' }, NONE)).ok);
  assert.equal(kv.count('put'), 3);
  // The dropped record no longer protects its effect; the kept ones still do.
  assert.ok((await a.invoke('file', { id: 'two' }, NONE)).ok);
  assert.equal(kv.count('put'), 3);
});

test('a call held for an answer and then granted is recorded once', async () => {
  const kv = store();
  let asked = 0;
  const approver = { decide: async (rs: { key: string }[]) => ((asked++), Object.fromEntries(rs.map((r) => [r.key, {}]))) };
  const { host } = makeHost({ providers: [kv, new FakeProvider('test.vault', 'org.openappdefinition.test:vault', { stash: () => true })], approver });
  const a = await loadOk(host, app({ required: false }, false), alice, 'held');
  await a.open('visual');
  const before = asked;
  assert.ok((await a.invoke('file', { id: 'h' }, VISUAL)).ok);
  assert.equal(asked, before + 1, 'the call waited for the answer');
  assert.ok((await a.invoke('file', { id: 'h' }, VISUAL)).ok);
  assert.equal(kv.count('put'), 1);
});

test('a call made while another with the same identity is in progress waits for its outcome', async () => {
  const records = new EffectRecords({ app: { id: 'a', instance: 'i' }, storage: new MemoryStorage(), clock: new ManualClock('2026-03-02T09:00:00Z'), maxRecords: 10, maxBytes: 1_000_000 });
  const id = { part: [], alias: 'kv', operation: 'put', key: 'k', person: null };
  const first = await records.begin(id, 'd1', 'share');
  assert.equal(first.lookup.kind, 'none');
  let second: Awaited<ReturnType<EffectRecords['begin']>> | undefined;
  const waiting = records.begin(id, 'd1', 'share').then((c) => (second = c));
  await new Promise((r) => setImmediate(r));
  assert.equal(second, undefined, 'the second waits');
  await first.record('out', false);
  first.release();
  await waiting;
  assert.deepEqual(second!.lookup, { kind: 'repeat', output: 'out', tainted: false });
  second!.release();
  // Identities that differ in any member are different records, whatever characters they hold.
  const a = EffectRecords.idOf({ part: ['p'], alias: 'a.b', operation: 'c', key: 'k', person: null });
  const b = EffectRecords.idOf({ part: ['p', 'a'], alias: 'b', operation: 'c', key: 'k', person: null });
  assert.notEqual(a, b);
});

const vault = () => new FakeProvider('test.vault', 'org.openappdefinition.test:vault', { stash: () => true });

/** A store whose first call waits until `finish` is called, ignoring its signal, as a payment service might. */
function slowStore(): { kv: FakeProvider; finish: () => void } {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let first = true;
  const kv = new FakeProvider('com.example.kv', 'org.openappdefinition.test:lookup', {
    put: async () => {
      if (first) {
        first = false;
        await gate;
      }
      return true;
    },
  });
  return { kv, finish: () => release() };
}

test('a call cut off when its session ends is followed to its end: later calls wait for it, and its success is recorded', async () => {
  const { kv, finish } = slowStore();
  const { host } = makeHost({ providers: [kv, vault()] });
  const a = await loadOk(host, app({}, false), alice, 'cut');
  const b = await openSession(host, a, bob);
  const pending = a.invoke('file', { id: 'pay-7' }, NONE);
  await ticks();
  assert.equal(kv.count('put'), 1);
  await a.dispose();
  const r1 = await pending;
  assert.equal(!r1.ok && r1.error.code, 'action.failed', 'only the step of the ended work is abandoned');
  // Bob's call under the same identity waits while the first is in progress, then repeats its outcome.
  let bobDone = false;
  const retry = b.invoke('file', { id: 'pay-7' }, NONE).then((r) => ((bobDone = true), r));
  await ticks();
  assert.equal(bobDone, false, 'the identity is still in progress');
  finish();
  const r2 = await retry;
  assert.ok(r2.ok, JSON.stringify(r2));
  assert.equal(kv.count('put'), 1, 'the provider acted once');
});

test('a call in progress when the instance stops holds the identity on the instance built next', async () => {
  const { kv, finish } = slowStore();
  const { host } = makeHost({ providers: [kv, vault()] });
  let a = await loadOk(host, app({}, false), alice, 'stop');
  const pending = a.invoke('file', { id: 'pay-8' }, NONE);
  await ticks();
  await a.dispose();
  assert.equal(((await pending) as { ok: boolean }).ok, false);
  a = await loadOk(host, app({}, false), alice, 'stop');
  const retry = a.invoke('file', { id: 'pay-8' }, NONE);
  await ticks();
  finish();
  assert.ok((await retry).ok);
  assert.equal(kv.count('put'), 1);
});

test('a call whose provider never answers releases its identity when its time limit passes, and is not recorded', async () => {
  let calls = 0;
  const kv = new FakeProvider('com.example.kv', 'org.openappdefinition.test:lookup', { put: () => (++calls === 1 ? new Promise(() => {}) : true) });
  const { host, clock } = makeHost({ providers: [kv, vault()], callTimeoutMs: 1000 });
  const a = await loadOk(host, app({}, false), alice, 'never');
  const b = await openSession(host, a, bob);
  const pending = a.invoke('file', { id: 'x' }, NONE);
  await ticks();
  await a.dispose();
  await pending;
  clock.advance(1000);
  await ticks();
  assert.ok((await b.invoke('file', { id: 'x' }, NONE)).ok);
  assert.equal(kv.count('put'), 2, 'the outcome of the first is unknown, so the second goes ahead');
});

class FlakyStorage extends MemoryStorage {
  failLoad: RegExp | undefined;
  failSave: RegExp | undefined;
  /** Fails only the saves that keep a record of a call made: the record itself, and its entry in the table. */
  failRecords = false;
  override async load(key: Parameters<MemoryStorage['load']>[0]) {
    if (this.failLoad?.test(key.entry) === true) throw new Error('storage timeout');
    return super.load(key);
  }
  override async save(key: Parameters<MemoryStorage['save']>[0], value: unknown, expected: string | null) {
    if (this.failSave?.test(key.entry) === true) throw new Error('storage is full');
    const v = value as { digest?: unknown; entries?: unknown } | null;
    const keeps = v !== null && typeof v === 'object' && (v.digest !== undefined || (Array.isArray(v.entries) && v.entries.some((e) => Array.isArray(e) && Number(e[3]) > 0)));
    if (this.failRecords && key.entry.startsWith('$once.') && keeps) throw new Error('storage is full');
    return super.save(key, value, expected);
  }
}

test('a record or table that cannot be read, or is not a record, fails the call before the provider is called', async () => {
  const storage = new FlakyStorage();
  const kv = store();
  const first = makeHost({ storage, providers: [kv, vault()] });
  const a = await loadOk(first.host, app({}, false), alice, 'read');
  assert.ok((await a.invoke('file', { id: 'r' }, NONE)).ok);
  await a.dispose();
  // A host restarted over the same storage knows the record only from storage.
  const restart = async () => loadOk(makeHost({ storage, providers: [kv, vault()] }).host, app({}, false), alice, 'read');
  storage.failLoad = /^\$once\.(?!index)/;
  let b = await restart();
  const r = await b.invoke('file', { id: 'r' }, NONE);
  assert.equal(!r.ok && r.error.code, 'capability.failed');
  assert.equal(!r.ok && r.error.message, 'this cannot be done now: whether it was done already could not be checked');
  assert.ok(b.diagnostics().some((d) => /could not be read/.test(d.message)));
  storage.failLoad = /^\$once\.index\./;
  b = await restart();
  assert.equal(((await b.invoke('file', { id: 'new' }, NONE)) as { ok: boolean }).ok, false, 'a new effect needs the table');
  storage.failLoad = undefined;
  for (const d of storage.dump()) {
    if (!d.key.includes('"$once.') || d.key.includes('$once.index')) continue;
    const entry = JSON.parse(d.key)[5] as string;
    const key = { app: 'com.example.test', instance: 'read', scope: 'shared' as const, person: '', device: '', entry };
    await storage.save(key, { not: 'a record' }, d.record.version);
  }
  b = await restart();
  assert.equal(((await b.invoke('file', { id: 'r' }, NONE)) as { ok: boolean }).ok, false);
  assert.equal(kv.count('put'), 1, 'the provider was called only the first time');
});

test('a record whose save failed is honoured, saved again at a later save and when the instance stops, and reported each time', async () => {
  const storage = new FlakyStorage();
  const kv = store();
  const { host } = makeHost({ storage, providers: [kv, vault()] });
  let a = await loadOk(host, app({}, false), alice, 'save');
  storage.failRecords = true;
  assert.ok((await a.invoke('file', { id: 's1' }, NONE)).ok);
  assert.ok((await a.invoke('file', { id: 's1' }, NONE)).ok);
  assert.equal(kv.count('put'), 1, 'this host honours the record it could not save');
  assert.ok((await a.invoke('file', { id: 's2' }, NONE)).ok);
  assert.ok(a.diagnostics().filter((d) => /could not be saved/.test(d.message)).length >= 2, 'each failed save is reported');
  storage.failRecords = false;
  await a.dispose();
  await ticks();
  const saved = storage.dump().filter((d) => d.key.includes('"$once.') && !d.key.includes('$once.index'));
  assert.equal(saved.length, 2, 'both were saved when the instance stopped');
  // A restarted host knows them from storage.
  a = await loadOk(makeHost({ storage, providers: [kv, vault()] }).host, app({}, false), alice, 'save');
  assert.ok((await a.invoke('file', { id: 's1' }, NONE)).ok);
  assert.ok((await a.invoke('file', { id: 's2' }, NONE)).ok);
  assert.equal(kv.count('put'), 2);
});

test('records are bounded per person in number and bytes: a full share fails only its own calls, and a dropped record leaves nothing in storage', async () => {
  const kv = store();
  const { host, clock, storage } = makeHost({ providers: [kv, vault()], maxEffectRecordsPerPerson: 3 });
  const a = await loadOk(host, app({}, false), alice, 'share');
  const b = await openSession(host, a, bob);
  for (let i = 0; i < 3; i++) assert.ok((await b.invoke('file', { id: `junk-${i}` }, NONE)).ok);
  const full = await b.invoke('file', { id: 'junk-3' }, NONE);
  assert.equal(!full.ok && full.error.code, 'capability.failed');
  assert.ok((await a.invoke('file', { id: 'alice-1' }, NONE)).ok, "Bob's records do not stop Alice's call");
  assert.equal(kv.count('put'), 4);
  const records = () => storage.dump().filter((d) => d.key.includes('"$once.') && !d.key.includes('$once.index'));
  assert.equal(records().length, 4);
  // 31 days on, Bob's oldest makes room for his next, and is gone from storage.
  clock.advance(31 * 24 * 3_600_000);
  assert.ok((await b.invoke('file', { id: 'junk-3' }, NONE)).ok);
  assert.equal(records().length, 4);
  assert.ok(storage.dump().every((d) => d.record.value !== null), 'no record is saved as null');
  // The bound in bytes holds as well.
  const small = makeHost({ providers: [store(), vault()], maxEffectBytesPerPerson: 500 });
  const c = await loadOk(small.host, app({}, false), alice, 'bytes');
  const results: boolean[] = [];
  for (let i = 0; i < 4; i++) results.push((await c.invoke('file', { id: `b-${i}` }, NONE)).ok);
  assert.deepEqual(results, [true, true, true, false]);
});

test('a repeat still needs a covering grant: after a revoke it is grant.denied, after expiry grant.expired, and nothing is called', async () => {
  const kv = store();
  const { host } = makeHost({ providers: [kv, vault()] });
  const a = await loadOk(host, app({}, false), alice, 'revoked');
  assert.ok((await a.invoke('file', { id: 'x' }, NONE)).ok);
  assert.ok(a.revoke('kv').ok);
  const r = await a.invoke('file', { id: 'x' }, NONE);
  assert.equal(!r.ok && r.error.code, 'grant.denied');
  const kv2 = store();
  const approver = { decide: async (rs: { key: string }[]) => Object.fromEntries(rs.map((q) => [q.key, { duration: 'PT1H' }])) };
  const h2 = makeHost({ providers: [kv2, vault()], approver });
  const b = await loadOk(h2.host, app({}, false), alice, 'expiring');
  assert.ok((await b.invoke('file', { id: 'x' }, NONE)).ok);
  h2.clock.advance(2 * 3_600_000);
  const r2 = await b.invoke('file', { id: 'x' }, NONE);
  assert.equal(!r2.ok && r2.error.code, 'grant.expired');
  assert.equal(kv.count('put') + kv2.count('put'), 2);
});

test('the identity holds the operation and the part path: the same key elsewhere is another effect', async () => {
  const seen: string[] = [];
  const kv = new FakeProvider('com.example.kv', 'org.openappdefinition.test:lookup', { put: () => (seen.push('put'), true), mark: () => (seen.push('mark'), true) });
  const part = def(
    {
      capabilities: { kv: { contract: 't:lookup', description: 'Store.' } },
      grants: { kv: { capability: 'kv', scopes: ['lookup.write'], reason: 'Store.' } },
      actions: { file: { description: 'F.', steps: [{ call: 'kv.put', with: { key: 'k', value: 'v' }, once: 'same' }] } },
      exports: { actions: ['file'] },
    },
    'com.example.kvpart',
  );
  const parent = def({
    uses: { catalogs: { core: CORE, t: TEST }, definitions: { kvp: { id: 'com.example.kvpart', version: '^1.0.0' } } },
    capabilities: { kv: { contract: 't:lookup', description: 'Store.' } },
    grants: { kv: { capability: 'kv', scopes: ['lookup.write'], reason: 'Store.' } },
    parts: { p: { definition: 'kvp', capabilities: { kv: 'kv' } } },
    actions: {
      file: { description: 'F.', steps: [{ call: 'kv.put', with: { key: 'k', value: 'v' }, once: 'same' }] },
      look: { description: 'L.', steps: [{ call: 'kv.mark', with: { key: 'k' }, once: 'same' }] },
      both: { description: 'B.', steps: [{ run: 'p.file' }] },
    },
  });
  const { host } = makeHost({ providers: [kv, vault()], registry: testRegistry([part]) });
  const a = await loadOk(host, parent, alice, 'ids');
  for (const action of ['file', 'look', 'both', 'file', 'look', 'both']) {
    const r = await a.invoke(action, {}, NONE);
    assert.ok(r.ok, `${action}: ${JSON.stringify(r)}`);
  }
  assert.deepEqual(seen, ['put', 'mark', 'put'], 'three effects, each made once');
});

test('the digest is of the input after the contract\'s defaults', async () => {
  const kv = new FakeProvider('com.example.kv', 'org.openappdefinition.test:lookup', { mark: () => true });
  const d = app({}, false);
  // The contract gives mode the default "plain": leaving it out and giving the default are one input.
  (d.actions as Record<string, unknown>)['bare'] = { description: 'B.', steps: [{ call: 'kv.mark', with: { key: 'k' }, once: 'd' }] };
  (d.actions as Record<string, unknown>)['full'] = { description: 'F.', steps: [{ call: 'kv.mark', with: { key: 'k', mode: 'plain' }, once: 'd' }] };
  const { host } = makeHost({ providers: [kv, vault()] });
  const a = await loadOk(host, d, alice, 'digest');
  assert.ok((await a.invoke('bare', {}, NONE)).ok);
  const r = await a.invoke('full', {}, NONE);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(kv.count('mark'), 1);
});

test('a repeat of a call made with sensitive values marks the work as having read one, and its record never shows the output', async () => {
  const kv = new FakeProvider('com.example.kv', 'org.openappdefinition.test:lookup', { put: () => true });
  const d = app({}, false);
  (d.state as Record<string, unknown>)['secret'] = { type: 'string', sensitive: true, initial: 'same-text' };
  (d.state as Record<string, unknown>)['plain'] = { type: 'string', initial: 'same-text' };
  const send = (from: string) => ({ description: 'S.', steps: [{ call: 'kv.put', with: { key: 'k', value: `=state.${from}` }, once: 'k1', as: 'r' }, { return: '=r' }] });
  (d.actions as Record<string, unknown>)['sendSecret'] = send('secret');
  (d.actions as Record<string, unknown>)['sendPlain'] = send('plain');
  const { host } = makeHost({ providers: [kv, vault()] });
  const a = await loadOk(host, d, alice, 'secret');
  const first = await a.invoke('sendSecret', {}, NONE);
  assert.ok(first.ok, JSON.stringify(first));
  // The same input, now read from a value that is not sensitive: the repeat still carries the record's protection.
  const again = await a.invoke('sendPlain', {}, NONE);
  assert.ok(again.ok, JSON.stringify(again));
  assert.equal(kv.count('put'), 1);
  const repeated = host.audit.query({ kind: 'operation' }).find((r) => (r.data as Record<string, unknown>)['repeated'] === true)!;
  assert.equal((repeated.data as Record<string, unknown>)['output'], '[redacted]');
  const result = host.audit.query({ kind: 'action' }).filter((r) => (r.data as Record<string, unknown>)['action'] === 'sendPlain' && (r.data as Record<string, unknown>)['phase'] === 'result');
  assert.equal(result.length, 1);
  assert.equal((result[0]!.data as Record<string, unknown>)['output'], '[redacted]', 'the work read the recorded output, which is protected');
  assertNoSensitiveInAudit(host, a);
});

test('a principal for no person that the host admitted counts against a share of its own, not the owner\'s', async () => {
  const kv = store();
  const { host } = makeHost({ providers: [kv, vault()], maxEffectRecordsPerPerson: 2 });
  const d = app({}, false) as unknown as { surfaces: Record<string, unknown>; grants: Record<string, Record<string, unknown>> };
  d.surfaces['agent'] = {};
  // The vault is personal: a principal for no person holds none, so it is not required here.
  d.grants['vault'] = { ...d.grants['vault'], required: false };
  const a = await loadOk(host, d, alice, 'bot-share');
  const b = await openSession(host, a, bob);
  const bot: Principal = { id: 'public-bot', kind: 'agent', name: 'Bot', roles: [], onBehalfOf: null };
  host.admit(a.ref, bot, {});
  const loaded = await host.load(d, { principal: bot, instance: 'bot-share' });
  assert.ok(loaded.ok, JSON.stringify(!loaded.ok && loaded.error));
  const botApp = loaded.app;
  const results: boolean[] = [];
  for (let i = 0; i < 3; i++) results.push((await botApp.invoke('file', { id: `bot-${i}` })).ok);
  assert.deepEqual(results, [true, true, false], 'the bot fills only its own share');
  assert.ok((await a.invoke('file', { id: 'alice-1' }, NONE)).ok, "the bot's records do not count against the owner");
  assert.ok((await a.invoke('file', { id: 'alice-2' }, NONE)).ok);
  assert.ok((await b.invoke('file', { id: 'bob-1' }, NONE)).ok);
  assert.equal(kv.count('put'), 5);
});
