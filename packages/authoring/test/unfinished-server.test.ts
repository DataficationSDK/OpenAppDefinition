/**
 * A definition given to create_app that does not pass its checks is kept,
 * unfinished, outside the apps, and mended with small patches through
 * change_app: what an agent reads at each step, what is on disk, and that no
 * result reads as an app made before one is.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { UNFINISHED_FOLDER, unfinishedWords } from '../src/drafts-unfinished.ts';
import { CALLS_FILE } from '../src/server-journal.ts';
import { AGENT, counter, listing, readHistoryFile } from './drafts-fixtures.ts';
import { createHash } from 'node:crypto';
import { isScreenData } from '../src/screen/frame-run.ts';
import type { ScreenBuilder } from '../src/server-screen.ts';
import { DRAWS_SCREENS, addressIn, connected, connectedWith, statusAt } from './server-helpers.ts';
import { MEND_BRACKET, MEND_CONFIRM, keptFile, keptRecord, twoWrong } from './unfinished-fixtures.ts';

const KEPT_HEAD = 'The definition did not pass its checks, so the app is not made yet. It is kept, unfinished, as "tally":';

/** Every file below `dir`, by its path from there. */
function filesBelow(dir: string, from = ''): string[] {
  const out: string[] = [];
  for (const e of readdirSync(join(dir, from), { withFileTypes: true })) {
    const path = from === '' ? e.name : `${from}/${e.name}`;
    if (e.isDirectory()) out.push(...filesBelow(dir, path));
    else out.push(path);
  }
  return out.sort();
}

test('a definition that fails an expression and a schema rule is refused, kept unfinished outside the apps with the modes of an app\'s files, and nothing runs', async (t) => {
  const c = await connected(t);
  const r = await c.call('create_app', { name: 'tally', definition: twoWrong(), intent: 'Count presses' });
  assert.equal(r.isError, true);
  const lines = r.text.split('\n');
  assert.equal(lines[0], KEPT_HEAD);
  assert.match(lines[1]!, /^- schema\.invalid at \/actions\/add\/confirm: /);
  assert.match(lines[2]!, /^- expression\.syntax at \/actions\/add\/steps\/0\/to: /);
  assert.match(lines[3]!, /^Mend these with change_app on "tally": a patch of the places named is enough, and the whole definition need not be sent again\. When a change passes the checks, the app is made/);
  assert.doesNotMatch(r.text, /Created|Address for the person|http:/);

  // Not among the apps: the store lists none, and list_apps says there are none before it names the unfinished one apart.
  assert.deepEqual(await c.served.drafts.listDrafts(), []);
  assert.deepEqual(await c.served.drafts.names(), []);
  const list = await c.call('list_apps');
  assert.match(list.text, /^There are no apps yet\. create_app makes one\.\n\nUnfinished definitions, not apps yet/);
  assert.match(list.text, /\ntally: "Counter", version 1\.0\.0, unfinished, 2 diagnostics remain$/);
  assert.doesNotMatch(list.text, /running/);

  // One file, in a folder whose name begins with a dot; no history, no data folder, no app folder.
  assert.deepEqual(filesBelow(c.folder), [`${UNFINISHED_FOLDER}/tally.json`]);
  const kept = keptRecord(c.folder, 'tally');
  assert.deepEqual(kept['definition'], twoWrong());
  assert.equal(kept['intent'], 'Count presses');
  assert.deepEqual(kept['by'], AGENT);
  assert.equal(kept['changes'], 0);
  assert.equal(kept['diagnosticCount'], 2);
  assert.equal(c.served.drafts.lookedDigest('tally'), undefined, 'nothing of it was opened as an app');

  // The modes of an app's files: its folder and its file are its owner's alone.
  assert.ok(!(await c.call('create_app', { name: 'counter', definition: counter(), intent: 'Count' })).isError);
  const mode = (p: string): number => statSync(p).mode & 0o777;
  assert.equal(mode(join(c.folder, UNFINISHED_FOLDER)), mode(join(c.folder, 'counter')));
  assert.equal(mode(keptFile(c.folder, 'tally')), mode(join(c.folder, 'counter', 'app.oad.json')));
  assert.equal(mode(keptFile(c.folder, 'tally')), 0o600);
});

test('a patch that mends one diagnostic is kept and says what remains; a second makes the app, exactly as create_app would, and the unfinished copy is gone', async (t) => {
  const c = await connected(t);
  await c.call('create_app', { name: 'tally', definition: twoWrong(), intent: 'Count presses' });

  const first = await c.call('change_app', { name: 'tally', patch: MEND_CONFIRM, intent: 'Take out the confirm' });
  assert.equal(first.isError, true);
  const lines = first.text.split('\n');
  assert.equal(lines[0], 'The app is not made yet: the patch was kept, but the definition of "tally" still does not pass its checks, so it stays unfinished:');
  assert.match(lines[1]!, /^- expression\.syntax at \/actions\/add\/steps\/0\/to: /);
  assert.equal(lines.length, 3);
  assert.match(lines[2]!, /^Mend these with change_app on "tally"; one mend often brings the next diagnostic to light\./);
  const kept = keptRecord(c.folder, 'tally');
  assert.equal(kept['changes'], 1);
  assert.equal(kept['diagnosticCount'], 1);
  assert.equal((kept['definition'] as { actions: { add: Record<string, unknown> } }).actions.add['confirm'], undefined);
  assert.deepEqual(listing(c.folder), [UNFINISHED_FOLDER]);

  const second = await c.call('change_app', { name: 'tally', patch: MEND_BRACKET, intent: 'Close the bracket' });
  assert.equal(second.isError, false, second.text);
  assert.ok(!existsSync(keptFile(c.folder, 'tally')), 'the unfinished copy is gone');
  // Its history has one entry: the whole definition, with the intent and the author given to create_app.
  const history = readHistoryFile(c.folder, 'tally');
  assert.equal(history.entries.length, 1);
  assert.equal(history.entries[0]!.intent, 'Count presses');
  assert.deepEqual(history.entries[0]!.by, AGENT);
  const mended = counter();
  assert.deepEqual(history.entries[0]!.patch, [{ op: 'add', path: '', value: mended }]);
  // It runs.
  const address = addressIn(second.text);
  assert.equal(await statusAt(address), 200);

  // The result is the one create_app gives for the mended definition, line by line, but for the name and the address.
  const twin = await c.call('create_app', { name: 'twin', definition: mended, intent: 'Count presses' });
  assert.equal(twin.isError, false, twin.text);
  const plain = (text: string, name: string): string[] => text.split(addressIn(text)).join('<address>').split(`"${name}"`).join('"<name>"').split('\n');
  assert.deepEqual(plain(second.text, 'tally'), plain(twin.text, 'twin'));
  assert.match(second.text, /^Created "tally": Counter, version 1\.0\.0\.\nAddress for the person: /);

  const list = await c.call('list_apps');
  assert.doesNotMatch(list.text, /nfinished/);
  assert.match(list.text, /^tally: "Counter", version 1\.0\.0, running$/m);
});

test('a patch that cannot be applied leaves the kept file byte for byte as it was, and a change of the sample alone is kept the same way', async (t) => {
  const c = await connected(t);
  await c.call('create_app', { name: 'tally', definition: twoWrong(), intent: 'Count presses' });
  const before = readFileSync(keptFile(c.folder, 'tally'));
  const refusals = [
    [{ op: 'replace', path: '/nowhere/at/all', value: 1 }],
    [{ op: 'test', path: '/version', value: '9.9.9' }, ...MEND_CONFIRM],
    Array.from({ length: 201 }, () => ({ op: 'test', path: '/version', value: '1.0.0' })),
    [{ op: 'add', path: '/included', value: [] }],
    'not a patch',
  ];
  for (const patch of refusals) {
    const r = await c.call('change_app', { name: 'tally', patch, intent: 'Try' });
    assert.equal(r.isError, true);
    assert.doesNotMatch(r.text, /kept|Created/, r.text);
    assert.deepEqual(readFileSync(keptFile(c.folder, 'tally')), before, `the kept file changed after ${JSON.stringify(patch).slice(0, 80)}`);
  }
  const words = await c.call('change_app', { name: 'tally', patch: [{ op: 'replace', path: '/nowhere/at/all', value: 1 }], intent: 'Try' });
  assert.match(words.text, /^The patch was not applied: operation 0 \(replace \/nowhere\/at\/all\) failed: /);

  // A sample alone: the patch [] with a sample; then [] with null removes it. Each is kept; the checks still fail.
  const withSample = await c.call('change_app', { name: 'tally', patch: [], sample: { counts: [1, 2] }, intent: 'Give it a sample' });
  assert.equal(withSample.isError, true);
  assert.match(withSample.text, /^The app is not made yet: the patch was kept, but the definition of "tally" still does not pass its checks/);
  assert.deepEqual(keptRecord(c.folder, 'tally')['sample'], { counts: [1, 2] });
  assert.equal(keptRecord(c.folder, 'tally')['changes'], 1);
  await c.call('change_app', { name: 'tally', patch: [], sample: null, intent: 'No sample' });
  assert.equal(keptRecord(c.folder, 'tally')['sample'], undefined);
  // The patch [] with no sample checks the definition again as it is, and changes nothing.
  const again = await c.call('change_app', { name: 'tally', patch: [], intent: 'Check again' });
  assert.match(again.text, /^The app is not made yet: the definition of "tally", checked again as it is, still does not pass its checks, so it stays unfinished:/);
  assert.equal(keptRecord(c.folder, 'tally')['changes'], 2);
});

test('create_app again under the name replaces the unfinished definition whether it fails or passes; under the name of a made app it is refused as before', async (t) => {
  const c = await connected(t);
  await c.call('create_app', { name: 'tally', definition: twoWrong(), intent: 'Count presses' });
  await c.call('change_app', { name: 'tally', patch: MEND_CONFIRM, intent: 'Take out the confirm' });
  // Failing again: kept in its place, as given now.
  const other = twoWrong({ meta: { name: 'Tally', description: 'Counts.' } });
  const again = await c.call('create_app', { name: 'tally', definition: other, intent: 'Count again' });
  assert.equal(again.isError, true);
  assert.equal(again.text.split('\n')[0], KEPT_HEAD);
  const kept = keptRecord(c.folder, 'tally');
  assert.deepEqual(kept['definition'], other);
  assert.equal(kept['intent'], 'Count again');
  assert.equal(kept['changes'], 0);
  // Passing: made, and the unfinished copy is gone.
  const made = await c.call('create_app', { name: 'tally', definition: counter(), intent: 'Count at last' });
  assert.equal(made.isError, false, made.text);
  assert.match(made.text, /^Created "tally": Counter, version 1\.0\.0\./);
  assert.ok(!existsSync(keptFile(c.folder, 'tally')));
  assert.equal(readHistoryFile(c.folder, 'tally').entries[0]!.intent, 'Count at last');
  // The name of a made app: refused as before, and nothing is kept.
  const taken = await c.call('create_app', { name: 'tally', definition: twoWrong(), intent: 'Over it' });
  assert.deepEqual(taken, { isError: true, text: 'An app named "tally" exists already. Change it with change_app, or choose another name.' });
  assert.ok(!existsSync(keptFile(c.folder, 'tally')));
});

test('every other tool given the name of an unfinished definition answers in one shared sentence; read_app reads it; list_apps lists it apart from the apps', async (t) => {
  const c = await connected(t);
  await c.call('create_app', { name: 'counter', definition: counter(), intent: 'Count' });
  await c.call('create_app', { name: 'tally', definition: twoWrong(), intent: 'Count presses' });
  const shared = unfinishedWords('tally');
  assert.equal(shared, '"tally" is not an app yet but a definition kept unfinished, since it did not pass the checks of create_app: change_app mends it with a patch, and read_app shows it with what is still wrong.');
  const calls: [string, Record<string, unknown>][] = [
    ['look_at_app', { name: 'tally' }],
    ['open_app', { name: 'tally' }],
    ['undo_change', { name: 'tally' }],
    ['read_use_report', { name: 'tally' }],
    ['unpack_app', { name: 'tally' }],
    ['add_asset', { name: 'tally', asset: 'logo', data: Buffer.from('x').toString('base64') }],
  ];
  for (const [tool, args] of calls) {
    const r = await c.call(tool, args);
    assert.deepEqual(r, { isError: true, text: shared }, tool);
  }
  // A file someone else wrote never takes the name.
  const file = join(c.root, 'tally.oad.json');
  writeFileSync(file, JSON.stringify(counter()));
  const imported = await c.call('import_app', { path: file, intent: 'Open the file' });
  assert.deepEqual(imported, { isError: true, text: 'Something named "tally" is in the drafts folder already, and import_app never replaces it. Call import_app again with another name.' });
  assert.ok(existsSync(keptFile(c.folder, 'tally')));

  // read_app: what is still wrong first, then the definition as an app's is read, whole or at a pointer.
  const whole = await c.call('read_app', { name: 'tally' });
  assert.equal(whole.isError, false);
  const lines = whole.text.split('\n');
  assert.match(lines[0]!, /^"tally" is not an app yet: it is a definition create_app kept unfinished, since it did not pass its checks, and nothing of it runs\. Kept \S+, no change since\.$/);
  assert.equal(lines[1], 'What its last check found (2 diagnostics):');
  assert.match(lines[2]!, /^- schema\.invalid at \/actions\/add\/confirm: /);
  assert.match(lines[3]!, /^- expression\.syntax at /);
  assert.equal(lines[4], 'Mend it with change_app on "tally": when a change passes the checks, the app is made.');
  assert.equal(lines[5], '');
  assert.equal(lines[6], '"tally", version 1.0.0, unfinished:');
  assert.deepEqual(JSON.parse(lines.slice(7).join('\n')), twoWrong());
  const at = await c.call('read_app', { name: 'tally', pointer: '/actions/add/confirm', languages: 'all' });
  assert.match(at.text, /\n"tally", version 1\.0\.0, unfinished, at \/actions\/add\/confirm:\n"yes please"$/);
  const nowhere = await c.call('read_app', { name: 'tally', pointer: '/nowhere' });
  assert.equal(nowhere.isError, true);
  assert.match(nowhere.text, /^read_app: there is no value at \/nowhere in "tally"/);

  // list_apps: the app, then the unfinished definition apart, for a client that reads addresses.
  const list = await c.call('list_apps');
  assert.deepEqual(list.text.split('\n'), [
    'counter: "Counter", version 1.0.0, running',
    '',
    'Unfinished definitions, not apps yet (create_app keeps at most 5 that did not pass its checks): change_app mends one, and read_app shows it with what is still wrong.',
    'tally: "Counter", version 1.0.0, unfinished, 2 diagnostics remain',
  ]);
  // No tool says there is no app of that name.
  for (const r of [whole, list]) assert.doesNotMatch(r.text, /There is no app named/);
});

test('the record of calls says, in one short field, that create_app kept a definition and that change_app made the app, and holds nothing of the app', async (t) => {
  const c = await connected(t, { recordCalls: true });
  const MARKER = 'private-words-7c1e';
  await c.call('create_app', { name: 'tally', definition: twoWrong({ meta: { name: MARKER, description: MARKER } }), intent: MARKER });
  await c.call('change_app', { name: 'tally', patch: MEND_CONFIRM, intent: MARKER });
  await c.call('change_app', { name: 'tally', patch: MEND_BRACKET, intent: MARKER });
  await c.call('create_app', { name: 'other', definition: counter(), intent: MARKER });
  await c.served.close();
  const text = readFileSync(join(c.folder, CALLS_FILE), 'utf8');
  assert.doesNotMatch(text, new RegExp(MARKER));
  const calls = text.trim().split('\n').slice(1).map((l) => JSON.parse(l) as Record<string, unknown>).map(({ tool, ok, refused, unfinished }) => ({ tool, ok, refused, unfinished }));
  assert.deepEqual(calls, [
    { tool: 'create_app', ok: false, refused: 'checks', unfinished: 'kept' },
    { tool: 'change_app', ok: false, refused: 'checks', unfinished: 'kept' },
    { tool: 'change_app', ok: true, refused: undefined, unfinished: 'made' },
    { tool: 'create_app', ok: true, refused: undefined, unfinished: undefined },
  ]);
});

test('for a client that is shown apps in the chat: a definition kept carries no app, and the mend that makes it carries the app as create_app does', async (t) => {
  const html = '<!doctype html><title>stand-in</title><p>the screen</p>';
  const builder: ScreenBuilder = async () => ({ html, hash: `sha256-${createHash('sha256').update(html).digest('base64url')}` });
  const c = await connectedWith(t, DRAWS_SCREENS, { screenBuilder: builder });
  type Raw = { content: { text: string }[]; isError?: boolean; structuredContent?: Record<string, unknown> };
  const call = async (name: string, args: Record<string, unknown>): Promise<Raw> => (await c.client.callTool({ name, arguments: args })) as Raw;
  const kept = await call('create_app', { name: 'tally', definition: twoWrong(), intent: 'Count presses' });
  assert.equal(kept.isError, true);
  assert.equal(kept.structuredContent, undefined);
  assert.equal(kept.content[0]!.text.split('\n')[0], KEPT_HEAD);
  const first = await call('change_app', { name: 'tally', patch: MEND_CONFIRM, intent: 'Take out the confirm' });
  assert.equal(first.isError, true);
  assert.equal(first.structuredContent, undefined);
  const made = await call('change_app', { name: 'tally', patch: MEND_BRACKET, intent: 'Close the bracket' });
  assert.equal(made.isError, undefined, made.content[0]?.text);
  assert.ok(isScreenData(made.structuredContent));
  const twin = await call('create_app', { name: 'twin', definition: counter(), intent: 'Count presses' });
  assert.ok(isScreenData(twin.structuredContent));
  assert.equal(made.content.map((x) => x.text).join('\n').split('"tally"').join('"<name>"'), twin.content.map((x) => x.text).join('\n').split('"twin"').join('"<name>"'));
  assert.deepEqual(Object.keys(made.structuredContent).sort(), Object.keys(twin.structuredContent!).sort());
});
