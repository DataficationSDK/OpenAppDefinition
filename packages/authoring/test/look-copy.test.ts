/**
 * Nothing long is copied into a look's thread: every text of every act, the
 * people, decline and now are checked by their length and count in the
 * caller's thread, and a look whose options pass a bound is refused at once,
 * before its thread is started. Whether a thread was started is counted by
 * wrapping the constructor of worker threads for the length of a test.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { look, lookText } from '../src/look.ts';
import type { LookOptions, LookResult } from '../src/look.ts';
import { NOW, longApp, writeApp } from './look-fixtures.ts';

/** Counts the threads started while `run` runs. */
async function threadsStarted<T>(run: () => Promise<T>): Promise<{ value: T; started: number }> {
  const require = createRequire(import.meta.url);
  const threads = require('node:worker_threads') as { Worker: new (...args: unknown[]) => unknown };
  const Original = threads.Worker;
  let started = 0;
  threads.Worker = class extends (Original as new (...args: unknown[]) => object) {
    constructor(...args: unknown[]) {
      started++;
      super(...args);
    }
  } as never;
  syncBuiltinESMExports();
  try {
    return { value: await run(), started };
  } finally {
    threads.Worker = Original;
    syncBuiltinESMExports();
  }
}

const FIFTY_MB = 50 * 1024 * 1024;

test('an act with a 50 MB in is refused before the look starts its thread, and the refusal names the act and the bound', async (t) => {
  const path = writeApp(t, longApp(1));
  const huge = 'x'.repeat(FIFTY_MB);
  const refused = await threadsStarted(() => look({ definition: path }, { now: NOW, acts: [{ press: 'Add' }, { press: 'Add', in: huge }] }));
  assert.equal(refused.started, 0, 'no thread was started, so nothing was copied');
  assert.equal(refused.value.ok, false);
  assert.equal(refused.value.failure, "The look could not start: act 2: in is 52428800 characters long, and an act's in is at most 500 characters; nothing of the look was started.");
  assert.ok(lookText(refused.value).length < 2000);
  // The control: the same look with a short in starts one thread.
  const control = await threadsStarted(() => look({ definition: path }, { now: NOW, acts: [{ press: 'Add', in: 'x' }] }));
  assert.equal(control.started, 1);
  assert.equal(control.value.ok, true, control.value.failure);
});

test('every text of an act, the people, decline and now are bounded before anything is handed over', async (t) => {
  const path = writeApp(t, longApp(1));
  const long = (n: number): string => 'y'.repeat(n);
  const cases: [string, LookOptions, string][] = [
    ['section', { acts: [{ section: long(501) }] }, "act 1: section is 501 characters long, and an act's section is at most 500 characters"],
    ['press', { acts: [{ press: long(501) }] }, "act 1: press is 501 characters long, and an act's press is at most 500 characters"],
    ['set', { acts: [{ set: long(501), value: 1 }] }, "act 1: set is 501 characters long, and an act's set is at most 500 characters"],
    ['as', { acts: [{ as: long(501) }] }, "act 1: as is 501 characters long, and an act's as is at most 500 characters"],
    ['wait', { acts: [{ wait: long(65) }] }, "act 1: wait is 65 characters long, and an act's wait is at most 64 characters"],
    ['answer', { acts: [{ answer: long(501) as never }] }, "act 1: answer is 501 characters long, and an act's answer is at most 500 characters"],
    ['another key', { acts: [{ press: 'Add', also: long(501) } as never] }, "act 1: also is 501 characters long, and an act's also is at most 500 characters"],
    ['a long key', { acts: [{ [long(65)]: 1 } as never] }, 'act 1 has a key of 65 characters; a key of an act is at most 64'],
    ['many keys', { acts: [Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`k${i}`, i])) as never] }, 'act 1 has 9 keys; an act is an object such as { "press": "Save" }, with at most 8 keys'],
    ['a list', { acts: [[{ press: long(10) }] as never] }, 'act 1 is a list; an act is an object such as { "press": "Save" }'],
    ['a long text', { acts: [long(501) as never] }, 'act 1 is a text of 501 characters; an act is an object such as { "press": "Save" }'],
    ['an object', { acts: [{ press: { text: long(10) } } as never] }, 'act 1: press is an object; it must be a text or a number'],
    ['an id', { people: [{ id: long(201) }] }, 'the id of person 1 is 201 characters long; an id is at most 200'],
    ['a name', { people: [{ id: 'olu', name: long(201) }] }, 'the name of olu must be a text of at most 200 characters'],
    ['roles', { people: [{ id: 'olu', roles: Array.from({ length: 65 }, () => 'r') }] }, 'the roles of olu must be a list of at most 64 role names, each at most 64 characters'],
    ['a role', { people: [{ id: 'olu', roles: [long(65)] }] }, 'the roles of olu must be a list of at most 64 role names, each at most 64 characters'],
    ['a role that is not a text', { people: [{ id: 'olu', roles: [{ deep: [1] }] as never }] }, 'the roles of olu must be a list of at most 64 role names, each at most 64 characters'],
    ['decline', { decline: Array.from({ length: 101 }, (_, i) => `k${i}`) }, 'decline must be a list of at most 100 request keys, each at most 200 characters, such as readSavings or budget.readSavings'],
    ['a declined key', { decline: [long(201)] }, 'decline must be a list of at most 100 request keys, each at most 200 characters, such as readSavings or budget.readSavings'],
    ['now', { now: `2026-11-13T12:00:00Z${long(45)}` }, 'now must be a date and time, such as 2026-11-24T09:00:00Z'],
    ['the option as', { as: long(201) }, 'as must be the id of one of the people: local-user'],
  ];
  for (const [what, options, words] of cases) {
    const r = await threadsStarted(() => look({ definition: path }, { now: NOW, ...options }));
    assert.equal(r.started, 0, what);
    assert.equal(r.value.failure, `The look could not start: ${words}${words.startsWith('act ') ? '; nothing of the look was started' : ''}.`, what);
  }
  const registry = await threadsStarted(() => look({ definition: path, registry: Array.from({ length: 65 }, () => '/x') }, { now: NOW }));
  assert.equal(registry.started, 0);
  assert.equal(registry.value.failure, 'The look could not start: registry lists 65 entries; a look takes at most 64, of which at most 8 different directories.');
});

test('a 50 MB value is measured without being written out, and the act says it is too long', async (t) => {
  const path = writeApp(t, longApp(1));
  const r: LookResult = await look({ definition: path }, { now: NOW, acts: [{ set: 'Amount', value: 'z'.repeat(FIFTY_MB) }] });
  assert.equal(r.ok, true, r.failure);
  assert.deepEqual(r.screens[1]!.problems, ['the value must be JSON data of at most 65536 characters; nothing was written']);
  assert.doesNotMatch(lookText(r), /zzzzzzzzzz/);
});
