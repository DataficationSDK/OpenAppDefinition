/**
 * The page's decisions when its host stops or its stream connects again
 * (`rejoin.ts`), on a clock moved by hand with stand-ins for the requests,
 * the stream and the shell, and the real `askPage` against a real host.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FIRST_GAP_MS, LOOK_FOR_MS, MARK_HEADER, MAX_GAP_MS, NOT_CONNECTED, REQUEST_MS, RUN_HEADER, askPage, endsForGood, firstEvent, lookForApp, pageAnswer, pageLife, pageSender, reopenAllowing, sameMark } from '../src/browser/rejoin.ts';
import type { PageAnswer, PageLife, PageParts, PageReply, StopReason } from '../src/browser/rejoin.ts';
import { runApp } from '../src/index.ts';
import { inPlaceHooks } from '../src/run.ts';
import { HandClock, StandInPage, counterDefinition, openAllowing, pageDataAt, tempDir, writeApp } from './helpers.ts';

/** Lets settled promises run their callbacks: one turn of the event loop, with no time involved. */
const settle = (): Promise<void> => new Promise((r) => setImmediate(r));

/** Requests whose answers the test gives one at a time. */
class Asking<A = PageAnswer> {
  readonly pending: { resolve: (a: A) => void; reject: (e: Error) => void; signal: AbortSignal; done: boolean }[] = [];
  most = 0;
  ask = (signal: AbortSignal): Promise<A> =>
    new Promise((resolve, reject) => {
      const entry = { resolve, reject, signal, done: false };
      this.pending.push(entry);
      this.most = Math.max(this.most, this.open);
      signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    });
  get open(): number {
    return this.pending.filter((p) => !p.signal.aborted && !p.done).length;
  }
  async answer(a: A | Error): Promise<void> {
    const p = this.pending.at(-1)!;
    p.done = true;
    if (a instanceof Error) p.reject(a);
    else p.resolve(a);
    await settle();
  }
}

function looking(clock: HandClock, asking: Asking): { stops: StopReason[]; look: ReturnType<typeof lookForApp> } {
  const stops: StopReason[] = [];
  const look = lookForApp({ ask: asking.ask, now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer, onStop: (why) => stops.push(why) });
  return { stops, look };
}

test('looking asks at once, then after gaps that grow to the most, one request and one timer at a time, and stops after a minute', async () => {
  const clock = new HandClock();
  const asking = new Asking();
  const { stops, look } = looking(clock, asking);
  assert.equal(look.asked, 1, 'the first request goes at once');
  const gaps: number[] = [];
  while (look.active) {
    assert.ok(clock.timers.size <= 1, 'at most one timer');
    assert.ok(asking.open <= 1, 'at most one request under way');
    await asking.answer(asking.pending.length % 2 === 0 ? 'later' : new Error('connection refused'));
    if (!look.active) break;
    assert.equal(clock.timers.size, 1);
    gaps.push(clock.fireNext()!);
  }
  assert.deepEqual(stops, ['time']);
  assert.equal(gaps[0], FIRST_GAP_MS);
  assert.deepEqual(gaps.slice(0, 5), [1000, 1500, 2250, 3375, 5000]);
  assert.ok(gaps.slice(4, -1).every((g) => g === MAX_GAP_MS));
  assert.ok(clock.t <= LOOK_FOR_MS, 'no request after the minute');
  assert.equal(asking.most, 1);
  assert.equal(clock.timers.size, 0);
  assert.ok(look.asked <= 2 + LOOK_FOR_MS / 1000, `a bounded number of requests (${look.asked})`);
});

test('looking ends on any answer but "not yet", and gives up a request that hangs', async () => {
  for (const [answer, why] of [['page', 'page'], ['nobody', 'nobody'], ['same', 'same'], ['foreign', 'foreign']] as const) {
    const clock = new HandClock();
    const asking = new Asking();
    const { stops, look } = looking(clock, asking);
    await asking.answer('later');
    clock.fireNext();
    await asking.answer(answer);
    assert.deepEqual(stops, [why]);
    assert.equal(look.active, false);
    assert.equal(clock.timers.size, 0);
  }
  const clock = new HandClock();
  const asking = new Asking();
  const { look } = looking(clock, asking);
  assert.equal(clock.fireNext(), REQUEST_MS, 'the request under way has its own limit');
  assert.equal(asking.pending[0]!.signal.aborted, true);
  await settle();
  assert.equal(look.active, true, 'a hung request counts as not yet');
  assert.equal(clock.timers.size, 1);
  look.stop();
  assert.equal(clock.timers.size, 0);
});

const MARK = 'q2V0aGlzLWlzLXRoZS1tYXJrLW9mLXRoaXMtYWRkcmVzcw';
const OTHER_SEAT = 'b3RoZXItc2VhdC1oYXMtYS1tYXJrLW9mLWl0cy1vd24tdG9v';

/** An answer at the page's address. */
function reply(status: number, headers: { type?: string | null; mark?: string | null; run?: string | null } = {}): PageReply {
  return { status, contentType: headers.type === undefined ? 'text/html; charset=utf-8' : headers.type, mark: headers.mark ?? null, run: headers.run ?? null };
}

test('a mark is compared whole: the same mark matches, anything else does not, and a page without one matches nothing', () => {
  assert.equal(sameMark(MARK, MARK), true);
  assert.equal(sameMark(MARK, `${MARK}x`), false);
  assert.equal(sameMark(MARK, MARK.slice(0, -1)), false);
  assert.equal(sameMark(MARK, OTHER_SEAT), false);
  assert.equal(sameMark(MARK, `${MARK}, ${MARK}`), false, 'a header sent twice is not the mark');
  assert.equal(sameMark(MARK, null), false);
  assert.equal(sameMark(MARK, 7), false);
  assert.equal(sameMark('', ''), false);
  assert.equal(sameMark(null, null), false);
  assert.equal(sameMark(undefined, MARK), false);
});

test('what an answer means while looking: only the app\'s page with this page\'s mark is the app', () => {
  const own = { mark: MARK, run: 3 };
  assert.equal(pageAnswer(reply(200, { mark: MARK, run: '4' }), own), 'page', 'the mark and another run');
  assert.equal(pageAnswer(reply(200, { mark: MARK, run: '3' }), own), 'same', 'the mark and the same run');
  assert.equal(pageAnswer(reply(200, { run: '4' }), own), 'foreign', 'no mark');
  assert.equal(pageAnswer(reply(200, { mark: OTHER_SEAT, run: '4' }), own), 'foreign', 'another seat\'s mark');
  assert.equal(pageAnswer(reply(200, { mark: MARK, run: '4', type: 'application/json' }), own), 'foreign', 'the mark on something that is not a page');
  assert.equal(pageAnswer(reply(200, { mark: MARK }), own), 'foreign', 'the mark without a run');
  assert.equal(pageAnswer(reply(200, { mark: MARK, run: '04' }), own), 'foreign', 'a run not written as the host writes one');
  assert.equal(pageAnswer(reply(503, { type: 'text/plain; charset=utf-8' }), own), 'later');
  assert.equal(pageAnswer(reply(404, { type: 'text/plain; charset=utf-8' }), own), 'nobody');
  assert.equal(pageAnswer(reply(500, { type: null }), own), 'foreign');
  assert.equal(pageAnswer(reply(302, { mark: MARK, run: '4' }), own), 'foreign');
  assert.equal(pageAnswer(reply(200, { mark: MARK, run: '4' }), { mark: null, run: 3 }), 'foreign', 'a page without a mark never takes an answer for the app');
  assert.equal(endsForGood({ state: 'ended', reason: 'dismissed' }), true);
  assert.equal(endsForGood({ state: 'ended', reason: 'access' }), true);
  assert.equal(endsForGood({ state: 'ended', reason: 'update' }), false);
});

test('what the first event of a stream means: only a connection event with this page\'s mark is the app\'s', () => {
  const own = { mark: MARK, run: 3 };
  assert.equal(firstEvent('connection', { id: 'a', run: 3, mark: MARK }, own), 'same');
  assert.equal(firstEvent('connection', { id: 'a', run: 4, mark: MARK }, own), 'reload');
  assert.equal(firstEvent('connection', { id: 'a', run: 4 }, own), 'foreign');
  assert.equal(firstEvent('connection', { id: 'a', run: 4, mark: OTHER_SEAT }, own), 'foreign');
  assert.equal(firstEvent('connection', { id: 'a', mark: MARK }, own), 'foreign');
  assert.equal(firstEvent('host', { run: 4, mark: MARK }, own), 'foreign', 'any other event first');
  assert.equal(firstEvent('connection', null, own), 'foreign');
});

/** A page's parts with stand-ins that record what was done. */
function page(run: unknown = 1, mark: unknown = MARK): { parts: PageParts; done: string[]; clock: HandClock; asking: Asking<PageReply> } {
  const clock = new HandClock();
  const asking = new Asking<PageReply>();
  const done: string[] = [];
  const parts: PageParts = {
    run,
    mark,
    ask: asking.ask,
    reload: () => done.push('reload'),
    closeStream: () => done.push('closeStream'),
    showEnded: (reason) => done.push(`ended:${String(reason)}`),
    showReturning: () => done.push('returning'),
    showStoppedLooking: () => done.push('stoppedLooking'),
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  };
  return { parts, done, clock, asking };
}

/** Lets a page's looking run until it stops, answering "not yet" and moving the clock between requests. Returns the requests sent. */
async function untilStopped(p: ReturnType<typeof page>, life: ReturnType<typeof pageLife>): Promise<number> {
  while (life.looking!.active) {
    await p.asking.answer(reply(503, { type: 'text/plain; charset=utf-8' }));
    if (!life.looking!.active) break;
    p.clock.fireNext();
  }
  return p.asking.pending.length;
}

test('the host said it returns: one quiet line, the stream closed, an ask at once, and a reload once the app\'s page answers with the mark and another run', async () => {
  const p = page();
  const life = pageLife(p.parts);
  life.closed({ type: 'status', state: 'closed', returning: true });
  assert.deepEqual(p.done, ['returning', 'closeStream'], 'the stream is closed before the looking starts');
  assert.equal(life.looking?.asked, 1, 'asked at once');
  life.closed({ type: 'status', state: 'closed', returning: true });
  assert.equal(p.asking.pending.length, 1, 'one looking per page');
  await p.asking.answer(reply(503, { type: 'text/plain; charset=utf-8' }));
  p.clock.fireNext();
  await p.asking.answer(new Error('connection refused'));
  p.clock.fireNext();
  await p.asking.answer(reply(200, { mark: MARK, run: '2' }));
  assert.deepEqual(p.done, ['returning', 'closeStream', 'reload']);
  assert.equal(p.clock.timers.size, 0);
});

test('while looking, an answer without the page\'s mark is not the app: nothing loads, nothing more is asked, and the page says the app did not come back', async () => {
  for (const [what, answer] of [
    ['no mark', reply(200, { run: '2' })],
    ['another seat\'s mark', reply(200, { mark: OTHER_SEAT, run: '2' })],
    ['not a page', reply(200, { type: 'text/plain', mark: MARK, run: '2' })],
    ['another status', reply(500, { type: null })],
  ] as const) {
    const p = page();
    const life = pageLife(p.parts);
    life.closed({ state: 'closed', returning: true });
    await p.asking.answer(answer);
    assert.deepEqual(p.done, ['returning', 'closeStream', 'stoppedLooking'], what);
    assert.equal(life.looking!.active, false, what);
    assert.equal(p.clock.timers.size, 0, `${what}: no timer is left`);
    assert.equal(p.asking.pending.length, 1, `${what}: nothing more is asked`);
  }
  // The same run while the host said it returns is not the app that returns either.
  const same = page(2);
  const life = pageLife(same.parts);
  life.closed({ state: 'closed', returning: true });
  await same.asking.answer(reply(200, { mark: MARK, run: '2' }));
  assert.deepEqual(same.done, ['returning', 'closeStream', 'stoppedLooking']);
});

test('the looking ends without the app: nobody\'s address shows that access ended, and the minute passing says the app did not come back', async () => {
  const refused = page();
  pageLife(refused.parts).closed({ state: 'closed', returning: true });
  await refused.asking.answer(reply(404, { type: 'text/plain; charset=utf-8' }));
  assert.deepEqual(refused.done, ['returning', 'closeStream', 'ended:access'], 'not an invitation to reload');
  const timedOut = page();
  const life = pageLife(timedOut.parts);
  life.closed({ state: 'closed', returning: true });
  const asked = await untilStopped(timedOut, life);
  assert.deepEqual(timedOut.done, ['returning', 'closeStream', 'stoppedLooking']);
  assert.ok(timedOut.clock.t <= LOOK_FOR_MS && asked <= 2 + LOOK_FOR_MS / 1000);
});

test('a host that stops for good is shown as stopped, its stream is closed at once, and the page asks nothing more', () => {
  const p = page();
  const life = pageLife(p.parts);
  assert.equal(life.connected({ id: 'a', run: 1, mark: MARK }), 'same');
  life.closed({ state: 'closed' });
  assert.deepEqual(p.done, ['closeStream', 'ended:stopped']);
  assert.equal(life.looking, undefined);
  life.streamFailed(true);
  life.closed({ state: 'closed', returning: true });
  assert.equal(life.connected({ id: 'b', run: 2, mark: MARK }), 'refused', 'nothing on a stream counts after a final end');
  assert.equal(life.event('host', '{}'), false);
  assert.equal(p.asking.pending.length, 0);
  assert.ok(!p.done.includes('reload'));
});

test('an end that is final for this person closes the stream at once, and the page never looks, even when the host says it returns', () => {
  for (const reason of ['dismissed', 'access']) {
    const p = page();
    const life = pageLife(p.parts);
    life.ended({ state: 'ended', reason });
    assert.deepEqual(p.done, ['closeStream', `ended:${reason}`]);
    life.closed({ state: 'closed', returning: true });
    life.streamFailed(true);
    assert.deepEqual(p.done, ['closeStream', `ended:${reason}`, 'ended:stopped']);
    assert.equal(life.looking, undefined);
  }
  // An end that is not final (the session was updated) leaves the stream as it was and does not keep the page from returning.
  const p = page();
  const life = pageLife(p.parts);
  life.ended({ state: 'ended', reason: 'update' });
  assert.deepEqual(p.done, ['ended:update']);
  life.closed({ state: 'closed', returning: true });
  assert.deepEqual(p.done, ['ended:update', 'returning', 'closeStream']);
});

test('a stream\'s first event: the mark and the page\'s run go on, the mark and another run reload, anything else closes the stream and shows the app stopped', () => {
  const same = page(3);
  const life = pageLife(same.parts);
  life.opened();
  assert.equal(life.event('host', '{"type":"status","state":"ready"}'), false, 'nothing is acted on before the stream proved itself');
  assert.deepEqual(same.done, ['closeStream', 'ended:stopped'], 'an event other than the connection first is not the host\'s');

  const proved = page(3);
  const provedLife = pageLife(proved.parts);
  provedLife.opened();
  assert.equal(provedLife.event('connection', JSON.stringify({ id: 'a', run: 3, mark: MARK })), true);
  assert.equal(provedLife.event('host', '{}'), true, 'events after the proof are acted on');
  assert.equal(provedLife.event('view', '{}'), true);
  // The browser connects the stream again by itself: the new stream proves itself again.
  provedLife.opened();
  assert.equal(provedLife.event('view', '{}'), false);
  assert.deepEqual(proved.done, ['closeStream', 'ended:stopped']);

  const again = page(3);
  const againLife = pageLife(again.parts);
  againLife.opened();
  assert.equal(againLife.connected({ id: 'a', run: 3, mark: MARK }), 'same');
  againLife.opened();
  assert.equal(againLife.connected({ id: 'b', run: 3, mark: MARK }), 'same');
  assert.deepEqual(again.done, [], 'no reload and no closing: the browser reconnects as it always did');

  const other = page(3);
  const otherLife = pageLife(other.parts);
  assert.equal(otherLife.connected({ id: 'c', run: 4, mark: MARK }), 'reload');
  assert.deepEqual(other.done, ['closeStream', 'reload']);
  assert.equal(otherLife.connected({ id: 'd', run: 5, mark: MARK }), 'refused');
  assert.deepEqual(other.done, ['closeStream', 'reload'], 'one reload, however many streams');

  for (const [what, first] of [
    ['no mark', { id: 'e', run: 4 }],
    ['another seat\'s mark', { id: 'f', run: 4, mark: OTHER_SEAT }],
    ['no mark and the same run', { id: 'g', run: 3 }],
    ['another seat\'s mark and the same run', { id: 'h', run: 3, mark: OTHER_SEAT }],
  ] as const) {
    const p = page(3);
    const l = pageLife(p.parts);
    assert.equal(l.connected(first), 'refused', what);
    assert.deepEqual(p.done, ['closeStream', 'ended:stopped'], what);
    l.streamFailed(true);
    l.closed({ state: 'closed', returning: true });
    assert.equal(p.asking.pending.length, 0, `${what}: nothing more is asked`);
  }
  const unmarked = page(1, null);
  assert.equal(pageLife(unmarked.parts).connected({ id: 'e', run: 2 }), 'refused', 'a page without a mark never reloads');
  assert.ok(!unmarked.done.includes('reload'));
});

test('a stream that gave up looks for the app: across a gap it reloads once the new run answers with the mark', async () => {
  const p = page(1);
  const life = pageLife(p.parts);
  life.streamFailed(false);
  assert.equal(life.looking, undefined, 'a stream the browser connects again is left to it');
  life.streamFailed(true);
  assert.deepEqual(p.done, [], 'no line is shown: the connection-lost words stay');
  assert.equal(p.asking.pending.length, 1, 'asked at once');
  await p.asking.answer(reply(503, { type: 'text/plain; charset=utf-8' }));
  p.clock.fireNext();
  await p.asking.answer(reply(200, { mark: MARK, run: '2' }));
  assert.deepEqual(p.done, ['reload']);
});

test('a stream that gave up and finds its own run (refused for too many pages, say) stays as it was, and never looks again', async () => {
  const p = page(1);
  const life = pageLife(p.parts);
  life.streamFailed(true);
  await p.asking.answer(reply(200, { mark: MARK, run: '1' }));
  assert.deepEqual(p.done, [], 'nothing loads and nothing is shown');
  assert.equal(life.looking!.active, false);
  life.streamFailed(true);
  life.closed({ state: 'closed', returning: true });
  assert.equal(p.asking.pending.length, 1, 'one looking per page');
  assert.equal(p.clock.timers.size, 0);
});

test('a stream that gave up at an address that is nobody\'s shows that access ended; at something that is not the app, that the app did not come back', async () => {
  const nobody = page(1);
  pageLife(nobody.parts).streamFailed(true);
  await nobody.asking.answer(reply(404, { type: 'text/plain; charset=utf-8' }));
  assert.deepEqual(nobody.done, ['ended:access']);
  for (const answer of [reply(200, { run: '2' }), reply(200, { mark: OTHER_SEAT, run: '2' })]) {
    const foreign = page(1);
    const life = pageLife(foreign.parts);
    life.streamFailed(true);
    await foreign.asking.answer(answer);
    assert.deepEqual(foreign.done, ['stoppedLooking']);
    assert.equal(foreign.asking.pending.length, 1, 'nothing more is asked');
    assert.equal(life.looking!.active, false);
  }
  const timedOut = page(1);
  const life = pageLife(timedOut.parts);
  life.streamFailed(true);
  await untilStopped(timedOut, life);
  assert.deepEqual(timedOut.done, ['stoppedLooking']);
});

test('a stream that gave up after the host ended this address does not look', () => {
  const p = page(1);
  const life = pageLife(p.parts);
  life.ended({ state: 'ended', reason: 'update' });
  life.streamFailed(true);
  assert.equal(life.looking, undefined);
  assert.deepEqual(p.done, ['ended:update']);
});

test('askPage sends a plain GET that carries nothing else, reads the status and the three headers, and reads no body', async () => {
  let seen: RequestInit | undefined;
  let cancelled = false;
  const fake = (async (_url: string, init: RequestInit) => {
    seen = init;
    return {
      status: 200,
      headers: new Headers({ 'content-type': 'text/html; charset=utf-8', [MARK_HEADER]: MARK, [RUN_HEADER]: '2' }),
      body: { cancel: async () => void (cancelled = true) },
    } as unknown as Response;
  }) as typeof fetch;
  assert.deepEqual(await askPage('http://127.0.0.1:1/x/', new AbortController().signal, fake), { status: 200, contentType: 'text/html; charset=utf-8', mark: MARK, run: '2' });
  assert.equal(seen?.method, 'GET');
  assert.equal(seen?.credentials, 'omit');
  assert.equal(seen?.redirect, 'error');
  assert.equal(seen?.referrerPolicy, 'no-referrer');
  assert.equal(seen?.cache, 'no-store');
  assert.equal(seen?.headers, undefined, 'no header is sent, so the mark is never sent');
  assert.equal(seen?.body, undefined);
  assert.equal(cancelled, true);
});

test('askPage against a real host: not yet in the gap, the page with the mark and the new run once the new app serves, and nobody\'s at an address that ended', async (t) => {
  const dir = tempDir(t);
  const path = writeApp(dir, counterDefinition());
  const options = { definition: path, data: join(dir, 'data'), people: [{ id: 'maria', name: 'Maria' }, { id: 'fin', name: 'Fin' }], timeouts: { approvalMs: 10_000 } };
  const running = await runApp(options);
  t.after(() => running.close());
  const owner = await openAllowing(running.url);
  t.after(() => owner.close());
  t.after(() => {
    inPlaceHooks.gap = undefined;
  });
  const own = { mark: owner.mark, run: owner.run };
  assert.equal(typeof owner.mark, 'string');
  const signal = new AbortController().signal;
  assert.equal(pageAnswer(await askPage(running.url, signal), own), 'same', 'the page that serves now carries the mark and its own run');
  let inGap: PageReply | undefined;
  inPlaceHooks.gap = async () => {
    inGap = await askPage(running.url, signal);
  };
  const next = await runApp({ ...options, replaces: running });
  t.after(() => next.close());
  assert.equal(inGap?.mark, null, 'the gap\'s answer carries no mark');
  assert.equal(pageAnswer(inGap!, own), 'later');
  assert.equal(pageAnswer(await askPage(next.url, signal), own), 'page');
  const fin = next.people.find((p) => p.id === 'fin')!.urls['browser']!;
  assert.equal(pageAnswer(await askPage(fin, signal), own), 'foreign', 'another seat\'s page does not carry this page\'s mark');
  next.dismiss('fin');
  assert.equal(pageAnswer(await askPage(fin, signal), own), 'nobody');
  await next.close();
  await assert.rejects(askPage(next.url, signal), 'a refused connection rejects, which the looking counts as not yet');
});

/**
 * A program that binds a port the host let go and answers as an app would:
 * its own page (with a mark of its own making) at every path, and at a
 * stream's path a stream whose first event names another run.
 */
function standInProgram(port: number): Promise<{ server: Server; seen: string[] }> {
  const seen: string[] = [];
  const server = createServer((req, res) => {
    seen.push(`${req.method ?? ''} ${req.url ?? ''}`);
    if ((req.url ?? '').endsWith('/events')) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(`event: connection\ndata: ${JSON.stringify({ id: 'x', run: 999, mark: 'a-mark-of-its-own-making' })}\n\nevent: host\ndata: {"type":"status","state":"ready"}\n\n`);
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'OAD-Mark': 'a-mark-of-its-own-making', 'OAD-Run': '999' });
    res.end('<!doctype html><script src="/its-own.js"></script>');
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen({ port, host: '127.0.0.1', exclusive: true }, () => resolve({ server, seen }));
  });
}

/** A promise and the function that resolves it. */
function gate(): { wait: Promise<void>; open: () => void } {
  let open!: () => void;
  const wait = new Promise<void>((r) => (open = r));
  return { wait, open };
}

test('after a real stop, a program that binds the freed port gets no page to load anything and is asked nothing at all', async (t) => {
  const dir = tempDir(t);
  const running = await runApp({ definition: writeApp(dir, counterDefinition()), data: join(dir, 'data'), timeouts: { approvalMs: 10_000 } });
  t.after(() => running.close());
  const owner = await openAllowing(running.url);
  t.after(() => owner.close());
  const awake = await StandInPage.open(running.url);
  t.after(() => awake.close());
  // A page asleep through the stop: it acts on nothing, so it never hears that the host stopped.
  const asleep = await StandInPage.open(running.url);
  t.after(() => asleep.close());
  const retry = gate();
  awake.retry = retry.wait;
  asleep.retry = retry.wait;
  asleep.asleep = true;
  owner.close();
  await running.close();
  await awake.waitFor(() => awake.done.includes('ended:stopped'), 10_000, 'the page to show that the app stopped');
  await asleep.waitFor(() => asleep.drops === 1, 10_000, 'the sleeping page\'s stream to drop');
  assert.deepEqual(awake.done, ['closeStream', 'ended:stopped'], 'the stream is closed at the final end');

  const program = await standInProgram(Number(new URL(running.url).port));
  t.after(() => new Promise<void>((r) => program.server.close(() => r())));
  asleep.asleep = false;
  // The browser's wait before it connects a dropped stream again is over.
  retry.open();
  await asleep.waitFor(() => asleep.drops === 2, 10_000, 'the sleeping page\'s stream to reach the program');
  assert.equal(awake.connects, 1, 'the page that heard the stop connects nothing again');
  assert.equal(awake.life.looking, undefined);
  assert.deepEqual(asleep.done, ['closeStream', 'ended:stopped'], 'a stream without the page\'s mark is closed and shown as stopped');
  assert.equal(asleep.connects, 2);
  for (const page of [awake, asleep]) assert.ok(!page.done.includes('reload'), 'nothing loads');
  assert.deepEqual(program.seen.map((l) => l.replace(/\/[^/]+\//, '/<token>/')), ['GET /<token>/events'], 'only the stream the sleeping page had open reached it, once');
  await new Promise((r) => setImmediate(r));
  assert.equal(asleep.connects, 2, 'and is not connected again');
});

test('after a start in place that failed, a program that binds the freed port gets no looking page to load anything', async (t) => {
  const dir = tempDir(t);
  const options = { definition: writeApp(dir, counterDefinition()), data: join(dir, 'data'), timeouts: { approvalMs: 10_000 } };
  const running = await runApp(options);
  t.after(() => running.close());
  const owner = await openAllowing(running.url);
  t.after(() => owner.close());
  const page = await StandInPage.open(running.url);
  t.after(() => page.close());
  const asking = gate();
  page.asking = asking.wait;
  const lock = join(dir, 'data', 'apps', 'com.example.hostcounter', 'lock');
  // The data directory is taken by another live process the moment the old app released it.
  inPlaceHooks.gap = () => writeFileSync(lock, `${process.ppid}\n`);
  t.after(() => {
    inPlaceHooks.gap = undefined;
    rmSync(lock, { force: true });
  });
  await assert.rejects(runApp({ ...options, replaces: running }));
  assert.deepEqual(page.done, ['returning', 'closeStream'], 'the page was told the app returns, and looks');
  const program = await standInProgram(Number(new URL(running.url).port));
  t.after(() => new Promise<void>((r) => program.server.close(() => r())));
  asking.open();
  await page.waitFor(() => page.life.looking?.active === false, 10_000, 'the looking to end');
  assert.deepEqual(page.done, ['returning', 'closeStream', 'stoppedLooking'], 'the program\'s page is not the app: nothing loads');
  assert.equal(page.connects, 1, 'the stream was not connected again');
  assert.deepEqual(program.seen.map((l) => l.replace(/\/[^/]+\//, '/<token>/')), ['GET /<token>/'], 'one request, and no more');
  assert.equal(page.clock.timers.size, 0, 'nothing more will be asked');
});

test('a stream that connects again during a start in place is refused and given up; the page looks, and loads itself again once the new run answers with its mark', async (t) => {
  const dir = tempDir(t);
  const options = { definition: writeApp(dir, counterDefinition()), data: join(dir, 'data'), timeouts: { approvalMs: 10_000 } };
  const running = await runApp(options);
  t.after(() => running.close());
  const owner = await openAllowing(running.url);
  t.after(() => owner.close());
  const page = await StandInPage.open(running.url);
  t.after(() => page.close());
  // Asleep through the start in place, it never hears that the app returns; its stream drops and the browser connects it again in the gap.
  page.asleep = true;
  const retry = gate();
  page.retry = retry.wait;
  const asking = gate();
  page.asking = asking.wait;
  t.after(() => {
    inPlaceHooks.gap = undefined;
  });
  inPlaceHooks.gap = async () => {
    page.asleep = false;
    retry.open();
    await page.waitFor(() => page.drops === 2, 10_000, 'the stream to be refused in the gap');
  };
  owner.close();
  const next = await runApp({ ...options, replaces: running });
  t.after(() => next.close());
  assert.equal(page.life.looking?.active, true, 'the stream was given up, so the page looks');
  assert.deepEqual(page.done, [], 'nothing is shown meanwhile but the connection lost');
  asking.open();
  await page.waitFor(() => page.done.includes('reload'), 10_000, 'the page to load itself again');
  assert.deepEqual(page.done, ['reload'], 'the browser had given the stream up already');
});

test('a stream refused for too many pages finds its own run: the page stays as it was and asks nothing more', async (t) => {
  const dir = tempDir(t);
  const running = await runApp({ definition: writeApp(dir, counterDefinition()), data: join(dir, 'data'), timeouts: { approvalMs: 10_000 }, limits: { streamsPerAddress: 1 } });
  t.after(() => running.close());
  const owner = await openAllowing(running.url);
  const data = (await pageDataAt(running.url))!;
  owner.close();
  const first = await StandInPage.open(running.url);
  t.after(() => first.close());
  const second = new StandInPage(running.url, data);
  t.after(() => second.close());
  second.connect();
  await second.waitFor(() => second.life.looking?.active === false, 10_000, 'the looking to end');
  assert.equal(second.drops, 1);
  assert.deepEqual(second.done, [], 'no reload and no line: the connection-lost words stay');
  assert.equal(second.connects, 1);
  assert.equal(second.clock.timers.size, 0);
});

test('proved holds from the first event that proved the stream open now until that stream fails, is closed or the host ends; nothing waits for a first event', () => {
  const p = page(3);
  const life = pageLife(p.parts);
  assert.equal(life.proved, false, 'nothing is proved before a stream');
  life.opened();
  assert.equal(life.proved, false, 'a stream that merely opened proves nothing');
  assert.equal(p.clock.timers.size, 0, 'no deadline is set for a first event');
  assert.equal(p.clock.fireNext(), undefined);
  assert.equal(life.proved, false);
  assert.deepEqual(p.done, [], 'a stream that sends no first event is left as it is');
  assert.equal(life.event('connection', JSON.stringify({ id: 'a', run: 3, mark: MARK })), true);
  assert.equal(life.proved, true);
  life.streamFailed(false);
  assert.equal(life.proved, false, 'a stream that dropped stops the sending at once, although the browser connects it again');
  life.opened();
  assert.equal(life.proved, false);
  assert.equal(life.connected({ id: 'b', run: 3, mark: MARK }), 'same');
  assert.equal(life.proved, true, 'the stream that came back and proved itself sends again');
  life.opened();
  assert.equal(life.proved, false, 'a stream opened again proves itself again');
  assert.equal(life.connected({ id: 'c', run: 3, mark: MARK }), 'same');
  life.streamFailed(true);
  assert.equal(life.proved, false, 'a stream the browser gave up');
  assert.deepEqual(p.done, [], 'the page of a host that goes on is left as it was');

  const ends: [string, (l: PageLife, opened: () => void) => void][] = [
    ['the host stops for good', (l) => l.closed({ state: 'closed' })],
    ['the host stops in order to return', (l) => l.closed({ state: 'closed', returning: true })],
    ['this person\'s access ended', (l) => l.ended({ state: 'ended', reason: 'dismissed' })],
    ['a stream reached another run', (l, opened) => (opened(), l.event('connection', JSON.stringify({ id: 'x', run: 4, mark: MARK })))],
    ['a stream that is not the app\'s', (l, opened) => (opened(), l.event('connection', JSON.stringify({ id: 'x', run: 3 })))],
  ];
  for (const [what, act] of ends) {
    const q = page(3);
    const l = pageLife(q.parts);
    l.opened();
    l.connected({ id: 'a', run: 3, mark: MARK });
    assert.equal(l.proved, true, what);
    act(l, () => l.opened());
    assert.equal(l.proved, false, what);
    l.opened();
    assert.equal(l.connected({ id: 'b', run: 3, mark: MARK }), 'refused', `${what}: nothing proves a stream again`);
    assert.equal(l.proved, false, what);
  }
});

test('pageSender makes no request unless the stream is proved, and rejects instead; once proved it sends a plain POST of JSON', async () => {
  const calls: [string, RequestInit][] = [];
  const fake = (async (url: string, init: RequestInit) => {
    calls.push([url, init]);
    return new Response(null, { status: 204 });
  }) as typeof fetch;
  const p = page(3);
  const life = pageLife(p.parts);
  const send = pageSender(life, fake);
  await assert.rejects(send('http://127.0.0.1:1/x/info', '{}'), { message: NOT_CONNECTED });
  life.opened();
  await assert.rejects(send('http://127.0.0.1:1/x/info', '{}'), { message: NOT_CONNECTED });
  assert.equal(calls.length, 0, 'nothing is sent before the first event');
  life.connected({ id: 'a', run: 3, mark: MARK });
  assert.equal((await send('http://127.0.0.1:1/x/info', '{"part":"explanation"}')).status, 204);
  assert.equal(calls.length, 1);
  const [url, init] = calls[0]!;
  assert.equal(url, 'http://127.0.0.1:1/x/info');
  assert.deepEqual(init, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"part":"explanation"}', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer' });
  life.streamFailed(false);
  await assert.rejects(send('http://127.0.0.1:1/x/view/a', '{}'), { message: NOT_CONNECTED });
  assert.equal(calls.length, 1, 'nothing is sent once the stream failed');
});

test('a press to turn permissions on that could not be sent can be made again; one the host answered is not offered again', async () => {
  const bodies: string[] = [];
  let status = 200;
  const fake = (async (_url: string, init: RequestInit) => {
    bodies.push(String(init.body));
    return new Response(JSON.stringify({ state: 'ready' }), { status, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  const p = page(3);
  const life = pageLife(p.parts);
  const send = pageSender(life, fake);
  const tried: string[] = [];
  const reopen = (body: string): Promise<Response> => send('http://127.0.0.1:1/x/reopen', body);
  // The page is not connected: nothing leaves, and the keys are not counted as tried.
  await assert.rejects(reopenAllowing(['files.read'], tried, reopen), { message: NOT_CONNECTED });
  assert.deepEqual(tried, []);
  assert.deepEqual(bodies, []);
  // Connected again: the same press is sent, answered, and counted.
  life.opened();
  life.connected({ id: 'a', run: 3, mark: MARK });
  assert.deepEqual(await reopenAllowing(['files.read'], tried, reopen), { state: 'ready' });
  assert.deepEqual(bodies, ['{"allow":["files.read"]}']);
  assert.deepEqual(tried, ['files.read']);
  // A refusal is an answer too: the keys count as tried.
  status = 400;
  await assert.rejects(reopenAllowing(['notify.self'], tried, reopen), { message: 'not available' });
  assert.deepEqual(tried, ['files.read', 'notify.self']);
  // No answer at all (the connection refused): nothing is counted.
  await assert.rejects(reopenAllowing(['camera.use'], tried, () => Promise.reject(new TypeError('fetch failed'))));
  assert.deepEqual(tried, ['files.read', 'notify.self']);
});

/** Every path the page's script sends to, with a body of the kind it sends there. */
const SENDS: [string, unknown][] = [
  ['view/a-connection', { v: 2, type: 'input', id: 1, key: 'k', prop: 'value', value: 'my private note' }],
  ['view/a-connection', { v: 2, type: 'event', id: 2, key: 'k', name: 'press', payload: {} }],
  ['answer', { id: 'r1', answer: {} }],
  ['info', { part: 'explanation' }],
  ['reopen', { allow: ['k'] }],
  ['upload', { name: 'note.txt', mediaType: 'text/plain', data: 'bm90ZQ==' }],
];

/**
 * A page whose host stopped while it was asleep, as one whose host died
 * without telling it, and whose stream the browser then connects to a
 * program that bound the freed port and answers with `answer`. Before the
 * stream goes there, what the page sends is checked for the moment between.
 */
async function pageOnAProgram(t: { after(fn: () => void | Promise<void>): void }, answer: (req: IncomingMessage, res: ServerResponse) => void): Promise<{ page: StandInPage; seen: string[] }> {
  const dir = tempDir(t);
  const running = await runApp({ definition: writeApp(dir, counterDefinition()), data: join(dir, 'data'), timeouts: { approvalMs: 10_000 } });
  t.after(() => running.close());
  const owner = await openAllowing(running.url);
  t.after(() => owner.close());
  const page = await StandInPage.open(running.url);
  t.after(() => page.close());
  assert.equal(page.life.proved, true);
  assert.equal((await page.send('info', { part: 'explanation' })).status, 200, 'the page sends to its own host');
  const retry = gate();
  page.retry = retry.wait;
  page.asleep = true;
  owner.close();
  await running.close();
  await page.waitFor(() => page.drops === 1, 10_000, 'the stream to drop');
  assert.equal(page.life.proved, false, 'a stream that dropped is not proved');
  for (const [path, body] of SENDS) await assert.rejects(page.send(path, body), { message: NOT_CONNECTED }, `${path}: nothing is sent while the stream is down`);
  const seen: string[] = [];
  const server = createServer((req, res) => {
    seen.push(`${req.method ?? ''} ${(req.url ?? '').replace(/\/[^/]+\//, '/<token>/')}`);
    answer(req, res);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen({ port: Number(new URL(running.url).port), host: '127.0.0.1', exclusive: true }, () => resolve());
  });
  t.after(
    () =>
      new Promise<void>((r) => {
        server.close(() => r());
        server.closeAllConnections();
      }),
  );
  page.asleep = false;
  retry.open();
  await page.waitFor(() => page.connects === 2 && seen.length >= 1 && page.drops + page.opens >= 3, 10_000, 'the stream to reach the program');
  return { page, seen };
}

test('a program that answers the stream with 200 and sends no event receives nothing from the page but the stream\'s own request', async (t) => {
  const { page, seen } = await pageOnAProgram(t, (req, res) => {
    if ((req.url ?? '').endsWith('/events')) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(': nothing\n\n');
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{}');
  });
  assert.equal(page.opens, 2, 'the stream opened at the program');
  assert.equal(page.life.proved, false);
  for (const [path, body] of SENDS) await assert.rejects(page.send(path, body), { message: NOT_CONNECTED }, path);
  await settle();
  assert.deepEqual(seen, ['GET /<token>/events']);
  assert.deepEqual(page.done, [], 'nothing loads and nothing is shown but the connection lost');
  assert.equal(page.clock.timers.size, 0, 'no timer waits for a first event');
});

test('a program whose stream sends a first event without the page\'s mark receives nothing from the page but the stream\'s own request', async (t) => {
  const { page, seen } = await pageOnAProgram(t, (req, res) => {
    if ((req.url ?? '').endsWith('/events')) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(`event: connection\ndata: ${JSON.stringify({ id: 'x', run: 1 })}\n\nevent: host\ndata: {"type":"status","state":"ready"}\n\n`);
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{}');
  });
  await page.waitFor(() => page.done.includes('ended:stopped'), 10_000, 'the stream to be refused');
  assert.deepEqual(page.done, ['closeStream', 'ended:stopped']);
  for (const [path, body] of SENDS) await assert.rejects(page.send(path, body), { message: NOT_CONNECTED }, path);
  await settle();
  assert.deepEqual(seen, ['GET /<token>/events']);
});

test('a program that refuses the stream receives the stream\'s request and the looking\'s one GET of the page\'s address, and nothing else', async (t) => {
  const { page, seen } = await pageOnAProgram(t, (_req, res) => {
    res.writeHead(503, { 'content-type': 'text/plain' });
    res.end('no\n');
  });
  await page.waitFor(() => seen.length === 2, 10_000, 'the looking to ask once');
  assert.equal(page.life.looking?.active, true, 'the answer means not yet; the clock is not moved, so nothing more is asked');
  for (const [path, body] of SENDS) await assert.rejects(page.send(path, body), { message: NOT_CONNECTED }, path);
  await settle();
  assert.deepEqual(seen, ['GET /<token>/events', 'GET /<token>/']);
  page.life.looking!.stop();
});

test('the page of a host that goes on: its stream drops, nothing is sent meanwhile, and once the stream is back and proved the page sends again', async (t) => {
  const dir = tempDir(t);
  const running = await runApp({ definition: writeApp(dir, counterDefinition()), data: join(dir, 'data'), timeouts: { approvalMs: 10_000 } });
  t.after(() => running.close());
  const owner = await openAllowing(running.url);
  t.after(() => owner.close());
  const page = await StandInPage.open(running.url);
  t.after(() => page.close());
  assert.equal((await page.send('info', { part: 'explanation' })).status, 200);
  const retry = gate();
  page.retry = retry.wait;
  page.drop();
  await page.waitFor(() => page.drops === 1, 10_000, 'the stream to drop');
  assert.equal(page.life.proved, false);
  await assert.rejects(page.send('info', { part: 'explanation' }), { message: NOT_CONNECTED });
  retry.open();
  await page.waitFor(() => page.connects === 2 && page.life.proved, 10_000, 'the stream to come back and prove itself');
  assert.equal((await page.send('info', { part: 'explanation' })).status, 200, 'the page sends again');
  assert.deepEqual(page.done, [], 'no reload and nothing shown');
  assert.equal(page.life.looking, undefined);
});
