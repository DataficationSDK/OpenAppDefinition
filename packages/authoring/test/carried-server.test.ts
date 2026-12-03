/**
 * The tools with a file that carries copies of the apps it includes:
 * import_app keeps it as the one file it is and says what it carries,
 * read_app leaves the copies out and names them, change_app never changes
 * them, and unpack_app takes the draft apart, all or nothing, never over
 * other content.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { digest, digestBytesSync, encodeBase64 } from '@openappdefinition/core';
import { connected } from './server-helpers.ts';
import { png } from './assets-fixtures.ts';
import { day, link, tally } from './drafts-parts-fixtures.ts';
import { draftNameOf } from '../src/drafts-unpack.ts';

type App = Record<string, unknown>;

function labelled(label: string, version = '1.0.0', id = 'com.example.tally'): App {
  const t = tally(version, id) as { surfaces: { visual: { views: { summary: { body: { children: Record<string, unknown>[] } } } } } } & App;
  const children = t.surfaces.visual.views.summary.body.children;
  children[1] = { ...children[1], props: { label } };
  return t;
}

function put(folder: string, name: string, definition: unknown): void {
  mkdirSync(join(folder, name), { recursive: true });
  writeFileSync(join(folder, name, 'app.oad.json'), JSON.stringify(definition, null, 2));
}

function fileOf(dir: string, name: string, definition: unknown): string {
  const path = join(dir, `${name}.oad.json`);
  writeFileSync(path, JSON.stringify(definition, null, 2));
  return path;
}

function onDisk(folder: string, name: string): App {
  return JSON.parse(readFileSync(join(folder, name, 'app.oad.json'), 'utf8')) as App;
}

/** Every file below `folder`, kept pictures included, with its text: what a step that changes nothing leaves as it was. */
function everything(folder: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) {
      const path = join(entry.parentPath, entry.name);
      out[path.slice(folder.length + 1)] = readFileSync(path, 'latin1');
    }
  }
  return out;
}

const BADGE = png(5, 5, [40, 90, 160]);

/** A link with a picture: the entry names its digest, and `data` holds its bytes unless `withData` is false. */
function badged(id: string, includedId?: string, withData = true): App {
  const l = link(id, includedId) as App & { surfaces: { visual: { views: { card: { body: { children: unknown[] } } } } } };
  l.surfaces.visual.views.card.body.children.push({ control: 'core:image', props: { source: 'asset:badge', alt: 'Badge' } });
  return { ...l, assets: { badge: { type: 'image/png', digest: digestBytesSync(BADGE), ...(withData ? { data: encodeBase64(BADGE) } : {}) } } };
}

test('import_app keeps a file with copies as the one file it is and says what it carries; with a draft of that id in the folder it says the copy is the one in use; read_app leaves the copies out', async (t) => {
  const c = await connected(t, { screen: false });
  put(c.folder, 'tally', labelled('Add one (draft)', '1.5.0'));
  const path = fileOf(c.root, 'trip-planner', { ...day(), meta: { name: 'Trip planner', description: 'A trip.' }, included: [labelled('Add one (carried)')] });
  const imported = await c.call('import_app', { path, intent: 'Open the trip planner my colleague sent.' });
  assert.equal(imported.isError, false, imported.text.slice(0, 600));
  const lines = imported.text.split('\n');
  const at = lines.indexOf('The file of "trip-planner" carries 1 app it includes (Tally (com.example.tally 1.0.0)). They came with the file, whatever their ids claim, and are used as they came. To change one of them, take the draft apart first with unpack_app.');
  assert.ok(at > 0, imported.text.slice(0, 800));
  assert.equal(lines[at], 'The file of "trip-planner" carries 1 app it includes (Tally (com.example.tally 1.0.0)). They came with the file, whatever their ids claim, and are used as they came. To change one of them, take the draft apart first with unpack_app.');
  assert.equal(lines[at + 1], 'In "trip-planner" the copy of Tally (com.example.tally 1.0.0) is used, not the draft "tally" (1.5.0): a copy the file carries answers before any draft. To use the draft instead, take "trip-planner" apart with unpack_app.');
  assert.equal(imported.text.split('copy the file carries answers before any draft').length, 2, 'the shadow is said once');
  // Kept as the one file: the copy is in it, and no draft was made of it.
  assert.equal((onDisk(c.folder, 'trip-planner')['included'] as App[]).length, 1);
  assert.deepEqual(readdirSync(c.folder).filter((n) => !n.startsWith('.')).sort(), ['tally', 'trip-planner']);

  const read = await c.call('read_app', { name: 'trip-planner' });
  assert.equal(read.isError, false);
  assert.doesNotMatch(read.text, /"included"/);
  assert.doesNotMatch(read.text, /Add one \(carried\)/);
  assert.match(read.text, /\nThe file of "trip-planner" carries 1 app it includes \(Tally \(com\.example\.tally 1\.0\.0\)\)\./);
  assert.match(read.text, /\nIn "trip-planner" the copy of Tally/);
  const pointed = await c.call('read_app', { name: 'trip-planner', pointer: '/included/0' });
  assert.equal(pointed.isError, true);
  assert.match(pointed.text, /^read_app: included holds the copies of other apps that came with the file of "trip-planner", and they are not printed\. The file of "trip-planner" carries 1 app/);
  const looked = await c.call('look_at_app', { name: 'trip-planner' });
  assert.match(looked.text, /\n\nIn "trip-planner" the copy of Tally \(com\.example\.tally 1\.0\.0\) is used, not the draft "tally" \(1\.5\.0\)/);

  // An agent writes no copies: create_app refuses included.
  const made = await c.call('create_app', { name: 'mine', definition: { ...day(), included: [tally()] }, intent: 'x' });
  assert.equal(made.isError, true);
  assert.equal(made.text, 'The definition has included, copies of other apps carried in its file, so nothing was made. Copies come only with a file someone hands over, through import_app. To include an app in an app, make it a draft of its own and name it under uses.definitions.');
});

test('change_app never changes included: a patch that addresses it is refused; a change keeps the copies as they came, records none in the history, and says when nothing reaches a copy any more', async (t) => {
  const c = await connected(t, { screen: false });
  const top = { ...link('com.example.top', 'com.example.inner'), included: [link('com.example.inner')] };
  const path = fileOf(c.root, 'top', top);
  assert.equal((await c.call('import_app', { path, intent: 'x' })).isError, false);
  const copies = onDisk(c.folder, 'top')['included'];
  for (const patch of [[{ op: 'replace', path: '/included/0/version', value: '9.9.9' }], [{ op: 'remove', path: '/included' }], [{ op: 'copy', from: '/included/0', path: '/meta/x' }], [{ op: 'replace', path: '', value: { ...top, version: '1.0.1' } }]]) {
    const r = await c.call('change_app', { name: 'top', patch, intent: 'x' });
    assert.equal(r.isError, true, JSON.stringify(patch));
    assert.equal(r.text, "The patch addresses included, the copies of other apps this app's file carries, so nothing was written. They came with the file and are used as they came: a change never edits them, and a change of the app keeps them as they are. To change one, take the draft apart first with unpack_app, then change the draft it becomes; Download writes the one file with its copies again.");
  }
  const changed = await c.call('change_app', { name: 'top', patch: [{ op: 'replace', path: '/meta/description', value: 'The top of a chain.' }], intent: 'Say what it is.' });
  assert.equal(changed.isError, false, changed.text.slice(0, 400));
  assert.deepEqual(onDisk(c.folder, 'top')['included'], copies);
  const history = readFileSync(join(c.folder, 'top', 'app.oad.history.json'), 'utf8');
  assert.doesNotMatch(history, /"included"/);

  // A change that takes the part out: the copy stays, and the answer says nothing reaches it now.
  const out = await c.call('change_app', { name: 'top', patch: [{ op: 'remove', path: '/surfaces/visual/views/card/body/children/1' }, { op: 'remove', path: '/parts' }, { op: 'remove', path: '/uses/definitions' }, { op: 'replace', path: '/exports', value: { state: ['n'], views: ['card'] } }], intent: 'Show only the number.' });
  assert.equal(out.isError, false, out.text.slice(0, 600));
  assert.match(out.text, /\n\nAfter this change nothing reaches the copy of inner \(com\.example\.inner 1\.0\.0\) now and uses\.definitions\.next is no longer answered by a copy the file carries\. The copies stay in the file as they came; Download writes the list again from what the app reaches\./);
  assert.deepEqual(onDisk(c.folder, 'top')['included'], copies);
  const undone = await c.call('undo_change', { name: 'top' });
  assert.equal(undone.isError, false, undone.text.slice(0, 400));
  assert.deepEqual(onDisk(c.folder, 'top')['included'], copies, 'taking a change back puts the copies back as they came');
});

test('unpack_app: each copy becomes a draft, an equal draft is reused, a different one refuses the step until keepExisting, other drafts that would use a new draft are listed until confirm; nothing changes on a refusal', async (t) => {
  const c = await connected(t, { screen: false });
  const planner = { ...day(), meta: { name: 'Trip planner', description: 'A trip.' }, included: [labelled('Add one (carried)'), link('com.example.unused')] };
  assert.equal((await c.call('import_app', { path: fileOf(c.root, 'trip', planner), name: 'trip', intent: 'x' })).isError, false);
  const before = readFileSync(join(c.folder, 'trip', 'app.oad.json'), 'utf8');
  const digestBefore = await digest(onDisk(c.folder, 'trip'));

  // A draft with the copy's id and version, and other content: refused, nothing changed.
  put(c.folder, 'counter', labelled('Add one (mine)'));
  const refused = await c.call('unpack_app', { name: 'trip' });
  assert.equal(refused.isError, true);
  assert.equal(refused.text, 'Nothing was changed: the file carries Tally (com.example.tally 1.0.0), and the draft "counter" is that id and version too, with other content. Ask the person which to keep: unpack_app with keepExisting: true keeps the drafts that are there and drops those copies, and "trip" then runs with the drafts.');
  assert.equal(readFileSync(join(c.folder, 'trip', 'app.oad.json'), 'utf8'), before);
  assert.deepEqual(readdirSync(c.folder).filter((n) => !n.startsWith('.')).sort(), ['counter', 'trip']);

  // keepExisting: the copy is dropped and the folder's draft is used.
  const kept = await c.call('unpack_app', { name: 'trip', keepExisting: true });
  assert.equal(kept.isError, false, kept.text);
  assert.equal(kept.text, 'Took "trip" apart: unused (com.example.unused 1.0.0) is now the draft "unused".\nThe copy of Tally (com.example.tally 1.0.0) was dropped: "trip" now runs with the draft "counter" that was there.\n"trip" now uses the draft "counter" (1.0.0) for uses.definitions.tallyApp, not the copy of 1.0.0 its file carried.\n"trip" keeps its definition and history, and finds the apps it includes among the drafts now: change them there. Download writes the one file with copies again.');
  assert.equal(Object.hasOwn(onDisk(c.folder, 'trip'), 'included'), false);
  assert.equal(await digest(onDisk(c.folder, 'trip')), digestBefore, 'the same definition');
  assert.equal((onDisk(c.folder, 'unused')['id']), 'com.example.unused');
  assert.match(readFileSync(join(c.folder, 'unused', 'app.oad.history.json'), 'utf8'), /Taken out of the file of \\"trip\\", which carried it\./);
  const twice = await c.call('unpack_app', { name: 'trip' });
  assert.equal(twice.text, '"trip" carries no copies of other apps in its file, so there is nothing to take apart, and nothing was changed.');
});

test('unpack_app into a folder with an equal draft reuses it; with a draft that would use a new draft it lists it and goes on only with confirm', async (t) => {
  const c = await connected(t, { screen: false });
  const copy = labelled('Add one (carried)', '1.2.0');
  put(c.folder, 'same', link('com.example.inner'));
  put(c.folder, 'old-tally', labelled('Add one (old)', '1.1.0'));
  put(c.folder, 'home', day('^1.0.0', { id: 'com.example.home' }));
  const top = { ...day('^1.2.0'), included: [copy, link('com.example.inner')] };
  (top as unknown as { uses: { definitions: Record<string, unknown> } }).uses.definitions['innerApp'] = { id: 'com.example.inner', version: '^1.0.0' };
  assert.equal((await c.call('import_app', { path: fileOf(c.root, 'top', top), intent: 'x' })).isError, false);
  const before = readFileSync(join(c.folder, 'top', 'app.oad.json'), 'utf8');
  const listed = await c.call('unpack_app', { name: 'top' });
  assert.equal(listed.isError, true);
  assert.equal(listed.text, 'Nothing was changed: taking "top" apart would change what other drafts use. "home" would use the new draft "tally" (Tally (com.example.tally 1.2.0)) for uses.definitions.tallyApp instead of the draft "old-tally" (1.1.0). Ask the person; when they agree, call unpack_app again with confirm: true.');
  assert.equal(readFileSync(join(c.folder, 'top', 'app.oad.json'), 'utf8'), before);
  assert.equal(existsSync(join(c.folder, 'tally')), false);
  const done = await c.call('unpack_app', { name: 'top', confirm: true });
  assert.equal(done.isError, false, done.text);
  assert.equal(done.text.split('\n').slice(0, 2).join('\n'), 'Took "top" apart: Tally (com.example.tally 1.2.0) is now the draft "tally".\nThe draft "same" already held inner (com.example.inner 1.0.0) as it came, so it is used.');
  assert.equal((await c.call('look_at_app', { name: 'top' })).isError, false);
});

test('unpack_app with a hostile file: a copy whose id is a path refuses the step as one that is not a draft; ids that make no name of their own make drafts named inside the folder; ten thousand copies are refused at once', async (t) => {
  const c = await connected(t, { screen: false });
  const ids = ['com.example.x/../../../escape', '.hidden', `com.example.${'a'.repeat(288)}`];
  const top = link('com.example.top') as App & { uses: { definitions?: Record<string, unknown> }; parts?: Record<string, unknown> };
  top.uses.definitions = {};
  top.parts = {};
  ids.forEach((id, i) => {
    top.uses.definitions![`p${i}`] = { id, version: '^1.0.0' };
  });
  const hostile = { ...top, included: ids.map((id) => link(id)) };
  // The ids are the file's claim: the checks of the format may refuse them, and nothing is made then.
  const imported = await c.call('import_app', { path: fileOf(c.root, 'hostile', hostile), intent: 'x' });
  t.diagnostic(`the hostile file at import: ${imported.text.split('\n')[0]!.slice(0, 300)}`);
  if (!imported.isError) {
    const done = await c.call('unpack_app', { name: 'hostile' });
    t.diagnostic(`the hostile draft taken apart: ${done.text.split('\n')[0]!.slice(0, 400)}; folder: ${readdirSync(c.folder).join(', ')}`);
    for (const n of readdirSync(c.folder)) assert.match(n, /^(\.[a-z0-9.-]+|[a-z][a-z0-9-]{0,39})$/, n);
    assert.equal(existsSync(join(c.root, 'escape')), false);
    assert.equal(done.isError, false, done.text);
  }
  // Written into the folder by hand, past the checks: a copy that would not pass the checks of a draft refuses the step, and nothing is made.
  put(c.folder, 'hostile', hostile);
  const beforeHostile = readdirSync(c.folder).sort();
  const refused = await c.call('unpack_app', { name: 'hostile' });
  assert.equal(refused.isError, true);
  assert.equal(refused.text, 'Nothing was changed: the copy of /escape (com.example.x/../../../escape 1.0.0) that the file of "hostile" carries does not pass the checks of a draft of its own, so it cannot become the draft "escape"; its first problem is schema.invalid at /id: must be a valid reverse-DNS identifier (pattern ^[a-z0-9-]+(?:\\.[a-z0-9-]+)+$). The copies came with the file as they are, and the person can fix the file by hand.');
  assert.deepEqual(readdirSync(c.folder).sort(), beforeHostile);
  // The names are made inside the folder all the same, whatever the id.
  assert.equal(draftNameOf('com.example.x/../../../escape', 40), 'escape');
  assert.equal(draftNameOf('.hidden', 40), 'hidden');
  assert.equal(draftNameOf('com.example.42', 40), 'com-example-42');
  // Ids that pass the checks but make no name of their own (digits first, 60 letters): each draft is named inside the folder.
  const odd = ['com.example.9-lives', `com.example.${'a'.repeat(60)}`];
  const top2 = link('com.example.top2') as App & { uses: { definitions?: Record<string, unknown> }; parts?: Record<string, unknown> };
  top2.uses.definitions = {};
  odd.forEach((id, i) => {
    top2.uses.definitions![`p${i}`] = { id, version: '^1.0.0' };
  });
  put(c.folder, 'odd', { ...top2, included: odd.map((id) => link(id)) });
  const done = await c.call('unpack_app', { name: 'odd' });
  assert.equal(done.isError, false, done.text);
  assert.match(done.text, /is now the draft "lives"/);
  assert.match(done.text, new RegExp(`is now the draft "${'a'.repeat(40)}"`));
  assert.equal(existsSync(join(c.root, 'escape')), false);
  for (const n of readdirSync(c.folder)) assert.match(n, /^(\.[a-z0-9.-]+|[a-z][a-z0-9-]{0,39})$/, n);

  // Ten thousand copies: refused before any is looked at, in bounded time.
  const many = { ...link('com.example.many'), included: Array.from({ length: 10_000 }, (_, i) => link(`com.example.c${i}`)) };
  put(c.folder, 'many', many);
  const at = Date.now();
  const r = await c.call('unpack_app', { name: 'many' });
  t.diagnostic(`ten thousand copies (${Date.now() - at} ms): ${r.text.slice(0, 300)}`);
  assert.ok(Date.now() - at < 20_000, `${Date.now() - at} ms`);
  assert.equal(r.isError, true);
  assert.match(r.text, /^The file of "many" carries 10000 apps and 0 design systems, more than the 16 apps and 17 design systems a draft takes \(the setting maxIncluded is 16, and oad author --max-included raises it\), so nothing was changed\.$|is .* as compact JSON|could not be read/);
  assert.deepEqual(readdirSync(c.folder).filter((n) => n.startsWith('c')), []);
});

test('unpack_app with a draft of the copy\'s digest that is without a picture the copy holds: the draft is used and holds the picture from then on, and the answer says so', async (t) => {
  const c = await connected(t, { screen: false });
  // Written by hand, so that the tools keep none of the pictures yet.
  put(c.folder, 'same', badged('com.example.inner', undefined, false));
  put(c.folder, 'top', { ...link('com.example.top', 'com.example.inner'), included: [badged('com.example.inner')] });
  assert.equal(await digest(onDisk(c.folder, 'same')), await digest(badged('com.example.inner')), 'the same digest: the data of a picture is outside it');
  const kept = createHash('sha256').update(BADGE).digest('hex');
  assert.equal(readdirSync(c.folder).includes('.pictures') && readdirSync(join(c.folder, '.pictures')).length > 0, false, 'no picture is kept yet');
  const done = await c.call('unpack_app', { name: 'top' });
  assert.equal(done.isError, false, done.text);
  assert.equal(done.text, 'Took "top" apart.\nThe draft "same" already held inner (com.example.inner 1.0.0) as it came, so it is used; the picture of the asset "badge", which it was without, was added from the copy.\n"top" keeps its definition and history, and finds the apps it includes among the drafts now: change them there. Download writes the one file with copies again.');
  assert.equal(Object.hasOwn(onDisk(c.folder, 'top'), 'included'), false);
  assert.deepEqual(readdirSync(join(c.folder, '.pictures')), [kept], 'the tools keep the picture the draft names');
  // The draft holds it: the next change of the draft writes it into its own file, and the app opens with it.
  const changed = await c.call('change_app', { name: 'same', patch: [{ op: 'replace', path: '/meta/description', value: 'The inner link.' }], intent: 'Say what it is.' });
  assert.equal(changed.isError, false, changed.text.slice(0, 400));
  assert.equal((onDisk(c.folder, 'same')['assets'] as { badge: { data?: string } }).badge.data, encodeBase64(BADGE));
  assert.equal((await c.call('look_at_app', { name: 'top' })).isError, false);
});

test('unpack_app with a draft of the copy\'s digest whose file carries copies of its own: refused in words that say what differs, nothing changed; keepExisting drops the copy and says what the app now runs with', async (t) => {
  const c = await connected(t, { screen: false });
  // The draft is the copy's definition, and its own file carries the app it includes.
  put(c.folder, 'same', { ...link('com.example.inner', 'com.example.leaf'), included: [link('com.example.leaf')] });
  put(c.folder, 'top', { ...link('com.example.top', 'com.example.inner'), included: [link('com.example.inner', 'com.example.leaf'), link('com.example.leaf')] });
  assert.equal(await digest(onDisk(c.folder, 'same')), await digest(link('com.example.inner', 'com.example.leaf')), 'the same digest: included is outside it');
  const before = everything(c.folder);
  const refused = await c.call('unpack_app', { name: 'top' });
  assert.equal(refused.isError, true);
  assert.equal(refused.text, 'Nothing was changed: the file carries inner (com.example.inner 1.0.0), and the draft "same" is that id and version too, with the same digest as the copy, but its file carries copies of its own and it answers its references from them, not from the copies the file of "top" carries. Ask the person which to keep: unpack_app with keepExisting: true keeps the drafts that are there and drops those copies, and "top" then runs with the drafts.');
  assert.deepEqual(everything(c.folder), before, 'nothing in the folder changed');

  const kept = await c.call('unpack_app', { name: 'top', keepExisting: true });
  assert.equal(kept.isError, false, kept.text);
  assert.equal(kept.text, 'Took "top" apart: leaf (com.example.leaf 1.0.0) is now the draft "leaf".\nThe copy of inner (com.example.inner 1.0.0) was dropped: "top" now runs with the draft "same" that was there, which has the copy\'s digest and answers its references from the copies its own file carries.\n"top" now uses the draft "same" (1.0.0) for uses.definitions.next, not the copy of 1.0.0 its file carried.\n"top" keeps its definition and history, and finds the apps it includes among the drafts now: change them there. Download writes the one file with copies again.');
  assert.equal(Object.hasOwn(onDisk(c.folder, 'top'), 'included'), false);
  assert.equal((onDisk(c.folder, 'same')['included'] as unknown[]).length, 1, 'the draft that was there is kept as it was');
});

test('unpack_app with a copy that does not pass the checks of a draft of its own: refused, naming the copy and its first problem, and nothing changed', async (t) => {
  const c = await connected(t, { screen: false });
  // A file written into the folder by hand, past the checks, can carry a copy that is not a whole app.
  const broken = link('com.example.broken') as App & { surfaces: { visual: { views: { card: { body: { children: unknown[] } } } } } };
  broken.surfaces.visual.views.card.body.children.push({ control: 'core:nothing-like-this' });
  put(c.folder, 'top', { ...link('com.example.top', 'com.example.inner'), included: [link('com.example.inner'), broken] });
  const before = everything(c.folder);
  const refused = await c.call('unpack_app', { name: 'top' });
  assert.equal(refused.isError, true);
  assert.equal(refused.text, 'Nothing was changed: the copy of broken (com.example.broken 1.0.0) that the file of "top" carries does not pass the checks of a draft of its own, so it cannot become the draft "broken"; its first problem is schema.invalid at /surfaces/visual/views/card/body/children/1/control: must be a valid contract reference. The copies came with the file as they are, and the person can fix the file by hand.');
  assert.deepEqual(everything(c.folder), before, 'nothing in the folder changed, and no new draft was left behind');
});
