/**
 * Bounds on how much a provider keeps and how much work one call can make
 * it do: counted in bytes and in units of work, not only in entries.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { check } from '@openappdefinition/core';
import { ManualClock } from '@openappdefinition/runtime';
import { FileStore, ProviderError, clipboardProvider, filesProvider, locationProvider, placeholderPhoto, providersFor, scriptedInteractions, scriptedProviders, validateSample } from '../src/index.ts';
import type { FileRef } from '../src/index.ts';
import { OnceLog, guarded } from '../src/util.ts';
import { alice, appA, appB, bob, carol, connect, counter, ctx, exampleRegistry, readJson, refuses, repo } from './helpers.ts';

test('once records keep a digest of the input and at most a small answer, within a byte budget', async () => {
  let now = 0;
  const log = new OnceLog(1000, 50_000, () => now);
  const big = 'x'.repeat(500_000);
  for (let k = 0; k < 100; k++) {
    await log.run(`k${k}`, { body: big, k }, async (made) => {
      made();
      return { status: 200, body: big };
    });
  }
  assert.ok(log.byteSize <= 50_000, `kept ${log.byteSize} bytes`);
  // A small answer is kept and given back; a large one is not, and a repeat is refused instead of made again.
  let made = 0;
  const small = await log.run('small', { a: 1 }, async () => (made++, { id: 'n-1' }));
  assert.deepEqual(await log.run('small', { a: 1 }, async () => (made++, { id: 'n-2' })), small);
  await refuses(log.run('k99', { body: big, k: 99 }, async () => (made++, null)), /already made under the same once key/);
  assert.equal(made, 1);
  // An effect that was made stays made even when its answer then fails.
  await refuses(
    log.run('half', {}, async (done) => {
      done();
      throw new ProviderError('the answer could not be read');
    }),
    /could not be read/,
  );
  await refuses(log.run('half', {}, async () => 'again'), /already made/);
  // One that failed before its effect is forgotten.
  await refuses(log.run('never', {}, async () => Promise.reject(new ProviderError('down'))), /down/);
  assert.equal(await log.run('never', {}, async () => 'ok'), 'ok');
  // Records expire after 30 days.
  now += 31 * 86_400_000;
  assert.deepEqual(await log.run('small', { a: 1 }, async () => ({ id: 'n-3' })), { id: 'n-3' });
});

test('a provider throws only ProviderError: anything else becomes a fixed message', async () => {
  const instance = guarded({
    async call(operation: string, _input: unknown, _ctx: unknown): Promise<unknown> {
      if (operation === 'deep') throw new RangeError('Maximum call stack size exceeded at /secret/path');
      if (operation === 'own') throw new ProviderError('a message of the provider');
      return 1;
    },
  });
  const e = await refuses(instance.call('deep', {}, ctx() as never), /the capability failed unexpectedly/);
  assert.ok(e instanceof ProviderError && !e.message.includes('secret'));
  await refuses(instance.call('own', {}, ctx() as never), /a message of the provider/);
  // A real provider: a host source whose answer throws when read.
  const loc = await connect(
    locationProvider({
      clock: new ManualClock(),
      source: () =>
        ({
          get latitude(): number {
            throw new TypeError('device /dev/gps0 failed');
          },
          longitude: 0,
        }) as never,
    }),
  );
  const f = await refuses(loc.call('current', {}, ctx()), /failed unexpectedly|could not be determined/);
  assert.ok(f instanceof ProviderError && !f.message.includes('/dev'));
});

test('files: reading a short file as records cannot build a huge value', async () => {
  const interactions = scriptedInteractions({ answers: { saveFile: { done: true } } });
  const i = await connect(filesProvider({ store: new FileStore({ clock: new ManualClock() }), interactions }), {}, appA);
  const header = Array.from({ length: 1000 }, (_, n) => `h${n}`).join(',');
  const wide = (await i.call('save', { name: 'wide.csv', content: `${header}\n${'x\n'.repeat(2000)}`, as: 'text' }, ctx())) as FileRef;
  await refuses(i.call('read', { file: wide, as: 'records' }, ctx()), /more than 1000000 cells/);
  const long = (await i.call('save', { name: 'long.csv', content: `${'h'.repeat(9000)},b\n${'x\n'.repeat(2000)}`, as: 'text' }, ctx())) as FileRef;
  await refuses(i.call('read', { file: long, as: 'records' }, ctx()), /too large to read as records/);
  // Writing has the same bound: many records with distinct fields make rows times columns cells.
  const sparse = Array.from({ length: 1001 }, (_, n) => ({ [`f${n}`]: 1 }));
  await refuses(i.call('save', { name: 'sparse.csv', content: sparse.slice(0, 999).concat(Array.from({ length: 1100 }, () => ({}))), as: 'records' }, ctx()), /more than 1000000 cells/);
});

test('file store: references always carry 128 random bits, whatever id source providersFor is given; only a test option makes them predictable', async () => {
  const linked = check(readJson(join(repo, 'examples/site-inspection/site-inspection.oad.json')), exampleRegistry()).linked!;
  let n = 0;
  const interactions = scriptedInteractions({ answers: { capturePhoto: { done: true, file: placeholderPhoto() } } });
  const set = providersFor(linked, { newId: () => `id-${++n}`, interactions });
  const cam = await set.providers.find((p) => p.contract.endsWith(':media'))!.connect({}, { app: appA, alias: 'camera', part: [] });
  const ref = (await cam.call('capturePhoto', {}, ctx())) as FileRef;
  assert.match(ref.id, /^[A-Za-z0-9_-]{22,}$/);
  assert.match(ref.uri!, /^oad-file:[A-Za-z0-9_-]{22,}$/);
  const files = await filesProvider({ store: set.files }).connect({}, { app: appA, alias: 'files' });
  for (let k = 1; k <= 5; k++) await refuses(files.call('read', { file: { id: `id-${k}`, name: 'x', mediaType: 'image/png' } }, ctx(bob)), /not available/);
  // A reference is presented whole: an id without its uri, or with another, is refused.
  await refuses(files.call('read', { file: { id: ref.id, name: ref.name, mediaType: ref.mediaType } }, ctx()), /not available/);
  await refuses(files.call('read', { file: { ...ref, uri: 'oad-file:other' } }, ctx()), /not available/);
  assert.equal(typeof (await files.call('read', { file: ref, as: 'base64' }, ctx())), 'string');
  const predictable = new FileStore({ insecureIdsForTests: counter('t') });
  assert.equal(predictable.add({ name: 'a.txt', mediaType: 'text/plain', bytes: 'x' }, appA).id, 't-1');
});

test('file store: bytes are bounded per person, per instance and for the store, and one instance can never use up the store', () => {
  const s = new FileStore({ clock: new ManualClock(), maxBytes: 100, maxBytesPerInstance: 60, maxBytesPerPerson: 30, maxFiles: 50, maxFilesPerInstance: 40 });
  const ten = { name: 'a.bin', mediaType: 'application/octet-stream', bytes: new Uint8Array(10) };
  for (let k = 0; k < 3; k++) s.add(ten, appA, { person: 'alice' });
  assert.throws(() => s.add(ten, appA, { person: 'alice' }), /files you have given this app would take more than the 30 bytes/);
  for (let k = 0; k < 3; k++) s.add(ten, appA, { person: 'bob' });
  assert.throws(() => s.add(ten, appA, { person: 'carol' }), /this app's files would take more than the 60 bytes/);
  const forB = s.add(ten, appB);
  assert.throws(() => s.give(forB.id, appA), /60 bytes/);
  for (let k = 0; k < 3; k++) s.add(ten, appB);
  assert.throws(() => s.add(ten, { id: 'com.example.c', instance: 'c' }), /the file store is full/);
  assert.throws(() => new FileStore({ maxFiles: 10, maxFilesPerInstance: 10 }), /less than maxFiles/);
  assert.throws(() => new FileStore({ maxBytes: 1000, maxBytesPerInstance: 1000 }), /less than maxBytes/);
  // The defaults leave room for others.
  const d = new FileStore();
  assert.ok(d.maxFilesPerInstance < d.maxFiles && d.maxBytesPerInstance < d.maxBytes);
});

test('clipboards are bounded in total text across people', async () => {
  const cb = clipboardProvider({ maxTotalText: 100 });
  const i = await connect(cb);
  await i.call('write', { text: 'a'.repeat(40) }, ctx(alice));
  await i.call('write', { text: 'b'.repeat(40) }, ctx(bob));
  await i.call('write', { text: 'c'.repeat(40) }, ctx(carol));
  assert.equal(cb.text('alice'), null, 'the least recently written was emptied');
  assert.equal(cb.text('bob')?.length, 40);
  assert.equal(cb.text('carol')?.length, 40);
});

test('validateSample reports what scriptedProviders refuses: one set of limits', () => {
  const linked = check(readJson(join(repo, 'examples/site-inspection/site-inspection.oad.json')), exampleRegistry()).linked!;
  const deep = JSON.parse(`{"location":{"current":${'['.repeat(5000)}${']'.repeat(5000)}}}`) as unknown;
  const wide = { reports: { create: Object.fromEntries(Array.from({ length: 250_000 }, (_, k) => [`f${k}`, k])) } };
  for (const doc of [deep, wide]) {
    const problems = validateSample(linked, doc);
    assert.equal(problems.length, 1);
    assert.equal(problems[0]!.path, '');
    assert.match(problems[0]!.message, /nested too deeply|too large/);
    assert.throws(() => scriptedProviders(linked, doc), ProviderError);
  }
});

test('the record of scripted calls is bounded in bytes, and a large input is recorded as null', async () => {
  const linked = check(readJson(join(repo, 'examples/site-inspection/site-inspection.oad.json')), exampleRegistry()).linked!;
  const s = scriptedProviders(linked, { reports: { create: { id: 'r-1' } } }, { maxCallBytes: 20_000 });
  const reports = await s.providers.find((p) => p.contract.endsWith(':records'))!.connect({ collection: 'x' }, { app: appB, alias: 'reports', part: [] });
  await reports.call('create', { fields: { note: 'x'.repeat(100_000) } }, ctx());
  assert.equal(s.calls()[0]!.input, null);
  for (let k = 0; k < 50; k++) await reports.call('create', { fields: { note: 'y'.repeat(1000) } }, ctx());
  const kept = s.calls();
  assert.ok(kept.length < 50 && JSON.stringify(kept).length <= 20_000);
});
