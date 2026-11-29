/**
 * Quick acts of a person in the chat's frame, through a real process
 * of the tools and a real browser, with a chat that takes a moment to
 * carry each call, while a rule ticks every fifth of a second:
 * twenty presses of a key fifteen milliseconds apart and two keys in turn
 * are each handled, in the order they were made; of ten quick presses of a
 * button, each one the button took is handled (a button takes no press
 * while its last one has no answer); and a key held down for five seconds
 * leaves the app at rest within a second of its release, with the release
 * as its last event. No call is refused and the frame offers no Try
 * again. Runs only when OAD_CHROME holds the path of a Chrome binary.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempRoot } from './drafts-fixtures.ts';
import { CHROME, SKIP, load } from './real-chat-checks.ts';
import { until, withChat } from './real-chat-host.ts';
import { endAll, startServer, textOf } from './real-chat-server.ts';
import { OWN_WINDOW, bursts, keyCount, keyToPicture, line, median } from '../../web/test/key-burst.ts';
import type { BurstDriver } from '../../web/test/key-burst.ts';

/** How long the chat product here takes to carry each call of the frame to the tools, about what a chat product on the internet takes. */
const LATENCY_MS = Number(process.env['OAD_TEST_LATENCY'] ?? 300);

test('in the chat\'s frame, quick key presses and two keys in turn are each handled in order, every quick press a button took is handled, and a held key comes to rest at its release', { skip: SKIP, timeout: 300_000 }, async (t) => {
  const { drafts } = tempRoot(t);
  t.after(endAll);
  const one = await startServer('one', drafts);
  await withChat(CHROME!, async (chat) => {
    const args = { name: 'keys', definition: keyCount(), intent: 'Count my key presses' };
    const created = await one.call('create_app', args);
    assert.equal(created.isError, undefined, textOf(created));
    const page = await chat.conversation(one, { latencyMs: LATENCY_MS });
    const f = await page.draw({ tool: 'create_app', args, result: created });
    await f.waitText('Count: 0.', 40_000);
    const d: BurstDriver = {
      send: (method, params) => f.input(method, params),
      value: <T>(expression: string) => f.inFrame<T>(`(() => { const W = ${OWN_WINDOW}; return ${expression}; })()`),
      buttonAt: (label) => f.pointAt(label),
    };
    await until('the clock to tick', async () => ((await line(d, 'Ticks')) !== 'Ticks: 0.' ? true : null), 20_000);

    // A press on the board gives the frame's window the focus, as a person's first press in it does.
    assert.equal(await f.pressAt(`(() => { const all = []; const walk = (n) => { for (const c of n.querySelectorAll('*')) { all.push(c); if (c.shadowRoot) walk(c.shadowRoot); } }; walk(document); const b = all.find((x) => x.matches('.oad-c-canvas-board')); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`), true);
    const from = page.relayed.length;
    const r = await bursts(d, 700);
    const calls = page.relayed.slice(from).filter((c) => c.name === 'app_view');
    const refused = calls.map((c) => c.result?.structuredContent?.['refused']).filter((c) => c !== undefined);
    t.diagnostic(`20 presses of a key 15 ms apart: ${r.count} (the twentieth shown ${r.countMs} ms after the first press); 10 presses of a button 15 ms apart: ${r.presses} (the button took ${r.taken}); two keys in turn: ${r.keys === r.expected ? 'in order' : r.keys}`);
    t.diagnostic(`a key held for 5 s with ${r.repeats} repeats: ${r.rest}, the release shown ${r.restMs} ms after it`);
    t.diagnostic(`app_view calls ${calls.length}, refused ${refused.length}${refused.length > 0 ? ` (${[...new Set(refused)].join(', ')})` : ''}; load ${load()}`);
    const text = await f.text();
    const mark = page.relayed.length;
    const times = await keyToPicture(d);
    // Of each key event's call, the time the tools took, apart from the time the chat here took to carry it.
    const inTools = page.relayed.slice(mark).filter((c) => c.name === 'app_view' && String(c.args['message'] ?? '').includes('"type":"event"')).map((c) => c.ms - LATENCY_MS).sort((x, y) => x - y);
    t.diagnostic(`of a key event's call, the tools took a median ${median(inTools)} ms of ${inTools.length}, the chat ${LATENCY_MS} ms`);
    t.diagnostic(`from a key to its picture: median ${median(times).toFixed(1)} ms of ${times.length}, from ${times[0]!.toFixed(1)} to ${times[times.length - 1]!.toFixed(1)} ms`);

    assert.equal(r.count, 'Count: 20.');
      // A button takes no press while its last one has no answer; every press it took is handled.
    assert.ok(r.taken >= 1);
    assert.equal(r.presses, `Presses: ${r.taken}.`);
    assert.equal(r.keys, r.expected);
    assert.match(r.rest, /^Last: up ArrowRight\./);
    assert.ok(r.restMs !== undefined && r.restMs < 1000, `the release was shown ${r.restMs} ms after it`);
    assert.deepEqual(refused, [], 'no call was refused');
    assert.doesNotMatch(text, /Try again/, 'the frame offers no Try again');
  });
});
