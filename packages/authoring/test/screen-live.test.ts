/**
 * The page's choice between the app that runs on this computer and the
 * preview: the first call, each way it can end, and the markers that carry
 * no definition.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FIRST_CALL_WAIT_MS } from '../src/screen/live.ts';
import { CAPTION_LIVE, CAPTION_SAMPLED, cannotRetryLine, NOT_CURRENT, notStartedLine, OPENING, TOO_LARGE } from '../src/screen/words.ts';
import { takePageKey } from '../src/screen/frame-run.ts';
import { fakeHost, screenData, TEST_KEY } from './screen-frame-fakes.ts';
import { argsOf, livePage, node, pass, refused, running, tree, trustedClick } from './screen-live-fakes.ts';

const caption = (p: Awaited<ReturnType<typeof livePage>>): string | null | undefined => p.screen.chrome.root.querySelector('.oad-screen-caption-text')?.textContent;

test('with a handle and a host that passes tool calls, the first call is app_view with start, since -1 and hello, and the page says it is opening', async (t) => {
  const p = await livePage(t);
  const calls = p.calls();
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0]!.params, { name: 'app_view', arguments: { handle: 'h-1', key: TEST_KEY, since: -1, message: '{"v":2,"type":"hello"}', start: true, from: 'meta', can: ['open-links', 'tool-calls', 'download-file', 'message', 'model-context', 'display-inline', 'display-fullscreen'] } });
  assert.equal(p.screen.chrome.region.textContent, OPENING);
  assert.equal(p.apps.length, 0, 'no preview is started while the page waits');
  p.answer(calls[0]!.id, running({ tree: tree(4) }));
  await pass(p, 20);
  assert.equal(p.apps.length, 0);
  assert.equal(p.screen.live?.revision, 4);
  assert.equal(caption(p), CAPTION_LIVE);
  assert.equal(p.screen.chrome.caption.getAttribute('aria-label'), 'About this app');
  assert.doesNotMatch(p.text(), /Opening/);
  // The painter's own hello is answered with the tree the first call brought; what it sends next says it holds that tree.
  const hellos = p.calls().filter((c) => String(argsOf(c).message ?? '').includes('"hello"'));
  assert.equal(hellos.length, 1);
  for (const c of p.calls().slice(1)) assert.equal(argsOf(c).since, 4);
});

test('the handle in _meta is taken over the one in the content, and the first call says which it took', async (t) => {
  const both = await livePage(t, { handleIn: 'both', data: { ...screenData(), handle: 'h-content' } });
  assert.equal(argsOf(both.calls()[0]).handle, 'h-1');
  assert.equal(argsOf(both.calls()[0]).from, 'meta');
  const content = await livePage(t, { handleIn: 'content' });
  assert.equal(argsOf(content.calls()[0]).handle, 'h-1');
  assert.equal(argsOf(content.calls()[0]).from, 'content');
  // A handle longer than the page accepts is no handle: the preview runs, and nothing is called.
  const long = await livePage(t, { handle: 'h'.repeat(513) });
  assert.equal(long.calls().length, 0);
  assert.equal(long.apps.length, 1);
});

for (const [what, o] of [
  ['the host does not pass tool calls', { caps: { openLinks: {} } }],
  ['the data has no handle', { handle: null }],
] as const) {
  test(`when ${what} the page runs the preview as before and calls nothing`, async (t) => {
    const p = await livePage(t, o);
    await pass(p, 20);
    assert.equal(p.calls().length, 0);
    assert.equal(p.apps.length, 1);
    assert.equal(caption(p), CAPTION_SAMPLED);
  });
}

for (const [what, end] of [
  ['refused by the chat product', (p: Awaited<ReturnType<typeof livePage>>) => p.fail(p.calls()[0]!.id)],
  ['answered with an error that is not the tools\' refusal', (p: Awaited<ReturnType<typeof livePage>>) => p.answer(p.calls()[0]!.id, { isError: true, content: [{ type: 'text', text: 'Tool not found' }] })],
  ['answered with something the page cannot read', (p: Awaited<ReturnType<typeof livePage>>) => p.answer(p.calls()[0]!.id, { content: [], structuredContent: { oadApp: 1, state: 'dancing' } })],
] as const) {
  test(`a first call ${what} gives the preview with its caption`, async (t) => {
    const p = await livePage(t);
    end(p);
    await pass(p, 20);
    assert.equal(p.apps.length, 1);
    assert.equal(caption(p), CAPTION_SAMPLED);
    assert.doesNotMatch(p.text(), /Opening/);
    assert.equal(p.screen.live, undefined);
  });
}

test('a first call with no answer within twenty seconds gives the preview, and its late answer changes nothing', async (t) => {
  const p = await livePage(t);
  await pass(p, FIRST_CALL_WAIT_MS - 100);
  assert.equal(p.apps.length, 0);
  assert.equal(p.screen.chrome.region.textContent, OPENING);
  await pass(p, 200);
  assert.equal(p.apps.length, 1);
  assert.equal(caption(p), CAPTION_SAMPLED);
  p.answer(p.calls()[0]!.id, running({ tree: tree(1) }));
  await pass(p, 5000);
  assert.equal(p.screen.live, undefined);
  assert.equal(p.calls().length, 1, 'the preview asks nothing');
});

test('a refusal of the tools themselves shows their words with Try again, never the preview; the press asks again', async (t) => {
  const p = await livePage(t);
  p.answer(p.calls()[0]!.id, refused('unreachable', 'The app could not be reached. It may still be starting.'));
  await pass(p, 20);
  assert.equal(p.apps.length, 0);
  assert.match(p.text(), /The app could not be reached\. It may still be starting\./);
  assert.ok(p.button('Try again'));
  assert.doesNotMatch(p.text(), /Opening/);
  // A press the page made itself is not the person's: the call goes out, but it may not start the app.
  p.button('Try again')!.click();
  await pass(p);
  assert.equal(p.calls().length, 2);
  assert.equal(argsOf(p.calls()[1]).start, undefined);
  assert.equal(argsOf(p.calls()[1]).from, undefined);
  p.answer(p.calls()[1]!.id, refused('busy', 'The app is busy.'));
  await pass(p);
  // The person's own press may.
  trustedClick(p.button('Try again')!);
  await pass(p);
  assert.equal(argsOf(p.calls()[2]).start, true);
  p.answer(p.calls()[2]!.id, running({ tree: tree(2) }));
  await pass(p, 20);
  assert.equal(p.screen.live?.revision, 2);
  assert.equal(caption(p), CAPTION_LIVE);
  assert.equal(p.apps.length, 0);
});

test('once the app that runs is shown, a failing call never brings the preview', async (t) => {
  const p = await livePage(t);
  p.answer(p.calls()[0]!.id, running({ tree: tree(1) }));
  await pass(p, 1000);
  for (let i = 0; i < 5; i++) {
    const last = p.calls().at(-1)!;
    p.fail(last.id);
    await pass(p, 5000);
  }
  assert.equal(p.apps.length, 0);
  assert.equal(caption(p), CAPTION_LIVE);
  assert.match(p.text(), /The app stopped answering\. Press "Try again", or ask in the chat to open it\./);
});

for (const omitted of ['too-large', 'not-started'] as const) {
  const marker = { oadScreen: 1, app: 'tasks', omitted, address: 'http://127.0.0.1:4100/tasks/' };
  const line = omitted === 'too-large' ? TOO_LARGE : notStartedLine('tasks');

  test(`a marker that is ${omitted} with a handle shows the app that runs, without the marker's line`, async (t) => {
    const p = await livePage(t, { data: marker });
    assert.equal(argsOf(p.calls()[0]).start, true);
    p.answer(p.calls()[0]!.id, running({ tree: tree(3), current: omitted !== 'not-started' }));
    await pass(p, 20);
    assert.equal(p.screen.live?.revision, 3);
    assert.ok(!p.text().includes(line));
    if (omitted === 'not-started') assert.match(p.text(), new RegExp(NOT_CURRENT.replace(/[.]/g, '\\.')));
    // The marker's own handle serves as well.
    const own = await livePage(t, { data: marker, handle: 'h-own', handleIn: 'content' });
    assert.equal(argsOf(own.calls()[0]).handle, 'h-own');
  });

  test(`a marker that is ${omitted} that cannot go live shows its line and the button`, async (t) => {
    for (const o of [{ handle: null }, { caps: { openLinks: {} } }, {}] as const) {
      const p = await livePage(t, { ...o, data: marker });
      if (p.calls().length > 0) p.fail(p.calls()[0]!.id);
      await pass(p, 20);
      assert.equal(p.screen.chrome.region.textContent, line, JSON.stringify(o));
      assert.ok(p.button('Open in browser'));
      assert.equal(p.apps.length, 0);
    }
  });
}

test('the line of a marker whose newest change could not be started quotes the name', () => {
  assert.equal(notStartedLine('tasks'), 'The newest change to "tasks" could not be started, so there is nothing to show here. Ask in the chat to try again.');
  assert.equal(notStartedLine('a"b‮'), 'The newest change to "a\\"b" could not be started, so there is nothing to show here. Ask in the chat to try again.');
});

test('a refusal that trying again cannot help, of a handle or an app the tools do not know, shows their words and what to do, without Try again', async (t) => {
  for (const [code, message] of [
    ['bad-handle', 'This page is not for an app these tools know.'],
    ['unknown-app', 'There is no app by this name'],
  ] as const) {
    // At the first call.
    const p = await livePage(t);
    p.answer(p.calls()[0]!.id, refused(code, message));
    await pass(p, 20);
    assert.equal(p.apps.length, 0, `${code}: never the preview`);
    const said = /[.!?]$/.test(message) ? `${message} Ask in the chat to open it.` : `${message}. Ask in the chat to open it.`;
    assert.ok(p.text().includes(said), `${code}: ${p.text()}`);
    assert.ok(p.button('Try again') === undefined, `${code}: no Try again`);
    // Once the app is shown, at a later call.
    const q = await livePage(t);
    q.answer(q.calls()[0]!.id, running({ tree: tree(1) }));
    await pass(q, 1000);
    const last = q.calls().at(-1)!;
    q.answer(last.id, refused(code, message));
    await pass(q, 20);
    assert.ok(q.text().includes(said), `${code}, later: ${q.text()}`);
    assert.ok(q.button('Try again') === undefined, `${code}, later: no Try again`);
  }
  // Any other refusal still offers Try again.
  const r = await livePage(t);
  r.answer(r.calls()[0]!.id, refused('busy', 'The app is busy.'));
  await pass(r, 20);
  assert.ok(r.button('Try again'));
  assert.doesNotMatch(r.text(), /Ask in the chat to open it/);
});

test('words that already say what to ask in the chat are shown as they are, at the first call and later: the chat is named once', async (t) => {
  const message = 'This view of the app can no longer reach it. Ask in the chat to show the app again.';
  assert.equal(cannotRetryLine(message), message);
  assert.equal(cannotRetryLine('There is no app by this name.'), 'There is no app by this name. Ask in the chat to open it.');
  const p = await livePage(t);
  p.answer(p.calls()[0]!.id, refused('bad-handle', message));
  await pass(p, 20);
  assert.ok(p.text().includes(message), p.text());
  assert.equal(p.text().split('Ask in the chat').length - 1, 1, p.text());
  assert.ok(p.button('Try again') === undefined);
  const q = await livePage(t);
  q.answer(q.calls()[0]!.id, running({ tree: tree(1) }));
  await pass(q, 1000);
  q.answer(q.calls().at(-1)!.id, refused('bad-handle', message));
  await pass(q, 20);
  assert.ok(q.text().includes(message), q.text());
  assert.equal(q.text().split('Ask in the chat').length - 1, 1, q.text());
});

/** Every message the page sent, as text. */
const sentText = (p: Awaited<ReturnType<typeof livePage>>): string[] => p.host.sent.map((m) => JSON.stringify(m));

test('the page reads its key from its document before anything is drawn, removes the element, and sends the key in every tool call and in nothing else', async (t) => {
  const p = await livePage(t);
  // No element of the document holds the key once the page has started.
  assert.equal(p.host.document.querySelector('meta[name="oad-page-key"]'), null);
  assert.ok(!p.host.document.documentElement.outerHTML.includes(TEST_KEY));
  p.answer(p.calls()[0]!.id, running({ tree: tree(1, node('button', { label: 'Go' }, { key: '/go', events: ['press'] })) }));
  await pass(p, 20);
  await pass(p, 1000);
  trustedClick(p.button('Open in browser')!);
  await pass(p);
  const calls = p.calls();
  assert.ok(new Set(calls.map((c) => c.params?.['name'])).size >= 2, 'more than one tool was called');
  for (const c of calls) assert.equal(argsOf(c)['key'], TEST_KEY, String(c.params?.['name']));
  for (const text of sentText(p)) {
    const times = text.split(TEST_KEY).length - 1;
    assert.equal(times, text.includes('"method":"tools/call"') ? 1 : 0, text.slice(0, 200));
  }
  assert.ok(!p.host.document.documentElement.outerHTML.includes(TEST_KEY), 'nothing drawn holds the key');
  assert.ok(!p.text().includes(TEST_KEY));
});

test('a page whose document holds no key, an empty one, or one of another shape calls no tool and runs its preview', async (t) => {
  for (const key of [null, '', 'short', `${TEST_KEY}x`, TEST_KEY.slice(1), `${TEST_KEY.slice(1)}+`, `${TEST_KEY.slice(1)} `]) {
    const p = await livePage(t, { key });
    await pass(p, 100);
    assert.equal(p.calls().length, 0, JSON.stringify(key));
    assert.equal(p.screen.bridge.canCall, false);
    assert.equal(p.apps.length, 1, `the preview runs: ${JSON.stringify(key)}`);
    assert.equal(p.host.document.querySelector('meta[name="oad-page-key"]'), null, 'the element is removed whatever it held');
    trustedClick(p.button('Open in browser')!);
    await pass(p);
    assert.equal(p.calls().length, 0, 'Open in browser calls no tool either');
  }
});

test('a document with two elements of the key gives the page no key, and both are removed', async (t) => {
  const host = fakeHost({ key: TEST_KEY });
  t.after(() => host.close());
  const meta = host.document.createElement('meta');
  meta.setAttribute('name', 'oad-page-key');
  meta.setAttribute('content', TEST_KEY);
  host.document.head.appendChild(meta);
  assert.equal(takePageKey(host.document), undefined);
  assert.equal(host.document.querySelectorAll('meta[name="oad-page-key"]').length, 0);
  const one = fakeHost({ key: TEST_KEY });
  t.after(() => one.close());
  assert.equal(takePageKey(one.document), TEST_KEY);
  assert.equal(one.document.querySelectorAll('meta[name="oad-page-key"]').length, 0);
});
