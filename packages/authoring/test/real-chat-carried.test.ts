/**
 * Download in the frame as the chat shows it, with real presses, of an app
 * that includes nothing, one app and two apps, one with a design system of
 * its own and one that uses a catalog of its own: the line after the press
 * says what the file holds and the catalogs it needs at hand, and the saved file is the carried form, byte
 * for byte what core's `withIncluded` gives for the draft with the pictures
 * the tools hold, and it opens alone from an empty folder. Through a real
 * process of the tools. Runs only when OAD_CHROME holds the path of a
 * Chrome binary. With OAD_PICTURES set to a folder, the frame after
 * Download is kept there as pictures, light and dark, at the width the
 * chat gives the frame and at 390.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MemoryRegistry, digestBytesSync, encodeBase64, joinAssets, splitAssets, withIncluded } from '@openappdefinition/core';
import { savedFile } from '../../host/test/start-chrome.ts';
import { DOWNLOAD_BUTTON, DOWNLOADED } from '../src/screen/words.ts';
import { tempRoot } from './drafts-fixtures.ts';
import { link, morning, quotePart } from './drafts-parts-fixtures.ts';
import { png } from './assets-fixtures.ts';
import { CHROME, SKIP } from './real-chat-checks.ts';
import { until, withChat } from './real-chat-host.ts';
import { HOST_CAPABILITIES } from './screen-browser-host.ts';
import type { Frame } from './real-chat-host.ts';
import { endAll, startServer, textOf } from './real-chat-server.ts';

type App = Record<string, unknown>;

const BIN = fileURLToPath(new URL('../../cli/src/bin.ts', import.meta.url));
const BADGE = png(6, 6, [30, 140, 90]);
const PICTURES = process.env['OAD_PICTURES'];

/** A part with a picture of its own, made to be included. */
function badged(id: string, includedId?: string): App {
  const l = link(id, includedId) as App & { surfaces: { visual: { views: { card: { body: { children: unknown[] } } } } } };
  l.surfaces.visual.views.card.body.children.push({ control: 'core:image', props: { source: 'asset:badge', alt: 'Badge' } });
  return { ...l, assets: { badge: { type: 'image/png', digest: digestBytesSync(BADGE), data: encodeBase64(BADGE) } } };
}

function put(folder: string, name: string, definition: unknown): void {
  mkdirSync(join(folder, name), { recursive: true });
  writeFileSync(join(folder, name, 'app.oad.json'), `${JSON.stringify(definition, null, 2)}\n`);
}

/** The file core writes for `root`, its parts found among `drafts` and its design systems among `designs`, with every picture held: the app's own joined first, as the host's Download does. */
async function carriedForm(root: App, drafts: readonly App[], designs: readonly unknown[] = []): Promise<string> {
  const registry = new MemoryRegistry();
  for (const d of designs) registry.tryAdd(d);
  const pictures = new Map<string, Uint8Array>();
  for (const d of drafts) {
    const split = splitAssets(d);
    for (const [k, v] of split.bytes) pictures.set(k, v);
    registry.tryAdd(split.definition);
  }
  const own = splitAssets(root);
  for (const [k, v] of own.bytes) pictures.set(k, v);
  const joined = (await joinAssets(own.definition, pictures)).definition as App;
  const written = withIncluded(joined, registry, { pictures });
  assert.ok(written.ok);
  return `${JSON.stringify(written.definition, null, 2)}\n`;
}

/** Presses Download in the frame and waits for `line`; gives the file the frame handed to the chat. */
async function download(f: Frame, line: string, settled: () => Promise<void>, relayed: () => readonly { name: string; args: Record<string, unknown>; result?: unknown; error?: string }[] = () => []): Promise<{ name: string; text: string }> {
  const before = (await f.fromPage()).filter((m) => m.method === 'ui/download-file').length;
  // As a person does, once the conversation stopped moving; a press the frame was not ready for yet is made again, as a person presses again.
  type Asked = Awaited<ReturnType<Frame['fromPage']>>[number];
  let asked: Asked | undefined;
  for (let tries = 0; tries < 4 && asked === undefined; tries++) {
    await settled();
    await f.press(DOWNLOAD_BUTTON);
    asked = await until('the request to save', async () => (await f.fromPage()).filter((m) => m.method === 'ui/download-file')[before] ?? null, 10_000).catch(() => undefined);
  }
  try {
    await f.waitText(line, 30_000);
  } catch (e) {
    const calls = relayed().filter((r) => r.name === 'app_document' || r.name === 'app_file').map((r) => `${r.name} ${JSON.stringify(r.args).slice(0, 120)} -> ${JSON.stringify(r.result ?? r.error).slice(0, 300)}`);
    throw new Error(`${(e as Error).message}; the frame shows: ${(await f.text()).slice(0, 600)}; asked to save ${(await f.fromPage()).filter((m) => m.method === 'ui/download-file').length}; calls: ${calls.join(' | ')}`);
  }
  const resource = (asked?.params?.['contents'] as { resource: { uri: string; text: string } }[] | undefined)?.[0]?.resource;
  assert.ok(resource !== undefined, 'the frame asked the chat to save a file');
  return { name: decodeURIComponent(resource.uri.split('/').pop() ?? ''), text: resource.text };
}

test('Download in the chat frame: the line for 0, 1 and 2 included apps, and the file is the carried form that opens alone', { skip: SKIP, timeout: 300_000 }, async (t) => {
  const { drafts } = tempRoot(t);
  mkdirSync(drafts, { recursive: true });
  t.after(endAll);
  const alone = link('com.example.alone');
  const one = link('com.example.one', 'com.example.leaf');
  const two = link('com.example.two', 'com.example.middle');
  const middle = badged('com.example.middle', 'com.example.leaf');
  const leaf = badged('com.example.leaf');
  put(drafts, 'alone', alone);
  put(drafts, 'one', one);
  put(drafts, 'two', two);
  put(drafts, 'middle', middle);
  put(drafts, 'leaf', leaf);
  const served = await startServer('carried', drafts);
  const lines: Record<string, string> = {
    alone: DOWNLOADED,
    one: 'Downloaded. The file holds the app and the app it includes, not what you entered.',
    two: 'Downloaded. The file holds the app and the 2 apps it includes, not what you entered.',
  };
  const expected: Record<string, string> = {
    alone: await carriedForm(alone, []),
    one: await carriedForm(one, [leaf]),
    two: await carriedForm(two, [middle, leaf]),
  };
  assert.match(expected['two']!, /"included": \[/);
  assert.match(expected['two']!, new RegExp(encodeBase64(BADGE).slice(0, 12).replace(/[+/]/g, '\\$&')));

  await withChat(CHROME!, async (chat) => {
    const page = await chat.conversation(served);
    for (const name of ['alone', 'one', 'two']) {
      const opened = await served.call('open_app', { name });
      assert.equal(opened.isError, undefined, textOf(opened));
      const f = await page.draw({ tool: 'open_app', args: { name }, result: opened });
      await f.waitText(DOWNLOAD_BUTTON, 40_000);
      const file = await download(f, lines[name]!, () => page.settle(), () => page.relayed);
      assert.equal(file.name, `${name}.oad.json`);
      assert.equal(String(await savedFile(chat.downloads, file.name)), file.text, 'the chat saved what the frame handed over');
      assert.equal(file.text, expected[name], `${name}: the saved file is what withIncluded writes`);
      // It opens alone, from a folder that holds nothing else.
      const empty = mkdtempSync(join(tmpdir(), 'oad-carried-alone-'));
      writeFileSync(join(empty, file.name), file.text);
      const looked = spawnSync(process.execPath, [BIN, 'look', join(empty, file.name), '--no-sample'], { encoding: 'utf8', timeout: 60_000, env: { ...process.env, HOME: mkdtempSync(join(tmpdir(), 'oad-carried-home-')) } });
      assert.equal(looked.status, 0, `${name}: ${looked.stdout.slice(0, 400)} ${looked.stderr.slice(0, 400)}`);
      if (PICTURES !== undefined && name === 'two') {
        mkdirSync(PICTURES, { recursive: true });
        writeFileSync(join(PICTURES, 'download-two-light-735.png'), await chat.screenshot());
        await page.onTop(`(() => { const f = document.querySelectorAll('iframe')[${f.index}]; f.style.width = '390px'; })()`);
        await page.settle();
        await download(f, lines[name]!, () => page.settle());
        writeFileSync(join(PICTURES, 'download-two-light-390.png'), await chat.screenshot());
      }
    }
    if (PICTURES !== undefined) {
      const dark = await chat.conversation(served, { context: { theme: 'dark' } });
      const opened = await served.call('open_app', { name: 'one' });
      const f = await dark.draw({ tool: 'open_app', args: { name: 'one' }, result: opened });
      await f.waitText(DOWNLOAD_BUTTON, 40_000);
      await download(f, lines['one']!, () => dark.settle());
      writeFileSync(join(PICTURES, 'download-one-dark-735.png'), await chat.screenshot());
      await dark.onTop(`(() => { const f = document.querySelectorAll('iframe')[${f.index}]; f.style.width = '390px'; })()`);
      await dark.settle();
      await download(f, lines['one']!, () => dark.settle());
      writeFileSync(join(PICTURES, 'download-one-dark-390.png'), await chat.screenshot());
    }
    assert.deepEqual(page.errors(), []);
  });
  assert.equal(await served.end(), 0);
  // The tools read the draft's own file: what the folder holds is unchanged by Download.
  assert.equal(readFileSync(join(drafts, 'two', 'app.oad.json'), 'utf8'), `${JSON.stringify(two, null, 2)}\n`);
});

/** The example catalogs: a design system of its own and a catalog of the example finance services. */
const EXAMPLES = fileURLToPath(new URL('../../../examples/catalogs/', import.meta.url));
const DESIGN_FILE = 'com.example.gridsketch.colours.oaddesign.json';
const FINANCE_FILE = 'com.example.finance.oadcatalog.json';

/** `app` with more under `uses`: a design system, catalogs beside the core one. */
function using(app: App, more: { design?: unknown; catalogs?: Record<string, unknown> }): App {
  const uses = app['uses'] as Record<string, unknown>;
  return { ...app, uses: { ...uses, ...(more.design === undefined ? {} : { design: more.design }), catalogs: { ...(uses['catalogs'] as object), ...(more.catalogs ?? {}) } } };
}

test('Download in the chat frame names the design systems the file carries and the catalog it needs at hand, by the tools and from the result alone', { skip: SKIP, timeout: 400_000 }, async (t) => {
  const { drafts } = tempRoot(t);
  mkdirSync(join(drafts, 'catalogs'), { recursive: true });
  t.after(endAll);
  // The design system and the catalog are where the tools find them for every draft: the catalogs folder beside the drafts.
  copyFileSync(join(EXAMPLES, DESIGN_FILE), join(drafts, 'catalogs', DESIGN_FILE));
  copyFileSync(join(EXAMPLES, FINANCE_FILE), join(drafts, 'catalogs', FINANCE_FILE));
  const design = JSON.parse(readFileSync(join(EXAMPLES, DESIGN_FILE), 'utf8')) as unknown;
  const look = { id: 'com.example.gridsketch.colours', version: '^1.0.0' };
  const finance = { id: 'com.example.finance', version: '^1.0.0' };
  const apps: Record<string, App> = {
    alone: link('com.example.alone'),
    one: link('com.example.one', 'com.example.leaf'),
    styled: using(link('com.example.styled'), { design: look }),
    money: using(link('com.example.money'), { catalogs: { finance } }),
    trip: using(link('com.example.trip', 'com.example.leaf'), { design: look, catalogs: { finance } }),
  };
  const leaf = link('com.example.leaf');
  for (const [name, app] of Object.entries(apps)) put(drafts, name, app);
  put(drafts, 'leaf', leaf);
  const served = await startServer('carried-looks', drafts);
  const FINANCE_WORDS = 'It opens where the catalog it uses is at hand (com.example.finance): no file carries a catalog.';
  const byTools: Record<string, string> = {
    alone: DOWNLOADED,
    one: 'Downloaded. The file holds the app and the app it includes, not what you entered.',
    styled: 'Downloaded. The file holds the app and its design system, not what you entered.',
    money: `${DOWNLOADED} ${FINANCE_WORDS}`,
    trip: `Downloaded. The file holds the app, the app it includes and 1 design system, not what you entered. ${FINANCE_WORDS}`,
  };
  const fromResult: Record<string, string> = {
    alone: DOWNLOADED,
    money: `${DOWNLOADED} ${FINANCE_WORDS}`,
    trip: 'Downloaded. The file holds the app, not what you entered. It does not hold the apps it includes, so it will not open alone: this chat cannot hand this page the apps it includes. For one file that holds them, ask in the chat to open "trip" in your browser and download it there.',
  };
  const expected: Record<string, string> = {};
  for (const [name, app] of Object.entries(apps)) expected[name] = await carriedForm(app, [leaf], [design]);
  assert.match(expected['trip']!, /"oadDesign": "0.2"/);
  const { serverTools: _none, ...noTools } = HOST_CAPABILITIES;

  await withChat(CHROME!, async (chat) => {
    const page = await chat.conversation(served);
    for (const [name, line] of Object.entries(byTools)) {
      const opened = await served.call('open_app', { name });
      assert.equal(opened.isError, undefined, textOf(opened));
      const f = await page.draw({ tool: 'open_app', args: { name }, result: opened });
      // As a chat shows a new answer: the frame is brought into the window, where the app that runs on this computer starts.
      await page.onTop(`document.querySelectorAll('iframe')[${f.index}].scrollIntoView({ block: 'start' })`);
      await f.waitText(DOWNLOAD_BUTTON, 40_000).catch(async (e: Error) => {
        throw new Error(`${e.message}; the frame shows: ${(await f.text()).slice(0, 600)}; the tools said: ${textOf(opened).slice(0, 600)}`);
      });
      const file = await download(f, line, () => page.settle(), () => page.relayed);
      t.diagnostic(`by the tools, ${name}: ${line}`);
      assert.equal(file.name, `${name}.oad.json`);
      assert.equal(String(await savedFile(chat.downloads, file.name)), file.text, 'the chat saved what the frame handed over');
      assert.equal(file.text, expected[name], `${name}: the saved file is what withIncluded writes`);
      if (PICTURES !== undefined && name === 'trip') {
        mkdirSync(PICTURES, { recursive: true });
        writeFileSync(join(PICTURES, 'download-trip-light-735.png'), await chat.screenshot());
        await page.onTop(`(() => { const f = document.querySelectorAll('iframe')[${f.index}]; f.style.width = '390px'; })()`);
        await page.settle();
        await download(f, line, () => page.settle());
        writeFileSync(join(PICTURES, 'download-trip-light-390.png'), await chat.screenshot());
      }
    }
    for (const [name, line] of Object.entries(fromResult)) {
      const opened = await served.call('open_app', { name });
      const f = await page.draw({ tool: 'open_app', args: { name }, result: opened }, { capabilities: noTools });
      await page.onTop(`document.querySelectorAll('iframe')[${f.index}].scrollIntoView({ block: 'start' })`);
      await f.waitText(DOWNLOAD_BUTTON, 40_000);
      const file = await download(f, line, () => page.settle(), () => page.relayed);
      t.diagnostic(`from the result alone, ${name}: ${line}`);
      assert.equal(JSON.parse(file.text)['included'], undefined, 'the file holds the app alone');
      assert.equal(page.relayed.filter((r) => r.frame === f.index).length, 0, 'the page called no tool');
    }
    if (PICTURES !== undefined) {
      const dark = await chat.conversation(served, { context: { theme: 'dark' } });
      const opened = await served.call('open_app', { name: 'trip' });
      const f = await dark.draw({ tool: 'open_app', args: { name: 'trip' }, result: opened });
      await f.waitText(DOWNLOAD_BUTTON, 40_000);
      await download(f, byTools['trip']!, () => dark.settle());
      writeFileSync(join(PICTURES, 'download-trip-dark-735.png'), await chat.screenshot());
      await dark.onTop(`(() => { const f = document.querySelectorAll('iframe')[${f.index}]; f.style.width = '390px'; })()`);
      await dark.settle();
      await download(f, byTools['trip']!, () => dark.settle());
      writeFileSync(join(PICTURES, 'download-trip-dark-390.png'), await chat.screenshot());
    }
    assert.deepEqual(page.errors(), []);
  });
  assert.equal(await served.end(), 0);
});

test('Download in a chat that does not pass the page\'s calls to the tools: the file is the definition the result held, and the line says when it will not open alone', { skip: SKIP, timeout: 200_000 }, async (t) => {
  const { drafts } = tempRoot(t);
  mkdirSync(drafts, { recursive: true });
  t.after(endAll);
  const alone = link('com.example.alone');
  const one = link('com.example.one', 'com.example.leaf');
  put(drafts, 'alone', alone);
  put(drafts, 'one', one);
  put(drafts, 'leaf', link('com.example.leaf'));
  const served = await startServer('carried-no-tools', drafts);
  const { serverTools: _none, ...noTools } = HOST_CAPABILITIES;
  const lines: Record<string, string> = {
    alone: DOWNLOADED,
    one: 'Downloaded. The file holds the app, not what you entered. It does not hold the apps it includes, so it will not open alone: this chat cannot hand this page the apps it includes. For one file that holds them, ask in the chat to open "one" in your browser and download it there.',
  };
  await withChat(CHROME!, async (chat) => {
    const page = await chat.conversation(served);
    for (const name of ['alone', 'one']) {
      const opened = await served.call('open_app', { name });
      assert.equal(opened.isError, undefined, textOf(opened));
      const f = await page.draw({ tool: 'open_app', args: { name }, result: opened }, { capabilities: noTools });
      await f.waitText(DOWNLOAD_BUTTON, 40_000);
      const file = await download(f, lines[name]!, () => page.settle(), () => page.relayed);
      assert.equal(file.name, `${name}.oad.json`);
      assert.equal(JSON.parse(file.text)['included'], undefined, 'the file holds the app alone');
      assert.equal(page.relayed.filter((r) => r.frame === f.index).length, 0, 'the page called no tool');
    }
    assert.deepEqual(page.errors(), []);
  });
  assert.equal(await served.end(), 0);
});

test('a permission a part asks whose definition came with the file is said, on the sheet in the frame, to come with the app\'s file', { skip: SKIP, timeout: 200_000 }, async (t) => {
  const { drafts } = tempRoot(t);
  mkdirSync(drafts, { recursive: true });
  t.after(endAll);
  // The file a colleague sent, which carries the part it includes.
  const sent = mkdtempSync(join(tmpdir(), 'oad-carried-sent-'));
  const path = join(sent, 'morning.oad.json');
  writeFileSync(path, JSON.stringify({ ...morning(), included: [quotePart()] }, null, 2));
  // The model calls one process of the tools; the frame reaches another, whose connection never carried a model's call, as the person's answers need.
  const served = await startServer('model', drafts);
  const pageSide = await startServer('page', drafts);
  await withChat(CHROME!, async (chat) => {
    const page = await chat.conversation(pageSide);
    const args = { path, intent: 'Open the morning page a colleague sent.' };
    const opened = await served.call('import_app', args);
    assert.equal(opened.isError, undefined, textOf(opened));
    const f = await page.draw({ tool: 'import_app', args, result: opened });
    const sheet = await f.waitText('This computer is asking', 40_000).catch(async (e: Error) => {
      throw new Error(`${e.message}; the frame shows: ${(await f.text()).slice(0, 600)}; the tools said: ${textOf(opened).slice(0, 600)}`);
    });
    assert.ok(sheet.includes('Send notifications to other people on your behalf'), sheet);
    const ids = await f.inFrame<string>(`(() => { const out = []; const walk = (n) => { for (const c of n.querySelectorAll('.oad-request-ids')) out.push(c.textContent); for (const c of n.querySelectorAll('*')) if (c.shadowRoot) walk(c.shadowRoot); }; walk(document); return out.join(' | '); })()`);
    t.diagnostic(`the details say: ${ids}`);
    assert.match(ids, /Request shareQuote for tell \([a-z.]*core:notify\), asked by the included part quote, which comes with this app's file/);
  });
  assert.equal(await served.end(), 0);
  assert.equal(await pageSide.end(), 0);
});
