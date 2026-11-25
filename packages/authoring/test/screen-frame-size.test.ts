/**
 * A page that starts before the chat product has given its frame a size:
 * its window is not laid out yet, so it has no height to say. It says none
 * then, and says its height once the window has its size. A height of
 * nothing would make the frame as tall as nothing: never in view, so the
 * page would never make its first call, and the person would see nothing.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HANDLE_KEY } from '../src/screen/bridge.ts';
import { runScreen } from '../src/screen/frame-run.ts';
import { ALL_CAPABILITIES, fakeHost, fakeStart, hostContext, initializeResult, manualClock, screenData, settle } from './screen-frame-fakes.ts';

/** The height the page's strip lays out to once the window has a width. */
const STRIP = 53;

test('a page whose window has no size yet sends no height; once the window has its size it sends its height, its frame comes into view, and it makes its first call', async (t) => {
  // The frame is in view only once the chat product made it as tall as a height the page sent, and that height is more than nothing.
  const host = fakeHost({ inView: false });
  t.after(() => host.close());
  const happy = (host.window as unknown as { happyDOM: { setViewport(v: { width: number; height: number }): void } }).happyDOM;
  happy.setViewport({ width: 0, height: 0 });
  const clock = manualClock();
  const screen = runScreen({ window: host.window as unknown as Window, startApp: fakeStart().start, clock, parent: host.parent });
  // As a browser lays out a window with no width: the strip has no height until the window has one.
  (screen.chrome.root as unknown as { getBoundingClientRect: () => { height: number } }).getBoundingClientRect = () => ({ height: host.window.innerWidth === 0 ? 0 : STRIP });
  host.answer('ui/initialize', initializeResult(ALL_CAPABILITIES, hostContext()));
  await settle();
  host.deliver({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { content: [{ type: 'text', text: 'Saved.' }], structuredContent: screenData(), _meta: { [HANDLE_KEY]: 'h-1' } } });
  const heights = (): number[] => host.sent.filter((s) => s.method === 'ui/notifications/size-changed').map((s) => s.params!['height'] as number);
  const calls = () => host.sent.filter((s) => s.method === 'tools/call');
  // The chat product sizes the frame to each height the page sends; a frame of some height is in view.
  let sized = 0;
  const follow = (): void => {
    const all = heights();
    for (; sized < all.length; sized++) if (all[sized]! > 0) host.setInView(true);
  };
  await clock.advance(100);
  follow();
  assert.deepEqual(heights(), [], 'a height was sent from a window with no size');
  assert.equal(calls().length, 0, 'a call was made before the frame was seen');
  // The chat product gives the frame its size.
  happy.setViewport({ width: 735, height: 150 });
  await clock.advance(100);
  follow();
  await clock.advance(100);
  assert.deepEqual(heights(), [STRIP], 'the page said its height once its window had a size');
  assert.equal(calls()[0]?.params?.['name'], 'app_view', 'the page made its first call once its frame was seen');
});

test('a page that measures as tall as nothing in a window that has its size sends no height, and sends its height when it next measures one', async (t) => {
  const host = fakeHost();
  t.after(() => host.close());
  const happy = (host.window as unknown as { happyDOM: { setViewport(v: { width: number; height: number }): void } }).happyDOM;
  const clock = manualClock();
  const screen = runScreen({ window: host.window as unknown as Window, startApp: fakeStart().start, clock, parent: host.parent });
  let laidOut = 0;
  (screen.chrome.root as unknown as { getBoundingClientRect: () => { height: number } }).getBoundingClientRect = () => ({ height: laidOut });
  host.answer('ui/initialize', initializeResult(ALL_CAPABILITIES, hostContext()));
  await settle();
  host.deliver({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { content: [{ type: 'text', text: 'Saved.' }], structuredContent: screenData(), _meta: { [HANDLE_KEY]: 'h-1' } } });
  const heights = (): number[] => host.sent.filter((s) => s.method === 'ui/notifications/size-changed').map((s) => s.params!['height'] as number);
  await clock.advance(100);
  assert.deepEqual(heights(), [], 'a height of nothing was sent');
  laidOut = STRIP;
  happy.setViewport({ width: 700, height: 300 });
  await clock.advance(100);
  assert.deepEqual(heights(), [STRIP]);
});

test('a page whose window had its size from the start sends its height at once, as before', async (t) => {
  const host = fakeHost();
  t.after(() => host.close());
  const clock = manualClock();
  const screen = runScreen({ window: host.window as unknown as Window, startApp: fakeStart().start, clock, parent: host.parent });
  (screen.chrome.root as unknown as { getBoundingClientRect: () => { height: number } }).getBoundingClientRect = () => ({ height: STRIP });
  host.answer('ui/initialize', initializeResult(ALL_CAPABILITIES, hostContext()));
  await settle();
  host.deliver({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { content: [{ type: 'text', text: 'Saved.' }], structuredContent: screenData(), _meta: { [HANDLE_KEY]: 'h-1' } } });
  await clock.advance(100);
  assert.deepEqual(host.sent.filter((s) => s.method === 'ui/notifications/size-changed').map((s) => s.params!['height']), [STRIP]);
  // A resize that leaves the page's height as it was sends nothing more.
  (host.window as unknown as { happyDOM: { setViewport(v: { width: number; height: number }): void } }).happyDOM.setViewport({ width: 700, height: 300 });
  await clock.advance(100);
  assert.deepEqual(host.sent.filter((s) => s.method === 'ui/notifications/size-changed').map((s) => s.params!['height']), [STRIP]);
});
