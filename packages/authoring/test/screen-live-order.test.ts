/**
 * The person's quick acts in the page that paints the app running on this
 * computer, while the calls before them are on their way: each session
 * message is sent in a call of its own, at most `MESSAGES_ON_THE_WAY` at
 * once and the others in their turn, in the order the person made them;
 * one the tools refused as busy is sent again, ahead of the others, with
 * nothing said; what waits is bounded; and what waits for a session the
 * page left is dropped.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BUSY_RETRIES, BUSY_RETRY_MS, MAX_WAITING_MESSAGES, MESSAGES_ON_THE_WAY } from '../src/screen/live.ts';
import { LIVE_NOT_SENT } from '../src/screen/words.ts';
import { argsOf, livePage, node, pass, refused, running, tree } from './screen-live-fakes.ts';
import type { LivePage } from './screen-live-fakes.ts';
import type { Sent } from './screen-frame-fakes.ts';

const BUSY = 'The app is still busy with earlier steps. Try again in a moment.';

/** A page that shows a board taking the keys a and b. */
async function board(t: { after(fn: () => Promise<void>): void }): Promise<{ p: LivePage; key(name: string, type?: 'keydown' | 'keyup'): void; events(): Sent[]; phases(calls?: Sent[]): string[]; answerOldest(n: number, result?: Record<string, unknown>): void; answered: Set<unknown>; text(): string }> {
  const p = await livePage(t);
  p.answer(p.calls()[0]!.id, running({ tree: tree(1, node('canvas', { label: 'Board', scene: [], keys: ['a', 'b'] }, { key: '/c', events: ['key'], handled: ['key'] })) }));
  await pass(p, 20);
  const find = (root: ParentNode): Element | undefined => {
    for (const el of Array.from(root.querySelectorAll('*'))) {
      if (el.matches('.oad-c-canvas-board')) return el;
      const inner = el.shadowRoot ? find(el.shadowRoot) : undefined;
      if (inner !== undefined) return inner;
    }
    return undefined;
  };
  // What the painter says of itself once it drew the first tree (how many views it shows) is answered first.
  for (const c of p.callsOf('app_view').slice(1)) if (argsOf(c).message !== undefined) p.answer(c.id, running());
  await pass(p);
  const el = find(p.screen.chrome.region);
  assert.ok(el !== undefined, 'the board is drawn');
  const w = p.host.window as unknown as { KeyboardEvent: typeof KeyboardEvent };
  const events = (): Sent[] => p.callsOf('app_view').filter((c) => String(argsOf(c).message ?? '').includes('"type":"event"'));
  const answered = new Set<unknown>();
  // The text of the page, its shadow roots included.
  const deep = (n: Node): string => [...Array.from(n.childNodes), ...((n as Element).shadowRoot ? [(n as Element).shadowRoot!] : [])].map((c) => (c.nodeType === 3 ? c.nodeValue ?? '' : deep(c))).join(' ');
  return {
    p,
    answered,
    text: () => deep(p.screen.chrome.root).replace(/\s+/g, ' '),
    answerOldest: (n, result = running()) => {
      for (const c of events().filter((x) => !answered.has(x.id)).slice(0, n)) {
        answered.add(c.id);
        p.answer(c.id, result);
      }
    },
    key: (name, type = 'keydown') => void el.dispatchEvent(new w.KeyboardEvent(type, { key: name, bubbles: true, cancelable: true })),
    events,
    phases: (calls = events()) => calls.map((c) => {
      const m = JSON.parse(String(argsOf(c).message)) as { payload: { key: string; phase: string } };
      return `${m.payload.phase} ${m.payload.key}`;
    }),
  };
}

test(`the person's key events are sent in the order they were made, at most ${MESSAGES_ON_THE_WAY} at once and the others in their turn`, async (t) => {
  assert.equal(MESSAGES_ON_THE_WAY, 4);
  const b = await board(t);
  for (let i = 0; i < 6; i++) {
    const k = i % 2 === 0 ? 'a' : 'b';
    b.key(k);
    b.key(k, 'keyup');
  }
  await pass(b.p);
  assert.deepEqual(b.phases(), ['down a', 'up a', 'down b', 'up b'], 'four on their way, the rest wait');
  b.answerOldest(1);
  await pass(b.p);
  assert.equal(b.events().length, 5, 'an answer makes room for the next');
  for (let i = 0; i < 12; i++) {
    b.answerOldest(4);
    await pass(b.p);
  }
  const want = Array.from({ length: 6 }, (_, i) => (i % 2 === 0 ? 'a' : 'b')).flatMap((k) => [`down ${k}`, `up ${k}`]);
  assert.deepEqual(b.phases(), want, 'every one, once, in order');
  assert.doesNotMatch(b.text(), /did not reach the app/);
});

test('a message the tools refused as busy is sent again after a pause, ahead of those that wait, and nothing is said of it', async (t) => {
  const b = await board(t);
  for (let i = 0; i < 3; i++) {
    b.key('a');
    b.key('a', 'keyup');
  }
  await pass(b.p);
  const first = b.events()[0]!;
  b.answered.add(first.id);
  b.p.answer(first.id, refused('busy', BUSY));
  await pass(b.p);
  assert.equal(b.events().length, 4, 'nothing is sent while the refused one waits to be sent again');
  await pass(b.p, BUSY_RETRY_MS);
  const again = b.events()[4]!;
  assert.equal(argsOf(again).message, argsOf(first).message, 'the same message, before the ones that waited');
  assert.doesNotMatch(b.text(), /still busy|Try again/);
  for (let i = 0; i < 6; i++) {
    b.answerOldest(4);
    await pass(b.p);
  }
  // The first, sent again, goes before the two that waited behind it; the three already on their way went before it.
  const texts = b.events().map((c) => String(argsOf(c).message));
  assert.equal(texts.length, 7);
  assert.equal(texts[4], texts[0]);
  assert.equal(new Set(texts).size, 6, 'each of the six once, the refused one twice');
  assert.deepEqual(b.phases(), ['down a', 'up a', 'down a', 'up a', 'down a', 'down a', 'up a']);
});

test(`a message refused as busy ${BUSY_RETRIES} times more is taken as refused, as before`, async (t) => {
  const b = await board(t);
  b.key('a');
  await pass(b.p);
  for (let i = 0; i <= BUSY_RETRIES; i++) {
    const last = b.events().at(-1)!;
    b.answered.add(last.id);
    b.p.answer(last.id, refused('busy', BUSY));
    await pass(b.p, BUSY_RETRY_MS);
  }
  assert.equal(b.events().length, BUSY_RETRIES + 1);
  assert.match(b.text(), /still busy/);
});

test(`at most ${MAX_WAITING_MESSAGES} messages wait behind those on their way; one beyond them does not reach the app and says so`, async (t) => {
  assert.equal(MAX_WAITING_MESSAGES, 64);
  const b = await board(t);
  for (let i = 0; i < MESSAGES_ON_THE_WAY + MAX_WAITING_MESSAGES + 1; i++) b.key('a', i % 2 === 0 ? 'keydown' : 'keyup');
  await pass(b.p, 20);
  assert.equal(b.events().length, MESSAGES_ON_THE_WAY);
  assert.ok(b.text().includes(LIVE_NOT_SENT), b.text());
});

test('what waits for a session the page left is dropped, and the new session does not wait for the old one\'s calls', async (t) => {
  const b = await board(t);
  for (let i = 0; i < 4; i++) {
    b.key('a');
    b.key('a', 'keyup');
  }
  await pass(b.p);
  assert.equal(b.events().length, 4);
  // The page's own question finds the app started again, while the four are still on their way.
  await pass(b.p, 1000);
  const poll = b.p.callsOf('app_view').filter((c) => argsOf(c).message === undefined).at(-1)!;
  b.p.answer(poll.id, running({ epoch: 'e2', tree: tree(1, node('canvas', { label: 'Board', scene: [], keys: ['a', 'b'] }, { key: '/c', events: ['key'], handled: ['key'] })) }));
  await pass(b.p, 20);
  const hellos = b.p.callsOf('app_view').filter((c) => String(argsOf(c).message ?? '').includes('"hello"'));
  assert.equal(hellos.length, 2, 'the new session says hello at once');
  b.answerOldest(4, running({ epoch: 'e2' }));
  await pass(b.p, 20);
  assert.equal(b.events().length, 4, 'none of the four that waited is sent');
});
