/**
 * Saving the app's definition from the page in the chat: the bridge's rule
 * for `ui/download-file`, each of its refusals, reading the file in parts
 * from `app_document`, and the Download button in the strip, with stand-in
 * hosts that save files, that do not, and that answer with an error; and
 * what the button and the strip say while the app's pictures are gathered
 * and when one could not be had.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createBridge, designUncarried, DOWNLOAD_WINDOW_MS, HANDLE_KEY, MAX_SHOWN_DESIGN, namesDesignUncarried, namesUncarried, shownDesignId } from '../src/screen/bridge.ts';
import type { Bridge } from '../src/screen/bridge.ts';
import { GATHERING_MS, SAID_MS, saidMs } from '../src/screen/frame-run.ts';
import { CAPTION_LIVE, CAPTION_SAMPLED, DOWNLOAD_GATHERING, DOWNLOADED, NOT_DOWNLOADED, downloadedWithout } from '../src/screen/words.ts';
import { digestBytesSync } from '@openappdefinition/core';
import { ALL_CAPABILITIES, fakeHost, hostContext, initializeResult, manualClock, screenData, settle, settleUntil, TEST_KEY } from './screen-frame-fakes.ts';
import type { FakeHost, ManualClock, Sent } from './screen-frame-fakes.ts';
import { livePage, pass, running, tree, trustedClick } from './screen-live-fakes.ts';
import type { LivePage } from './screen-live-fakes.ts';

type T = { after(fn: () => Promise<void>): void };

const sha = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');
const DOC = `${JSON.stringify({ oad: '0.2', id: 'com.example.tasks', version: '3.0.0', meta: { name: 'Tasks' } }, null, 2)}\n`;
const TRUSTED = { isTrusted: true };

/** An answer of `app_document` for one part of `text`. */
function part(text: string, from: number, length: number, extra: Record<string, unknown> = {}): Record<string, unknown> {
  const piece = text.slice(from, from + length);
  return { content: [{ type: 'text', text: 'A part.' }], structuredContent: { oadApp: 1, name: 'tasks.oad.json', version: '3.0.0', digest: sha(text), total: text.length, from, text: piece, more: from + piece.length < text.length, ...extra } };
}

interface Started {
  host: FakeHost;
  clock: ManualClock;
  bridge: Bridge;
  /** Called with each message as it is posted, while the bridge is still sending it. */
  onPost: { fn?: (m: Sent) => void };
}

/** A bridge with a tool result that carried a handle, under a host that declares `caps`. */
async function bridgeWith(t: T, caps: Record<string, unknown> = ALL_CAPABILITIES, structured: Record<string, unknown> = { ...screenData() }): Promise<Started> {
  const host = fakeHost();
  t.after(() => host.close());
  const clock = manualClock();
  const onPost: Started['onPost'] = {};
  // The host's own parent, so that its messages still come from the window the page posts to.
  const post = host.parent.postMessage.bind(host.parent);
  host.parent.postMessage = (m: unknown, origin: string): void => {
    post(m, origin);
    onPost.fn?.(m as Sent);
  };
  const bridge = createBridge({ window: host.window as unknown as Window, parent: host.parent, clock, key: TEST_KEY, handlers: { ready() {}, noHost() {}, toolResult() {}, toolCancelled() {}, contextChanged() {}, teardown: async () => {} } });
  host.answer('ui/initialize', initializeResult(caps, hostContext()));
  await settle();
  host.deliver({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { content: [], structuredContent: structured, _meta: { [HANDLE_KEY]: 'h-1' } } });
  await settle();
  return { host, clock, bridge, onPost };
}

/**
 * Answers each `app_document` call the page makes with `answer(from)`, until
 * the page asks to save or `saved` (what `download` gave) has settled. After
 * the last part the page checks the digest, which takes more than promises.
 */
async function feed(s: Started, saved: Promise<boolean>, answer: (from: number) => Record<string, unknown>, most = 10): Promise<void> {
  let over = false;
  void saved.then(
    () => (over = true),
    () => (over = true),
  );
  const answered = new Set<Sent['id']>();
  const unanswered = (): Sent | undefined => {
    const last = s.host.sent.at(-1);
    return last?.method === 'tools/call' && (last.params?.['name'] as string) === 'app_document' && !answered.has(last.id) ? last : undefined;
  };
  for (let i = 0; i < most; i++) {
    await settleUntil('the page to ask for a part, ask to save, or give up', () => over || downloads(s.host).length > 0 || unanswered() !== undefined);
    const last = unanswered();
    if (last === undefined) return;
    answered.add(last.id);
    s.host.deliver({ jsonrpc: '2.0', id: last.id, result: answer((last.params!['arguments'] as { from: number }).from) });
  }
  await settle();
}

const downloads = (h: FakeHost): Sent[] => h.sent.filter((m) => m.method === 'ui/download-file');

test('a host that declares downloadFile is asked to save the file the page read in parts, checked by its digest, as one embedded text resource', async (t) => {
  const s = await bridgeWith(t);
  assert.equal(s.bridge.canDownload, true);
  assert.equal(s.bridge.allowDownload(TRUSTED), true);
  const saved = s.bridge.download();
  await feed(s, saved, (from) => part(DOC, from, 40));
  const calls = s.host.sent.filter((m) => m.method === 'tools/call').map((m) => m.params!['arguments']);
  assert.deepEqual(calls.slice(0, 2), [{ handle: 'h-1', key: TEST_KEY, from: 0 }, { handle: 'h-1', key: TEST_KEY, from: 40 }]);
  assert.equal(calls.length, Math.ceil(DOC.length / 40));
  const [request] = downloads(s.host);
  assert.deepEqual(request!.params, { contents: [{ type: 'resource', resource: { uri: 'file:///tasks.oad.json', mimeType: 'application/json', text: DOC } }] });
  s.host.answer('ui/download-file', {});
  assert.equal(await saved, true);
});

test('without the declared ability nothing is read and nothing asks to save', async (t) => {
  const { downloadFile: _gone, ...without } = ALL_CAPABILITIES;
  const s = await bridgeWith(t, without);
  assert.equal(s.bridge.canDownload, false);
  s.bridge.allowDownload(TRUSTED);
  assert.equal(await s.bridge.download(), false);
  assert.deepEqual(downloads(s.host), []);
  assert.equal(s.host.sent.some((m) => m.method === 'tools/call'), false);
  const crafted = { jsonrpc: '2.0', id: 77, method: 'ui/download-file', params: { contents: [{ type: 'resource', resource: { uri: 'file:///tasks.oad.json', mimeType: 'application/json', text: DOC } }] } };
  assert.equal(s.bridge.send(crafted), false);
});

test('without a press of the person\'s own, or once its window has passed, nothing asks to save', async (t) => {
  const s = await bridgeWith(t);
  assert.equal(await s.bridge.download(), false, 'no press at all');
  for (const event of [{ isTrusted: false }, {}, undefined, { isTrusted: 'true' }]) assert.equal(s.bridge.allowDownload(event), false);
  assert.equal(await s.bridge.download(), false, 'presses that are not the person\'s');
  s.bridge.allowDownload(TRUSTED);
  await s.clock.advance(DOWNLOAD_WINDOW_MS + 1);
  assert.equal(await s.bridge.download(), false, 'a press too long ago');
  assert.deepEqual(downloads(s.host), []);
  assert.equal(s.host.sent.some((m) => m.method === 'tools/call'), false);
});

test('one request to save per press: a second one on the same press is refused, while it is sent and after', async (t) => {
  const s = await bridgeWith(t);
  const copies: boolean[] = [];
  s.onPost.fn = (m) => {
    if (m.method === 'ui/download-file') copies.push(s.bridge.send({ ...m }));
  };
  s.bridge.allowDownload(TRUSTED);
  const saved = s.bridge.download();
  await feed(s, saved, (from) => part(DOC, from, 4096));
  s.onPost.fn = undefined;
  assert.deepEqual(copies, [false], 'the same request again, on the same press');
  s.host.answer('ui/download-file', {});
  assert.equal(await saved, true);
  assert.equal(await s.bridge.download(), false, 'the press was used');
  assert.equal(downloads(s.host).length, 1);
});

test('while the page saves, a request with other bytes, another name or another media type is refused', async (t) => {
  const s = await bridgeWith(t);
  const tried: Record<string, boolean> = {};
  s.onPost.fn = (m) => {
    if (m.method !== 'ui/download-file' || Object.keys(tried).length > 0) return;
    // A new press, so that only the rule for the content can refuse each of these.
    s.bridge.allowDownload(TRUSTED);
    const resource = (m.params!['contents'] as { resource: Record<string, unknown> }[])[0]!.resource;
    const variant = (r: Record<string, unknown>, extraItem: Record<string, unknown> = {}): unknown => ({ ...m, params: { contents: [{ type: 'resource', resource: r, ...extraItem }] } });
    tried['other bytes'] = s.bridge.send(variant({ ...resource, text: `${DOC} ` }));
    tried['another name'] = s.bridge.send(variant({ ...resource, uri: 'file:///other.oad.json' }));
    tried['a path in the name'] = s.bridge.send(variant({ ...resource, uri: 'file:///../tasks.oad.json' }));
    tried['another media type'] = s.bridge.send(variant({ ...resource, mimeType: 'text/html' }));
    tried['a link in place of the text'] = s.bridge.send({ ...m, params: { contents: [{ type: 'resource_link', uri: 'file:///tasks.oad.json', name: 'tasks.oad.json' }] } });
    tried['two resources'] = s.bridge.send({ ...m, params: { contents: [{ type: 'resource', resource }, { type: 'resource', resource }] } });
    tried['a member more'] = s.bridge.send(variant({ ...resource, blob: 'AAAA' }));
    tried['the same, as a check of the test'] = s.bridge.send({ ...m });
  };
  s.bridge.allowDownload(TRUSTED);
  const saved = s.bridge.download();
  await feed(s, saved, (from) => part(DOC, from, 4096));
  s.host.answer('ui/download-file', {});
  await saved;
  assert.deepEqual(tried, { 'other bytes': false, 'another name': false, 'a path in the name': false, 'another media type': false, 'a link in place of the text': false, 'two resources': false, 'a member more': false, 'the same, as a check of the test': true });
});

test('a name from the tools that does not match the fixed pattern, a digest that does not match, or a refusal of the tools asks to save nothing', async (t) => {
  const cases: [string, (from: number) => Record<string, unknown>][] = [
    ['a name with a path', (from) => part(DOC, from, 4096, { name: '../tasks.oad.json' })],
    ['a name of another kind', (from) => part(DOC, from, 4096, { name: 'tasks.html' })],
    ['a digest of other bytes', (from) => part(DOC, from, 4096, { digest: sha('other') })],
    ['a total that is not the length', (from) => part(DOC, from, 4096, { total: DOC.length + 1, more: false })],
    ['a refusal', () => ({ isError: true, content: [{ type: 'text', text: 'no' }], structuredContent: { oadApp: 1, refused: 'too-large', message: 'no' } })],
  ];
  for (const [what, answer] of cases) {
    const s = await bridgeWith(t);
    s.bridge.allowDownload(TRUSTED);
    const saved = s.bridge.download();
    await feed(s, saved, answer);
    assert.deepEqual(downloads(s.host), [], what);
    assert.equal(await saved, false, what);
  }
});

test('a file that changes between two parts is read again from the start once, and a second change gives up', async (t) => {
  const after = DOC.replace('3.0.0', '3.0.1');
  const once = await bridgeWith(t);
  once.bridge.allowDownload(TRUSTED);
  const saved = once.bridge.download();
  let n = 0;
  // The first part is of the file before; every later answer is of the file after.
  await feed(once, saved, (from) => (n++ === 0 ? part(DOC, from, 40) : part(after, from, 40)), 100);
  const froms = once.host.sent.filter((m) => m.method === 'tools/call').map((m) => (m.params!['arguments'] as { from: number }).from);
  assert.deepEqual(froms.slice(0, 3), [0, 40, 0], 'read again from the start');
  assert.equal((downloads(once.host)[0]!.params!['contents'] as { resource: { text: string } }[])[0]!.resource.text, after);
  once.host.answer('ui/download-file', {});
  assert.equal(await saved, true);

  const twice = await bridgeWith(t);
  twice.bridge.allowDownload(TRUSTED);
  const gaveUp = twice.bridge.download();
  let m = 0;
  await feed(twice, gaveUp, (from) => part(m++ % 2 === 0 ? DOC : after, from, 40), 100);
  assert.equal(await gaveUp, false);
  assert.deepEqual(downloads(twice.host), []);
});

test('the preview saves the definition its own result held, under the draft\'s name, and nothing for a result that left it out', async (t) => {
  const { serverTools: _none, ...noTools } = ALL_CAPABILITIES;
  const s = await bridgeWith(t, noTools);
  assert.equal(s.bridge.canDownload, true);
  s.bridge.allowDownload(TRUSTED);
  const saved = s.bridge.download();
  await settle();
  const [request] = downloads(s.host);
  assert.deepEqual(request!.params, { contents: [{ type: 'resource', resource: { uri: 'file:///tasks.oad.json', mimeType: 'application/json', text: `${JSON.stringify(screenData().definition, null, 2)}\n` } }] });
  s.host.answer('ui/download-file', {});
  assert.equal(await saved, true);
  for (const marker of [{ oadScreen: 1, app: 'tasks', omitted: 'too-large' }, { oadScreen: 1, app: 'Tasks!', definition: { oad: '0.2' } }]) {
    const m = await bridgeWith(t, noTools, marker);
    assert.equal(m.bridge.canDownload, false, JSON.stringify(marker));
    m.bridge.allowDownload(TRUSTED);
    assert.equal(await m.bridge.download(), false);
    assert.deepEqual(downloads(m.host), []);
  }
});

test('the first app_view says which of the fixed abilities the host declared, and no later one does; another list is not sent', async (t) => {
  const s = await bridgeWith(t);
  const tried: Record<string, boolean> = {};
  s.onPost.fn = (m) => {
    if (m.method !== 'tools/call' || Object.keys(tried).length > 0) return;
    const args = m.params!['arguments'] as Record<string, unknown>;
    const withCan = (can: unknown): unknown => ({ ...m, params: { ...m.params, arguments: { ...args, can } } });
    tried['fewer'] = s.bridge.send(withCan(['tool-calls']));
    tried['one more'] = s.bridge.send(withCan([...(args['can'] as string[]), 'display-pip']));
    tried['a name of no list'] = s.bridge.send(withCan(['tool-calls', 'read-files']));
    tried['another order'] = s.bridge.send(withCan([...(args['can'] as string[])].reverse()));
  };
  void s.bridge.view({ since: -1 });
  await settle();
  s.onPost.fn = undefined;
  assert.deepEqual(tried, { fewer: false, 'one more': false, 'a name of no list': false, 'another order': false });
  const first = s.host.sent.find((m) => m.method === 'tools/call')!;
  assert.deepEqual((first.params!['arguments'] as Record<string, unknown>)['can'], ['open-links', 'tool-calls', 'download-file', 'message', 'model-context', 'display-inline', 'display-fullscreen']);
  void s.bridge.view({ since: -1 });
  await settle();
  const second = s.host.sent.filter((m) => m.method === 'tools/call').at(-1)!;
  assert.equal('can' in (second.params!['arguments'] as Record<string, unknown>), false);
  const few = await bridgeWith(t, { serverTools: {} });
  void few.bridge.view({ since: -1 });
  await settle();
  assert.deepEqual((few.host.sent.find((m) => m.method === 'tools/call')!.params!['arguments'] as Record<string, unknown>)['can'], ['tool-calls', 'display-inline', 'display-fullscreen']);
});

// The page in the chat, with the strip and its button.

async function liveRunning(t: T, caps: Record<string, unknown> = ALL_CAPABILITIES): Promise<LivePage> {
  const p = await livePage(t, { caps });
  p.answer(p.calls()[0]!.id, running({ tree: tree(1) }));
  await pass(p, 20);
  return p;
}

const strip = (p: LivePage): string[] => ([...p.screen.chrome.caption.querySelectorAll('button')] as HTMLButtonElement[]).filter((b) => !b.hidden).map((b) => b.textContent ?? '');
const captionText = (p: LivePage): string => p.screen.chrome.caption.querySelector('.oad-screen-caption-text')!.textContent ?? '';
const spoken = (p: LivePage): string => p.screen.chrome.caption.querySelector('[role=status]')!.textContent ?? '';

/** Presses Download, answers each part the page asks for, and waits until the page has asked the host to save, after it checked the digest. */
async function pressDownload(p: LivePage): Promise<void> {
  const before = downloads(p.host).length;
  trustedClick(p.button('Download')!);
  await pass(p);
  const answered = new Set<Sent['id']>();
  for (let i = 0; i < 10; i++) {
    const last = p.callsOf('app_document').at(-1);
    if (last === undefined || p.host.sent.at(-1) !== last || answered.has(last.id)) break;
    answered.add(last.id);
    p.answer(last.id, part(DOC, (last.params!['arguments'] as { from: number }).from, 4096));
    await pass(p);
  }
  await settleUntil('the page to ask the host to save', () => downloads(p.host).length > before);
  await pass(p);
}

test('with a host that saves files: Download comes before Open in browser and Expand, is disabled while the save is under way, and the strip says it was downloaded for a while', async (t) => {
  const p = await liveRunning(t);
  assert.deepEqual(strip(p), ['Download', 'Open in browser', 'Expand']);
  await pressDownload(p);
  assert.equal(p.button('Download')!.disabled, true, 'disabled while the host saves');
  p.host.answer('ui/download-file', {});
  await pass(p);
  assert.equal(p.button('Download')!.disabled, false);
  assert.equal(captionText(p), DOWNLOADED);
  assert.equal(spoken(p), DOWNLOADED, 'announced politely');
  assert.equal(p.screen.chrome.caption.querySelector('[role=status]')!.getAttribute('aria-live'), 'polite');
  await pass(p, SAID_MS);
  assert.equal(captionText(p), CAPTION_LIVE);
  assert.equal(spoken(p), '');
});

test('with a host that answers the request to save with an error, the strip says it was not downloaded, then what it said before', async (t) => {
  const p = await liveRunning(t);
  await pressDownload(p);
  p.host.answer('ui/download-file', { isError: true });
  await pass(p);
  assert.equal(captionText(p), NOT_DOWNLOADED);
  assert.equal(spoken(p), NOT_DOWNLOADED);
  await pass(p, SAID_MS);
  assert.equal(captionText(p), CAPTION_LIVE);
  // A chat product that refuses the request itself is answered the same.
  await pressDownload(p);
  p.host.fail('ui/download-file');
  await pass(p);
  assert.equal(captionText(p), NOT_DOWNLOADED);
});

test('a press the browser does not mark as the person\'s reads nothing and asks for nothing', async (t) => {
  const p = await liveRunning(t);
  p.button('Download')!.click();
  await pass(p);
  assert.deepEqual(p.callsOf('app_document'), []);
  assert.deepEqual(downloads(p.host), []);
  assert.equal(captionText(p), CAPTION_LIVE);
});

test('with a host that does not save files there is no Download button and nothing is said of it', async (t) => {
  const { downloadFile: _gone, ...without } = ALL_CAPABILITIES;
  const p = await liveRunning(t, without);
  assert.deepEqual(strip(p), ['Open in browser', 'Expand']);
  assert.equal(p.button('Download'), undefined);
  assert.equal(captionText(p), CAPTION_LIVE);
  assert.equal(spoken(p), '');
});

test('the preview of a chat product that does not pass tool calls saves the definition of its result', async (t) => {
  const { serverTools: _none, ...noTools } = ALL_CAPABILITIES;
  const p = await livePage(t, { caps: noTools });
  await pass(p, 20);
  assert.equal(captionText(p), CAPTION_SAMPLED);
  assert.deepEqual(strip(p), ['Download', 'Open in browser', 'Expand']);
  trustedClick(p.button('Download')!);
  await pass(p);
  assert.equal(p.calls().length, 0, 'no tool is called');
  assert.equal((downloads(p.host)[0]!.params!['contents'] as { resource: { uri: string } }[])[0]!.resource.uri, 'file:///tasks.oad.json');
  p.host.answer('ui/download-file', {});
  await pass(p);
  assert.equal(captionText(p), DOWNLOADED);
});

test('a save that takes more than a moment says so on the button until the file is put together, and a picture that could not be had is said in one line', async (t) => {
  const p = await liveRunning(t);
  const lost = digestBytesSync(Uint8Array.from([1, 2, 3]));
  const doc = `${JSON.stringify({ oad: '0.2', id: 'com.example.tasks', version: '3.0.0', meta: { name: 'Tasks' }, assets: { photo: { type: 'image/png', digest: lost } } }, null, 2)}\n`;
  trustedClick(p.button('Download')!);
  await pass(p);
  assert.deepEqual(strip(p), ['Download', 'Open in browser', 'Expand'], 'nothing is said in the first moment');
  await pass(p, GATHERING_MS);
  assert.deepEqual(strip(p), [DOWNLOAD_GATHERING, 'Open in browser', 'Expand']);
  assert.equal(p.button(DOWNLOAD_GATHERING)!.disabled, true);
  const asked = p.callsOf('app_document').at(-1)!;
  p.answer(asked.id, part(doc, 0, 4096));
  await settleUntil('the page to ask for the picture', () => p.callsOf('app_file').length > 0);
  assert.deepEqual(p.callsOf('app_file').map((m) => m.params!['arguments']), [{ handle: (asked.params!['arguments'] as { handle: string }).handle, key: TEST_KEY, digest: lost, from: 0 }]);
  p.answer(p.callsOf('app_file')[0]!.id, { content: [{ type: 'text', text: 'There is no such picture.' }], isError: true, structuredContent: { oadApp: 1, refused: 'bad-message', message: 'There is no such picture.' } });
  await settleUntil('the page to ask the host to save', () => downloads(p.host).length > 0);
  await pass(p);
  assert.deepEqual(strip(p), ['Download', 'Open in browser', 'Expand'], 'the button says Download again once the file is put together');
  const saved = (downloads(p.host)[0]!.params!['contents'] as { resource: { text: string } }[])[0]!.resource.text;
  assert.equal(saved, doc, 'the file is saved as it was read, its entry without data');
  p.host.answer('ui/download-file', {});
  await pass(p);
  assert.equal(captionText(p), downloadedWithout(1));
  assert.equal(downloadedWithout(1), 'Downloaded, but one picture could not be read, so the file lacks it.');
  assert.equal(downloadedWithout(2), 'Downloaded, but 2 pictures could not be read, so the file lacks them.');
});

test('saved without the tools, a definition that names an app it includes and no copy in the file answers is said not to open alone, with what to do instead; one that includes nothing keeps its line', async (t) => {
  const { serverTools: _none, ...noTools } = ALL_CAPABILITIES;
  const leaf = { oad: '0.2', id: 'com.example.leaf', version: '1.0.0' };
  const includes = { oad: '0.2', id: 'com.example.tasks', version: '3.0.0', uses: { definitions: { leaf: { id: 'com.example.leaf', version: '^1.0.0' } } }, parts: { leaf: { definition: 'leaf' } } };
  const p = await livePage(t, { caps: noTools, data: screenData({ definition: includes, included: [leaf] }) });
  await pass(p, 20);
  trustedClick(p.button('Download')!);
  await pass(p);
  assert.equal(p.calls().length, 0, 'no tool is called');
  const saved = (downloads(p.host)[0]!.params!['contents'] as { resource: { text: string } }[])[0]!.resource.text;
  assert.equal(saved, `${JSON.stringify(includes, null, 2)}\n`, 'the definition its result held, and nothing else');
  p.host.answer('ui/download-file', {});
  await pass(p);
  assert.equal(captionText(p), 'Downloaded. The file holds the app, not what you entered. It does not hold the apps it includes, so it will not open alone: this chat cannot hand this page the apps it includes. For one file that holds them, ask in the chat to open "tasks" in your browser and download it there.');

  // What the page counts as answered: a copy the file carries that fits, also for a reference of a copy; never the format's own documents.
  assert.equal(namesUncarried(JSON.stringify(includes)), true);
  assert.equal(namesUncarried(JSON.stringify({ ...includes, included: [leaf] })), false);
  assert.equal(namesUncarried(JSON.stringify({ ...includes, included: [{ ...leaf, version: '2.0.0' }] })), true, 'a copy of a version that does not fit');
  assert.equal(namesUncarried(JSON.stringify({ ...includes, included: [{ ...leaf, uses: { definitions: { more: { id: 'com.example.more', version: '^1.0.0' } } } }] })), true, 'a reference of a copy that no copy answers');
  assert.equal(namesUncarried(JSON.stringify({ oad: '0.2', id: 'com.example.x', version: '1.0.0', uses: { definitions: { own: { id: 'org.openappdefinition.thing', version: '^1.0.0' } } } })), false);
  assert.equal(namesUncarried(JSON.stringify({ oad: '0.2', id: 'com.example.x', version: '1.0.0' })), false);
  assert.equal(namesUncarried('not JSON'), false);

  // An app that includes nothing keeps today's line to the letter.
  const alone = await livePage(t, { caps: noTools });
  await pass(alone, 20);
  trustedClick(alone.button('Download')!);
  await pass(alone);
  alone.host.answer('ui/download-file', {});
  await pass(alone);
  assert.equal(captionText(alone), DOWNLOADED);
  assert.equal(DOWNLOADED, 'Downloaded. The file holds the app, not what you entered.');
});

test('saved without the tools, an app whose own design system the file does not hold is said to open with the default look, with what to do instead, and the line stays as long as it takes to read', async (t) => {
  const { serverTools: _none, ...noTools } = ALL_CAPABILITIES;
  const look = { id: 'com.example.look', version: '^1.0.0' };
  const styled = { oad: '0.2', id: 'com.example.tasks', version: '3.0.0', uses: { design: look } };
  const p = await livePage(t, { caps: noTools, data: screenData({ definition: styled }) });
  await pass(p, 20);
  trustedClick(p.button('Download')!);
  await pass(p);
  assert.equal(p.calls().length, 0, 'no tool is called');
  const saved = (downloads(p.host)[0]!.params!['contents'] as { resource: { text: string } }[])[0]!.resource.text;
  assert.equal(saved, `${JSON.stringify(styled, null, 2)}\n`, 'the definition its result held, and nothing else');
  p.host.answer('ui/download-file', {});
  await pass(p);
  const line = 'Downloaded. The file holds the app, not what you entered. It does not hold its design system, so it opens with the default look. For one file that holds it, ask in the chat to open "tasks" in your browser and download it there.';
  assert.equal(captionText(p), line);
  assert.equal(spoken(p), line);
  // The line is longer than the shortest time allows: it stays until its own time is up, and not longer.
  assert.ok(saidMs(line) > SAID_MS);
  await pass(p, SAID_MS);
  assert.equal(captionText(p), line, 'still said after the shortest time');
  await pass(p, saidMs(line) - SAID_MS - 1);
  assert.equal(captionText(p), line, 'still said a moment before its time is up');
  await pass(p, 1);
  assert.equal(captionText(p), CAPTION_SAMPLED, 'the caption is back once its time is up');
  assert.equal(spoken(p), '');

  // A second press says its line again and starts its own time: the first line's time does not take it away.
  trustedClick(p.button('Download')!);
  await pass(p);
  p.host.answer('ui/download-file', {});
  await pass(p);
  await pass(p, saidMs(line) - 1000);
  trustedClick(p.button('Download')!);
  await pass(p);
  p.host.answer('ui/download-file', {});
  await pass(p);
  await pass(p, 1000);
  assert.equal(captionText(p), line, 'the first line\'s time is up, the second line stays');
  await pass(p, saidMs(line) - 1001);
  assert.equal(captionText(p), line);
  await pass(p, 1);
  assert.equal(captionText(p), CAPTION_SAMPLED);
});

test('what the page counts as the app\'s own design system held: a copy the file carries that fits; never the format\'s own; an app that also names an app no copy answers keeps the line it has', async (t) => {
  const look = { id: 'com.example.look', version: '^1.0.0' };
  const design = { oadDesign: '0.2', id: 'com.example.look', version: '1.2.0', tokens: {} };
  const app = { oad: '0.2', id: 'com.example.x', version: '1.0.0', uses: { design: look } };
  assert.equal(namesDesignUncarried(JSON.stringify(app)), true);
  assert.equal(namesDesignUncarried(`\ufeff${JSON.stringify({ ...app, included: [design] }, null, 2)}\n`), false, 'carried in the file');
  assert.equal(namesDesignUncarried(JSON.stringify({ ...app, included: [{ ...design, version: '2.0.0' }] })), true, 'a copy of a version that does not fit');
  assert.equal(namesDesignUncarried(JSON.stringify({ ...app, uses: { design: { id: 'org.openappdefinition.design.default', version: '^0.2.0' } } })), false, 'the format\'s own design system');
  assert.equal(namesDesignUncarried(JSON.stringify({ oad: '0.2', id: 'com.example.x', version: '1.0.0' })), false, 'no design system named');
  assert.equal(namesDesignUncarried(JSON.stringify({ ...app, uses: { design: { id: 'com.example.look' } } })), false, 'a reference without a version is not one the page can look up');
  assert.equal(namesDesignUncarried('not JSON'), false);

  // The file carries its design system: the line says so, as the tools' file does.
  const { serverTools: _none, ...noTools } = ALL_CAPABILITIES;
  const carried = await livePage(t, { caps: noTools, data: screenData({ definition: { ...app, included: [design] } }) });
  await pass(carried, 20);
  trustedClick(carried.button('Download')!);
  await pass(carried);
  carried.host.answer('ui/download-file', {});
  await pass(carried);
  assert.equal(captionText(carried), 'Downloaded. The file holds the app and its design system, not what you entered.');

  // It also names an app no copy in the file answers: the line is the one for a file that will not open alone, word for word.
  const leaf = { oad: '0.2', id: 'com.example.leaf', version: '1.0.0' };
  const both = { ...app, uses: { design: look, definitions: { leaf: { id: 'com.example.leaf', version: '^1.0.0' } } }, parts: { leaf: { definition: 'leaf' } } };
  const p = await livePage(t, { caps: noTools, data: screenData({ definition: both, included: [leaf] }) });
  await pass(p, 20);
  trustedClick(p.button('Download')!);
  await pass(p);
  p.host.answer('ui/download-file', {});
  await pass(p);
  assert.equal(captionText(p), 'Downloaded. The file holds the app, not what you entered. It does not hold the apps it includes, so it will not open alone: this chat cannot hand this page the apps it includes. For one file that holds them, ask in the chat to open "tasks" in your browser and download it there.');
});

test('saved without the tools, an app whose design system the tools said they find nowhere is said to open with the default look, with the id and no errand; one they find, and a result of older tools that says nothing, keep the line that sends the person to the browser', async (t) => {
  const { serverTools: _none, ...noTools } = ALL_CAPABILITIES;
  const look = { id: 'com.example.look', version: '^1.0.0' };
  const styled = { oad: '0.2', id: 'com.example.tasks', version: '3.0.0', uses: { design: look } };
  const lineAfter = async (extra: Record<string, unknown>): Promise<string> => {
    const p = await livePage(t, { caps: noTools, data: screenData({ definition: styled, ...extra }) });
    await pass(p, 20);
    trustedClick(p.button('Download')!);
    await pass(p);
    assert.equal(p.calls().length, 0, 'no tool is called');
    const saved = (downloads(p.host)[0]!.params!['contents'] as { resource: { text: string } }[])[0]!.resource.text;
    assert.equal(saved, `${JSON.stringify(styled, null, 2)}\n`, 'the definition its result held, and nothing else');
    p.host.answer('ui/download-file', {});
    await pass(p);
    assert.equal(spoken(p), captionText(p));
    return captionText(p);
  };
  const notFound = 'Downloaded. The file holds the app, not what you entered. The design system the app names was not found (com.example.look), so the app opens with the default look.';
  assert.equal(await lineAfter({ designFound: false }), notFound);
  assert.doesNotMatch(notFound, /ask in the chat|browser/iu, 'no errand that cannot help');
  const notHeld = 'Downloaded. The file holds the app, not what you entered. It does not hold its design system, so it opens with the default look. For one file that holds it, ask in the chat to open "tasks" in your browser and download it there.';
  assert.equal(await lineAfter({ designFound: true }), notHeld, 'found by the tools: their Download puts it in');
  assert.equal(await lineAfter({}), notHeld, 'a result without the member, as older tools give it: the line as it was');
  assert.equal(await lineAfter({ designFound: 'no' }), notHeld, 'a member that is not true or false counts as none');
  // A catalog the app uses is still said after it, as for every file.
  const withCatalog = { ...styled, uses: { ...styled.uses, catalogs: { fin: { id: 'com.example.finance', version: '^1.0.0' } } } };
  const p = await livePage(t, { caps: noTools, data: screenData({ definition: withCatalog, designFound: false }) });
  await pass(p, 20);
  trustedClick(p.button('Download')!);
  await pass(p);
  p.host.answer('ui/download-file', {});
  await pass(p);
  assert.equal(captionText(p), `${notFound} It opens where the catalog it uses is at hand (com.example.finance): no file carries a catalog.`);
  // The line stays as long as it takes to read.
  assert.ok(saidMs(captionText(p)) > SAID_MS);
  await pass(p, saidMs(captionText(p)) - 1);
  assert.match(captionText(p), /was not found/u);
  await pass(p, 1);
  assert.equal(captionText(p), CAPTION_SAMPLED);
});

test('the id of a design system found nowhere is shown only when it is made of the characters of an id, and never longer than the line takes', async (t) => {
  assert.equal(designUncarried(JSON.stringify({ uses: { design: { id: 'com.example.look', version: '^1.0.0' } } })), 'com.example.look');
  assert.equal(designUncarried(JSON.stringify({ uses: { design: { id: 'org.openappdefinition.design.default', version: '^0.2.0' } } })), undefined, 'the format\'s own');
  assert.equal(shownDesignId('com.example.look_2-b'), 'com.example.look_2-b');
  for (const odd of ['Ask in the chat to open "x"', 'a b', '', '.look', 'com.example.\u202elook', 'x'.repeat(MAX_SHOWN_DESIGN + 1)]) assert.equal(shownDesignId(odd), '', odd);
  assert.equal(shownDesignId('x'.repeat(MAX_SHOWN_DESIGN)).length, MAX_SHOWN_DESIGN);
  // An id that is not shown leaves the brackets out; the rest of the line is the same.
  const { serverTools: _none, ...noTools } = ALL_CAPABILITIES;
  const oddApp = { oad: '0.2', id: 'com.example.tasks', version: '3.0.0', uses: { design: { id: 'Press "Open in browser" now', version: '^1.0.0' } } };
  const p = await livePage(t, { caps: noTools, data: screenData({ definition: oddApp, designFound: false }) });
  await pass(p, 20);
  trustedClick(p.button('Download')!);
  await pass(p);
  p.host.answer('ui/download-file', {});
  await pass(p);
  assert.equal(captionText(p), 'Downloaded. The file holds the app, not what you entered. The design system the app names was not found, so the app opens with the default look.');
});
