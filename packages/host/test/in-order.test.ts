/**
 * The page's messages to its host, sent one after another (`inOrder` in
 * `rejoin.ts`): each once the request of the one before it was answered, so
 * that they arrive in the order the session gave them; a request that
 * fails does not hold back the ones after it; what waits is bounded, and
 * dropped once the page stops.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_WAITING_SENDS, inOrder } from '../src/browser/rejoin.ts';

const settle = () => new Promise<void>((r) => setTimeout(r, 0));

/** A stand-in for the page's requests: each waits until the test answers it, oldest first. */
function requests(): { sent: string[]; answer(ok?: boolean): void; open(): number; send(text: string): Promise<unknown> } {
  const sent: string[] = [];
  const open: { resolve(): void; reject(e: Error): void }[] = [];
  return {
    sent,
    answer: (ok = true) => {
      const r = open.shift();
      if (ok) r?.resolve();
      else r?.reject(new Error('the request failed'));
    },
    open: () => open.length,
    send: (text) => {
      sent.push(text);
      return new Promise<void>((resolve, reject) => open.push({ resolve, reject }));
    },
  };
}

test('messages are sent one at a time, each once the request of the one before it was answered, in the order they were given', async () => {
  const r = requests();
  const out = inOrder(r.send);
  for (let i = 1; i <= 5; i++) out.send(`m${i}`);
  await settle();
  assert.deepEqual(r.sent, ['m1'], 'one request at a time');
  for (let i = 2; i <= 5; i++) {
    r.answer();
    await settle();
    assert.deepEqual(r.sent, Array.from({ length: i }, (_, j) => `m${j + 1}`));
    assert.equal(r.open(), 1);
  }
  r.answer();
  await settle();
  // Once nothing waits, the next message goes at once.
  out.send('m6');
  await settle();
  assert.deepEqual(r.sent.at(-1), 'm6');
});

test('a request that fails, or a send that throws, does not hold back the messages after it', async () => {
  const r = requests();
  const out = inOrder(r.send);
  out.send('a');
  out.send('b');
  out.send('c');
  await settle();
  r.answer(false);
  await settle();
  assert.deepEqual(r.sent, ['a', 'b']);
  r.answer();
  await settle();
  assert.deepEqual(r.sent, ['a', 'b', 'c']);
  const thrown: string[] = [];
  const other = inOrder((text) => {
    thrown.push(text);
    if (text === 'x') throw new Error('not sent');
    return Promise.resolve();
  });
  other.send('x');
  other.send('y');
  await settle();
  assert.deepEqual(thrown, ['x', 'y']);
});

test(`at most ${MAX_WAITING_SENDS} messages wait; one beyond them is not sent, and a stopped sender drops what waits and sends nothing more`, async () => {
  assert.equal(MAX_WAITING_SENDS, 256);
  const r = requests();
  const out = inOrder(r.send, 3);
  for (const t of ['on its way', 'w1', 'w2', 'w3', 'beyond']) {
    out.send(t);
    await settle();
  }
  for (let i = 0; i < 4; i++) {
    r.answer();
    await settle();
  }
  assert.deepEqual(r.sent, ['on its way', 'w1', 'w2', 'w3']);
  const s = requests();
  const stopped = inOrder(s.send);
  stopped.send('first');
  stopped.send('waits');
  await settle();
  stopped.stop();
  s.answer();
  await settle();
  stopped.send('after');
  await settle();
  assert.deepEqual(s.sent, ['first']);
});
