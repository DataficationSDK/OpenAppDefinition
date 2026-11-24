import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openSnapshot, sealSnapshot } from '@openappdefinition/grants';
import { ObservedAuditLog, openAppData } from '../src/index.ts';
import { tempDir } from './helpers.ts';

const APP = { id: 'com.example.kept', instance: 'i-1' };
const person = { id: 'p', kind: 'person' as const };

function log(max: number): ObservedAuditLog {
  let n = 0;
  let t = Date.parse('2026-11-13T09:00:00Z');
  return new ObservedAuditLog({ now: () => new Date((t += 1000)).toISOString().replace('.000Z', 'Z'), newId: () => `r-${++n}`, maxRecords: max });
}

/** A use refused under a grant, as the grant store records it. */
function refusedUse(a: ObservedAuditLog, i: number): void {
  a.append({ app: APP, kind: 'grant.deny', principal: person, data: { check: 'operation', capability: 'bank', i }, outcome: 'error', error: { code: 'grant.rateLimited', message: 'the rate is used up' } });
}

test('every record appended is told to the data directory, and coalescing still works through the host log', () => {
  const a = log(100);
  const told: string[] = [];
  const stop = a.onAppend((r) => told.push(r.kind));
  a.append({ app: APP, kind: 'action', principal: person, data: { action: 'bump' }, outcome: 'ok' });
  const first = a.append({ app: APP, kind: 'timer', principal: person, data: { rule: 'tick' }, outcome: 'ok' }, { coalesce: { key: 'tick', within: 'PT1M' } });
  const folded = a.append({ app: APP, kind: 'timer', principal: person, data: { rule: 'tick' }, outcome: 'ok' }, { coalesce: { key: 'tick', within: 'PT1M' } });
  assert.equal(folded.id, first.id, 'the options reach the grants package\'s log');
  assert.deepEqual(told, ['action', 'timer', 'timer']);
  stop();
  a.append({ app: APP, kind: 'action', principal: person, data: { action: 'bump' }, outcome: 'ok' });
  assert.equal(told.length, 3);
  a.onAppend(() => {
    throw new Error('a listener that fails');
  });
  assert.doesNotThrow(() => a.append({ app: APP, kind: 'action', principal: person, data: { action: 'bump' }, outcome: 'ok' }));
});

test('the bound evicts ordinary records but never those of grants, which survive a restart', async (t) => {
  const dir = tempDir(t);
  const store = await openAppData(dir, 'com.example.kept', { maxAuditRecords: 5 });
  const ref = { id: 'com.example.kept', instance: store.instance };
  const issue = store.audit.append({ app: ref, kind: 'grant.issue', principal: person, data: { request: 'readSavings' }, outcome: 'ok' });
  for (let i = 0; i < 20; i++) store.audit.append({ app: ref, kind: 'action', principal: person, data: { i }, outcome: 'ok' });
  assert.equal(store.audit.keptSize, 1);
  await store.close();

  const again = await openAppData(dir, 'com.example.kept', { maxAuditRecords: 5 });
  assert.deepEqual(again.audit.query({ kind: 'grant.issue' }).map((r) => r.id), [issue.id]);
  assert.equal(again.audit.query({}).length, 6);
  await again.close();

  // What is stored is the grants package's own snapshot, sealed.
  const path = join(dir, 'apps', 'com.example.kept', 'audit.json');
  const sealed = JSON.parse(readFileSync(path, 'utf8')) as { sequence: number };
  const key = new Uint8Array(Buffer.from(readFileSync(join(dir, 'seal.key'), 'utf8').trim(), 'base64url'));
  const value = (await openSnapshot(sealed, key, { minSequence: 0 })) as { format: string; version: number };
  assert.equal(value.format, 'oad-audit');
  assert.equal(value.version, 2);
  // A log kept in another form is refused, never read as empty.
  writeFileSync(path, JSON.stringify(await sealSnapshot({ format: 'oad-host-audit', version: 1, log: value, kept: [] }, key, { sequence: sealed.sequence })));
  await assert.rejects(openAppData(dir, 'com.example.kept'), (e: Error & { code?: string }) => e.code === 'host.data');
});

test('ten thousand refused uses evict no grant record', () => {
  const a = log(100);
  const issue = a.append({ app: APP, kind: 'grant.issue', principal: person, data: { request: 'readSavings' }, outcome: 'ok' });
  for (let i = 0; i < 10_000; i++) refusedUse(a, i);
  assert.equal(a.keptSize, 1);
  assert.equal(a.size, 101);
  assert.deepEqual(a.query({ kind: 'grant.issue' }).map((r) => r.id), [issue.id]);
});
