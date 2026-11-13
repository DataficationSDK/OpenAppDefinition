import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openSnapshot, sealSnapshot } from '@openappdefinition/grants';
import { ObservedAuditLog, isKeptRecord, openAppData } from '../src/index.ts';
import { tempDir } from './helpers.ts';

const APP = { id: 'com.example.kept', instance: 'i-1' };
const person = { id: 'p', kind: 'person' as const };

function log(max: number, maxKept?: number): ObservedAuditLog {
  let n = 0;
  let t = Date.parse('2026-11-13T09:00:00Z');
  return new ObservedAuditLog({ now: () => new Date((t += 1000)).toISOString().replace('.000Z', 'Z'), newId: () => `r-${++n}`, maxRecords: max, ...(maxKept === undefined ? {} : { maxKeptRecords: maxKept }) });
}

/** A use refused under a grant, as the grant store records it. */
function refusedUse(a: ObservedAuditLog, i: number): void {
  a.append({ app: APP, kind: 'grant.deny', principal: person, data: { check: 'operation', capability: 'bank', i }, outcome: 'error', error: { code: 'grant.rateLimited', message: 'the rate is used up' } });
}

test('which records are kept for the life of the instance', () => {
  const r = (kind: string, data: unknown = null, outcome: 'ok' | 'error' = 'ok') => ({ id: 'x', at: '2026-11-13T09:00:00Z', app: APP, kind, data, outcome }) as never;
  for (const k of ['grant.issue', 'grant.delegate', 'grant.revoke', 'access', 'update']) assert.equal(isKeptRecord(r(k)), true, k);
  assert.equal(isKeptRecord(r('grant.deny', { check: 'issue', request: 'notices', decision: 'declined' })), true, 'a declined request');
  assert.equal(isKeptRecord(r('grant.deny', { check: 'operation', capability: 'bank' }, 'error')), false, 'a refused use');
  assert.equal(isKeptRecord(r('grant.deny', null, 'error')), false);
  assert.equal(isKeptRecord(r('lifecycle', { event: 'load' })), true);
  assert.equal(isKeptRecord(r('lifecycle', { event: 'load', phase: 'result' }, 'error')), true, 'a load that failed');
  assert.equal(isKeptRecord(r('lifecycle', { event: 'update' })), true);
  assert.equal(isKeptRecord(r('lifecycle', { event: 'open' })), false);
  assert.equal(isKeptRecord(r('lifecycle', { event: 'open' }, 'error')), false, 'other lifecycle errors are ordinary');
  for (const k of ['action', 'operation', 'rule', 'state', 'egress', 'code', 'flow']) assert.equal(isKeptRecord(r(k)), false, k);
});

test('the bound evicts other records but never those of grants and loads; query, get and why still find them', () => {
  const a = log(5);
  const load = a.append({ app: APP, kind: 'lifecycle', principal: person, data: { event: 'load' }, outcome: 'ok' });
  const issue = a.append({ app: APP, kind: 'grant.issue', principal: person, cause: load.id, data: { request: 'readSavings' }, outcome: 'ok' });
  const deny = a.append({ app: APP, kind: 'grant.deny', principal: person, cause: load.id, data: { check: 'issue', request: 'notices', decision: 'declined' }, outcome: 'ok' });
  for (let i = 0; i < 50; i++) a.append({ app: APP, kind: 'action', principal: person, data: { action: 'bump', i }, outcome: 'ok' });
  assert.equal(a.size, 5, 'the bound holds');
  const all = a.query({});
  assert.deepEqual(all.slice(0, 3).map((r) => r.id), [load.id, issue.id, deny.id], 'the kept records come first, oldest first');
  assert.equal(all.length, 8);
  assert.deepEqual(a.query({ kind: 'grant.issue' }).map((r) => r.id), [issue.id]);
  assert.deepEqual(a.query({ kind: ['grant.issue', 'grant.deny'], principal: 'p' }).map((r) => r.id), [issue.id, deny.id]);
  assert.deepEqual(a.query({ cause: load.id }).map((r) => r.id), [issue.id, deny.id]);
  assert.deepEqual(a.query({ app: { instance: 'other' } }), []);
  assert.deepEqual(a.query({ from: '2026-11-13T09:00:02Z', to: '2026-11-13T09:00:04Z', kind: 'grant.issue' }).map((r) => r.id), [issue.id]);
  assert.deepEqual(a.get(issue.id), issue);
  assert.deepEqual(a.why(issue.id).map((e) => e.id), [load.id, issue.id]);
});

test('kept records survive a restart, and an audit log kept by an earlier host still opens', async (t) => {
  const dir = tempDir(t);
  const store = await openAppData(dir, 'com.example.kept', { maxAuditRecords: 5 });
  const ref = { id: 'com.example.kept', instance: store.instance };
  const issue = store.audit.append({ app: ref, kind: 'grant.issue', principal: person, data: { request: 'readSavings' }, outcome: 'ok' });
  for (let i = 0; i < 20; i++) store.audit.append({ app: ref, kind: 'action', principal: person, data: { i }, outcome: 'ok' });
  await store.close();

  const again = await openAppData(dir, 'com.example.kept', { maxAuditRecords: 5 });
  assert.deepEqual(again.audit.query({ kind: 'grant.issue' }).map((r) => r.id), [issue.id]);
  assert.equal(again.audit.query({}).length, 6);
  await again.close();

  // The same log written as a plain snapshot, as hosts before this one kept it.
  const path = join(dir, 'apps', 'com.example.kept', 'audit.json');
  const sealed = JSON.parse(readFileSync(path, 'utf8')) as { sequence: number };
  const key = new Uint8Array(Buffer.from(readFileSync(join(dir, 'seal.key'), 'utf8').trim(), 'base64url'));
  const value = (await openSnapshot(sealed, key, { minSequence: 0 })) as { log: unknown };
  writeFileSync(path, JSON.stringify(await sealSnapshot(value.log, key, { sequence: sealed.sequence })));
  const old = await openAppData(dir, 'com.example.kept', { maxAuditRecords: 5 });
  assert.equal(old.audit.query({}).length, 5, 'what the plain snapshot held');
  await old.close();
});

test('ten thousand refused uses leave the kept records as they were and evict no grant record', () => {
  const a = log(100);
  const issue = a.append({ app: APP, kind: 'grant.issue', principal: person, data: { request: 'readSavings' }, outcome: 'ok' });
  const declined = a.append({ app: APP, kind: 'grant.deny', principal: person, data: { check: 'issue', request: 'notices', decision: 'declined' }, outcome: 'ok' });
  const before = a.keptSize;
  for (let i = 0; i < 10_000; i++) refusedUse(a, i);
  assert.equal(a.keptSize, before);
  assert.equal(a.size, 100);
  assert.deepEqual(a.query({ kind: 'grant.issue' }).map((r) => r.id), [issue.id]);
  assert.deepEqual(a.query({ kind: 'grant.deny', outcome: 'ok' }).map((r) => r.id), [declined.id], 'the declined request survives the bound');
  assert.equal(a.query({ kind: 'grant.deny' }).length, 1 + 100, 'refused uses are bounded like any record');
  assert.ok(JSON.stringify(a.persisted()).length < 200_000, 'what is written stays small');
});

test('past their own bound the oldest kept records go first', () => {
  const a = log(2, 3);
  const issued = [0, 1, 2, 3, 4].map((i) => a.append({ app: APP, kind: 'grant.issue', principal: person, data: { request: `r${i}` }, outcome: 'ok' }).id);
  for (let i = 0; i < 5; i++) a.append({ app: APP, kind: 'action', principal: person, data: { i }, outcome: 'ok' });
  assert.equal(a.keptSize, 3);
  assert.deepEqual(a.query({ kind: 'grant.issue' }).map((r) => r.id), issued.slice(2));
  assert.throws(() => new ObservedAuditLog({ now: () => '2026-11-13T09:00:00Z', newId: () => 'x', maxKeptRecords: 0 }), /maxKeptRecords/);
});

test('a kept record of a kind no longer kept is dropped when the log is read back', () => {
  const a = log(2);
  const issue = a.append({ app: APP, kind: 'grant.issue', principal: person, data: { request: 'readSavings' }, outcome: 'ok' });
  for (let i = 0; i < 5; i++) a.append({ app: APP, kind: 'action', principal: person, data: { i }, outcome: 'ok' });
  const saved = a.persisted();
  // As an earlier version of this host wrote it: a refused use and an ordinary lifecycle failure among the kept records.
  const at = '2026-11-13T08:00:00Z';
  saved.kept.unshift(
    { id: 'old-use', at, app: APP, kind: 'grant.deny', principal: person, data: { check: 'operation' }, outcome: 'error', error: { code: 'grant.denied', message: 'no' } },
    { id: 'old-open', at, app: APP, kind: 'lifecycle', principal: person, data: { event: 'open' }, outcome: 'error', error: { code: 'x', message: 'no' } },
  );
  const b = log(2);
  b.restorePersisted(JSON.parse(JSON.stringify(saved)));
  assert.deepEqual(b.query({ kind: ['grant.issue', 'grant.deny', 'lifecycle'] }).map((r) => r.id), [issue.id]);
  assert.equal(b.get('old-use'), undefined);
  assert.equal(b.keptSize, 1);
});
