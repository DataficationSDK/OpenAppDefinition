/**
 * The drafts store: creating, changing and taking back a change, with the
 * definition checked by a look, the history kept true, and every name and
 * bound checked before anything is written.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MAX_DRAFTS, MAX_INTENT, MAX_PATCH_OPERATIONS, draftNameProblem, openDrafts, raiseVersion } from '../src/drafts.ts';
import type { DraftRefusal } from '../src/drafts.ts';
import { AGENT, broken, counter, listing, readDefinition, readHistoryFile, tempDrafts } from './drafts-fixtures.ts';

function refused(r: { ok: boolean }): DraftRefusal {
  assert.equal(r.ok, false, `expected a refusal, got ${JSON.stringify(r).slice(0, 400)}`);
  return r as DraftRefusal;
}

test('a draft is created with its history, in a folder only its owner can enter', async (t) => {
  const { folder, drafts } = await tempDrafts(t);
  assert.equal(statSync(folder).mode & 0o777, 0o700);
  const created = await drafts.createDraft({ name: 'counter', definition: counter(), intent: 'Count presses', by: AGENT });
  assert.ok(created.ok, JSON.stringify(created));
  assert.deepEqual(created.app, { id: 'com.example.counter', name: 'Counter', version: '1.0.0' });
  assert.deepEqual(listing(folder), ['counter']);
  assert.deepEqual(listing(join(folder, 'counter')), ['app.oad.history.json', 'app.oad.json']);
  const history = readHistoryFile(folder, 'counter');
  assert.equal(history.id, 'com.example.counter');
  assert.equal(history.base, undefined);
  assert.equal(history.entries.length, 1);
  const first = history.entries[0]!;
  assert.deepEqual(first.patch, [{ op: 'add', path: '', value: counter() }]);
  assert.deepEqual(first.by, AGENT);
  assert.equal(first.intent, 'Count presses');
  assert.equal(first.approvedBy, undefined);

  const again = refused(await drafts.createDraft({ name: 'counter', definition: counter(), intent: 'Again', by: AGENT }));
  assert.match(again.message, /exists already/);
});

test('a definition that fails its checks makes no app, says what to fix, and is kept unfinished apart from the apps', async (t) => {
  const { folder, drafts } = await tempDrafts(t);
  const r = refused(await drafts.createDraft({ name: 'counter', definition: broken(), intent: 'Count presses', by: AGENT }));
  assert.equal(r.code, 'checks');
  assert.match(r.message, /^The definition did not pass its checks, so the app is not made yet\. It is kept, unfinished, as "counter":$/);
  assert.ok(r.diagnostics !== undefined && r.diagnostics.length > 0);
  assert.match(r.diagnostics[0]!, /^schema\.invalid at \/actions\/add\/confirm: /);
  assert.equal(r.kept, true);
  assert.deepEqual(listing(folder), ['.unfinished']);
  assert.deepEqual(listing(join(folder, '.unfinished')), ['counter.json']);
  assert.deepEqual(await drafts.listDrafts(), []);
});

test('every hostile name is refused by every operation, and nothing is made', async (t) => {
  const { folder, drafts } = await tempDrafts(t);
  const names = ['..', '.', '/etc', 'a/b', '../x', 'a.b', 'Water', 'a'.repeat(41), '', ' counter', 'counter\u0000', '-x', '1x', 'catalogs'];
  for (const name of names) {
    assert.ok(draftNameProblem(name) !== undefined, `the name ${JSON.stringify(name)} is accepted`);
    refused(await drafts.createDraft({ name, definition: counter(), intent: 'x', by: AGENT }));
    refused(await drafts.changeDraft({ name, patch: [], intent: 'x', by: AGENT }));
    refused(await drafts.undoDraft({ name, by: AGENT }));
    refused(await drafts.lookDraft(name));
    refused(await drafts.readDraft(name));
  }
  for (const name of [undefined, null, 7, ['a'], { name: 'a' }]) refused(await drafts.createDraft({ name: name as unknown as string, definition: counter(), intent: 'x', by: AGENT }));
  assert.equal(draftNameProblem('a'.repeat(40)), undefined);
  assert.equal(draftNameProblem('water-2'), undefined);
  assert.deepEqual(listing(folder), []);
});

test('a version left as it was is raised by itself, and the recorded patch carries it', async (t) => {
  const { folder, drafts } = await tempDrafts(t);
  assert.ok((await drafts.createDraft({ name: 'counter', definition: counter(), intent: 'Count presses', by: AGENT })).ok);
  const changed = await drafts.changeDraft({ name: 'counter', patch: [{ op: 'replace', path: '/state/count/initial', value: 5 }], intent: 'Start at five', by: AGENT });
  assert.ok(changed.ok, JSON.stringify(changed));
  assert.equal(changed.version, '1.0.1');
  assert.equal(changed.previousVersion, '1.0.0');
  assert.equal(changed.versionRaised, true);
  assert.deepEqual(changed.told, []);
  assert.match(changed.explanation ?? '', /The version changes from “1\.0\.0” to “1\.0\.1”/);
  assert.equal(readDefinition(folder, 'counter')['version'], '1.0.1');
  const entry = readHistoryFile(folder, 'counter').entries[1]!;
  assert.deepEqual(entry.by, AGENT);
  assert.equal(entry.intent, 'Start at five');
  assert.ok(entry.patch.some((op) => op.op === 'replace' && op.path === '/version' && op.value === '1.0.1'), JSON.stringify(entry.patch));

  const given = await drafts.changeDraft({ name: 'counter', patch: [{ op: 'replace', path: '/version', value: '2.0.0' }, { op: 'replace', path: '/state/count/initial', value: 6 }], intent: 'A new major version', by: AGENT });
  assert.ok(given.ok);
  assert.equal(given.version, '2.0.0');
  assert.equal(given.versionRaised, false);
  assert.equal(raiseVersion('1.0.0-beta.9'), '1.0.0-beta.10');
  assert.equal(raiseVersion('9007199254740993.0.99999999999999999999'), '9007199254740993.0.100000000000000000000');
});

test('a patch that does not apply says which operation failed and why, and writes nothing', async (t) => {
  const { folder, drafts } = await tempDrafts(t);
  assert.ok((await drafts.createDraft({ name: 'counter', definition: counter(), intent: 'Count presses', by: AGENT })).ok);
  const before = readFileSync(join(folder, 'counter', 'app.oad.json'), 'utf8');
  const r = refused(await drafts.changeDraft({ name: 'counter', patch: [{ op: 'replace', path: '/meta/name', value: 'Tally' }, { op: 'remove', path: '/state/missing' }], intent: 'x', by: AGENT }));
  assert.match(r.message, /operation 1 \(remove \/state\/missing\) failed: /);
  const shapes = [
    [{ op: 'rename', path: '/a' }],
    [{ op: 'add', path: '/a' }],
    [{ op: 'add', path: '/a', value: 1, extra: true }],
    [{ op: 'move', path: '/a' }],
    [{ op: 'replace', path: 7, value: 1 }],
    { op: 'add' },
  ];
  for (const patch of shapes) refused(await drafts.changeDraft({ name: 'counter', patch, intent: 'x', by: AGENT }));
  assert.equal(readFileSync(join(folder, 'counter', 'app.oad.json'), 'utf8'), before);
  assert.equal(readHistoryFile(folder, 'counter').entries.length, 1);
  assert.match(refused(await drafts.changeDraft({ name: 'counter', patch: [], intent: 'x', by: AGENT })).message, /changes nothing/);
});

test('a change of the sample alone writes no history entry, and null removes the sample', async (t) => {
  const { folder, drafts } = await tempDrafts(t);
  assert.ok((await drafts.createDraft({ name: 'counter', definition: counter(), intent: 'Count presses', by: AGENT })).ok);
  const added = await drafts.changeDraft({ name: 'counter', patch: [], sample: {}, intent: 'A sample', by: AGENT });
  assert.ok(added.ok, JSON.stringify(added));
  assert.equal(added.sample, 'added');
  assert.equal(added.definitionChanged, false);
  assert.deepEqual(JSON.parse(readFileSync(join(folder, 'counter', 'sample-data.json'), 'utf8')), {});
  assert.equal(readHistoryFile(folder, 'counter').entries.length, 1);
  const removed = await drafts.changeDraft({ name: 'counter', patch: [], sample: null, intent: 'No sample', by: AGENT });
  assert.ok(removed.ok);
  assert.equal(removed.sample, 'removed');
  assert.deepEqual(listing(join(folder, 'counter')), ['app.oad.history.json', 'app.oad.json']);
  assert.equal(readHistoryFile(folder, 'counter').entries.length, 1);
});

test('a file changed by hand is recorded by the tools before the next change, as a difference whose maker is not known', async (t) => {
  const { folder, drafts } = await tempDrafts(t);
  assert.ok((await drafts.createDraft({ name: 'counter', definition: counter(), intent: 'Count presses', by: AGENT })).ok);
  const edited = counter({ meta: { name: 'Tally', description: 'Counts presses.' } });
  writeFileSync(join(folder, 'counter', 'app.oad.json'), JSON.stringify(edited, null, 2));
  const changed = await drafts.changeDraft({ name: 'counter', patch: [{ op: 'replace', path: '/state/count/initial', value: 3 }], intent: 'Start at three', by: AGENT });
  assert.ok(changed.ok, JSON.stringify(changed));
  assert.equal(changed.recordedOutside, true);
  const entries = readHistoryFile(folder, 'counter').entries;
  assert.equal(entries.length, 3);
  assert.deepEqual(entries[1]!.by, { kind: 'agent', id: 'authoring-tools' });
  assert.equal(entries[1]!.intent, 'The file differed from the end of its history, and these tools recorded the difference so that the history is whole. Who made it is not known: it was changed outside these tools, or by a change that was not finished');
  assert.deepEqual(entries[1]!.patch, [{ op: 'replace', path: '', value: edited }]);
  assert.deepEqual(entries[2]!.by, AGENT);
  assert.equal((readDefinition(folder, 'counter')['meta'] as { name: string }).name, 'Tally');
  // The next change finds the history at the file again.
  const next = await drafts.changeDraft({ name: 'counter', patch: [{ op: 'replace', path: '/state/count/initial', value: 4 }], intent: 'Start at four', by: AGENT });
  assert.ok(next.ok);
  assert.equal(next.recordedOutside, false);
  assert.equal(readHistoryFile(folder, 'counter').entries.length, 4);
});

test('a history that cannot be read is kept aside under a name that says so, and a new one starts', async (t) => {
  const { folder, drafts } = await tempDrafts(t);
  assert.ok((await drafts.createDraft({ name: 'counter', definition: counter(), intent: 'Count presses', by: AGENT })).ok);
  writeFileSync(join(folder, 'counter', 'app.oad.history.json'), '{ not json');
  assert.match(refused(await drafts.undoDraft({ name: 'counter', by: AGENT })).message, /could not be read \(it is not valid JSON\)/);
  const changed = await drafts.changeDraft({ name: 'counter', patch: [{ op: 'replace', path: '/state/count/initial', value: 2 }], intent: 'Start at two', by: AGENT });
  assert.ok(changed.ok, JSON.stringify(changed));
  assert.equal(changed.historyStarted?.why, 'unreadable');
  const files = listing(join(folder, 'counter'));
  const aside = files.filter((f) => f.startsWith('app.oad.history.unreadable-'));
  assert.equal(aside.length, 1, files.join(', '));
  assert.equal(readFileSync(join(folder, 'counter', aside[0]!), 'utf8'), '{ not json');
  const entries = readHistoryFile(folder, 'counter').entries;
  assert.equal(entries.length, 2);
  assert.deepEqual(entries[0]!.by, { kind: 'agent', id: 'authoring-tools' });
  assert.deepEqual(entries[0]!.patch, [{ op: 'add', path: '', value: counter() }]);
  // The change made after it can be taken back.
  const undone = await drafts.undoDraft({ name: 'counter', by: AGENT });
  assert.ok(undone.ok, JSON.stringify(undone));
  assert.equal(undone.version, '1.0.0');
});

test('undo takes back the last change and never the first entry', async (t) => {
  const { folder, drafts } = await tempDrafts(t);
  assert.ok((await drafts.createDraft({ name: 'counter', definition: counter(), intent: 'Count presses', by: AGENT })).ok);
  assert.match(refused(await drafts.undoDraft({ name: 'counter', by: AGENT })).message, /has not been changed since it was created/);
  assert.ok((await drafts.changeDraft({ name: 'counter', patch: [{ op: 'replace', path: '/meta/name', value: 'Tally' }], intent: 'Call it Tally', by: AGENT })).ok);
  const undone = await drafts.undoDraft({ name: 'counter', by: AGENT });
  assert.ok(undone.ok, JSON.stringify(undone));
  assert.equal(undone.recorded, false);
  assert.equal(undone.version, '1.0.0');
  assert.equal(undone.undone.intent, 'Call it Tally');
  assert.deepEqual(readDefinition(folder, 'counter'), counter());
  assert.equal(readHistoryFile(folder, 'counter').entries.length, 1);
});

test('an undo that widens what the app may do is recorded as an entry of its own, without approvedBy', async (t) => {
  const { folder, drafts } = await tempDrafts(t);
  assert.ok((await drafts.createDraft({ name: 'counter', definition: counter(), intent: 'Count presses', by: AGENT })).ok);
  const narrowed = await drafts.changeDraft({ name: 'counter', patch: [{ op: 'add', path: '/actions/add/confirm', value: true }], intent: 'Ask before counting', by: AGENT });
  assert.ok(narrowed.ok, JSON.stringify(narrowed));
  assert.deepEqual(narrowed.told, []);
  const undone = await drafts.undoDraft({ name: 'counter', by: AGENT });
  assert.ok(undone.ok, JSON.stringify(undone));
  assert.equal(undone.recorded, true);
  assert.ok(undone.told.some((c) => c.widens && /no longer asks a person to confirm/.test(c.text)), JSON.stringify(undone.told));
  const entries = readHistoryFile(folder, 'counter').entries;
  assert.equal(entries.length, 3);
  assert.equal(entries[2]!.intent, 'Took back: Ask before counting');
  assert.deepEqual(entries[2]!.by, AGENT);
  assert.ok(entries.every((e) => e.approvedBy === undefined));
  assert.equal((readDefinition(folder, 'counter')['actions'] as { add: { confirm?: unknown } }).add.confirm, undefined);
});

test('every input is bounded before it is used, and nothing is written past a bound', async (t) => {
  // Drafts set to hold at most 1 MiB, a limit a drafts folder may be given.
  const { folder, drafts } = await tempDrafts(t, { maxDefinitionBytes: 1024 * 1024 });
  const big = 'x'.repeat(1024 * 1024);
  const r1 = refused(await drafts.createDraft({ name: 'big', definition: counter({ meta: { name: 'Big', description: big } }), intent: 'x', by: AGENT }));
  assert.match(r1.message, /^definition is 1\.1 MB as JSON, more than the 1 MB a draft holds/);
  const r2 = refused(await drafts.createDraft({ name: 'big', definition: counter(), sample: { s: big }, intent: 'x', by: AGENT }));
  assert.match(r2.message, /^sample is 1\.1 MB as JSON, more than the 1 MB a draft holds/);
  assert.match(refused(await drafts.createDraft({ name: 'big', definition: counter(), intent: 'x'.repeat(MAX_INTENT + 1), by: AGENT })).message, /^intent is 2001 characters long/);
  assert.match(refused(await drafts.createDraft({ name: 'big', definition: counter(), intent: '', by: AGENT })).message, /^intent must say/);
  let deep: unknown = 1;
  for (let i = 0; i < 300; i++) deep = [deep];
  assert.match(refused(await drafts.createDraft({ name: 'big', definition: counter({ x: deep }), intent: 'x', by: AGENT })).message, /nested more than 256 levels/);
  assert.deepEqual(listing(folder), []);

  assert.ok((await drafts.createDraft({ name: 'counter', definition: counter({ meta: { name: 'Counter', description: 'y'.repeat(400 * 1024) } }), intent: 'x', by: AGENT })).ok);
  const ops = Array.from({ length: MAX_PATCH_OPERATIONS + 1 }, () => ({ op: 'test', path: '/oad', value: '0.2' }));
  assert.match(refused(await drafts.changeDraft({ name: 'counter', patch: ops, intent: 'x', by: AGENT })).message, /has 201 operations/);
  // Each copy adds the description again: the size is held after every operation, so the second copy is refused.
  const bomb = Array.from({ length: 40 }, (_, i) => ({ op: 'copy', from: '/meta', path: `/m${i}` }));
  assert.match(refused(await drafts.changeDraft({ name: 'counter', patch: bomb, intent: 'x', by: AGENT })).message, /operation 1 \(copy \/m1\) would make the definition at least 1\.2 MB as JSON, more than the 1 MB a draft holds/);
  // Copies taken out again keep the document small, and what they copy is still bounded in all, measured before each is made.
  const copies = Array.from({ length: 40 }, (_, i) => (i % 2 === 0 ? { op: 'copy', from: '/meta', path: '/m' } : { op: 'remove', path: '/m' }));
  assert.match(refused(await drafts.changeDraft({ name: 'counter', patch: copies, intent: 'x', by: AGENT })).message, /operation 4 \(copy \/m\) would copy more than 1 MB, with the copies before it/);
  const grow = [{ op: 'add', path: '/extra', value: 'z'.repeat(700 * 1024) }];
  assert.match(refused(await drafts.changeDraft({ name: 'counter', patch: grow, intent: 'x', by: AGENT })).message, /would make the definition at least 1\.1 MB as JSON, more than the 1 MB a draft holds/);
  assert.equal(readHistoryFile(folder, 'counter').entries.length, 1);
});

test('a drafts folder that holds as many drafts as it may refuses another, and its empty folders are not counted', async (t) => {
  const { folder, drafts } = await tempDrafts(t);
  // 200 empty folders are not apps: another app is made beside them.
  for (let i = 0; i < MAX_DRAFTS; i++) mkdirSync(join(folder, `app-${i}`));
  assert.ok((await drafts.createDraft({ name: 'one-more', definition: counter(), intent: 'x', by: AGENT })).ok);
  // Folders that hold something are counted, whatever they hold.
  for (let i = 0; i < MAX_DRAFTS - 1; i++) writeFileSync(join(folder, `app-${i}`, 'kept.txt'), 'x');
  const r = refused(await drafts.createDraft({ name: 'two-more', definition: counter(), intent: 'x', by: AGENT }));
  assert.match(r.message, /holds 200 apps, the most it keeps/);
});

test('an empty folder is named as one create_app can use, and a file or a link in the way of a name is not called an app', async (t) => {
  const { root, folder, drafts } = await tempDrafts(t);
  mkdirSync(join(folder, 'empty'));
  for (const r of [await drafts.readDraft('empty'), await drafts.lookDraft('empty'), await drafts.changeDraft({ name: 'empty', patch: [{ op: 'replace', path: '/version', value: '2.0.0' }], intent: 'x', by: AGENT }), await drafts.undoDraft({ name: 'empty', by: AGENT })]) {
    assert.equal(refused(r).message, 'There is no app named "empty": its folder in the drafts folder is empty. create_app makes an app under this name.');
  }
  writeFileSync(join(folder, 'file'), 'not an app');
  mkdirSync(join(root, 'elsewhere'));
  symlinkSync(join(root, 'elsewhere'), join(folder, 'linked'));
  for (const name of ['file', 'linked']) {
    const r = refused(await drafts.createDraft({ name, definition: counter(), intent: 'x', by: AGENT }));
    assert.equal(r.message, `Something that is not an app is in the way under the name "${name}" in the drafts folder, so nothing was made. Choose another name.`);
    assert.doesNotMatch(r.message, /change_app/);
  }
  assert.deepEqual(listing(folder).sort(), ['empty', 'file', 'linked']);
});

test('a symbolic link in place of a draft, or of one of its files, is refused and never followed', async (t) => {
  const { root, folder, drafts } = await tempDrafts(t);
  const outside = join(root, 'outside');
  mkdirSync(outside);
  writeFileSync(join(outside, 'app.oad.json'), JSON.stringify(counter({ meta: { name: 'OUTSIDE-MARKER-4417', description: 'x' } })));
  symlinkSync(outside, join(folder, 'linked'));
  for (const r of [await drafts.lookDraft('linked'), await drafts.readDraft('linked'), await drafts.changeDraft({ name: 'linked', patch: [{ op: 'replace', path: '/version', value: '9.9.9' }], intent: 'x', by: AGENT }), await drafts.undoDraft({ name: 'linked', by: AGENT })]) {
    const message = refused(r).message;
    assert.match(message, /symbolic link/);
    assert.doesNotMatch(JSON.stringify(r), /OUTSIDE-MARKER/);
  }
  assert.ok((await drafts.createDraft({ name: 'counter', definition: counter(), intent: 'x', by: AGENT })).ok);
  writeFileSync(join(outside, 'sample.json'), '{"secret": "OUTSIDE-MARKER-4417"}');
  symlinkSync(join(outside, 'sample.json'), join(folder, 'counter', 'sample-data.json'));
  const r = refused(await drafts.lookDraft('counter'));
  assert.match(r.message, /sample-data\.json of "counter" is a symbolic link/);
  assert.doesNotMatch(JSON.stringify(r), /OUTSIDE-MARKER/);
  assert.equal((await drafts.listDrafts()).some((d) => d.name === 'linked'), false);
});

test('operations on one draft run one at a time', async (t) => {
  const { folder, drafts } = await tempDrafts(t);
  assert.ok((await drafts.createDraft({ name: 'counter', definition: counter(), intent: 'x', by: AGENT })).ok);
  const [a, b] = await Promise.all([
    drafts.changeDraft({ name: 'counter', patch: [{ op: 'replace', path: '/state/count/initial', value: 1 }], intent: 'one', by: AGENT }),
    drafts.changeDraft({ name: 'counter', patch: [{ op: 'replace', path: '/meta/name', value: 'Tally' }], intent: 'two', by: AGENT }),
  ]);
  assert.ok(a.ok && b.ok, JSON.stringify([a, b]));
  assert.deepEqual([a.version, b.version], ['1.0.1', '1.0.2']);
  const entries = readHistoryFile(folder, 'counter').entries;
  assert.deepEqual(entries.map((e) => e.intent), ['x', 'one', 'two']);
  const def = readDefinition(folder, 'counter');
  assert.equal((def['state'] as { count: { initial: number } }).count.initial, 1);
  assert.equal((def['meta'] as { name: string }).name, 'Tally');
});

test('a folder with nothing in it is not an app: the list leaves it out, and create takes its name', async (t) => {
  const { folder, drafts } = await tempDrafts(t);
  mkdirSync(join(folder, 'counter'));
  assert.deepEqual(await drafts.listDrafts(), []);
  const created = await drafts.createDraft({ name: 'counter', definition: counter(), intent: 'Count presses', by: AGENT });
  assert.ok(created.ok, JSON.stringify(created));
  assert.deepEqual(listing(folder), ['counter']);
  assert.deepEqual(listing(join(folder, 'counter')), ['app.oad.history.json', 'app.oad.json']);
  assert.equal(statSync(join(folder, 'counter')).mode & 0o777, 0o700);
  assert.deepEqual(await drafts.listDrafts(), [{ name: 'counter', app: { name: 'Counter', version: '1.0.0' } }]);
  // An empty folder does not count against the most a folder holds when its own name is taken.
  for (let i = 0; i < MAX_DRAFTS - 2; i++) mkdirSync(join(folder, `app-${i}`));
  mkdirSync(join(folder, 'last'));
  assert.ok((await drafts.createDraft({ name: 'last', definition: counter(), intent: 'x', by: AGENT })).ok);
});

test('a folder that holds something but no definition stays listed, and its name is refused without pointing to change_app', async (t) => {
  const { folder, drafts } = await tempDrafts(t);
  mkdirSync(join(folder, 'notes'));
  writeFileSync(join(folder, 'notes', 'kept.txt'), 'the person keeps this');
  const listed = await drafts.listDrafts();
  assert.equal(listed.length, 1);
  assert.equal(listed[0]!.name, 'notes');
  assert.match(listed[0]!.problem ?? '', /has no app\.oad\.json/);
  const r = refused(await drafts.createDraft({ name: 'notes', definition: counter(), intent: 'x', by: AGENT }));
  assert.equal(r.message, 'A folder named "notes" in the drafts folder holds no app the tools can read. Choose another name.');
  assert.doesNotMatch(r.message, /change_app/);
  assert.deepEqual(listing(join(folder, 'notes')), ['kept.txt']);
  assert.deepEqual(listing(folder), ['notes']);
});

test('two creates at once, from two stores, under the name of an empty folder leave exactly one app', async (t) => {
  const { folder } = await tempDrafts(t);
  const first = await openDrafts({ folder, lockWaitMs: 60_000 });
  const second = await openDrafts({ folder, lockWaitMs: 60_000 });
  mkdirSync(join(folder, 'counter'));
  const results = await Promise.all([
    first.createDraft({ name: 'counter', definition: counter({ meta: { name: 'First', description: 'x' } }), intent: 'one', by: AGENT }),
    second.createDraft({ name: 'counter', definition: counter({ meta: { name: 'Second', description: 'x' } }), intent: 'two', by: AGENT }),
  ]);
  const made = results.filter((r) => r.ok);
  assert.equal(made.length, 1, JSON.stringify(results).slice(0, 600));
  const other = refused(results.find((r) => !r.ok)!);
  assert.match(other.message, /exists already/);
  const winner = made[0]!.ok ? made[0]!.app.name : '';
  assert.equal((readDefinition(folder, 'counter')['meta'] as { name: string }).name, winner);
  assert.equal(readHistoryFile(folder, 'counter').entries.length, 1);
  assert.deepEqual(listing(folder), ['counter']);
  assert.deepEqual(listing(join(folder, 'counter')), ['app.oad.history.json', 'app.oad.json']);
});
