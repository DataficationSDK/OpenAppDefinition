/**
 * For a client that is shown the app in the chat, the chat is where the app
 * is: create_app, change_app and undo_change start nothing and name no
 * address, and only open_app opens the app in the person's browser. A
 * client that draws nothing gets the answers it always got.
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
  // What the person will be asked to allow is asked once the app is opened, not in the chat's preview.
  assert.match(words, /\nWhat the person will be asked to allow once the app is opened with open_app \(only they can allow it; the preview in the chat asks for none of it and reaches nothing\):\n- required, asked as the app first opens: /);
  assert.doesNotMatch(words, /stopped|make room/);
  assert.equal((await raw(c.client, 'list_apps', {})).content[0]!.text, 'weather: "Weather", version 1.0.0, not open in a browser');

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
  // The permission is asked once the app is opened; the preview asks for nothing.
  assert.match(words, /\n {4}- Once the app is opened with open_app, its page asks the person about this when it needs it; the preview in the chat asks for nothing\. Only the person can allow it\.\n/);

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

test('open_app starts an app that was never started and gives its address, which the page opens; a later change replaces the running version and says the open page follows', async (t) => {
  const c = await connectedWith(t, DRAWS_SCREENS, { screenBuilder: standInBuilder });
  const before = listeners();
  await raw(c.client, 'create_app', { name: 'counter', definition: counter(), intent: 'Count my presses' });
  assert.equal(listeners(), before);
  // What the page's button sends: open_app with the app's name.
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
  assert.equal((await raw(c.client, 'list_apps', {})).content[0]!.text, 'counter: "Counter", version 1.0.0, open in a browser');

  const changed = await raw(c.client, 'change_app', { name: 'counter', patch: [{ op: 'replace', path: '/meta/name', value: 'Tally' }], intent: 'Call it Tally' });
  assert.equal(changed.isError, undefined, textOf(changed));
  assert.match(textOf(changed), /\nIn the person's browser: the app now runs version 1\.0\.1, and the page open there loads it by itself\.\n/);
  assert.ok(isScreenData(changed.structuredContent));
  assert.equal(changed.structuredContent.address, url);
  assert.equal((await pageDataAt(url))?.['name'], 'Tally');
  assert.equal(listeners(), before + 1);
});

test('an app too large for the chat\'s preview is started and its address given, with the sentence that says why the chat does not show it', async (t) => {
  const c = await connectedWith(t, DRAWS_SCREENS, { screenBuilder: standInBuilder });
  const before = listeners();
  const big = await raw(c.client, 'create_app', { name: 'counter', definition: counter(), sample: { pad: 'x'.repeat(MAX_SCREEN_CONTENT_CHARS) }, intent: 'x' });
  assert.equal(big.isError, undefined, textOf(big));
  assert.equal(listeners(), before + 1);
  const words = textOf(big);
  const url = addressIn(words);
  // In the app's place the result carries only why the chat shows none, with the address for the page's button.
  assert.deepEqual(big.structuredContent, { oadScreen: 1, app: 'counter', omitted: 'too-large', address: url });
  assert.equal(await statusAt(url), 200);
  assert.ok(words.startsWith(`Created "counter": Counter, version 1.0.0.\n${notShownSentence('app')}\nAddress for the person: ${url}\nGive the person this address now, before you check or improve anything: they open it in their browser, and the page updates by itself after each change. Tell them it stays open there until this chat app is closed`), words);
  assert.doesNotMatch(words, /this server runs/);
  assert.equal(words.includes(SCREEN_SENTENCE), false);

  // A change that keeps it too large says the same, and that the open page follows.
  const changed = await raw(c.client, 'change_app', { name: 'counter', patch: [{ op: 'replace', path: '/meta/name', value: 'Tally' }], intent: 'Call it Tally' });
  assert.deepEqual(changed.structuredContent, { oadScreen: 1, app: 'counter', omitted: 'too-large', address: url });
  assert.match(textOf(changed), new RegExp(`\\n\\n${notShownSentence('version').replace(/[.()]/g, '\\$&')}\\n\\nIn the person's browser: the app now runs version 1\\.0\\.1, and the page open there loads it by itself\\.$`));
});

test('tools/list gives a client that draws screens the descriptions of the chat, and a client that draws nothing the descriptions it always had', async (t) => {
  const drawing = await connectedWith(t, DRAWS_SCREENS, { screenBuilder: standInBuilder });
  const plain = await connectedWith(t, {}, { screenBuilder: standInBuilder });
  const off = await connectedWith(t, DRAWS_SCREENS, { screen: false });
  for (const c of [plain, off]) {
    for (const tool of (await c.client.listTools()).tools) assert.equal(tool.description, DESCRIPTIONS[tool.name as keyof typeof DESCRIPTIONS], tool.name);
  }
  const shown = new Map((await drawing.client.listTools()).tools.map((x) => [x.name, x.description ?? '']));
  assert.deepEqual(Object.keys(SHOWN_DESCRIPTIONS).sort(), ['change_app', 'create_app', 'list_apps', 'open_app', 'undo_change']);
  for (const [name, description] of shown) assert.equal(description, SHOWN_DESCRIPTIONS[name as keyof typeof DESCRIPTIONS] ?? DESCRIPTIONS[name as keyof typeof DESCRIPTIONS], name);
  const create = shown.get('create_app')!;
  assert.match(create, /^Create a new app from a whole definition\. The person sees it in the chat, under this call, as a preview on sample data/);
  assert.doesNotMatch(create, /address|three apps|run at once|this server/);
  const open = shown.get('open_app')!;
  assert.match(open, /Call it only when the person asks to use the app in their browser, or wants to keep what they enter, or wants the app to reach anything outside the chat/);
  assert.match(open, /until this chat app is closed/);
  assert.match(open, /Never speak to the person of a server, a port or stopping anything/);
  assert.match(shown.get('list_apps')!, /whether it is open in a browser/);
  assert.doesNotMatch(shown.get('list_apps')!, /running in this server/);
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
