/**
 * For a client that is shown the app in the chat, the chat is where the
 * person sees the app: create_app, change_app and
 * undo_change start nothing and name no address, and only open_app opens the
 * app in the person's browser. A client that draws nothing gets the answers
 * it always got.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Client } from '@modelcontextprotocol/sdk/client';
import { pageDataAt } from '../../host/test/helpers.ts';
import { MAX_SCREEN_CONTENT_CHARS } from '../src/server-screen.ts';
import type { ScreenBuilder } from '../src/server-screen.ts';
import { CHANGED_SENTENCE, DESCRIPTIONS, OPENED_SENTENCE, SCREEN_SENTENCE, SHOWN_DESCRIPTIONS, notShownSentence } from '../src/server-text.ts';
import { isScreenData } from '../src/screen/frame-run.ts';
import { ADD_PERMISSION, counter } from './drafts-fixtures.ts';
import { DRAWS_SCREENS, addressIn, connectedWith, statusAt } from './server-helpers.ts';
import { handleOf } from './server-page-fixtures.ts';

const examples = new URL('../guide/examples/', import.meta.url);
const weather = JSON.parse(readFileSync(new URL('weather.oad.json', examples), 'utf8')) as Record<string, unknown>;
const weatherSample = JSON.parse(readFileSync(new URL('weather.sample.json', examples), 'utf8')) as Record<string, unknown>;

const STAND_IN = (() => {
  const html = '<!doctype html><title>stand-in</title><p>the screen</p>';
  return { html, hash: `sha256-${createHash('sha256').update(html).digest('base64url')}` };
})();
const standInBuilder: ScreenBuilder = async () => STAND_IN;

type Raw = { content: { type: string; text: string }[]; isError?: boolean; structuredContent?: Record<string, unknown> };

async function raw(client: Client, name: string, args: Record<string, unknown>): Promise<Raw> {
  return (await client.callTool({ name, arguments: args })) as Raw;
}

function textOf(r: Raw): string {
  return r.content.map((c) => c.text).join('\n');
}

/** Listening sockets of this process, by the public count of its resources. */
function listeners(): number {
  return process.getActiveResourcesInfo().filter((r) => r === 'TCPServerWrap').length;
}

/** Words that speak of running somewhere other than the chat. */
const ELSEWHERE = /http:\/\/|127\.0\.0\.1|server|browser|address|running|not running|port/i;

test('for a client that draws screens, create_app opens no listener, carries the app without an address, and its text speaks of no address, server or browser outside its last sentence', async (t) => {
  const c = await connectedWith(t, DRAWS_SCREENS, { screenBuilder: standInBuilder });
  const before = listeners();
  const created = await raw(c.client, 'create_app', { name: 'weather', definition: weather, sample: weatherSample, intent: 'Show the weather' });
  assert.equal(created.isError, undefined, textOf(created));
  assert.equal(listeners(), before);
  const sc = created.structuredContent;
  assert.ok(isScreenData(sc));
  assert.equal('address' in sc, false);
  const words = textOf(created);
  assert.ok(words.endsWith(`\n\n${SCREEN_SENTENCE}`), words);
  assert.doesNotMatch(words.slice(0, -SCREEN_SENTENCE.length), ELSEWHERE);
  assert.match(words, /^Created "weather": /);
  // On its sample data the app's one request is answered by the sample, so nobody is asked for it, and the line says why.
  assert.match(words, /\nThe app asks the person for nothing here: what it requests, this host gives it without asking:\n- required, given without asking \(sample data, not a real service\): readForecast: /);
  // Beyond the host's own reason for a request it gives without asking, nothing speaks of sample data.
  assert.doesNotMatch(words.replace(/\n- required, given without asking \(sample data, not a real service\): [^\n]*/, ''), /stopped|make room|preview|is kept|sample data/);
  assert.equal((await raw(c.client, 'list_apps', {})).content[0]!.text, 'weather: "Weather", version 1.0.0');

  // The listener count above is a measure that sees a start: open_app opens one.
  const opened = await raw(c.client, 'open_app', { name: 'weather' });
  assert.equal(opened.isError, undefined, textOf(opened));
  assert.equal(listeners(), before + 1);
});

test('for a client that draws screens, change_app and undo_change of an app shown in the chat carry the changed app and say nothing of running', async (t) => {
  const c = await connectedWith(t, DRAWS_SCREENS, { screenBuilder: standInBuilder });
  const before = listeners();
  assert.ok(isScreenData((await raw(c.client, 'create_app', { name: 'counter', definition: counter(), intent: 'Count my presses' })).structuredContent));
  const changed = await raw(c.client, 'change_app', { name: 'counter', patch: ADD_PERMISSION, intent: 'Read the forecast' });
  assert.equal(changed.isError, undefined, textOf(changed));
  assert.ok(isScreenData(changed.structuredContent));
  assert.equal('address' in changed.structuredContent, false);
  assert.ok('grants' in (changed.structuredContent.definition as Record<string, unknown>));
  const words = textOf(changed);
  assert.match(words, /^Changed "counter" to version 1\.0\.1/);
  assert.ok(words.endsWith(`\n\n${CHANGED_SENTENCE}`), words);
  assert.doesNotMatch(words, ELSEWHERE);
  assert.doesNotMatch(words, /The open page/);
  // The permission is asked in the app, wherever the person uses it.
  assert.match(words, /\n {4}- The app asks the person about this, where they use it, when it needs it; only the person can allow it\.\n/);
  assert.doesNotMatch(words, /preview|once the app is opened/);

  const undone = await raw(c.client, 'undo_change', { name: 'counter' });
  assert.equal(undone.isError, undefined, textOf(undone));
  assert.ok(isScreenData(undone.structuredContent));
  assert.equal('address' in undone.structuredContent, false);
  assert.equal('grants' in (undone.structuredContent.definition as Record<string, unknown>), false);
  const back = textOf(undone);
  assert.match(back, /^Took back "Read the forecast"/);
  assert.ok(back.endsWith(`\n\n${CHANGED_SENTENCE}`), back);
  assert.doesNotMatch(back, ELSEWHERE);
  assert.equal(listeners(), before);
});

test('open_app starts an app that was never started and gives its address, which the page opens; a later change replaces the running version, which the chat follows without a word of the browser', async (t) => {
  const c = await connectedWith(t, DRAWS_SCREENS, { screenBuilder: standInBuilder });
  const before = listeners();
  await raw(c.client, 'create_app', { name: 'counter', definition: counter(), intent: 'Count my presses' });
  assert.equal(listeners(), before);
  // What the model calls when the person asks for the app in their browser.
  const opened = await raw(c.client, 'open_app', { name: 'counter' });
  assert.equal(opened.isError, undefined, textOf(opened));
  assert.equal(listeners(), before + 1);
  const url = addressIn(textOf(opened));
  assert.ok(isScreenData(opened.structuredContent));
  assert.equal(opened.structuredContent.address, url);
  assert.equal(await statusAt(url), 200);
  const words = textOf(opened);
  assert.match(words, /^"counter" was started and runs at http:\/\/127\.0\.0\.1:\d+\/[A-Za-z0-9_-]+\/\n/);
  assert.ok(words.endsWith(`\n\n${OPENED_SENTENCE}`), words);
  assert.doesNotMatch(words, /this server runs|server starts again/);
  assert.doesNotMatch(words, new RegExp(SCREEN_SENTENCE.slice(0, 40)));
  assert.equal((await raw(c.client, 'list_apps', {})).content[0]!.text, 'counter: "Counter", version 1.0.0');

  const changed = await raw(c.client, 'change_app', { name: 'counter', patch: [{ op: 'replace', path: '/meta/name', value: 'Tally' }], intent: 'Call it Tally' });
  assert.equal(changed.isError, undefined, textOf(changed));
  assert.doesNotMatch(textOf(changed), /In the person's browser|The open page|server|running/);
  assert.ok(textOf(changed).endsWith(`\n\n${CHANGED_SENTENCE}`), textOf(changed));
  assert.ok(isScreenData(changed.structuredContent));
  assert.equal(changed.structuredContent.address, url);
  assert.equal((await pageDataAt(url))?.['name'], 'Tally');
  assert.equal(listeners(), before + 1);
});

test('an app too large to carry in the result is started nowhere and names no address: a marker says why, with the handle the page opens the app by, and the sentence says so', async (t) => {
  const c = await connectedWith(t, DRAWS_SCREENS, { screenBuilder: standInBuilder });
  const before = listeners();
  const big = await raw(c.client, 'create_app', { name: 'counter', definition: counter(), sample: { pad: 'x'.repeat(MAX_SCREEN_CONTENT_CHARS) }, intent: 'x' });
  assert.equal(big.isError, undefined, textOf(big));
  assert.equal(listeners(), before);
  const words = textOf(big);
  const handle = handleOf(big);
  // In the app's place the result carries only why, and the handle by which the page opens the app itself.
  assert.deepEqual(big.structuredContent, { oadScreen: 1, app: 'counter', omitted: 'too-large', handle });
  assert.ok(words.startsWith(`Created "counter": Counter, version 1.0.0.\n${notShownSentence('app', 'too-large')}\n\nThe app asks for no permissions.`), words);
  assert.doesNotMatch(words, /http:\/\/|server|browser|address/);
  assert.equal(words.includes(SCREEN_SENTENCE), false);

  // A change that keeps it too large says the same of the version.
  const changed = await raw(c.client, 'change_app', { name: 'counter', patch: [{ op: 'replace', path: '/meta/name', value: 'Tally' }], intent: 'Call it Tally' });
  assert.deepEqual(changed.structuredContent, { oadScreen: 1, app: 'counter', omitted: 'too-large', handle: handleOf(changed) });
  assert.ok(textOf(changed).endsWith(`\n\n${notShownSentence('version', 'too-large')}`), textOf(changed));
  assert.equal(listeners(), before);
});

test('tools/list gives a client that draws screens the descriptions of the chat, and a client that draws nothing the descriptions it always had', async (t) => {
  const drawing = await connectedWith(t, DRAWS_SCREENS, { screenBuilder: standInBuilder });
  const plain = await connectedWith(t, {}, { screenBuilder: standInBuilder });
  const off = await connectedWith(t, DRAWS_SCREENS, { screen: false });
  for (const c of [plain, off]) {
    for (const tool of (await c.client.listTools()).tools) assert.equal(tool.description, DESCRIPTIONS[tool.name as keyof typeof DESCRIPTIONS], tool.name);
  }
  // The tools of the app's page are described in server-page-tools.test.ts.
  const shown = new Map((await drawing.client.listTools()).tools.filter((x) => !x.name.startsWith('app_')).map((x) => [x.name, x.description ?? '']));
  assert.deepEqual(Object.keys(SHOWN_DESCRIPTIONS).sort(), ['change_app', 'create_app', 'import_app', 'list_apps', 'open_app', 'undo_change']);
  for (const [name, description] of shown) assert.equal(description, SHOWN_DESCRIPTIONS[name as keyof typeof DESCRIPTIONS] ?? DESCRIPTIONS[name as keyof typeof DESCRIPTIONS], name);
  const create = shown.get('create_app')!;
  assert.match(create, /^Create a new app from a whole definition\. The person sees this app in the chat, under this call; nothing is opened anywhere else\./);
  assert.doesNotMatch(create, /address|three apps|run at once|this server/);
  const open = shown.get('open_app')!;
  assert.match(open, /Call it only when the person asks for the app in their browser: they see it in the chat already\./);
  // A newer result draws the app again under its call; the one shown above folds to one line and does not follow.
  for (const name of ['change_app', 'undo_change']) {
    assert.match(shown.get(name)!, /the app shown above it in the conversation folds to one line, and the page in their browser follows by itself when the app is open there\./, name);
    assert.doesNotMatch(shown.get(name)!, /shown above it in the conversation follows/, name);
  }
  // Nothing says the person uses the app in the chat: a chat product that does not pass the page's calls shows a preview.
  for (const name of Object.keys(SHOWN_DESCRIPTIONS)) assert.doesNotMatch(shown.get(name)!, /\buses? (it|this app|the app)\b|sees and uses|see and use/, name);
  assert.match(open, /until this chat app is closed/);
  assert.match(open, /Never speak to the person of a server, a port or stopping anything/);
  assert.equal(shown.get('list_apps')!, 'List the apps in the drafts folder, one line each: its name, and the app\'s name and version. The definitions create_app kept unfinished follow apart, each with how many diagnostics remain.');
  // Nothing tells the model that the app in the chat is a preview, or that what the person enters there is not kept.
  for (const name of Object.keys(SHOWN_DESCRIPTIONS)) assert.doesNotMatch(shown.get(name)!, /preview|nothing they enter is kept|keeps nothing|sample data|reaches nothing/, name);
  // A permission is asked of the person in the app, where they see it, and never by the model.
  for (const name of ['create_app', 'change_app']) assert.match(shown.get(name)!, /in the app, where they see it, in the chat or in their browser, and never by you/, name);
  for (const name of ['change_app', 'undo_change']) assert.doesNotMatch(shown.get(name)!, /start the version before it in place of the running one|whether the open page is updating/, name);
});

test('a client that draws nothing gets today\'s answers: create_app starts the app and gives its address, and list_apps and open_app speak of running', async (t) => {
  const plain = await connectedWith(t, {}, { screenBuilder: standInBuilder });
  const before = listeners();
  const created = await raw(plain.client, 'create_app', { name: 'counter', definition: counter(), intent: 'x' });
  assert.equal('structuredContent' in created, false);
  assert.equal(listeners(), before + 1);
  const url = addressIn(textOf(created));
  assert.match(textOf(created), /\nAddress for the person: http:\/\/\S+\nGive the person this address now, before you check or improve anything: they open it in their browser, and the page updates by itself after each change\. It works while this server runs\.\n/);
  assert.equal(await statusAt(url), 200);
  assert.equal((await raw(plain.client, 'list_apps', {})).content[0]!.text, 'counter: "Counter", version 1.0.0, running');
  const opened = textOf(await raw(plain.client, 'open_app', { name: 'counter' }));
  assert.equal(opened, `"counter" runs at ${url}\nGive the person this address to open in their browser. It works while this server runs; after the server starts again, open_app gives a new one.`);
});
