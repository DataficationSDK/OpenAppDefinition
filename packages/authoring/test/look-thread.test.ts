/**
 * A look runs in a thread of its own: a thread that runs out of memory,
 * throws, exits or never yields gives a result in plain words, at most four
 * looks run at once with sixteen waiting, and the files and paths a look is
 * given are measured before any thread starts.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { look, MAX_LOOK_FILE_BYTES, MAX_LOOK_SAMPLE_BYTES } from '../src/look.ts';
import { LOOK_HEAP_MB, MAX_RUNNING, MAX_WAITING, lookInThread } from '../src/look-thread.ts';
import { NOW, exampleDefinition, leftovers, longApp, resources, writeApp } from './look-fixtures.ts';

const ENTRY = new URL('./look-thread-entry.ts', import.meta.url);

function inThread(what: string, timeoutMs = 20_000): ReturnType<typeof lookInThread> {
  const startedAt = Date.now();
  return lookInThread({ data: { source: { definition: what }, options: {}, endsAt: startedAt + timeoutMs }, timeoutMs, startedAt, notes: ['a note of the caller'] }, ENTRY);
}

test('a look whose thread runs out of memory, throws or exits says so in plain words', async () => {
  const before = resources();
  const memory = await inThread('memory', 60_000);
  assert.equal(memory.ok, false);
  assert.equal(memory.failure, `The look ran out of memory (a look may use ${LOOK_HEAP_MB} MB) and was stopped.`);
  assert.deepEqual(memory.notes, ['a note of the caller']);
  const thrown = await inThread('throw');
  assert.equal(thrown.ok, false);
  assert.equal(thrown.failure, 'The look stopped because something went wrong inside it: broken at place.ts on purpose');
  const exited = await inThread('exit');
  assert.equal(exited.failure, 'The look ended before it gave a result (its thread stopped with code 3).');
  assert.deepEqual(await leftovers(before), []);
});

test('a thread that never yields is ended at the time limit, and the screens it posted are kept', async () => {
  const before = resources();
  const started = Date.now();
  const spun = await inThread('spin', 1000);
  assert.ok(Date.now() - started < 20_000, 'the thread was ended at its limit');
  assert.equal(spun.ok, false);
  assert.equal(spun.failure, 'The app did not open within the time limit of 1000 ms.');
  assert.ok(spun.notes.includes('the look reached its time limit of 1000 ms and stopped before the app had opened'));
  const read = await inThread('screen', 1000);
  assert.equal(read.ok, true);
  assert.equal(read.app?.id, 'com.example.thread');
  assert.deepEqual(read.screens.map((s) => s.text), ['view home "Home"']);
  assert.equal(read.person?.id, 'local-user', 'who was looking is kept');
  assert.deepEqual(read.keeps, [{ name: 'items', scope: 'shared', list: true }]);
  assert.equal(read.warnings?.[0]?.code, 'flow.unreachable');
  assert.deepEqual(read.notes, ['a note of the caller', 'a note of the look', 'the look reached its time limit of 1000 ms and was stopped; it shows the 1 screens it read by then']);
  assert.deepEqual(await leftovers(before), []);
});

test('a screen that is no longer the last is held by the caller in the short form the thread gives for it', async () => {
  const read = await inThread('screens', 1000);
  assert.equal(read.ok, true);
  assert.deepEqual(read.screens.map((s) => s.text), ['(not printed)', 'view home "Home"']);
});

test('at most four looks run at once, sixteen wait their turn on their own time, and a further one is refused at once', async () => {
  const before = resources();
  const runningLooks = Array.from({ length: MAX_RUNNING }, () => inThread('wait', 4000));
  const waitingLooks = Array.from({ length: MAX_WAITING }, () => inThread('wait', 1000));
  const refused = await inThread('wait', 4000);
  assert.equal(refused.failure, `Too many looks are running at once (${MAX_RUNNING} run and ${MAX_WAITING} wait their turn); try again in a moment.`);
  for (const r of await Promise.all(waitingLooks)) {
    assert.equal(r.failure, 'The app did not open within the time limit of 1000 ms.');
    assert.ok(r.notes.includes(`the look reached its time limit of 1000 ms while it waited for its turn (at most ${MAX_RUNNING} looks run at once)`), r.notes.join('\n'));
  }
  for (const r of await Promise.all(runningLooks)) assert.ok(r.notes.includes('the look reached its time limit of 4000 ms and stopped before the app had opened'));
  // Every turn was given back: a look runs again at once.
  const again = await look({ definition: exampleDefinition('word-game') }, { now: NOW });
  assert.equal(again.ok, true, again.failure);
  assert.deepEqual(await leftovers(before), []);
});

test('a definition larger than a look reads (21 MB for the default limit of a definition, room for the copies it carries) or a sample larger (10.5 MB) is refused by its size, before anything is read', async (t) => {
  const path = writeApp(t, longApp(1));
  const big = join(dirname(path), 'big.oad.json');
  // Not JSON: a look that read it would say so instead.
  writeFileSync(big, 'x'.repeat(MAX_LOOK_FILE_BYTES + 1));
  const r = await look({ definition: big }, { now: NOW });
  assert.equal(r.ok, false);
  assert.equal(r.failure, 'The definition file big.oad.json is 21.1 MB, more than the 21 MB a look reads.');
  const sample = join(dirname(path), 'big-sample.json');
  writeFileSync(sample, 'x'.repeat(MAX_LOOK_SAMPLE_BYTES + 1));
  const s = await look({ definition: path, sample }, { now: NOW });
  assert.equal(s.failure, 'The sample document big-sample.json is 10.6 MB, more than the 10.5 MB a look reads.');
});

test('the registry lists at most eight different directories, duplicates removed, and every path is at most 4096 characters', async (t) => {
  const path = writeApp(t, longApp(1));
  const dirs = Array.from({ length: 9 }, (_, i) => {
    const d = join(dirname(path), `reg${i}`);
    mkdirSync(d);
    return d;
  });
  const nine = await look({ definition: path, registry: dirs }, { now: NOW });
  assert.equal(nine.failure, 'The look could not start: registry lists 9 different directories; a look searches at most 8.');
  // The same directory many times is one directory, up to 64 entries in all; a longer list is refused before any entry is looked at.
  const same = await look({ definition: path, registry: Array.from({ length: 64 }, () => dirs[0]!) }, { now: NOW });
  assert.equal(same.ok, true, same.failure);
  const many = await look({ definition: path, registry: Array.from({ length: 20_000 }, () => dirs[0]!) }, { now: NOW });
  assert.equal(many.failure, 'The look could not start: registry lists 20000 entries; a look takes at most 64, of which at most 8 different directories.');
  const long = await look({ definition: `${'a/'.repeat(2049)}app.oad.json` }, { now: NOW });
  assert.equal(long.failure, 'The look could not start: definition must be the path of the definition file, at most 4096 characters.');
  const longDir = await look({ definition: path, registry: ['b'.repeat(4097)] }, { now: NOW });
  assert.equal(longDir.failure, 'The look could not start: registry must be a list of directory paths, each at most 4096 characters.');
  const notData = await look({ definition: path }, { now: NOW, acts: [{ press: 'x', fn: () => {} }] as never });
  assert.equal(notData.failure, 'The look could not start: the source and the options must be plain data, not nested without end.');
  let deep: unknown = 1;
  for (let i = 0; i < 100_000; i++) deep = [deep];
  const deepRoles = await look({ definition: path }, { now: NOW, people: [{ id: 'me', roles: deep as never }] });
  assert.equal(deepRoles.ok, false);
  const deepValue = await look({ definition: path }, { now: NOW, acts: [{ set: 'x', value: deep }] });
  assert.equal(deepValue.ok, true, deepValue.failure);
  assert.deepEqual(deepValue.screens[1]!.problems, ['the value must be JSON data of at most 65536 characters; nothing was written']);
});
