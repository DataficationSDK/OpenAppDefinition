/**
 * An app that names a design system of its own, as the tools tell the model
 * and the page: one found nowhere is said, in the result of the call that
 * created or changed the app, with its id and version, the default look it
 * is shown with and the two ways to give it its own; `open_app` says it in
 * one sentence; and the screen's data says whether the tools find it, so
 * that the page can tell what the browser's Download would put in the file.
 * One found in the catalogs folder beside the drafts, one the file carries,
 * one in a file directly in the draft's own folder (where the host finds it
 * too) and one of the format's own are said nowhere: the lines of a result
 * with a look follow that look's own warning.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeBase64 } from '@openappdefinition/core';
import { designNotFoundLines, designNotFoundSentence } from '../src/server-text.ts';
import { png } from './assets-fixtures.ts';
import { link } from './drafts-parts-fixtures.ts';
import { DRAWS_SCREENS, addressIn, connected, connectedWith } from './server-helpers.ts';

type App = Record<string, unknown>;

const EXAMPLES = fileURLToPath(new URL('../../../examples/catalogs/', import.meta.url));
const DESIGN_FILE = 'com.example.gridsketch.colours.oaddesign.json';
const LOST = { id: 'com.example.lost-look', version: '^1.0.0' };
const KEPT = { id: 'com.example.gridsketch.colours', version: '^1.0.0' };

function styledAs(app: App, design: unknown): App {
  return { ...app, uses: { ...(app['uses'] as object), design } };
}

const LOST_LINE = 'The app names the design system com.example.lost-look ^1.0.0 under uses.design, and these tools find it nowhere, so the app is shown with the default look. To give it its own look, carry that design system in the app\'s included list, or name in uses.design one that exists.';
const LOST_SENTENCE = 'It names the design system com.example.lost-look ^1.0.0, which these tools find nowhere, so it is shown with the default look.';

test('the words the model reads for a design system found nowhere', () => {
  assert.deepEqual(designNotFoundLines(LOST.id, LOST.version), [LOST_LINE]);
  assert.equal(designNotFoundSentence(LOST.id, LOST.version), LOST_SENTENCE);
  // An id or a range with characters a terminal would act on is cleaned, and a long one cut.
  const [odd] = designNotFoundLines(`com.example.\u001b[31mred${'x'.repeat(300)}`, '^1.0.0\n');
  assert.doesNotMatch(odd!, /\u001b|\n/u);
  assert.ok(odd!.length < LOST_LINE.length + 140);
});

test('create_app, change_app, undo_change and open_app tell the model of a design system found nowhere, beside the warning of the checks, until the app names one that exists', async (t) => {
  const c = await connected(t);
  const created = await c.call('create_app', { name: 'lost', definition: styledAs(link('com.example.lost'), LOST), intent: 'An app with a look of its own' });
  assert.equal(created.isError, false, created.text);
  assert.ok(created.text.includes(LOST_LINE), created.text);
  // The check's own warning says it too, as `oad validate` gives it.
  assert.match(created.text, /- uses\.designNotFound at \/uses\/design: design system com\.example\.lost-look \^1\.0\.0 was not found; the host default applies/u);
  assert.equal(created.text.split(LOST_LINE).length, 2, 'said once');

  const changed = await c.call('change_app', { name: 'lost', patch: [{ op: 'replace', path: '/meta/description', value: 'Still lost.' }], intent: 'Say it is lost' });
  assert.equal(changed.isError, false, changed.text);
  assert.ok(changed.text.includes(LOST_LINE), changed.text);

  const opened = await c.call('open_app', { name: 'lost' });
  assert.equal(opened.isError, false, opened.text);
  assert.ok(opened.text.includes(LOST_SENTENCE), opened.text);
  assert.equal(opened.text.includes(LOST_LINE), false, 'open_app says it in one sentence');

  // Naming the format's own design system: nothing is said any more, by the change or by open_app.
  const fixed = await c.call('change_app', { name: 'lost', patch: [{ op: 'replace', path: '/uses/design', value: { id: 'org.openappdefinition.design.default', version: '^0.2.0' } }], intent: 'Use the default look' });
  assert.equal(fixed.isError, false, fixed.text);
  assert.doesNotMatch(fixed.text, /find it nowhere|uses\.designNotFound/u, fixed.text);
  assert.doesNotMatch((await c.call('open_app', { name: 'lost' })).text, /find it nowhere/u);

  // Taking that change back names the lost design system again, and the result says so.
  const undone = await c.call('undo_change', { name: 'lost' });
  assert.equal(undone.isError, false, undone.text);
  assert.ok(undone.text.includes(LOST_LINE), undone.text);
});

test('a design system the tools find, in the catalogs folder beside the drafts or carried in the file, and one of the format\'s own, are said nowhere', async (t) => {
  const c = await connected(t);
  mkdirSync(join(c.folder, 'catalogs'), { recursive: true });
  copyFileSync(join(EXAMPLES, DESIGN_FILE), join(c.folder, 'catalogs', DESIGN_FILE));
  const design = JSON.parse(readFileSync(join(EXAMPLES, DESIGN_FILE), 'utf8')) as App;
  const apps: Record<string, App> = {
    kept: styledAs(link('com.example.kept'), KEPT),
    carried: { ...styledAs(link('com.example.carried'), { id: 'com.example.carried-look', version: '^1.0.0' }), included: [{ ...design, id: 'com.example.carried-look' }] },
    own: styledAs(link('com.example.own'), { id: 'org.openappdefinition.design.default', version: '^0.2.0' }),
    plain: link('com.example.plain'),
  };
  for (const [name, app] of Object.entries(apps)) {
    // Copies come only with a file someone hands over: the app that carries its design system is imported from one.
    const file = join(c.root, `${name}.oad.json`);
    writeFileSync(file, `${JSON.stringify(app, null, 2)}\n`);
    const created = name === 'carried' ? await c.call('import_app', { path: file, name, intent: 'An app from a file' }) : await c.call('create_app', { name, definition: app, intent: 'An app' });
    assert.equal(created.isError, false, `${name}: ${created.text}`);
    assert.doesNotMatch(created.text, /find it nowhere|uses\.designNotFound/u, `${name}: ${created.text}`);
    assert.doesNotMatch((await c.call('open_app', { name })).text, /find it nowhere/u, name);
  }
});

test('the screen\'s data says whether the tools find the design system the app names, and says nothing for an app that names none of its own', async (t) => {
  const c = await connectedWith(t, DRAWS_SCREENS);
  mkdirSync(join(c.folder, 'catalogs'), { recursive: true });
  copyFileSync(join(EXAMPLES, DESIGN_FILE), join(c.folder, 'catalogs', DESIGN_FILE));
  const apps: Record<string, [App, boolean | undefined]> = {
    lost: [styledAs(link('com.example.lost'), LOST), false],
    kept: [styledAs(link('com.example.kept'), KEPT), true],
    own: [styledAs(link('com.example.own'), { id: 'org.openappdefinition.design.default', version: '^0.2.0' }), undefined],
    plain: [link('com.example.plain'), undefined],
  };
  const data = async (tool: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const r = (await c.client.callTool({ name: tool, arguments: args })) as { structuredContent?: Record<string, unknown>; isError?: boolean };
    assert.notEqual(r.isError, true, tool);
    assert.equal(r.structuredContent?.['oadScreen'], 1, `${tool} carries the screen's data`);
    return r.structuredContent!;
  };
  for (const [name, [app, found]] of Object.entries(apps)) {
    for (const [tool, args] of [['create_app', { name, definition: app, intent: 'An app' }], ['open_app', { name }]] as const) {
      const sc = await data(tool, args);
      assert.ok(sc['definition'] !== undefined, `${name} ${tool}: the definition is carried`);
      if (found === undefined) assert.equal(Object.hasOwn(sc, 'designFound'), false, `${name} ${tool}`);
      else assert.equal(sc['designFound'], found, `${name} ${tool}`);
    }
  }
  // A change that gives the app a design system the tools find says so in its data.
  const changed = await data('change_app', { name: 'lost', patch: [{ op: 'replace', path: '/uses/design', value: KEPT }], intent: 'Use the kept look' });
  assert.equal(changed['designFound'], true);
});

const WARNING = /- uses\.designNotFound at \/uses\/design:/u;

test('a design system in a file directly in the draft\'s own folder: the look and the running app find it, so no result says it is found nowhere; the screen\'s data says it is found, and the browser\'s Download puts it in the file', async (t) => {
  const c = await connectedWith(t, DRAWS_SCREENS);
  const call = async (tool: string, args: Record<string, unknown>): Promise<{ text: string; data: Record<string, unknown> | undefined }> => {
    const r = (await c.client.callTool({ name: tool, arguments: args })) as { content: { text: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean };
    assert.notEqual(r.isError, true, `${tool}: ${r.content.map((x) => x.text).join(' ')}`);
    return { text: r.content.map((x) => x.text).join('\n'), data: r.structuredContent };
  };
  const beside = styledAs(link('com.example.beside'), KEPT);
  // Made before the file is there: the look warns, and the line follows it.
  const created = await call('create_app', { name: 'beside', definition: beside, intent: 'An app with a look of its own' });
  assert.match(created.text, WARNING);
  assert.ok(created.text.includes('The app names the design system com.example.gridsketch.colours ^1.0.0 under uses.design, and these tools find it nowhere'), created.text);
  assert.equal(created.data?.['designFound'], false);
  // The person puts the design system's file beside the app, under a name the host reads.
  copyFileSync(join(EXAMPLES, DESIGN_FILE), join(c.folder, 'beside', 'look.oaddesign.json'));
  const changed = await call('change_app', { name: 'beside', patch: [{ op: 'replace', path: '/meta/description', value: 'Beside.' }], intent: 'Say where its look is' });
  const added = await call('add_asset', { name: 'beside', asset: 'photo', data: encodeBase64(png(4, 3)), intent: 'Add a picture' });
  const undone = await call('undo_change', { name: 'beside' });
  for (const [tool, r] of [['change_app', changed], ['add_asset', added], ['undo_change', undone]] as const) {
    assert.doesNotMatch(r.text, WARNING, `${tool}: the look finds it`);
    assert.doesNotMatch(r.text, /find it nowhere/u, `${tool}: ${r.text}`);
    assert.equal(r.data?.['designFound'], true, tool);
  }
  // The look draws it in that design system's look.
  assert.match((await c.call('look_at_app', { name: 'beside' })).text, /^\s*design com\.example\.gridsketch\.colours 1\.0\.0$/mu);
  const opened = await call('open_app', { name: 'beside' });
  assert.doesNotMatch(opened.text, /find it nowhere/u, opened.text);
  assert.equal(opened.data?.['designFound'], true);
  // What the present advice leads to: the Download of the app's page in the browser gives a file that holds the design system.
  const res = await fetch(`${addressIn(opened.text)}download`);
  assert.equal(res.status, 200);
  const file = JSON.parse(await res.text()) as App;
  assert.deepEqual((file['included'] as App[]).map((d) => d['id']), ['com.example.gridsketch.colours']);
  // The file's name decides nothing: a design system kept under another of the names the host reads is found as well; one in a folder below is not, as the host reads no deeper.
  const other = await c.call('create_app', { name: 'deeper', definition: styledAs(link('com.example.deeper'), KEPT), intent: 'Another' });
  assert.match(other.text, WARNING);
  mkdirSync(join(c.folder, 'deeper', 'looks'), { recursive: true });
  copyFileSync(join(EXAMPLES, DESIGN_FILE), join(c.folder, 'deeper', 'looks', DESIGN_FILE));
  const below = await call('change_app', { name: 'deeper', patch: [{ op: 'replace', path: '/meta/description', value: 'Deeper.' }], intent: 'Change' });
  assert.match(below.text, WARNING);
  assert.ok(below.text.includes('The app names the design system com.example.gridsketch.colours ^1.0.0 under uses.design, and these tools find it nowhere'), below.text);
  assert.equal(below.data?.['designFound'], false);
  copyFileSync(join(EXAMPLES, DESIGN_FILE), join(c.folder, 'deeper', 'look.oad.json'));
  const atTop = await call('open_app', { name: 'deeper' });
  assert.doesNotMatch(atTop.text, /find it nowhere/u);
  assert.equal(atTop.data?.['designFound'], true);
  const deeperFile = JSON.parse(await (await fetch(`${addressIn(atTop.text)}download`)).text()) as App;
  assert.deepEqual((deeperFile['included'] as App[]).map((d) => d['id']), ['com.example.gridsketch.colours']);
  // A file whose name begins with a dot is not read, by the host or here.
  const hidden = await c.call('create_app', { name: 'hidden', definition: styledAs(link('com.example.hidden'), KEPT), intent: 'Hidden' });
  copyFileSync(join(EXAMPLES, DESIGN_FILE), join(c.folder, 'hidden', `.${DESIGN_FILE}`));
  assert.match(hidden.text, WARNING);
  const hiddenChanged = await call('change_app', { name: 'hidden', patch: [{ op: 'replace', path: '/meta/description', value: 'Hidden.' }], intent: 'Change' });
  assert.match(hiddenChanged.text, WARNING);
  assert.ok(hiddenChanged.text.includes('these tools find it nowhere'));
  assert.equal(hiddenChanged.data?.['designFound'], false);
});
