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

function appDir(data: string): string {
  return join(data, 'apps', 'com.example.hostcounter');
}

async function setUp(t: Parameters<typeof tempDir>[0]): Promise<{ definition: string; data: string }> {
  const dir = tempDir(t);
  const definition = writeApp(dir, counterDefinition());
  const data = join(dir, 'data');
  const first = await run(definition, data, async (app, person) => {
    const r = await app.invoke('bump', {}, { principal: person, surface: 'visual' });
    assert.ok(r.ok);
  });
  assert.equal(first.asked.length, 1, 'the first run asks for approval');
  assert.equal(first.count, 1);
  return { definition, data };
}

test('state, grants and the audit log survive a restart, and a second run asks for nothing', async (t) => {
  const { definition, data } = await setUp(t);
  const second = await run(definition, data, async (app, person) => {
    assert.ok((await app.invoke('bump', {}, { principal: person, surface: 'visual' })).ok);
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
    assert.ok(store.grants.list({ kind: 'code', valid: true }).some((g) => g.request === 'spinning'));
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
  const key = { app: 'com.example.a', instance: 'i', scope: 'shared' as const, owner: '', entry: 'x' };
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
  assert.throws(() => FileStateStorage.fromJSON({ format: 'oad-host-state', version: 1, counter: 1, entries: [{ key: ['a'], value: 1, version: '1' }] }), TypeError);
});
