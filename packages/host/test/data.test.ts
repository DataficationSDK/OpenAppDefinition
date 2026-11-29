import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { sealSnapshot } from '@openappdefinition/grants';
import { ManualClock } from '@openappdefinition/runtime';
import type { ApprovalRequest, Approver, Decision, Principal, ProviderInstance } from '@openappdefinition/runtime';
import { schedulerProvider } from '@openappdefinition/providers';
import type { SchedulerProvider } from '@openappdefinition/providers';
import { wakesWhileWorking } from '../src/data.ts';
import { FileStateStorage, HostError, assembleHost, loadInstance, loadSource, openAppData, writeFileAtomic } from '../src/index.ts';
import { counterDefinition, tempDir, writeApp } from './helpers.ts';

const POSIX = process.platform !== 'win32';

function approver(asked: ApprovalRequest[][]): Approver {
  return {
    async decide(requests) {
      asked.push(requests);
      const out: Record<string, Decision> = {};
      for (const r of requests) out[[...r.part, r.name].join('.')] = {};
      return out;
    },
  };
}

/** One run of the counter: load, optionally act, close. */
async function run(definition: string, data: string, act?: (app: import('@openappdefinition/runtime').App, person: Principal) => Promise<void>): Promise<{ asked: ApprovalRequest[][]; count: unknown }> {
  const source = await loadSource({ definition, data });
  const store = await openAppData(source.dataDir, source.linked.definition.id);
  const asked: ApprovalRequest[][] = [];
  const assembled = assembleHost(source, store, { approver: approver(asked) });
  try {
    const result = await loadInstance(assembled, source, store);
    assert.ok(result.ok, result.ok ? '' : result.error.message);
    const app = result.app;
    await app.open('visual');
    if (act !== undefined) await act(app, source.person);
    await app.settled();
    const count = app.snapshot().state['count'];
    await app.close('visual');
    await app.dispose();
    return { asked, count };
  } finally {
    assembled.dispose();
    await store.close();
  }
}

/** The counter with its notification required, so the first run asks for it. */
function requiredNotify(): Record<string, unknown> {
  const def = counterDefinition();
  (def['grants'] as Record<string, Record<string, unknown>>)['tellMe']!['required'] = true;
  (def['capabilities'] as Record<string, Record<string, unknown>>)['notify']!['required'] = true;
  return def;
}

function appDir(data: string): string {
  return join(data, 'apps', 'com.example.hostcounter');
}

async function setUp(t: Parameters<typeof tempDir>[0]): Promise<{ definition: string; data: string }> {
  const dir = tempDir(t);
  const definition = writeApp(dir, requiredNotify());
  const data = join(dir, 'data');
  const first = await run(definition, data, async (app) => {
    const r = await app.invoke('bump', {}, { surface: 'visual' });
    assert.ok(r.ok);
  });
  assert.equal(first.asked.length, 1, 'the first run asks for approval');
  assert.equal(first.count, 1);
  return { definition, data };
}

test('state, grants and the audit log survive a restart, and a second run asks for nothing', async (t) => {
  const { definition, data } = await setUp(t);
  const second = await run(definition, data, async (app) => {
    assert.ok((await app.invoke('bump', {}, { surface: 'visual' })).ok);
  });
  assert.equal(second.asked.length, 0, 'grants approved earlier are reused');
  assert.equal(second.count, 2);
  const third = await run(definition, data);
  assert.equal(third.count, 2);
  const source = await loadSource({ definition, data });
  const store = await openAppData(source.dataDir, source.linked.definition.id);
  try {
    const kinds = new Set(store.audit.query({}).map((r) => r.kind));
    for (const k of ['grant.issue', 'action', 'state', 'lifecycle']) assert.ok(kinds.has(k as never), `the audit log kept ${k} records`);
    assert.ok(store.grants.list({ kind: 'capability', valid: true }).some((g) => g.request === 'tellMe'));
    // The code module needs no answer: its grant is given as the app opens, and kept with the others.
    assert.ok(store.grants.list({ kind: 'code', valid: true }).some((g) => g.request === 'spinning'), 'the code grant is kept too');
  } finally {
    await store.close();
  }
});

test('the instance id is created once and kept', async (t) => {
  const { definition, data } = await setUp(t);
  const source = await loadSource({ definition, data });
  const a = await openAppData(source.dataDir, source.linked.definition.id);
  const id = a.instance;
  await a.close();
  const b = await openAppData(source.dataDir, source.linked.definition.id);
  assert.equal(b.instance, id);
  await b.close();
});

async function refused(definition: string, data: string): Promise<HostError> {
  const source = await loadSource({ definition, data });
  const err = await openAppData(source.dataDir, source.linked.definition.id).catch((e: unknown) => e);
  assert.ok(err instanceof HostError, `expected a HostError, got ${String(err)}`);
  assert.equal(err.code, 'host.data');
  assert.match(err.message, /could not be trusted/);
  assert.match(err.message, /move or delete/);
  return err;
}

function snapshotOf(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of readdirSync(dir)) out[name] = readFileSync(join(dir, name), 'utf8');
  return out;
}

test('an edited grants snapshot is refused and nothing is overwritten', async (t) => {
  const { definition, data } = await setUp(t);
  const path = join(appDir(data), 'grants.json');
  const sealed = JSON.parse(readFileSync(path, 'utf8')) as { text: string };
  const grants = JSON.parse(sealed.text) as { grants: { revokedAt?: string; expiresAt?: string }[] };
  // A consistent edit that restore alone would accept: every grant now lasts until 2099.
  for (const g of grants.grants) g.expiresAt = '2099-01-01T00:00:00Z';
  sealed.text = JSON.stringify(grants);
  writeFileSync(path, JSON.stringify(sealed));
  const before = snapshotOf(appDir(data));
  await refused(definition, data);
  assert.deepEqual(snapshotOf(appDir(data)), before);
});

test('a truncated audit snapshot is refused', async (t) => {
  const { definition, data } = await setUp(t);
  const path = join(appDir(data), 'audit.json');
  const text = readFileSync(path, 'utf8');
  writeFileSync(path, text.slice(0, Math.floor(text.length / 2)));
  const before = snapshotOf(appDir(data));
  await refused(definition, data);
  assert.deepEqual(snapshotOf(appDir(data)), before);
});

test('snapshots sealed with another key are refused', async (t) => {
  const { definition, data } = await setUp(t);
  const keyPath = join(data, 'seal.key');
  writeFileSync(keyPath, `${Buffer.alloc(32, 7).toString('base64url')}\n`, { mode: 0o600 });
  const before = snapshotOf(appDir(data));
  const err = await refused(definition, data);
  assert.match(err.message, /another key|did not pass/);
  assert.deepEqual(snapshotOf(appDir(data)), before);
});

test('a missing sealing key is refused rather than replaced', async (t) => {
  const { definition, data } = await setUp(t);
  const { unlinkSync, existsSync } = await import('node:fs');
  unlinkSync(join(data, 'seal.key'));
  await refused(definition, data);
  assert.equal(existsSync(join(data, 'seal.key')), false);
});

test('an older grants snapshot put back is refused', async (t) => {
  const { definition, data } = await setUp(t);
  const path = join(appDir(data), 'grants.json');
  const old = readFileSync(path, 'utf8');
  // Later the person withdraws the optional notification grant, which writes a newer snapshot.
  const source = await loadSource({ definition, data });
  const store = await openAppData(source.dataDir, source.linked.definition.id);
  const g = store.grants.list({ kind: 'capability', valid: true }).find((x) => x.request === 'tellMe')!;
  store.grants.revoke(g.id, source.person);
  await store.close();
  assert.notEqual(readFileSync(path, 'utf8'), old);
  writeFileSync(path, old);
  const before = snapshotOf(appDir(data));
  const err = await refused(definition, data);
  assert.match(err.message, /older/);
  assert.deepEqual(snapshotOf(appDir(data)), before);
});

test('a damaged state file is refused with a clear error', async (t) => {
  const { definition, data } = await setUp(t);
  writeFileSync(join(appDir(data), 'state.json'), '{"format":"oad-host-state","version":1,"counter":');
  const source = await loadSource({ definition, data });
  const err = await openAppData(source.dataDir, source.linked.definition.id).catch((e: unknown) => e);
  assert.ok(err instanceof HostError);
  assert.equal(err.code, 'host.data');
  assert.match(err.message, /state/);
});

test('files are private to their owner', { skip: !POSIX }, async (t) => {
  const { data } = await setUp(t);
  assert.equal(statSync(data).mode & 0o777, 0o700);
  assert.equal(statSync(join(data, 'apps')).mode & 0o777, 0o700);
  assert.equal(statSync(appDir(data)).mode & 0o777, 0o700);
  assert.equal(statSync(join(data, 'seal.key')).mode & 0o777, 0o600);
  for (const name of readdirSync(appDir(data))) assert.equal(statSync(join(appDir(data), name)).mode & 0o777, 0o600, name);
  assert.deepEqual(readdirSync(appDir(data)).sort(), ['audit.json', 'grants.json', 'index.json', 'state.json']);
});

test('a data directory open to others is made private', { skip: !POSIX }, async (t) => {
  const { definition, data } = await setUp(t);
  const { chmodSync } = await import('node:fs');
  chmodSync(data, 0o755);
  chmodSync(join(data, 'seal.key'), 0o644);
  const lines: string[] = [];
  const source = await loadSource({ definition, data });
  const store = await openAppData(source.dataDir, source.linked.definition.id, { log: (l) => lines.push(l) });
  await store.close();
  assert.equal(statSync(data).mode & 0o777, 0o700);
  assert.equal(statSync(join(data, 'seal.key')).mode & 0o777, 0o600);
  assert.ok(lines.some((l) => l.includes('private')));
});

test('writes replace files in one step and leave no temporary files', async (t) => {
  const dir = tempDir(t);
  const path = join(dir, 'f.json');
  await writeFileAtomic(path, 'one');
  await writeFileAtomic(path, 'two');
  assert.equal(readFileSync(path, 'utf8'), 'two');
  assert.deepEqual(readdirSync(dir), ['f.json']);
  if (POSIX) assert.equal(statSync(path).mode & 0o777, 0o600);
});

test('a crash before the index is written still opens, and temporaries left behind are removed', async (t) => {
  const { definition, data } = await setUp(t);
  const dir = appDir(data);
  const key = Buffer.from(readFileSync(join(data, 'seal.key'), 'utf8').trim(), 'base64url');
  const sealed = JSON.parse(readFileSync(join(dir, 'grants.json'), 'utf8')) as { sequence: number; text: string };
  // The grants were written with the next sequence, then the process stopped before the index.
  const newer = await sealSnapshot(JSON.parse(sealed.text), new Uint8Array(key), { sequence: sealed.sequence + 1 });
  writeFileSync(join(dir, 'grants.json'), JSON.stringify(newer));
  writeFileSync(join(dir, '.state.json.123.abc.tmp'), 'half a file');
  const again = await run(definition, data);
  assert.equal(again.asked.length, 0);
  assert.equal(again.count, 1);
  assert.equal(readdirSync(dir).some((n) => n.endsWith('.tmp')), false);
});

test('one process at a time holds an instance', async (t) => {
  const { definition, data } = await setUp(t);
  const source = await loadSource({ definition, data });
  const a = await openAppData(source.dataDir, source.linked.definition.id);
  const err = await openAppData(source.dataDir, source.linked.definition.id).catch((e: unknown) => e);
  assert.ok(err instanceof HostError);
  assert.match(err.message, /in use/);
  await a.close();
  const b = await openAppData(source.dataDir, source.linked.definition.id);
  await b.close();
  // A lock left by a process that has ended is taken over.
  writeFileSync(join(appDir(data), 'lock'), '999999999\n');
  const c = await openAppData(source.dataDir, source.linked.definition.id);
  await c.close();
});

test('file-backed state honours versions', async () => {
  const s = new FileStateStorage();
  const key = { app: 'com.example.a', instance: 'i', scope: 'shared' as const, person: '', device: '', entry: 'x' };
  // Keys that differ only in whose value they are, or on which device, are different values.
  const mine = { ...key, scope: 'device' as const, person: 'person:ana', device: 'phone' };
  const other = { ...mine, device: 'laptop' };
  const first = await s.save(key, 1, null);
  assert.ok(first.ok);
  const stale = await s.save(key, 2, null);
  assert.equal(stale.ok, false);
  const second = await s.save(key, 3, first.ok ? first.version : null);
  assert.ok(second.ok);
  assert.notEqual(first.ok && first.version, second.ok && second.version);
  const copy = FileStateStorage.fromJSON(JSON.parse(JSON.stringify(s.toJSON())));
  assert.deepEqual(await copy.load(key), await s.load(key));
  const third = await copy.save(key, 4, second.ok ? second.version : null);
  assert.ok(third.ok && third.version !== (second.ok ? second.version : ''), 'versions are not reused after a restart');
  assert.throws(() => FileStateStorage.fromJSON({ format: 'oad-host-state', version: 2, counter: 1, entries: [{ key: ['a'], value: 1, version: '1' }] }), TypeError);
  // A state file of the earlier five-member key is not read.
  assert.throws(() => FileStateStorage.fromJSON({ format: 'oad-host-state', version: 1, counter: 1, entries: [{ key: ['a', 'i', 'shared', '', 'x'], value: 1, version: '1' }] }), /not in a format this host reads/);
  assert.ok((await copy.save(mine, 'phone', null)).ok);
  assert.ok((await copy.save(other, 'laptop', null)).ok);
  assert.equal((await copy.load(mine))?.value, 'phone');
  assert.equal((await copy.load(other))?.value, 'laptop');
  // Delete leaves nothing behind: a later load reads nothing and a later save expects nothing.
  const changes = copy.changes;
  await copy.delete(mine);
  assert.equal(await copy.load(mine), undefined);
  assert.ok(copy.changes > changes, 'a delete is written like a save');
  assert.ok((await copy.save(mine, 'again', null)).ok);
  const reread = FileStateStorage.fromJSON(JSON.parse(JSON.stringify(copy.toJSON())));
  assert.equal((await reread.load(other))?.value, 'laptop');
  await reread.delete(other);
  assert.equal(JSON.stringify(reread.toJSON()).includes('laptop'), false);
  await reread.delete({ nonsense: true } as never);
});

test('one save is of one moment: a change made after it began is in none of its files, and all of the next', async (t) => {
  const { FileStore } = await import('@openappdefinition/providers');
  const data = join(tempDir(t), 'data');
  const appId = 'com.example.moment';
  const app = await openAppData(data, appId, { persistDelayMs: 60_000 });
  t.after(() => app.close());
  const appDir = join(data, 'apps', appId);
  const key = (entry: string) => ({ app: appId, instance: app.instance, scope: 'shared' as const, person: '', device: '', entry });
  const store = new FileStore();
  app.files.attach(store, () => app.changed());
  // Stand-ins for the records provider and the scheduler, whose snapshots the save takes.
  let records = 'early';
  let wakes = 'early';
  let later: (() => void) | undefined;
  app.keepRecords({
    restore() {},
    snapshot() {
      // The save took its snapshot: whatever happens from here belongs to the next save.
      const after = later;
      later = undefined;
      if (after !== undefined) queueMicrotask(after);
      return { records };
    },
  } as never);
  app.keepWakes({ restore() {}, pending: () => [], clearPending() {}, snapshot: () => ({ wakes }), onChange: () => () => {} } as never);

  await app.storage.save(key('n'), 'early', null);
  store.add({ name: 'early.txt', mediaType: 'text/plain', bytes: 'early' }, { id: appId, instance: app.instance });
  records = 'early records';
  wakes = 'early wakes';
  later = () => {
    void app.storage.save(key('m'), 'later', null);
    store.add({ name: 'later.txt', mediaType: 'text/plain', bytes: 'later' }, { id: appId, instance: app.instance });
    records = 'later records';
    wakes = 'later wakes';
  };
  await app.flush();
  const read = (name: string): string => readFileSync(join(appDir, name), 'utf8');
  assert.ok(read('state.json').includes('"early"') && !read('state.json').includes('"later"'), read('state.json'));
  assert.ok(read('files/index.json').includes('early.txt') && !read('files/index.json').includes('later.txt'));
  assert.equal(JSON.parse(read('records.json')).records, 'early records');
  assert.equal(JSON.parse(read('wakes.json')).wakes, 'early wakes');

  await app.flush();
  assert.ok(read('state.json').includes('"later"'));
  assert.ok(read('files/index.json').includes('later.txt'));
  assert.equal(JSON.parse(read('records.json')).records, 'later records');
  assert.equal(JSON.parse(read('wakes.json')).wakes, 'later wakes');
});

/** A scheduler kept by `app`, connected for its instance, with the keys it wakes in `heard`. */
async function keptScheduler(app: Awaited<ReturnType<typeof openAppData>>, clock: ManualClock, heard: string[]): Promise<{ scheduler: SchedulerProvider; wakeAt: (key: string, at: string) => Promise<unknown>; instance: ProviderInstance }> {
  const scheduler = schedulerProvider({ clock });
  const probe = schedulerProvider({ clock });
  app.keepWakes(scheduler, {
    fits: (s) => {
      try {
        probe.restore(s);
        return true;
      } catch {
        return false;
      }
    },
  });
  const instance = (await scheduler.connect({}, { app: { id: app.appId, instance: app.instance }, alias: 'clock', part: [] })) as ProviderInstance;
  instance.subscribe!('wake', (w) => heard.push((w as { key: string }).key));
  const about = { person: { id: 'maria', name: 'Maria' }, from: [] };
  const ctx = { principal: { id: 'maria', kind: 'person', name: 'Maria', roles: [], onBehalfOf: null }, person: { id: 'maria', name: 'Maria' }, signal: new AbortController().signal, about };
  return { scheduler, instance, wakeAt: (key, at) => instance.call('wakeAt', { key, at }, ctx as never) };
}

function wakesIn(file: string): { key: string; at: string }[] {
  return (JSON.parse(readFileSync(file, 'utf8')) as { wakes: { key: string; at: string }[] }).wakes.map((w) => ({ key: w.key, at: w.at }));
}

/** The data directory as a crash would leave it now: a copy, without the lock of this process. */
function crashedCopy(t: Parameters<typeof tempDir>[0], data: string, appId: string): string {
  const copy = join(tempDir(t), 'data');
  cpSync(data, copy, { recursive: true });
  rmSync(join(copy, 'apps', appId, 'lock'));
  return copy;
}

test('while work runs, a wake set meanwhile is saved at once, a wake that fired stays until its work ends, and both fire after a crash', async (t) => {
  const data = join(tempDir(t), 'data');
  const appId = 'com.example.held';
  const clock = new ManualClock('2026-11-13T09:00:00Z');
  const app = await openAppData(data, appId, { persistDelayMs: 60_000, clock });
  t.after(() => app.close());
  const heard: string[] = [];
  const { scheduler, wakeAt } = await keptScheduler(app, clock, heard);
  let busy = false;
  app.holdWakesWhile(() => busy);
  const file = join(data, 'apps', appId, 'wakes.json');
  await wakeAt('reminder', '2026-11-13T10:00:00Z');
  await app.flush();
  assert.deepEqual(wakesIn(file), [{ key: 'reminder', at: '2026-11-13T10:00:00Z' }]);

  // A slow call is in flight when the reminder fires; meanwhile a person sets another wake.
  busy = true;
  clock.advance(3_600_000);
  assert.deepEqual(heard, ['reminder']);
  assert.deepEqual(scheduler.pending(), [], 'the scheduler no longer holds the wake that fired');
  await wakeAt('later', '2026-11-13T12:00:00Z');
  await app.flush();
  assert.deepEqual(wakesIn(file), [{ key: 'later', at: '2026-11-13T12:00:00Z' }, { key: 'reminder', at: '2026-11-13T10:00:00Z' }], 'the wake set meanwhile is in the file, and the one that fired is still there');

  // The process ends here: a new start fires both, the one that fired at once and the one set at its time.
  const copy = crashedCopy(t, data, appId);
  const after = new ManualClock('2026-11-13T10:30:00Z');
  const again = await openAppData(copy, appId, { persistDelayMs: 60_000, clock: after });
  t.after(() => again.close());
  const heardAgain: string[] = [];
  await keptScheduler(again, after, heardAgain);
  assert.deepEqual(heardAgain, ['reminder']);
  after.advance(90 * 60_000);
  assert.deepEqual(heardAgain, ['reminder', 'later']);

  // Still in the first process, the work ends: the next save writes neither more nor less than the scheduler holds.
  busy = false;
  await app.flush();
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), JSON.parse(JSON.stringify(scheduler.snapshot())));
  assert.deepEqual(wakesIn(file), [{ key: 'later', at: '2026-11-13T12:00:00Z' }]);
});

test('a wake that sets itself again keeps its due firing in the file until its work ends', async (t) => {
  const data = join(tempDir(t), 'data');
  const appId = 'com.example.ticks';
  const clock = new ManualClock('2026-11-13T09:00:00Z');
  const app = await openAppData(data, appId, { persistDelayMs: 60_000, clock });
  t.after(() => app.close());
  const heard: string[] = [];
  const { wakeAt } = await keptScheduler(app, clock, heard);
  let busy = false;
  app.holdWakesWhile(() => busy);
  const file = join(data, 'apps', appId, 'wakes.json');
  await wakeAt('tick', '2026-11-13T10:00:00Z');
  await app.flush();
  busy = true;
  clock.advance(3_600_000);
  assert.deepEqual(heard, ['tick']);
  // Its work sets the next tick at once, and is still running.
  await wakeAt('tick', '2026-11-13T11:00:00Z');
  await app.flush();
  assert.deepEqual(wakesIn(file), [{ key: 'tick', at: '2026-11-13T10:00:00Z' }]);
  busy = false;
  await app.flush();
  assert.deepEqual(wakesIn(file), [{ key: 'tick', at: '2026-11-13T11:00:00Z' }]);
});

test('a host that stops with work still running keeps the wake that fired and the one set meanwhile', async (t) => {
  const data = join(tempDir(t), 'data');
  const appId = 'com.example.frozen';
  const clock = new ManualClock('2026-11-13T09:00:00Z');
  const app = await openAppData(data, appId, { persistDelayMs: 60_000, clock });
  t.after(() => app.close());
  const heard: string[] = [];
  const { wakeAt } = await keptScheduler(app, clock, heard);
  app.holdWakesWhile(() => true);
  const file = join(data, 'apps', appId, 'wakes.json');
  await wakeAt('reminder', '2026-11-13T10:00:00Z');
  await app.flush();
  clock.advance(3_600_000);
  await wakeAt('later', '2026-11-13T12:00:00Z');
  app.freezeWakes();
  await app.close();
  assert.deepEqual(wakesIn(file).map((w) => w.key), ['later', 'reminder']);
});

test('a kept wake that would take the wakes file past what the scheduler restores is left out', () => {
  const wake = (key: string, at: string) => ({ app: { id: 'a.b', instance: 'i' }, part: [], alias: 'clock', from: [], key, at, person: null, about: { from: [] }, held: false });
  const last = JSON.stringify({ format: 'oad-wakes', version: 1, wakes: [wake('one', '2026-11-13T09:00:00Z'), wake('two', '2026-11-13T09:30:00Z')] });
  const now = JSON.stringify({ format: 'oad-wakes', version: 1, wakes: [wake('set', '2026-11-13T12:00:00Z')] });
  const at = Date.parse('2026-11-13T10:00:00Z');
  const keys = (text: string): string[] => (JSON.parse(text) as { wakes: { key: string }[] }).wakes.map((w) => w.key);
  assert.deepEqual(keys(wakesWhileWorking(last, now, at)), ['set', 'one', 'two']);
  assert.deepEqual(keys(wakesWhileWorking(last, now, at, (s) => (s as { wakes: unknown[] }).wakes.length <= 2)), ['set', 'one'], 'the earliest that fits is kept, the wake set meanwhile always');
  assert.deepEqual(keys(wakesWhileWorking(last, now, Date.parse('2026-11-13T09:10:00Z'))), ['set', 'one'], 'a wake not yet due is not kept from the file');
});

test('a file an earlier version of this host wrote is refused in its own words, names the file, and nothing is changed', async (t) => {
  const { openSnapshot } = await import('@openappdefinition/grants');
  const { definition, data } = await setUp(t);
  const dir = appDir(data);
  const key = new Uint8Array(Buffer.from(readFileSync(join(data, 'seal.key'), 'utf8').trim(), 'base64url'));
  const good = snapshotOf(dir);
  const earlier = async (file: string, change: () => Promise<void>, open = (source: Awaited<ReturnType<typeof loadSource>>): Promise<unknown> => openAppData(source.dataDir, source.linked.definition.id)): Promise<void> => {
    await change();
    const before = snapshotOf(dir);
    const source = await loadSource({ definition, data });
    const err = await open(source).catch((e: unknown) => e);
    assert.ok(err instanceof HostError, `${file}: ${String(err)}`);
    assert.equal(err.code, 'host.data');
    assert.ok(err.message.includes(join(dir, file)), `${file}: the message names the file: ${err.message}`);
    assert.match(err.message, /was written by an earlier version of this host, which this version does not read/);
    assert.match(err.message, /move the app's folder .* somewhere else; the app then starts empty and asks for its permissions again/);
    assert.doesNotMatch(err.message, /damaged|could not be trusted/);
    assert.deepEqual(snapshotOf(dir), before, `${file}: nothing was changed`);
    for (const [name, text] of Object.entries(good)) writeFileSync(join(dir, name), text);
  };
  // The audit log in the wrapper an earlier version kept it in, sealed as it was.
  await earlier('audit.json', async () => {
    const sealed = JSON.parse(good['audit.json']!) as { sequence: number };
    const log = await openSnapshot(sealed, key, { minSequence: 0 });
    writeFileSync(join(dir, 'audit.json'), `${JSON.stringify(await sealSnapshot({ format: 'oad-host-audit', version: 1, log, kept: [] }, key, { sequence: sealed.sequence }))}\n`);
  });
  // State of version 1, with the earlier five-member keys.
  await earlier('state.json', async () => {
    const state = JSON.parse(good['state.json']!) as { version: number; entries: { key: string[] }[] };
    state.version = 1;
    state.entries = state.entries.map((e) => ({ ...e, key: [e.key[0]!, e.key[1]!, e.key[2]!, e.key[3]!, e.key[5]!] }));
    writeFileSync(join(dir, 'state.json'), `${JSON.stringify(state)}\n`);
  });
  // Records of the provider's earlier version.
  await earlier(
    'records.json',
    async () => writeFileSync(join(dir, 'records.json'), `${JSON.stringify({ format: 'oad-records', version: 1, collections: [] })}\n`),
    async (source) => {
      const store = await openAppData(source.dataDir, source.linked.definition.id);
      try {
        assembleHost(source, store, { approver: approver([]) }).dispose();
      } finally {
        await store.close();
      }
    },
  );
  // A file that really is damaged keeps the words for damage, with the file named.
  writeFileSync(join(dir, 'audit.json'), good['audit.json']!.slice(0, 40));
  const err = await refused(definition, data);
  assert.ok(err.message.includes(join(dir, 'audit.json')), err.message);
});

/** What the save writes, in the order it writes it (see "Atomic" in the README). */
const SAVE_ORDER = ['files', 'records.json', 'state.json', 'grants.json', 'audit.json', 'index.json', 'wakes.json'];

/** The files of an app's folder that differ between two copies of the data directory, in the order a save writes them. */
function changedFiles(before: string, after: string, app: string): string[] {
  const read = (data: string, name: string): string | undefined => {
    try {
      return readFileSync(join(data, 'apps', app, name), 'utf8');
    } catch {
      return undefined;
    }
  };
  const names = new Set([...readdirSync(join(before, 'apps', app)), ...readdirSync(join(after, 'apps', app))].filter((n) => n !== 'lock'));
  const changed = [...names].filter((n) => n === 'files' || read(before, n) !== read(after, n));
  for (const n of changed) assert.ok(SAVE_ORDER.includes(n), `${n} has a place in the order of a save`);
  return changed.filter((n) => n !== 'files' || readdirSync(join(after, 'apps', app)).includes('files')).sort((a, b) => SAVE_ORDER.indexOf(a) - SAVE_ORDER.indexOf(b));
}

/**
 * Walks one save step by step: after each file it puts in place, a copy of
 * the data directory as a crash would leave it opens, and holds what was
 * there before the save or what is there after it.
 */
async function walkSave(t: Parameters<typeof tempDir>[0], before: string, after: string, app: string, holds: (d: Awaited<ReturnType<typeof openAppData>>) => 'before' | 'after' | 'neither'): Promise<string[]> {
  const steps = changedFiles(before, after, app);
  assert.ok(steps.includes('index.json') && steps.includes('grants.json'), steps.join(', '));
  const seen: string[] = [];
  for (let k = 0; k <= steps.length; k++) {
    const crash = join(tempDir(t), 'data');
    cpSync(before, crash, { recursive: true });
    for (const name of steps.slice(0, k)) cpSync(join(after, 'apps', app, name), join(crash, 'apps', app, name), { recursive: true });
    const opened = await openAppData(crash, app);
    try {
      const state = holds(opened);
      assert.notEqual(state, 'neither', `after ${steps.slice(0, k).join(', ') || 'nothing'} was put in place`);
      seen.push(state);
    } finally {
      await opened.close();
    }
  }
  return seen;
}

test('a crash at any point of the first save, and of a later one, leaves a folder that opens and holds the grants from before the save or from after it', async (t) => {
  const app = 'com.example.walk';
  const root = tempDir(t);
  const copy = (name: string, data: string): string => {
    const to = join(root, name);
    cpSync(data, to, { recursive: true });
    return to;
  };
  const data = join(root, 'live');
  // Created: the index names no grants and no audit log yet.
  const created = await openAppData(data, app);
  const ref = { id: app, instance: created.instance };
  await created.close();
  const atCreation = copy('created', data);
  // The first save: the owner's access, its audit record and a stored value.
  const first = await openAppData(data, app);
  first.grants.install(ref, { id: 'ana', kind: 'person' }, { roles: '*' });
  await first.storage.save({ app, instance: ref.instance, scope: 'shared', person: '', device: '', entry: 'count' }, 1, null);
  await first.close();
  const afterFirst = copy('first', data);
  const owner = (d: Awaited<ReturnType<typeof openAppData>>): string | undefined => d.grants.owner(ref)?.id;
  const members = (d: Awaited<ReturnType<typeof openAppData>>): string[] => d.grants.list({ kind: 'access', app: ref, valid: true }).map((g) => g.holder.id).filter((id) => id !== 'ana');
  const firstWalk = await walkSave(t, atCreation, afterFirst, app, (d) => (owner(d) === undefined ? 'before' : owner(d) === 'ana' ? 'after' : 'neither'));
  assert.equal(firstWalk[0], 'before');
  assert.equal(firstWalk.at(-1), 'after');
  // A later save: a member is given access.
  const later = await openAppData(data, app);
  later.grants.grantAccess(ref, { id: 'ben', kind: 'person' }, { actions: '*', resources: '*' }, { id: 'ana', kind: 'person' });
  await later.close();
  const afterLater = copy('later', data);
  const laterWalk = await walkSave(t, afterFirst, afterLater, app, (d) => (owner(d) !== 'ana' ? 'neither' : members(d).length === 0 ? 'before' : members(d).join() === 'ben' ? 'after' : 'neither'));
  assert.equal(laterWalk[0], 'before');
  assert.equal(laterWalk.at(-1), 'after');
});

test('a first save cut short after the snapshots were put in place but before the index opens with them; a snapshot whose seal is bad is still refused', async (t) => {
  const app = 'com.example.crash';
  const root = tempDir(t);
  const data = join(root, 'data');
  const created = await openAppData(data, app);
  const ref = { id: app, instance: created.instance };
  await created.close();
  const indexAtCreation = readFileSync(join(data, 'apps', app, 'index.json'), 'utf8');
  const first = await openAppData(data, app);
  first.grants.install(ref, { id: 'ana', kind: 'person' }, { roles: '*' });
  await first.close();
  // The crash: the snapshots are new, the index is the one written at creation.
  writeFileSync(join(data, 'apps', app, 'index.json'), indexAtCreation);
  const again = await openAppData(data, app);
  assert.equal(again.grants.owner(ref)?.id, 'ana');
  await again.close();
  // The next save names them, and the folder opens as usual.
  const named = await openAppData(data, app);
  assert.equal(named.grants.owner(ref)?.id, 'ana');
  await named.close();
  // A grants file the index does not name, whose seal does not hold, is refused as before, and nothing is changed.
  writeFileSync(join(data, 'apps', app, 'index.json'), indexAtCreation);
  const grantsPath = join(data, 'apps', app, 'grants.json');
  const sealed = JSON.parse(readFileSync(grantsPath, 'utf8')) as { text: string };
  writeFileSync(grantsPath, JSON.stringify({ ...sealed, text: sealed.text.replace('ana', 'eve') }));
  const edited = readFileSync(grantsPath, 'utf8');
  await assert.rejects(openAppData(data, app), (e: HostError) => e.code === 'host.data' && /could not be trusted/.test(e.message));
  assert.equal(readFileSync(grantsPath, 'utf8'), edited);
});
