/**
 * The keys of a canvas while its earlier key events wait for their answers:
 * every press and every release is sent, in order, however many wait; a
 * repeat of a key held down is sent only while fewer than `KEY_REPEAT_ROOM`
 * key events of the canvas wait, and passed over otherwise.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KEY_REPEAT_ROOM } from '../src/controls/canvas.ts';
import { node, paint, press, settle, view } from './paint-helpers.ts';

/** A canvas whose session holds back the answer to every key event until the test lets it go, oldest first. */
function heldKeys(): { p: ReturnType<typeof paint>; key(name: string, type?: 'keydown' | 'keyup', repeat?: boolean): void; release(): void; sent(): string[] } {
  const p = paint(view(node('canvas', { label: 'Board', scene: [], keys: ['ArrowRight', 'a', 'b'] }, { key: '/c', events: ['key'], handled: ['key'] })));
  const held: (() => void)[] = [];
  p.session.reply = () => new Promise((resolve) => held.push(() => resolve({ ok: true })));
  const board = p.el('/c').querySelector('canvas') as HTMLCanvasElement;
  return {
    p,
    key: (name, type = 'keydown', repeat = false) => void press(p.window, board, name, { repeat }, type),
    release: () => held.shift()?.(),
    sent: () => p.session.requests.map((c) => {
      const k = c.payload as { key: string; phase: string; repeat: boolean };
      return `${k.phase}${k.repeat ? ' repeat' : ''} ${k.key}`;
    }),
  };
}

test('canvas: presses and releases of keys are all sent in order while the ones before them wait for their answers', async () => {
  const t = heldKeys();
  for (let i = 0; i < 20; i++) {
    t.key(i % 2 === 0 ? 'a' : 'b');
    t.key(i % 2 === 0 ? 'a' : 'b', 'keyup');
  }
  await settle();
  const want = Array.from({ length: 20 }, (_, i) => (i % 2 === 0 ? 'a' : 'b')).flatMap((k) => [`down ${k}`, `up ${k}`]);
  assert.deepEqual(t.sent(), want, 'nothing is held back or passed over');
  await t.p.close();
});

test(`canvas: a key held down sends its repeats only while fewer than ${KEY_REPEAT_ROOM} key events wait, and its release always follows`, async () => {
  assert.equal(KEY_REPEAT_ROOM, 2);
  const t = heldKeys();
  t.key('ArrowRight');
  for (let i = 0; i < 5; i++) t.key('ArrowRight', 'keydown', true);
  await settle();
  assert.deepEqual(t.sent(), ['down ArrowRight', 'down repeat ArrowRight'], 'one repeat beside the press, the others passed over');
  // An answer makes room for one more repeat.
  t.release();
  await settle();
  for (let i = 0; i < 3; i++) t.key('ArrowRight', 'keydown', true);
  await settle();
  assert.deepEqual(t.sent(), ['down ArrowRight', 'down repeat ArrowRight', 'down repeat ArrowRight']);
  // The release is sent whatever waits.
  t.key('ArrowRight', 'keyup');
  await settle();
  assert.deepEqual(t.sent().at(-1), 'up ArrowRight');
  assert.equal(t.sent().length, 4);
  // A new press is never passed over either, nor its repeats once the answers came.
  for (let i = 0; i < 4; i++) t.release();
  await settle();
  t.key('a');
  t.key('a', 'keydown', true);
  t.key('a', 'keyup');
  await settle();
  assert.deepEqual(t.sent().slice(4), ['down a', 'down repeat a', 'up a']);
  await t.p.close();
});
