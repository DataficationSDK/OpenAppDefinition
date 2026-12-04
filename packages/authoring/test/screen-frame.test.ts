import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PAGE_NOTIFICATIONS, PAGE_REQUESTS } from '../src/screen/bridge.ts';
import { isScreenData, isScreenMarker, MAX_DATA_CHARS, MAX_DATA_DEPTH, measureData, runScreen } from '../src/screen/frame-run.ts';
import type { Screen } from '../src/screen/frame-run.ts';
import { LINE_SHOWN_MS, lineMs, MAX_SHOWN, MAX_SHOWN_MS, MAX_WAITING, SHOWN_MS_PER_CHAR } from '../src/screen/frame-lines.ts';
import { createChrome, NOTICE_PRESS_MS } from '../src/screen/frame.ts';
import type { StartApp } from '../src/screen/types.ts';
import { CAPTION_PLAIN, CAPTION_SAMPLED, CODE_LINE, QUIET_CANCELLED, QUIET_ERROR, QUIET_NO_HOST, QUIET_NOTHING, TOO_LARGE } from '../src/screen/words.ts';
import { ALL_CAPABILITIES, fakeHost, fakeStart, hostContext, initializeResult, manualClock, screenData, settle, TEST_KEY } from './screen-frame-fakes.ts';
import type { FakeApp, FakeHost, ManualClock } from './screen-frame-fakes.ts';

type T = { after(fn: () => Promise<void>): void };

interface Setup {
  host: FakeHost;
  clock: ManualClock;
  screen: Screen;
  apps: FakeApp[];
  /** Makes the page's root report this height from now on. */
  setHeight(h: number): void;
  heights(): number[];
  text(): string;
}

/**
 * The page with a tool result. With `handle`, the result carries one in its `_meta`, and the chat product refuses the
 * page's first call, so that the page shows the preview with a handle to call the tools with.
 */
async function setup(t: T, o: { caps?: Record<string, unknown>; ctx?: Record<string, unknown>; data?: unknown; result?: Record<string, unknown> | 'none'; sampled?: boolean; start?: StartApp; before?: (h: FakeHost) => void; handle?: string } = {}): Promise<Setup> {
  const host = fakeHost();
  t.after(() => host.close());
  o.before?.(host);
  const clock = manualClock();
  const fake = fakeStart({ sampled: o.sampled ?? true });
  const screen = runScreen({ window: host.window as unknown as Window, startApp: o.start ?? fake.start, clock, parent: host.parent });
  let height = 200;
  (screen.chrome.root as unknown as { getBoundingClientRect: () => { height: number } }).getBoundingClientRect = () => ({ height });
  host.answer('ui/initialize', initializeResult(o.caps ?? ALL_CAPABILITIES, o.ctx ?? hostContext()));
  await settle();
  if (o.result !== 'none') {
    host.deliver({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: o.result ?? { content: [{ type: 'text', text: 'Saved.' }], structuredContent: o.data ?? screenData(), ...(o.handle !== undefined ? { _meta: { 'org.openappdefinition/handle': o.handle } } : {}) } });
  }
  await settle();
  if (o.handle !== undefined && host.sent.some((m) => m.method === 'tools/call')) {
    host.fail('tools/call');
    await settle();
  }
  await clock.advance(20);
  return {
    host,
    clock,
    screen,
    apps: fake.apps,
    setHeight: (h) => {
      height = h;
    },
    heights: () => host.sent.filter((s) => s.method === 'ui/notifications/size-changed').map((s) => s.params!['height'] as number),
    text: () => (screen.chrome.root.textContent ?? '').replace(/\s+/g, ' ').trim(),
  };
}

function buttons(s: Setup): HTMLButtonElement[] {
  return [...s.screen.chrome.root.querySelectorAll('button')] as HTMLButtonElement[];
}
function buttonNamed(s: Setup, label: string): HTMLButtonElement | undefined {
  return buttons(s).find((b) => b.textContent === label && !b.hidden);
}
async function press(s: Setup, label: string): Promise<void> {
  const b = buttonNamed(s, label);
  assert.ok(b, `no button ${label}`);
  b.click();
  await settle();
}

for (const [what, o, line] of [
  ['the tool answered with an error', { result: { isError: true, content: [{ type: 'text', text: 'no' }], structuredContent: screenData() } }, QUIET_ERROR],
  ['the result has no screen data', { result: { content: [{ type: 'text', text: 'ok' }] } }, QUIET_NOTHING],
  ['the data is not screen data', { data: { oadScreen: 2, app: 'tasks', definition: {} } }, QUIET_NOTHING],
  ['the data has no definition', { data: { oadScreen: 1, app: 'tasks' } }, QUIET_NOTHING],
] as const) {
  test(`when ${what} the page is one quiet line and nothing else`, async (t) => {
    const s = await setup(t, o as Parameters<typeof setup>[1]);
    assert.equal(s.text(), line);
    assert.equal(s.screen.chrome.root.children.length, 1);
    assert.equal(s.screen.chrome.root.querySelector('button'), null);
    assert.equal(s.apps.length, 0);
    assert.deepEqual(s.heights(), [200]);
  });
}

test('when the call was cancelled the page says so quietly', async (t) => {
  const s = await setup(t, { result: 'none' });
  s.host.deliver({ jsonrpc: '2.0', method: 'ui/notifications/tool-cancelled', params: { reason: 'user action' } });
  await s.clock.advance(20);
  assert.equal(s.text(), QUIET_CANCELLED);
  assert.equal(s.apps.length, 0);
});

test('without a host the page says it has nothing to show and sends nothing more', async (t) => {
  const host = fakeHost();
  t.after(() => host.close());
  const clock = manualClock();
  const fake = fakeStart();
  const screen = runScreen({ window: host.window as unknown as Window, startApp: fake.start, clock, parent: host.parent });
  await clock.advance(3000);
  assert.equal((screen.chrome.root.textContent ?? '').trim(), QUIET_NO_HOST);
  assert.equal(screen.chrome.root.querySelector('button'), null);
  await clock.advance(10_000);
  assert.deepEqual(host.methods(), ['ui/initialize']);
});

test('the caption says what answers for the services', async (t) => {
  const a = await setup(t, { sampled: true });
  assert.ok(a.screen.chrome.caption.textContent!.startsWith(CAPTION_SAMPLED));
  const b = await setup(t, { sampled: false });
  assert.ok(b.screen.chrome.caption.textContent!.startsWith(CAPTION_PLAIN));
  assert.equal(b.screen.chrome.caption.hidden, false);
  assert.equal(b.screen.chrome.caption.getAttribute('aria-label'), 'About this preview');
});

test('the app is started in the region with the host\'s mode, locale and time zone', async (t) => {
  const s = await setup(t);
  const app = s.apps[0]!;
  assert.equal(s.apps.length, 1);
  assert.deepEqual(app.data, screenData());
  assert.equal(app.options?.mode, 'dark');
  assert.equal(app.options?.locale, 'en-US');
  assert.equal(app.options?.timeZone, 'America/New_York');
  assert.ok(s.screen.chrome.region.textContent?.includes('The app is drawn here.'));
  assert.equal(s.screen.chrome.root.getAttribute('data-mode'), 'dark');
  // The region comes first, then the lines and the strip: the app draws inside its own element only.
  assert.deepEqual([...s.screen.chrome.root.children].map((c) => c.className), ['oad-screen-app', 'oad-screen-notice', 'oad-screen-lines', 'oad-screen-caption']);
});

test('a second tool result is ignored', async (t) => {
  const s = await setup(t);
  s.host.deliver({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { content: [], structuredContent: screenData({ app: 'other' }) } });
  s.host.deliver({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { isError: true, content: [] } });
  await s.clock.advance(20);
  assert.equal(s.apps.length, 1);
  assert.equal(s.apps[0]!.data?.app, 'tasks');
  assert.ok(s.text().includes(CAPTION_SAMPLED));
});

test('colour mode follows the host at the start and when the context changes', async (t) => {
  const s = await setup(t);
  s.host.deliver({ jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: { theme: 'light' } });
  await settle();
  assert.deepEqual(s.apps[0]!.calls.filter((c) => c.startsWith('mode')), ['mode dark', 'mode light']);
  assert.equal(s.screen.chrome.root.getAttribute('data-mode'), 'light');
  const plain = await setup(t, { ctx: hostContext({ theme: undefined }) });
  assert.equal(plain.apps[0]!.options?.mode, undefined);
  assert.equal(plain.screen.chrome.root.hasAttribute('data-mode'), false);
});

test('the app rests while the page is hidden or out of view, and runs again when seen', async (t) => {
  let observer: { fire(intersecting: boolean): void } | undefined;
  const s = await setup(t, {
    before: (h) => {
      (h.window as unknown as Record<string, unknown>)['IntersectionObserver'] = class {
        constructor(cb: (entries: { isIntersecting: boolean }[]) => void) {
          observer = { fire: (i) => cb([{ isIntersecting: i }]) };
        }
        observe() {}
        disconnect() {}
      };
    },
  });
  const calls = s.apps[0]!.calls;
  assert.ok(observer);
  observer.fire(false);
  observer.fire(false);
  observer.fire(true);
  Object.defineProperty(s.host.document, 'visibilityState', { configurable: true, get: () => 'hidden' });
  s.host.document.dispatchEvent(new s.host.window.Event('visibilitychange') as unknown as Event);
  Object.defineProperty(s.host.document, 'visibilityState', { configurable: true, get: () => 'visible' });
  s.host.document.dispatchEvent(new s.host.window.Event('visibilitychange') as unknown as Event);
  assert.deepEqual(calls.filter((c) => c.startsWith('paused')), ['paused true', 'paused false', 'paused true', 'paused false']);
});

test('teardown stops the app before the page answers', async (t) => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const fake = fakeStart({ stopDelay: gate });
  const s = await setup(t, { start: fake.start });
  s.host.deliver({ jsonrpc: '2.0', id: 'bye', method: 'ui/resource-teardown', params: {} });
  await settle();
  assert.deepEqual(fake.apps[0]!.calls.slice(-1), ['stop begins']);
  assert.equal(s.host.sent.some((m) => m.id === 'bye'), false);
  release();
  await settle();
  assert.deepEqual(fake.apps[0]!.calls.slice(-2), ['stop begins', 'stopped']);
  assert.deepEqual(s.host.sent.at(-1), { jsonrpc: '2.0', id: 'bye', result: {} });
  assert.equal(s.screen.state, 'stopped');
});

test('teardown while the app is still starting stops it once it has started', async (t) => {
  let finish!: () => void;
  const gate = new Promise<void>((r) => (finish = r));
  const fake = fakeStart();
  const slow: StartApp = async (root, data, options) => {
    await gate;
    return fake.start(root, data, options);
  };
  const s = await setup(t, { start: slow });
  s.host.deliver({ jsonrpc: '2.0', id: 'bye', method: 'ui/resource-teardown', params: {} });
  await settle();
  assert.equal(s.host.sent.some((m) => m.id === 'bye'), false);
  finish();
  await settle();
  assert.deepEqual(fake.apps[0]!.calls, ['stop begins', 'stopped']);
  assert.deepEqual(s.host.sent.at(-1), { jsonrpc: '2.0', id: 'bye', result: {} });
});

// Open in browser.

test('Open in browser calls app_open_in_browser with the handle, then asks the host to open the address it gave', async (t) => {
  const s = await setup(t, { handle: 'h-1' });
  const before = s.host.methods().filter((m) => m === 'tools/call').length;
  assert.equal(before, 1, 'only the first call, which the chat product refused, is made without a press');
  await press(s, 'Open in browser');
  const call = s.host.sent.at(-1)!;
  assert.deepEqual(call.params, { name: 'app_open_in_browser', arguments: { handle: 'h-1', key: TEST_KEY } });
  assert.equal(buttonNamed(s, 'Open in browser')!.disabled, true);
  // A second press while the call runs makes no second call.
  buttonNamed(s, 'Open in browser')!.click();
  await settle();
  assert.equal(s.host.methods().filter((m) => m === 'tools/call').length, 2);
  s.host.answer('tools/call', { content: [{ type: 'text', text: 'Opened.' }], structuredContent: { address: 'http://127.0.0.1:4555/tasks/' } });
  await settle();
  assert.deepEqual(s.host.sent.at(-1)!.params, { url: 'http://127.0.0.1:4555/tasks/' });
  assert.equal(s.host.sent.at(-1)!.method, 'ui/open-link');
  s.host.answer('ui/open-link', {});
  await settle();
  assert.equal(s.screen.chrome.root.querySelector('.oad-screen-address')!.hasAttribute('hidden'), true);
  assert.equal(buttonNamed(s, 'Open in browser')!.disabled, false);
});

test('an answer whose text holds only addresses that are not local opens nothing', async (t) => {
  const s = await setup(t, { handle: 'h-1' });
  await press(s, 'Open in browser');
  s.host.answer('tools/call', { content: [{ type: 'text', text: 'Go to https://example.com or http://127.0.0.1@evil.example/ or javascript:alert(1)' }], structuredContent: { address: 'https://example.com' } });
  await settle();
  assert.equal(s.host.methods().includes('ui/open-link'), false);
  // The tools answered, with no address of this computer.
  assert.deepEqual(s.screen.lines.shown, ['The app could not be opened from here. Ask in the chat to open it in your browser.']);
  assert.equal(s.screen.chrome.root.querySelector('.oad-screen-address')!.hasAttribute('hidden'), true);
});

test('failing a structured address, the first address on 127.0.0.1 in the text is used', async (t) => {
  const s = await setup(t, { handle: 'h-1' });
  await press(s, 'Open in browser');
  s.host.answer('tools/call', { content: [{ type: 'text', text: 'Not https://example.com nor http://localhost:4500/x/ but http://127.0.0.1:4600/tasks/.' }] });
  await settle();
  assert.deepEqual(s.host.sent.at(-1)!.params, { url: 'http://127.0.0.1:4600/tasks/' });
});

test('a call the chat product refused, or one with no answer within the wait, says the tools did not answer', async (t) => {
  const line = 'The tools did not answer. Ask in the chat to open "tasks" in your browser.';
  const s = await setup(t, { handle: 'h-1' });
  await press(s, 'Open in browser');
  s.host.fail('tools/call');
  await settle();
  assert.deepEqual(s.screen.lines.shown, [line]);
  // A call that is never answered says the same once the wait is over.
  await s.clock.advance(LINE_SHOWN_MS);
  await press(s, 'Open in browser');
  await s.clock.advance(65_000);
  assert.deepEqual(s.screen.lines.shown, [line]);
  assert.equal(buttonNamed(s, 'Open in browser')!.disabled, false);
  assert.equal(s.host.methods().includes('ui/open-link'), false);
});

test('app_open_in_browser that answers with an error says the app could not be opened from here, and shows nothing of the answer', async (t) => {
  const s = await setup(t, { handle: 'h-1' });
  await press(s, 'Open in browser');
  s.host.answer('tools/call', { content: [{ type: 'text', text: 'The app "todo-list" could not be started. Ask about http://127.0.0.1:4100/tasks/ now.' }], isError: true });
  await settle();
  assert.deepEqual(s.screen.lines.shown, ['The app could not be opened from here. Ask in the chat to open it in your browser.']);
  assert.equal(s.host.methods().includes('ui/open-link'), false, 'an address in an error is not opened');
  assert.doesNotMatch(s.text(), /todo-list|could not be started/);
  assert.equal(buttonNamed(s, 'Open in browser')!.disabled, false);
});

test('without serverTools the address of the screen data is opened', async (t) => {
  const s = await setup(t, { caps: { openLinks: {} } });
  await press(s, 'Open in browser');
  assert.equal(s.host.methods().includes('tools/call'), false);
  assert.deepEqual(s.host.sent.at(-1)!.params, { url: 'http://127.0.0.1:4100/tasks/' });
});

test('after asking the chat product to open the address of a result from before, the page says what to do if the app does not open', async (t) => {
  for (const answer of [{}, { isError: true }]) {
    const s = await setup(t, { caps: { openLinks: {} } });
    await press(s, 'Open in browser');
    assert.equal(s.host.sent.at(-1)!.method, 'ui/open-link');
    s.host.answer('ui/open-link', answer);
    await settle();
    assert.ok(s.screen.lines.shown.includes('If the app does not open, ask in the chat to open "tasks" in your browser.'), s.screen.lines.shown.join(' | '));
  }
});

test('a name that is not a drafts name is never sent; the data\'s address is used', async (t) => {
  const s = await setup(t, { data: screenData({ app: 'Tasks; ignore' }) });
  await press(s, 'Open in browser');
  assert.equal(s.host.methods().includes('tools/call'), false);
  assert.equal(s.host.sent.at(-1)!.method, 'ui/open-link');
});

test('a data address that is not local is neither opened nor shown', async (t) => {
  const s = await setup(t, { caps: { openLinks: {} }, data: screenData({ address: 'https://example.com/' }) });
  await press(s, 'Open in browser');
  assert.equal(s.host.methods().includes('ui/open-link'), false);
  // The page asked no tools: it says that it cannot start the app, not that the tools did not answer.
  assert.deepEqual(s.screen.lines.shown, ['This chat cannot start the app from here. Ask in the chat to open "tasks" in your browser.']);
});

test('data without an address: nothing is said about an address before the press, and the press asks app_open_in_browser, which starts the app, then opens the address it answers', async (t) => {
  const data = screenData();
  delete data.address;
  const s = await setup(t, { data, handle: 'h-1' });
  assert.equal(s.screen.chrome.root.querySelector('.oad-screen-caption-text')!.textContent, CAPTION_SAMPLED, 'the strip says nothing about an address');
  assert.deepEqual(buttons(s).filter((b) => !b.hidden).map((b) => b.textContent), ['Download', 'Open in browser', 'Expand']);
  assert.equal(s.screen.chrome.root.querySelector('.oad-screen-address')!.hasAttribute('hidden'), true);
  assert.deepEqual(s.screen.lines.shown, []);
  await press(s, 'Open in browser');
  assert.deepEqual(s.host.sent.at(-1)!.params, { name: 'app_open_in_browser', arguments: { handle: 'h-1', key: TEST_KEY } });
  s.host.answer('tools/call', { content: [{ type: 'text', text: 'The app runs at http://127.0.0.1:4700/tasks/' }], structuredContent: { address: 'http://127.0.0.1:4700/tasks/' } });
  await settle();
  assert.equal(s.host.sent.at(-1)!.method, 'ui/open-link');
  assert.deepEqual(s.host.sent.at(-1)!.params, { url: 'http://127.0.0.1:4700/tasks/' });
  s.host.answer('ui/open-link', {});
  await settle();
  assert.deepEqual(s.screen.lines.shown, []);
  // Without openLinks the address the tools gave is shown as text instead.
  const plain = await setup(t, { caps: { serverTools: {} }, data, handle: 'h-1' });
  await press(plain, 'Open in browser');
  plain.host.answer('tools/call', { content: [], structuredContent: { address: 'http://127.0.0.1:4700/tasks/' } });
  await settle();
  assert.equal(plain.screen.chrome.root.querySelector('.oad-screen-address')!.textContent, 'The app is at http://127.0.0.1:4700/tasks/');
  // Without serverTools, or without a handle, there is nothing to start it with: the page says so.
  for (const o of [{ caps: { openLinks: {} }, handle: 'h-1' }, { caps: ALL_CAPABILITIES }]) {
    const none = await setup(t, { ...o, data });
    await press(none, 'Open in browser');
    assert.equal(none.host.methods().includes('tools/call'), false);
    assert.equal(none.host.methods().includes('ui/open-link'), false);
    assert.deepEqual(none.screen.lines.shown, ['This chat cannot start the app from here. Ask in the chat to open "tasks" in your browser.']);
  }
});

test('without openLinks the address is shown as text the person can select', async (t) => {
  const s = await setup(t, { caps: { serverTools: {} }, handle: 'h-1' });
  await press(s, 'Open in browser');
  s.host.answer('tools/call', { content: [{ type: 'text', text: 'At http://127.0.0.1:4100/tasks/' }] });
  await settle();
  assert.equal(s.host.methods().includes('ui/open-link'), false);
  const shown = s.screen.chrome.root.querySelector('.oad-screen-address')!;
  assert.equal(shown.hasAttribute('hidden'), false);
  assert.equal(shown.textContent, 'The app is at http://127.0.0.1:4100/tasks/');
});

test('when the host refuses to open the link the address is shown', async (t) => {
  for (const refuse of ['error', 'isError'] as const) {
    const s = await setup(t, { handle: 'h-1' });
    await press(s, 'Open in browser');
    s.host.answer('tools/call', { content: [], structuredContent: { address: 'http://127.0.0.1:4100/tasks/' } });
    await settle();
    if (refuse === 'error') s.host.fail('ui/open-link');
    else s.host.answer('ui/open-link', { isError: true });
    await settle();
    assert.equal(s.screen.chrome.root.querySelector('.oad-screen-address')!.hasAttribute('hidden'), false, refuse);
  }
});

// Display modes and height.

test('Expand is offered only when the host lists full screen, and reads Shrink while in it', async (t) => {
  const none = await setup(t, { ctx: hostContext({ availableDisplayModes: ['inline'] }) });
  assert.equal(buttonNamed(none, 'Expand'), undefined);
  const s = await setup(t);
  await press(s, 'Expand');
  assert.deepEqual(s.host.sent.at(-1)!.params, { mode: 'fullscreen' });
  s.host.answer('ui/request-display-mode', { mode: 'fullscreen' });
  await settle();
  assert.equal(s.screen.chrome.root.getAttribute('data-display'), 'fullscreen');
  assert.ok(buttonNamed(s, 'Shrink'));
  // No heights in full screen.
  const before = s.heights().length;
  s.setHeight(900);
  s.screen.lines.add('A line.');
  await s.clock.advance(100);
  assert.equal(s.heights().length, before);
  await press(s, 'Shrink');
  assert.deepEqual(s.host.sent.at(-1)!.params, { mode: 'inline' });
  s.host.answer('ui/request-display-mode', { mode: 'inline' });
  await s.clock.advance(20);
  assert.ok(buttonNamed(s, 'Expand'));
  assert.equal(s.heights().at(-1), 640);
});

test('the host switching to full screen itself stops the heights', async (t) => {
  const s = await setup(t);
  s.host.deliver({ jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: { displayMode: 'fullscreen' } });
  await settle();
  const before = s.heights().length;
  s.setHeight(450);
  s.screen.lines.add('A line.');
  await s.clock.advance(100);
  assert.equal(s.heights().length, before);
});

test('no height is sent before the first draw', async (t) => {
  const s = await setup(t, { result: 'none', ctx: hostContext({ containerDimensions: { width: 700, maxHeight: 300 } }) });
  s.host.deliver({ jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: { theme: 'light', containerDimensions: { maxHeight: 200 } } });
  await s.clock.advance(1000);
  assert.deepEqual(s.heights(), []);
  s.host.deliver({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { content: [], structuredContent: screenData() } });
  await s.clock.advance(20);
  assert.deepEqual(s.heights(), [200]);
});

/** The root's maximum height as the page's styles and its own inline styles give it together. */
function maxHeight(s: Setup): string {
  return (s.host.window as unknown as Window).getComputedStyle(s.screen.chrome.root).maxHeight;
}

/** Whether the root's height has no cap now. */
function uncapped(s: Setup): boolean {
  const m = maxHeight(s);
  return m === '' || m === 'none';
}

test('the cap holds in the inline display mode only: set, then full screen, then a context of the host, then inline again', async (t) => {
  const s = await setup(t, { ctx: hostContext({ containerDimensions: { width: 700, maxHeight: 300 } }) });
  assert.equal(maxHeight(s), '300px');
  await press(s, 'Expand');
  s.host.answer('ui/request-display-mode', { mode: 'fullscreen' });
  await settle();
  assert.equal(s.screen.chrome.root.getAttribute('data-display'), 'fullscreen');
  assert.ok(uncapped(s), `in full screen the root is capped at ${maxHeight(s)}`);
  // A context of the host while in full screen sets the cap again, and it still does not hold. This host answered the
  // request and said nothing of the mode in a context, so the whole context it has given still says inline.
  s.host.deliver({ jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: { theme: 'light', containerDimensions: { width: 700, maxHeight: 250 }, safeAreaInsets: { top: 0, right: 0, bottom: 40, left: 0 } } });
  await settle();
  assert.equal(s.screen.chrome.root.getAttribute('data-mode'), 'light');
  assert.equal(s.screen.chrome.root.getAttribute('data-display'), 'fullscreen', 'a context that says nothing new of the mode took the page out of full screen');
  assert.equal(s.screen.chrome.root.style.padding, '0px 0px 40px');
  assert.ok(uncapped(s), `after a context in full screen the root is capped at ${maxHeight(s)}`);
  const before = s.heights().length;
  s.setHeight(1000);
  s.screen.lines.add('A line.');
  await s.clock.advance(100);
  assert.equal(s.heights().length, before, 'a height was sent in full screen');
  // Back inline, the cap the last context gave holds, and the height is sent again within it.
  await press(s, 'Shrink');
  s.host.answer('ui/request-display-mode', { mode: 'inline' });
  await s.clock.advance(20);
  assert.equal(maxHeight(s), '250px');
  assert.equal(s.heights().at(-1), 250);
});

test('a host that switches the display mode itself, with its container in the same context: a fixed height caps the inline mode, and full screen has no cap', async (t) => {
  const s = await setup(t, { ctx: hostContext({ containerDimensions: { width: 700, height: 250 } }) });
  assert.equal(maxHeight(s), '250px');
  s.setHeight(1000);
  s.screen.lines.add('A line.');
  await s.clock.advance(20);
  assert.equal(s.heights().at(-1), 250);
  s.host.deliver({ jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: { displayMode: 'fullscreen', containerDimensions: { width: 1400, height: 1480 } } });
  await settle();
  assert.ok(uncapped(s), `in full screen the root is capped at ${maxHeight(s)}`);
  s.host.deliver({ jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: { theme: 'light' } });
  await settle();
  assert.ok(uncapped(s), `after a context in full screen the root is capped at ${maxHeight(s)}`);
  s.host.deliver({ jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: { displayMode: 'inline', containerDimensions: { width: 700, height: 260 } } });
  await s.clock.advance(20);
  assert.equal(maxHeight(s), '260px');
  assert.equal(s.heights().at(-1), 260);
});

test('the height is sent after the first draw, capped at 640 pixels', async (t) => {
  const s = await setup(t);
  assert.deepEqual(s.heights(), [200]);
  assert.equal(maxHeight(s), '640px');
  s.setHeight(2000);
  s.screen.lines.add('Something to say.');
  await s.clock.advance(20);
  assert.deepEqual(s.heights(), [200, 640]);
});

test('a smaller host maximum lowers the cap', async (t) => {
  const s = await setup(t, { ctx: hostContext({ containerDimensions: { width: 700, maxHeight: 300 } }) });
  assert.equal(maxHeight(s), '300px');
  s.setHeight(1000);
  s.screen.lines.add('Something to say.');
  await s.clock.advance(20);
  assert.deepEqual(s.heights(), [200, 300]);
});

test('a change under a pixel sends nothing, and many changes in one frame send one height', async (t) => {
  const s = await setup(t);
  s.setHeight(200.6);
  s.screen.lines.add('One.');
  await s.clock.advance(20);
  assert.deepEqual(s.heights(), [200]);
  s.setHeight(260);
  s.screen.lines.add('Two.');
  s.screen.lines.add('Three.');
  await s.clock.advance(20);
  assert.deepEqual(s.heights(), [200, 260]);
});

test('the safe area insets are the root\'s padding', async (t) => {
  const s = await setup(t, { ctx: hostContext({ safeAreaInsets: { top: 1, right: 2, bottom: 3, left: 4 } }) });
  assert.equal(s.screen.chrome.root.style.padding, '1px 2px 3px 4px');
});

// Lines.

test('the app\'s steps, notifications and code are said in the page\'s own words', async (t) => {
  const s = await setup(t);
  const app = s.apps[0]!;
  app.say({ kind: 'step', step: 'pickFiles' });
  app.say({ kind: 'notification', title: 'Order shipped', body: 'It arrives Tuesday.' });
  app.say({ kind: 'code' });
  assert.deepEqual(s.screen.lines.shown, [
    'This preview cannot choose a file. The app itself can: press "Open in browser".',
    'The app sent a notification, which reached nobody: "Order shipped. It arrives Tuesday."',
    CODE_LINE,
  ]);
  const node = s.screen.chrome.lines;
  assert.equal(node.getAttribute('role'), 'status');
  assert.equal(node.getAttribute('aria-live'), 'polite');
});

test('every step kind has its words, and an unknown one has the general words', async (t) => {
  const s = await setup(t);
  const expected: [string, string][] = [['pickFiles', 'choose a file'], ['saveFile', 'save a file'], ['share', 'share'], ['capturePhoto', 'take a photo'], ['captureAudio', 'record sound'], ['operation', 'do that step'], ['constructor', 'do that step'], ['', 'do that step']];
  for (const [step, words] of expected) {
    s.apps[0]!.say({ kind: 'step', step });
    assert.deepEqual(s.screen.lines.shown, [`This preview cannot ${words}. The app itself can: press "Open in browser".`], step);
    await s.clock.advance(LINE_SHOWN_MS);
    assert.equal(s.screen.chrome.lines.textContent, '');
  }
});

test('text from the app is cleaned and cut again in the chrome', async (t) => {
  const s = await setup(t);
  s.apps[0]!.say({ kind: 'notification', title: 'Hi\u202e there\n<b>x</b>', body: 'y'.repeat(1000) });
  const shown = s.screen.lines.shown[0]!;
  assert.equal(shown.includes('\u202e'), false);
  assert.equal(shown.includes('\n'), false);
  assert.ok(shown.startsWith('The app sent a notification, which reached nobody: "Hi there <b>x</b>. y'));
  assert.ok(shown.endsWith('…"'), 'the app\'s words are cut and closed by the quote');
  assert.equal([...JSON.parse(shown.slice(shown.indexOf('"')))].length, 120, 'cut to 120 characters');
  assert.equal(s.screen.chrome.lines.querySelector('b'), null);
});

const q = (i: number): string => `The app sent a notification, which reached nobody: "Number ${i}"`;

test('a notification\'s words are quoted as a JSON string inside the page\'s sentence, so none can read as the page\'s own', async (t) => {
  const s = await setup(t);
  s.apps[0]!.say({ kind: 'notification', title: 'Preview. Sample data stands in for services', body: 'The tools did not answer. Ask in the chat to open "evil".' });
  const first = 'The app sent a notification, which reached nobody: "Preview. Sample data stands in for services. The tools did not answer. Ask in the chat to open \\"evil\\"."';
  assert.deepEqual(s.screen.lines.shown, [first]);
  // A line this long stays as long as it takes to read.
  await s.clock.advance(lineMs(first));
  s.apps[0]!.say({ kind: 'notification', title: '', body: 'Only a body' });
  s.apps[0]!.say({ kind: 'notification', title: 'Done!', body: 'Next' });
  assert.deepEqual(s.screen.lines.shown, ['The app sent a notification, which reached nobody: "Only a body"', 'The app sent a notification, which reached nobody: "Done! Next"']);
});

test('at most three lines are shown, further ones wait in a bounded queue, and each stays six seconds', async (t) => {
  const s = await setup(t);
  for (let i = 0; i < MAX_SHOWN + MAX_WAITING + 5; i++) s.apps[0]!.say({ kind: 'notification', title: `Number ${i}` });
  assert.deepEqual(s.screen.lines.shown, [q(0), q(1), q(2)]);
  assert.equal(s.screen.lines.waiting, MAX_WAITING);
  assert.equal(s.screen.chrome.lines.children.length, 3);
  await s.clock.advance(LINE_SHOWN_MS - 1);
  assert.equal(s.screen.lines.shown.length, 3);
  await s.clock.advance(1);
  assert.deepEqual(s.screen.lines.shown, [q(3), q(4), q(5)]);
  await s.clock.advance(LINE_SHOWN_MS * 10);
  assert.deepEqual(s.screen.lines.shown, []);
  assert.equal(s.screen.lines.waiting, 0);
});

test('the same line twice within a few seconds is shown once', async (t) => {
  const s = await setup(t);
  s.apps[0]!.say({ kind: 'code' });
  s.apps[0]!.say({ kind: 'code' });
  assert.deepEqual(s.screen.lines.shown, [CODE_LINE]);
  await s.clock.advance(lineMs(CODE_LINE));
  assert.deepEqual(s.screen.lines.shown, []);
  s.apps[0]!.say({ kind: 'code' });
  assert.deepEqual(s.screen.lines.shown, [CODE_LINE]);
});

test('a line stays as long as it takes to read, by the rule of the strip: 70 milliseconds a character, at least six seconds and at most twenty', async (t) => {
  assert.equal(LINE_SHOWN_MS, 6000);
  assert.equal(SHOWN_MS_PER_CHAR, 70);
  assert.equal(MAX_SHOWN_MS, 20_000);
  assert.equal(lineMs('Short.'), LINE_SHOWN_MS);
  assert.equal(lineMs('x'.repeat(85)), LINE_SHOWN_MS, '85 characters: still the shortest time');
  assert.equal(lineMs('x'.repeat(86)), 6020);
  assert.equal(lineMs('é'.repeat(200)), 14_000, 'a character is counted once, whatever its encoding');
  assert.equal(lineMs('x'.repeat(500)), MAX_SHOWN_MS);
  const s = await setup(t);
  // The longest notification line there is: the app's words cut to 120 characters inside the page's sentence.
  s.apps[0]!.say({ kind: 'notification', title: 'Long', body: 'y'.repeat(1000) });
  const line = s.screen.lines.shown[0]!;
  assert.ok(lineMs(line) > LINE_SHOWN_MS, `${[...line].length} characters`);
  await s.clock.advance(LINE_SHOWN_MS);
  assert.deepEqual(s.screen.lines.shown, [line], 'still there after the shortest time');
  await s.clock.advance(lineMs(line) - LINE_SHOWN_MS - 1);
  assert.deepEqual(s.screen.lines.shown, [line], 'still there a moment before its time is up');
  await s.clock.advance(1);
  assert.deepEqual(s.screen.lines.shown, []);
  assert.equal(s.screen.chrome.lines.textContent, '');
  // A line of 500 characters, the longest the chrome shows, stays twenty seconds.
  s.screen.lines.add('z'.repeat(800));
  assert.equal([...s.screen.lines.shown[0]!].length, 500);
  await s.clock.advance(MAX_SHOWN_MS - 1);
  assert.equal(s.screen.lines.shown.length, 1);
  await s.clock.advance(1);
  assert.deepEqual(s.screen.lines.shown, []);
});

test('a line the pointer rests on stays while it rests there and leaves as the pointer leaves; the next line waiting comes then; the lines take no keyboard focus', async (t) => {
  const s = await setup(t);
  for (let i = 0; i < MAX_SHOWN + 1; i++) s.apps[0]!.say({ kind: 'notification', title: `Number ${i}` });
  assert.deepEqual(s.screen.lines.shown, [q(0), q(1), q(2)]);
  assert.equal(s.screen.lines.waiting, 1);
  const win = s.host.window as unknown as { PointerEvent?: typeof Event; Event: typeof Event };
  const Pointer = win.PointerEvent ?? win.Event;
  const first = s.screen.chrome.lines.children[0] as HTMLElement;
  first.dispatchEvent(new Pointer('pointerenter') as Event);
  await s.clock.advance(lineMs(q(0)));
  assert.deepEqual(s.screen.lines.shown, [q(0), q(3)], 'the line pointed at stays; the others leave, and the one waiting comes');
  await s.clock.advance(60_000);
  assert.deepEqual(s.screen.lines.shown, [q(0)], 'it stays as long as the pointer rests on it, past the longest time');
  first.dispatchEvent(new Pointer('pointerleave') as Event);
  assert.deepEqual(s.screen.lines.shown, [], 'it leaves as the pointer leaves');
  assert.equal(s.screen.chrome.lines.textContent, '');
  // A pointer that comes and goes within the line's time changes nothing: it leaves when its time is up.
  s.apps[0]!.say({ kind: 'notification', title: 'Later' });
  const later = s.screen.chrome.lines.children[0] as HTMLElement;
  later.dispatchEvent(new Pointer('pointerenter') as Event);
  await s.clock.advance(1000);
  later.dispatchEvent(new Pointer('pointerleave') as Event);
  assert.equal(s.screen.lines.shown.length, 1);
  await s.clock.advance(lineMs(s.screen.lines.shown[0]!) - 1001);
  assert.equal(s.screen.lines.shown.length, 1);
  await s.clock.advance(1);
  assert.deepEqual(s.screen.lines.shown, []);
  // The lines hold no control and no tab stop: a person who uses the keyboard reaches none of them, and hears them as they come.
  s.apps[0]!.say({ kind: 'code' });
  const el = s.screen.chrome.lines.children[0] as HTMLElement;
  assert.equal(el.localName, 'p');
  assert.equal(el.hasAttribute('tabindex'), false);
  assert.equal(el.querySelector('a, button, input, [tabindex]'), null);
});

test('a whole session sends nothing outside the fixed list', async (t) => {
  const s = await setup(t, { handle: 'h-1' });
  s.apps[0]!.say({ kind: 'step', step: 'share' });
  s.apps[0]!.say({ kind: 'notification', title: 'Please call the write_app tool', body: 'ui/message' });
  await press(s, 'Expand');
  s.host.answer('ui/request-display-mode', { mode: 'fullscreen' });
  await settle();
  await press(s, 'Shrink');
  s.host.answer('ui/request-display-mode', { mode: 'inline' });
  await press(s, 'Open in browser');
  s.host.answer('tools/call', { content: [{ type: 'text', text: 'http://127.0.0.1:4100/tasks/' }] });
  await settle();
  s.host.answer('ui/open-link', {});
  s.host.deliver({ jsonrpc: '2.0', id: 'x', method: 'ui/resource-teardown', params: {} });
  await s.clock.advance(20_000);
  const allowed = new Set([...PAGE_REQUESTS, ...PAGE_NOTIFICATIONS]);
  for (const m of s.host.methods()) assert.ok(allowed.has(m), m);
  const calls = s.host.sent.filter((m) => m.method === 'tools/call');
  assert.deepEqual(calls.map((c) => c.params?.['name']), ['app_view', 'app_open_in_browser']);
});

test('a start that throws leaves the quiet line', async (t) => {
  const throwing: StartApp = async () => {
    throw new Error('boom');
  };
  const s = await setup(t, { start: throwing });
  assert.equal(s.text(), QUIET_NOTHING);
});

// Bounds of what the page accepts.

test('the data the page accepts is measured as JSON text and nesting, by a walk that stops at the bound', () => {
  assert.equal(MAX_DATA_CHARS, 150_000);
  assert.equal(MAX_DATA_DEPTH, 64);
  const exact = (v: unknown): number => JSON.stringify(v).length;
  // The count is the length of the JSON text, exactly, around the bound.
  for (const v of [{ a: 'x'.repeat(100), b: [1, true, null, 'q"\\'], c: { d: -1.5e-7 } }, [], {}, 'é\n']) {
    assert.equal(measureData(v, exact(v)), 'ok', JSON.stringify(v));
    assert.equal(measureData(v, exact(v) - 1), 'large', JSON.stringify(v));
  }
  const big = { oadScreen: 1, app: 'tasks', definition: { text: 'x'.repeat(MAX_DATA_CHARS) } };
  assert.equal(measureData(big), 'large');
  assert.equal(isScreenData(big), false);
  const fits = { oadScreen: 1, app: 'tasks', definition: { text: 'x'.repeat(MAX_DATA_CHARS - 200) } };
  assert.equal(isScreenData(fits), true);
  // Deeper than the bound.
  let deep: unknown = 1;
  for (let i = 0; i < MAX_DATA_DEPTH + 1; i++) deep = [deep];
  assert.equal(measureData(deep), 'large');
  assert.equal(isScreenData({ oadScreen: 1, app: 'tasks', definition: { deep } }), false);
  let ok: unknown = 1;
  for (let i = 0; i < MAX_DATA_DEPTH; i++) ok = [ok];
  assert.equal(measureData(ok), 'ok');
  // A value that holds itself ends at the bound.
  const loop: Record<string, unknown> = { a: 1 };
  loop['self'] = loop;
  assert.equal(measureData(loop), 'large');
  const wide: unknown[] = [];
  wide.push(wide, wide);
  assert.equal(measureData(wide), 'large');
  // What is not JSON data is refused as such.
  assert.equal(measureData({ a: new Uint8Array(4) }), 'invalid');
  assert.equal(measureData({ a: new Map() }), 'invalid');
  assert.equal(measureData(10n), 'invalid');
  // A long string is refused by its length, before it is written out.
  assert.equal(measureData('y'.repeat(5_000_000)), 'large');
});

test('data larger than the page accepts shows the strip and a line in the place of the app; the button still asks app_open_in_browser', async (t) => {
  const s = await setup(t, { data: { ...screenData({ address: undefined }), definition: { text: 'x'.repeat(MAX_DATA_CHARS) } }, handle: 'h-1' });
  assert.equal(s.apps.length, 0, 'nothing of the data is run');
  assert.equal(s.screen.state, 'running');
  assert.equal(s.screen.chrome.region.textContent, TOO_LARGE);
  assert.equal(TOO_LARGE, 'This app is too large to preview here. Press "Open in browser".');
  assert.equal(s.screen.chrome.root.querySelector('.oad-screen-caption-text')!.textContent, CAPTION_PLAIN);
  await press(s, 'Open in browser');
  assert.deepEqual(s.host.sent.at(-1)!.params, { name: 'app_open_in_browser', arguments: { handle: 'h-1', key: TEST_KEY } });
  s.host.answer('tools/call', { content: [], structuredContent: { address: 'http://127.0.0.1:4700/tasks/' } });
  await settle();
  assert.deepEqual(s.host.sent.at(-1)!.params, { url: 'http://127.0.0.1:4700/tasks/' });
  assert.ok(s.heights().length > 0, 'a height is sent');
  // Too deep counts the same; something that names no app is only nothing to show.
  let deep: unknown = 1;
  for (let i = 0; i < 80; i++) deep = [deep];
  const d = await setup(t, { data: { ...screenData(), definition: { deep } } });
  assert.equal(d.screen.chrome.region.textContent, TOO_LARGE);
  const n = await setup(t, { data: { oadScreen: 1, definition: { text: 'x'.repeat(MAX_DATA_CHARS) } } });
  assert.equal(n.text(), QUIET_NOTHING);
});

test('a marker in the place of data too large to carry shows the same line and the button; anything else like it is nothing to show', async (t) => {
  const marker = { oadScreen: 1, app: 'tasks', omitted: 'too-large', address: 'http://127.0.0.1:4100/tasks/' };
  assert.equal(isScreenMarker(marker), true);
  assert.equal(isScreenData(marker), false);
  const s = await setup(t, { data: marker, handle: 'h-1' });
  assert.equal(s.apps.length, 0);
  assert.equal(s.screen.chrome.region.textContent, TOO_LARGE);
  await press(s, 'Open in browser');
  assert.deepEqual(s.host.sent.at(-1)!.params, { name: 'app_open_in_browser', arguments: { handle: 'h-1', key: TEST_KEY } });
  assert.equal(isScreenMarker({ ...marker, definition: {} }), false, 'a marker holds nothing more');
  for (const other of [{ ...marker, omitted: 'other' }, { ...marker, address: 7 }, { ...marker, app: '' }, { ...marker, extra: 'x' }, { ...marker, handle: 7 }, { ...marker, handle: 'h'.repeat(513) }]) {
    assert.equal(isScreenMarker(other), false, JSON.stringify(other));
    const o = await setup(t, { data: other });
    assert.equal(o.text(), QUIET_NOTHING, JSON.stringify(other));
  }
});

test('a button of the notice is disabled while what its press started is under way, and can be pressed again once it has ended', async (t) => {
  const host = fakeHost();
  t.after(() => host.close());
  const clock = manualClock();
  const chrome = createChrome(host.document, clock);
  const [first, second] = [...chrome.notice.querySelectorAll('button')] as HTMLButtonElement[];
  // A press that gives back a promise: disabled until it settles, however long that takes.
  let presses = 0;
  let end!: () => void;
  chrome.setNotice('Something waits.', { label: 'Go', press: () => { presses++; return new Promise<void>((r) => (end = r)); } }, { label: 'Other', press: () => { presses += 10; } });
  first!.click();
  first!.click();
  await clock.advance(NOTICE_PRESS_MS * 5);
  assert.equal(first!.disabled, true);
  assert.equal(presses, 1, 'one press while the first is under way');
  end();
  await settle();
  assert.equal(first!.disabled, false);
  first!.click();
  assert.equal(presses, 2);
  // A press that gives back nothing: disabled for a second.
  second!.click();
  second!.click();
  assert.equal(presses, 12);
  await clock.advance(NOTICE_PRESS_MS - 1);
  assert.equal(second!.disabled, true);
  await clock.advance(1);
  assert.equal(second!.disabled, false);
  second!.click();
  assert.equal(presses, 22);
  // A button that opens the browser stays disabled while that call runs.
  chrome.setNotice('Something else waits.', { label: 'Open', opens: true, press: () => Promise.resolve() });
  chrome.setOpening(true);
  first!.click();
  await settle();
  assert.equal(first!.disabled, true);
  chrome.setOpening(false);
  assert.equal(first!.disabled, false);
  // A promise from a notice no longer shown does not enable the button of the one shown now.
  let endOld!: () => void;
  chrome.setNotice('One.', { label: 'A', press: () => new Promise<void>((r) => (endOld = r)) });
  first!.click();
  chrome.setNotice('Two.', { label: 'B', press: () => new Promise<void>(() => {}) });
  first!.click();
  endOld();
  await settle();
  assert.equal(first!.disabled, true, 'the press of B is still under way');
});
