import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { sealSnapshot } from '@openappdefinition/grants';
import type { ApprovalRequest, Approver, Decision, Principal } from '@openappdefinition/runtime';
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
    assert.equal(store.grants.list({ kind: 'code', valid: true }).some((g) => g.request === 'spinning'), false, 'an optional request is not asked as the app opens');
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

test('the wakes file waits while work runs, and stays as it was once the host stops with work still running', async (t) => {
  const data = join(tempDir(t), 'data');
  const appId = 'com.example.held';
  const app = await openAppData(data, appId, { persistDelayMs: 60_000 });
  t.after(() => app.close());
  let wakes = 'reminder';
  let busy = false;
  app.keepWakes({ restore() {}, pending: () => [], clearPending() {}, snapshot: () => ({ wakes }), onChange: () => () => {} } as never);
  app.holdWakesWhile(() => busy);
  const file = join(data, 'apps', appId, 'wakes.json');
  wakes = 'reminder, later';
  await app.flush();
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).wakes, 'reminder, later');
  // A wake fired and its work runs: the file keeps the wake until a save finds no work running.
  wakes = 'later';
  busy = true;
  await app.flush();
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).wakes, 'reminder, later');
  busy = false;
  await app.flush();
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).wakes, 'later');
  // Stopped with work still running: the file is left as it was last saved.
  wakes = '';
  app.freezeWakes();
  await app.close();
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).wakes, 'later');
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
