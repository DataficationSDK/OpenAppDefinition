/** The tool server carrying the app's screen, for a client that draws pages under tool calls, and for one that does not. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Client } from '@modelcontextprotocol/sdk/client';
import { MAX_SCREEN_CONTENT_CHARS, SCREEN_BUILD_MEMORY_MB, SCREEN_TOOLS, buildInThread, screenDataOf } from '../src/server-screen.ts';
import { timeKey } from '../src/drafts.ts';
import type { ScreenBuilder } from '../src/server-screen.ts';
import { OPENED_SENTENCE, SCREEN_SENTENCE, notShownSentence } from '../src/server-text.ts';
import { PAGE_KEY_SLOT, SCREEN_EXTENSION, SCREEN_MIME_TYPE, fallbackScreenHtml, screenResource } from '../src/screen-server.ts';
import { PageHandles } from '../src/page-handle.ts';
import { screenPage } from '../src/screen-page.ts';
import { isScreenData, isScreenMarker } from '../src/screen/frame-run.ts';
import { ADD_PERMISSION, counter, tempRoot } from './drafts-fixtures.ts';
import { REPORTS_SAMPLE } from './drafts-thread-entry.ts';
import { DRAWS_SCREENS, addressIn, connectedWith, named } from './server-helpers.ts';
import { handleOf } from './server-page-fixtures.ts';

const examples = new URL('../guide/examples/', import.meta.url);
const weather = JSON.parse(readFileSync(new URL('weather.oad.json', examples), 'utf8')) as Record<string, unknown>;
const weatherSample = JSON.parse(readFileSync(new URL('weather.sample.json', examples), 'utf8')) as Record<string, unknown>;

function standIn(body: string): { html: string; hash: string } {
  const html = `<!doctype html><head>${PAGE_KEY_SLOT}<title>stand-in</title></head><p>${body}</p>`;
  return { html, hash: `sha256-${createHash('sha256').update(html).digest('base64url')}` };
}

/** One small page for the tests where the real one adds nothing; built once for the whole file. */
const STAND_IN = standIn('the screen');
const standInBuilder: ScreenBuilder = async () => STAND_IN;
/** An address of the screen that no server here gives: any address of the screen reads the page as it is now. */
const STAND_IN_URI = screenResource(STAND_IN).uri;

/** The page key of the drafts folder `served` works on, as the served page holds it. */
const keyOf = async (served: { drafts: ConstructorParameters<typeof PageHandles>[0] }): Promise<string> => (await new PageHandles(served.drafts).pageKey())!;

/** A stand-in for the thread a version's checks are timed in: it says they took 1111 ms without a sample document and 7777 ms with one. */
const TIMED_STAND_IN = new URL('./drafts-thread-entry.ts', import.meta.url);
/** A counter the stand-in thread times that way. */
const timed = (id: string): Record<string, unknown> => named(id, { meta: { name: id, description: REPORTS_SAMPLE } });

type Raw = { content: { type: string; text: string }[]; isError?: boolean; structuredContent?: Record<string, unknown> };

async function raw(client: Client, name: string, args: Record<string, unknown>): Promise<Raw> {
  return (await client.callTool({ name, arguments: args })) as Raw;
}

function textOf(r: Raw): string {
  return r.content.map((c) => c.text).join('\n');
}

/** The definition as read_app gives it. */
async function readBack(client: Client, name: string): Promise<unknown> {
  const text = textOf(await raw(client, 'read_app', { name }));
  return JSON.parse(text.slice(text.indexOf('\n') + 1)) as unknown;
}

/** A message the server sent, with every address of a running app put the same. */
function sameAddresses(json: string): string {
  return json.replace(/http:\/\/127\.0\.0\.1:\d+\/[A-Za-z0-9_-]+\//g, 'ADDRESS');
}

/** The answers the server sent, by request id. */
function answers(sent: readonly string[]): Map<number, string> {
  const out = new Map<number, string>();
  for (const m of sent) {
    const parsed = JSON.parse(m) as { id?: unknown };
    if (typeof parsed.id === 'number') out.set(parsed.id, sameAddresses(m));
  }
  return out;
}

const OTHER_URIS = ['file:///etc/passwd', 'ui://oad-author/../x', 'ui://other/screen-aaaaaaaaaaaa.html', 'counter', 'ui://oad-author/screen-aaaaaaaaaaaa.html?x', 'ui://oad-author/screen-aaaaaaaaaaa.html'];

test('a client that draws screens gets the extension, the screen marked on the five tools, and the page as the one resource; nothing else is readable', async (t) => {
  // The page the package builds, once for this file.
  const page = await screenPage();
  const c = await connectedWith(t, DRAWS_SCREENS);
  const caps = c.client.getServerCapabilities() as Record<string, unknown>;
  assert.deepEqual(caps['extensions'], { [SCREEN_EXTENSION]: {} });
  assert.deepEqual(caps['resources'], {});
  // The page as it is served: with the folder's page key in its one place for it, under the address that goes with the key.
  const served = screenResource(page, await keyOf(c.served));
  const uri = served.uri;
  const { tools } = await c.client.listTools();
  // The twelve tools of the model, marked as the model's, and the five of the app's page.
  assert.equal(tools.length, 17);
  for (const tool of tools) {
    if (SCREEN_TOOLS.includes(tool.name)) assert.deepEqual(tool._meta, { ui: { resourceUri: uri, visibility: ['model'] }, 'ui/resourceUri': uri }, tool.name);
    else if (tool.name.startsWith('app_')) assert.deepEqual(tool._meta, { ui: { visibility: ['app'] } }, tool.name);
    else assert.deepEqual(tool._meta, { ui: { visibility: ['model'] } }, tool.name);
  }
  assert.deepEqual([...SCREEN_TOOLS].sort(), ['change_app', 'create_app', 'import_app', 'open_app', 'undo_change']);
  const { resources } = await c.client.listResources();
  assert.equal(resources.length, 1);
  assert.equal(resources[0]!.uri, uri);
  assert.equal(resources[0]!.mimeType, SCREEN_MIME_TYPE);
  assert.deepEqual((await c.client.listResourceTemplates()).resourceTemplates, []);
  const read = await c.client.readResource({ uri });
  assert.equal(read.contents.length, 1);
  assert.equal(read.contents[0]!.uri, uri);
  assert.equal(read.contents[0]!.mimeType, SCREEN_MIME_TYPE);
  assert.equal((read.contents[0] as { text: string }).text, served.read.contents[0].text);
  // An address of an earlier page gets the page as it is now, under the address asked for.
  const older = 'ui://oad-author/screen-AAAAAAAAAAAA.html';
  const again = await c.client.readResource({ uri: older });
  assert.equal(again.contents[0]!.uri, older);
  assert.equal((again.contents[0] as { text: string }).text, served.read.contents[0].text);
  assert.equal((await c.call('create_app', { name: 'counter', definition: counter(), intent: 'x' })).isError, false);
  for (const other of OTHER_URIS) {
    await assert.rejects(c.client.readResource({ uri: other }), (e: { code?: number }) => e.code === -32002, other);
  }
});

test('the four tools carry the definition as read_app gives it, the sample, the version and, once the app is opened, the address; an error carries nothing', async (t) => {
  const c = await connectedWith(t, DRAWS_SCREENS, { screenBuilder: standInBuilder });
  const created = await raw(c.client, 'create_app', { name: 'weather', definition: weather, sample: weatherSample, intent: 'Show the weather' });
  assert.equal(created.isError, undefined, textOf(created));
  const sc = created.structuredContent;
  assert.ok(isScreenData(sc));
  assert.equal(sc.app, 'weather');
  assert.deepEqual(sc.definition, await readBack(c.client, 'weather'));
  assert.deepEqual(sc.sample, weatherSample);
  assert.equal(sc.version, (weather as { version: string }).version);
  assert.match(textOf(created), new RegExp(`version ${sc.version!.replace(/\./g, '\\.')}\\.`));
  // The app is shown in the chat and opened nowhere else, so there is no address.
  assert.equal('address' in sc, false);
  assert.doesNotMatch(textOf(created), /http:\/\//);

  const changed = await raw(c.client, 'change_app', { name: 'weather', patch: [{ op: 'replace', path: '/meta/name', value: 'Skies' }], intent: 'Call it Skies' });
  assert.equal(changed.isError, undefined, textOf(changed));
  const after = changed.structuredContent;
  assert.ok(isScreenData(after));
  assert.deepEqual(after.definition, await readBack(c.client, 'weather'));
  assert.equal((after.definition as { meta: { name: string } }).meta.name, 'Skies');
  assert.deepEqual(after.sample, weatherSample);
  assert.match(textOf(changed), new RegExp(`to version ${after.version!.replace(/\./g, '\\.')}`));
  assert.equal('address' in after, false);

  const undone = await raw(c.client, 'undo_change', { name: 'weather' });
  assert.equal(undone.isError, undefined, textOf(undone));
  const back = undone.structuredContent;
  assert.ok(isScreenData(back));
  assert.deepEqual(back.definition, await readBack(c.client, 'weather'));
  assert.equal((back.definition as { meta: { name: string } }).meta.name, (weather as { meta: { name: string } }).meta.name);
  assert.match(textOf(undone), new RegExp(`is now at version ${back.version!.replace(/\./g, '\\.')}\\.`));
  assert.equal('address' in back, false);

  const opened = await raw(c.client, 'open_app', { name: 'weather' });
  assert.equal(opened.isError, undefined, textOf(opened));
  assert.ok(isScreenData(opened.structuredContent));
  assert.equal(opened.structuredContent.address, addressIn(textOf(opened)));
  assert.deepEqual(opened.structuredContent.definition, back.definition);

  // An app without a sample carries none.
  const plain = await raw(c.client, 'create_app', { name: 'counter', definition: counter(), intent: 'x' });
  assert.ok(isScreenData(plain.structuredContent));
  assert.equal('sample' in plain.structuredContent, false);

  // Errors carry nothing.
  for (const [tool, args] of [
    ['change_app', { name: 'weather', patch: [{ op: 'remove', path: '/nothing-here' }], intent: 'x' }],
    ['create_app', { name: 'weather', definition: weather, intent: 'again' }],
    ['create_app', { name: 'broken', definition: { oad: '0.2' }, intent: 'x' }],
    ['undo_change', { name: 'missing' }],
    ['open_app', { name: 'missing' }],
    ['change_app', { name: 'missing', patch: [], intent: 'x' }],
  ] as const) {
    const r = await raw(c.client, tool, args);
    assert.equal(r.isError, true, `${tool}: ${textOf(r)}`);
    assert.equal('structuredContent' in r, false, tool);
  }
  // Tools that do not carry the screen never carry its data.
  for (const [tool, args] of [['read_app', { name: 'weather' }], ['list_apps', {}], ['look_at_app', { name: 'weather' }], ['guide', {}]] as const) {
    assert.equal('structuredContent' in (await raw(c.client, tool, args)), false, tool);
  }
});

test('a version the server would not start carries a marker that says so in place of the app, with the handle, and an app that does not run carries its screen without an address', async (t) => {
  // One app runs at a time. A version with a sample document is held back: its checks are said to take 7777 ms, and a start allows 5000 ms.
  const c = await connectedWith(t, DRAWS_SCREENS, { screenBuilder: standInBuilder, maxRunning: 1, threadEntry: TIMED_STAND_IN, maxStartCheckMs: 5000 });
  const one = await raw(c.client, 'create_app', { name: 'one', definition: timed('one'), intent: 'x' });
  assert.ok(isScreenData(one.structuredContent) && one.structuredContent.address === undefined);
  const two = await raw(c.client, 'create_app', { name: 'two', definition: timed('two'), intent: 'x' });
  assert.ok(isScreenData(two.structuredContent) && two.structuredContent.address === undefined);
  // Each is opened in the browser; "one" was stopped to start "two".
  assert.ok(isScreenData((await raw(c.client, 'open_app', { name: 'one' })).structuredContent));
  assert.ok(isScreenData((await raw(c.client, 'open_app', { name: 'two' })).structuredContent));
  const changed = await raw(c.client, 'change_app', { name: 'one', patch: [{ op: 'replace', path: '/state/count/initial', value: 5 }], sample: {}, intent: 'start at five' });
  // Nothing shows the changed version, and the words say so without naming a server or a browser.
  assert.ok(textOf(changed).endsWith(`\n\n${notShownSentence('version', 'not-started')}`), textOf(changed));
  assert.doesNotMatch(textOf(changed), /server|running|browser/);
  // Its changed version was checked too slowly to be started, so no page is given it to run either: a marker says so, with the handle.
  assert.equal(changed.isError, undefined, textOf(changed));
  assert.deepEqual(changed.structuredContent, { oadScreen: 1, app: 'one', omitted: 'not-started', handle: handleOf(changed) });
  const opened = await raw(c.client, 'open_app', { name: 'one' });
  assert.equal(opened.isError, true);
  assert.match(textOf(opened), /The app "one" was not started, since checking it took 7777 ms/);
  assert.equal('structuredContent' in opened, false);
  assert.equal(textOf(opened).includes(SCREEN_SENTENCE), false);
  // A changed version held back keeps the version before running, and carries no definition: the page shows the version that runs, and says the newest was not started.
  const held = await raw(c.client, 'change_app', { name: 'two', patch: [{ op: 'replace', path: '/state/count/initial', value: 7 }], sample: {}, intent: 'start at seven' });
  assert.match(textOf(held), /\nThe new version was not started, since checking it took 7777 ms[^\n]*\nThe app the person sees stays at the version before, and the app's files keep the change\.$/);
  assert.equal(held.isError, undefined, textOf(held));
  const twoAt = addressIn(textOf(await raw(c.client, 'open_app', { name: 'two' })));
  assert.deepEqual(held.structuredContent, { oadScreen: 1, app: 'two', omitted: 'not-started', address: twoAt, handle: handleOf(held) });
  // Opening it gives the address, which still serves the version before, and the marker again, without the sentence of a shown app.
  const still = await raw(c.client, 'open_app', { name: 'two' });
  assert.equal(still.isError, undefined, textOf(still));
  assert.match(textOf(still), /This address serves the version that ran before, with the definition and sample data it started with: the app as its files are now was not started, since checking it took 7777 ms/);
  assert.deepEqual(still.structuredContent, { oadScreen: 1, app: 'two', omitted: 'not-started', address: twoAt, handle: handleOf(still) });
  assert.equal(textOf(still).includes(SCREEN_SENTENCE), false);
  // A version created too slow to start is not started, carries the marker, and is not said to be tried again by open_app.
  const slow = await raw(c.client, 'create_app', { name: 'three', definition: timed('three'), sample: {}, intent: 'x' });
  assert.equal(slow.isError, undefined, textOf(slow));
  assert.match(textOf(slow), new RegExp(`^Created "three": three, version 1\\.0\\.0\\.\\n${notShownSentence('app', 'not-started').replace(/[.,]/g, '\\$&')}\\nIt was not started, since checking it took 7777 ms`));
  assert.match(textOf(slow), /\nIts files are kept\.\n/);
  assert.doesNotMatch(textOf(slow), /open_app tries again|http:\/\//);
  assert.deepEqual(slow.structuredContent, { oadScreen: 1, app: 'three', omitted: 'not-started', handle: handleOf(slow) });

  // With the start bound as it is, a changed app that does not run was checked quickly enough: its screen is carried, without an address, and nothing is said of running.
  const d = await connectedWith(t, DRAWS_SCREENS, { screenBuilder: standInBuilder, maxRunning: 1 });
  assert.ok(isScreenData((await raw(d.client, 'create_app', { name: 'one', definition: named('one'), intent: 'x' })).structuredContent));
  assert.ok(isScreenData((await raw(d.client, 'create_app', { name: 'two', definition: named('two'), intent: 'x' })).structuredContent));
  const quiet = await raw(d.client, 'change_app', { name: 'one', patch: [{ op: 'replace', path: '/state/count/initial', value: 5 }], intent: 'start at five' });
  assert.doesNotMatch(textOf(quiet), /running|server/);
  assert.ok(isScreenData(quiet.structuredContent));
  assert.equal('address' in quiet.structuredContent, false);
  assert.equal((quiet.structuredContent.definition as { state: { count: { initial: number } } }).state.count.initial, 5);
  assert.deepEqual(quiet.structuredContent.definition, await readBack(d.client, 'one'));
});

test('a result carries only the definition this server started or timed: one another process wrote before the data was read is left out', async (t) => {
  const c = await connectedWith(t, DRAWS_SCREENS, { screenBuilder: standInBuilder, maxRunning: 1 });
  const drafts = c.served.drafts;
  const read = drafts.readDraft.bind(drafts);
  // The next read of the screen's data finds the file as another process wrote it after this call started or timed its version.
  let writeFirst: string | undefined;
  let writes = 0;
  drafts.readDraft = async (name: string) => {
    if (writeFirst === name) {
      writeFirst = undefined;
      const now = (await read(name)) as { ok: true; definition: Record<string, unknown> };
      writes += 1;
      writeFileSync(drafts.files(name).definition, JSON.stringify({ ...now.definition, state: { count: { type: 'integer', initial: 90 + writes, scope: 'shared', description: 'Written elsewhere.' } } }, null, 2));
    }
    return read(name);
  };
  const outside = async (tool: string, args: Record<string, unknown>): Promise<Raw> => {
    writeFirst = args['name'] as string;
    const r = await raw(c.client, tool, args);
    assert.equal(writeFirst, undefined, `${tool}: the data was not read`);
    return r;
  };
  // A running app changed and started again here: the data read is not what was started.
  assert.ok(isScreenData((await raw(c.client, 'create_app', { name: 'one', definition: named('one'), intent: 'x' })).structuredContent));
  assert.ok(isScreenData((await raw(c.client, 'open_app', { name: 'one' })).structuredContent));
  const changed = await outside('change_app', { name: 'one', patch: [{ op: 'replace', path: '/state/count/initial', value: 5 }], intent: 'five' });
  assert.equal(changed.isError, undefined, textOf(changed));
  assert.equal(changed.structuredContent?.['omitted'], 'not-started');
  assert.equal('definition' in changed.structuredContent!, false);
  // Opening it starts the version written elsewhere after it is timed; a second write before the data is read is left out again.
  const opened = await outside('open_app', { name: 'one' });
  assert.equal(opened.isError, undefined, textOf(opened));
  assert.equal(opened.structuredContent?.['omitted'], 'not-started');
  assert.equal('definition' in opened.structuredContent!, false);
  assert.equal(textOf(opened).includes(SCREEN_SENTENCE), false);
  // With nothing written in between, the same call carries what it started.
  const again = await raw(c.client, 'open_app', { name: 'one' });
  assert.ok(isScreenData(again.structuredContent));
  assert.deepEqual(again.structuredContent.definition, await readBack(c.client, 'one'));
  // An app that does not run: the data read is not the version that was looked at and timed.
  assert.ok(isScreenData((await raw(c.client, 'create_app', { name: 'two', definition: named('two'), intent: 'x' })).structuredContent));
  // "two" is opened in the place of "one", which no longer runs.
  assert.ok(isScreenData((await raw(c.client, 'open_app', { name: 'two' })).structuredContent));
  const quiet = await outside('change_app', { name: 'one', patch: [{ op: 'replace', path: '/state/count/initial', value: 6 }], intent: 'six' });
  assert.ok(textOf(quiet).endsWith(`\n\n${notShownSentence('version', 'not-started')}`), textOf(quiet));
  assert.deepEqual(quiet.structuredContent, { oadScreen: 1, app: 'one', omitted: 'not-started', handle: handleOf(quiet) });
  const plain = await raw(c.client, 'change_app', { name: 'one', patch: [{ op: 'replace', path: '/state/count/initial', value: 7 }], intent: 'seven' });
  assert.ok(isScreenData(plain.structuredContent), textOf(plain));
});

test('screen data of more than the bound is left out of the result, a marker that says so in its place, and data of the bound is carried', async (t) => {
  const c = await connectedWith(t, DRAWS_SCREENS, { screenBuilder: standInBuilder });
  const first = await raw(c.client, 'create_app', { name: 'counter', definition: counter(), sample: { pad: '' }, intent: 'x' });
  assert.ok(isScreenData(first.structuredContent));
  // The bound is of the screen's data; the handle the result also carries is beside it.
  const withoutHandle = (sc: Record<string, unknown> | undefined): Record<string, unknown> => {
    const { handle: _, ...rest } = sc ?? {};
    return rest;
  };
  const base = JSON.stringify(withoutHandle(first.structuredContent)).length;
  assert.ok(base < MAX_SCREEN_CONTENT_CHARS);
  const at = await raw(c.client, 'change_app', { name: 'counter', patch: [], sample: { pad: 'x'.repeat(MAX_SCREEN_CONTENT_CHARS - base) }, intent: 'to the bound' });
  assert.equal(at.isError, undefined, textOf(at));
  assert.ok(isScreenData(at.structuredContent));
  assert.equal(JSON.stringify(withoutHandle(at.structuredContent)).length, MAX_SCREEN_CONTENT_CHARS);
  const over = await raw(c.client, 'change_app', { name: 'counter', patch: [], sample: { pad: 'x'.repeat(MAX_SCREEN_CONTENT_CHARS - base + 1) }, intent: 'past the bound' });
  assert.equal(over.isError, undefined, textOf(over));
  assert.match(textOf(over), /Changed the sample document of "counter"/);
  // In the data's place, only the name, why and the handle: the page opens the app itself by its handle.
  assert.equal(isScreenData(over.structuredContent), false);
  assert.ok(isScreenMarker(withoutHandle(over.structuredContent)));
  assert.deepEqual(over.structuredContent, { oadScreen: 1, app: 'counter', omitted: 'too-large', handle: handleOf(over) });
  assert.equal(textOf(over).includes(notShownSentence('version', 'too-large')), true);
  // Opened in the browser, the marker holds the address. Nor is the sentence of a shown app said when no app is carried.
  const opened = await raw(c.client, 'open_app', { name: 'counter' });
  assert.deepEqual(withoutHandle(opened.structuredContent), { ...withoutHandle(over.structuredContent), address: addressIn(textOf(opened)) });
  assert.equal(textOf(opened).includes(SCREEN_SENTENCE), false);
});

test('a client that does not draw screens, and any client of a server without the screen, gets every answer as a server without the screen gives it', async (t) => {
  // One app runs at a time, and a version with a sample document is held back, as in the test above.
  const same = { maxRunning: 1, threadEntry: TIMED_STAND_IN, maxStartCheckMs: 5000 };
  const plainOld = await connectedWith(t, {}, { screen: false, ...same });
  const plainNew = await connectedWith(t, {}, { screenBuilder: standInBuilder, ...same });
  const drawingOld = await connectedWith(t, DRAWS_SCREENS, { screen: false, ...same });
  // How often each server makes sure a look opened a draft as it is now.
  const looks = new Map<unknown, number>();
  const lookedForChange = new Map<unknown, number>();
  for (const c of [plainOld, plainNew, drawingOld]) {
    const drafts = c.served.drafts;
    const ensure = drafts.ensureLooked.bind(drafts);
    looks.set(c, 0);
    drafts.ensureLooked = (name: string) => {
      looks.set(c, looks.get(c)! + 1);
      return ensure(name);
    };
  }
  assert.deepEqual(plainOld.client.getServerCapabilities(), { tools: {} });
  assert.deepEqual(drawingOld.client.getServerCapabilities(), { tools: {} });
  // The server that carries the screen declares it to every client; it serves it only to one that draws screens.
  assert.deepEqual(plainNew.client.getServerCapabilities(), { tools: {}, resources: {}, extensions: { [SCREEN_EXTENSION]: {} } });
  // The three in step, each over its own drafts folder.
  await Promise.all(
    [plainOld, plainNew, drawingOld].map(async (c) => {
      await c.client.listTools();
      await c.call('create_app', { name: 'weather', definition: weather, sample: weatherSample, intent: 'Show the weather' });
      await c.call('change_app', { name: 'weather', patch: [{ op: 'replace', path: '/meta/name', value: 'Skies' }], intent: 'Call it Skies' });
      await c.call('undo_change', { name: 'weather' });
      await c.call('open_app', { name: 'weather' });
      // "one" runs in the place of "weather"; "weather", which no longer runs, is changed, and no draft is looked at again for the screen.
      await c.call('create_app', { name: 'one', definition: timed('one'), intent: 'x' });
      const before = looks.get(c)!;
      await c.call('change_app', { name: 'weather', patch: [{ op: 'replace', path: '/meta/name', value: 'Clouds' }], intent: 'Call it Clouds' });
      lookedForChange.set(c, looks.get(c)! - before);
      // A changed version of "one" is held back, and "one" is opened.
      await c.call('change_app', { name: 'one', patch: [{ op: 'replace', path: '/state/count/initial', value: 7 }], sample: {}, intent: 'start at seven' });
      await c.call('open_app', { name: 'one' });
      // A change that asks for a permission, and the list of apps.
      await c.call('create_app', { name: 'counter', definition: counter(), intent: 'x' });
      await c.call('change_app', { name: 'counter', patch: ADD_PERMISSION, intent: 'Read the forecast' });
      await c.call('list_apps');
    }),
  );
  const old = answers(plainOld.sent);
  // Initialize, then the twelve requests above.
  assert.equal(old.size, 13);
  for (const [id, json] of old) {
    if (id === 0) continue;
    assert.doesNotMatch(json, /structuredContent|"_meta"|ui:\/\//, `answer ${id}`);
  }
  assert.match(old.get(7)!, /the app is not running in this server/);
  assert.match(old.get(9)!, /This address serves the version that ran before/);
  for (const other of [answers(plainNew.sent), answers(drawingOld.sent)]) {
    for (const id of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]) assert.equal(other.get(id), old.get(id), `answer ${id}`);
  }
  for (const c of [plainOld, plainNew, drawingOld]) assert.equal(lookedForChange.get(c), 0, 'a draft was looked at again to decide on a screen nobody draws');
  assert.deepEqual((await plainNew.client.listResources()).resources, []);
  await assert.rejects(plainNew.client.readResource({ uri: STAND_IN_URI }), (e: { code?: number }) => e.code === -32002);
  // A server without the screen has no resources at all.
  await assert.rejects(drawingOld.client.listResources(), (e: { code?: number }) => e.code === -32601);
  await assert.rejects(drawingOld.client.readResource({ uri: STAND_IN_URI }), (e: { code?: number }) => e.code === -32601);
});

test('two servers in one process, one with a client that draws screens and one with a client that does not, each answer their own client', async (t) => {
  const drawing = await connectedWith(t, DRAWS_SCREENS, { screenBuilder: standInBuilder });
  const plain = await connectedWith(t, {}, { screenBuilder: standInBuilder });
  const [a, b] = await Promise.all([drawing.client.listTools(), plain.client.listTools()]);
  assert.ok(a.tools.some((x) => x._meta !== undefined));
  assert.ok(b.tools.every((x) => x._meta === undefined));
  const [ca, cb] = await Promise.all([
    raw(drawing.client, 'create_app', { name: 'counter', definition: counter(), intent: 'x' }),
    raw(plain.client, 'create_app', { name: 'counter', definition: counter(), intent: 'x' }),
  ]);
  assert.ok(isScreenData(ca.structuredContent));
  assert.equal('structuredContent' in cb, false);
  assert.ok(textOf(ca).endsWith(`\n\n${SCREEN_SENTENCE}`));
  assert.doesNotMatch(textOf(cb), /The chat shows/);
  assert.equal((await drawing.client.listResources()).resources.length, 1);
  assert.equal((await plain.client.listResources()).resources.length, 0);
});

test('the sentence for the model ends a created app\'s text for a client that draws screens, the sentence about the browser ends an opened app\'s, and nothing else has either', async (t) => {
  const drawing = await connectedWith(t, DRAWS_SCREENS, { screenBuilder: standInBuilder });
  const plain = await connectedWith(t, {}, { screenBuilder: standInBuilder });
  for (const c of [drawing, plain]) {
    const texts: Record<string, string> = {};
    texts['create_app'] = textOf(await raw(c.client, 'create_app', { name: 'counter', definition: counter(), intent: 'x' }));
    texts['change_app'] = textOf(await raw(c.client, 'change_app', { name: 'counter', patch: [{ op: 'replace', path: '/meta/name', value: 'Tally' }], intent: 'Call it Tally' }));
    texts['undo_change'] = textOf(await raw(c.client, 'undo_change', { name: 'counter' }));
    texts['open_app'] = textOf(await raw(c.client, 'open_app', { name: 'counter' }));
    texts['read_app'] = textOf(await raw(c.client, 'read_app', { name: 'counter' }));
    texts['list_apps'] = textOf(await raw(c.client, 'list_apps', {}));
    texts['look_at_app'] = textOf(await raw(c.client, 'look_at_app', { name: 'counter' }));
    texts['guide'] = textOf(await raw(c.client, 'guide', {}));
    texts['open_app missing'] = textOf(await raw(c.client, 'open_app', { name: 'missing' }));
    texts['create_app again'] = textOf(await raw(c.client, 'create_app', { name: 'counter', definition: counter(), intent: 'x' }));
    for (const [tool, text] of Object.entries(texts)) {
      for (const [sentence, at] of [[SCREEN_SENTENCE, 'create_app'], [OPENED_SENTENCE, 'open_app']] as const) {
        const count = text.split(sentence).length - 1;
        const expected = c === drawing && tool === at ? 1 : 0;
        assert.equal(count, expected, `${c === drawing ? 'drawing' : 'plain'} ${tool}`);
        if (expected === 1) assert.ok(text.endsWith(`\n\n${sentence}`), tool);
      }
    }
  }
  assert.equal(drawing.served.server.getClientCapabilities()?.['extensions'] !== undefined, true);
});

test('a page that cannot be built: the tools work, the short notice is served under its own address, and one line about it is written', async (t) => {
  let builds = 0;
  const failing: ScreenBuilder = async () => {
    builds++;
    throw new Error('The screen\'s page could not be built: the bundler broke.');
  };
  const lines: string[] = [];
  const c = await connectedWith(t, DRAWS_SCREENS, { screenBuilder: failing, log: (l) => lines.push(l) });
  const { tools } = await c.client.listTools();
  const { resources } = await c.client.listResources();
  const uri = resources[0]!.uri;
  const read = await c.client.readResource({ uri });
  const created = await raw(c.client, 'create_app', { name: 'counter', definition: counter(), intent: 'x' });
  await c.client.listTools();
  await c.client.readResource({ uri: STAND_IN_URI });
  // Tried once more after the first failure, and never again.
  assert.equal(builds, 2);
  assert.deepEqual(lines, ['The app\'s screen could not be prepared, so a short notice is served in its place, and while it is, no result carries the app or says that the chat shows it; the tools work otherwise as before. Why: The screen\'s page could not be built: the bundler broke.']);
  const html = (read.contents[0] as { text: string }).text;
  // The notice tells the person what to do; why it is served is the server's own line.
  assert.equal(html, fallbackScreenHtml(undefined));
  const digest = createHash('sha256').update(html).digest('base64url').slice(0, 12);
  assert.equal(uri, `ui://oad-author/screen-${digest}.html`);
  assert.equal(tools.find((x) => x.name === 'create_app')!._meta?.['ui/resourceUri'], uri);
  assert.equal(created.isError, undefined, textOf(created));
  assert.match(textOf(created), /^Created "counter"/);
  // The chat shows the notice, not a preview: the result carries no data, and does not say a preview is shown.
  assert.equal('structuredContent' in created, false);
  assert.equal(textOf(created).includes(SCREEN_SENTENCE), false);
  const opened = await raw(c.client, 'open_app', { name: 'counter' });
  assert.equal('structuredContent' in opened, false);
  assert.equal(textOf(opened).includes(SCREEN_SENTENCE), false);
});

test('served over standard input and output, a page that cannot be built is said in one line on standard error, and standard output carries only the protocol', async (t) => {
  const { drafts } = tempRoot(t);
  const child = spawn(process.execPath, [fileURLToPath(new URL('server-screen-child.ts', import.meta.url)), drafts], { stdio: ['pipe', 'pipe', 'pipe'], env: process.env });
  // A process that would not exit by itself is ended after a minute.
  const killer = setTimeout(() => child.kill('SIGKILL'), 600_000);
  t.after(() => {
    clearTimeout(killer);
    child.kill('SIGKILL');
  });
  let stdout = '';
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (d: string) => (stderr += d));
  const exited = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)));
  const wanted = new Set([1, 2, 3, 4, 5]);
  const seen = new Map<number, Record<string, unknown>>();
  let all!: () => void;
  const answered = new Promise<void>((r) => (all = r));
  const initialized = new Promise<void>((r) => {
    child.stdout.setEncoding('utf8').on('data', (d: string) => {
      stdout += d;
      for (const line of stdout.split('\n').slice(0, -1)) {
        const m = JSON.parse(line) as { id?: number };
        if (m.id === 0) r();
        if (typeof m.id === 'number') seen.set(m.id, m as Record<string, unknown>);
      }
      if ([...wanted].every((id) => seen.has(id))) all();
    });
  });
  const send = (m: Record<string, unknown>): void => void child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
  send({ id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: DRAWS_SCREENS, clientInfo: { name: 'screen-test', version: '1' } } });
  await initialized;
  send({ method: 'notifications/initialized' });
  send({ id: 1, method: 'tools/list' });
  send({ id: 2, method: 'resources/list' });
  send({ id: 3, method: 'resources/read', params: { uri: STAND_IN_URI } });
  send({ id: 4, method: 'tools/call', params: { name: 'create_app', arguments: { name: 'counter', definition: counter(), intent: 'x' } } });
  send({ id: 5, method: 'resources/read', params: { uri: 'file:///etc/passwd' } });
  await answered;
  child.stdin.end();
  assert.equal(await exited, 0, stderr);
  // Every line on standard output is a message of the protocol.
  for (const line of stdout.split('\n').filter((l) => l !== '')) assert.equal((JSON.parse(line) as { jsonrpc?: string }).jsonrpc, '2.0', line);
  assert.equal(stderr, 'The app\'s screen could not be prepared, so a short notice is served in its place, and while it is, no result carries the app or says that the chat shows it; the tools work otherwise as before. Why: The screen\'s page could not be built: the bundler broke.\n');
  const read = seen.get(3)!['result'] as { contents: { uri: string; text: string }[] };
  assert.equal(read.contents[0]!.uri, STAND_IN_URI);
  assert.equal(read.contents[0]!.text, fallbackScreenHtml(undefined));
  const created = seen.get(4)!['result'] as Raw;
  assert.match(textOf(created), /^Created "counter"/);
  assert.equal('structuredContent' in created, false);
  assert.equal((seen.get(5)!['error'] as { code: number }).code, -32002);
});

test('a build that fails once is tried again, and a build not done in time is served as the notice until it is done', async (t) => {
  let calls = 0;
  const once: ScreenBuilder = async () => {
    if (calls++ === 0) throw new Error('first try');
    return STAND_IN;
  };
  const lines: string[] = [];
  const a = await connectedWith(t, DRAWS_SCREENS, { screenBuilder: once, log: (l) => lines.push(l) });
  assert.equal((await a.client.listResources()).resources[0]!.uri, screenResource(STAND_IN, await keyOf(a.served)).uri);
  assert.equal(calls, 2);
  assert.equal(lines.length, 0);

  let finish!: (page: { html: string; hash: string }) => void;
  const later = standIn('built late');
  const slow: ScreenBuilder = () => new Promise((resolve) => (finish = resolve));
  const b = await connectedWith(t, DRAWS_SCREENS, { screenBuilder: slow, screenWaitMs: 50, log: (l) => lines.push(l) });
  const early = (await b.client.listTools()).tools.find((x) => x.name === 'open_app')!._meta?.['ui/resourceUri'];
  assert.equal(early, screenResource({ html: fallbackScreenHtml(undefined), hash: `sha256-${createHash('sha256').update(fallbackScreenHtml(undefined)).digest('base64url')}` }).uri);
  assert.equal(lines.length, 1);
  assert.match(lines[0]!, /Why: the page was not built within 0\.05 seconds$/);
  // Asked again before the build is done: the notice again, without waiting and without a second line.
  const notice = await b.client.readResource({ uri: early as string });
  assert.match((notice.contents[0] as { text: string }).text, /could not be drawn here/);
  assert.equal(lines.length, 1);
  // While the notice is served, a result carries no preview and does not say that one is shown.
  const before = await raw(b.client, 'create_app', { name: 'counter', definition: counter(), intent: 'x' });
  assert.equal(before.isError, undefined, textOf(before));
  assert.equal('structuredContent' in before, false);
  assert.equal(textOf(before).includes(SCREEN_SENTENCE), false);
  finish(later);
  await new Promise((r) => setImmediate(r));
  const now = await b.client.readResource({ uri: early as string });
  const laterServed = screenResource(later, await keyOf(b.served));
  assert.equal((now.contents[0] as { text: string }).text, laterServed.read.contents[0].text);
  assert.equal(now.contents[0]!.uri, early);
  assert.equal((await b.client.listResources()).resources[0]!.uri, laterServed.uri);
  // Once the page is served, results carry it again.
  const after = await raw(b.client, 'open_app', { name: 'counter' });
  assert.ok(isScreenData(after.structuredContent));
  assert.ok(textOf(after).endsWith(`\n\n${OPENED_SENTENCE}`));
});

test('a request waiting for a build that never ends does not keep the process alive once the server closed', async (t) => {
  const { drafts } = tempRoot(t);
  const child = spawn(process.execPath, [fileURLToPath(new URL('server-screen-child.ts', import.meta.url)), drafts, 'never'], { stdio: ['pipe', 'pipe', 'pipe'], env: process.env });
  // The wait for the build is ten minutes; a process still there after forty seconds was kept alive by it.
  const killer = setTimeout(() => child.kill('SIGKILL'), 600_000);
  t.after(() => {
    clearTimeout(killer);
    child.kill('SIGKILL');
  });
  child.stderr.resume();
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })));
  let out = '';
  const initialized = new Promise<void>((r) => {
    child.stdout.setEncoding('utf8').on('data', (d: string) => {
      out += d;
      if (out.includes('"id":0')) r();
    });
  });
  const send = (m: Record<string, unknown>): void => void child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
  send({ id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: DRAWS_SCREENS, clientInfo: { name: 'screen-test', version: '1' } } });
  await initialized;
  send({ method: 'notifications/initialized' });
  // This request waits for the build.
  send({ id: 1, method: 'tools/list' });
  await new Promise((r) => setTimeout(r, 200));
  child.stdin.end();
  const end = await exited;
  assert.equal(end.signal, null, 'the process did not end by itself');
  assert.equal(end.code, 0);
});

test('the thread that builds the page has a bound on its memory: one that needs more is ended, and the build has failed', async () => {
  assert.equal(SCREEN_BUILD_MEMORY_MB, 512);
  // A thread that keeps about 80 MB of objects before it gives its page.
  const hungry = new URL('data:text/javascript,import { parentPort } from "node:worker_threads"; const keep = []; for (let i = 0; i < 100; i++) keep.push(new Array(100000).fill(i + 0.5)); parentPort.postMessage({ ok: true, html: String(keep.length), hash: "h" });');
  await assert.rejects(buildInThread(hungry, 60_000, 32), /the thread that builds the page failed: .*memory limit/);
  assert.deepEqual(await buildInThread(hungry, 60_000, 512), { html: '100', hash: 'h' });
});

test('the thread that builds the page is ended when it gives no page, and when it takes longer than its limit', async () => {
  await assert.rejects(buildInThread(new URL('data:text/javascript,')), /the thread that builds the page ended before it gave a page/);
  await assert.rejects(buildInThread(new URL('data:text/javascript,throw new Error("broken")')), /the thread that builds the page failed: broken/);
  await assert.rejects(buildInThread(new URL('data:text/javascript,import { parentPort } from "node:worker_threads"; parentPort.postMessage({ ok: false, message: "no bundler" })')), /^Error: no bundler$/);
  // A thread that never answers: ended at its limit, whatever the machine is doing.
  await assert.rejects(buildInThread(new URL('data:text/javascript,setInterval(() => {}, 1000)'), 50), /the page was not built within 0\.05 seconds, so its thread was ended/);
});

test('the screen\'s data is asked for by the definition\'s digest and the key of that definition with the very sample text it carries, and a sample changed after the version was timed is not carried', async (t) => {
  const c = await connectedWith(t, DRAWS_SCREENS, { screenBuilder: standInBuilder });
  assert.equal((await c.call('create_app', { name: 'weather', definition: weather, sample: weatherSample, intent: 'Weather' })).isError, false);
  const text = readFileSync(`${c.folder}/weather/sample-data.json`, 'utf8');
  const asked: [string, string][] = [];
  const data = await screenDataOf(c.served.drafts, 'weather', undefined, (digest, key) => (asked.push([digest, key]), true));
  assert.equal(asked.length, 1);
  assert.equal(asked[0]![1], timeKey(asked[0]![0], text));
  assert.deepEqual((data as { sample?: unknown }).sample, JSON.parse(text));
  // The same definition with another sample is another key, which the version timed before does not pass.
  const kept = asked[0]![1];
  writeFileSync(`${c.folder}/weather/sample-data.json`, JSON.stringify({ changed: true }));
  assert.equal(await screenDataOf(c.served.drafts, 'weather', undefined, (_digest, key) => key === kept), undefined);
  rmSync(`${c.folder}/weather/sample-data.json`);
  const none: string[] = [];
  await screenDataOf(c.served.drafts, 'weather', undefined, (digest, key) => (none.push(key), digest !== ''));
  assert.equal(none[0], timeKey(asked[0]![0], undefined));
});
