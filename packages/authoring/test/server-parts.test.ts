/**
 * An app that includes another app of the same drafts folder, through the
 * tools: found by its id and version wherever a draft is used (created,
 * imported, looked at, opened, changed with its change worked out, taken
 * back, and carried to the page), two levels deep too; always used as it is
 * now; and each way it cannot be used refused with one sentence that says
 * what to do. A `source` hint that leads outside the drafts folder is not
 * followed.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { digest } from '@openappdefinition/core';
import { MAX_INCLUDED_DEFINITIONS, loadSource } from '@openappdefinition/host';
import { MAX_INCLUDED_BYTES, MAX_INCLUDED_DRAFTS, MAX_PART_LEVELS } from '../src/drafts-parts.ts';
import { MAX_SCREEN_INCLUDED } from '../src/screen-server.ts';
import { DRAWS_SCREENS, connected, connectedWith, spyOnFiles } from './server-helpers.ts';
import { day, link, tally } from './drafts-parts-fixtures.ts';

type Result = { content: { type: string; text: string }[]; isError?: boolean; structuredContent?: Record<string, unknown> };

/** Writes a draft's definition straight into the drafts folder, as a person or another program may. */
function put(folder: string, name: string, definition: unknown): void {
  mkdirSync(join(folder, name), { recursive: true });
  writeFileSync(join(folder, name, 'app.oad.json'), JSON.stringify(definition, null, 2));
}

test('the bounds: 16 apps and one definition (2.5 MiB at the default limit) included in all by default, parts 8 levels deep, and as many included definitions in the screen\'s data and the host as an app may include', () => {
  assert.equal(MAX_INCLUDED_DRAFTS, 16);
  assert.equal(MAX_INCLUDED_BYTES, 2_621_440);
  assert.equal(MAX_PART_LEVELS, 8);
  assert.equal(MAX_SCREEN_INCLUDED, MAX_INCLUDED_DRAFTS);
  // The host's constant is the ceiling of the setting, not the most an app includes.
  assert.equal(MAX_INCLUDED_DEFINITIONS, 1024);
});

test('an app that includes a draft is created, looked at, opened, changed with its change worked out, taken back and imported, its part found by id whatever the part\'s name', async (t) => {
  const c = await connected(t);
  assert.equal((await c.call('create_app', { name: 'my-counter', definition: tally(), intent: 'A tally to include' })).isError, false);
  const made = await c.call('create_app', { name: 'day', definition: day(), intent: 'A day with the tally' });
  assert.equal(made.isError, false, made.text);
  assert.match(made.text, /"Drunk: 0"/);
  assert.match(made.text, /progressbar \(progress\) "Count" 0 of 2/);

  const looked = await c.call('look_at_app', { name: 'day', acts: [{ press: 'Drink' }, { press: 'Drink' }], show: 'last' });
  assert.equal(looked.isError, false, looked.text);
  assert.match(looked.text, /"Done: 2 glasses\."/, 'the part\'s event reached the parent\'s rule');
  assert.match(looked.text, /"Count" 2 of 2/);

  const opened = await c.call('open_app', { name: 'day' });
  assert.equal(opened.isError, false, opened.text);
  assert.match(opened.text, /runs at http/);

  const changed = await c.call('change_app', { name: 'day', patch: [{ op: 'replace', path: '/state/target/initial', value: 3 }], intent: 'Three glasses' });
  assert.equal(changed.isError, false, changed.text);
  assert.match(changed.text, /The change in plain words:/);
  assert.doesNotMatch(changed.text, /could not be compared/);

  const undone = await c.call('undo_change', { name: 'day' });
  assert.equal(undone.isError, false, undone.text);
  assert.match(undone.text, /is now at version/);

  // A definition someone else wrote, which includes an app the person has, opens as a new app.
  const file = join(c.root, 'from-a-friend.oad.json');
  writeFileSync(file, JSON.stringify(day('^1.0.0', { id: 'com.example.friends-day' })));
  const imported = await c.call('import_app', { path: file, intent: 'The day a friend sent' });
  assert.equal(imported.isError, false, imported.text);
  assert.match(imported.text, /"Drunk: 0"/);
});

test('parts two levels deep: each is found, drawn inside the one above, and carried to the page', async (t) => {
  const c = await connectedWith(t, DRAWS_SCREENS);
  for (const [name, def] of [['leaf', link('com.example.leaf')], ['middle', link('com.example.middle', 'com.example.leaf')]] as const) {
    const r = await c.call('create_app', { name, definition: def, intent: name });
    assert.equal(r.isError, false, r.text);
  }
  const top = (await c.client.callTool({ name: 'create_app', arguments: { name: 'top', definition: link('com.example.top', 'com.example.middle'), intent: 'top' } })) as Result;
  assert.notEqual(top.isError, true, top.content[0]?.text);
  const text = top.content[0]!.text;
  for (const id of ['com.example.top 1', 'com.example.middle 1', 'com.example.leaf 1']) assert.ok(text.includes(id), `${id} in:\n${text}`);
  const included = (top.structuredContent?.['included'] ?? []) as { id: string }[];
  assert.deepEqual(included.map((d) => d.id).sort(), ['com.example.leaf', 'com.example.middle']);
  const opened = (await c.client.callTool({ name: 'open_app', arguments: { name: 'top' } })) as Result;
  assert.notEqual(opened.isError, true, opened.content[0]?.text);
  assert.equal(((opened.structuredContent?.['included'] ?? []) as unknown[]).length, 2, 'the app that runs is the one the page is given');
  const looked = await c.call('look_at_app', { name: 'top' });
  assert.ok(looked.text.includes('com.example.leaf 1'), looked.text);
});

test('the app that includes a draft uses it as it is now: after the draft changes, opening and looking at the app show the change', async (t) => {
  const c = await connectedWith(t, DRAWS_SCREENS);
  await c.call('create_app', { name: 'tally', definition: tally(), intent: 'A tally' });
  await c.call('create_app', { name: 'day', definition: day(), intent: 'A day' });
  assert.equal((await c.call('open_app', { name: 'day' })).isError, false);
  const changed = await c.call('change_app', { name: 'tally', patch: [{ op: 'replace', path: '/surfaces/visual/views/summary/body/children/1/props/label', value: 'Add a glass' }], intent: 'Rename the button' });
  assert.equal(changed.isError, false, changed.text);
  const again = (await c.client.callTool({ name: 'open_app', arguments: { name: 'day' } })) as Result;
  assert.match(again.content[0]!.text, /started again as its files are now/);
  const carried = (again.structuredContent?.['included'] ?? []) as { version: string }[];
  assert.deepEqual(carried.map((d) => d.version), ['1.0.1'], 'the page gets the part as it is now');
  const looked = await c.call('look_at_app', { name: 'day' });
  assert.match(looked.text, /button \(button\) "Add a glass"/);
});

test('each way a part cannot be used is refused with one sentence that says what to do, and nothing is written', async (t) => {
  const c = await connected(t);
  await c.call('create_app', { name: 'tally', definition: tally(), intent: 'A tally' });
  await c.call('create_app', { name: 'tally-next', definition: tally('1.2.0'), intent: 'A later tally' });

  const missing = await c.call('create_app', { name: 'day-a', definition: day('^1.0.0', { id: 'com.example.day-a', tallyId: 'com.example.counter' }), intent: 'x' });
  assert.equal(missing.isError, true);
  assert.equal(missing.text, 'No app in the drafts has the id com.example.counter that uses.definitions.tallyApp names, so nothing was written: save that app as a draft first with create_app, or correct the id.');
  assert.equal(existsSync(join(c.folder, 'day-a')), false);

  const range = await c.call('create_app', { name: 'day-b', definition: day('^2.0.0', { id: 'com.example.day-b' }), intent: 'x' });
  assert.equal(range.text, 'The drafts hold com.example.tally only at version 1.0.0 and 1.2.0, and none fits the range ^2.0.0 that uses.definitions.tallyApp gives, so nothing was written: write a range that one of them fits, such as "^1.2.0", or change that app\'s version.');

  const pinned = await c.call('create_app', { name: 'day-c', definition: day('^1.0.0', { id: 'com.example.day-c', digest: await digest(tally()) }), intent: 'x' });
  assert.equal(pinned.text, 'The draft "tally-next" (com.example.tally 1.2.0) does not have the digest that uses.definitions.tallyApp pins, so nothing was written: leave digest out while both apps are drafts, since a digest is for a finished app that no longer changes.');

  // The highest version that fits is the one used, and its digest pins it.
  const fits = await c.call('create_app', { name: 'day-d', definition: day('^1.0.0', { id: 'com.example.day-d', digest: await digest(tally('1.2.0')) }), intent: 'x' });
  assert.equal(fits.isError, false, fits.text);

  const cycle = await c.call('change_app', { name: 'tally-next', patch: [{ op: 'add', path: '/uses/definitions', value: { dayApp: { id: 'com.example.day-d', version: '^1.0.0' } } }], intent: 'x' });
  assert.equal(cycle.text, 'The apps include each other in a cycle (com.example.tally -> com.example.day-d -> com.example.tally), at uses.definitions.tallyApp of the draft "day-d", so nothing was written: take one of these includes out, since an app cannot include itself or an app that includes it.');
  assert.match((await c.call('read_app', { name: 'tally-next', pointer: '/version' })).text, /"1\.2\.0"/);

  const plain = await c.call('create_app', { name: 'day-e', definition: day('^1.0.0', { id: 'com.example.day-e' }), intent: 'x' });
  assert.equal(plain.isError, false, plain.text);

  // Two drafts with the same id and version: the one meant is not known.
  await c.call('create_app', { name: 'tally-twin', definition: tally('1.2.0'), intent: 'The same again' });
  const twins = await c.call('open_app', { name: 'day-d' });
  assert.equal(twins.isError, true);
  assert.equal(twins.text, 'Two drafts, "tally-next" and "tally-twin", are both com.example.tally at version 1.2.0, and which one uses.definitions.tallyApp means is not known, so the app was not started: give one of them a higher version with change_app.');
  const look = await c.call('look_at_app', { name: 'day-d' });
  assert.match(look.text, /^Two drafts, "tally-next" and "tally-twin".*so it was not opened: give one of them a higher version with change_app\.$/);

  // An included draft that does not pass its checks, changed by hand: named with its first problem.
  const broken = tally('1.2.0') as { state: Record<string, Record<string, unknown>> };
  broken.state['count'] = { type: 'integer', derive: 'state.nope + 1', description: 'Broken.' };
  put(c.folder, 'tally-twin', { ...broken, version: '1.3.0' });
  const invalid = await c.call('look_at_app', { name: 'day-e' });
  assert.equal(invalid.isError, true);
  assert.match(invalid.text, /^The draft "tally-twin" \(com\.example\.tally 1\.3\.0\), which this app includes, does not pass its checks, so it was not opened: fix "tally-twin" with change_app first, then try again; its first problem is [a-zA-Z.]+ at \/[^,]+, and look_at_app on "tally-twin" lists every one\./);
});

test('parts nested more than 8 levels, more than 16 drafts, or more than a definition of them (1 MiB in drafts set to hold 1 MiB) are refused, each in one sentence', async (t) => {
  const c = await connected(t, { maxDefinitionBytes: 1024 * 1024 });
  // A chain of ten: the app at the top would include parts ten levels deep.
  for (let i = 1; i <= 10; i++) put(c.folder, `link-${i}`, link(`com.example.link${i}`, i === 10 ? undefined : `com.example.link${i + 1}`));
  const deep = await c.call('create_app', { name: 'deep', definition: link('com.example.deep', 'com.example.link1'), intent: 'x' });
  assert.equal(deep.isError, true);
  assert.match(deep.text, /^Parts nest more than 8 levels deep \(com\.example\.deep -> com\.example\.link1 -> .* -> com\.example\.link9\), at uses\.definitions\.next of the draft "link-8", so nothing was written: include the deepest of them in an app higher up instead, so that no chain of parts is longer than 8\.$/);

  // Seventeen parts of one app.
  const many = link('com.example.many') as { uses: { definitions?: Record<string, unknown> }; parts?: Record<string, unknown> };
  many.uses.definitions = {};
  many.parts = {};
  for (let i = 1; i <= 17; i++) {
    put(c.folder, `piece-${i}`, link(`com.example.piece${i}`));
    many.uses.definitions[`p${i}`] = { id: `com.example.piece${i}`, version: '^1.0.0' };
    many.parts[`p${i}`] = { definition: `p${i}` };
  }
  const tooMany = await c.call('create_app', { name: 'many', definition: many, intent: 'x' });
  assert.equal(tooMany.text, 'This app includes more than 16 apps in all, counting the parts of its parts and the copies its files carry (the setting maxIncluded is 16, and oad author --max-included raises it), so nothing was written: use fewer parts, or put what several of them do into one app.');

  // Two parts of 600 KB each.
  const big = (id: string): unknown => ({ ...(link(id) as object), meta: { name: 'Big', description: 'x'.repeat(600 * 1024) } });
  put(c.folder, 'big-1', big('com.example.big1'));
  put(c.folder, 'big-2', big('com.example.big2'));
  const large = link('com.example.large') as { uses: { definitions?: Record<string, unknown> }; parts?: Record<string, unknown> };
  large.uses.definitions = { a: { id: 'com.example.big1', version: '^1.0.0' }, b: { id: 'com.example.big2', version: '^1.0.0' } };
  large.parts = { a: { definition: 'a' }, b: { definition: 'b' } };
  const tooLarge = await c.call('create_app', { name: 'large', definition: large, intent: 'x' });
  assert.equal(tooLarge.text, 'The apps this app includes come to at least 1.2 MB of JSON in all, more than the 1 MB an app may include, so nothing was written: make them smaller, or use fewer parts.');
});

test('a source hint that leads outside the drafts folder is not followed: nothing there is read, and the part is looked for among the drafts alone', async (t) => {
  const c = await connected(t);
  const outside = join(c.root, 'outside');
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(outside, 'tally.oad.json'), JSON.stringify(tally()));
  const spy = spyOnFiles();
  let refused;
  try {
    refused = await c.call('create_app', { name: 'day', definition: day('^1.0.0', { source: '../../outside/tally.oad.json' }), intent: 'x' });
  } finally {
    spy.restore();
  }
  assert.equal(refused.isError, true);
  assert.match(refused.text, /^No app in the drafts has the id com\.example\.tally/);
  assert.deepEqual(spy.paths.filter((p) => p.includes('outside')), []);

  // With the part among the drafts, the hint changes nothing, and the host given the parts follows no hint either.
  const part = await c.call('create_app', { name: 'tally', definition: tally(), intent: 'A tally' });
  assert.equal(part.isError, false, part.text);
  const made = await c.call('create_app', { name: 'day', definition: day('^1.0.0', { source: '../../outside/tally.oad.json' }), intent: 'x' });
  assert.equal(made.isError, false, made.text);
  const loaded = await loadSource({ definition: join(c.folder, 'day', 'app.oad.json'), sample: false, confined: true, within: c.folder, data: join(c.root, 'data'), included: [tally()] });
  assert.deepEqual(loaded.warnings, []);
  assert.ok(loaded.linked.parts['glasses'] !== undefined);
});
