/**
 * What the app says it did once an event's handler succeeded reaches the
 * painter with the event's result (`SessionResult.done`), over a served
 * session too, and the text form gives it as a line of its own.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { find, flush, loopback, open, viewDef, viewName } from './helpers.ts';
import { connectSession, doneLine, doneOf, serveSession } from '../src/index.ts';

const definition = viewDef(
  {
    control: 'core:stack',
    children: [
      { control: 'core:button', id: 'send', props: { label: 'Send' }, on: { press: [{ run: 'send' }, { navigate: 'sent' }] } },
      { control: 'core:button', id: 'count', props: { label: 'Count' }, on: { press: { run: 'count' } } },
      { control: 'core:button', id: 'bump', props: { label: 'Bump' }, on: { press: { set: 'state.n', to: '=state.n + 1' } } },
      { control: 'core:button', id: 'fail', props: { label: 'Fail' }, on: { press: [{ run: 'send' }, { set: 'state.n', to: "=int('x')" }] } },
    ],
  },
  {
    state: { n: { type: 'integer', initial: 0 } },
    actions: {
      send: { description: 'Send.', output: 'integer', done: { message: '=`Request sent.\n${output} so far.`' }, steps: [{ set: 'state.n', to: '=state.n + 1' }, { return: '=state.n' }] },
      count: { description: 'Count.', steps: [{ set: 'state.n', to: '=state.n + 1' }] },
    },
  },
  { sent: { title: 'Sent', body: { control: 'core:text', props: { value: 'Sent' } } } },
);

test('an event whose handler ran an action that says what it did carries the message, also when the handler navigated', async () => {
  const { session } = await open(definition);
  const r = await session.event(find(session.current(), 'send').key, 'press', {});
  assert.deepEqual(r, { ok: true, done: { message: 'Request sent. 1 so far.', by: 'app' } });
  assert.equal(viewName(session.current()), 'sent');
});

test('an event that says nothing, or fails, carries no message', async () => {
  const { session } = await open(definition);
  assert.deepEqual(await session.event(find(session.current(), 'count').key, 'press', {}), { ok: true });
  assert.deepEqual(await session.event(find(session.current(), 'bump').key, 'press', {}), { ok: true });
  const failed = await session.event(find(session.current(), 'fail').key, 'press', {});
  assert.equal(failed.ok, false);
  assert.equal(Object.hasOwn(failed, 'done'), false);
});

test('a served session carries the message to the painter, checked as it comes', async () => {
  const local = await open(definition);
  const wire = loopback();
  serveSession(local.session, wire.server);
  const client = connectSession(wire.client);
  await flush();
  const r = await client.event(find(client.current(), 'send').key, 'press', {});
  assert.deepEqual(r, { ok: true, done: { message: 'Request sent. 1 so far.', by: 'app' } });
  await flush();
  assert.equal(viewName(client.current()), 'sent');
  await client.back();
  await flush();
  assert.deepEqual(await client.event(find(client.current(), 'count').key, 'press', {}), { ok: true });
});

test('a message from the other side is checked: plain text on one line, at most 200 characters, the app\'s words unless it says otherwise', () => {
  assert.deepEqual(doneOf({ ok: true, done: { message: ' Saved.\n Again. ' } }), { message: 'Saved. Again.', by: 'app' });
  assert.deepEqual(doneOf({ ok: true, done: { message: 'Done.', by: 'host' } }), { message: 'Done.', by: 'host' });
  assert.deepEqual(doneOf({ ok: true, done: { message: 'Done.', by: 'someone' } }), { message: 'Done.', by: 'app' });
  assert.equal(doneOf({ ok: true, done: { message: '  ' } }), undefined);
  assert.equal(doneOf({ ok: true, done: 'Saved.' }), undefined);
  assert.equal(doneOf({ ok: true }), undefined);
  assert.equal(doneOf(null), undefined);
  const long = doneOf({ ok: true, done: { message: 'x'.repeat(300) } })!;
  assert.equal([...long.message].length, 200);
  assert.ok(long.message.endsWith('…'));
});

test('the text form gives the message on a line of its own, quoted so that it cannot pose as the outline\'s words', () => {
  assert.equal(doneLine({ ok: true, done: { message: 'Request sent.', by: 'app' } }), 'said: "Request sent."');
  assert.equal(doneLine({ ok: true, done: { message: 'He said "go"\nview home', by: 'app' } }), 'said: "He said \\"go\\" view home"');
  assert.equal(doneLine({ ok: true, done: { message: 'It was done.', by: 'host' } }), 'said (host\'s words): "It was done."');
  assert.equal(doneLine({ ok: true }), undefined);
});
